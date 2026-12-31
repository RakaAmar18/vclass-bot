const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-evaluation-flow-'));
const NOW = Date.parse('2026-10-22T00:00:00Z');
const BOT = '628555555555@s.whatsapp.net', OWNER = '628111111111@s.whatsapp.net';
const ADMIN = '6281000000001@s.whatsapp.net', MEMBER = '6281000000002@s.whatsapp.net';
let handle, database, evaluation, sequence = 0, groupSequence = 0;
test.before(() => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  process.env.VCLASS_DATA_DIR = directory;
  process.env.VCLASS_OWNER_NUMBER = '628111111111';
  process.env.VCLASS_BOT_NUMBER = '628555555555';
  handle = require('../case');
  database = require('../database/dbManager');
  evaluation = require('../storage/conversationEvaluation').evaluation;
});
test.beforeEach(() => mock.timers.setTime(NOW));
test.after(() => { evaluation.stopMaintenance(); mock.timers.reset(); fs.rmSync(directory, { recursive: true, force: true }); });

async function fixture() {
  const { proto } = await import('@whiskeysockets/baileys');
  const group = `${970000 + ++groupSequence}@g.us`, other = `${980000 + groupSequence}@g.us`;
  const metadata = { subject: 'Grup evaluasi', participants: [{ id: BOT }, { id: OWNER }, { id: ADMIN, admin: 'admin' }, { id: MEMBER }] };
  const groups = { [group]: metadata, [other]: metadata }, sent = [], panels = [];
  const socket = {
    user: { id: BOT }, onWhatsApp: async () => [{ jid: OWNER, exists: true }],
    groupMetadata: async (id) => groups[id], groupFetchAllParticipating: async () => groups,
    sendMessage: async (to, content, options) => {
      const id = `ev-out-${++sequence}`;
      const item = { to, content, options, id, message: content.text ? { conversation: content.text } : content };
      sent.push(item);
      return { key: { remoteJid: to, id } };
    },
    relayMessage: async (to, message, options) => panels.push({ to, id: options.messageId, message: proto.Message.decode(proto.Message.encode(message).finish()) })
  };
  async function send(text, { sender = ADMIN, from = group, mentions = null, replyTo } = {}) {
    const contextInfo = { ...(mentions ? { mentionedJid: mentions } : {}), ...(replyTo ? { stanzaId: replyTo.id, participant: BOT, quotedMessage: replyTo.message } : {}) };
    await handle(socket, {
      key: { remoteJid: from, participant: from.endsWith('@g.us') ? sender : undefined, id: `ev-in-${++sequence}`, fromMe: false },
      message: mentions || replyTo ? { extendedTextMessage: { text, contextInfo } } : { conversation: text }
    });
  }
  const texts = () => sent.filter((item) => item.content.text);
  return { group, other, socket, sent, panels, send, texts, latestText: () => texts().at(-1), rows: () => evaluation.store.list(group) };
}

test('disabled evaluation and ordinary group/private chats create no evaluation files', async () => {
  const f = await fixture();
  database.setGroupSettings(f.group, { evaluationEnabled: false });
  await f.send('pesan biasa dengan RahasiaOrang 081234567890');
  await f.send('@vclass tolong jelaskan RahasiaOrang', { mentions: [BOT] });
  await f.send('.perintah-tidak-ada');
  await f.send('.evaluasi status');
  await f.send('@vclass pesan rahasia', { from: MEMBER, mentions: [BOT], sender: MEMBER });
  assert.equal(database.getGroupSettings(f.group).evaluationEnabled, false);
  assert.equal(fs.existsSync(path.join(directory, 'evaluation')), false);
  assert.deepEqual(f.rows(), []);
  assert.equal(fs.existsSync(path.join(directory, 'evaluation')), false);
});

test('actual admin consent announces publicly before enabling and a failed notice leaves collection off', async () => {
  const f = await fixture();
  database.setGroupSettings(f.group, { evaluationEnabled: false });
  await f.send('.evaluasi on', { sender: MEMBER });
  assert.notEqual(database.getGroupSettings(f.group).evaluationEnabled, true);
  database.setGroupSettings(f.group, { academicAccess: 'onlypj' });
  const original = f.socket.sendMessage;
  let notice = false;
  f.socket.sendMessage = async (to, content, options) => {
    if (!notice && to === f.group && content.text) {
      assert.notEqual(database.getGroupSettings(f.group).evaluationEnabled, true);
      notice = true;
    }
    return original(to, content, options);
  };
  await f.send('.evaluasi on');
  assert.equal(notice, true);
  assert.equal(database.getGroupSettings(f.group).evaluationEnabled, true);
  assert.equal(f.rows().length, 0);
  const failed = await fixture();
  const send = failed.socket.sendMessage;
  let reject = true;
  failed.socket.sendMessage = async (to, content, options) => {
    if (reject && to === failed.group && content.text) { reject = false; throw new Error('notice rejected'); }
    return send(to, content, options);
  };
  await failed.send('.evaluasi on');
  assert.notEqual(database.getGroupSettings(failed.group).evaluationEnabled, true);
  assert.deepEqual(failed.rows(), []);
});

test('only directed problem signals persist and both free values and identifiers are minimized', async () => {
  const f = await fixture();
  await f.send('.evaluasi on');
  await f.send('NamaRahasia 081234567890 email rahasia@example.com');
  await f.send('@oranglain kalimat tak dikenal', { mentions: [MEMBER] });
  await f.send('@vclass hal yang tidak dikenal', { from: MEMBER, sender: MEMBER, mentions: [BOT] });
  await f.send('@vclass tugas hari ini apa?', { sender: MEMBER, mentions: [BOT] });
  assert.equal(f.rows().length, 0);
  await f.send('@vclass jelaskan XYZNamaRahasia https://private.example.com/secret 081234567890 password=besok', { sender: MEMBER, mentions: [BOT] });
  const rows = f.rows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'unknown');
  const raw = fs.readFileSync(path.join(directory, 'evaluation', 'evaluation.json'), 'utf8');
  for (const value of ['XYZNamaRahasia', 'private.example.com', '081234567890', 'password=besok', MEMBER, f.group]) assert.equal(raw.includes(value), false, value);
  const parsed = JSON.stringify(rows[0].parsed);
  assert.equal(parsed.includes('XYZNamaRahasia') || parsed.includes('secret'), false);
});

test('manual feedback is tied to the same actor/group and a real owned bot response, never quoted text', async () => {
  const f = await fixture();
  await f.send('.evaluasi on');
  await f.send('@vclass tugas hari ini apa?', { sender: ADMIN, mentions: [BOT] });
  const adminAnswer = f.latestText();
  await f.send('.salah ingin melihat tugas besok', { sender: MEMBER, replyTo: adminAnswer });
  assert.equal(f.rows().length, 0);
  await f.send('@vclass tugas besok apa?', { sender: MEMBER, mentions: [BOT] });
  const ownAnswer = f.latestText();
  await f.send('.salah ingin melihat tugas hari ini', { sender: MEMBER, replyTo: adminAnswer });
  assert.equal(f.rows().length, 0);
  await f.send('.salah ingin melihat tugas hari ini', { sender: MEMBER, replyTo: ownAnswer });
  const rows = f.rows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'report');
  assert.ok(rows[0].expected);
  await f.send('.salah laporan ulang', { sender: MEMBER });
  assert.equal(f.rows().length, 1);
  await f.send('.salah ingin membaca', { sender: MEMBER, from: f.other });
  assert.equal(evaluation.store.list(f.other).length, 0);
  mock.timers.setTime(NOW + 10 * 60 * 1000 + 1);
  await f.send('.salah ingin membaca', { sender: ADMIN });
  assert.equal(f.rows().length, 1);
});

test('normal draft field completion is not unknown and a preview correction records a structural correction', async () => {
  const f = await fixture();
  await f.send('.evaluasi on');
  await f.send('@vclass catat tugas JudulSangatRahasia matkul MatkulRahasia deadline besok jam 23:59', { mentions: [BOT] });
  assert.equal(f.rows().length, 0);
  await f.send('judul RevisiSangatRahasia\nlihat tugas besok', { replyTo: f.panels.at(-1) });
  const rows = f.rows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'correction');
  assert.equal(rows[0].parsed.action, 'task-add');
  const serialized = JSON.stringify(rows);
  assert.equal(serialized.includes('RevisiSangatRahasia') || serialized.includes('JudulSangatRahasia'), false);
  assert.equal(rows[0].input.includes('lihat tugas besok'), false);
  assert.equal(database.getTasks(f.group).length, 0);
});

test('sample reading, export and human labels are owner-DM-only and cannot train or mutate bot tasks', async () => {
  const f = await fixture();
  await f.send('.evaluasi on');
  await f.send('@vclass hal aneh XYZNamaRahasia', { sender: MEMBER, mentions: [BOT] });
  const sample = f.rows()[0];
  await f.send('.evaluasi daftar', { sender: OWNER });
  assert.equal(f.latestText().content.text.includes(sample.id), false);
  assert.equal(f.sent.some((item) => item.to === f.group && item.content.document), false);
  await f.send(`.evaluasi daftar | ${f.group}`, { from: MEMBER, sender: MEMBER });
  const memberReplies = f.sent.filter((item) => item.to === MEMBER);
  assert.equal(memberReplies.some((item) => item.content.document || item.content.text?.includes(sample.id)), false);
  await f.send(`.evaluasi daftar | ${f.group}`, { from: OWNER, sender: OWNER });
  assert.ok(f.latestText().content.text.includes(sample.id));
  await f.send(`.evaluasi label ${sample.id} | task-add | ${f.group}`, { from: OWNER, sender: OWNER });
  assert.equal(f.rows()[0].review.label, 'task-add');
  await f.send(`.evaluasi ekspor | ${f.group}`, { from: OWNER, sender: OWNER });
  const file = f.sent.findLast((item) => item.content.document);
  assert.equal(file.to, OWNER);
  const exported = JSON.parse(file.content.document.toString('utf8'));
  assert.equal(exported.samples[0].reviewed, true);
  assert.equal(exported.samples[0].group, undefined);
  assert.equal(exported.samples[0].actor, undefined);
  assert.equal(JSON.stringify(exported).includes('XYZNamaRahasia'), false);
  await f.send('@vclass hal aneh XYZNamaRahasia', { sender: MEMBER, mentions: [BOT] });
  assert.equal(database.getTasks(f.group).length, 0);
  assert.equal(f.rows().at(-1).kind, 'unknown');
});

test('off withdraws collection and purges only the selected group plus its recent interaction memory', async () => {
  const f = await fixture();
  for (const from of [f.group, f.other]) {
    await f.send('.evaluasi on', { from });
    await f.send('@vclass hal aneh XYZNamaRahasia', { from, mentions: [BOT] });
  }
  assert.equal(f.rows().length, 1);
  assert.equal(evaluation.store.list(f.other).length, 1);
  await f.send('.evaluasi off');
  assert.equal(database.getGroupSettings(f.group).evaluationEnabled, false);
  assert.deepEqual(f.rows(), []);
  assert.equal(evaluation.store.list(f.other).length, 1);
  await f.send('.evaluasi on');
  await f.send('.salah saya ingin melihat tugas');
  assert.deepEqual(f.rows(), []);
});

test('evaluation storage failure does not suppress or replace the actual bot response with sensitive errors', async () => {
  const f = await fixture();
  await f.send('.evaluasi on');
  const original = evaluation.store.add;
  evaluation.store.add = () => { throw new Error('TOP_SECRET /private/session/credentials'); };
  try {
    await f.send('@vclass hal aneh XYZNamaRahasia', { sender: MEMBER, mentions: [BOT] });
    const answer = f.latestText();
    assert.equal(answer.content.text.includes('TOP_SECRET') || answer.content.text.includes('/private/session'), false);
    assert.equal(answer.options.quoted.key.remoteJid, f.group);
  } finally { evaluation.store.add = original; }
});
