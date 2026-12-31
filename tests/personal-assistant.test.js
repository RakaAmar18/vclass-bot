const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPersonalStore, LIMITS } = require('../storage/personalStore');
const { createPersonalAssistant } = require('../storage/personalAssistant');
const { createPersonalReminders } = require('../storage/personalReminders');

const ALICE = '628111@s.whatsapp.net';
const BOB = '628222@s.whatsapp.net';
const LID = '99111@lid';
const START = Date.parse('2026-10-27T00:00:00Z');
function fixture(t, extra = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-assistant-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let now = START, serial = 0;
  const clock = () => now;
  const store = createPersonalStore({ directory, clock });
  const replies = [];
  const socket = { async sendMessage(to, payload) { const result = { key: { id: `reply-${++serial}`, remoteJid: to } }; if (!payload?.react) replies.push({ to, payload, id: result.key.id }); return result; } };
  const assistant = createPersonalAssistant({ store, clock, ...extra });
  const send = (body, actor = ALICE, rest = {}, transport = socket) => assistant.handleMessage(transport, {
    from: actor, sender: actor, senderAliases: [actor], isOwner: false, body,
    message: { conversation: body }, msg: { key: { id: `incoming-${++serial}`, remoteJid: actor } }, ...rest
  });
  function token() { const match = /konfirmasi ([a-f0-9]{16})/.exec(replies.at(-1)?.payload.text || ''); assert.ok(match, 'a pending mutation exposes a confirmation token'); return match[1]; }
  return { directory, store, assistant, socket, replies, send, token, clock, advance(ms) { now += ms; } };
}
function data(title, dueAt = null, category = 'agenda') { return { category, title, text: '', dueAt }; }
async function add(f, request, actor = ALICE, rest) { await f.send(request, actor, rest); await f.send(`konfirmasi ${f.token()}`, actor, rest); }

test('private CRUD uses actor-scoped monotonic IDs and explicit confirmation', async (t) => {
  const f = fixture(t);
  await f.send('.agenda tambah Konsultasi | 2026-10-28 08:00 WIB | bawa revisi');
  assert.deepEqual(f.store.list(ALICE), []);
  await f.send(`konfirmasi ${f.token()}`);
  assert.equal(f.store.get(ALICE, 1).dueAt, '2026-10-28 08:00 WIB');
  await f.send('.agenda edit 1 judul Konsultasi dosen');
  assert.equal(f.store.get(ALICE, 1).title, 'Konsultasi');
  await f.send(`konfirmasi ${f.token()}`);
  assert.equal(f.store.get(ALICE, 1).title, 'Konsultasi dosen');
  await f.send('.agenda selesai 1'); await f.send(`konfirmasi ${f.token()}`);
  assert.equal(f.store.get(ALICE, 1).done, true);
  await f.send('.agenda buka 1'); await f.send(`konfirmasi ${f.token()}`);
  assert.equal(f.store.get(ALICE, 1).done, false);
  await f.send('.agenda detail 1'); assert.match(f.replies.at(-1).payload.text, /bawa revisi/);
  await f.send('.agenda hapus 1'); await f.send(`konfirmasi ${f.token()}`);
  assert.deepEqual(f.store.list(ALICE), []);
  await add(f, '.catatan tambah Ide | - | rancangan eksperimen');
  assert.equal(f.store.list(ALICE)[0].id, 2);
  await add(f, '.target tambah Belajar statistik | 2026-10-29 19:00 WIB');
  assert.equal(f.store.get(ALICE, 3).category, 'study-target');
});

test('tokens cannot cross actor, chat, unrelated reply, expiry, or replay', async (t) => {
  const f = fixture(t);
  await f.send('.catatan tambah Milik Alice'); const token = f.token();
  await f.send(`konfirmasi ${token}`, BOB);
  assert.deepEqual(f.store.list(ALICE), []); assert.deepEqual(f.store.list(BOB), []);
  await f.send(`konfirmasi ${token}`, ALICE, { replyId: 'unrelated-bot-message' });
  assert.deepEqual(f.store.list(ALICE), []);
  await f.send(`konfirmasi ${token}`, ALICE);
  await f.send(`konfirmasi ${token}`, ALICE);
  assert.equal(f.store.list(ALICE).length, 1);
  await f.send('.catatan tambah Belum tersimpan'); const expired = f.token();
  f.advance(5 * 60000 + 1); await f.send(`konfirmasi ${expired}`);
  assert.equal(f.store.list(ALICE).length, 1);
  await f.send('.catatan tambah Draf PN'); const pnToken = f.token();
  await f.send(`konfirmasi ${pnToken}`, LID, { senderAliases: [LID, ALICE] });
  assert.equal(f.store.list(ALICE).length, 1);
});

test('verified PN aliases share an actor but unverified LIDs and quoted identities never merge', async (t) => {
  const f = fixture(t);
  await add(f, '.catatan tambah Nomor utama');
  await f.send('.catatan', LID);
  assert.doesNotMatch(f.replies.at(-1).payload.text, /Nomor utama/);
  await f.send('.catatan', LID, { senderAliases: [LID, ALICE] });
  assert.match(f.replies.at(-1).payload.text, /Nomor utama/);
  await f.send('.catatan', BOB, { sender: ALICE, message: { extendedTextMessage: { text: '.catatan', contextInfo: { participant: ALICE, quotedMessage: { conversation: 'private' } } } } });
  assert.doesNotMatch(f.replies.at(-1).payload.text, /Nomor utama/);
  await f.send('.catatan', BOB, { senderAliases: [BOB, ALICE] });
  assert.equal(f.store.list(BOB).length, 0);
});

test('all reads/export/reset are self-only, including owner requests', async (t) => {
  const f = fixture(t);
  await add(f, '.catatan tambah Alice secret | - | Alice details');
  await add(f, '.catatan tambah Bob secret', BOB);
  assert.equal(f.store.get(BOB, 1).title, 'Bob secret');
  await f.send('.pribadi ekspor', BOB, { isOwner: true });
  const exported = JSON.parse(f.replies.at(-1).payload.document.toString());
  assert.deepEqual(exported.items.map((row) => row.title), ['Bob secret']);
  await f.send(`.pribadi ekspor ${ALICE}`, BOB, { isOwner: true });
  assert.equal(f.replies.at(-1).payload.document, undefined);
  await f.send('.pribadi reset', BOB); const token = f.token();
  assert.equal(f.store.list(BOB).length, 1);
  await f.send(`konfirmasi ${token}`, BOB);
  assert.equal(f.store.list(BOB).length, 0); assert.equal(f.store.list(ALICE).length, 1);
  await add(f, '.catatan tambah Setelah reset', BOB);
  assert.equal(f.store.list(BOB)[0].id, 2);
});

test('natural dates require explicit date and unambiguous time, preserving partial clarification', async (t) => {
  const f = fixture(t);
  await f.send('tambah agenda konsultasi');
  assert.equal(f.store.list(ALICE).length, 0);
  await f.send('besok jam 8');
  assert.doesNotMatch(f.replies.at(-1).payload.text, /konfirmasi [a-f0-9]{16}/);
  await f.send('20:00 WIB'); await f.send(`konfirmasi ${f.token()}`);
  assert.equal(f.store.get(ALICE, 1).title, 'konsultasi');
  assert.equal(f.store.get(ALICE, 1).dueAt, '2026-10-28 20:00 WIB');
  await f.send('ingatkan saya untuk bayar besok pukul 08:00'); await f.send(`konfirmasi ${f.token()}`);
  assert.equal(f.store.get(ALICE, 2).dueAt, '2026-10-28 08:00 WIB');
  await f.send('.target tambah Belajar | 2026-02-30 08:00 WIB');
  assert.equal(f.store.list(ALICE).length, 2);
  await f.send('.agenda tambah Tidak ada waktu | besok');
  assert.doesNotMatch(f.replies.at(-1).payload.text, /konfirmasi [a-f0-9]{16}/);
  await f.send('tanpa deadline'); await f.send(`konfirmasi ${f.token()}`);
  assert.equal(f.store.get(ALICE, 3).dueAt, null);
});

test('unrelated quoted date does not consume a pending draft', async (t) => {
  const f = fixture(t);
  await f.send('tambah agenda Pertemuan');
  await f.send('besok pukul 08:00', ALICE, { replyId: 'other-person-message' });
  assert.equal(f.store.list(ALICE).length, 0);
  await f.send('besok pukul 08:00'); await f.send(`konfirmasi ${f.token()}`);
  assert.equal(f.store.get(ALICE, 1).title, 'Pertemuan');
});

test('group traffic and owner academic commands fall through, nonowner group administration does not', async (t) => {
  const f = fixture(t);
  assert.equal(await f.send('.agenda', '123@g.us'), false);
  for (const body of ['.tugas', '.materi', '.menu', 'halo', 'catat tugas kalkulus']) assert.equal(await f.send(body, ALICE, { isOwner: true }), false);
  assert.equal(f.replies.length, 0);
  assert.equal(await f.send('.onlyadmin on', BOB), true);
  assert.equal(f.store.list(BOB).length, 0);
  assert.ok(f.replies.every((row) => row.to === BOB));
  assert.equal(await f.send('.pribadi privasi', ALICE, { isOwner: true }), true);
});

test('utility context is ephemeral, actor-private, and inherited only from owned replies', async (t) => {
  // These adapters exercise context routing; calculator results remain the real implementation.
  const { parseUtility, createUtilityTools } = require('../storage/naturalUtilities');
  const f = fixture(t, { parseUtility, tools: createUtilityTools() });
  await f.send('hitung 12 + 3'); const owned = f.replies.at(-1).id;
  await f.send('hasil tadi dikali 2', ALICE, { replyId: owned });
  assert.match(f.replies.at(-1).payload.text, /30/);
  await f.send('hasil tadi dikali 2', BOB);
  assert.doesNotMatch(f.replies.at(-1).payload.text, /Hasil:.*60/);
  await f.send('hasil tadi dikali 2', ALICE, { replyId: 'unrelated' });
  assert.doesNotMatch(f.replies.at(-1).payload.text, /Hasil:.*60/);
  await f.send('hitung 10 + 2');
  f.advance(10 * 60000 + 1);
  await f.send('hasil tadi dikali 2');
  assert.doesNotMatch(f.replies.at(-1).payload.text, /Hasil:.*24/);
  assert.equal(fs.existsSync(f.store.file), false, 'utility conversations never persist raw history');
});

test('successful saves survive store recreation; corrupt and oversized files fail closed', (t) => {
  const f = fixture(t);
  f.store.add(ALICE, ALICE, data('Durable'));
  const reopened = createPersonalStore({ directory: f.directory, clock: f.clock });
  assert.equal(reopened.get(ALICE, 1).title, 'Durable');
  if (process.platform !== 'win32') assert.equal(fs.statSync(f.store.file).mode & 0o777, 0o600);
  for (const invalid of ['{broken', '{"version":1,"users":{}}', JSON.stringify({ version: 1, users: [{ actor: ALICE, recipient: '123@g.us', nextId: 1, items: [] }] }), ' '.repeat(LIMITS.fileBytes + 1)]) {
    fs.writeFileSync(f.store.file, invalid);
    assert.throws(() => reopened.list(ALICE));
    assert.throws(() => reopened.add(ALICE, ALICE, data('Must not overwrite')));
    assert.equal(fs.readFileSync(f.store.file, 'utf8'), invalid);
  }
});

test('failed atomic replace preserves original snapshot and scoped ID', (t) => {
  const f = fixture(t);
  f.store.add(ALICE, ALICE, data('Original'));
  const original = fs.readFileSync(f.store.file);
  const mock = t.mock.method(fs, 'renameSync', () => { throw new Error('disk failure'); });
  assert.throws(() => f.store.add(ALICE, ALICE, data('Not committed')));
  assert.deepEqual(fs.readFileSync(f.store.file), original);
  mock.mock.restore();
  assert.equal(f.store.add(ALICE, ALICE, data('Next')).id, 2);
  assert.deepEqual(fs.readdirSync(f.directory), ['personal.json']);
});

test('per-user counts, item length and private-recipient restrictions reject without changing saved items', (t) => {
  const f = fixture(t);
  assert.throws(() => f.store.add(ALICE, '123@g.us', data('Group')));
  assert.throws(() => f.store.add(ALICE, BOB, data('Other account')));
  assert.throws(() => f.store.add(ALICE, ALICE, data('x'.repeat(LIMITS.title + 1))));
  for (let index = 0; index < LIMITS.itemsPerUser; index++) f.store.add(ALICE, ALICE, data(`Item ${index}`));
  assert.throws(() => f.store.add(ALICE, ALICE, data('Over limit')));
  assert.equal(f.store.list(ALICE).length, LIMITS.itemsPerUser);
  assert.equal(f.store.add(BOB, BOB, data('Independent capacity')).id, 1);
});

test('failed preview send never creates a confirmable draft', async (t) => {
  const f = fixture(t);
  await f.send('.catatan tambah Unsaved', ALICE, {}, { async sendMessage() { throw new Error('offline'); } });
  await f.send('konfirmasi 0000000000000000');
  assert.equal(f.store.list(ALICE).length, 0);
});

test('reminders persist acknowledgements without completing items and isolate failed recipients', async (t) => {
  const f = fixture(t);
  f.store.add(ALICE, ALICE, data('Alice due', '2026-10-27 07:00 WIB'));
  f.store.add(BOB, BOB, data('Bob due', '2026-10-27 07:00 WIB'));
  const reminders = createPersonalReminders({ store: f.store, clock: f.clock });
  const attempts = [];
  const socket = { async sendMessage(to) { attempts.push(to); if (to === ALICE) throw new Error('recipient unavailable'); return { key: { id: 'ack-bob' } }; } };
  const stats = await reminders.deliver(socket, START);
  assert.deepEqual({ due: stats.due, attempted: stats.attempted, delivered: stats.delivered, failed: stats.failed }, { due: 2, attempted: 2, delivered: 1, failed: 1 });
  assert.equal(f.store.get(ALICE, 1).remindedAt, null);
  assert.equal(f.store.get(BOB, 1).remindedAt, START);
  assert.equal(f.store.get(BOB, 1).done, false);
  assert.deepEqual(attempts, [ALICE, BOB]);
  const reopened = createPersonalStore({ directory: f.directory, clock: f.clock });
  const next = await createPersonalReminders({ store: reopened }).deliver(f.socket, START);
  assert.equal(next.delivered, 1);
  assert.equal((await reminders.deliver(f.socket, START)).due, 0);
});

test('offline, future, completed and unacknowledged items are not marked delivered', async (t) => {
  const f = fixture(t);
  f.store.add(ALICE, ALICE, data('Due', '2026-10-27 07:00 WIB'));
  f.store.add(ALICE, ALICE, data('Future', '2026-10-28 07:00 WIB'));
  const completed = f.store.add(BOB, BOB, data('Finished', '2026-10-27 07:00 WIB'));
  f.store.update(BOB, completed.id, { done: true });
  const reminders = createPersonalReminders({ store: f.store });
  const offline = await reminders.deliver(f.socket, START, () => false);
  assert.equal(offline.skipped, 1); assert.equal(f.replies.length, 0);
  const unacked = await reminders.deliver({ async sendMessage() { return {}; } }, START);
  assert.equal(unacked.failed, 1); assert.equal(unacked.delivered, 0);
  assert.equal(f.store.get(ALICE, 1).remindedAt, null);
  assert.equal((await reminders.deliver(f.socket, START)).delivered, 1);
  assert.equal(f.replies[0].to, ALICE);
  f.store.update(ALICE, 1, { dueAt: '2026-10-27 06:59 WIB' });
  assert.equal((await reminders.deliver(f.socket, START)).delivered, 1, 'an explicit changed deadline can be reminded again');
});

test('ledger write failure exposes acknowledged but not durable delivery, allowing at-least-once replay', async (t) => {
  const f = fixture(t);
  f.store.add(ALICE, ALICE, data('Due', '2026-10-27 07:00 WIB'));
  const reminders = createPersonalReminders({ store: f.store });
  const mock = t.mock.method(fs, 'renameSync', () => { throw new Error('disk failure'); });
  const stats = await reminders.deliver(f.socket, START);
  assert.equal(stats.acknowledged, 1); assert.equal(stats.delivered, 0); assert.equal(stats.failed, 1);
  assert.equal(f.store.get(ALICE, 1).remindedAt, null);
  mock.mock.restore();
  assert.equal((await reminders.deliver(f.socket, START)).delivered, 1);
  assert.equal(f.replies.length, 2);
});

test('overlapping ticks do not duplicate private sends and corruption sends nothing', async (t) => {
  const f = fixture(t);
  f.store.add(ALICE, ALICE, data('Due', '2026-10-27 07:00 WIB'));
  const reminders = createPersonalReminders({ store: f.store });
  let release;
  const first = reminders.deliver({ sendMessage() { return new Promise((resolve) => { release = () => resolve({ key: { id: 'ack' } }); }); } }, START);
  // deliver checks connectivity asynchronously before sending.
  await Promise.resolve();
  assert.equal((await reminders.deliver(f.socket, START)).busy, true);
  release(); await first;
  fs.writeFileSync(f.store.file, '{bad');
  const corrupt = await reminders.deliver(f.socket, START);
  assert.equal(corrupt.errors, 1); assert.equal(f.replies.length, 0);
});

test('corruption between preview and confirmation never claims saved or replaces the damaged file', async (t) => {
  const f = fixture(t);
  await f.send('.catatan tambah Pending');
  const token = f.token();
  fs.writeFileSync(f.store.file, '{broken original');
  await f.send(`konfirmasi ${token}`);
  assert.equal(fs.readFileSync(f.store.file, 'utf8'), '{broken original');
  assert.doesNotMatch(f.replies.at(-1).payload.text, /Tersimpan pada akun/);
  assert.equal(f.replies.at(-1).payload.document, undefined);
});

test('natural explicit no-deadline requests save only the named item after confirmation', async (t) => {
  const f = fixture(t);
  await f.send('tambah agenda Baca buku tanpa deadline');
  assert.deepEqual(f.store.list(ALICE), []);
  await f.send(`konfirmasi ${f.token()}`);
  assert.equal(f.store.get(ALICE, 1).title, 'Baca buku');
  assert.equal(f.store.get(ALICE, 1).dueAt, null);
});

test('owner natural utilities run once with real source availability while administration falls through', async (t) => {
  const { parseUtility, createUtilityTools } = require('../storage/naturalUtilities');
  const seen = [];
  const f = fixture(t, { parseUtility(request, prior, metadata) { seen.push({ request, prior, metadata }); return parseUtility(request, prior, metadata); }, tools: createUtilityTools() });
  assert.equal(await f.send('hitung 12 + 3', ALICE, { isOwner: true }), true);
  assert.match(f.replies.at(-1).payload.text, /Hasil:.*15/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].metadata.hasSource, false);
  const owned = f.replies.at(-1);
  await f.send('hasil tadi dikali 2', ALICE, { isOwner: true, message: { extendedTextMessage: { text: 'hasil tadi dikali 2', contextInfo: { stanzaId: owned.id, quotedMessage: { conversation: owned.payload.text } } } } });
  assert.equal(seen.length, 2);
  assert.equal(seen[1].metadata.hasSource, false);
  assert.match(f.replies.at(-1).payload.text, /Hasil:.*30/);
  await f.send('hitung 2 + 3', ALICE, { isOwner: true, message: { extendedTextMessage: { text: 'hitung 2 + 3', contextInfo: { stanzaId: 'external-source', participant: BOB, quotedMessage: { conversation: 'Materi yang dipilih pengguna untuk dibaca.' } } } } });
  assert.equal(seen.at(-1).metadata.hasSource, true);
  await f.send('hitung 2 + 3', ALICE, { isOwner: true, message: { imageMessage: { caption: 'hitung 2 + 3' } } });
  assert.equal(seen.at(-1).metadata.hasSource, true);
  const count = seen.length;
  assert.equal(await f.send('.tugas', ALICE, { isOwner: true }), false);
  assert.equal(await f.send('.materi', ALICE, { isOwner: true }), false);
  assert.equal(seen.length, count);
  assert.equal(fs.existsSync(f.store.file), false);
});

test('long private previews and details are split without losing data and every preview chunk is reply-owned', async (t) => {
  const f = fixture(t);
  const detail = 'x'.repeat(4000);
  await f.send(`.catatan tambah Catatan panjang | - | ${detail}`);
  const first = f.replies[0];
  assert.ok(f.replies.length > 1);
  assert.ok(f.replies.every((row) => row.payload.text.length <= 3500));
  await f.send(`konfirmasi ${f.token()}`, ALICE, { replyId: first.id });
  assert.equal(f.store.get(ALICE, 1).text, detail);
  const start = f.replies.length;
  await f.send('.catatan detail 1');
  const chunks = f.replies.slice(start);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((row) => row.payload.text.length <= 3500));
  assert.equal((chunks.map((row) => row.payload.text).join('').match(/x/g) || []).length, 4000);
});

test('replying to an older owned utility answer cannot borrow the latest unrelated result', async (t) => {
  const f = fixture(t);
  await f.send('hitung 12 + 3');
  const old = f.replies.at(-1).id;
  await f.send('hitung 4 + 5');
  await f.send('hasil tadi dikali 2', ALICE, { replyId: old });
  assert.doesNotMatch(f.replies.at(-1).payload.text, /Hasil:.*18/);
});

test('a new socket cannot inherit an old socket utility context for the same actor', async (t) => {
  const f = fixture(t);
  await f.send('hitung 6 + 7');
  await f.send('hasil tadi dikali 2', ALICE, {}, { ...f.socket });
  assert.doesNotMatch(f.replies.at(-1).payload.text, /Hasil:.*26/);
});
