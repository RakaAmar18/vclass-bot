const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const language = require('../storage/naturalLanguage');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-natural-'));
const NOW = Date.parse('2026-10-21T00:00:00Z'); // Wednesday 07:00 WIB.
const BOT = '628555555555@s.whatsapp.net';
const BOT_LID = '999000111@lid';
const ADMIN = '6281000000001@s.whatsapp.net';
const MEMBER = '6281000000002@s.whatsapp.net';
const TARGET = '628123456789@s.whatsapp.net';
let handle, database, sequence = 0, groupSequence = 0;

test.before(() => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  process.env.VCLASS_DATA_DIR = directory;
  process.env.VCLASS_OWNER_NUMBER = '628111111111';
  process.env.VCLASS_BOT_NUMBER = '628555555555';
  handle = require('../case');
  database = require('../database/dbManager');
});
test.beforeEach(() => mock.timers.setTime(NOW));
test.after(() => { mock.timers.reset(); fs.rmSync(directory, { recursive: true, force: true }); });

async function fixture() {
  const { proto } = await import('@whiskeysockets/baileys');
  const group = `${900000 + ++groupSequence}@g.us`;
  const metadata = { subject: 'Kelas bahasa alami', participants: [
    { id: BOT }, { id: ADMIN, admin: 'admin' }, { id: MEMBER }, { id: TARGET, notify: 'Amar' }
  ] };
  const packets = [], texts = [];
  const socket = {
    user: { id: BOT, lid: BOT_LID }, onWhatsApp: async () => [],
    groupMetadata: async () => metadata,
    groupFetchAllParticipating: async () => ({ [group]: metadata }),
    relayMessage: async (to, content, options) => packets.push({ to, id: options.messageId, message: proto.Message.decode(proto.Message.encode(content).finish()) }),
    sendMessage: async (to, content) => {
      const id = `plain-${++sequence}`;
      if (content.text) texts.push({ to, text: content.text, id, message: { conversation: content.text } });
      return { key: { remoteJid: to, id } };
    }
  };
  async function send(text, { sender = ADMIN, from = group, mentions = [BOT], replyTo, participantPn } = {}) {
    const contextInfo = { ...(mentions === null ? {} : { mentionedJid: mentions }), ...(replyTo ? { stanzaId: replyTo.id, participant: BOT, quotedMessage: replyTo.message } : {}) };
    await handle(socket, {
      key: { remoteJid: from, participant: from.endsWith('@g.us') ? sender : undefined, participantPn, id: `nl-${++sequence}`, fromMe: false },
      message: mentions === null && !replyTo ? { conversation: text } : { extendedTextMessage: { text, contextInfo } }
    });
  }
  function buttons(packet = packets.at(-1)) {
    return packet.message.interactiveMessage.nativeFlowMessage.buttons.map((button) => JSON.parse(button.buttonParamsJson));
  }
  async function click(text, { packet = packets.at(-1), sender = ADMIN, from = group, sourceId = packet.id } = {}) {
    const button = buttons(packet).find((entry) => entry.display_text === text);
    assert.ok(button, `missing confirmation action: ${text}`);
    await handle(socket, {
      key: { remoteJid: from, participant: sender, id: `nl-click-${++sequence}`, fromMe: false },
      message: { interactiveResponseMessage: {
        contextInfo: { stanzaId: sourceId }, nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: button.id }) }
      } }
    });
  }
  const tasks = () => database.getTasks(group, { includeDone: true });
  return { socket, group, metadata, packets, texts, send, click, buttons, tasks, latest: () => packets.at(-1) };
}

test('Indonesian question variations and small intent typos select the intended live-data query', () => {
  for (const [text, line] of [
    ['tugas hari ini apa?', '.tugas hariini'], ['TUGSA hri ini ada gak?', '.tugas hariini'],
    ['tugasnya hariini apa aja', '.tugas hariini'], ['apakah ada tugas yang deadline nya dekat?', '.tugas dekat'],
    ['dedline yang deket apa?', '.tugas dekat'], ['tgs bsk apa ya', '.tugas besok'],
    ['deadline hari ini ada?', '.tugas deadline-hariini'], ['tugas minggu ini apa?', '.tugas mingguini'],
    ['jadwal pratikum besok jam berapa?', '.jadwal besok'], ['praktikumnya hari ini jam berapa?', '.jadwal'],
    ['lihat tugas T12', '.tugas T12'], ['praktikum P3 di ruang mana?', '.praktikum P3'],
    ['siapa penanggung jawab matkul?', '.pj list'], ['tugas yang harus dicatat apa?', '.tugas semua']
  ]) assert.deepEqual(language.classify(text), { kind: 'read', line }, text);
  assert.equal(language.classify('tugas hari ini atau besok?').kind, 'clarify');
  assert.equal(language.classify('tugas di grup lain apa?').kind, 'clarify');
  assert.equal(language.classify('buatkan kopi').kind, 'unknown');
  assert.equal(language.classify('jangan catat tugas itu').kind, 'cancel');
});

test('write parsing preserves actual fields and requires explicit date/time rather than fabricated defaults', () => {
  let parsed = language.parseWrite('task-add', 'catat tugas ERD untuk matkul Basis Data deadline nya besok jam 23.59 pengumpulan di mailto:dosen@example.com catatan PDF', {}, NOW);
  assert.deepEqual([parsed.data.title, parsed.data.course, parsed.data.submission, parsed.data.notes], ['ERD', 'Basis Data', 'mailto:dosen@example.com', 'PDF']);
  assert.equal(language.resolveDeadline(parsed.data, NOW), '2026-10-22 23:59');
  parsed = language.parseWrite('task-add', 'catat tugas ERD matkul Basis Data deadline besok', {}, NOW);
  assert.equal(language.resolveDeadline(parsed.data, NOW), null);
  parsed = language.parseWrite('task-add', 'jam 00:00', parsed.data, NOW, 'time');
  assert.equal(language.resolveDeadline(parsed.data, NOW), '2026-10-22 00:00');
  const invalid = language.parseWrite('task-add', 'deadline 2026-02-30 jam 24:00', parsed.data, NOW);
  assert.ok(invalid.errors.length);
  assert.equal(language.resolveDeadline(invalid.data, NOW), null);
});

test('daily routine bounds and named/relative deadlines do not silently reuse stale dates', () => {
  let parsed = language.parseWrite('task-add', 'catat tugas harian judul Logbook matkul PPSI deadline tanpa batas', {}, NOW);
  assert.equal(parsed.data.daily, true);
  assert.equal(language.resolveDeadline(parsed.data, NOW), '');
  parsed = language.parseWrite('task-add', 'deadline 25 Oktober 2026 jam 8 malam', parsed.data, NOW);
  assert.equal(language.resolveDeadline(parsed.data, NOW), '2026-10-25 20:00');
  const friday = language.parseWrite('task-add', 'catat tugas ERD matkul PPSI deadline Jumat pukul 21:00', {}, NOW);
  assert.equal(language.resolveDeadline(friday.data, NOW), '2026-10-23 21:00');
});

test('group questions require a real direct mention while private users cannot read class data through a mention', async () => {
  const f = await fixture();
  await f.send('@vclass tugas hari ini apa?', { mentions: null, sender: MEMBER });
  await f.send('@628123456789 tugas hari ini apa?', { mentions: [TARGET], sender: MEMBER });
  await f.send('tugas hari ini apa?', { mentions: [], sender: MEMBER, replyTo: { id: 'unrelated', message: { extendedTextMessage: { text: '@vclass', contextInfo: { mentionedJid: [BOT] } } } } });
  assert.deepEqual(f.texts, []);
  assert.deepEqual(f.packets, []);
  const item = database.addTask(f.group, { matkul: 'PPSI', judul: 'Deadline hari ini', deadline: '2026-10-21 23:59' });
  await f.send('@vclass tugas hari ini apa?', { from: MEMBER, mentions: [BOT] });
  assert.equal(f.texts.some((reply) => reply.to === MEMBER && reply.text.includes(item.judul)), false);
  assert.equal(f.packets.some((reply) => reply.to === MEMBER), false);
  await f.send('@999000111 tugas hari ini apa?', { mentions: [BOT_LID], sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(item.judul));
  assert.equal(f.texts.at(-1).to, f.group);
});

test('tagged reading uses current group data and never leaks tasks from another class', async () => {
  const f = await fixture();
  database.addTask(f.group, { matkul: 'PPSI', judul: 'Tugas kelas ini', deadline: '2026-10-22 23:59' });
  database.addTask('999999@g.us', { matkul: 'Rahasia', judul: 'Rahasia kelas lain', deadline: '2026-10-21 23:59' });
  await f.send('@vclass ada tugas deadline dekat?', { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes('Tugas kelas ini'));
  assert.equal(f.texts.at(-1).text.includes('Rahasia kelas lain'), false);
});

test('natural task creation needs confirmation and duplicate clicks cannot create two records', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas ERD matkul Basis Data deadline besok jam 23.59 pengumpulan di dosen@example.com catatan PDF');
  assert.deepEqual(f.tasks(), []);
  const preview = f.latest();
  assert.ok(preview.message.interactiveMessage.body.text.includes('22 Okt 2026 23:59 WIB'));
  await f.click('Konfirmasi');
  assert.equal(f.tasks().length, 1);
  assert.deepEqual([f.tasks()[0].judul, f.tasks()[0].matkul, f.tasks()[0].deadline, f.tasks()[0].link, f.tasks()[0].catatan],
    ['ERD', 'Basis Data', '2026-10-22 23:59 WIB', 'mailto:dosen@example.com', 'PDF']);
  await f.click('Konfirmasi', { packet: preview });
  assert.equal(f.tasks().length, 1);
});

test('missing course and deadline are collected only from the initiating member replying to the right prompt', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas ERD');
  const first = f.latest();
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  await f.send('Basis Data', { replyTo: first, mentions: [], sender: MEMBER });
  assert.equal(f.latest().id, first.id);
  await f.send('matkul Basis Data', { replyTo: first, mentions: [] });
  await f.send('deadline besok', { replyTo: f.latest(), mentions: [] });
  const missingTime = f.latest();
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  await f.send('jam 21:00', { replyTo: missingTime, mentions: [] });
  assert.deepEqual(f.tasks(), []);
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].deadline, '2026-10-22 21:00 WIB');
});

test('PJ assignment accepts an actual named tag, asks for course, and persists verified member identity only after confirmation', async () => {
  const f = await fixture();
  await f.send('@vclass jadikan @Amar sebagai PJ', { mentions: [BOT, TARGET] });
  assert.deepEqual(database.getGroupSettings(f.group).pj, []);
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  await f.send('matkul Basis Data', { replyTo: f.latest(), mentions: [] });
  assert.deepEqual(database.getGroupSettings(f.group).pj, []);
  await f.click('Konfirmasi');
  assert.deepEqual(database.getGroupSettings(f.group).pj, [{ matkul: 'Basis Data', jids: [TARGET] }]);
});

test('local phone forms resolve to actual group members and ambiguous multiple tags cannot be saved', async () => {
  const f = await fixture();
  await f.send('@vclass jadikan @08123456789 sebagai PJ matkul PPSI');
  await f.click('Konfirmasi');
  assert.equal(database.getGroupSettings(f.group).pj[0].jids[0], TARGET);
  await f.send('@vclass jadikan @Amar dan @Lain sebagai PJ matkul Jaringan', { mentions: [BOT, TARGET, MEMBER] });
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  assert.equal(database.getGroupSettings(f.group).pj.length, 1);
});

test('confirmation rechecks current roles and onlypj/onlyadmin rules; ordinary users cannot bypass them through natural chat', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas ERD matkul PPSI deadline besok jam 23:59');
  f.metadata.participants.find((entry) => entry.id === ADMIN).admin = null;
  await f.click('Konfirmasi');
  assert.deepEqual(f.tasks(), []);
  f.metadata.participants.find((entry) => entry.id === ADMIN).admin = 'admin';
  database.setGroupSettings(f.group, { academicAccess: 'onlypj' });
  await f.send('@vclass catat tugas ERD matkul PPSI deadline besok jam 23:59');
  await f.click('Konfirmasi');
  assert.deepEqual(f.tasks(), []);
  database.setGroupSettings(f.group, { academicAccess: 'onlyadmin', pj: [{ matkul: 'PPSI', jids: [MEMBER] }] });
  await f.send('@vclass catat tugas ERD matkul PPSI deadline besok jam 23:59', { sender: MEMBER });
  await f.click('Konfirmasi', { sender: MEMBER });
  assert.deepEqual(f.tasks(), []);
  await f.send('@vclass jadikan @Amar sebagai PJ matkul PPSI', { sender: MEMBER, mentions: [BOT, TARGET] });
  await f.click('Konfirmasi', { sender: MEMBER });
  assert.deepEqual(database.getGroupSettings(f.group).pj, [{ matkul: 'PPSI', jids: [MEMBER] }]);
});

test('confirmation cannot be consumed by another member, group, source message, or an expired request', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas ERD matkul PPSI deadline besok jam 23:59');
  const panel = f.latest();
  await f.click('Konfirmasi', { sender: MEMBER });
  await f.click('Konfirmasi', { from: '999998@g.us' });
  await f.click('Konfirmasi', { sourceId: 'forged' });
  assert.deepEqual(f.tasks(), []);
  mock.timers.setTime(NOW + 10 * 60 * 1000);
  await f.click('Konfirmasi', { packet: panel });
  assert.deepEqual(f.tasks(), []);
});

test('cancel and corrected drafts invalidate earlier confirmations rather than saving stale field values', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas ERD matkul PPSI deadline besok jam 23:59');
  const old = f.latest();
  await f.send('deadline lusa jam 21:00', { mentions: [], replyTo: old });
  const corrected = f.latest();
  await f.click('Konfirmasi', { packet: old });
  assert.deepEqual(f.tasks(), []);
  await f.click('Konfirmasi', { packet: corrected });
  assert.equal(f.tasks()[0].deadline, '2026-10-23 21:00 WIB');
  await f.send('@vclass catat tugas Kedua matkul PPSI deadline besok jam 23:59');
  const cancelled = f.latest();
  await f.click('Batal');
  await f.click('Konfirmasi', { packet: cancelled });
  assert.equal(f.tasks().length, 1);
});

test('a new relative-date correction after midnight uses the correction date, not the original request date', async () => {
  const f = await fixture();
  mock.timers.setTime(NOW + (16 * 60 + 58) * 60000); // Oct 21, 23:58 WIB.
  await f.send('@vclass catat tugas ERD matkul PPSI deadline besok jam 23:59');
  const first = f.latest();
  mock.timers.setTime(NOW + (17 * 60 + 2) * 60000); // Oct 22, 00:02 WIB.
  await f.send('deadline besok jam 23:59', { mentions: [], replyTo: first });
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].deadline, '2026-10-23 23:59 WIB');
});

test('submission URLs containing field-label words are preserved rather than reinterpreted as task columns', async () => {
  const f = await fixture();
  const link = 'https://example.com/matkul/deadline?catatan=PDF';
  await f.send('@vclass catat tugas ERD matkul PPSI deadline besok jam 23:59 pengumpulan di ' + link);
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].matkul, 'PPSI');
  assert.equal(f.tasks()[0].link, link);
  assert.equal(f.tasks()[0].deadline, '2026-10-22 23:59 WIB');
});

test('verified actor and target PN/LID aliases preserve the same conversation without numeric-domain impersonation', async () => {
  const f = await fixture();
  const adminLid = '123456789@lid', targetLid = '777888999@lid';
  f.metadata.participants = [
    { id: BOT }, { id: adminLid, phoneNumber: ADMIN, admin: 'admin' },
    { id: MEMBER }, { id: targetLid, phoneNumber: TARGET, notify: 'Amar' }
  ];
  await f.send('@vclass jadikan @Amar sebagai PJ matkul PPSI', { mentions: [BOT, targetLid] });
  const panel = f.latest();
  await f.click('Konfirmasi', { sender: ADMIN.split('@')[0] + '@lid', packet: panel });
  assert.deepEqual(database.getGroupSettings(f.group).pj, []);
  await f.click('Konfirmasi', { sender: adminLid, packet: panel });
  assert.deepEqual(database.getGroupSettings(f.group).pj, [{ matkul: 'PPSI', jids: [TARGET] }]);
});

test('labeled clarification values may contain question words without becoming unrelated questions', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas');
  await f.send('judul Bagaimana Tugas Batal Dicatat', { replyTo: f.latest(), mentions: [] });
  await f.send('matkul Bahasa Ada', { replyTo: f.latest(), mentions: [] });
  await f.send('deadline besok jam 23:59', { replyTo: f.latest(), mentions: [] });
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].judul, 'Bagaimana Tugas Batal Dicatat');
  assert.equal(f.tasks()[0].matkul, 'Bahasa Ada');
});


test('natural PJ revocation is confirmed separately and never deletes the course tasks', async () => {
  const f = await fixture();
  database.setGroupSettings(f.group, { pj: [{ matkul: 'PPSI', jids: [TARGET] }] });
  const item = database.addTask(f.group, { matkul: 'PPSI', judul: 'Tetap tercatat', deadline: '2026-10-22 23:59' });
  await f.send('@vclass cabut @Amar sebagai PJ matkul PPSI', { mentions: [BOT, TARGET] });
  assert.equal(database.getGroupSettings(f.group).pj.length, 1);
  await f.click('Konfirmasi');
  assert.deepEqual(database.getGroupSettings(f.group).pj, []);
  assert.equal(f.tasks()[0].id, item.id);
});

test('natural daily tasks keep explicit unbounded recurrence and physical submission notes', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas harian Logbook matkul PPSI deadline tanpa batas pengumpulan di kelas catatan Bawa buku');
  assert.deepEqual(f.tasks(), []);
  await f.click('Konfirmasi');
  const item = f.tasks()[0];
  assert.equal(item.type, 'harian');
  assert.equal(item.deadline, '');
  assert.equal(item.link, '');
  assert.ok(item.catatan.includes('kelas'));
  assert.ok(item.catatan.includes('Bawa buku'));
  await f.send('@vclass tugas hari ini apa?', { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes('Logbook'));
});

test('unrecognized or ambiguous deadline corrections cannot silently confirm the old date', () => {
  const original = language.parseWrite('task-add', 'catat tugas ERD matkul PPSI deadline besok jam 23:59', {}, NOW).data;
  for (const text of ['deadline akhir semester', 'deadline 31 November jam 21:00', 'deadline besok atau lusa', 'deadline besok jam 12 malam', 'deadline nanti aja', 'deadline minggu depan jam 10']) {
    const parsed = language.parseWrite('task-add', text, original, NOW);
    assert.ok(parsed.errors.length, text);
    assert.equal(language.resolveDeadline(parsed.data, NOW), null, text);
  }
  const yearless = language.parseWrite('task-add', 'deadline 25 Oktober jam 21:00', original, NOW);
  assert.deepEqual(yearless.errors, []);
  assert.equal(language.resolveDeadline(yearless.data, NOW), '2026-10-25 21:00');
});

test('read followups keep practical context by actor and group, including actual reply keys', async () => {
  const f = await fixture();
  const friday = database.addSchedule(f.group, { day: 'Jumat', startTime: '08:00', endTime: '10:00', matkul: 'Lab Jumat', room: 'Lab 3' });
  await f.send('@vclass besok ada praktikum?', { sender: MEMBER });
  const first = f.texts.at(-1);
  await f.send('nanya kalau jumat?', { mentions: [], replyTo: first, sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(friday.matkul));
  const count = f.texts.length;
  await f.send('kalau jumat?', { mentions: null, sender: MEMBER });
  await f.send('kalau jumat?', { mentions: [], replyTo: f.texts.at(-1), sender: ADMIN });
  await f.send('kalau jumat?', { mentions: [], replyTo: f.texts.at(-1), sender: MEMBER, from: '800001@g.us' });
  assert.equal(f.texts.length, count);
  await f.send('@vclass kalau jumat?', { sender: ADMIN });
  assert.equal(f.texts.at(-1).text.includes(friday.matkul), false);
  await f.send('@vclass kalau jumat?', { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(friday.matkul));
});

test('explicit topic switch and item references never select arbitrary records from a list', async () => {
  const f = await fixture();
  const item = database.addTask(f.group, { matkul: 'PPSI', judul: 'Laporan Jumat', deadline: '2026-10-23 23:59', link: 'mailto:laporan@example.com' });
  await f.send('@vclass besok ada praktikum?');
  await f.send('@vclass tugas Jumat apa?');
  assert.ok(f.texts.at(-1).text.includes(item.judul));
  await f.send('@vclass link pengumpulannya?');
  assert.equal(f.texts.at(-1).text.includes(item.link), false);
  await f.send('@vclass lihat tugas ' + item.id);
  await f.send('link pengumpulannya?', { mentions: [], replyTo: f.texts.at(-1) });
  assert.ok(f.texts.at(-1).text.includes(item.link));
  assert.equal(f.tasks().length, 1);
});

test('expired read context cannot continue through an old quoted answer', async () => {
  const f = await fixture();
  await f.send('@vclass praktikum besok?');
  const response = f.texts.at(-1), count = f.texts.length;
  mock.timers.setTime(NOW + 10 * 60 * 1000 + 1);
  await f.send('kalau Jumat?', { mentions: [], replyTo: response });
  assert.equal(f.texts.length, count);
  await f.send('@vclass kalau Jumat?');
  assert.equal(f.texts.at(-1).text.includes('Lab'), false);
});

test('read questions can interrupt a draft without losing its fields or granting write access', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas ERD matkul PPSI');
  const prompt = f.latest();
  await f.send('@vclass praktikum Jumat?');
  await f.send('deadline besok jam 23:59', { mentions: [], replyTo: prompt });
  assert.equal(f.tasks().length, 0);
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].judul, 'ERD');
  assert.equal(f.tasks()[0].deadline, '2026-10-22 23:59 WIB');
});

test('topic clarification retains its requested date and is private to the initiating actor', async () => {
  const f = await fixture();
  const practical = database.addSchedule(f.group, { day: 'Jumat', startTime: '08:00', endTime: '10:00', matkul: 'Sesi Jumat', room: 'Lab 2' });
  database.addSchedule(f.group, { day: 'Kamis', startTime: '08:00', endTime: '10:00', matkul: 'Sesi Kamis', room: 'Lab 1' });
  await f.send('@vclass kalau Jumat?', { sender: MEMBER });
  const prompt = f.texts.at(-1), count = f.texts.length;
  await f.send('praktikum', { mentions: [], replyTo: prompt, sender: ADMIN });
  assert.equal(f.texts.length, count);
  await f.send('praktikum', { mentions: [], replyTo: prompt, sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(practical.matkul));
  assert.equal(f.texts.at(-1).text.includes('Sesi Kamis'), false);
});

test('course and week filters intersect while topic corrections drop old task references', async () => {
  const f = await fixture();
  const week = database.addTask(f.group, { matkul: 'Basis Data', judul: 'ERD pekan ini', deadline: '2026-10-23 23:59' });
  const later = database.addTask(f.group, { matkul: 'Basis Data', judul: 'ERD bulan depan', deadline: '2026-11-03 23:59' });
  const other = database.addTask(f.group, { matkul: 'Jaringan', judul: 'Paket IP', deadline: '2026-10-23 23:59' });
  const practical = database.addSchedule(f.group, { day: 'Jumat', startTime: '08:00', endTime: '10:00', matkul: 'Praktikum jaringan', room: 'Lab 3' });
  await f.send('@vclass tugas Basis Data apa?');
  assert.ok(f.texts.at(-1).text.includes(week.judul) && f.texts.at(-1).text.includes(later.judul));
  assert.equal(f.texts.at(-1).text.includes(other.judul), false);
  await f.send('yang deadline minggu ini aja', { mentions: [], replyTo: f.texts.at(-1) });
  assert.ok(f.texts.at(-1).text.includes(week.judul));
  assert.equal(f.texts.at(-1).text.includes(later.judul) || f.texts.at(-1).text.includes(other.judul), false);
  await f.send('@vclass tugas Jumat apa?');
  await f.send('bukan tugas, maksudku praktikum', { mentions: [], replyTo: f.texts.at(-1) });
  assert.ok(f.texts.at(-1).text.includes(practical.matkul));
  assert.equal(f.texts.at(-1).text.includes(week.judul), false);
});

test('ambiguous detail offers actual matching IDs and selecting one reads fresh data without mutations', async () => {
  const f = await fixture();
  const first = database.addTask(f.group, { matkul: 'PPSI', judul: 'Laporan A', deadline: '2026-10-23 20:00', link: 'mailto:a@example.com' });
  const second = database.addTask(f.group, { matkul: 'PPSI', judul: 'Laporan B', deadline: '2026-10-23 23:59', link: 'mailto:b@example.com' });
  await f.send('@vclass tugas PPSI apa?');
  await f.send('dikumpulin ke mana?', { mentions: [], replyTo: f.texts.at(-1) });
  const choices = f.texts.at(-1);
  assert.ok(choices.text.includes(first.id) && choices.text.includes(second.id));
  const count = f.texts.length;
  await f.send('2', { mentions: [], replyTo: choices, sender: MEMBER });
  assert.equal(f.texts.length, count);
  database.updateTask(f.group, second.id, { link: 'mailto:baru@example.com' });
  await f.send('2', { mentions: [], replyTo: choices });
  assert.ok(f.texts.at(-1).text.includes('mailto:baru@example.com'));
  assert.equal(f.texts.at(-1).text.includes(first.link), false);
  await f.send('deadline kapan?', { mentions: [], replyTo: f.texts.at(-1) });
  assert.ok(f.texts.at(-1).text.includes(second.judul));
  assert.equal(f.tasks().length, 2);
});

test('expired clarification and list choices cannot be inherited by other groups or ordinary messages', async () => {
  const f = await fixture();
  await f.send('@vclass kalau Jumat?');
  const prompt = f.texts.at(-1), count = f.texts.length;
  await f.send('praktikum', { mentions: [], replyTo: prompt, from: '888888@g.us' });
  await f.send('praktikum', { mentions: null });
  assert.equal(f.texts.length, count);
  mock.timers.setTime(NOW + 10 * 60 * 1000 + 1);
  await f.send('praktikum', { mentions: [], replyTo: prompt });
  assert.equal(f.texts.length, count);
});

test('named task lookup opens a unique result, then keeps its ID for deadline and submission followups', async () => {
  const f = await fixture();
  const wanted = database.addTask(f.group, { matkul: 'Basis Data', judul: 'ERD final', deadline: '2026-10-23 23:59', link: 'mailto:erd@example.com' });
  database.addTask('888888@g.us', { matkul: 'Basis Data', judul: 'ERD rahasia', deadline: '2026-10-23 23:59' });
  await f.send('@vclass deadline tugas ERD kapan?', { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(wanted.id));
  assert.ok(f.texts.at(-1).text.includes(wanted.link));
  assert.equal(f.texts.at(-1).text.includes('rahasia'), false);
  await f.send('dikumpulin ke mana?', { sender: MEMBER, mentions: [], replyTo: f.texts.at(-1) });
  assert.ok(f.texts.at(-1).text.includes(wanted.link));
  assert.equal(f.tasks().length, 1);
});

test('ambiguous named tasks request a selection and course aliases narrow the live results', async () => {
  const f = await fixture();
  const wanted = database.addTask(f.group, { matkul: 'Basis Data', judul: 'ERD A', deadline: '2026-10-23 20:00', link: 'mailto:a@example.com' });
  const other = database.addTask(f.group, { matkul: 'Jaringan', judul: 'ERD B', deadline: '2026-10-23 23:59', link: 'mailto:b@example.com' });
  await f.send('.alias-add BD | Basis Data');
  await f.send('@vclass deadline tugas ERD kapan?', { sender: MEMBER });
  const choices = f.texts.at(-1);
  assert.ok(choices.text.includes(wanted.id) && choices.text.includes(other.id));
  assert.equal(choices.text.includes(wanted.link) || choices.text.includes(other.link), false);
  await f.send('2', { sender: MEMBER, mentions: [], replyTo: choices });
  assert.ok(f.texts.at(-1).text.includes(other.link));
  await f.send('@vclass deadline tugas ERD matkul BD kapan?', { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(wanted.link));
  assert.equal(f.texts.at(-1).text.includes(other.link), false);
  await f.send('@vclass tugas BD apa?', { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(wanted.judul));
  assert.equal(f.texts.at(-1).text.includes(other.judul), false);
});

test('unknown names do not return unrelated tasks and aliases stay scoped to their own group', async () => {
  const f = await fixture();
  const wanted = database.addTask(f.group, { matkul: 'Basis Data', judul: 'ERD', deadline: '2026-10-23 23:59' });
  await f.send('.alias-add BD | Basis Data');
  await f.send('@vclass detail tugas tidak ditemukan', { sender: MEMBER });
  assert.equal(f.texts.at(-1).text.includes(`[${wanted.id}]`), false);
  const otherGroup = '888887@g.us';
  const hidden = database.addTask(otherGroup, { matkul: 'Basis Data', judul: 'Data grup lain', deadline: '2026-10-23 23:59' });
  await f.send('@vclass tugas BD apa?', { sender: MEMBER, from: otherGroup });
  assert.equal(f.texts.at(-1).text.includes(hidden.judul), false);
  await f.send('.alias-add NET | Jaringan', { sender: MEMBER });
  assert.equal(database.getGroupSettings(f.group).courseAliases.some((entry) => entry.alias === 'NET'), false);
});

test('quoted task titles containing help words, mutation words and weekdays remain read-only title data', async () => {
  const f = await fixture();
  const item = database.addTask(f.group, { matkul: 'Basis Data', judul: 'Cara buat ERD Jumat 2', deadline: '2026-10-23 23:59', link: 'mailto:judul@example.com' });
  const before = f.tasks();
  await f.send('@vclass detail tugas "Cara buat ERD Jumat 2"', { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(item.link));
  assert.equal(f.packets.length, 0);
  assert.deepEqual(f.tasks(), before);
});

test('colloquial draft correction replaces the deadline only after a fresh confirmation', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas ERD matkul PPSI deadline besok jam 23:59');
  const old = f.latest();
  await f.send('eh bukan besok, Senin jam delapan malam', { mentions: [], replyTo: old });
  const corrected = f.latest();
  assert.notEqual(corrected.id, old.id);
  assert.equal(f.tasks().length, 0);
  await f.click('Konfirmasi', { packet: old });
  assert.equal(f.tasks().length, 0);
  await f.click('Konfirmasi', { packet: corrected });
  assert.equal(f.tasks()[0].deadline, '2026-10-26 20:00 WIB');
  assert.equal(f.tasks()[0].judul, 'ERD');
});

test('an incomplete correction cannot silently confirm the old deadline', async () => {
  const f = await fixture();
  await f.send('@vclass catat tugas ERD matkul PPSI deadline besok jam 23:59');
  await f.send('eh bukan besok', { mentions: [], replyTo: f.latest() });
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  assert.equal(f.tasks().length, 0);
});

test('similar course names require the same actor to choose and keep the requested date without creating aliases', async () => {
  const f = await fixture();
  const wanted = database.addTask(f.group, { matkul: 'Basis Data', judul: 'ERD besok', deadline: '2026-10-22 23:59', link: 'mailto:pilih@example.com' });
  const later = database.addTask(f.group, { matkul: 'Basis Data', judul: 'ERD Jumat', deadline: '2026-10-23 23:59' });
  await f.send('@vclass tugas Basisdata besok apa?', { sender: MEMBER });
  const prompt = f.texts.at(-1), count = f.texts.length;
  assert.ok(prompt.text.includes('Basis Data'));
  assert.equal(prompt.text.includes(wanted.judul), false);
  await f.send('1', { mentions: [], replyTo: prompt, sender: ADMIN });
  assert.equal(f.texts.length, count);
  await f.send('1', { mentions: [], replyTo: prompt, sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(wanted.judul));
  assert.equal(f.texts.at(-1).text.includes(later.judul), false);
  assert.equal(database.getGroupSettings(f.group).courseAliases, undefined);
  assert.equal(f.tasks().length, 2);
});

test('time-range queries include exactly their WIB dates and keep practical range separate from tasks', async () => {
  const f = await fixture();
  const first = database.addTask(f.group, { matkul: 'PPSI', judul: 'Hari pertama', deadline: '2026-10-21 23:59' });
  const last = database.addTask(f.group, { matkul: 'PPSI', judul: 'Hari ketiga', deadline: '2026-10-23 23:59' });
  const outside = database.addTask(f.group, { matkul: 'PPSI', judul: 'Hari keempat', deadline: '2026-10-24 00:00' });
  const practical = database.addSchedule(f.group, { day: 'Senin', startTime: '08:00', endTime: '10:00', matkul: 'Lab pekan depan', room: 'Lab 2' });
  await f.send('@vclass tugas tiga hari ke depan apa?', { sender: MEMBER });
  const tasks = f.texts.at(-1).text;
  assert.ok(tasks.includes(first.judul) && tasks.includes(last.judul));
  assert.equal(tasks.includes(outside.judul), false);
  await f.send('@vclass praktikum minggu depan ada apa aja?', { sender: MEMBER });
  const schedules = f.texts.at(-1).text;
  assert.ok(schedules.includes(practical.matkul));
  assert.equal(schedules.includes(first.judul), false);
});

test('combined dated questions return one compact summary and date followups keep both topics', async () => {
  const f = await fixture();
  const tomorrow = database.addTask(f.group, { matkul: 'PPSI', judul: 'Laporan Kamis', deadline: '2026-10-22 23:59', link: 'https://example.com/very-long-upload', catatan: 'Catatan panjang tidak untuk ringkasan' });
  const friday = database.addTask(f.group, { matkul: 'PPSI', judul: 'Laporan Jumat', deadline: '2026-10-23 23:59' });
  const thursday = database.addSchedule(f.group, { day: 'Kamis', startTime: '08:00', endTime: '10:00', matkul: 'Praktikum Kamis', room: 'Lab 2' });
  const fridayLab = database.addSchedule(f.group, { day: 'Jumat', startTime: '08:00', endTime: '10:00', matkul: 'Praktikum Jumat', room: 'Lab 2' });
  await f.send('@vclass besok ada tugas dan praktikum?', { sender: MEMBER });
  const answer = f.texts.at(-1);
  assert.ok(answer.text.includes(tomorrow.judul) && answer.text.includes(thursday.matkul));
  assert.equal(answer.text.includes(tomorrow.link) || answer.text.includes(tomorrow.catatan), false);
  await f.send('kalau Jumat?', { mentions: [], replyTo: answer, sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(friday.judul) && f.texts.at(-1).text.includes(fridayLab.matkul));
  assert.equal(f.texts.at(-1).text.includes(tomorrow.judul), false);
});

test('personal completion is explanatory for every role and never archives or stops the group task', async () => {
  const f = await fixture();
  const task = database.addTask(f.group, { matkul: 'PPSI', judul: 'Laporan kelas', deadline: '2026-10-23 23:59' });
  const before = f.tasks();
  for (const sender of [MEMBER, ADMIN, '628111111111@s.whatsapp.net']) {
    await f.send('@vclass aku sudah selesai ' + task.id, { sender });
    assert.deepEqual(f.tasks(), before);
    assert.equal(f.tasks()[0].status, 'pending');
    assert.ok(f.texts.at(-1).text.includes('SELURUH GRUP'));
  }
  assert.equal(f.packets.length, 0);
});

test('an explicit configured alias is never replaced by a similarly named course when its date has no tasks', async () => {
  const f = await fixture();
  database.addTask(f.group, { matkul: 'Basis Data', judul: 'Tugas bukan alias tujuan', deadline: '2026-10-22 23:59' });
  await f.send('.alias-add Basisdata | Jaringan');
  await f.send('@vclass tugas Basisdata besok apa?', { sender: MEMBER });
  const answer = f.texts.at(-1);
  assert.ok(answer.text.includes('Jaringan'));
  assert.equal(answer.text.includes('Basis Data'), false);
  assert.equal(answer.text.includes('Tugas bukan alias tujuan'), false);
  assert.deepEqual(database.getGroupSettings(f.group).courseAliases, [{ alias: 'Basisdata', matkul: 'Jaringan' }]);
});

test('a combined question without a date is compact and limited to today, not the legacy full recap', async () => {
  const f = await fixture();
  const today = database.addTask(f.group, { matkul: 'PPSI', judul: 'Tugas hari ini', deadline: '2026-10-21 23:59', link: 'mailto:panjang@example.com' });
  const later = database.addTask(f.group, { matkul: 'PPSI', judul: 'Tugas bulan depan', deadline: '2026-11-21 23:59' });
  await f.send('@vclass ada tugas dan praktikum?', { sender: MEMBER });
  const answer = f.texts.at(-1).text;
  assert.ok(answer.includes(today.judul));
  assert.equal(answer.includes(today.link) || answer.includes(later.judul), false);
});

test('arbitrary cross-discipline course names can be added and queried without a predefined catalog', async () => {
  const f = await fixture();
  const names = [
    'Anatomi dan Fisiologi', 'Praktik Kebidanan', 'Bahasa Inggris untuk Keperawatan',
    'Akuntansi Keuangan II', 'Termodinamika 1', 'Pendidikan Agama dan Budi Pekerti'
  ];
  for (const [index, name] of names.entries()) {
    await f.send(`.tugasadd Laporan jurusan ${index} | 2026-10-22 23:59 | ${name}`);
  }
  assert.deepEqual(f.tasks().map((task) => task.matkul), names);
  for (const [index, name] of names.entries()) {
    await f.send(`@vclass tugas matkul ${name} apa?`, { sender: MEMBER });
    const answer = f.texts.at(-1).text;
    assert.ok(answer.includes(`Laporan jurusan ${index}`), name);
    for (const other of names.keys()) if (other !== index) assert.equal(answer.includes(`Laporan jurusan ${other}`), false, name);
  }
  await f.send('@vclass tugas Anatomi dan Fisiologi apa?', { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes('Laporan jurusan 0'));
});

test('quoted course names are opaque to day, instruction, identifier and title-search vocabulary', async () => {
  const f = await fixture();
  const course = 'Sejarah Hari Ini dan Praktik T2';
  const wanted = database.addTask(f.group, { matkul: course, judul: 'Kajian sejarah', deadline: '2026-10-22 23:59', link: 'mailto:sejarah@example.com' });
  database.addTask(f.group, { matkul: 'Sejarah', judul: 'Tidak cocok', deadline: '2026-10-22 23:59' });
  await f.send(`@vclass tugas matkul "${course}" besok apa?`, { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(wanted.judul));
  assert.equal(f.texts.at(-1).text.includes('Tidak cocok'), false);
  await f.send(`@vclass detail tugas "Kajian sejarah" matkul "${course}"`, { sender: MEMBER });
  assert.ok(f.texts.at(-1).text.includes(wanted.link));
});

test('two classes can assign the same abbreviation to different courses without sharing tasks or candidates', async () => {
  const a = await fixture(), b = await fixture();
  await a.send('.alias-add AF | Anatomi dan Fisiologi');
  await b.send('.alias-add AF | Akuntansi Finansial');
  await a.send('.tugasadd Laporan keperawatan | 2026-10-22 23:59 | AF');
  await b.send('.tugasadd Laporan ekonomi | 2026-10-22 23:59 | AF');
  await a.send('@vclass tugas AF apa?', { sender: MEMBER });
  assert.ok(a.texts.at(-1).text.includes('Laporan keperawatan'));
  assert.equal(a.texts.at(-1).text.includes('Laporan ekonomi'), false);
  await b.send('@vclass tugas AF apa?', { sender: MEMBER });
  assert.ok(b.texts.at(-1).text.includes('Laporan ekonomi'));
  assert.equal(b.texts.at(-1).text.includes('Laporan keperawatan'), false);
  await a.send('@vclass tugas Akuntansi Finansia apa?', { sender: MEMBER });
  assert.equal(a.texts.at(-1).text.includes('Akuntansi Finansial'), false);
  assert.equal(a.tasks()[0].matkul, 'Anatomi dan Fisiologi');
  assert.equal(b.tasks()[0].matkul, 'Akuntansi Finansial');
});

test('screenshot request previews and saves a literal multiline T4 title only after confirmation', async () => {
  const f = await fixture();
  for (let i = 1; i <= 3; i++) database.addTask(f.group, { matkul: 'Sistem Terdistribusi', judul: `Tugas ${i}`, deadline: '2026-10-23 23:59' });
  const task = database.addTask(f.group, { matkul: 'Sistem Terdistribusi', judul: 'Judul lama', deadline: '2026-10-23 23:59', catatan: 'Catatan tetap' });
  assert.equal(task.id, 'T4');
  const title = 'Tugas Kelompok\n· [ ] Contoh sistem terdistribusi\n· [ ] Cari 1 perusahaan';
  const before = f.tasks();
  await f.send('@vclass tolong edit nama tugas T4 jadi ' + title);
  assert.deepEqual(f.tasks(), before);
  assert.ok(f.latest().message.interactiveMessage.body.text.includes(title));
  assert.ok(f.latest().message.interactiveMessage.body.text.includes(task.judul));
  const preview = f.latest();
  await f.click('Konfirmasi');
  assert.deepEqual(f.tasks().find((item) => item.id === 'T4'), { ...task, judul: title });
  await f.click('Konfirmasi', { packet: preview });
  assert.deepEqual(f.tasks().find((item) => item.id === 'T4'), { ...task, judul: title });
});

test('an edit can target a discussed task and saved replies retain context for a second field edit', async () => {
  const f = await fixture();
  const task = database.addTask(f.group, { matkul: 'PPSI', judul: 'Awal', deadline: '2026-10-23 23:59' });
  await f.send('@vclass lihat tugas ' + task.id);
  await f.send('ganti namanya jadi Nama baru', { mentions: [], replyTo: f.texts.at(-1) });
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].judul, 'Nama baru');
  await f.send('ubah catatannya jadi Wajib PDF', { mentions: [], replyTo: f.texts.at(-1) });
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].judul, 'Nama baru');
  assert.equal(f.tasks()[0].catatan, 'Wajib PDF');
});

test('a task list never implies an edit target and an explicit subsequent ID selects only that task', async () => {
  const f = await fixture();
  const a = database.addTask(f.group, { matkul: 'PPSI', judul: 'A', deadline: '2026-10-23 23:59' });
  const b = database.addTask(f.group, { matkul: 'PPSI', judul: 'B', deadline: '2026-10-23 23:59' });
  await f.send('@vclass tugas PPSI apa?');
  await f.send('ganti namanya jadi Pilihan pasti', { mentions: [], replyTo: f.texts.at(-1) });
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  await f.send(b.id, { mentions: [], replyTo: f.latest() });
  await f.click('Konfirmasi');
  assert.equal(f.tasks().find((task) => task.id === a.id).judul, 'A');
  assert.equal(f.tasks().find((task) => task.id === b.id).judul, 'Pilihan pasti');
});

test('natural edit confirmations reject changed records and never overwrite another update', async () => {
  const f = await fixture();
  const task = database.addTask(f.group, { matkul: 'PPSI', judul: 'Awal', deadline: '2026-10-23 23:59', catatan: 'Lama' });
  await f.send(`@vclass ubah judul ${task.id} jadi Baru`);
  database.updateTask(f.group, task.id, { catatan: 'Diubah anggota lain' });
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].judul, 'Awal');
  assert.equal(f.tasks()[0].catatan, 'Diubah anggota lain');
  await f.send(`@vclass ubah judul ${task.id} jadi Baru`);
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].judul, 'Baru');
  assert.equal(f.tasks()[0].catatan, 'Diubah anggota lain');
});

test('natural edits check current permissions at preview and confirmation, including demotion', async () => {
  const f = await fixture();
  const task = database.addTask(f.group, { matkul: 'PPSI', judul: 'Awal', deadline: '2026-10-23 23:59' });
  await f.send(`@vclass edit nama tugas ${task.id} jadi Ditolak`, { sender: MEMBER });
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  await f.send(`@vclass edit nama tugas ${task.id} jadi Setelah demosi`);
  const preview = f.latest();
  f.metadata.participants.find((participant) => participant.id === ADMIN).admin = null;
  await f.click('Konfirmasi', { packet: preview });
  assert.equal(f.tasks()[0].judul, 'Awal');
});

test('edits collect an incomplete deadline and normalize a subsequent spoken time before saving', async () => {
  const f = await fixture();
  const task = database.addTask(f.group, { matkul: 'PPSI', judul: 'Awal', deadline: '2026-10-23 23:59' });
  await f.send(`@vclass ganti deadline tugas ${task.id} ke besok`);
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  await f.send('jam delapan malam', { mentions: [], replyTo: f.latest() });
  await f.click('Konfirmasi');
  assert.equal(f.tasks()[0].deadline, '2026-10-22 20:00 WIB');
  assert.equal(f.tasks()[0].judul, 'Awal');
});

test('edit corrections invalidate older previews and preserve literal field words inside a multiline title', async () => {
  const f = await fixture();
  const task = database.addTask(f.group, { matkul: 'PPSI', judul: 'Awal', deadline: '2026-10-23 23:59' });
  await f.send(`@vclass ubah judul ${task.id} jadi Versi satu`);
  const old = f.latest();
  const revised = 'Versi dua\nCatatan deadline dan matkul T9 tetap bagian nama';
  await f.send('judul ' + revised, { mentions: [], replyTo: old });
  const current = f.latest();
  await f.click('Konfirmasi', { packet: old });
  assert.equal(f.tasks()[0].judul, 'Awal');
  await f.click('Konfirmasi', { packet: current });
  assert.equal(f.tasks()[0].judul, revised);
});

test('edit tokens remain bound to actor, group, source message and expiry', async () => {
  const f = await fixture();
  const task = database.addTask(f.group, { matkul: 'PPSI', judul: 'Awal', deadline: '2026-10-23 23:59' });
  await f.send(`@vclass ubah judul ${task.id} jadi Baru`);
  const preview = f.latest();
  await f.click('Konfirmasi', { packet: preview, sender: MEMBER });
  await f.click('Konfirmasi', { packet: preview, from: '777777@g.us' });
  await f.click('Konfirmasi', { packet: preview, sourceId: 'unrelated' });
  assert.equal(f.tasks()[0].judul, 'Awal');
  mock.timers.setTime(NOW + 10 * 60 * 1000 + 1);
  await f.click('Konfirmasi', { packet: preview });
  assert.equal(f.tasks()[0].judul, 'Awal');
});

test('a failed explicit target never falls back to a previously discussed different task', async () => {
  const f = await fixture();
  const task = database.addTask(f.group, { matkul: 'PPSI', judul: 'Jangan salah sasaran', deadline: '2026-10-23 23:59' });
  await f.send('@vclass lihat tugas ' + task.id);
  await f.send('@vclass ubah judul T999 jadi Nama baru');
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  await f.send('judul Revisi lagi', { mentions: [], replyTo: f.latest() });
  assert.equal(f.buttons().some((button) => button.display_text === 'Konfirmasi'), false);
  assert.equal(f.tasks()[0].judul, task.judul);
});

test('a question during an edit reads the source task without replacing the pending change', async () => {
  const f = await fixture();
  const task = database.addTask(f.group, { matkul: 'PPSI', judul: 'Awal', deadline: '2026-10-23 23:59', link: 'mailto:kelas@example.com' });
  await f.send(`@vclass ubah judul ${task.id} jadi Judul baru`);
  const preview = f.latest();
  await f.send('deadline kapan?', { mentions: [], replyTo: preview });
  assert.ok(f.texts.at(-1).text.includes(task.deadline.slice(0, 10)) || f.texts.at(-1).text.includes('23 Okt 2026'));
  assert.ok(f.texts.at(-1).text.includes(task.link));
  assert.equal(f.latest().id, preview.id);
  assert.equal(f.tasks()[0].judul, 'Awal');
  await f.click('Konfirmasi', { packet: preview });
  assert.equal(f.tasks()[0].judul, 'Judul baru');
});


test('everyday student chat works end to end through the real handler', async () => {
  const f = await fixture();
  const erd = database.addTask(f.group, { matkul: 'Basis Data', judul: 'ERD Perpustakaan', deadline: '2026-10-22 23:59' });
  const later = database.addTask(f.group, { matkul: 'Kalkulus', judul: 'Latihan Integral', deadline: '2026-11-03 23:59' });
  await f.send('@vclass ada pr gak bsk?', { sender: MEMBER });
  let reply = f.texts.at(-1).text;
  assert.ok(reply.includes(erd.judul), reply);
  assert.equal(reply.includes(later.judul), false, 'only tomorrow is listed');
  await f.send('@vclass tugas tgl 3 apa', { sender: MEMBER });
  reply = f.texts.at(-1).text;
  assert.ok(reply.includes(later.judul), reply);
  await f.send('@vclass makasih min', { sender: MEMBER });
  assert.match(f.texts.at(-1).text, /^Sama-sama!/);
  await f.send('@vclass buatkan kopi', { sender: MEMBER });
  assert.match(f.texts.at(-1).text, /belum paham[\s\S]*tugas besok apa\?[\s\S]*\.menu/);
  const before = f.packets.length;
  await f.send('@vclass min catat pr kalkulus bab 3 matkul Kalkulus deadline jumat jam setengah 9 malam');
  assert.equal(f.packets.length, before + 1, 'a confirmation draft is shown');
  const body = f.latest().message.interactiveMessage.body.text;
  assert.match(body, /pr kalkulus bab 3/);
  assert.match(body, /2026-10-23 20:30|23 Okt 2026[^\n]*20:30/);
  assert.equal(f.tasks().length, 2, 'nothing is saved before Konfirmasi');
  await f.click('Konfirmasi');
  assert.ok(f.tasks().some((task) => task.judul === 'pr kalkulus bab 3' && task.deadline.startsWith('2026-10-23 20:30')));
});
