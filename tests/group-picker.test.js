const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-group-picker-'));
process.env.VCLASS_DATA_DIR = directory;
process.env.VCLASS_OWNER_NUMBER = '628111111111';
process.env.VCLASS_BOT_NUMBER = '628555555555';
const handle = require('../case');
const database = require('../database/dbManager');
const OWNER = '628111111111@s.whatsapp.net';
const ADMIN = '6281000000001@s.whatsapp.net';
const MEMBER = '6281000000002@s.whatsapp.net';
const BOT = '628555555555@s.whatsapp.net';
const SOURCE = '700001@g.us', OWNED = '700002@g.us', ADMINED = '700003@g.us', JOINED = '700004@g.us', STRANGER = '700005@g.us';
let sequence = 0;
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));
function contentOf(panel) { return panel.message.viewOnceMessage?.message || panel.message; }
function options(panel) {
  return contentOf(panel).interactiveMessage.nativeFlowMessage.buttons.flatMap((button) => {
    const params = JSON.parse(button.buttonParamsJson);
    return button.name === 'single_select'
      ? params.sections.flatMap((section) => section.rows.map((row) => ({ id: row.id, display_text: row.title, sheet: true })))
      : [{ name: button.name, ...params }];
  });
}
function bodyOf(panel) { return contentOf(panel).interactiveMessage.body.text; }

async function fixture() {
  const { proto } = await import('@whiskeysockets/baileys');
  const relays = [];
  const groups = {
    [SOURCE]: { subject: 'Kelas Asal', participants: [{ id: BOT, admin: 'admin' }, { id: OWNER }, { id: ADMIN, admin: 'admin' }, { id: MEMBER }] },
    [OWNED]: { subject: 'Kelas Milik Owner', participants: [{ id: BOT }, { id: OWNER, admin: 'admin' }] },
    [ADMINED]: { subject: 'Kelas Dikelola Admin', participants: [{ id: BOT, admin: 'admin' }, { id: ADMIN, admin: 'admin' }] },
    [JOINED]: { subject: 'Kelas Cuma Anggota', participants: [{ id: BOT }, { id: ADMIN }, { id: OWNER }] },
    [STRANGER]: { subject: 'Grup Rahasia Orang Lain', participants: [{ id: BOT }, { id: '6289999999999@s.whatsapp.net', admin: 'admin' }] }
  };
  const socket = {
    user: { id: BOT },
    onWhatsApp: async () => [{ jid: OWNER, exists: true }],
    groupMetadata: async (id) => groups[id],
    groupFetchAllParticipating: async () => groups,
    relayMessage: async (to, message, params) => {
      const decoded = proto.Message.decode(proto.Message.encode(message).finish());
      relays.push({ to, id: params.messageId, message: decoded });
    },
    sendMessage: async (to, content) => ({ key: { remoteJid: to, id: 'text' }, content })
  };
  const texts = [];
  socket.sendMessage = async (to, content) => { if (content.text) texts.push({ to, text: content.text }); return { key: { remoteJid: to, id: 'text' } }; };
  async function send(text, { sender = ADMIN, from = SOURCE } = {}) {
    await handle(socket, { key: { remoteJid: from, participant: from.endsWith('@g.us') ? sender : undefined, id: `pick-${++sequence}`, fromMe: false }, message: { conversation: text } });
  }
  async function click(panel, text, { sender = ADMIN, from = panel.to } = {}) {
    const found = options(panel).find((item) => item.display_text === text);
    assert.ok(found, `missing action: ${text}`);
    await handle(socket, {
      key: { remoteJid: from, participant: from.endsWith('@g.us') ? sender : undefined, id: `pick-click-${++sequence}`, fromMe: false },
      message: { interactiveResponseMessage: { contextInfo: { stanzaId: panel.id }, nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: found.id }) } } }
    });
  }
  // Every choice reachable through the paginated button panel, in order.
  async function reachable(actor, from) {
    const seen = [];
    const first = relays.at(-1);
    let panel = first;
    for (let page = 0; page < 20; page++) {
      const items = options(panel);
      for (const item of items) if (!['Halaman berikutnya', 'Kembali'].includes(item.display_text) && !seen.includes(item.display_text)) seen.push(item.display_text);
      if (!items.some((item) => item.display_text === 'Halaman berikutnya')) break;
      await click(panel, 'Halaman berikutnya', { sender: actor, from });
      panel = relays.at(-1);
      if (panel === first) break;
    }
    return { seen, panel: first };
  }
  return { groups, relays, texts, send, click, reachable, latest: () => relays.at(-1) };
}

test('owner DM group chooser lists only groups the owner is actually in, never other people groups', async () => {
  const f = await fixture();
  await f.send('.start', { from: OWNER });
  await f.click(f.latest(), 'Pilih grup', { sender: OWNER, from: OWNER });
  const body = bodyOf(f.latest());
  assert.equal(body.includes(STRANGER), false);
  const { seen } = await f.reachable(OWNER, OWNER);
  for (const name of ['Kelas Asal', 'Kelas Milik Owner', 'Kelas Cuma Anggota']) assert.ok(seen.includes(name), name);
  assert.equal(seen.some((item) => /Rahasia|Dikelola Admin/.test(item)), false);
});

test('owner DM command without a group opens the clickable chooser instead of asking to type an ID', async () => {
  const f = await fixture();
  await f.send('.tugas', { from: OWNER });
  assert.equal(f.texts.some((item) => /wajib memilih grup/.test(item.text)), false);
  assert.ok(options(f.latest()).some((item) => item.display_text?.includes('Kelas')));
});

test('announcement picker offers only groups where the admin is also an admin and applies the choice on click', async () => {
  const f = await fixture();
  await f.send('.start');
  await f.click(f.latest(), 'Lainnya');
  const more = f.latest();
  let panel = more;
  for (let i = 0; i < 10 && !options(panel).some((item) => item.display_text === 'Pengumuman'); i++) { await f.click(panel, 'Lainnya'); panel = f.latest(); }
  await f.click(panel, 'Pengumuman');
  await f.click(f.latest(), 'Pilih tujuan');
  const picker = f.latest();
  const { seen } = await f.reachable(ADMIN, SOURCE);
  assert.ok(seen.some((item) => item.includes('Dikelola')));
  for (const hidden of ['Milik Owner', 'Cuma Anggota', 'Rahasia', 'Asal']) assert.equal(seen.some((item) => item.includes(hidden)), false, hidden);
  assert.equal(bodyOf(picker).includes(STRANGER), false);
  // Re-open the first page and choose the admin-managed group.
  await f.click(f.latest(), 'Kembali');
  await f.click(f.latest(), 'Pilih tujuan');
  let target = f.latest();
  for (let i = 0; i < 10 && !options(target).some((item) => item.display_text?.includes('Dikelola')); i++) { await f.click(target, 'Halaman berikutnya'); target = f.latest(); }
  const label = options(target).find((item) => item.display_text?.includes('Dikelola')).display_text;
  await f.click(target, label);
  assert.equal(database.getGroupSettings(SOURCE).announcementGroup, ADMINED);
  assert.match(bodyOf(f.latest()), /Tujuan pengumuman diperbarui/);
});

test('ordinary members get no destination choices and the owner sees only groups they belong to', async () => {
  const f = await fixture();
  database.setGroupSettings(SOURCE, { announcementGroup: null });
  await f.send('.start', { sender: MEMBER });
  let panel = f.latest();
  await f.click(panel, 'Lainnya', { sender: MEMBER });
  panel = f.latest();
  for (let i = 0; i < 10 && !options(panel).some((item) => item.display_text === 'Pengumuman'); i++) { await f.click(panel, 'Lainnya', { sender: MEMBER }); panel = f.latest(); }
  await f.click(panel, 'Pengumuman', { sender: MEMBER });
  await f.click(f.latest(), 'Pilih tujuan', { sender: MEMBER });
  assert.match(bodyOf(f.latest()), /Hanya admin grup asal atau owner/);
  assert.equal(options(f.latest()).some((item) => item.display_text?.includes('Kelas')), false);
  await f.send('.pengumuman daftar', { sender: OWNER });
  const text = f.texts.at(-1).text;
  assert.ok(text.includes(OWNED) && text.includes(JOINED));
  assert.equal(text.includes(STRANGER) || text.includes('Rahasia'), false);
  assert.equal(text.includes(ADMINED), false);
});

test('group chooser is a native bottom-sheet that pages beyond ten groups and offers only sheet and Back', async () => {
  const f = await fixture();
  for (let i = 1; i <= 12; i++) f.groups[`71000${String(i).padStart(2, '0')}@g.us`] = {
    subject: `Praktikum Sistem Terdistribusi Kelas ${i}`, participants: [{ id: BOT }, { id: OWNER }]
  };
  await f.send('.start', { from: OWNER });
  await f.click(f.latest(), 'Pilih grup', { sender: OWNER, from: OWNER });
  const first = f.latest();
  const sheet = contentOf(first).interactiveMessage.nativeFlowMessage.buttons.find((button) => button.name === 'single_select');
  assert.ok(sheet, 'groups must be offered as a single_select sheet');
  const rows = JSON.parse(sheet.buttonParamsJson).sections[0].rows;
  assert.equal(rows.length, 10);
  assert.ok(rows.every((row) => row.title.length <= 24));
  assert.equal(rows.at(-1).title, 'Halaman berikutnya');
  assert.equal(new Set(rows.map((row) => row.title)).size, rows.length);
  const { seen } = await f.reachable(OWNER, OWNER);
  assert.equal(seen.filter((title) => /Kelas|Praktikum/.test(title)).length >= 15, true);
  assert.equal(seen.some((title) => /Rahasia/.test(title)), false);
  // Only the sheet and Back: no duplicate plain-button copy of the choices.
  const names = contentOf(first).interactiveMessage.nativeFlowMessage.buttons.map((button) => button.name);
  assert.deepEqual(names, ['single_select', 'quick_reply']);
});
