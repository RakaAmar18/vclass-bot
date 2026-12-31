const test = require('node:test');
const assert = require('node:assert/strict');
const { sendButtons } = require('../storage/buttons');

function contentOf(message) {
  return message.viewOnceMessage?.message || message;
}

const USER = '628123456789:7@s.whatsapp.net';
const PRIVATE = '628987654321@s.whatsapp.net';
const GROUP = '120363123456789@g.us';
const OPTIONS = {
  title: 'VCLASS BOT',
  subtitle: 'Dashboard',
  body: 'Pilih tindakan untuk tugas ini.',
  footer: 'Semua waktu WIB',
  buttons: [
    { type: 'quick_reply', text: 'Buka tugas', id: 'dashboard:issued-token' },
    { type: 'copy', text: 'Salin perintah', copyCode: '.tugas baru' },
    { type: 'url', text: 'Buka LMS', url: 'https://example.com/tugas?id=42' }
  ]
};

function captureSocket(user = { id: USER }) {
  const calls = [];
  return {
    user,
    calls,
    async relayMessage(...args) { calls.push(args); return args[2].messageId; }
  };
}


for (const [name, to, privateChat] of [
  ['private', PRIVATE, true],
  ['LID private', '123456789012345@lid', true],
  ['group', GROUP, false]
]) {
  test(`${name} native buttons survive real protobuf and business-node binary encoding`, async () => {
    const { proto, encodeBinaryNode, decodeBinaryNode } = await import('@whiskeysockets/baileys');
    const socket = captureSocket();
    const sent = await sendButtons(socket, to, OPTIONS);
    assert.equal(socket.calls.length, 1);
    const [destination, message, relayOptions] = socket.calls[0];
    assert.equal(destination, to);
    assert.equal(sent.key.remoteJid, to);
    assert.equal(sent.key.fromMe, true);
    assert.ok(sent.key.id);
    assert.equal(relayOptions.messageId, sent.key.id);
    assert.strictEqual(message, sent.message);
    assert.equal(typeof sent, 'object');
    assert.equal(privateChat ? sent.participant == null : sent.participant === USER, true);

    const decoded = proto.Message.decode(proto.Message.encode(message).finish());
    const native = contentOf(decoded).interactiveMessage;
    assert.equal(native.header.title, OPTIONS.title);
    assert.equal(native.header.subtitle, OPTIONS.subtitle);
    assert.equal(native.header.hasMediaAttachment, false);
    assert.equal(native.body.text, OPTIONS.body);
    assert.equal(native.footer.text, OPTIONS.footer);
    assert.equal(native.contextInfo, null, 'unquoted sends must not fabricate quoted metadata');
    assert.deepEqual(native.nativeFlowMessage.buttons.map((button) => ({
      name: button.name, params: JSON.parse(button.buttonParamsJson)
    })), [
      { name: 'quick_reply', params: { display_text: 'Buka tugas', id: 'dashboard:issued-token' } },
      { name: 'cta_copy', params: { display_text: 'Salin perintah', copy_code: '.tugas baru' } },
      { name: 'cta_url', params: { display_text: 'Buka LMS', url: 'https://example.com/tugas?id=42', merchant_url: 'https://example.com/tugas?id=42' } }
    ]);

    // Exercise Baileys' binary codec for the stanza siblings relayMessage appends.
    const stanza = await decodeBinaryNode(encodeBinaryNode({
      tag: 'message', attrs: { id: sent.key.id, to, type: 'text' },
      content: relayOptions.additionalNodes
    }));
    assert.equal(stanza.attrs.id, sent.key.id);
    assert.equal(stanza.attrs.to, to);
    const decodedSent = proto.WebMessageInfo.decode(proto.WebMessageInfo.encode(sent).finish());
    assert.equal(decodedSent.key.id, sent.key.id);
    assert.equal(contentOf(decodedSent.message).interactiveMessage.nativeFlowMessage.buttons.length, 3);
  });
}

test('real quoted message metadata is preserved directly on the interactive message', async () => {
  const { proto } = await import('@whiskeysockets/baileys');
  const socket = captureSocket();
  const quoted = {
    key: { remoteJid: GROUP, id: 'REAL-RECEIVED-MESSAGE', fromMe: false, participant: PRIVATE },
    message: { conversation: 'Tugas minggu ini' }
  };
  const before = JSON.stringify(quoted);
  const sent = await sendButtons(socket, GROUP, { ...OPTIONS, quoted });
  const decoded = proto.Message.decode(proto.Message.encode(sent.message).finish());
  const context = contentOf(decoded).interactiveMessage.contextInfo;
  assert.equal(context.stanzaId, quoted.key.id);
  assert.equal(context.participant, PRIVATE);
  assert.equal(context.quotedMessage.conversation, 'Tugas minggu ini');
  assert.equal(JSON.stringify(quoted), before);
});

test('authoring strings are JSON-escaped and input objects are not mutated', async () => {
  const socket = captureSocket();
  const options = { ...OPTIONS, buttons: [{ type: 'quick_reply', text: 'Kutip "ini"', id: 'token:"\\line' }] };
  const before = JSON.stringify(options);
  const sent = await sendButtons(socket, PRIVATE, options);
  assert.equal(JSON.parse(contentOf(sent.message).interactiveMessage.nativeFlowMessage.buttons[0].buttonParamsJson).id, options.buttons[0].id);
  assert.equal(JSON.stringify(options), before);
});

test('malformed or oversized button specifications fail before any relay side effect', async () => {
  const invalid = [
    null, [], {}, { ...OPTIONS, buttons: null }, { ...OPTIONS, buttons: [] },
    { ...OPTIONS, buttons: Array(4).fill(OPTIONS.buttons[0]) },
    { ...OPTIONS, buttons: [null] },
    { ...OPTIONS, buttons: [{ text: 'Action', id: 'token' }] },
    { ...OPTIONS, buttons: [{ type: 'unknown', text: 'Action', id: 'token' }] },
    { ...OPTIONS, buttons: [{ type: 'quick_reply', text: 'Action' }] },
    { ...OPTIONS, buttons: [{ type: 'quick_reply', text: 'Action', id: 7 }] },
    { ...OPTIONS, buttons: [{ type: 'quick_reply', text: 'A'.repeat(21), id: 'token' }] },
    { ...OPTIONS, buttons: [{ type: 'quick_reply', text: 'Line\nbreak', id: 'token' }] },
    { ...OPTIONS, buttons: [{ type: 'quick_reply', text: 'Action', id: 'x'.repeat(257) }] },
    { ...OPTIONS, buttons: [{ type: 'quick_reply', text: 'Action', id: 'token', buttonParamsJson: '{bad json' }] },
    { ...OPTIONS, buttons: [OPTIONS.buttons[0], OPTIONS.buttons[0]] },
    { ...OPTIONS, buttons: [{ type: 'copy', text: 'Copy' }] },
    { ...OPTIONS, buttons: [{ type: 'copy', text: 'Copy', copyCode: 'x'.repeat(4097) }] },
    { ...OPTIONS, buttons: [{ type: 'url', text: 'Open', url: 'javascript:alert(1)' }] },
    { ...OPTIONS, buttons: [{ type: 'url', text: 'Open', url: 'file:///secret' }] },
    { ...OPTIONS, buttons: [{ type: 'url', text: 'Open', url: 'https://user:password@example.com/' }] },
    { ...OPTIONS, buttons: [{ type: 'url', text: 'Open', url: 'https://' }] },
    { ...OPTIONS, buttons: [{ type: 'url', text: 'Open', url: 'https://example.com/' + 'x'.repeat(2048) }] },
    { ...OPTIONS, title: 'x'.repeat(61) },
    { ...OPTIONS, subtitle: 'x'.repeat(61) },
    { ...OPTIONS, body: 'x'.repeat(4097) },
    { ...OPTIONS, footer: 42 },
    { ...OPTIONS, quoted: {} }
  ];
  const socket = captureSocket();
  for (const options of invalid) {
    await assert.rejects(sendButtons(socket, PRIVATE, options), TypeError);
    assert.equal(socket.calls.length, 0);
  }
});

test('missing transport, real sender identity and invalid destinations fail without relay', async () => {
  await assert.rejects(sendButtons({}, PRIVATE, OPTIONS), /relayMessage/);
  const socket = captureSocket(null);
  await assert.rejects(sendButtons(socket, PRIVATE, OPTIONS), /identity/);
  assert.equal(socket.calls.length, 0);
  for (const destination of ['', 'not-a-jid', 'status@broadcast', '123@newsletter', 'group@g.us']) {
    const connected = captureSocket();
    await assert.rejects(sendButtons(connected, destination, OPTIONS), /destination/);
    assert.equal(connected.calls.length, 0);
  }
});

test('real authState identity is accepted without inventing socket.user', async () => {
  const socket = captureSocket(null);
  socket.authState = { creds: { me: { id: USER } } };
  const sent = await sendButtons(socket, GROUP, OPTIONS);
  assert.equal(sent.participant, USER);
  assert.equal(socket.calls.length, 1);
});

test('relay rejection propagates unchanged without a fallback send or retry', async () => {
  const failure = new Error('server rejected native flow');
  let attempts = 0;
  const socket = {
    user: { id: USER },
    async relayMessage() { attempts++; throw failure; },
    async sendMessage() { assert.fail('must not silently replace native buttons with text'); }
  };
  await assert.rejects(sendButtons(socket, PRIVATE, OPTIONS), (error) => error === failure);
  assert.equal(attempts, 1);
});

test('select menus are native single_select buttons beside quick replies in the same business envelope', async () => {
  const { proto } = await import('@whiskeysockets/baileys');
  const socket = captureSocket();
  const sections = [
    { title: 'Grup', rows: [
      { id: 'issued:group-1', title: 'Praktikum A', description: 'Senin 08.00 WIB' },
      { id: 'issued:group-2', title: 'Praktikum B' }
    ] }
  ];
  const options = { ...OPTIONS, buttons: [
    { type: 'select', text: 'Pilih grup', sections },
    { type: 'quick_reply', text: 'Kembali', id: 'issued:back' }
  ] };
  const before = JSON.stringify(options);
  const sent = await sendButtons(socket, GROUP, options);
  const decoded = proto.Message.decode(proto.Message.encode(sent.message).finish());
  assert.equal(decoded.listMessage, null);
  const [select, back] = decoded.interactiveMessage.nativeFlowMessage.buttons;
  assert.equal(select.name, 'single_select');
  const params = JSON.parse(select.buttonParamsJson);
  assert.equal(params.title, 'Pilih grup');
  assert.deepEqual(params.sections[0].rows.map((row) => ({ id: row.id, title: row.title, description: row.description })), [
    { id: 'issued:group-1', title: 'Praktikum A', description: 'Senin 08.00 WIB' },
    { id: 'issued:group-2', title: 'Praktikum B', description: undefined }
  ]);
  assert.deepEqual([back.name, JSON.parse(back.buttonParamsJson).id], ['quick_reply', 'issued:back']);
  assert.equal(socket.calls[0][2].additionalNodes[0].tag, 'biz');
  assert.equal(JSON.stringify(options), before);
});

test('ten select rows are accepted but malformed, oversized, duplicate and raw JSON select inputs never relay', async () => {
  const socket = captureSocket();
  const rows = Array.from({ length: 10 }, (_, index) => ({ id: `issued:${index}`, title: `Grup ${index}` }));
  const valid = { type: 'select', text: 'Pilih grup', sections: [{ title: 'Grup', rows }] };
  await sendButtons(socket, GROUP, { ...OPTIONS, buttons: [valid] });
  assert.equal(socket.calls.length, 1);
  const invalid = [
    { ...valid, sections: [] },
    { ...valid, sections: [null] },
    { ...valid, sections: [{ title: 'Grup', rows: [] }] },
    { ...valid, sections: [{ title: 'Grup', rows: [...rows, { id: 'issued:11', title: 'Eleven' }] }] },
    { ...valid, sections: [{ title: 'Grup', rows: [null] }] },
    { ...valid, sections: [{ title: 'Grup', rows: [{ title: 'Missing ID' }] }] },
    { ...valid, sections: [{ title: 'Grup', rows: [{ id: 'token', title: 'x'.repeat(25) }] }] },
    { ...valid, sections: [{ title: 'Grup', rows: [{ id: 'token', title: 'Title', description: 'x'.repeat(73) }] }] },
    { ...valid, sections: [{ title: 'Grup', rows: [{ id: 'token', title: 'Title', unexpected: true }] }] },
    { ...valid, sections: [{ title: 'Grup', rows: [rows[0], rows[0]] }] },
    { ...valid, sections: [{ title: 'x'.repeat(25), rows }] },
    { ...valid, buttonParamsJson: '{"sections":[]}' }
  ];
  for (const button of invalid) {
    await assert.rejects(sendButtons(socket, GROUP, { ...OPTIONS, buttons: [button] }), TypeError);
    assert.equal(socket.calls.length, 1);
  }
  // The row count is panel-wide, not per section or per select button.
  await assert.rejects(sendButtons(socket, GROUP, { ...OPTIONS, buttons: [
    valid,
    { type: 'select', text: 'Lebih banyak', sections: [{ title: 'Grup lain', rows: [{ id: 'extra', title: 'Extra' }] }] }
  ] }), /total rows/);
  await assert.rejects(sendButtons(socket, GROUP, { ...OPTIONS, buttons: [
    { type: 'select', text: 'Pilih grup', sections: [{ title: 'Grup', rows: [rows[0]] }] },
    { type: 'quick_reply', text: 'Duplikat', id: rows[0].id }
  ] }), /unique/);
  assert.equal(socket.calls.length, 1);
});

test('sparse arrays and excessive serialized UTF-8 parameters reject before relay', async () => {
  const socket = captureSocket();
  await assert.rejects(sendButtons(socket, PRIVATE, { ...OPTIONS, buttons: Array(1) }), TypeError);
  await assert.rejects(sendButtons(socket, PRIVATE, { ...OPTIONS, buttons: [
    { type: 'select', text: 'Pilih grup', sections: [{ title: 'Grup', rows: Array(1) }] }
  ] }), TypeError);
  await assert.rejects(sendButtons(socket, PRIVATE, { ...OPTIONS, buttons: [
    { type: 'copy', text: 'Salin', copyCode: '界'.repeat(4096) }
  ] }), /serialized parameters/);
  assert.equal(socket.calls.length, 0);
});

test('HTTP links and explicit clipboard contents are encoded without command substitution', async () => {
  const socket = captureSocket();
  const sent = await sendButtons(socket, PRIVATE, { buttons: [
    { type: 'url', text: 'Buka tautan', url: 'http://example.com/path' },
    { type: 'copy', text: 'Salin', copyCode: '.tugas\nJudul \"laporan\"' }
  ] });
  const buttons = contentOf(sent.message).interactiveMessage.nativeFlowMessage.buttons;
  assert.equal(buttons[0].name, 'cta_url');
  assert.equal(JSON.parse(buttons[0].buttonParamsJson).url, 'http://example.com/path');
  assert.equal(buttons[1].name, 'cta_copy');
  assert.deepEqual(JSON.parse(buttons[1].buttonParamsJson), {
    display_text: 'Salin', copy_code: '.tugas\nJudul "laporan"'
  });
});

for (const [name, to, privateChat] of [
  ['group', GROUP, false],
  ['private', PRIVATE, true],
  ['LID private', '123456789012345@lid', true]
]) {
  test(`${name} edit relays MESSAGE_EDIT with the original target and a distinct transport key`, async () => {
    const { proto, encodeBinaryNode, decodeBinaryNode } = await import('@whiskeysockets/baileys');
    const socket = captureSocket();
    socket.sendMessage = async () => assert.fail('editing must not delete or send a replacement message');
    const editKey = Object.freeze({
      remoteJid: to, id: 'ORIGINAL-DASHBOARD-MESSAGE', fromMe: true,
      ...(!privateChat && { participant: USER })
    });
    const before = JSON.stringify(editKey);
    const start = Date.now();
    const sent = await sendButtons(socket, to, { ...OPTIONS, body: 'Halaman tugas diperbarui.', editKey });
    const end = Date.now();
    assert.equal(socket.calls.length, 1);
    const [destination, message, relayOptions] = socket.calls[0];
    assert.equal(destination, to);
    assert.strictEqual(message, sent.message);
    assert.notEqual(sent.key.id, editKey.id, 'the returned key belongs to the edit packet, not its target');
    assert.equal(sent.key.remoteJid, to);
    assert.equal(sent.key.fromMe, true);
    assert.equal(relayOptions.messageId, sent.key.id);
    assert.deepEqual(relayOptions.additionalAttributes, { edit: '1' });

    const decoded = proto.Message.decode(proto.Message.encode(message).finish());
    assert.deepEqual(Object.keys(decoded), ['protocolMessage']);
    const protocol = decoded.protocolMessage;
    assert.equal(protocol.type, proto.Message.ProtocolMessage.Type.MESSAGE_EDIT);
    assert.notEqual(protocol.type, proto.Message.ProtocolMessage.Type.REVOKE);
    assert.equal(protocol.key.id, editKey.id);
    assert.equal(protocol.key.remoteJid, to);
    assert.equal(protocol.key.fromMe, true);
    if (!privateChat) assert.equal(protocol.key.participant, USER);
    assert.ok(Number(protocol.timestampMs) >= start);
    assert.ok(Number(protocol.timestampMs) <= end);
    const interactive = contentOf(protocol.editedMessage).interactiveMessage;
    assert.equal(interactive.body.text, 'Halaman tugas diperbarui.');
    assert.equal(interactive.header.hasMediaAttachment, false);
    assert.equal(interactive.nativeFlowMessage.buttons.length, 3);
    assert.equal(JSON.parse(interactive.nativeFlowMessage.buttons[0].buttonParamsJson).id, OPTIONS.buttons[0].id);

    const stanza = await decodeBinaryNode(encodeBinaryNode({
      tag: 'message',
      attrs: { id: sent.key.id, to, type: 'text', ...relayOptions.additionalAttributes },
      content: relayOptions.additionalNodes
    }));
    assert.equal(stanza.attrs.edit, '1');
    assert.equal(stanza.attrs.id, sent.key.id);
    const decodedSent = proto.WebMessageInfo.decode(proto.WebMessageInfo.encode(sent).finish());
    assert.equal(decodedSent.key.id, sent.key.id);
    assert.equal(decodedSent.message.protocolMessage.key.id, editKey.id);
    assert.equal(JSON.stringify(editKey), before, 'editing must not mutate the displayed dashboard target');
  });
}


test('invalid, non-bot, cross-group and PN/LID-mismatched edit targets reject before relay', async () => {
  const socket = captureSocket();
  const valid = { remoteJid: GROUP, id: 'ORIGINAL-DASHBOARD', fromMe: true };
  const invalid = [
    null, [], {}, { ...valid, fromMe: false }, { ...valid, fromMe: undefined },
    { ...valid, fromMe: 'true' }, { ...valid, id: '' }, { ...valid, id: ' ' },
    { ...valid, id: 'id with spaces' }, { ...valid, id: 'bad\nid' },
    { ...valid, id: 42 }, { ...valid, id: 'x'.repeat(257) },
    { ...valid, remoteJid: 'not-a-jid' }, { ...valid, remoteJid: 'status@broadcast' },
    { ...valid, remoteJid: '120363999999999@g.us' },
    { ...valid, remoteJid: PRIVATE },
    { ...valid, participant: GROUP }, { ...valid, participant: 42 }
  ];
  for (const editKey of invalid) {
    await assert.rejects(sendButtons(socket, GROUP, { ...OPTIONS, editKey }), TypeError);
    assert.equal(socket.calls.length, 0);
  }
  await assert.rejects(sendButtons(socket, PRIVATE, {
    ...OPTIONS, editKey: { ...valid, remoteJid: '123456789012345@lid' }
  }), /exact destination/);
  await assert.rejects(sendButtons(socket, '123456789012345@lid', {
    ...OPTIONS, editKey: { ...valid, remoteJid: PRIVATE }
  }), /exact destination/);
  assert.equal(socket.calls.length, 0);
});

test('quoted context stays inside the edited interactive message rather than the protocol envelope', async () => {
  const { proto } = await import('@whiskeysockets/baileys');
  const socket = captureSocket();
  const sent = await sendButtons(socket, GROUP, {
    ...OPTIONS,
    editKey: { remoteJid: GROUP, id: 'ORIGINAL-DASHBOARD', fromMe: true },
    quoted: {
      key: { remoteJid: GROUP, id: 'ACTUAL-QUOTED-MESSAGE', fromMe: false, participant: PRIVATE },
      message: { conversation: 'Pilih tugas ini' }
    }
  });
  const decoded = proto.Message.decode(proto.Message.encode(sent.message).finish());
  const context = contentOf(decoded.protocolMessage.editedMessage).interactiveMessage.contextInfo;
  assert.equal(context.stanzaId, 'ACTUAL-QUOTED-MESSAGE');
  assert.equal(context.quotedMessage.conversation, 'Pilih tugas ini');
});

test('a failed edit propagates unchanged and leaves the original key usable for an explicit caller retry', async () => {
  const failure = new Error('edit rejected');
  const editKey = { remoteJid: GROUP, id: 'ORIGINAL-DASHBOARD', fromMe: true };
  const options = { ...OPTIONS, editKey };
  const before = JSON.stringify(options);
  const calls = [];
  const socket = {
    user: { id: USER },
    async relayMessage(...args) {
      calls.push(args);
      if (calls.length === 1) throw failure;
      return args[2].messageId;
    },
    async sendMessage() { assert.fail('failed editing must not delete or silently resend a dashboard'); }
  };
  await assert.rejects(sendButtons(socket, GROUP, options), (error) => error === failure);
  assert.equal(calls.length, 1, 'no automatic retry or replacement follows rejection');
  assert.equal(JSON.stringify(options), before);
  const sent = await sendButtons(socket, GROUP, options);
  assert.equal(calls.length, 2);
  assert.equal(sent.message.protocolMessage.key.id, editKey.id);
  assert.notEqual(sent.key.id, editKey.id);
  assert.equal(JSON.stringify(options), before);
});
