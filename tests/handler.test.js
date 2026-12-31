const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-handler-'));
process.env.VCLASS_DATA_DIR = directory;
process.env.VCLASS_OWNER_NUMBER = '628111111111';
process.env.VCLASS_BOT_NUMBER = '628555555555';
const handle = require('../case');
const owner = '628111111111@s.whatsapp.net';
const ownerLid = '987654321012345@lid';
const bot = '628555555555@s.whatsapp.net';
const admin = '6281000000001@s.whatsapp.net';
const member = '6281000000002@s.whatsapp.net';
const group = '123456@g.us';
let sequence = 0;

test.after(() => fs.rmSync(directory, { recursive: true, force: true }));
function fixture({ sender = member, from = group, botAdmin = true, status = '200' } = {}) {
  const sent = [];
  const changes = [];
  const metadata = { subject: 'Kelas Uji', participants: [
    { id: bot, admin: botAdmin ? 'admin' : null },
    { id: admin, admin: 'admin' },
    { id: member, admin: null },
    { id: owner, lid: ownerLid, admin: null }
  ] };
  const socket = {
    user: { id: bot },
    onWhatsApp: async () => [{ jid: owner, exists: true, lid: ownerLid }],
    groupMetadata: async () => metadata,
    groupFetchAllParticipating: async () => ({ [group]: metadata }),
    groupParticipantsUpdate: async (_group, ids, action) => { changes.push({ ids, action }); return [{ status }]; },
    groupAcceptInvite: async (code) => { changes.push({ invite: code }); },
    groupLeave: async (id) => { changes.push({ leave: id }); },
    readMessages: async () => { changes.push({ read: true }); },
    relayMessage: async (to, content) => { sent.push({ to, content }); },
    sendMessage: async (to, content, options) => { sent.push({ to, content, options }); return { key: { id: 'reply' } }; }
  };
  async function run(text, contextInfo) {
    const msg = {
      key: { remoteJid: from, participant: from.endsWith('@g.us') ? sender : undefined, id: `handler-${++sequence}`, fromMe: false },
      message: contextInfo ? { extendedTextMessage: { text, contextInfo } } : { conversation: text }
    };
    await handle(socket, msg);
    return sent.map((entry) => {
      const content = entry.content.viewOnceMessage?.message || entry.content;
      return content.text || content.caption
        || `${content.interactiveMessage?.header?.title || content.listMessage?.title || ''}\n${content.interactiveMessage?.body?.text || content.listMessage?.description || ''}`;
    }).join('\n');
  }
  return { socket, sent, changes, run };
}

test('owner DM retains class management while other private users enter only their personal assistant', async () => {
  const allowed = fixture({ from: ownerLid });
  assert.match(await allowed.run('.menu'), /VCLASS/i);
  const unknown = fixture({ from: '111@lid' });
  await unknown.run('.menu');
  const preview = await unknown.run('.catatan tambah Catatan-Rahasia-Aktor-A | - | Isi pribadi aktor A');
  const token = /konfirmasi ([a-f0-9]{16})/.exec(preview)?.[1];
  assert.ok(token);
  await unknown.run(`konfirmasi ${token}`);
  assert.match(await unknown.run('.catatan'), /Catatan-Rahasia-Aktor-A/);
  assert.ok(unknown.sent.every((entry) => entry.to === '111@lid'));
  assert.deepEqual(unknown.changes, []);
  const bypass = fixture({ from: '119780919833399912@lid' });
  const output = await bypass.run('.listgc');
  assert.doesNotMatch(output, /Kelas Uji/);
  assert.doesNotMatch(await bypass.run('.catatan'), /Catatan-Rahasia-Aktor-A/);
  assert.ok(bypass.sent.every((entry) => entry.to === '119780919833399912@lid'));
  assert.deepEqual(bypass.changes, []);
});

test('member can calculate and get status; invalid formula cannot evaluate arbitrary code', async () => {
  const user = fixture();
  assert.match(await user.run('.calc (25 * 4) / 2'), /50/);
  const invalid = fixture();
  assert.match(await invalid.run('.calc process.exit()'), /tidak valid/);
  assert.match(await fixture().run('.calc 1/0'), /tidak valid/);
  assert.match(await fixture().run('.ping'), /Pong/);
});

test('group role checks reject quoted-admin impersonation, allow real admins and preserve announcement', async () => {
  const denied = fixture();
  const output = await denied.run('.kick', { participant: admin, mentionedJid: [member] });
  assert.match(output, /Akses ditolak/);
  assert.deepEqual(denied.changes, []);
  const allowed = fixture({ sender: admin });
  await allowed.run('.tagall Bawa modul praktikum');
  const reaction = allowed.sent.find((entry) => entry.content.react);
  const message = allowed.sent.find((entry) => entry.content.text);
  assert.equal(reaction.content.react.text, '⏳');
  assert.match(message.content.text, /Bawa modul praktikum/);
  assert.ok(message.content.mentions.includes(member));
});

test('membership changes protect admins and report server refusal instead of false success', async () => {
  const allowed = fixture({ sender: admin });
  assert.match(await allowed.run('.kick', { mentionedJid: [member] }), /berhasil dikeluarkan/);
  const refused = fixture({ sender: admin, status: '403' });
  const output = await refused.run('.promote', { mentionedJid: [member] });
  assert.match(output, /WhatsApp menolak/);
  assert.doesNotMatch(output, /berhasil dijadikan/);
  const protectedAdmin = fixture({ sender: owner });
  assert.match(await protectedAdmin.run('.kick', { mentionedJid: [admin] }), /tidak dapat dikeluarkan/);
});

test('antilink allows academic domains, blocks external links, and cannot activate without bot admin', async () => {
  const cannot = fixture({ sender: admin, botAdmin: false });
  assert.match(await cannot.run('.antilink on'), /Bot belum menjadi admin/);
  await fixture({ sender: admin }).run('.antilink on');
  const academic = fixture();
  await academic.run('Materi https://drive.google.com/file/d/123 dan https://vclass.co.id');
  assert.equal(academic.sent.filter((item) => item.content.delete).length, 0);
  const external = fixture();
  await external.run('Link https://notvclass.co.id.example.com/promo');
  assert.equal(external.sent.filter((item) => item.content.delete).length, 1);
  await fixture({ sender: admin }).run('.antilink off');
});

test('owner commands are not granted by group admin status and reject malicious invite domains', async () => {
  const denied = fixture({ sender: admin });
  assert.match(await denied.run('.listgc'), /Akses ditolak/);
  const user = fixture({ from: owner });
  assert.match(await user.run('.join https://evil.test/chat.whatsapp.com/abcdefghijklmnop'), /tidak valid/);
  assert.deepEqual(user.changes, []);
  assert.match(await fixture({ from: owner }).run('.listgc'), /Kelas Uji/);
});

test('owner can broadcast text without mentions and replies always quote original real messages', async () => {
  const user = fixture({ from: owner });
  await user.run('.bc Pengumpulan diperpanjang notag');
  const broadcast = user.sent.find((entry) => entry.to === group);
  assert.equal(broadcast.content.text, 'Pengumpulan diperpanjang');
  assert.deepEqual(broadcast.content.mentions || [], []);
  for (const entry of user.sent.filter((entry) => entry.to === owner && entry.content.text)) {
    assert.equal(entry.options?.quoted?.key?.remoteJid, owner);
  }
});

test('auto-read never reads outsider DMs and read-receipt errors do not disable commands', async () => {
  await fixture({ from: owner }).run('.autoread on');
  try {
    const outsider = fixture({ from: '111@lid' });
    await outsider.run('.menu');
    assert.deepEqual(outsider.changes, []);
    const user = fixture();
    user.socket.readMessages = async () => { throw new Error('receipt unavailable'); };
    assert.match(await user.run('.calc 2+3'), /5/);
  } finally { await fixture({ from: owner }).run('.autoread off'); }
});

test('every administrative command rejects regular members before any destructive action', async () => {
  for (const command of ['kick', 'promote', 'demote', 'tagall', 'hidetag', 'ht', 'antilink', 'antipromosi',
    'bc', 'broadcast', 'listgc', 'join', 'leave', 'autoread']) {
    const user = fixture();
    assert.match(await user.run(`.${command} on`), /Akses ditolak/, command);
    assert.deepEqual(user.changes, [], command);
  }
});
