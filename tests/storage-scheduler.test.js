const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDatabase } = require('../database/dbManager');
const { createScheduler } = require('../cron');

const GROUP = '100@g.us';
const OTHER_GROUP = '200@g.us';
const BOT = '62000@s.whatsapp.net';
const quietLogger = { error() {}, warn() {}, log() {} };

function fixture(t, instant = '2026-10-19T00:00:00+07:00') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-storage-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = createDatabase(directory, { now: () => new Date(instant) });
  return { directory, database };
}

function task(database, group = GROUP, patch = {}) {
  return database.addTask(group, {
    matkul: 'Basis Data', judul: 'Laporan', deadline: '2026-10-20 09:00', ...patch
  });
}

function schedule(database, patch = {}, group = GROUP) {
  return database.addSchedule(group, {
    day: 'Senin', startTime: '08:00', endTime: '10:00',
    matkul: 'Praktikum Basis Data', room: 'Lab 1', ...patch
  });
}

function socket(messages) {
  return { user: { id: BOT }, async sendMessage(group, message) { messages.push({ group, ...message }); } };
}

function scheduler(database) {
  return createScheduler({ database, logger: quietLogger, getParticipatingGroups: () => new Set(database.getAllTrackedGroups()) });
}

test('task deadlines, types, and schedule times are validated without saving invalid input', (t) => {
  const { database } = fixture(t);
  for (const deadline of ['2026-02-30 10:00', '2026-10-19 24:00', '2026-10-19 09:60', '19-10-2026 09:00', '2026-10-19 9:00', '']) {
    assert.throws(() => task(database, GROUP, { deadline }), /deadline|tenggat/i);
  }
  assert.throws(() => task(database, GROUP, { type: 'mingguan' }), /tipe|jenis/i);
  assert.throws(() => task(database, GROUP, { matkul: undefined }), /mata kuliah|matkul/i);
  assert.throws(() => schedule(database, { startTime: '25:00' }), /waktu|jam/i);
  assert.throws(() => schedule(database, { startTime: '08:75' }), /waktu|jam/i);
  assert.throws(() => schedule(database, { startTime: '8:00' }), /waktu|jam/i);
  assert.throws(() => schedule(database, { startTime: '10:00', endTime: '10:00' }), /selesai|akhir/i);
  assert.throws(() => schedule(database, { startTime: '23:00', endTime: '01:00' }), /lintas|selesai|akhir/i);
  assert.throws(() => schedule(database, { day: 'Monday' }), /hari/i);
  assert.deepEqual(database.getTasks(GROUP), []);
  assert.deepEqual(database.getSchedules(GROUP), []);
  const leap = task(database, GROUP, { deadline: '2028-02-29 23:59 WIB' });
  assert.equal(leap.deadline, '2028-02-29 23:59 WIB');
  const daily = task(database, GROUP, { type: 'harian', deadline: '' });
  assert.equal(daily.deadline, '');
});

test('IDs remain monotonic across deletion and database restart; groups remain isolated', (t) => {
  const { database, directory } = fixture(t);
  const one = task(database);
  assert.equal(one.id, 'T1');
  const two = task(database);
  assert.equal(database.deleteTask(GROUP, two.id), true);
  assert.equal(database.deleteTask(GROUP, one.id), true);
  assert.equal(task(createDatabase(directory)).id, 'T3');
  assert.equal(task(database, OTHER_GROUP).id, 'T1');
  const firstSchedule = schedule(database);
  assert.equal(database.deleteSchedule(GROUP, firstSchedule.id), true);
  assert.equal(schedule(createDatabase(directory)).id, 'P2');
  assert.equal(database.updateTask(OTHER_GROUP, 'T3', { judul: 'Wrong group' }), null);
  assert.equal(database.deleteTask(OTHER_GROUP, 'T3'), null);
  assert.equal(database.doneTask(OTHER_GROUP, 'T3'), null);
  assert.equal(database.updateSchedule(OTHER_GROUP, 'P2', { room: 'Wrong group' }), null);
  assert.equal(database.deleteSchedule(OTHER_GROUP, 'P2'), null);
  assert.deepEqual(database.getAllTrackedGroups().sort(), [GROUP, OTHER_GROUP]);
});

test('legacy JSON stays readable and monotonic counters are persisted before removing highest ID', (t) => {
  const { directory } = fixture(t);
  fs.writeFileSync(path.join(directory, 'tasks.json'), JSON.stringify({
    [GROUP]: [{ id: 'T9', type: 'reguler', matkul: 'A', judul: 'B', deadline: '2026-10-20 09:00', status: 'pending' }]
  }));
  const database = createDatabase(directory);
  assert.equal(database.getTasks(GROUP)[0].id, 'T9');
  database.deleteTask(GROUP, 'T9');
  assert.equal(task(createDatabase(directory)).id, 'T10');
  const persisted = JSON.parse(fs.readFileSync(path.join(directory, 'tasks.json'), 'utf8'));
  assert.ok(Array.isArray(persisted[GROUP]), 'legacy group-to-array shape is retained');
});

test('legacy skip dates on the wrong weekday remain readable without affecting the next class', (t) => {
  const { directory } = fixture(t);
  fs.writeFileSync(path.join(directory, 'schedules.json'), JSON.stringify({
    [GROUP]: [{ id: 'P8', day: 'Selasa', startTime: '08:00', endTime: '10:00', matkul: 'Data lama', room: 'Lab 1', active: true, skipUntil: '2026-10-19' }]
  }));
  const database = createDatabase(directory);
  assert.equal(database.getSchedules(GROUP)[0].skipUntil, '2026-10-19');
  assert.match(scheduler(database).buildDailyDigestText(GROUP, new Date('2026-10-20T07:00:00+07:00')), /Data lama/);
  assert.equal(database.updateSchedule(GROUP, 'P8', { room: 'Lab 2' }).room, 'Lab 2');
  assert.throws(() => database.skipSchedule(GROUP, 'P8', '2026-10-19'), /tanggal|hari/i);
  assert.equal(database.skipSchedule(GROUP, 'P8', undefined, new Date('2026-10-19T09:00:00+07:00')).skipUntil, '2026-10-20');
});

test('updates preserve identities and validation; completion retires a daily task for the group', (t) => {
  const { database } = fixture(t);
  const daily = task(database, GROUP, { type: 'harian', deadline: '' });
  const updated = database.updateTask(GROUP, daily.id.toLowerCase(), { deadline: '2026-11-01 23:59', catatan: 'Setiap hari' });
  assert.equal(updated.id, daily.id);
  assert.equal(updated.deadline, '2026-11-01 23:59 WIB');
  assert.throws(() => database.updateTask(GROUP, daily.id, { id: 'T99' }), /ubah|kolom|field/i);
  assert.throws(() => database.updateTask(GROUP, daily.id, { deadline: '2026-02-30 10:00' }), /deadline|tenggat/i);
  database.doneTask(GROUP, daily.id);
  assert.deepEqual(database.getTasks(GROUP), []);
  assert.equal(database.getTasks(GROUP, { includeDone: true })[0].status, 'done');
  const entry = schedule(database);
  assert.throws(() => database.updateSchedule(GROUP, entry.id, { endTime: '07:00' }), /selesai|akhir/i);
  assert.equal(database.updateSchedule(GROUP, entry.id, { room: 'Lab 2' }).room, 'Lab 2');
  assert.equal(database.toggleSchedule(GROUP, entry.id, false).active, false);
  assert.deepEqual(database.getSchedules(GROUP), []);
  assert.throws(() => database.toggleSchedule(GROUP, entry.id, 'false'), /aktif|boolean/i);
});

test('malformed, unsafe, and structurally corrupt JSON is never replaced with an empty database', (t) => {
  const { directory } = fixture(t);
  const file = path.join(directory, 'tasks.json');
  for (const text of ['{broken', '', '[]', '{"100@g.us":{}}', '{"__proto__":{"polluted":true}}']) {
    fs.writeFileSync(file, text);
    const database = createDatabase(directory);
    assert.throws(() => database.getTasks(GROUP), /JSON|data|baca|aman|format/i);
    assert.throws(() => task(database), /JSON|data|baca|aman|format/i);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
  assert.equal({}.polluted, undefined);
});

test('filesystem failures throw and leave the previous JSON intact', (t) => {
  const { database, directory } = fixture(t);
  task(database);
  const file = path.join(directory, 'tasks.json');
  const previous = fs.readFileSync(file, 'utf8');
  fs.renameSync(file, `${file}.backup`);
  fs.mkdirSync(file);
  assert.throws(() => task(database), /baca|data|directory|EISDIR/i);
  assert.equal(fs.readFileSync(`${file}.backup`, 'utf8'), previous);
  const occupied = path.join(directory, 'not-a-directory');
  fs.writeFileSync(occupied, 'do not overwrite');
  assert.throws(() => task(createDatabase(occupied)), /database|direktori|ENOTDIR|EEXIST/i);
  assert.equal(fs.readFileSync(occupied, 'utf8'), 'do not overwrite');
});

test('failed atomic replacement preserves data and does not consume an ID', (t) => {
  const { database, directory } = fixture(t);
  task(database);
  const file = path.join(directory, 'tasks.json');
  const before = fs.readFileSync(file, 'utf8');
  const originalRename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === file) throw Object.assign(new Error('replacement denied'), { code: 'EACCES' });
    return originalRename(from, to);
  };
  try {
    assert.throws(() => task(database), /menyimpan.*replacement denied/i);
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(task(database).id, 'T2');
  assert.deepEqual(fs.readdirSync(directory).filter((name) => name.endsWith('.tmp')), []);
});

test('PJ settings survive restart, preserve unrelated settings, and remain group-scoped', (t) => {
  const { database, directory } = fixture(t);
  database.setGroupSettings(GROUP, { label: 'Kelas A', pj: [{ matkul: 'Basis Data', jids: ['62811111111@s.whatsapp.net'] }] });
  database.setGroupSettings(GROUP, { pj: [{ matkul: 'Statistika', jids: ['62822222222@s.whatsapp.net'] }] });
  const settings = createDatabase(directory).getGroupSettings(GROUP);
  assert.equal(settings.label, 'Kelas A');
  assert.deepEqual(settings.pj, [{ matkul: 'Statistika', jids: ['62822222222@s.whatsapp.net'] }]);
  assert.throws(() => database.setGroupSettings(GROUP, { pj: [{ matkul: '', jids: [] }] }), /PJ|mata kuliah|matkul/i);
});

test('skip selects the next real occurrence, validates dates, and only skips one week', (t) => {
  const { database } = fixture(t);
  const entry = schedule(database, { day: 'Selasa' });
  assert.equal(database.skipSchedule(GROUP, entry.id, undefined, new Date('2026-10-19T09:00:00+07:00')).skipUntil, '2026-10-20');
  assert.equal(database.skipSchedule(GROUP, entry.id, undefined, new Date('2026-10-20T08:01:00+07:00')).skipUntil, '2026-10-27');
  assert.throws(() => database.skipSchedule(GROUP, entry.id, '2026-10-19'), /hari|tanggal/i);
  assert.throws(() => database.skipSchedule(GROUP, entry.id, '2026-02-30'), /tanggal/i);
  database.skipSchedule(GROUP, entry.id, '2026-10-20');
  const service = scheduler(database);
  assert.equal(service.buildDailyDigestText(GROUP, new Date('2026-10-20T07:00:00+07:00')), null);
  assert.match(service.buildDailyDigestText(GROUP, new Date('2026-10-27T07:00:00+07:00')), /Praktikum Basis Data/);
});

test('expired regular and daily tasks are archived before announcements, including at the exact deadline', async (t) => {
  const { database, directory } = fixture(t, '2026-10-19T07:00:00+07:00');
  const expired = task(database, GROUP, { judul: 'Lewat', deadline: '2026-10-18 23:59' });
  const boundary = task(database, GROUP, { judul: 'Batas', type: 'harian', deadline: '2026-10-19 07:00' });
  const ongoing = task(database, GROUP, { judul: 'Tetap aktif', type: 'harian', deadline: '' });
  const future = task(database, GROUP, { judul: 'Belum lewat', deadline: '2026-10-19 07:01' });
  const messages = [];
  await scheduler(database).runDueReminders(socket(messages), new Date('2026-10-19T07:00:00+07:00'));
  assert.ok(messages.some(({ text }) => text.includes(ongoing.judul)));
  assert.ok(messages.some(({ text }) => text.includes(future.judul)));
  for (const { text } of messages) assert.doesNotMatch(text, /Lewat|Batas|Terlambat/);
  const restarted = createDatabase(directory);
  assert.deepEqual(restarted.getTasks(GROUP).map(({ id }) => id), [ongoing.id, future.id]);
  const archive = restarted.getTasks(GROUP, { includeDone: true }).filter(({ status }) => status === 'done');
  assert.deepEqual(archive.map(({ id }) => id), [expired.id, boundary.id]);
  assert.ok(archive.every(({ doneAt }) => doneAt === '2026-10-19T00:00:00.000Z'));
});

test('expired-only groups have no announcement and are retired even before morning digest time', async (t) => {
  const { database } = fixture(t);
  task(database, GROUP, { deadline: '2026-10-19 06:00' });
  const messages = [];
  const service = scheduler(database);
  await service.runDueReminders(socket(messages), new Date('2026-10-19T06:00:00+07:00'));
  assert.deepEqual(messages, []);
  assert.deepEqual(database.getTasks(GROUP), []);
  assert.equal(service.buildDailyDigestText(GROUP, new Date('2026-10-19T07:00:00+07:00')), null);
});

test('digest orders schedules by time and pending tasks by deadline', (t) => {
  const { database } = fixture(t);
  schedule(database, { startTime: '13:00', endTime: '15:00', matkul: 'Siang' });
  schedule(database, { startTime: '08:00', endTime: '10:00', matkul: 'Pagi' });
  task(database, GROUP, { judul: 'Nanti', deadline: '2026-10-22 09:00' });
  task(database, GROUP, { judul: 'Terlambat', deadline: '2026-10-18 09:00' });
  task(database, GROUP, { judul: 'Besok', deadline: '2026-10-20 09:00' });
  task(database, GROUP, { judul: 'Latihan harian', type: 'harian', deadline: '2026-10-25 23:59' });
  const text = scheduler(database).buildDailyDigestText(GROUP, new Date('2026-10-19T07:00:00+07:00'));
  assert.ok(text.indexOf('Pagi') < text.indexOf('Siang'));
  assert.doesNotMatch(text, /Terlambat/);
  assert.ok(text.indexOf('Besok') < text.indexOf('Nanti'));
});

test('real scheduler tick sends cross-midnight H-15, start, and H-1 deadline reminders once across restart', async (t) => {
  const { database, directory } = fixture(t);
  schedule(database, { day: 'Selasa', startTime: '00:10', endTime: '01:00' });
  task(database, GROUP, { deadline: '2026-10-20 00:30', judul: 'Tengah malam' });
  const messages = [];
  const sock = socket(messages);
  const service = scheduler(database);
  const deadlineTick = await service.runDueReminders(sock, new Date('2026-10-19T23:30:00+07:00'));
  assert.equal(deadlineTick.sent, 2); // Same-day digest plus deadline reminder.
  const warningTick = await service.runDueReminders(sock, new Date('2026-10-19T23:55:00+07:00'));
  assert.equal(warningTick.sent, 1);
  assert.equal(messages.length, 3);
  const restarted = await scheduler(createDatabase(directory)).runDueReminders(sock, new Date('2026-10-19T23:55:30+07:00'));
  assert.equal(restarted.sent, 0);
  assert.equal(messages.length, 3);
  const startTick = await service.runDueReminders(sock, new Date('2026-10-20T00:10:00+07:00'));
  assert.equal(startTick.sent, 1);
  await service.runDueReminders(sock, new Date('2026-10-20T00:10:30+07:00'));
  assert.equal(messages.length, 4);
  assert.ok(messages.every((m) => m.group === GROUP));
});

test('failed deliveries are retryable and overlapping ticks do not duplicate sends', async (t) => {
  const { database } = fixture(t);
  task(database, GROUP, { deadline: '2026-10-19 06:00' });
  const service = scheduler(database);
  let attempts = 0;
  const flaky = { async sendMessage() { attempts += 1; if (attempts === 1) throw new Error('offline'); } };
  const now = new Date('2026-10-19T05:00:00+07:00');
  const failed = await service.runDueReminders(flaky, now);
  assert.equal(failed.errors.length, 1);
  await service.runDueReminders(flaky, new Date('2026-10-19T05:01:00+07:00'));
  assert.equal(attempts, 2);
  await service.runDueReminders(flaky, new Date('2026-10-19T05:02:00+07:00'));
  assert.equal(attempts, 2);

  task(database, GROUP, { deadline: '2026-10-20 09:00' });
  const messages = [];
  let release;
  const paused = new Promise((resolve) => { release = resolve; });
  const blocking = { user: { id: BOT }, async sendMessage(group, message) { messages.push({ group, ...message }); await paused; } };
  const concurrent = scheduler(database);
  const first = concurrent.runDueReminders(blocking, new Date('2026-10-19T07:00:00+07:00'));
  const second = concurrent.runDueReminders(blocking, new Date('2026-10-19T07:00:10+07:00'));
  release();
  await Promise.all([first, second]);
  assert.equal(messages.length, 1);
});

test('skipped, inactive, done, expired, and wrong-group records never generate targeted reminders', async (t) => {
  const { database } = fixture(t);
  const skipped = schedule(database);
  database.skipSchedule(GROUP, skipped.id, '2026-10-19');
  const inactive = schedule(database, { matkul: 'Nonaktif' });
  database.toggleSchedule(GROUP, inactive.id, false);
  const done = task(database, GROUP, { deadline: '2026-10-19 08:45' });
  database.doneTask(GROUP, done.id);
  task(database, GROUP, { deadline: '2026-10-18 08:45' });
  const messages = [];
  await scheduler(database).runDueReminders(socket(messages), new Date('2026-10-19T07:45:00+07:00'));
  assert.deepEqual(messages, []); // No active tasks or practicum today: no digest either.
});

test('delivery ledger cleanup is bounded and corruption is not silently discarded', (t) => {
  const { database, directory } = fixture(t);
  database.markReminderDelivered('old', new Date('2026-01-01T00:00:00Z'));
  database.markReminderDelivered('recent', new Date('2026-10-19T00:00:00Z'));
  database.pruneReminderDeliveries(new Date('2026-10-19T00:00:00Z'));
  assert.equal(database.hasReminderDelivery('old'), false);
  assert.equal(database.hasReminderDelivery('recent'), true);
  fs.writeFileSync(path.join(directory, 'reminder-deliveries.json'), '{bad');
  assert.throws(() => database.getReminderDeliveries(), /JSON|baca|data/i);
});

test('H-1 and H-15 windows honor exact boundaries and occurrence skip dates across midnight', async (t) => {
  const { database } = fixture(t);
  const entry = schedule(database, { day: 'Selasa', startTime: '00:10', endTime: '01:00' });
  database.skipSchedule(GROUP, entry.id, '2026-10-20');
  task(database, GROUP, { deadline: '2026-10-20 00:30' });
  const messages = [];
  const service = scheduler(database);
  await service.runDueReminders(socket(messages), new Date('2026-10-19T23:29:59+07:00'));
  assert.equal(messages.length, 1); // Digest only, before the H-1 window.
  await service.runDueReminders(socket(messages), new Date('2026-10-19T23:30:00+07:00'));
  assert.equal(messages.length, 2);
  await service.runDueReminders(socket(messages), new Date('2026-10-19T23:55:00+07:00'));
  assert.equal(messages.length, 2); // Skipped occurrence.
  await service.runDueReminders(socket(messages), new Date('2026-10-20T00:10:00+07:00'));
  assert.equal(messages.length, 2);
  await service.runDueReminders(socket(messages), new Date('2026-10-26T23:54:59+07:00'));
  assert.equal(messages.length, 2); // Expired task no longer creates a Monday digest.
  await service.runDueReminders(socket(messages), new Date('2026-10-26T23:55:00+07:00'));
  assert.equal(messages.length, 3); // Following week's practicum is not skipped.
});

test('daily digest catches up once per Jakarta date and persists deduplication after restart', async (t) => {
  const { database, directory } = fixture(t);
  task(database);
  const messages = [];
  const sock = socket(messages);
  await scheduler(database).runDueReminders(sock, new Date('2026-10-19T06:59:59+07:00'));
  assert.equal(messages.length, 0);
  await scheduler(database).runDueReminders(sock, new Date('2026-10-19T07:00:00+07:00'));
  assert.equal(messages.length, 1);
  await scheduler(createDatabase(directory)).runDueReminders(sock, new Date('2026-10-19T12:00:00+07:00'));
  assert.equal(messages.length, 1);
  await scheduler(createDatabase(directory)).runDueReminders(sock, new Date('2026-10-20T07:00:00+07:00'));
  assert.equal(messages.length, 2);
});

test('disconnect stops in-flight batches and stale socket closes cannot disable the replacement', { timeout: 5000 }, async (t) => {
  const { database } = fixture(t);
  task(database);
  task(database, OTHER_GROUP);
  task(database, '300@g.us');
  const now = new Date('2026-10-19T07:00:00+07:00');
  const service = createScheduler({ database, clock: () => now, logger: quietLogger, getParticipatingGroups: () => new Set(database.getAllTrackedGroups()) });
  t.after(() => service.stopScheduler());
  let releaseOld;
  const oldGate = new Promise((resolve) => { releaseOld = resolve; });
  let markOldStarted;
  const oldStarted = new Promise((resolve) => { markOldStarted = resolve; });
  const oldMessages = [];
  const oldSock = { user: { id: BOT }, async sendMessage(group, message) { oldMessages.push({ group, ...message }); markOldStarted(); await oldGate; } };
  service.initScheduler(oldSock);
  const oldTick = service.runDueReminders(oldSock, now);
  await oldStarted;
  service.disconnectScheduler(oldSock);
  releaseOld();
  await oldTick;
  assert.equal(oldMessages.length, 1);

  let releaseNew;
  const newGate = new Promise((resolve) => { releaseNew = resolve; });
  const newMessages = [];
  const newSock = { user: { id: BOT }, async sendMessage(group, message) { newMessages.push({ group, ...message }); if (newMessages.length === 1) await newGate; } };
  service.initScheduler(newSock);
  const newTick = service.runDueReminders(newSock, now);
  service.disconnectScheduler(oldSock);
  releaseNew();
  await newTick;
  assert.equal(newMessages.length, 2);
  assert.deepEqual([...oldMessages, ...newMessages].map((message) => message.group).sort(), [GROUP, OTHER_GROUP, '300@g.us'].sort());
});

test('ledger enforces the maximum entry bound even when all entries are recent', (t) => {
  const { database, directory } = fixture(t);
  const ledger = {};
  for (let index = 0; index < 50002; index += 1) ledger[`delivery-${index}`] = '2026-10-19T00:00:00.000Z';
  fs.writeFileSync(path.join(directory, 'reminder-deliveries.json'), JSON.stringify(ledger));
  const bounded = database.pruneReminderDeliveries(new Date('2026-10-19T01:00:00Z'));
  assert.equal(Object.keys(bounded).length, 50000);
  assert.equal(Object.keys(createDatabase(directory).getReminderDeliveries()).length, 50000);
});

test('membership filters left groups without deleting records and failed lookups block automatic sends', async (t) => {
  const { database } = fixture(t);
  task(database);
  task(database, OTHER_GROUP);
  const messages = [];
  const sock = {
    ...socket(messages),
    async groupFetchAllParticipating() { return { [GROUP]: { id: GROUP } }; }
  };
  const service = createScheduler({ database, logger: quietLogger });
  await service.runDueReminders(sock, new Date('2026-10-19T07:00:00+07:00'));
  assert.deepEqual(messages.map((message) => message.group), [GROUP]);
  assert.equal(database.getTasks(OTHER_GROUP).length, 1);
  const failed = await service.runDueReminders({
    ...socket(messages),
    async groupFetchAllParticipating() { throw new Error('membership unavailable'); }
  }, new Date('2026-10-20T07:00:00+07:00'));
  assert.equal(failed.errors[0].kind, 'membership');
  assert.equal(messages.length, 1);
  sock.groupFetchAllParticipating = async () => ({ [GROUP]: {}, [OTHER_GROUP]: {} });
  await service.runDueReminders(sock, new Date('2026-10-19T08:00:00+07:00'));
  assert.deepEqual(messages.map((message) => message.group), [GROUP, OTHER_GROUP]);
});


test('acknowledged sends with persistence failures are errors, not false successful deduplication', async (t) => {
  const { database, directory } = fixture(t);
  task(database);
  const messages = [];
  const sock = socket(messages);
  const originalRename = fs.renameSync;
  const ledgerFile = path.join(directory, 'reminder-deliveries.json');
  fs.renameSync = (from, to) => {
    if (to === ledgerFile) throw new Error('ledger replacement denied');
    return originalRename(from, to);
  };
  let failed;
  try {
    failed = await scheduler(database).runDueReminders(sock, new Date('2026-10-19T07:00:00+07:00'));
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(failed.sent, 0);
  assert.equal(failed.errors.length, 1);
  assert.match(failed.errors[0].error.message, /ledger replacement denied/);
  assert.equal(messages.length, 1);
  // Without a durable acknowledgment a retry may duplicate the network send;
  // suppressing it would instead lose reminders after a process crash.
  await scheduler(createDatabase(directory)).runDueReminders(sock, new Date('2026-10-19T07:01:00+07:00'));
  assert.equal(messages.length, 2);
});

test('idle and already-delivered reminders never request the WhatsApp group directory', async (t) => {
  const { database } = fixture(t);
  const messages = [];
  const sock = {
    ...socket(messages),
    async groupFetchAllParticipating() { throw new Error('rate-overlimit'); }
  };
  const service = createScheduler({ database, logger: quietLogger });
  assert.equal((await service.runDueReminders(sock, new Date('2026-10-19T09:00:00+07:00'))).errors.length, 0);
  task(database);
  assert.equal((await service.runDueReminders(sock, new Date('2026-10-19T06:00:00+07:00'))).errors.length, 0);
  sock.groupFetchAllParticipating = async () => ({ [GROUP]: {} });
  assert.equal((await service.runDueReminders(sock, new Date('2026-10-19T07:00:00+07:00'))).sent, 1);
  sock.groupFetchAllParticipating = async () => { throw new Error('rate-overlimit'); };
  assert.equal((await service.runDueReminders(sock, new Date('2026-10-19T07:01:00+07:00'))).errors.length, 0);
  assert.equal(messages.length, 1);
});

test('rate limiting pauses group lookups without recording pending reminders as delivered', async (t) => {
  const { database } = fixture(t);
  task(database);
  const messages = [];
  let requests = 0;
  let limited = true;
  const sock = {
    ...socket(messages),
    async groupFetchAllParticipating() {
      requests++;
      if (limited) throw new Error('rate-overlimit');
      return { [GROUP]: {} };
    }
  };
  const service = createScheduler({ database, logger: quietLogger });
  await service.runDueReminders(sock, new Date('2026-10-19T07:00:00+07:00'));
  await service.runDueReminders(sock, new Date('2026-10-19T07:04:59+07:00'));
  assert.equal(requests, 1);
  assert.equal(messages.length, 0);
  await service.runDueReminders(sock, new Date('2026-10-19T07:05:00+07:00'));
  limited = false;
  await service.runDueReminders(sock, new Date('2026-10-19T07:14:59+07:00'));
  assert.equal(requests, 2);
  assert.equal(messages.length, 0);
  await service.runDueReminders(sock, new Date('2026-10-19T07:15:00+07:00'));
  assert.equal(requests, 3);
  assert.equal(messages.length, 1);
  await service.runDueReminders(sock, new Date('2026-10-19T07:16:00+07:00'));
  assert.equal(requests, 3);
  assert.equal(messages.length, 1);
});

test('compact digest shows five active tasks and leaves details intact', (t) => {
  const { database } = fixture(t);
  const created = [];
  for (let day = 20; day <= 26; day++) {
    created.push(task(database, GROUP, {
      judul: `Laporan_${day}`, deadline: `2026-10-${day} 00:00`,
      link: 'https://example.com/submission', catatan: 'Instruksi panjang '.repeat(500)
    }));
  }
  const upcoming = task(database, GROUP, { judul: 'Tenggat mendatang', deadline: '2026-10-25 23:59' });
  const text = scheduler(database).buildDailyDigestText(GROUP, new Date('2026-10-19T07:00:00+07:00'));
  for (const entry of created.slice(0, 5)) assert.ok(text.includes(`*${entry.id} ·`));
  for (const entry of [...created.slice(5), upcoming]) assert.equal(text.includes(`*${entry.id} ·`), false);
  assert.ok(text.includes('3 tugas lainnya'));
  assert.equal(text.includes('https://'), false);
  assert.equal(text.includes('Instruksi panjang'), false);
  assert.equal(text.includes('Laporan_20'), false);
  assert.ok(text.includes(`.tugas ${created[0].id}`));
  assert.deepEqual(database.getTasks(GROUP), [...created, upcoming]);
});

test('compact digest keeps midnight and cross-year deadlines and ongoing daily routines unambiguous', (t) => {
  const { database } = fixture(t);
  const regular = task(database, GROUP, { judul: 'Tengah malam', deadline: '2027-01-01 00:00' });
  const daily = task(database, GROUP, { judul: 'Logbook', type: 'harian', deadline: '' });
  const bounded = task(database, GROUP, { judul: 'Laporan harian', type: 'harian', deadline: '2027-02-01 23:59' });
  const text = scheduler(database).buildDailyDigestText(GROUP, new Date('2026-12-31T07:00:00+07:00'));
  assert.ok(text.includes(`*${regular.id} ·`));
  assert.ok(text.includes('1 Jan 2027 · 00.00'));
  assert.ok(text.includes(`*${daily.id} ·`));
  assert.ok(text.includes(`*${bounded.id} ·`));
  assert.ok(text.includes('1 Feb 2027 · 23.59'));
  assert.equal(text.includes('Invalid date'), false);
  assert.equal(database.getTasks(GROUP).length, 3);
});

test('academic access modes persist across restarts and PJ updates without leaking between groups', (t) => {
  const { database, directory } = fixture(t);
  database.setGroupSettings(GROUP, { academicAccess: 'onlypj', pj: [{ matkul: 'Basis Data', jids: ['62811111111@s.whatsapp.net'] }] });
  database.setGroupSettings(OTHER_GROUP, { academicAccess: 'onlyadmin' });
  database.setGroupSettings(GROUP, { pj: [{ matkul: 'Statistika', jids: ['62822222222@s.whatsapp.net'] }] });
  const restarted = createDatabase(directory);
  assert.equal(restarted.getGroupSettings(GROUP).academicAccess, 'onlypj');
  assert.equal(restarted.getGroupSettings(OTHER_GROUP).academicAccess, 'onlyadmin');
  assert.equal(restarted.getGroupSettings(GROUP).pj[0].matkul, 'Statistika');
  for (const academicAccess of ['unknown', '', null, 1, true]) {
    assert.throws(() => restarted.setGroupSettings(GROUP, { academicAccess }), /akses akademik/);
    assert.equal(restarted.getGroupSettings(GROUP).academicAccess, 'onlypj');
  }
});

test('all automatic reminder types route only to the announcement group and deduplicate by source', async (t) => {
  const { database, directory } = fixture(t);
  const item = task(database, GROUP, { deadline: '2026-10-19 08:30' });
  const practical = schedule(database);
  database.setGroupSettings(GROUP, { announcementGroup: OTHER_GROUP });
  const messages = [];
  const getParticipatingGroups = () => ({ [GROUP]: { subject: 'Kelas A' }, [OTHER_GROUP]: { subject: 'Info' } });
  const service = createScheduler({ database, logger: quietLogger, getParticipatingGroups });
  const sock = socket(messages);
  for (const time of ['07:00', '07:30', '07:45', '08:00']) {
    await service.runDueReminders(sock, new Date(`2026-10-19T${time}:00+07:00`));
  }
  assert.equal(messages.length, 4);
  assert.ok(messages.every((entry) => entry.group === OTHER_GROUP && entry.text.includes('Kelas A')));
  assert.equal(database.getTasks(GROUP)[0].id, item.id);
  assert.equal(database.getSchedules(GROUP)[0].id, practical.id);
  assert.deepEqual(database.getTasks(OTHER_GROUP), []);
  const restarted = createScheduler({ database: createDatabase(directory), logger: quietLogger, getParticipatingGroups });
  await restarted.runDueReminders(sock, new Date('2026-10-19T08:01:00+07:00'));
  assert.equal(messages.length, 4);
});

test('a missing announcement destination never falls back to the source or consumes the reminder', async (t) => {
  const { database } = fixture(t);
  task(database);
  database.setGroupSettings(GROUP, { announcementGroup: OTHER_GROUP });
  let members = new Set([GROUP]);
  const messages = [];
  const service = createScheduler({ database, logger: quietLogger, getParticipatingGroups: () => members });
  const sock = socket(messages);
  const failed = await service.runDueReminders(sock, new Date('2026-10-19T07:00:00+07:00'));
  assert.equal(failed.errors[0].kind, 'destination');
  assert.deepEqual(messages, []);
  members = new Set([GROUP, OTHER_GROUP]);
  await service.runDueReminders(sock, new Date('2026-10-19T07:01:00+07:00'));
  assert.deepEqual(messages.map((entry) => entry.group), [OTHER_GROUP]);
});

test('two source groups sharing an announcement group keep independent task IDs and delivery ledgers', async (t) => {
  const { database } = fixture(t);
  const hub = '300@g.us';
  task(database, GROUP, { judul: 'Laporan kelas A' });
  task(database, OTHER_GROUP, { judul: 'Laporan kelas B' });
  database.setGroupSettings(GROUP, { announcementGroup: hub });
  database.setGroupSettings(OTHER_GROUP, { announcementGroup: hub });
  const messages = [];
  const service = createScheduler({ database, logger: quietLogger, getParticipatingGroups: () => ({
    [GROUP]: { subject: 'Kelas A' }, [OTHER_GROUP]: { subject: 'Kelas B' }, [hub]: {}
  }) });
  const sock = socket(messages);
  await service.runDueReminders(sock, new Date('2026-10-19T07:00:00+07:00'));
  assert.equal(messages.length, 2);
  assert.ok(messages.every((entry) => entry.group === hub));
  assert.ok(messages.some((entry) => entry.text.includes('Kelas A') && entry.text.includes('Laporan kelas A')));
  assert.ok(messages.some((entry) => entry.text.includes('Kelas B') && entry.text.includes('Laporan kelas B')));
  await service.runDueReminders(sock, new Date('2026-10-19T07:01:00+07:00'));
  assert.equal(messages.length, 2);
});

test('destination changes affect pending events without replaying completed events and reset restores local delivery', async (t) => {
  const { database } = fixture(t);
  const hub = '300@g.us';
  task(database, GROUP, { deadline: '2026-10-19 08:30' });
  schedule(database);
  database.setGroupSettings(GROUP, { announcementGroup: OTHER_GROUP });
  const messages = [];
  const service = createScheduler({ database, logger: quietLogger, getParticipatingGroups: () => new Set([GROUP, OTHER_GROUP, hub]) });
  const sock = socket(messages);
  await service.runDueReminders(sock, new Date('2026-10-19T07:00:00+07:00'));
  database.setGroupSettings(GROUP, { announcementGroup: hub });
  await service.runDueReminders(sock, new Date('2026-10-19T07:01:00+07:00'));
  assert.deepEqual(messages.map((entry) => entry.group), [OTHER_GROUP]);
  await service.runDueReminders(sock, new Date('2026-10-19T07:30:00+07:00'));
  database.setGroupSettings(GROUP, { announcementGroup: null });
  await service.runDueReminders(sock, new Date('2026-10-19T08:00:00+07:00'));
  assert.deepEqual(messages.map((entry) => entry.group), [OTHER_GROUP, hub, GROUP]);
});

test('failed announcement sends remain retryable at the destination and never send to the source', async (t) => {
  const { database } = fixture(t);
  task(database);
  database.setGroupSettings(GROUP, { announcementGroup: OTHER_GROUP });
  const attempts = [];
  const sock = { user: { id: BOT }, async sendMessage(group) {
    attempts.push(group);
    if (attempts.length === 1) throw new Error('target unavailable');
  } };
  const service = createScheduler({ database, logger: quietLogger, getParticipatingGroups: () => new Set([GROUP, OTHER_GROUP]) });
  assert.equal((await service.runDueReminders(sock, new Date('2026-10-19T07:00:00+07:00'))).sent, 0);
  assert.equal((await service.runDueReminders(sock, new Date('2026-10-19T07:01:00+07:00'))).sent, 1);
  await service.runDueReminders(sock, new Date('2026-10-19T07:02:00+07:00'));
  assert.deepEqual(attempts, [OTHER_GROUP, OTHER_GROUP]);
});

test('a route change during a multipart reminder stops the old route and delivers all parts to the new one', async (t) => {
  const { database } = fixture(t);
  const hub = '300@g.us';
  task(database, GROUP, { deadline: '2026-10-19 07:15', catatan: 'Laporan panjang '.repeat(1000) + 'AKHIR_LAPORAN' });
  database.setGroupSettings(GROUP, { announcementGroup: OTHER_GROUP });
  const messages = [];
  const sock = { user: { id: BOT }, async sendMessage(group, message) {
    messages.push({ group, ...message });
    if (messages.length === 1) database.setGroupSettings(GROUP, { announcementGroup: hub });
  } };
  const service = createScheduler({ database, logger: quietLogger, getParticipatingGroups: () => new Set([GROUP, OTHER_GROUP, hub]) });
  const now = new Date('2026-10-19T06:30:00+07:00');
  const interrupted = await service.runDueReminders(sock, now);
  assert.equal(interrupted.sent, 0);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].group, OTHER_GROUP);
  assert.equal((await service.runDueReminders(sock, now)).sent, 1);
  const rerouted = messages.filter((entry) => entry.group === hub);
  assert.equal(rerouted[0].text, messages[0].text);
  assert.ok(rerouted.at(-1).text.includes('AKHIR_LAPORAN'));
  const count = messages.length;
  await service.runDueReminders(sock, now);
  assert.equal(messages.length, count);
});

test('announcement destinations persist through unrelated settings updates and reject invalid target IDs', (t) => {
  const { database, directory } = fixture(t);
  database.setGroupSettings(GROUP, { announcementGroup: OTHER_GROUP });
  database.setGroupSettings(GROUP, { academicAccess: 'onlypj' });
  assert.equal(createDatabase(directory).getGroupSettings(GROUP).announcementGroup, OTHER_GROUP);
  for (const announcementGroup of ['', 'not-a-group', 'evil@g.us', '123@s.whatsapp.net', false, 123]) {
    assert.throws(() => database.setGroupSettings(GROUP, { announcementGroup }), /tujuan pengumuman/);
    assert.equal(database.getGroupSettings(GROUP).announcementGroup, OTHER_GROUP);
  }
  database.setGroupSettings(GROUP, { announcementGroup: null });
  assert.equal(createDatabase(directory).getGroupSettings(GROUP).announcementGroup, null);
});
