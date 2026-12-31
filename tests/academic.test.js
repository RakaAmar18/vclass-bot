const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDatabase } = require('../database/dbManager');
const { handleAcademicCommand, commandGuide, splitText } = require('../academic');

const GROUP = '120363000000001@g.us';
const OTHER_GROUP = '120363000000002@g.us';
const UNKNOWN_GROUP = '120363000000099@g.us';
const OWNER = '628111111111@s.whatsapp.net';
const ADMIN = '628222222222@s.whatsapp.net';
const PJ = '628333333333@s.whatsapp.net';
const MEMBER = '628444444444@s.whatsapp.net';
const BOT = '628555555555@s.whatsapp.net';
const NOW = new Date('2026-10-19T00:30:00.000Z'); // Monday, 07:30 WIB.

function fixture(t, now = NOW) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-academic-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const db = createDatabase(directory, { now: () => new Date(now) });
  const sent = [];
  const participants = [
    { id: BOT }, { id: ADMIN, admin: 'admin' }, { id: PJ }, { id: MEMBER }, { id: OWNER }
  ];
  const groups = {
    [GROUP]: { id: GROUP, subject: 'Kelas A', participants },
    [OTHER_GROUP]: { id: OTHER_GROUP, subject: 'Kelas B', participants }
  };
  const socket = {
    user: { id: BOT },
    groupFetchAllParticipating: async () => groups,
    groupMetadata: async (group) => {
      if (!groups[group]) throw new Error('Grup tidak tersedia.');
      return groups[group];
    },
    sendMessage: async (to, content, options) => { sent.push({ to, content, options }); }
  };
  let sequence = 0;
  async function run(text, overrides = {}) {
    const match = /^\.([^\s]+)(?:\s+([\s\S]*))?$/.exec(text);
    assert.ok(match, 'test must send actual dot command syntax');
    const from = overrides.from || GROUP;
    const msg = overrides.msg || { key: { id: `academic-test-${++sequence}`, remoteJid: from, participant: overrides.sender || MEMBER }, message: { conversation: text } };
    const before = sent.length;
    const handled = await handleAcademicCommand({
      socket, msg, from, command: match[1], args: (match[2] || '').split(/\s+/).filter(Boolean),
      payload: match[2] || '', isGroup: from.endsWith('@g.us'), sender: MEMBER,
      isOwner: false, canManage: false, now: () => new Date(now), db, ...overrides
    });
    const messages = sent.slice(before);
    return { handled, text: messages.map((message) => message.content.text || message.content.caption || '').join('\n'), messages };
  }
  const addTask = (patch = {}, group = GROUP) => db.addTask(group, {
    type: 'reguler', matkul: 'Basis Data', judul: 'ERD', deadline: '2026-10-25 23:59 WIB',
    link: '', catatan: '', createdBy: ADMIN, ...patch
  });
  const addSchedule = (patch = {}, group = GROUP) => db.addSchedule(group, {
    day: 'Senin', startTime: '08:00', endTime: '10:00', matkul: 'Basis Data', room: 'Lab 2',
    catatan: '', createdBy: ADMIN, ...patch
  });
  return { directory, db, run, sent, socket, groups, addTask, addSchedule };
}

function snapshot(db, group = GROUP) {
  return {
    tasks: db.getTasks(group, { includeDone: true }),
    schedules: db.getSchedules(group, { onlyActive: false }),
    settings: db.getGroupSettings(group)
  };
}

test('academic handler leaves nonacademic commands for the caller', async (t) => {
  const f = fixture(t);
  const result = await f.run('.ping');
  assert.equal(result.handled, false);
  assert.equal(result.messages.length, 0);
});

test('every unauthorized write is rejected, including a forged quoted admin identity', async (t) => {
  const f = fixture(t);
  const task = f.addTask();
  const schedule = f.addSchedule();
  const initial = snapshot(f.db);
  const commands = [
    '.tugas-add reguler | Basis Data | Baru | 2026-10-25 23:59',
    `.tugas-edit ${task.id} | judul | Disusupi`, `.tugas-done ${task.id}`, `.tugas-del ${task.id}`,
    '.praktikum-add Selasa | 08:00-10:00 | Basis Data | Lab 1',
    `.praktikum-edit ${schedule.id} | ruang | Lab 99`, `.praktikum-del ${schedule.id}`,
    `.praktikum-skip ${schedule.id}`, `.praktikum-off ${schedule.id}`, `.praktikum-on ${schedule.id}`,
    '.pj-add Basis Data | @628333333333', '.pj-del Basis Data | @628333333333',
    '.onlypj', '.onlyadmin', '.akses standar'
  ];
  for (const command of commands) {
    const result = await f.run(command, {
      msg: {
        key: { id: 'forged-quote', remoteJid: GROUP, participant: MEMBER },
        message: { extendedTextMessage: { text: command, contextInfo: { participant: ADMIN, quotedMessage: { conversation: '.owner' } } } }
      }
    });
    assert.equal(result.handled, true);
    assert.deepEqual(snapshot(f.db), initial, command);
  }
});

test('group members can read tasks, schedules, digest and PJ but cannot select another group', async (t) => {
  const f = fixture(t);
  f.addTask();
  f.addTask({ judul: 'Rahasia kelas B' }, OTHER_GROUP);
  f.addSchedule();
  for (const command of ['.tugas', '.praktikum', '.jadwal', '.rekap', '.pj list']) {
    const result = await f.run(command);
    assert.equal(result.handled, true);
    assert.doesNotMatch(result.text, /Rahasia kelas B/);
  }
  for (const command of [`.tugas | ${OTHER_GROUP}`, `.tugas-add reguler | Basis Data | Disusupi | 2026-10-25 23:59 | ${OTHER_GROUP}`]) {
    const result = await f.run(command, { isOwner: true, sender: OWNER });
    assert.match(result.text, /tidak dapat memilih grup lain/);
  }
  assert.equal(f.db.getTasks(OTHER_GROUP).length, 1);
  const sameGroup = await f.run(`.tugas | ${GROUP}`);
  assert.match(sameGroup.text, /ERD/);
});

test('default task list excludes overdue; explicit filters and digest retain them', async (t) => {
  const f = fixture(t);
  f.addTask({ judul: 'Masa depan' });
  f.addTask({ judul: 'Sudah lewat', deadline: '2026-10-19 07:00 WIB' });
  f.addTask({ type: 'harian', judul: 'Rutin tanpa akhir', deadline: '' });
  f.addTask({ type: 'harian', judul: 'Rutin kedaluwarsa', deadline: '2026-10-18 23:59 WIB' });
  const archived = f.addTask({ judul: 'Sudah diarsipkan' });
  f.db.doneTask(GROUP, archived.id);
  const active = await f.run('.tugas');
  assert.match(active.text, /Masa depan|Rutin tanpa akhir/);
  assert.match(active.text, /Rutin tanpa akhir/);
  assert.doesNotMatch(active.text, /Sudah lewat|Rutin kedaluwarsa|Sudah diarsipkan/);
  const overdue = await f.run('.tugas terlambat');
  assert.match(overdue.text, /Sudah lewat/);
  assert.match(overdue.text, /Rutin kedaluwarsa/);
  assert.match(overdue.text, /TERLAMBAT/);
  assert.doesNotMatch(overdue.text, /Masa depan|Rutin tanpa akhir|Sudah diarsipkan/);
  const all = await f.run('.tugas semua');
  for (const title of ['Masa depan', 'Sudah lewat', 'Rutin tanpa akhir', 'Rutin kedaluwarsa']) assert.ok(all.text.includes(title));
  assert.doesNotMatch(all.text, /Sudah diarsipkan/);
  const archive = await f.run('.tugas arsip');
  assert.match(archive.text, /Sudah diarsipkan/);
  assert.doesNotMatch(archive.text, /Rutin tanpa akhir/);
  const detail = await f.run(`.tugas ${archived.id}`);
  assert.match(detail.text, /ARSIP \/ SELESAI/);
  const digest = await f.run('.rekap');
  assert.match(digest.text, /Sudah lewat/);
  assert.match(digest.text, /TERLAMBAT/);
  assert.doesNotMatch(digest.text, /Sudah diarsipkan/);
});

test('today and actual-deadline filters distinguish ongoing daily routines and retain overdue today', async (t) => {
  const f = fixture(t);
  const regular = f.addTask({ judul: 'Deadline pagi ini', deadline: '2026-10-19 07:00 WIB' });
  const endToday = f.addTask({ type: 'harian', judul: 'Rutin berakhir pagi ini', deadline: '2026-10-19 06:00 WIB' });
  const later = f.addTask({ type: 'harian', judul: 'Rutin hingga besok', deadline: '2026-10-20 00:00 WIB' });
  const undated = f.addTask({ type: 'harian', judul: 'Rutin tanpa akhir', deadline: '' });
  const excluded = [
    f.addTask({ judul: 'Reguler besok', deadline: '2026-10-20 12:00 WIB' }),
    f.addTask({ type: 'harian', judul: 'Rutin sudah berakhir', deadline: '2026-10-18 23:59 WIB' })
  ];
  const done = f.addTask({ judul: 'Selesai hari ini', deadline: '2026-10-19 09:00 WIB' });
  f.db.doneTask(GROUP, done.id);
  f.addTask({ judul: 'Rahasia grup lain', deadline: '2026-10-19 09:00 WIB' }, OTHER_GROUP);
  const today = await f.run('.tugas hariini');
  for (const task of [regular, endToday, later, undated]) assert.ok(today.text.includes(`[${task.id}]`));
  for (const task of [...excluded, done]) assert.equal(today.text.includes(`[${task.id}]`), false);
  assert.doesNotMatch(today.text, /Rahasia grup lain/);
  const deadlines = await f.run('.tugas deadline-hariini');
  for (const task of [regular, endToday]) assert.ok(deadlines.text.includes(`[${task.id}]`));
  for (const task of [later, undated, ...excluded, done]) assert.equal(deadlines.text.includes(`[${task.id}]`), false);
  assert.ok(today.text.indexOf(`[${endToday.id}]`) < today.text.indexOf(`[${regular.id}]`));
});

test('WIB midnight determines today and tomorrow, including end-dated daily routines', async (t) => {
  const f = fixture(t, new Date('2026-10-18T17:00:00.000Z')); // Monday 00:00 WIB.
  const yesterday = f.addTask({ judul: 'Sebelum tengah malam', deadline: '2026-10-18 23:59 WIB' });
  const midnight = f.addTask({ judul: 'Tepat tengah malam', deadline: '2026-10-19 00:00 WIB' });
  const tomorrow = f.addTask({ judul: 'Besok tengah malam', deadline: '2026-10-20 00:00 WIB' });
  const endToday = f.addTask({ type: 'harian', judul: 'Rutin akhir hari ini', deadline: '2026-10-19 23:59 WIB' });
  const endTomorrow = f.addTask({ type: 'harian', judul: 'Rutin akhir besok', deadline: '2026-10-20 00:00 WIB' });
  const undated = f.addTask({ type: 'harian', judul: 'Rutin tanpa tanggal', deadline: '' });
  const done = f.addTask({ judul: 'Besok selesai', deadline: '2026-10-20 12:00 WIB' });
  f.db.doneTask(GROUP, done.id);
  const today = await f.run('.tugas hariini');
  for (const task of [midnight, endToday, endTomorrow, undated]) assert.ok(today.text.includes(task.judul));
  assert.equal(today.text.includes(yesterday.judul), false);
  assert.equal(today.text.includes(tomorrow.judul), false);
  assert.match(today.text, /TERLAMBAT/);
  const next = await f.run('.tugas besok');
  for (const task of [tomorrow, endTomorrow, undated]) assert.ok(next.text.includes(task.judul));
  for (const task of [yesterday, midnight, endToday, done]) assert.equal(next.text.includes(task.judul), false);
  assert.match(next.text, /Jumlah tugas: 3/);
});

test('explicit task dates select the requested WIB day and distinguish routines from dated deadlines', async (t) => {
  const f = fixture(t);
  const requested = '2028-02-29';
  const midnight = f.addTask({ judul: 'Deadline awal tanggal kabisat', deadline: `${requested} 00:00 WIB` });
  const lastMinute = f.addTask({ judul: 'Deadline akhir tanggal kabisat', deadline: `${requested} 23:59 WIB` });
  const dailyEnding = f.addTask({ type: 'harian', judul: 'Rutin berakhir pada tanggal pilihan', deadline: `${requested} 00:00 WIB` });
  const dailyLater = f.addTask({ type: 'harian', judul: 'Rutin hingga bulan depan', deadline: '2028-03-01 00:00 WIB' });
  const undated = f.addTask({ type: 'harian', judul: 'Rutin tanpa batas', deadline: '' });
  const excluded = [
    f.addTask({ judul: 'Deadline sehari sebelumnya', deadline: '2028-02-28 23:59 WIB' }),
    f.addTask({ judul: 'Deadline sehari sesudahnya', deadline: '2028-03-01 00:00 WIB' }),
    f.addTask({ type: 'harian', judul: 'Rutin berakhir sebelum pilihan', deadline: '2028-02-28 23:59 WIB' })
  ];
  const done = f.addTask({ judul: 'Arsip pada tanggal pilihan', deadline: `${requested} 12:00 WIB` });
  f.db.doneTask(GROUP, done.id);
  f.addTask({ judul: 'Rahasia tanggal grup lain', deadline: `${requested} 12:00 WIB` }, OTHER_GROUP);
  const initial = snapshot(f.db);
  const dateList = await f.run(`.tugas tanggal ${requested}`);
  assert.match(dateList.text, /\*VCLASS · Tugas tanggal 29 Feb 2028 WIB\*/);
  assert.match(dateList.text, /Jumlah tugas: 5/);
  for (const task of [midnight, lastMinute, dailyEnding, dailyLater, undated]) assert.ok(dateList.text.includes(`[${task.id}]`), task.judul);
  for (const task of [...excluded, done]) assert.equal(dateList.text.includes(`[${task.id}]`), false, task.judul);
  assert.doesNotMatch(dateList.text, /Rahasia tanggal grup lain/);
  const deadlines = await f.run(`.tugas deadline ${requested}`);
  assert.match(deadlines.text, /\*VCLASS · Deadline tanggal 29 Feb 2028 WIB\*/);
  assert.match(deadlines.text, /Jumlah tugas: 3/);
  for (const task of [midnight, lastMinute, dailyEnding]) assert.ok(deadlines.text.includes(`[${task.id}]`), task.judul);
  for (const task of [dailyLater, undated, ...excluded, done]) assert.equal(deadlines.text.includes(`[${task.id}]`), false, task.judul);
  assert.deepEqual(snapshot(f.db), initial);
});

test('explicit past dates retain unfinished deadlines rather than falling back to today', async (t) => {
  const f = fixture(t);
  const past = f.addTask({ judul: 'Deadline tanggal lampau', deadline: '2026-10-18 00:00 WIB' });
  const ended = f.addTask({ type: 'harian', judul: 'Rutin terakhir tanggal lampau', deadline: '2026-10-18 23:59 WIB' });
  const today = f.addTask({ judul: 'Deadline hari ini bukan pilihan', deadline: '2026-10-19 07:00 WIB' });
  for (const command of ['.tugas tanggal 2026-10-18', '.tugas deadline 2026-10-18']) {
    const result = await f.run(command);
    assert.ok(result.text.includes(`[${past.id}]`));
    assert.ok(result.text.includes(`[${ended.id}]`));
    assert.equal(result.text.includes(`[${today.id}]`), false);
    assert.match(result.text, /18 Okt 2026 WIB/);
    assert.match(result.text, /TERLAMBAT/);
  }
});

test('invalid explicit dates fail clearly without reading today or rolling dates forward', async (t) => {
  const f = fixture(t);
  f.addTask({ judul: 'Data hari ini tidak boleh terbaca', deadline: '2026-10-19 08:00 WIB' });
  f.addSchedule({ matkul: 'Jadwal hari ini tidak boleh terbaca' });
  const initial = snapshot(f.db);
  for (const date of ['2026-02-29', '2028-02-30', '2026-04-31', '2026-13-01', '2026-00-01', '2026-10-00', '2026-1-9', '2026-10-19 08:00', 'besok lagi']) {
    for (const prefix of ['.jadwal', '.tugas tanggal', '.tugas deadline']) {
      const result = await f.run(`${prefix} ${date}`);
      assert.match(result.text, /Perintah belum diproses/, `${prefix} ${date}`);
      assert.match(result.text, /[Tt]anggal.*(?:tidak valid|yang valid)/, `${prefix} ${date}`);
      assert.match(result.text, /YYYY-MM-DD/);
      assert.doesNotMatch(result.text, /Data hari ini tidak boleh terbaca|Jadwal hari ini tidak boleh terbaca|Jumlah tugas:/);
      assert.deepEqual(snapshot(f.db), initial);
    }
  }
  for (const command of ['.tugas tanggal', '.tugas deadline']) {
    const result = await f.run(command);
    assert.match(result.text, /Perintah belum diproses/);
    assert.match(result.text, /YYYY-MM-DD/);
    assert.doesNotMatch(result.text, /Data hari ini tidak boleh terbaca|Jumlah tugas:/);
  }
});

test('all members can read explicit dates in every access mode without writing data', async (t) => {
  const f = fixture(t);
  const task = f.addTask({ judul: 'Bacaan tanggal pilihan', deadline: '2026-10-27 09:00 WIB' });
  const schedule = f.addSchedule({ day: 'Selasa', matkul: 'Praktikum tanggal pilihan' });
  f.addTask({ judul: 'Rahasia tanggal kelas lain', deadline: '2026-10-27 09:00 WIB' }, OTHER_GROUP);
  const write = t.mock.method(fs, 'writeFileSync');
  for (const mode of ['standar', 'onlypj', 'onlyadmin']) {
    f.db.setGroupSettings(GROUP, { academicAccess: mode });
    const initial = snapshot(f.db);
    const other = snapshot(f.db, OTHER_GROUP);
    const writesBefore = write.mock.callCount();
    for (const sender of [MEMBER, PJ, ADMIN]) {
      for (const [command, id] of [
        ['.tugas tanggal 2026-10-27', task.id],
        ['.tugas deadline 2026-10-27', task.id],
        ['.jadwal 2026-10-27', schedule.id]
      ]) {
        const result = await f.run(command, {
          sender, canManage: () => { throw new Error('Read must not require write access.'); }
        });
        assert.ok(result.text.includes(`[${id}]`), `${mode}: ${sender}: ${command}`);
        assert.doesNotMatch(result.text, /Akses ditolak|Rahasia tanggal kelas lain|Perintah belum diproses/);
      }
    }
    assert.equal(write.mock.callCount(), writesBefore, mode);
    assert.deepEqual(snapshot(f.db), initial);
    assert.deepEqual(snapshot(f.db, OTHER_GROUP), other);
  }
});

test('nearby tasks use a strictly future seven-day horizon with an inclusive upper boundary', async (t) => {
  const f = fixture(t);
  const excluded = [
    f.addTask({ judul: 'Terlambat', deadline: '2026-10-19 07:29 WIB' }),
    f.addTask({ judul: 'Tepat sekarang', deadline: '2026-10-19 07:30 WIB' }),
    f.addTask({ judul: 'Lewat tujuh hari', deadline: '2026-10-26 07:31 WIB' }),
    f.addTask({ type: 'harian', judul: 'Tanpa tanggal', deadline: '' })
  ];
  const soon = f.addTask({ judul: 'Semenit lagi', deadline: '2026-10-19 07:31 WIB' });
  const boundary = f.addTask({ type: 'harian', judul: 'Tepat tujuh hari', deadline: '2026-10-26 07:30 WIB' });
  const done = f.addTask({ judul: 'Sudah selesai', deadline: '2026-10-20 07:30 WIB' });
  f.db.doneTask(GROUP, done.id);
  f.addTask({ judul: 'Rahasia dekat', deadline: '2026-10-20 07:30 WIB' }, OTHER_GROUP);
  const result = await f.run('.tugas dekat');
  for (const task of [soon, boundary]) assert.ok(result.text.includes(task.judul));
  for (const task of [...excluded, done]) assert.equal(result.text.includes(task.judul), false);
  assert.doesNotMatch(result.text, /Rahasia dekat|TERLAMBAT/);
  assert.match(result.text, /7 hari/);
  assert.match(result.text, /Jumlah tugas: 2/);
  assert.ok(result.text.indexOf(`[${soon.id}]`) < result.text.indexOf(`[${boundary.id}]`));
});

test('this-week tasks use the current WIB Monday-Sunday week, retaining overdue and ongoing routines', async (t) => {
  const f = fixture(t, new Date('2026-10-21T03:00:00.000Z')); // Wednesday 10:00 WIB.
  const included = [
    f.addTask({ judul: 'Senin lewat', deadline: '2026-10-19 00:00 WIB' }),
    f.addTask({ judul: 'Minggu akhir pekan', deadline: '2026-10-25 23:59 WIB' }),
    f.addTask({ type: 'harian', judul: 'Rutin berakhir Senin', deadline: '2026-10-19 09:00 WIB' }),
    f.addTask({ type: 'harian', judul: 'Rutin bulan depan', deadline: '2026-11-01 09:00 WIB' }),
    f.addTask({ type: 'harian', judul: 'Rutin tanpa akhir', deadline: '' })
  ];
  const excluded = [
    f.addTask({ judul: 'Minggu lalu', deadline: '2026-10-18 23:59 WIB' }),
    f.addTask({ judul: 'Senin depan', deadline: '2026-10-26 00:00 WIB' }),
    f.addTask({ type: 'harian', judul: 'Rutin minggu lalu', deadline: '2026-10-18 23:59 WIB' })
  ];
  const done = f.addTask({ judul: 'Arsip pekan ini', deadline: '2026-10-22 09:00 WIB' });
  f.db.doneTask(GROUP, done.id);
  f.addTask({ judul: 'Rahasia pekan ini', deadline: '2026-10-22 09:00 WIB' }, OTHER_GROUP);
  const result = await f.run('.tugas mingguini');
  for (const task of included) assert.ok(result.text.includes(task.judul));
  for (const task of [...excluded, done]) assert.equal(result.text.includes(task.judul), false);
  assert.doesNotMatch(result.text, /Rahasia pekan ini/);
  assert.match(result.text, /Senin.*Minggu/);
  assert.match(result.text, /TERLAMBAT/);
  assert.match(result.text, /Jumlah tugas: 5/);
});

test('course reads intersect exact normalized course names with date and week filters and report actual tasks', async (t) => {
  const f = fixture(t);
  const dated = f.addTask({ judul: 'Pilihan tanggal', deadline: '2026-10-20 09:00 WIB' });
  const weekly = f.addTask({ judul: 'Pilihan pekan', deadline: '2026-10-25 23:59 WIB' });
  const daily = f.addTask({ type: 'harian', judul: 'Rutin pilihan', deadline: '' });
  f.addTask({ judul: 'Pekan berikutnya', deadline: '2026-10-26 00:00 WIB' });
  f.addTask({ matkul: 'Basis Data Lanjut', judul: 'Nama hanya berawalan sama', deadline: '2026-10-20 09:00 WIB' });
  f.addTask({ matkul: 'Jaringan', judul: 'Matkul lain', deadline: '2026-10-20 09:00 WIB' });
  f.addTask({ judul: 'Rahasia grup lain', deadline: '2026-10-20 09:00 WIB' }, OTHER_GROUP);
  const archived = f.addTask({ judul: 'Arsip pilihan', deadline: '2026-10-20 09:00 WIB' });
  f.db.doneTask(GROUP, archived.id);
  for (const [command, expected] of [
    ['.tugas tanggal 2026-10-20', [dated, daily]],
    ['.tugas deadline 2026-10-20', [dated]],
    ['.tugas mingguini', [dated, weekly, daily]]
  ]) {
    const reported = [];
    const before = f.sent.length;
    const result = await f.run(command, {
      readCourse: '  bAsIs   dAtA  ',
      onReadRecords: (records) => {
        assert.ok(f.sent.length > before, 'records are reported after the read response succeeds');
        reported.push(records);
      }
    });
    assert.match(result.text, /Mata kuliah: bAsIs   dAtA/);
    assert.ok(result.text.includes(`Jumlah tugas: ${expected.length}`));
    assert.doesNotMatch(result.text, /Pekan berikutnya|Nama hanya berawalan sama|Matkul lain|Rahasia grup lain|Arsip pilihan/);
    assert.equal(reported.length, 1);
    assert.deepEqual(reported[0].map((record) => record.id).sort(), expected.map((record) => record.id).sort());
    for (const record of reported[0]) {
      assert.deepEqual(record, f.db.getTasks(GROUP, { includeDone: true }).find((task) => task.id === record.id));
      assert.ok(result.text.includes(`[${record.id}]`));
    }
  }
  const reported = [];
  const empty = await f.run('.tugas mingguini', { readCourse: 'Basis', onReadRecords: (records) => reported.push(records) });
  assert.match(empty.text, /Mata kuliah: Basis\n/);
  assert.match(empty.text, /Jumlah tugas: 0/);
  assert.deepEqual(reported, [[]]);
});

test('daily task reads select only unfinished ongoing routines in the requested course', async (t) => {
  const f = fixture(t);
  const unbounded = f.addTask({ type: 'harian', judul: 'Tanpa akhir', deadline: '' });
  const bounded = f.addTask({ type: 'harian', judul: 'Masih berjalan', deadline: '2026-10-20 00:00 WIB' });
  f.addTask({ type: 'harian', judul: 'Sudah berakhir', deadline: '2026-10-19 07:00 WIB' });
  f.addTask({ judul: 'Bukan rutin' });
  f.addTask({ type: 'harian', matkul: 'Jaringan', judul: 'Rutin matkul lain', deadline: '' });
  f.addTask({ type: 'harian', judul: 'Rahasia rutin', deadline: '' }, OTHER_GROUP);
  const archived = f.addTask({ type: 'harian', judul: 'Rutin dihentikan', deadline: '' });
  f.db.doneTask(GROUP, archived.id);
  const reported = [];
  const result = await f.run('.tugas harian', { readCourse: 'Basis Data', onReadRecords: (records) => reported.push(records) });
  assert.match(result.text, /\*VCLASS · Tugas harian\*/);
  assert.match(result.text, /Jumlah tugas: 2/);
  assert.match(result.text, /Tanpa akhir/);
  assert.match(result.text, /Masih berjalan/);
  assert.doesNotMatch(result.text, /Sudah berakhir|Bukan rutin|Rutin matkul lain|Rahasia rutin|Rutin dihentikan/);
  assert.equal(reported.length, 1);
  assert.deepEqual(reported[0].map((record) => record.id).sort(), [unbounded.id, bounded.id].sort());
});

test('practical course lists and date reads report precisely the displayed schedules', async (t) => {
  const f = fixture(t);
  const monday = f.addSchedule();
  const tuesday = f.addSchedule({ day: 'Selasa', catatan: 'Tanggal pilihan' });
  const inactive = f.addSchedule({ day: 'Selasa', catatan: 'Nonaktif pilihan' });
  f.db.toggleSchedule(GROUP, inactive.id, false);
  f.db.skipSchedule(GROUP, tuesday.id, '2026-10-20', NOW);
  f.addSchedule({ day: 'Selasa', matkul: 'Basis Data Lanjut', catatan: 'Matkul berawalan sama' });
  f.addSchedule({ day: 'Selasa', matkul: 'Jaringan', catatan: 'Matkul berbeda' });
  f.addSchedule({ day: 'Selasa', catatan: 'Rahasia praktikum grup lain' }, OTHER_GROUP);
  for (const [command, expected] of [
    ['.praktikum', [monday, tuesday, inactive]],
    [`.praktikum ${inactive.id}`, [inactive]],
    ['.jadwal 2026-10-20', [tuesday]]
  ]) {
    const reported = [];
    const result = await f.run(command, { readCourse: ' basis   DATA ', onReadRecords: (records) => reported.push(records) });
    assert.match(result.text, /Mata kuliah: basis   DATA/);
    assert.doesNotMatch(result.text, /Matkul berawalan sama|Matkul berbeda|Rahasia praktikum grup lain/);
    assert.equal(reported.length, 1);
    assert.deepEqual(reported[0].map((record) => record.id).sort(), expected.map((record) => record.id).sort());
    for (const record of reported[0]) {
      assert.deepEqual(record, f.db.getSchedules(GROUP, { onlyActive: false }).find((schedule) => schedule.id === record.id));
      assert.ok(result.text.includes(`[${record.id}]`));
    }
    if (command.startsWith('.jadwal')) {
      assert.match(result.text, /DILEWATI/);
      assert.doesNotMatch(result.text, /Nonaktif pilihan/);
    }
  }
  for (const command of ['.praktikum', '.jadwal 2026-10-20']) {
    const reported = [];
    const empty = await f.run(command, { readCourse: 'Basis', onReadRecords: (records) => reported.push(records) });
    assert.match(empty.text, /Mata kuliah: Basis\n/);
    assert.doesNotMatch(empty.text, /\[P\d+\]/);
    assert.deepEqual(reported, [[]]);
  }
});

test('record callbacks enforce detail course and group scope and do not run on invalid or unrelated reads', async (t) => {
  const f = fixture(t);
  const task = f.addTask();
  const schedule = f.addSchedule();
  const otherTask = f.addTask({ judul: 'Tugas grup tujuan' }, OTHER_GROUP);
  const otherSchedule = f.addSchedule({ catatan: 'Praktikum grup tujuan' }, OTHER_GROUP);
  for (const [command, record] of [[`.tugas ${task.id}`, task], [`.praktikum ${schedule.id}`, schedule]]) {
    const reported = [];
    const result = await f.run(command, { readCourse: 'basis data', onReadRecords: (records) => reported.push(records) });
    assert.ok(result.text.includes(`[${record.id}]`));
    assert.deepEqual(reported, [[record]]);
    const rejected = await f.run(command, {
      readCourse: 'Jaringan',
      onReadRecords: () => assert.fail('a rejected detail must not report records')
    });
    assert.match(rejected.text, /tidak ditemukan di grup ini/);
  }
  for (const command of ['.tugas tanggal 2026-02-30', '.tugas salah', '.jadwal 2026-02-30', '.praktikum P999', '.tugas T999', `.tugas | ${OTHER_GROUP}`]) {
    const result = await f.run(command, {
      readCourse: 'Basis Data', onReadRecords: () => assert.fail(`invalid read reported records: ${command}`)
    });
    assert.match(result.text, /Perintah belum diproses|Akses ditolak/);
  }
  const digest = await f.run('.rekap', {
    readCourse: 'Jaringan', onReadRecords: () => assert.fail('digest is not an item-context read')
  });
  assert.match(digest.text, /ERD/);
  assert.match(digest.text, /Lab 2/);
  assert.doesNotMatch(digest.text, /Mata kuliah: Jaringan/);
  for (const command of ['.pj list', '.akses', '.menu tugas']) {
    await f.run(command, { onReadRecords: () => assert.fail(`unrelated read reported records: ${command}`) });
  }
  const owner = { from: OWNER, sender: OWNER, isOwner: true };
  for (const [command, expected] of [
    [`.tugas semua | ${OTHER_GROUP}`, otherTask],
    [`.praktikum | ${OTHER_GROUP}`, otherSchedule],
    [`.jadwal hariini | ${OTHER_GROUP}`, otherSchedule]
  ]) {
    const reported = [];
    const result = await f.run(command, { ...owner, readCourse: 'Basis Data', onReadRecords: (records) => reported.push(records) });
    assert.deepEqual(reported, [[expected]]);
    assert.ok(result.messages.every((message) => message.to === OWNER));
    assert.doesNotMatch(result.text, /Rahasia/);
  }
});

test('course and daily reads remain available to all members without metadata access or writes in every access mode', async (t) => {
  const f = fixture(t);
  const task = f.addTask({ type: 'harian', deadline: '' });
  const schedule = f.addSchedule();
  const write = t.mock.method(fs, 'writeFileSync');
  t.mock.method(f.socket, 'groupMetadata', () => assert.fail('group reads must not fetch membership'));
  for (const mode of ['standar', 'onlypj', 'onlyadmin']) {
    f.db.setGroupSettings(GROUP, { academicAccess: mode });
    const initial = snapshot(f.db);
    const writesBefore = write.mock.callCount();
    for (const sender of [MEMBER, PJ, ADMIN]) {
      for (const [command, expected] of [
        ['.tugas harian', task], ['.tugas mingguini', task], ['.tugas tanggal 2026-10-19', task],
        [`.tugas ${task.id}`, task], ['.praktikum', schedule], [`.praktikum ${schedule.id}`, schedule],
        ['.jadwal 2026-10-19', schedule]
      ]) {
        const reported = [];
        const result = await f.run(command, {
          sender, readCourse: 'Basis Data', onReadRecords: (records) => reported.push(records),
          canManage: () => assert.fail('reads must not request write access')
        });
        assert.ok(result.text.includes(`[${expected.id}]`), `${mode}: ${sender}: ${command}`);
        assert.deepEqual(reported, [[expected]]);
      }
    }
    assert.equal(write.mock.callCount(), writesBefore, mode);
    assert.deepEqual(snapshot(f.db), initial);
  }
});

test('task list counts follow the chosen status filter, including empty and digest lists', async (t) => {
  const f = fixture(t);
  f.addTask();
  f.addTask({ deadline: '2026-10-18 12:00 WIB' });
  const done = f.addTask();
  f.db.doneTask(GROUP, done.id);
  for (const [command, count] of [
    ['.tugas', 1], ['.tugas terlambat', 1], ['.tugas semua', 2],
    ['.tugas arsip', 1], ['.tugas besok', 0], ['.rekap', 2]
  ]) assert.ok((await f.run(command)).text.includes(`Jumlah tugas: ${count}`), command);
});

test('live task filters read only the selected owner-DM group without changing status or routing', async (t) => {
  const f = fixture(t);
  f.addTask({ judul: 'Tugas kelas asal', deadline: '2026-10-19 09:00 WIB' });
  f.addTask({ type: 'harian', judul: 'Rutin kelas tujuan', deadline: '2026-10-20 12:00 WIB' }, OTHER_GROUP);
  f.db.setGroupSettings(OTHER_GROUP, { announcementGroup: GROUP, academicAccess: 'onlyadmin' });
  const initial = snapshot(f.db, OTHER_GROUP);
  const owner = { from: OWNER, sender: OWNER, isOwner: true, isGroup: false };
  for (const filter of ['hariini', 'besok', 'dekat', 'mingguini', 'deadline-hariini']) {
    const result = await f.run(`.tugas ${filter} | ${OTHER_GROUP}`, owner);
    assert.doesNotMatch(result.text, /Tugas kelas asal/);
    assert.ok(result.messages.every((message) => message.to === OWNER));
    if (filter === 'deadline-hariini') {
      assert.match(result.text, /Jumlah tugas: 0/);
    } else {
      assert.ok(result.text.includes('Rutin kelas tujuan'));
      assert.match(result.text, /Jumlah tugas: 1/);
    }
  }
  assert.deepEqual(snapshot(f.db, OTHER_GROUP), initial);
});

test('generic guide entries do not take over academic routing and unknown guide keys are rejected', async (t) => {
  const f = fixture(t);
  for (const command of [
    'ping', 'calc', 'owner', 'id', 'kick', 'promote', 'demote', 'tagall', 'hidetag',
    'antilink', 'antipromosi', 'listgc', 'join', 'leave', 'bc', 'autoread'
  ]) {
    const result = await f.run(`.${command}`);
    assert.equal(result.handled, false, command);
    assert.equal(result.messages.length, 0, command);
  }
  assert.throws(() => commandGuide('not-a-command'));
  assert.throws(() => commandGuide('__proto__'));
  assert.throws(() => commandGuide('constructor'));
});

test('strict add parsing never substitutes task type, deadline, course or practicum times', async (t) => {
  const f = fixture(t);
  const initial = snapshot(f.db);
  const invalid = [
    '.tugas-add typo | Basis Data | ERD | 2026-10-25 23:59',
    '.tugas-add reguler | Basis Data | ERD | -',
    '.tugas-add reguler | Basis Data | ERD | 2026-02-30 23:59',
    '.tugas-add reguler | Basis Data | ERD | 2026-10-25 25:00',
    '.tugas-add reguler | Basis Data | ERD | 2026-10-25 24:00',
    '.tugas-add reguler | Basis Data | - | 2026-10-25 23:59',
    '.tugas-add reguler | - | ERD | 2026-10-25 23:59',
    '.tugas-add harian | Basis Data | Logbook',
    '.tugas-add harian | Basis Data | Logbook | https://example.com',
    '.tugas-add reguler | Basis Data | ERD | 2026-10-25 23:59 | not-a-url',
    '.tugas-add reguler | Basis Data | ERD | 2026-10-25 23:59 | https://?',
    '.tugas-add reguler | Basis Data | ERD | 2026-10-25 23:59 | - | - | extra',
    '.praktikum-add Senin | 08:00 | Basis Data | Lab 1',
    '.praktikum-add Senin | 24:00-25:00 | Basis Data | Lab 1',
    '.praktikum-add Senin | 10:00-08:00 | Basis Data | Lab 1',
    '.praktikum-add Senin | 08:00-08:00 | Basis Data | Lab 1',
    '.praktikum-add Noday | 08:00-10:00 | Basis Data | Lab 1',
    '.praktikum-add Senin | 08:00-10:00 | Basis Data | -'
  ];
  for (const command of invalid) {
    await f.run(command, { canManage: true, sender: ADMIN });
    assert.deepEqual(snapshot(f.db), initial, command);
  }
});

test('admin can add, edit, archive and delete real persisted assignments and routines', async (t) => {
  const f = fixture(t);
  const admin = { sender: ADMIN, canManage: async () => true };
  const added = await f.run('.tugas-add reguler | Basis Data | ERD | 2026-10-25 23:59 | https://vclass.example/erd | Buat PDF', admin);
  assert.match(added.text, /Tugas ditambahkan/);
  const task = f.db.getTasks(GROUP)[0];
  assert.equal(task.deadline, '2026-10-25 23:59 WIB');
  assert.equal(task.link, 'https://vclass.example/erd');
  await f.run(`.tugas-edit ${task.id} | judul | ERD revisi`, admin);
  await f.run(`.tugas-edit ${task.id} | catatan | -`, admin);
  assert.equal(f.db.getTasks(GROUP)[0].judul, 'ERD revisi');
  assert.equal(f.db.getTasks(GROUP)[0].catatan, '');
  await f.run(`.tugas-edit ${task.id} | deadline | -`, admin);
  assert.equal(f.db.getTasks(GROUP)[0].deadline, task.deadline);
  await f.run('.tugas-add harian | Proyek | Logbook | - | - | Isi harian', admin);
  await f.run('.tugas-add harian | Proyek | Laporan | 2026-12-31 23:59 | - | -', admin);
  const routines = f.db.getTasks(GROUP).filter((item) => item.type === 'harian');
  assert.equal(routines.length, 2);
  assert.equal(routines[0].deadline, '');
  assert.equal(routines[1].deadline, '2026-12-31 23:59 WIB');
  const done = await f.run(`.tugas-done ${routines[0].id}`, admin);
  assert.match(done.text, /seluruh grup, bukan laporan selesai pribadi/);
  assert.equal(f.db.getTasks(GROUP).some((item) => item.id === routines[0].id), false);
  assert.equal(f.db.getTasks(GROUP, { includeDone: true }).find((item) => item.id === routines[0].id).status, 'done');
  await f.run(`.tugas-del ${task.id}`, admin);
  assert.equal(f.db.getTasks(GROUP, { includeDone: true }).some((item) => item.id === task.id), false);
});

test('task edit preview validates canonical values without persistence or success callbacks', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { courseAliases: [{ alias: 'BD', matkul: 'Basis Data' }] });
  const task = f.addTask({ matkul: 'Jaringan', catatan: 'Catatan lama' });
  f.addTask({ judul: 'Rahasia kelas B' }, OTHER_GROUP);
  const initial = snapshot(f.db);
  const other = snapshot(f.db, OTHER_GROUP);
  const write = t.mock.method(fs, 'writeFileSync');
  const update = t.mock.method(f.db, 'updateTask');
  for (const [field, input, canonical] of [
    ['matkul', 'BD', 'Basis Data'],
    ['deadline', '2026-10-26 09:15', '2026-10-26 09:15 WIB'],
    ['link', 'mailto:dosen@example.ac.id', 'mailto:dosen@example.ac.id'],
    ['catatan', '-', '']
  ]) {
    const previews = [];
    const result = await f.run(`.tugas-edit ${task.id} | ${field} | ${input}`, {
      sender: ADMIN, canManage: true,
      previewTaskEdit: (preview) => previews.push(preview),
      onTaskEdited: () => assert.fail('preview reported a saved task')
    });
    assert.equal(result.messages.length, 0);
    assert.deepEqual(previews, [{ before: task, after: { ...task, [field]: canonical }, field, value: canonical }]);
  }
  assert.equal(write.mock.callCount(), 0);
  assert.equal(update.mock.callCount(), 0);
  assert.deepEqual(snapshot(f.db), initial);
  assert.deepEqual(snapshot(f.db, OTHER_GROUP), other);
});

test('task edit previews enforce validation, modes and both course permissions', async (t) => {
  const f = fixture(t);
  const task = f.addTask();
  f.db.setGroupSettings(GROUP, {
    academicAccess: 'onlypj', pj: [{ matkul: 'Basis Data', jids: [PJ] }],
    courseAliases: [{ alias: 'JAR', matkul: 'Jaringan' }]
  });
  const initial = snapshot(f.db);
  const blocked = [
    [`judul | Admin bukan PJ`, { sender: ADMIN, canManage: true }],
    [`matkul | JAR`, { sender: PJ }],
    [`judul | Anggota`, { sender: MEMBER }],
    [`deadline | 2026-02-30 12:00`, { sender: PJ }],
    [`link | javascript:alert(1)`, { sender: PJ }],
    [`judul | -`, { sender: PJ }],
    [`judul | Banyak | Kolom`, { sender: PJ }]
  ];
  for (const [payload, actor] of blocked) {
    const result = await f.run(`.tugas-edit ${task.id} | ${payload}`, {
      ...actor, previewTaskEdit: () => assert.fail('invalid preview accepted'),
      onTaskEdited: () => assert.fail('invalid edit reported a save')
    });
    assert.match(result.text, /Akses ditolak|Perintah belum diproses/);
    assert.deepEqual(snapshot(f.db), initial);
  }
  f.db.setGroupSettings(GROUP, { academicAccess: 'onlyadmin' });
  const denied = await f.run(`.tugas-edit ${task.id} | judul | PJ bukan admin`, {
    sender: PJ, previewTaskEdit: () => assert.fail('onlyadmin accepted PJ')
  });
  assert.match(denied.text, /onlyadmin/);
  const owner = await f.run(`.tugas-edit ${task.id} | judul | Owner`, {
    sender: OWNER, isOwner: true, previewTaskEdit: ({ after }) => assert.equal(after.judul, 'Owner')
  });
  assert.equal(owner.messages.length, 0);
  assert.deepEqual(f.db.getTasks(GROUP), initial.tasks);
});

test('multiline task edits preserve literal values and every other field through preview and save', async (t) => {
  const f = fixture(t);
  const task = f.addTask({ link: 'https://example.com/upload', catatan: 'Catatan lama' });
  f.addTask({ judul: 'Jangan ubah kelas B' }, OTHER_GROUP);
  const other = snapshot(f.db, OTHER_GROUP);
  const value = 'Tugas Kelompok\n· [ ] Contoh sistem terdistribusi\n\n· [ ] Cari 1 perusahaan\n  matkul deadline bukan instruksi';
  let draft;
  await f.run(`.tugas-edit ${task.id} | JUDUL | ${value.replace(/\n/g, '\r\n')}`, {
    sender: ADMIN, canManage: true, previewTaskEdit: (preview) => { draft = preview; }
  });
  assert.deepEqual(draft, { before: task, after: { ...task, judul: value }, field: 'judul', value });
  const saved = [];
  const result = await f.run(`.tugas-edit ${task.id} | judul | ${draft.value}`, {
    sender: ADMIN, canManage: true, expectedTask: draft.before,
    onTaskEdited: (updated) => saved.push(updated)
  });
  assert.match(result.text, /Tugas diperbarui/);
  const updated = f.db.getTasks(GROUP)[0];
  assert.deepEqual(updated, { ...task, judul: value });
  assert.deepEqual(saved, [updated]);
  const notes = 'Baris pertama\n- [ ] deadline besok\n  Baris berindentasi\n\nBaris terakhir';
  await f.run(`.tugas-edit ${task.id} | catatan | ${notes}`, { sender: ADMIN, canManage: true });
  const withNotes = f.db.getTasks(GROUP)[0];
  assert.deepEqual(withNotes, { ...updated, catatan: notes });
  assert.deepEqual(snapshot(f.db, OTHER_GROUP), other);
});

test('confirmed task edits reject changes to any full-record field and deletion', async (t) => {
  for (const change of ['judul', 'catatan', 'status', 'deleted', 'type', 'deadline', 'link']) {
    const f = fixture(t);
    const task = f.addTask();
    let expectedTask;
    await f.run(`.tugas-edit ${task.id} | judul | Baru`, {
      sender: ADMIN, canManage: true, previewTaskEdit: ({ before }) => { expectedTask = before; }
    });
    if (change === 'deleted') f.db.deleteTask(GROUP, task.id);
    else if (change === 'status') f.db.doneTask(GROUP, task.id);
    else f.db.updateTask(GROUP, task.id, { [change]: change === 'type' ? 'harian'
      : change === 'deadline' ? '2026-10-26 08:00 WIB'
        : change === 'link' ? 'https://example.com/changed' : 'Diubah orang lain' });
    const concurrent = snapshot(f.db);
    const update = t.mock.method(f.db, 'updateTask');
    const result = await f.run(`.tugas-edit ${task.id} | judul | Baru`, {
      sender: ADMIN, canManage: true, expectedTask,
      onTaskEdited: () => assert.fail(`stale ${change} reported a save`)
    });
    assert.match(result.text, /berubah|tidak ditemukan/i);
    assert.doesNotMatch(result.text, /Tugas diperbarui/);
    assert.equal(update.mock.callCount(), 0, change);
    assert.deepEqual(snapshot(f.db), concurrent, change);
  }
});

test('task edit fails closed when task changes while permission is awaited', async (t) => {
  for (const preview of [false, true]) {
    for (const change of ['matkul', 'status', 'deleted']) {
      const f = fixture(t);
      const task = f.addTask();
      let concurrent;
      const result = await f.run(`.tugas-edit ${task.id} | judul | Jangan simpan`, {
        sender: ADMIN,
        canManage: async () => {
          if (change === 'deleted') f.db.deleteTask(GROUP, task.id);
          else if (change === 'status') f.db.doneTask(GROUP, task.id);
          else f.db.updateTask(GROUP, task.id, { matkul: 'Jaringan' });
          concurrent = snapshot(f.db);
          return true;
        },
        ...(preview ? { previewTaskEdit: () => assert.fail('racing preview accepted') } : {}),
        onTaskEdited: () => assert.fail('racing task reported a save')
      });
      assert.match(result.text, /berubah|tidak ditemukan/i);
      assert.doesNotMatch(result.text, /Tugas diperbarui/);
      assert.deepEqual(snapshot(f.db), concurrent);
    }
  }
});

test('task edit rechecks roles, access modes, aliases and source/destination assignments', async (t) => {
  for (const change of ['admin', 'mode', 'source', 'destination', 'alias', 'membership']) {
    const f = fixture(t);
    const task = f.addTask();
    const pj = ['source', 'destination', 'membership'].includes(change);
    f.db.setGroupSettings(GROUP, {
      pj: [{ matkul: 'Basis Data', jids: [PJ] }, { matkul: 'Jaringan', jids: [PJ] }],
      courseAliases: [{ alias: 'JAR', matkul: 'Jaringan' }]
    });
    const originalMetadata = f.socket.groupMetadata;
    f.socket.groupMetadata = async (group) => {
      if (change === 'admin') f.groups[group].participants = f.groups[group].participants.map((person) => person.id === ADMIN ? { id: ADMIN } : person);
      if (change === 'membership') f.groups[group].participants = f.groups[group].participants.filter((person) => person.id !== PJ);
      if (change === 'mode') f.db.setGroupSettings(group, { academicAccess: 'onlypj' });
      if (change === 'alias') f.db.setGroupSettings(group, { courseAliases: [{ alias: 'JAR', matkul: 'Rahasia' }] });
      if (change === 'source' || change === 'destination') {
        f.db.setGroupSettings(group, { pj: [{ matkul: change === 'source' ? 'Jaringan' : 'Basis Data', jids: [PJ] }] });
      }
      return originalMetadata(group);
    };
    const result = await f.run(`.tugas-edit ${task.id} | matkul | JAR`, {
      sender: pj ? PJ : ADMIN, canManage: !pj, expectedTask: task,
      onTaskEdited: () => assert.fail(`changed ${change} reported a save`)
    });
    assert.match(result.text, /Akses ditolak/);
    assert.deepEqual(f.db.getTasks(GROUP), [task], change);
  }
});

test('task edit confirmations use the current group and current permission rather than draft authority', async (t) => {
  const f = fixture(t);
  const task = f.addTask();
  const otherTask = f.addTask({ judul: 'Tugas kelas B' }, OTHER_GROUP);
  const denied = await f.run(`.tugas-edit ${task.id} | judul | Bukan kelas ini`, {
    from: OTHER_GROUP, sender: ADMIN, canManage: true, expectedTask: task,
    onTaskEdited: () => assert.fail('cross-group snapshot accepted')
  });
  assert.match(denied.text, /berubah/i);
  assert.deepEqual(f.db.getTasks(GROUP), [task]);
  assert.deepEqual(f.db.getTasks(OTHER_GROUP), [otherTask]);
  let expectedTask;
  await f.run(`.tugas-edit ${task.id} | judul | Baru`, {
    sender: ADMIN, canManage: true, previewTaskEdit: ({ before }) => { expectedTask = before; }
  });
  f.groups[GROUP].participants = f.groups[GROUP].participants.map((person) => person.id === ADMIN ? { id: ADMIN } : person);
  const demoted = await f.run(`.tugas-edit ${task.id} | judul | Baru`, {
    sender: ADMIN, canManage: true, expectedTask,
    onTaskEdited: () => assert.fail('demoted draft author saved')
  });
  assert.match(demoted.text, /Akses ditolak/);
  assert.deepEqual(f.db.getTasks(GROUP), [task]);
});

test('only real admin or owner assigns PJ; PJ manages its own course and cannot bypass via rename', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { pj: [], announcementHour: '07:00' });
  const assigned = await f.run('.pj-add Basis Data | @628333333333', { sender: ADMIN, canManage: true });
  assert.match(assigned.text, /PJ ditetapkan/);
  assert.equal(f.db.getGroupSettings(GROUP).announcementHour, '07:00');
  assert.deepEqual(f.db.getGroupSettings(GROUP).pj, [{ matkul: 'Basis Data', jids: [PJ] }]);
  const ownTask = f.addTask();
  const otherTask = f.addTask({ matkul: 'Jaringan', judul: 'IP' });
  const ownSchedule = f.addSchedule();
  const otherSchedule = f.addSchedule({ matkul: 'Jaringan' });
  const pj = { sender: PJ };
  const added = await f.run('.tugas-add harian | basis data | Logbook | -', pj);
  assert.match(added.text, /Tugas ditambahkan/);
  await f.run(`.tugas-edit ${ownTask.id} | judul | ERD PJ`, pj);
  await f.run(`.praktikum-edit ${ownSchedule.id} | ruang | Lab 3`, pj);
  assert.equal(f.db.getTasks(GROUP)[0].judul, 'ERD PJ');
  assert.equal(f.db.getSchedules(GROUP)[0].room, 'Lab 3');
  const protectedState = snapshot(f.db);
  for (const command of [
    `.tugas-edit ${ownTask.id} | matkul | Jaringan`, `.tugas-edit ${otherTask.id} | matkul | Basis Data`,
    `.tugas-done ${otherTask.id}`, `.tugas-del ${otherTask.id}`,
    `.praktikum-edit ${ownSchedule.id} | matkul | Jaringan`, `.praktikum-edit ${otherSchedule.id} | matkul | Basis Data`,
    `.praktikum-skip ${otherSchedule.id}`, '.pj-add Jaringan | @628333333333', '.pj-del Basis Data | @628333333333'
  ]) {
    await f.run(command, pj);
    assert.deepEqual(snapshot(f.db), protectedState, command);
  }
  const outsider = await f.run('.pj-add Basis Data | @629999999999', { sender: ADMIN, canManage: true });
  assert.match(outsider.text, /harus anggota grup/);
  const removed = await f.run('.pj-del basis data | @628333333333', { sender: OWNER, isOwner: true });
  assert.match(removed.text, /PJ dicabut/);
  assert.deepEqual(f.db.getGroupSettings(GROUP).pj, []);
  const noLongerPj = await f.run(`.tugas-done ${ownTask.id}`, pj);
  assert.match(noLongerPj.text, /Tidak diizinkan/);
});

test('verified sender aliases support PN/LID PJ access without consulting quoted participants', async (t) => {
  const f = fixture(t);
  const lid = '123456789@lid';
  f.groups[GROUP].participants.push({ id: lid, phoneNumber: PJ });
  await f.run('.pj-add Basis Data | @123456789', { sender: ADMIN, canManage: true });
  const task = f.addTask();
  const result = await f.run(`.tugas-edit ${task.id} | judul | Via LID`, { sender: lid, senderAliases: [lid] });
  assert.match(result.text, /Tugas diperbarui/);
  assert.equal(f.db.getTasks(GROUP)[0].judul, 'Via LID');
  const other = f.addTask({ matkul: 'Jaringan', judul: 'Di luar hak PJ' });
  const denied = await f.run(`.tugas-edit ${other.id} | judul | Disusupi`, { sender: lid, senderAliases: [lid] });
  assert.match(denied.text, /Tidak diizinkan/);
  assert.equal(f.db.getTasks(GROUP).find((item) => item.id === other.id).judul, 'Di luar hak PJ');
  const stranger = await f.run(`.tugas-edit ${task.id} | judul | Disusupi`, { sender: '999@lid', senderAliases: ['999@lid'] });
  assert.match(stranger.text, /Tidak diizinkan/);
});

test('practicum editing, off/on and next-occurrence skip share consistent dates with daily views', async (t) => {
  const f = fixture(t);
  const admin = { sender: ADMIN, canManage: true };
  await f.run('.praktikum-add Senin | 08:00-10:00 | Basis Data | Lab 2 | Bawa modul', admin);
  const schedule = f.db.getSchedules(GROUP)[0];
  const skipped = await f.run(`.praktikum-skip ${schedule.id}`, admin);
  assert.match(skipped.text, /19 Okt 2026 WIB/);
  assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, '2026-10-19');
  const today = await f.run('.jadwal');
  const digest = await f.run('.rekap');
  assert.match(today.text, /DILEWATI/);
  assert.match(digest.text, /DILEWATI/);
  await f.run(`.praktikum-edit ${schedule.id} | hari | Selasa`, admin);
  assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, null);
  await f.run(`.praktikum-edit ${schedule.id} | jam | 09:00-11:00`, admin);
  const tomorrow = await f.run(`.praktikum-skip ${schedule.id}`, admin);
  assert.match(tomorrow.text, /20 Okt 2026 WIB/);
  assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, '2026-10-20');
  await f.run(`.praktikum-skip ${schedule.id} 2026-10-21`, admin);
  assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, '2026-10-20');
  await f.run(`.praktikum-skip ${schedule.id} 2026-10-27`, admin);
  assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, '2026-10-27');
  await f.run(`.praktikum-off ${schedule.id}`, admin);
  assert.equal(f.db.getSchedules(GROUP).length, 0);
  const disabledSkip = await f.run(`.praktikum-skip ${schedule.id}`, admin);
  assert.match(disabledSkip.text, /Jadwal nonaktif/);
  await f.run(`.praktikum-on ${schedule.id}`, admin);
  assert.equal(f.db.getSchedules(GROUP)[0].active, true);
  await f.run(`.praktikum-del ${schedule.id}`, admin);
  assert.equal(f.db.getSchedules(GROUP, { onlyActive: false }).length, 0);
});

test('chosen-date schedules show tomorrow skips and exclude inactive schedules and other groups', async (t) => {
  const f = fixture(t, new Date('2026-10-18T17:00:00.000Z')); // Monday midnight WIB.
  f.addTask({ judul: 'Tugas bukan jadwal' });
  const monday = f.addSchedule({ matkul: 'Senin aktif' });
  const early = f.addSchedule({ day: 'Selasa', matkul: 'Selasa pagi', startTime: '08:00', endTime: '09:00' });
  const late = f.addSchedule({ day: 'Selasa', matkul: 'Selasa siang', startTime: '13:00', endTime: '15:00' });
  const inactive = f.addSchedule({ day: 'Selasa', matkul: 'Selasa nonaktif' });
  f.db.toggleSchedule(GROUP, inactive.id, false);
  f.addSchedule({ day: 'Selasa', matkul: 'Rahasia jadwal grup lain' }, OTHER_GROUP);
  await f.run(`.praktikum-skip ${early.id} 2026-10-20`, { sender: ADMIN, canManage: true });
  const tomorrow = await f.run('.jadwal besok');
  assert.ok(tomorrow.text.includes(early.matkul));
  assert.ok(tomorrow.text.includes(late.matkul));
  assert.ok(tomorrow.text.indexOf(`[${early.id}]`) < tomorrow.text.indexOf(`[${late.id}]`));
  assert.match(tomorrow.text, /DILEWATI/);
  assert.doesNotMatch(tomorrow.text, /Senin aktif|Selasa nonaktif|Rahasia jadwal grup lain|Tugas bukan jadwal/);
  const nextTuesday = await f.run('.jadwal hariini', { now: new Date('2026-10-27T00:00:00.000Z') });
  assert.ok(nextTuesday.text.includes(early.matkul));
  assert.doesNotMatch(nextTuesday.text, /DILEWATI/);
  for (const command of ['.jadwal', '.jadwal hariini', '.rekap']) {
    const today = await f.run(command);
    assert.ok(today.text.includes(monday.matkul));
    assert.equal(today.text.includes(early.matkul), false);
  }
  const ownerTomorrow = await f.run(`.jadwal besok | ${OTHER_GROUP}`, { from: OWNER, sender: OWNER, isOwner: true, isGroup: false });
  assert.match(ownerTomorrow.text, /Rahasia jadwal grup lain/);
  assert.doesNotMatch(ownerTomorrow.text, /Selasa pagi|Selasa siang/);
  assert.ok(ownerTomorrow.messages.every((message) => message.to === OWNER));
  const rejected = await f.run('.rekap besok');
  assert.doesNotMatch(rejected.text, /Tugas bukan jadwal|Selasa pagi|Selasa siang/);
});

test('explicit schedule dates use their actual weekday and skip only the selected occurrence', async (t) => {
  const f = fixture(t, new Date('2026-10-18T17:00:00.000Z')); // Monday midnight WIB.
  f.addSchedule({ matkul: 'Senin bukan tanggal pilihan' });
  const skipped = f.addSchedule({ day: 'Selasa', matkul: 'Pertemuan diliburkan', startTime: '08:00', endTime: '09:00' });
  const late = f.addSchedule({ day: 'Selasa', matkul: 'Pertemuan tetap aktif', startTime: '13:00', endTime: '15:00' });
  const inactive = f.addSchedule({ day: 'Selasa', matkul: 'Pertemuan nonaktif' });
  f.db.toggleSchedule(GROUP, inactive.id, false);
  f.addSchedule({ day: 'Selasa', matkul: 'Rahasia praktikum tanggal lain' }, OTHER_GROUP);
  f.db.skipSchedule(GROUP, skipped.id, '2026-10-27', NOW);
  const initial = snapshot(f.db);
  const result = await f.run('.jadwal 2026-10-27');
  assert.match(result.text, /\*VCLASS · Praktikum pada 27 Okt 2026 WIB\*/);
  assert.match(result.text, /Selasa, 27 Okt 2026 WIB/);
  assert.ok(result.text.indexOf(`[${skipped.id}]`) < result.text.indexOf(`[${late.id}]`));
  assert.match(result.text, /Status: DILEWATI/);
  assert.match(result.text, /Status: AKTIF/);
  assert.doesNotMatch(result.text, /Senin bukan tanggal pilihan|Pertemuan nonaktif|Rahasia praktikum tanggal lain/);
  for (const [date, header] of [['2026-10-20', '20 Okt 2026'], ['2026-11-03', '03 Nov 2026']]) {
    const another = await f.run(`.jadwal ${date}`);
    assert.ok(another.text.includes(`[${skipped.id}]`));
    assert.ok(another.text.includes(`[${late.id}]`));
    assert.ok(another.text.includes(`Selasa, ${header} WIB`));
    assert.doesNotMatch(another.text, /DILEWATI/);
  }
  const empty = await f.run('.jadwal 2026-10-28');
  assert.match(empty.text, /Rabu, 28 Okt 2026 WIB/);
  assert.match(empty.text, /Tidak ada praktikum aktif pada 28 Okt 2026 WIB/);
  const owner = await f.run(`.jadwal 2026-10-27 | ${OTHER_GROUP}`, { from: OWNER, sender: OWNER, isOwner: true });
  assert.match(owner.text, /Rahasia praktikum tanggal lain/);
  assert.doesNotMatch(owner.text, /Pertemuan diliburkan|Pertemuan tetap aktif/);
  assert.deepEqual(snapshot(f.db), initial);
});

test('date-read command guides and category menus document strict WIB selection', async (t) => {
  const f = fixture(t);
  const tasks = commandGuide('tugas');
  assert.match(tasks, /tanggal YYYY-MM-DD/);
  assert.match(tasks, /deadline YYYY-MM-DD/);
  assert.match(tasks, /WIB/);
  const schedules = commandGuide('jadwal');
  assert.match(schedules, /YYYY-MM-DD/);
  assert.match(schedules, /DILEWATI/);
  const taskMenu = await f.run('.menu tugas');
  assert.match(taskMenu.text, /\.tugas tanggal YYYY-MM-DD/);
  assert.match(taskMenu.text, /\.tugas deadline YYYY-MM-DD/);
  const practicalMenu = await f.run('.menu praktikum');
  assert.match(practicalMenu.text, /hariini\|besok\|YYYY-MM-DD/);
});

test('skip after a class has started targets the following week; past explicit occurrence is rejected', async (t) => {
  const f = fixture(t, new Date('2026-10-19T02:00:00.000Z')); // Monday 09:00 WIB.
  const schedule = f.addSchedule();
  const admin = { sender: ADMIN, canManage: true };
  await f.run(`.praktikum-skip ${schedule.id}`, admin);
  assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, '2026-10-26');
  const result = await f.run(`.praktikum-skip ${schedule.id} 2026-10-19`, admin);
  assert.match(result.text, /belum dimulai/);
  assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, '2026-10-26');
});

test('skip exactly at the start targets next week, not a class already starting', async (t) => {
  const f = fixture(t, new Date('2026-10-19T01:00:00.000Z')); // Monday 08:00 WIB.
  const schedule = f.addSchedule();
  await f.run(`.praktikum-skip ${schedule.id}`, { sender: ADMIN, canManage: true });
  assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, '2026-10-26');
});

test('owner DM selector is removed before every academic parser and cannot pollute persisted fields', async (t) => {
  const f = fixture(t);
  const ownerDm = { from: OWNER, sender: OWNER, isOwner: true };
  let result = await f.run(`.tugas-add reguler | Basis Data | ERD | 2026-10-25 23:59 | - | Catatan asli | ${GROUP}`, ownerDm);
  assert.match(result.text, /Tugas ditambahkan/);
  const task = f.db.getTasks(GROUP)[0];
  assert.equal(task.catatan, 'Catatan asli');
  assert.equal(task.link, '');
  assert.doesNotMatch(JSON.stringify(task), /@g\.us/);
  await f.run(`.tugas-edit ${task.id} | judul | Judul DM | ${GROUP}`, ownerDm);
  assert.equal(f.db.getTasks(GROUP)[0].judul, 'Judul DM');
  await f.run(`.praktikum-add Senin | 08:00-10:00 | Basis Data | Lab DM | ${GROUP}`, ownerDm);
  const schedule = f.db.getSchedules(GROUP)[0];
  assert.equal(schedule.room, 'Lab DM');
  assert.equal(schedule.catatan, '');
  await f.run(`.praktikum-edit ${schedule.id} | catatan | Catatan DM | ${GROUP}`, ownerDm);
  assert.equal(f.db.getSchedules(GROUP)[0].catatan, 'Catatan DM');
  await f.run(`.praktikum-skip ${schedule.id} | ${GROUP}`, ownerDm);
  assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, '2026-10-19');
  await f.run(`.pj-add Basis Data | @628333333333 | ${GROUP}`, ownerDm);
  assert.equal(f.db.getGroupSettings(GROUP).pj[0].matkul, 'Basis Data');
  for (const command of ['tugas semua', `tugas ${task.id}`, 'praktikum', `praktikum ${schedule.id}`, 'jadwal', 'rekap', 'pj list', 'menu tugas']) {
    result = await f.run(`.${command} | ${GROUP}`, ownerDm);
    assert.ok(result.messages.every((message) => message.to === OWNER));
  }
  for (const command of [`praktikum-off ${schedule.id}`, `praktikum-on ${schedule.id}`, 'pj-del Basis Data | @628333333333', `tugas-done ${task.id}`, `tugas-del ${task.id}`, `praktikum-del ${schedule.id}`]) {
    result = await f.run(`.${command} | ${GROUP}`, ownerDm);
  }
  assert.equal(f.db.getTasks(OTHER_GROUP, { includeDone: true }).length, 0);
  assert.equal(f.db.getSchedules(OTHER_GROUP, { onlyActive: false }).length, 0);
});

test('DM requires owner, explicit trailing selector and verified bot membership', async (t) => {
  const f = fixture(t);
  const initial = snapshot(f.db);
  const ownerDm = { from: OWNER, sender: OWNER, isOwner: true };
  const noSelector = await f.run('.tugas', ownerDm);
  assert.match(noSelector.text, /wajib memilih grup/);
  const malformed = await f.run(`.tugas ${GROUP}`, ownerDm);
  assert.match(malformed.text, /kolom terakhir/);
  const notOwner = await f.run(`.tugas | ${GROUP}`, { from: MEMBER, sender: MEMBER });
  assert.match(notOwner.text, /DM hanya untuk owner/);
  const notParticipating = await f.run(`.tugas-add reguler | Basis Data | ERD | 2026-10-25 23:59 | ${UNKNOWN_GROUP}`, ownerDm);
  assert.match(notParticipating.text, /Bot tidak mengikuti grup/);
  assert.deepEqual(snapshot(f.db), initial);
  assert.equal(f.db.getTasks(UNKNOWN_GROUP).length, 0);
  delete f.socket.groupFetchAllParticipating;
  await f.run(`.tugas | ${GROUP}`, ownerDm);
  f.groups[OTHER_GROUP].participants = [{ id: MEMBER }];
  const absentBot = await f.run(`.tugas | ${OTHER_GROUP}`, ownerDm);
  assert.match(absentBot.text, /Bot tidak mengikuti grup/);
});

test('group-local IDs cannot edit another group data', async (t) => {
  const f = fixture(t);
  f.addTask({ judul: 'Tugas kelas A' });
  f.addTask({ judul: 'Tugas kelas B' }, OTHER_GROUP);
  const result = await f.run('.tugas-edit T1 | judul | Revisi A', { sender: ADMIN, canManage: true });
  assert.match(result.text, /Tugas diperbarui/);
  assert.equal(f.db.getTasks(GROUP)[0].judul, 'Revisi A');
  assert.equal(f.db.getTasks(OTHER_GROUP)[0].judul, 'Tugas kelas B');
});

test('unknown academic commands/subcommands show actionable help without mutation', async (t) => {
  const f = fixture(t);
  const initial = snapshot(f.db);
  for (const command of ['.tugas nonsense', '.praktikum nonsense', '.pj nonsense', '.menu nonsense', '.menu __proto__', '.menu constructor', '.tugas-unknown', '.praktikum-unknown', '.pj-unknown']) {
    const result = await f.run(command);
    assert.equal(result.handled, true);
    assert.deepEqual(snapshot(f.db), initial);
  }
});


test('long task lists retain the last record and splitting preserves Unicode boundaries', async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 20; i += 1) f.addTask({ judul: `Tugas ${i}`, catatan: 'Isi catatan cukup panjang untuk pesan kelas. '.repeat(8) });
  const result = await f.run('.tugas semua');
  assert.ok(result.messages.length > 1);
  assert.ok(result.messages.every((message) => message.content.text.length <= 3500));
  assert.match(result.text, /Tugas 19/);
  const unicode = `AB${'teks '.repeat(25)}📚selesai`;
  const chunks = splitText(unicode, 11);
  assert.equal(chunks.join(''), unicode);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 11);
    assert.doesNotMatch(chunk, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
  }
});

test('persistence exceptions produce actionable failure, never a success confirmation', async (t) => {
  const f = fixture(t);
  const brokenDb = Object.create(f.db);
  brokenDb.addTask = () => { throw new Error('Penyimpanan gagal: disk hanya-baca.'); };
  const result = await f.run('.tugas-add reguler | Basis Data | ERD | 2026-10-25 23:59', { sender: ADMIN, canManage: true, db: brokenDb });
  assert.match(result.text, /Penyimpanan gagal/);
  assert.doesNotMatch(result.text, /Tugas ditambahkan/);
  assert.equal(f.db.getTasks(GROUP).length, 0);
});

test('task deadlines sort nearest first with undated daily routines last; schedules sort weekday/time', async (t) => {
  const f = fixture(t);
  const distant = f.addTask({ judul: 'Paling akhir', deadline: '2026-12-01 23:59 WIB' });
  const undated = f.addTask({ type: 'harian', judul: 'Tanpa akhir', deadline: '' });
  const near = f.addTask({ judul: 'Paling dekat', deadline: '2026-10-20 23:59 WIB' });
  const tasks = await f.run('.tugas');
  assert.ok(tasks.text.indexOf(`[${near.id}]`) < tasks.text.indexOf(`[${distant.id}]`));
  assert.ok(tasks.text.indexOf(`[${distant.id}]`) < tasks.text.indexOf(`[${undated.id}]`));
  const tuesday = f.addSchedule({ day: 'Selasa', startTime: '08:00', endTime: '10:00' });
  const lateMonday = f.addSchedule({ startTime: '13:00', endTime: '15:00' });
  const earlyMonday = f.addSchedule();
  const schedules = await f.run('.praktikum');
  assert.ok(schedules.text.indexOf(`[${earlyMonday.id}]`) < schedules.text.indexOf(`[${lateMonday.id}]`));
  assert.ok(schedules.text.indexOf(`[${lateMonday.id}]`) < schedules.text.indexOf(`[${tuesday.id}]`));
  for (const command of ['.jadwal', '.rekap']) {
    const today = await f.run(command);
    assert.ok(today.text.indexOf(`[${earlyMonday.id}]`) < today.text.indexOf(`[${lateMonday.id}]`));
    assert.equal(today.text.includes(`[${tuesday.id}]`), false);
  }
});

test('invalid edit values never mutate existing task or practicum records', async (t) => {
  const f = fixture(t);
  const task = f.addTask();
  const schedule = f.addSchedule();
  const initial = snapshot(f.db);
  for (const command of [
    `.tugas-edit ${task.id} | unknown | value`,
    `.tugas-edit ${task.id} | deadline | 2026-10-25 24:00`,
    `.tugas-edit ${task.id} | judul | -`,
    `.praktikum-edit ${schedule.id} | jam | 08:00`,
    `.praktikum-edit ${schedule.id} | jam | 11:00-10:00`,
    `.praktikum-edit ${schedule.id} | hari | Noday`,
    `.praktikum-edit ${schedule.id} | ruang | -`
  ]) {
    await f.run(command, { sender: ADMIN, canManage: true });
    assert.deepEqual(snapshot(f.db), initial, command);
  }
});

test('legacy command aliases use the same parser and permissions', async (t) => {
  const f = fixture(t);
  const admin = { sender: ADMIN, canManage: true };
  await f.run('.tambahtugas harian | Basis Data | Logbook | -', admin);
  const task = f.db.getTasks(GROUP)[0];
  await f.run(`.selesaitugas ${task.id}`, admin);
  assert.equal(f.db.getTasks(GROUP, { includeDone: true })[0].status, 'done');
  await f.run(`.hapustugas ${task.id}`, admin);
  assert.equal(f.db.getTasks(GROUP, { includeDone: true }).length, 0);
  await f.run('.tambahpraktikum Senin | 08:00-10:00 | Basis Data | Lab 2', admin);
  assert.match((await f.run('.listpraktikum')).text, /Lab 2/);
  assert.match((await f.run('.digest')).text, /Rekap akademik/);
});

test('an unfinished task is overdue exactly at its WIB deadline in every view', async (t) => {
  const f = fixture(t);
  f.addTask({ judul: 'Tepat batas', deadline: '2026-10-19 07:30 WIB' });
  const active = await f.run('.tugas');
  assert.doesNotMatch(active.text, /Tepat batas/);
  for (const command of ['.tugas terlambat', '.tugas semua', '.rekap']) {
    const result = await f.run(command);
    assert.match(result.text, /Tepat batas/);
    assert.match(result.text, /TERLAMBAT/);
  }
});

test('name-first task commands persist the intended title, deadline and course with optional fields', async (t) => {
  const f = fixture(t);
  await f.run('.tugasadd Laporan tahap II | 2030-04-12 23:59 | Basis Data | - | Kerjakan sendiri', { sender: ADMIN, canManage: true });
  const task = f.db.getTasks(GROUP)[0];
  assert.equal(task.judul, 'Laporan tahap II');
  assert.equal(task.deadline, '2030-04-12 23:59 WIB');
  assert.equal(task.matkul, 'Basis Data');
  assert.equal(task.link, '');
  assert.equal(task.catatan, 'Kerjakan sendiri');
  await f.run('.tugasharian Laporan rutin | Basis Data | -', { sender: ADMIN, canManage: true });
  const daily = f.db.getTasks(GROUP)[1];
  assert.equal(daily.type, 'harian');
  assert.equal(daily.deadline, '');
  assert.equal(daily.judul, 'Laporan rutin');
});

test('name-first task validation and course-scoped PJ permissions cannot be bypassed by reordered fields', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { pj: [{ matkul: 'Basis Data', jids: [PJ] }] });
  const initial = snapshot(f.db);
  for (const text of [
    '.tugasadd Basis Data | 2030-04-12 23:59 | Jaringan',
    '.tugasadd Laporan | 2030-02-30 23:59 | Basis Data',
    '.tugasadd Laporan | - | Basis Data',
    '.tugasharian Laporan | Jaringan | -'
  ]) {
    await f.run(text, { sender: PJ });
    assert.deepEqual(snapshot(f.db), initial);
  }
  await f.run('.tugasadd Laporan | 2030-04-12 23:59 | Basis Data', { sender: PJ });
  assert.equal(f.db.getTasks(GROUP)[0].createdBy, PJ);
});

test('owner DM name-first tasks and practicum short commands retain explicit group isolation', async (t) => {
  const f = fixture(t);
  const owner = { from: OWNER, sender: OWNER, isOwner: true };
  await f.run(`.tugasadd Laporan | 2030-04-12 23:59 | Basis Data | - | Catatan | ${GROUP}`, owner);
  await f.run(`.praktikumadd Senin | 08:00-10:00 | Basis Data | Lab 2 | ${GROUP}`, owner);
  assert.equal(f.db.getTasks(GROUP)[0].catatan, 'Catatan');
  assert.equal(f.db.getTasks(GROUP)[0].judul, 'Laporan');
  assert.equal(f.db.getSchedules(GROUP)[0].room, 'Lab 2');
  assert.deepEqual(f.db.getTasks(OTHER_GROUP), []);
  assert.deepEqual(f.db.getSchedules(OTHER_GROUP), []);
});

test('email submission links survive task creation, edits and detail views', async (t) => {
  const f = fixture(t);
  const admin = { sender: ADMIN, canManage: true };
  const email = 'mailto:tugas.kelas@example.com?subject=Laporan%20PPSI';
  await f.run(`.tugasadd Laporan PPSI | 2026-10-25 23:59 | PPSI | ${email}`, admin);
  const saved = f.db.getTasks(GROUP)[0];
  assert.ok(saved);
  assert.equal(saved.link, email);
  assert.ok((await f.run(`.tugas ${saved.id}`)).text.includes(email));
  await f.run(`.tugas-edit ${saved.id} | link | mailto:dosen@example.ac.id`, admin);
  assert.equal(f.db.getTasks(GROUP)[0].link, 'mailto:dosen@example.ac.id');
  await f.run('.tugasharian Logbook | PPSI | - | mailto:dosen@example.ac.id', admin);
  assert.equal(f.db.getTasks(GROUP).at(-1).link, 'mailto:dosen@example.ac.id');
  await f.run(`.tugas-edit ${saved.id} | link | https://example.com/upload`, admin);
  assert.equal(f.db.getTasks(GROUP)[0].link, 'https://example.com/upload');
  await f.run(`.tugas-edit ${saved.id} | link | -`, admin);
  assert.equal(f.db.getTasks(GROUP)[0].link, '');
});

test('invalid email targets and unsupported schemes cannot replace submission links', async (t) => {
  const f = fixture(t);
  const original = f.addTask({ link: 'https://example.com/upload' });
  const admin = { sender: ADMIN, canManage: true };
  for (const link of ['mailto:', 'mailto:not-an-email', 'mailto:dosen@', 'mailto:dosen @gmail.com', 'javascript:alert(1)', 'file:///tmp/report']) {
    await f.run(`.tugasadd Laporan | 2026-10-25 23:59 | PPSI | ${link}`, admin);
    assert.equal(f.db.getTasks(GROUP).length, 1);
    await f.run(`.tugas-edit ${original.id} | link | ${link}`, admin);
    assert.equal(f.db.getTasks(GROUP)[0].link, original.link);
  }
});

test('admins can select persistent independent group modes without losing PJ assignments', async (t) => {
  const f = fixture(t);
  const admin = { sender: ADMIN, canManage: true };
  f.db.setGroupSettings(GROUP, { label: 'Kelas A', pj: [{ matkul: 'Basis Data', jids: [PJ] }] });
  await f.run('.onlypj', admin);
  assert.equal(f.db.getGroupSettings(GROUP).academicAccess, 'onlypj');
  await f.run('.onlyadmin', { ...admin, from: OTHER_GROUP });
  const restored = createDatabase(f.directory);
  assert.equal(restored.getGroupSettings(GROUP).academicAccess, 'onlypj');
  assert.equal(restored.getGroupSettings(OTHER_GROUP).academicAccess, 'onlyadmin');
  assert.equal(restored.getGroupSettings(GROUP).label, 'Kelas A');
  assert.deepEqual(restored.getGroupSettings(GROUP).pj, [{ matkul: 'Basis Data', jids: [PJ] }]);
  const before = snapshot(f.db);
  for (const actor of [MEMBER, PJ]) {
    for (const command of ['.onlyadmin', '.onlypj', '.akses standar']) {
      await f.run(command, { sender: actor });
      assert.deepEqual(snapshot(f.db), before);
    }
  }
  await f.run(`.onlyadmin | ${OTHER_GROUP}`, admin);
  assert.deepEqual(snapshot(f.db), before);
  await f.run('.akses standar', admin);
  assert.equal(f.db.getGroupSettings(GROUP).academicAccess, 'standar');
  assert.equal(f.db.getGroupSettings(OTHER_GROUP).academicAccess, 'onlyadmin');
});

test('onlypj and onlyadmin protect every task and practicum mutation while leaving reads available', async (t) => {
  for (const mode of ['onlypj', 'onlyadmin']) {
    const f = fixture(t);
    const item = f.addTask(), practical = f.addSchedule();
    f.db.setGroupSettings(GROUP, { academicAccess: mode, pj: [{ matkul: 'Basis Data', jids: [PJ] }] });
    const initial = snapshot(f.db);
    const writes = [
      '.tugasadd Baru | 2026-10-25 23:59 | Basis Data',
      '.tugasharian Rutin | Basis Data | -',
      '.tugas-add reguler | Basis Data | Lama | 2026-10-25 23:59',
      `.tugas-edit ${item.id} | judul | Diubah`, `.tugas-done ${item.id}`, `.tugas-del ${item.id}`,
      '.praktikumadd Selasa | 08:00-10:00 | Basis Data | Lab 1',
      '.praktikum-add Selasa | 08:00-10:00 | Basis Data | Lab 1',
      `.praktikum-edit ${practical.id} | ruang | Lab 99`, `.praktikum-del ${practical.id}`,
      `.praktikum-skip ${practical.id}`, `.praktikum-off ${practical.id}`, `.praktikum-on ${practical.id}`
    ];
    const deniedActor = mode === 'onlypj' ? ADMIN : PJ;
    for (const actor of [deniedActor, MEMBER]) {
      for (const command of writes) {
        const result = await f.run(command, { sender: actor, canManage: actor === ADMIN });
        assert.match(result.text, /Akses ditolak/, `${mode}: ${actor}: ${command}`);
        assert.deepEqual(snapshot(f.db), initial);
      }
      for (const command of ['.tugas', '.praktikum', '.rekap', '.jadwal', '.pj list', '.akses']) {
        const result = await f.run(command, { sender: actor, canManage: actor === ADMIN });
        assert.doesNotMatch(result.text, /Akses ditolak/);
        assert.deepEqual(snapshot(f.db), initial);
      }
    }
  }
});

test('eligible PJ or admin can complete task and practicum lifecycles in restricted modes', async (t) => {
  for (const mode of ['onlypj', 'onlyadmin']) {
    const f = fixture(t);
    f.db.setGroupSettings(GROUP, { academicAccess: mode, pj: [{ matkul: 'Basis Data', jids: [PJ] }] });
    const actor = { sender: mode === 'onlypj' ? PJ : ADMIN, canManage: mode === 'onlyadmin' };
    await f.run('.tugasadd Laporan | 2026-10-25 23:59 | Basis Data', actor);
    const item = f.db.getTasks(GROUP)[0];
    assert.ok(item);
    await f.run(`.tugas-edit ${item.id} | judul | Laporan revisi`, actor);
    assert.equal(f.db.getTasks(GROUP)[0].judul, 'Laporan revisi');
    await f.run(`.tugas-done ${item.id}`, actor);
    assert.equal(f.db.getTasks(GROUP, { includeDone: true })[0].status, 'done');
    await f.run(`.tugas-del ${item.id}`, actor);
    assert.deepEqual(f.db.getTasks(GROUP, { includeDone: true }), []);
    await f.run('.praktikumadd Senin | 08:00-10:00 | Basis Data | Lab 1', actor);
    const practical = f.db.getSchedules(GROUP)[0];
    assert.ok(practical);
    await f.run(`.praktikum-edit ${practical.id} | ruang | Lab 2`, actor);
    assert.equal(f.db.getSchedules(GROUP)[0].room, 'Lab 2');
    await f.run(`.praktikum-off ${practical.id}`, actor);
    assert.equal(f.db.getSchedules(GROUP, { onlyActive: false })[0].active, false);
    await f.run(`.praktikum-on ${practical.id}`, actor);
    assert.equal(f.db.getSchedules(GROUP)[0].active, true);
    await f.run(`.praktikum-skip ${practical.id}`, actor);
    assert.equal(f.db.getSchedules(GROUP)[0].skipUntil, '2026-10-19');
    await f.run(`.praktikum-del ${practical.id}`, actor);
    assert.deepEqual(f.db.getSchedules(GROUP, { onlyActive: false }), []);
  }
});

test('onlypj checks both courses even for an admin assigned PJ and preserves verified LID access', async (t) => {
  const f = fixture(t);
  const lid = '123456789@lid';
  f.groups[GROUP].participants.push({ id: lid, phoneNumber: PJ });
  f.db.setGroupSettings(GROUP, { academicAccess: 'onlypj', pj: [{ matkul: 'Basis Data', jids: [ADMIN, PJ] }] });
  const item = f.addTask(), practical = f.addSchedule();
  const other = f.addTask({ matkul: 'Jaringan' });
  for (const command of [
    `.tugas-edit ${item.id} | matkul | Jaringan`,
    `.tugas-edit ${other.id} | matkul | Basis Data`,
    `.praktikum-edit ${practical.id} | matkul | Jaringan`
  ]) {
    const before = snapshot(f.db);
    await f.run(command, { sender: ADMIN, canManage: true });
    assert.deepEqual(snapshot(f.db), before);
  }
  await f.run(`.tugas-edit ${item.id} | judul | LID berizin`, { sender: lid, senderAliases: [lid] });
  assert.equal(f.db.getTasks(GROUP)[0].judul, 'LID berizin');
  await f.run(`.praktikum-edit ${practical.id} | ruang | Admin juga PJ`, { sender: ADMIN, canManage: true });
  assert.equal(f.db.getSchedules(GROUP)[0].room, 'Admin juga PJ');
});

test('owner DM can set a selected group mode and manage unassigned courses in both restricted modes', async (t) => {
  const f = fixture(t);
  const owner = { from: OWNER, sender: OWNER, isOwner: true, isGroup: false };
  await f.run(`.onlypj | ${GROUP}`, owner);
  await f.run(`.onlyadmin | ${OTHER_GROUP}`, owner);
  assert.equal(f.db.getGroupSettings(GROUP).academicAccess, 'onlypj');
  assert.equal(f.db.getGroupSettings(OTHER_GROUP).academicAccess, 'onlyadmin');
  for (const group of [GROUP, OTHER_GROUP]) {
    await f.run(`.tugasadd Darurat | 2026-10-25 23:59 | Belum ada PJ | ${group}`, owner);
    await f.run(`.praktikumadd Senin | 08:00-10:00 | Belum ada PJ | Lab 1 | ${group}`, owner);
    assert.equal(f.db.getTasks(group)[0].matkul, 'Belum ada PJ');
    assert.equal(f.db.getSchedules(group)[0].matkul, 'Belum ada PJ');
  }
  const before = snapshot(f.db);
  await f.run('.onlyadmin', owner);
  await f.run('.onlypj on', { sender: ADMIN, canManage: true });
  await f.run('.akses semua', { sender: ADMIN, canManage: true });
  assert.deepEqual(snapshot(f.db), before);
});

test('announcement destination is persistent and does not move task data or manual replies', async (t) => {
  const f = fixture(t);
  const item = f.addTask();
  const admin = { sender: ADMIN, canManage: true };
  f.db.setGroupSettings(GROUP, { academicAccess: 'onlypj', pj: [{ matkul: 'Basis Data', jids: [PJ] }] });
  await f.run(`.pengumuman set ${OTHER_GROUP}`, admin);
  assert.equal(createDatabase(f.directory).getGroupSettings(GROUP).announcementGroup, OTHER_GROUP);
  assert.equal(f.db.getGroupSettings(OTHER_GROUP).announcementGroup, null);
  assert.equal(f.db.getGroupSettings(GROUP).academicAccess, 'onlypj');
  await f.run('.pj-add Basis Data | @628222222222', admin);
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, OTHER_GROUP);
  const detail = await f.run(`.tugas ${item.id}`);
  assert.ok(detail.text.includes(item.judul));
  assert.ok(detail.messages.every((entry) => entry.to === GROUP));
  assert.deepEqual(f.db.getTasks(OTHER_GROUP), []);
  await f.run('.pengumuman reset', admin);
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, null);
  assert.equal(f.db.getTasks(GROUP)[0].judul, item.judul);
});

test('announcement configuration requires source and target admin roles and an eligible bot', async (t) => {
  const f = fixture(t);
  const admin = { sender: ADMIN, canManage: true };
  for (const sender of [MEMBER, PJ]) {
    for (const payload of [`set ${OTHER_GROUP}`, 'reset', 'daftar']) {
      const result = await f.run(`.pengumuman ${payload}`, { sender });
      assert.match(result.text, /Akses ditolak/);
      assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, null);
    }
  }
  f.groups[OTHER_GROUP].participants = [{ id: BOT }, { id: ADMIN }];
  await f.run(`.pengumuman set ${OTHER_GROUP}`, admin);
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, null);
  f.groups[OTHER_GROUP].participants = [{ id: ADMIN, admin: 'admin' }];
  await f.run(`.pengumuman set ${OTHER_GROUP}`, { sender: OWNER, isOwner: true });
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, null);
  f.groups[OTHER_GROUP].participants.push({ id: BOT });
  f.groups[OTHER_GROUP].announce = true;
  await f.run(`.pengumuman set ${OTHER_GROUP}`, admin);
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, null);
  f.groups[OTHER_GROUP].participants.find((entry) => entry.id === BOT).admin = 'admin';
  await f.run(`.pengumuman set ${OTHER_GROUP}`, admin);
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, OTHER_GROUP);
});

test('announcement destination listing does not disclose groups a source admin cannot administer', async (t) => {
  const f = fixture(t);
  f.groups[UNKNOWN_GROUP] = { subject: 'Grup rahasia', participants: [{ id: BOT }, { id: ADMIN }] };
  const result = await f.run('.pengumuman daftar', { sender: ADMIN, canManage: true });
  assert.ok(result.text.includes(OTHER_GROUP));
  assert.equal(result.text.includes(UNKNOWN_GROUP), false);
  assert.equal(result.text.includes('Grup rahasia'), false);
  const status = await f.run('.pengumuman');
  assert.doesNotMatch(status.text, /Akses ditolak/);
  for (const payload of ['set not-a-group', 'set 123@s.whatsapp.net', `set ${OTHER_GROUP} | ${OTHER_GROUP}`]) {
    await f.run(`.pengumuman ${payload}`, { sender: ADMIN, canManage: true });
    assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, null);
  }
});

test('owner DM distinguishes announcement destination from explicit source group', async (t) => {
  const f = fixture(t);
  const owner = { from: OWNER, sender: OWNER, isOwner: true, isGroup: false };
  f.groups[OTHER_GROUP].participants = [{ id: BOT }];
  await f.run(`.pengumuman set ${OTHER_GROUP} | ${GROUP}`, owner);
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, OTHER_GROUP);
  assert.equal(f.db.getGroupSettings(OTHER_GROUP).announcementGroup, null);
  await f.run(`.pengumuman reset | ${GROUP}`, owner);
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, null);
  await f.run(`.pengumuman set ${OTHER_GROUP}`, owner);
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, null);
});

test('announcement target admin checks accept verified LID aliases without trusting quoted identities', async (t) => {
  const f = fixture(t);
  const lid = '123456789@lid';
  f.groups[OTHER_GROUP].participants = [{ id: BOT }, { id: lid, phoneNumber: ADMIN, admin: 'admin' }];
  await f.run(`.pengumuman set ${OTHER_GROUP}`, { sender: lid, senderAliases: [lid, ADMIN], canManage: true });
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, OTHER_GROUP);
  f.db.setGroupSettings(GROUP, { announcementGroup: null });
  const result = await f.run(`.pengumuman set ${OTHER_GROUP}`, {
    sender: MEMBER, canManage: true,
    msg: { key: { remoteJid: GROUP, participant: MEMBER }, message: { extendedTextMessage: {
      text: `.pengumuman set ${OTHER_GROUP}`, contextInfo: { participant: ADMIN }
    } } }
  });
  assert.match(result.text, /Akses ditolak/);
  assert.equal(f.db.getGroupSettings(GROUP).announcementGroup, null);
});

test('course aliases resolve reads and every course input without renaming stored records or weakening PJ scope', async (t) => {
  const f = fixture(t);
  const admin = { sender: ADMIN, canManage: true };
  const pj = { sender: PJ };
  const original = f.addTask();
  await f.run('.pj-add Basis Data | @628333333333', admin);
  await f.run('.alias-add BD | Basis Data', pj);
  assert.deepEqual(f.db.getGroupSettings(GROUP).courseAliases, [{ alias: 'BD', matkul: 'Basis Data' }]);
  const selected = [];
  await f.run('.tugas semua', { readCourse: 'bd', onReadRecords: (records) => selected.push(...records) });
  assert.equal(selected[0].id, original.id);
  assert.equal(f.db.getTasks(GROUP)[0].matkul, 'Basis Data');
  await f.run('.tugasadd Normalisasi | 2026-10-26 23:59 | bd', pj);
  assert.equal(f.db.getTasks(GROUP).at(-1).matkul, 'Basis Data');
  await f.run(`.tugas-edit ${original.id} | matkul | BD`, pj);
  assert.equal(f.db.getTasks(GROUP)[0].matkul, 'Basis Data');
  await f.run('.praktikumadd Senin | 08:00-10:00 | BD | Lab 2', pj);
  assert.equal(f.db.getSchedules(GROUP)[0].matkul, 'Basis Data');
  const other = f.addTask({ matkul: 'Jaringan', judul: 'IP' });
  const before = snapshot(f.db);
  await f.run(`.tugas-edit ${other.id} | matkul | BD`, pj);
  assert.deepEqual(snapshot(f.db), before);
  await f.run('.pj-add BD | @628444444444', admin);
  assert.ok(f.db.getGroupSettings(GROUP).pj.some((entry) => entry.matkul === 'Basis Data' && entry.jids.includes(MEMBER)));
  await f.run('.alias-del bD', pj);
  assert.deepEqual(f.db.getGroupSettings(GROUP).courseAliases, []);
  assert.deepEqual(f.db.getTasks(GROUP, { includeDone: true }), before.tasks);
});

test('alias changes honor onlypj and onlyadmin, reject ordinary readers and preserve group isolation', async (t) => {
  const f = fixture(t);
  const admin = { sender: ADMIN, canManage: true };
  f.db.setGroupSettings(GROUP, { pj: [{ matkul: 'Basis Data', jids: [PJ] }], academicAccess: 'onlypj' });
  const initial = snapshot(f.db);
  await f.run('.alias-add BD | Basis Data', admin);
  await f.run('.alias-add BD | Basis Data');
  assert.deepEqual(snapshot(f.db), initial);
  await f.run('.alias-add BD | Basis Data', { sender: PJ });
  assert.equal(f.db.getGroupSettings(GROUP).courseAliases[0].alias, 'BD');
  assert.equal(f.db.getGroupSettings(OTHER_GROUP).courseAliases, undefined);
  f.db.setGroupSettings(GROUP, { academicAccess: 'onlyadmin' });
  const locked = snapshot(f.db);
  await f.run('.alias-del BD', { sender: PJ });
  assert.deepEqual(snapshot(f.db), locked);
  await f.run('.alias-del BD', admin);
  assert.deepEqual(f.db.getGroupSettings(GROUP).courseAliases, []);
  await f.run(`.alias-add BD | Basis Data | ${OTHER_GROUP}`, { from: OWNER, sender: OWNER, isOwner: true });
  assert.equal(f.db.getGroupSettings(OTHER_GROUP).courseAliases[0].matkul, 'Basis Data');
  assert.deepEqual(f.db.getGroupSettings(GROUP).courseAliases, []);
});

test('alias collisions, chain targets and silent replacements cannot reinterpret existing courses', async (t) => {
  const f = fixture(t), admin = { sender: ADMIN, canManage: true };
  f.addTask();
  await f.run('.alias-add BD | Basis Data', admin);
  const before = snapshot(f.db);
  for (const line of [
    '.alias-add Basis Data | Jaringan',
    '.alias-add bd | Jaringan',
    '.alias-add X | BD',
    '.alias-add Jaringan | Jaringan',
    '.alias-add Basis Data | X'
  ]) {
    await f.run(line, admin);
    assert.deepEqual(snapshot(f.db), before, line);
  }
});

test('task title search is literal and intersects alias, date, archive and group scope without writes', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { courseAliases: [{ alias: 'BD', matkul: 'Basis Data' }] });
  const wanted = f.addTask({ judul: 'ERD [A+B]', deadline: '2026-10-23 23:59' });
  f.addTask({ judul: 'ERD [A+B]', matkul: 'Jaringan', deadline: '2026-10-23 23:59' });
  f.addTask({ judul: 'ERD [A+B] nanti', deadline: '2026-11-23 23:59' });
  f.addTask({ judul: 'ERD [A+B] rahasia', deadline: '2026-10-23 23:59' }, OTHER_GROUP);
  const archived = f.addTask({ judul: 'ERD [A+B] arsip', deadline: '2026-10-23 23:59' });
  f.db.doneTask(GROUP, archived.id);
  const before = snapshot(f.db), records = [];
  await f.run('.tugas tanggal 2026-10-23', { readSearch: '[a+b]', readCourse: 'bd', onReadRecords: (items) => records.push(...items) });
  assert.deepEqual(records.map((item) => item.id), [wanted.id]);
  const archive = [];
  await f.run('.tugas arsip', { readSearch: '[A+B]', readCourse: 'BD', onReadRecords: (items) => archive.push(...items) });
  assert.deepEqual(archive.map((item) => item.id), [archived.id]);
  const direct = await f.run('.tugas cari [A+B]');
  assert.ok(direct.text.includes(wanted.judul));
  assert.equal(direct.text.includes('rahasia'), false);
  const none = [];
  await f.run('.tugas cari tidak cocok', { onReadRecords: (items) => none.push(...items) });
  assert.deepEqual(none, []);
  assert.deepEqual(snapshot(f.db), before);
});

test('read ranges reject malformed, impossible, reversed and over-31-day intervals without callbacks or writes', async (t) => {
  const f = fixture(t);
  f.addTask();
  f.addSchedule();
  const before = snapshot(f.db);
  const invalid = [
    null, {}, '2026-10-19', { start: '2026-10-19' },
    { start: '2026-02-30', end: '2026-03-01' },
    { start: '2026-10-19 00:00', end: '2026-10-20' },
    { start: '2026-10-20', end: '2026-10-19' },
    { start: '2026-10-19', end: '2026-11-19' }
  ];
  for (const readRange of invalid) {
    for (const command of ['.tugas', '.praktikum', '.jadwal', '.rekap']) {
      const result = await f.run(command, {
        readRange, onReadRecords: () => assert.fail('invalid range reported records'),
        onReadCourses: () => assert.fail('invalid range reported courses')
      });
      assert.match(result.text, /Perintah belum diproses/, `${command}: ${JSON.stringify(readRange)}`);
    }
  }
  for (const payload of ['2026-02-30', 'besok', '2026-10-19 tambahan']) {
    assert.match((await f.run(`.rekap ${payload}`, {
      onReadCourses: () => assert.fail('invalid summary reported courses')
    })).text, /Perintah belum diproses/);
  }
  assert.deepEqual(snapshot(f.db), before);
});

test('task ranges include WIB midnight edges and applicable daily routines, intersecting alias and literal search', async (t) => {
  const f = fixture(t, new Date('2026-10-18T17:00:00.000Z'));
  f.db.setGroupSettings(GROUP, { courseAliases: [{ alias: 'BD', matkul: 'Basis Data' }] });
  const included = [
    f.addTask({ judul: 'ERD awal', deadline: '2026-10-19 00:00 WIB' }),
    f.addTask({ judul: 'ERD akhir', deadline: '2026-10-21 23:59 WIB' }),
    f.addTask({ type: 'harian', judul: 'ERD rutin sampai awal', deadline: '2026-10-19 00:00 WIB' }),
    f.addTask({ type: 'harian', judul: 'ERD rutin melewati akhir', deadline: '2026-11-01 12:00 WIB' }),
    f.addTask({ type: 'harian', judul: 'ERD rutin tanpa akhir', deadline: '' })
  ];
  const excluded = [
    f.addTask({ judul: 'ERD kemarin', deadline: '2026-10-18 23:59 WIB' }),
    f.addTask({ judul: 'ERD setelah akhir', deadline: '2026-10-22 00:00 WIB' }),
    f.addTask({ type: 'harian', judul: 'ERD rutin kedaluwarsa', deadline: '2026-10-18 23:59 WIB' }),
    f.addTask({ judul: 'ERD matkul lain', matkul: 'Jaringan', deadline: '2026-10-20 09:00 WIB' }),
    f.addTask({ judul: 'Judul lain', deadline: '2026-10-20 09:00 WIB' })
  ];
  const done = f.addTask({ judul: 'ERD selesai', deadline: '2026-10-20 09:00 WIB' });
  f.db.doneTask(GROUP, done.id);
  f.addTask({ judul: 'ERD grup rahasia', deadline: '2026-10-20 09:00 WIB' }, OTHER_GROUP);
  const before = snapshot(f.db), records = [];
  const result = await f.run('.tugas', {
    readRange: { start: '2026-10-19', end: '2026-10-21' }, readCourse: 'bd', readSearch: 'erd',
    onReadRecords: (items) => records.push(...items)
  });
  assert.match(result.text, /2026-10-19 sampai 2026-10-21 WIB \(inklusif; termasuk hari ini\)/);
  assert.match(result.text, /Jumlah tugas: 5/);
  assert.deepEqual(new Set(records.map((item) => item.id)), new Set(included.map((item) => item.id)));
  for (const task of [...excluded, done]) assert.equal(result.text.includes(`[${task.id}]`), false);
  assert.doesNotMatch(result.text, /grup rahasia/);
  assert.deepEqual(snapshot(f.db), before);
  const atLimit = await f.run('.tugas', { readRange: { start: '2026-10-19', end: '2026-11-18' } });
  assert.doesNotMatch(atLimit.text, /Perintah belum diproses/);
  const singleDay = [];
  await f.run('.tugas', {
    readRange: { start: '2026-10-21', end: '2026-10-21' }, readCourse: 'BD', readSearch: 'ERD',
    onReadRecords: (items) => singleDay.push(...items)
  });
  assert.deepEqual(new Set(singleDay.map((item) => item.id)), new Set([included[1], included[3], included[4]].map((item) => item.id)));
});

test('practical ranges expand actual occurrences across ISO week edges with exact-date skips and no inactive or foreign rows', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { courseAliases: [{ alias: 'BD', matkul: 'Basis Data' }] });
  const monday = f.addSchedule();
  f.db.updateSchedule(GROUP, monday.id, { skipUntil: '2026-10-19' });
  const sunday = f.addSchedule({ day: 'Minggu', startTime: '00:00', endTime: '01:00' });
  f.addSchedule({ day: 'Senin', matkul: 'Jaringan' });
  const inactive = f.addSchedule({ day: 'Selasa' });
  f.db.toggleSchedule(GROUP, inactive.id, false);
  f.addSchedule({ matkul: 'Rahasia grup lain' }, OTHER_GROUP);
  const before = snapshot(f.db);
  for (const command of ['.jadwal', '.praktikum']) {
    const records = [];
    const result = await f.run(command, {
      readCourse: 'BD', readRange: { start: '2026-10-18', end: '2026-10-26' },
      onReadRecords: (items) => records.push(...items)
    });
    assert.match(result.text, /Jumlah pertemuan: 4/);
    assert.deepEqual(records.map((item) => item.id), [sunday.id, monday.id, sunday.id, monday.id]);
    for (const date of ['18 Okt 2026', '19 Okt 2026', '25 Okt 2026', '26 Okt 2026']) assert.ok(result.text.includes(date));
    assert.equal((result.text.match(/Status: DILEWATI/g) || []).length, 1);
    assert.equal((result.text.match(/Status: AKTIF/g) || []).length, 3);
    assert.doesNotMatch(result.text, /NONAKTIF|Jaringan|Rahasia grup lain/);
  }
  const week = [];
  await f.run('.jadwal', {
    readCourse: 'BD', readRange: { start: '2026-10-26', end: '2026-11-01' },
    onReadRecords: (items) => week.push(...items)
  });
  assert.deepEqual(week.map((item) => item.id), [monday.id, sunday.id]);
  assert.deepEqual(snapshot(f.db), before);
});

test('dated and ranged compact summaries count all matches but show at most five per domain without notes or URLs', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { courseAliases: [{ alias: 'BD', matkul: 'Basis Data' }] });
  const tasks = [], schedules = [];
  for (let i = 0; i < 7; i++) {
    tasks.push(f.addTask({ judul: `Ringkas ${i}`, deadline: '2026-10-19 00:00 WIB',
      link: `https://example.com/long-submission-${i}`, catatan: `Catatan rahasia ${i}` }));
    schedules.push(f.addSchedule({ startTime: `0${i + 1}:00`, endTime: `0${i + 2}:00`,
      catatan: `https://example.com/long-practical-${i}` }));
    if (i === 0) f.db.updateSchedule(GROUP, schedules[0].id, { skipUntil: '2026-10-19' });
  }
  f.addTask({ judul: 'Di luar tanggal', deadline: '2026-10-20 00:00 WIB' });
  f.addTask({ judul: 'Ringkas matkul lain', matkul: 'Jaringan', deadline: '2026-10-19 09:00 WIB' });
  f.addSchedule({ matkul: 'Jaringan' });
  const archived = f.addTask({ judul: 'Ringkas arsip', deadline: '2026-10-19 10:00 WIB' });
  f.db.doneTask(GROUP, archived.id);
  f.addTask({ judul: 'Ringkas grup rahasia', deadline: '2026-10-19 09:00 WIB' }, OTHER_GROUP);
  f.addSchedule({ matkul: 'Matkul grup rahasia' }, OTHER_GROUP);
  const before = snapshot(f.db);
  for (const [command, range] of [['.rekap 2026-10-19', undefined], ['.rekap', { start: '2026-10-19', end: '2026-10-19' }]]) {
    const result = await f.run(command, {
      readRange: range, readCourse: 'BD', readSearch: 'ringkas',
      onReadRecords: () => assert.fail('summary must not replace item choice context')
    });
    assert.match(result.text, /Rekap akademik ringkas/);
    assert.match(result.text, /Jumlah tugas: 7/);
    assert.match(result.text, /Jumlah pertemuan: 7/);
    assert.match(result.text, /2 tugas lainnya tidak ditampilkan/);
    assert.match(result.text, /2 pertemuan lainnya tidak ditampilkan/);
    assert.match(result.text, /DILEWATI/);
    assert.match(result.text, /\.tugas <ID>/);
    assert.match(result.text, /\.praktikum <ID>/);
    assert.equal((result.text.match(/\[T\d+\]/g) || []).length, 5);
    assert.equal((result.text.match(/\[P\d+\]/g) || []).length, 5);
    for (const task of tasks.slice(5)) assert.equal(result.text.includes(`[${task.id}]`), false);
    for (const schedule of schedules.slice(5)) assert.equal(result.text.includes(`[${schedule.id}]`), false);
    assert.doesNotMatch(result.text, /https?:|Catatan rahasia|Di luar tanggal|matkul lain|Jaringan|arsip|grup rahasia/);
  }
  const twoWeeks = await f.run('.rekap', {
    readCourse: 'BD', readSearch: 'ringkas', readRange: { start: '2026-10-19', end: '2026-10-26' }
  });
  assert.match(twoWeeks.text, /Jumlah pertemuan: 14/);
  assert.match(twoWeeks.text, /9 pertemuan lainnya tidak ditampilkan/);
  assert.deepEqual(snapshot(f.db), before);
  const legacy = await f.run('.rekap');
  assert.match(legacy.text, /https:\/\/example\.com\/long-submission-6/);
  assert.match(legacy.text, /Catatan rahasia 6/);
  assert.match(legacy.text, /Di luar tanggal/);
  assert.doesNotMatch(legacy.text, /Rekap akademik ringkas/);
});

test('course callbacks report unique current-group canonical names only after valid domain reads', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { courseAliases: [{ alias: 'BD', matkul: 'Basis Data' }] });
  f.addTask();
  f.addTask({ matkul: 'basis data' });
  const archived = f.addTask({ matkul: 'Matkul arsip' });
  f.db.doneTask(GROUP, archived.id);
  f.addSchedule({ matkul: 'Jaringan' });
  f.addSchedule({ matkul: 'Jaringan', day: 'Selasa' });
  f.addTask({ matkul: 'Rahasia lain' }, OTHER_GROUP);
  f.addSchedule({ matkul: 'Praktikum rahasia lain' }, OTHER_GROUP);
  for (const [command, expected] of [
    ['.tugas', ['Basis Data', 'Matkul arsip']], ['.praktikum', ['Jaringan']],
    ['.jadwal', ['Jaringan']], ['.rekap 2026-10-19', ['Basis Data', 'Matkul arsip', 'Jaringan']]
  ]) {
    const courses = [];
    const result = await f.run(command, {
      readCourse: 'Tidak cocok', onReadCourses: (names) => {
        assert.ok(f.sent.length > 0);
        courses.push(names);
      }
    });
    assert.doesNotMatch(result.text, /Perintah belum diproses/);
    assert.equal(courses.length, 1);
    assert.deepEqual(new Set(courses[0]), new Set(expected));
  }
  for (const command of ['.tugas salah', '.rekap besok', '.jadwal 2026-02-30', '.praktikum P999', '.pj', '.akses', '.menu tugas']) {
    await f.run(command, { onReadCourses: () => assert.fail(`unexpected course callback: ${command}`) });
  }
  await f.run('.tugas-add reguler | Basis Data | Baru | 2026-10-25 23:59', {
    sender: ADMIN, canManage: true, onReadCourses: () => assert.fail('write reported courses')
  });
});

test('range reads and compact summaries remain read-only for members in all access modes and owner DM scope', async (t) => {
  const f = fixture(t);
  f.addTask({ deadline: '2026-10-19 00:00 WIB' });
  f.addSchedule();
  f.addTask({ judul: 'Grup tujuan', deadline: '2026-10-19 00:00 WIB' }, OTHER_GROUP);
  f.addSchedule({ matkul: 'Matkul tujuan' }, OTHER_GROUP);
  const write = t.mock.method(fs, 'writeFileSync');
  for (const mode of ['standar', 'onlypj', 'onlyadmin']) {
    f.db.setGroupSettings(GROUP, { academicAccess: mode });
    const before = snapshot(f.db);
    const writes = write.mock.callCount();
    for (const command of ['.tugas', '.praktikum', '.jadwal', '.rekap', '.rekap 2026-10-19']) {
      const result = await f.run(command, {
        readRange: { start: '2026-10-19', end: '2026-10-25' },
        canManage: () => assert.fail('range read requested write authorization')
      });
      assert.doesNotMatch(result.text, /Akses ditolak|Perintah belum diproses|Grup tujuan|Matkul tujuan/);
    }
    assert.equal(write.mock.callCount(), writes);
    assert.deepEqual(snapshot(f.db), before);
  }
  const selected = await f.run(`.rekap 2026-10-19 | ${OTHER_GROUP}`, { from: OWNER, sender: OWNER, isOwner: true });
  assert.match(selected.text, /Grup tujuan/);
  assert.match(selected.text, /Matkul tujuan/);
  const rejected = await f.run(`.rekap 2026-10-19 | ${OTHER_GROUP}`, {
    from: MEMBER, onReadCourses: () => assert.fail('unauthorized DM reported courses')
  });
  assert.match(rejected.text, /Akses ditolak/);
});


test('compact summary labels are display-truncated while detail reads and stored values remain complete', async (t) => {
  const f = fixture(t);
  const title = 'Judul sangat panjang '.repeat(12).trim();
  const course = 'Mata Kuliah Panjang '.repeat(7).trim();
  const task = f.addTask({ judul: title, matkul: course, deadline: '2026-10-19 09:00 WIB' });
  const schedule = f.addSchedule({ matkul: course });
  const before = snapshot(f.db);
  const result = await f.run('.rekap 2026-10-19', { readCourse: course });
  assert.equal(result.text.includes(title), false);
  assert.equal(result.text.includes(course), false);
  assert.ok((await f.run(`.tugas ${task.id}`)).text.includes(title));
  assert.ok((await f.run(`.praktikum ${schedule.id}`)).text.includes(course));
  assert.ok((await f.run('.rekap')).text.includes(title));
  assert.deepEqual(snapshot(f.db), before);
});

