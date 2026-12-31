const { interactiveMetadata } = require('./interactiveMetadata');

let baileysModule = null;

async function getBaileys() {
  if (!baileysModule) {
    baileysModule = import('@whiskeysockets/baileys');
  }
  return baileysModule;
}

// Conservative authoring limits for this bot, not a claim about all WA clients.
const LIMITS = {
  title: 60,
  subtitle: 60,
  body: 4096,
  footer: 60,
  label: 20,
  id: 256,
  copyCode: 4096,
  url: 2048,
  paramsJson: 8192,
  rows: 10,
  rowTitle: 24,
  rowDescription: 72,
  buttons: 3
};
const PRIVATE_JID = /^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/;
const GROUP_JID = /^\d+(?:-\d+)?@g\.us$/;

function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
}

function text(value, name, max, { empty = false, multiline = false } = {}) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) {
    throw new TypeError(`${name} must be ${empty ? 'a' : 'a nonempty'} string of at most ${max} characters`);
  }
  const controls = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
  if (controls.test(value)) throw new TypeError(`${name} contains unsupported control characters`);
  return value;
}

function buildSections(sections, name) {
  if (!Array.isArray(sections) || sections.length < 1 || sections.length > LIMITS.rows) {
    throw new TypeError(`${name} must contain 1-${LIMITS.rows} sections`);
  }
  return Array.from(sections, (section, sectionIndex) => {
    const sectionName = `${name}[${sectionIndex}]`;
    object(section, sectionName);
    if (Object.keys(section).some((key) => !['title', 'rows'].includes(key))) {
      throw new TypeError(`${sectionName} contains unsupported fields`);
    }
    const title = text(section.title, `${sectionName}.title`, LIMITS.rowTitle);
    if (!Array.isArray(section.rows) || section.rows.length < 1 || section.rows.length > LIMITS.rows) {
      throw new TypeError(`${sectionName}.rows must contain 1-${LIMITS.rows} rows`);
    }
    const rows = Array.from(section.rows, (row, rowIndex) => {
      const rowName = `${sectionName}.rows[${rowIndex}]`;
      object(row, rowName);
      if (Object.keys(row).some((key) => !['id', 'title', 'description'].includes(key))) {
        throw new TypeError(`${rowName} contains unsupported fields`);
      }
      const result = {
        header: '',
        id: text(row.id, `${rowName}.id`, LIMITS.id),
        title: text(row.title, `${rowName}.title`, LIMITS.rowTitle)
      };
      if (row.description !== undefined) {
        result.description = text(row.description, `${rowName}.description`, LIMITS.rowDescription, { empty: true });
      }
      return result;
    });
    return { title, rows };
  });
}

function buildButton(button, index) {
  const name = `buttons[${index}]`;
  object(button, name);
  const displayText = text(button.text, `${name}.text`, LIMITS.label);
  let nativeName;
  let params;
  let allowed;
  switch (button.type) {
    case 'quick_reply':
      nativeName = 'quick_reply';
      allowed = ['type', 'text', 'id'];
      params = { display_text: displayText, id: text(button.id, `${name}.id`, LIMITS.id) };
      break;
    case 'copy':
      nativeName = 'cta_copy';
      allowed = ['type', 'text', 'copyCode'];
      // cta_copy copies to the clipboard; it does not populate the chat composer.
      params = { display_text: displayText, copy_code: text(button.copyCode, `${name}.copyCode`, LIMITS.copyCode, { multiline: true }) };
      break;
    case 'url': {
      nativeName = 'cta_url';
      allowed = ['type', 'text', 'url'];
      const url = text(button.url, `${name}.url`, LIMITS.url);
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        throw new TypeError(`${name}.url must be an absolute HTTP(S) URL`);
      }
      if (!/^https?:\/\//i.test(url) || !['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password || /\s/.test(url)) {
        throw new TypeError(`${name}.url must be an absolute HTTP(S) URL without credentials or whitespace`);
      }
      params = { display_text: displayText, url, merchant_url: url };
      break;
    }
    case 'select':
      nativeName = 'single_select';
      allowed = ['type', 'text', 'sections'];
      params = { title: displayText, sections: buildSections(button.sections, `${name}.sections`) };
      break;
    default:
      throw new TypeError(`${name}.type must be quick_reply, copy, url, or select`);
  }
  if (Object.keys(button).some((key) => !allowed.includes(key))) {
    throw new TypeError(`${name} contains unsupported fields`);
  }
  const buttonParamsJson = JSON.stringify(params);
  if (Buffer.byteLength(buttonParamsJson, 'utf8') > LIMITS.paramsJson) {
    throw new TypeError(`${name} serialized parameters exceed ${LIMITS.paramsJson} bytes`);
  }
  return { name: nativeName, buttonParamsJson };
}

function validateQuoted(quoted) {
  if (quoted == null) return;
  object(quoted, 'quoted');
  object(quoted.key, 'quoted.key');
  text(quoted.key.id, 'quoted.key.id', LIMITS.id);
  if (!PRIVATE_JID.test(quoted.key.remoteJid) && !GROUP_JID.test(quoted.key.remoteJid)) {
    throw new TypeError('quoted.key.remoteJid must be a private or group JID');
  }
  object(quoted.message, 'quoted.message');
}

function validateEditKey(editKey, to) {
  object(editKey, 'editKey');
  if (editKey.fromMe !== true) throw new TypeError('editKey must identify a message sent by this bot');
  text(editKey.id, 'editKey.id', LIMITS.id);
  if (/\s/.test(editKey.id)) throw new TypeError('editKey.id must not contain whitespace');
  if (typeof editKey.remoteJid !== 'string' || (!PRIVATE_JID.test(editKey.remoteJid) && !GROUP_JID.test(editKey.remoteJid))) {
    throw new TypeError('editKey.remoteJid must be a private or group WhatsApp JID');
  }
  // Do not infer PN/LID equivalence or silently move a dashboard between chats.
  if (editKey.remoteJid !== to) throw new TypeError('editKey must belong to the exact destination chat');
  if (editKey.participant != null && (typeof editKey.participant !== 'string' || !PRIVATE_JID.test(editKey.participant))) {
    throw new TypeError('editKey.participant must be a private WhatsApp JID');
  }
}

/**
 * Send text-only native-flow quick replies, clipboard copies, HTTP(S) links,
 * or a native single-select bottom sheet. At most three buttons and ten select rows per panel.
 * Returns the generated WAMessage (including its real relay key) after relay
 * resolves. A relay acknowledgement does not prove rendering on the phone.
 * Optional editKey targets the original bot message in this exact chat. The
 * returned key identifies the new edit protocol packet, not the displayed target.
 * Validation and relay errors propagate; no text/poll fallback or retry occurs.
 */
async function sendButtons(socket, to, options) {
  if (typeof socket?.relayMessage !== 'function') throw new TypeError('socket.relayMessage is required');
  if (typeof to !== 'string' || (!PRIVATE_JID.test(to) && !GROUP_JID.test(to))) {
    throw new TypeError('destination must be a private or group WhatsApp JID');
  }
  const userJid = socket.user?.id || socket.authState?.creds?.me?.id;
  if (typeof userJid !== 'string' || !PRIVATE_JID.test(userJid)) {
    throw new TypeError('An authenticated sender identity is required');
  }
  object(options, 'options');
  const {
    title = 'VCLASS BOT',
    subtitle = '',
    body = '',
    footer = 'vclass.co.id · Semua waktu WIB',
    buttons,
    quoted = null,
    editKey
  } = options;
  text(title, 'title', LIMITS.title, { empty: true });
  text(subtitle, 'subtitle', LIMITS.subtitle, { empty: true });
  text(body, 'body', LIMITS.body, { empty: true, multiline: true });
  text(footer, 'footer', LIMITS.footer, { empty: true });
  if (!Array.isArray(buttons) || buttons.length < 1 || buttons.length > LIMITS.buttons) {
    throw new TypeError(`buttons must contain 1-${LIMITS.buttons} entries`);
  }
  const nativeButtons = Array.from(buttons, buildButton);
  const selectRows = buttons.flatMap((button) => button.type === 'select' ? button.sections.flatMap((section) => section.rows) : []);
  if (selectRows.length > LIMITS.rows) throw new TypeError(`select menus must contain at most ${LIMITS.rows} total rows`);
  const replyIds = buttons.filter((button) => button.type === 'quick_reply').map((button) => button.id).concat(selectRows.map((row) => row.id));
  if (new Set(replyIds).size !== replyIds.length) throw new TypeError('callback IDs must be unique within a panel');
  const selects = buttons.filter((button) => button.type === 'select');
  if (selects.length && (selects.length !== 1 || buttons.some((button) => !['select', 'quick_reply'].includes(button.type)))) {
    throw new TypeError('select menus may only be combined with quick replies');
  }
  validateQuoted(quoted);
  if (editKey !== undefined) validateEditKey(editKey, to);

  const { generateWAMessageFromContent, generateMessageIDV2, getContentType, normalizeMessageContent, proto } = await getBaileys();
  if (quoted && (!getContentType(normalizeMessageContent(quoted.message)) || proto.Message.verify(quoted.message))) {
    throw new TypeError('quoted.message must contain a valid WhatsApp message');
  }
  if (editKey !== undefined && proto.MessageKey.verify(editKey)) {
    throw new TypeError('editKey must be a valid WhatsApp message key');
  }
  const interactiveMessage = proto.Message.InteractiveMessage.create({
    ...(title || subtitle ? { header: { title, subtitle, hasMediaAttachment: false } } : {}),
    body: { text: body },
    footer: { text: footer },
    nativeFlowMessage: { buttons: nativeButtons }
  });

  // Direct native-flow envelope with the production business metadata. A select
  // is the native `single_select` button (bottom-sheet list) in that same
  // envelope; the classic ListMessage is private-chat only and is not used.
  const additionalNodes = interactiveMetadata();
  const content = { interactiveMessage };
  const message = generateWAMessageFromContent(to, content, {
    userJid,
    messageId: generateMessageIDV2(userJid),
    quoted
  });
  const relayOptions = { messageId: message.key.id, additionalNodes };
  if (editKey !== undefined) {
    // Match installed Utils/messages.js's MESSAGE_EDIT envelope and
    // Socket/messages-send.js's edit="1" stanza attribute. Generate the inner
    // message first so any real quoted context remains on interactiveMessage.
    message.message = proto.Message.fromObject({
      protocolMessage: {
        key: editKey,
        type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
        editedMessage: message.message,
        timestampMs: Date.now()
      }
    });
    relayOptions.additionalAttributes = { edit: '1' };
  }
  await socket.relayMessage(to, message.message, relayOptions);
  return message;
}

module.exports = { sendButtons };
