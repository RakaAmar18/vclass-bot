const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveRead } = require('../storage/naturalRead');

const NOW = Date.parse('2026-10-21T00:00:00Z'); // Wednesday 07:00 WIB.
const practical = { topic: 'practical', date: '2026-10-22' };

test('follow-up days keep the previous topic and resolve concrete WIB dates', () => {
  assert.equal(resolveRead('nanya kalau jumat?', practical, NOW).line, '.jadwal 2026-10-23');
  assert.equal(resolveRead('minggu depan hari Jumat?', practical, NOW).line, '.jadwal 2026-10-30');
  assert.equal(resolveRead('kalau lusa?', { topic: 'task' }, NOW).line, '.tugas tanggal 2026-10-23');
  assert.equal(resolveRead('tugas besok?', practical, NOW).context.topic, 'task');
});

test('context-free or ambiguous questions ask instead of guessing a topic or date', () => {
  for (const text of ['kalau Jumat?', 'tugas jumat atau sabtu?', 'praktikum 31 februari 2026'])
    assert.equal(resolveRead(text, null, NOW)?.kind, 'clarify', text);
  assert.equal(resolveRead('kalau 2026-02-30?', practical, NOW).kind, 'clarify');
});

test('details need an explicit remembered ID and writes are never treated as reads', () => {
  assert.equal(resolveRead('jam berapa?', practical, NOW).kind, 'clarify');
  assert.equal(resolveRead('link pengumpulannya?', { topic: 'task' }, NOW).kind, 'clarify');
  assert.equal(resolveRead('link pengumpulannya?', { topic: 'task', id: 'T1' }, NOW).line, '.tugas T1');
  for (const text of ['catat tugas Jumat', 'hapus tugas T1', 'halo kalian pada jumat kemana?'])
    assert.equal(resolveRead(text, practical, NOW), null, text);
});

test('a missing topic carries a resolved date into the next topic answer', () => {
  const pending = resolveRead('kalau Jumat?', null, NOW);
  assert.equal(pending.kind, 'clarify');
  assert.deepEqual(pending.context, { topic: null, date: '2026-10-23', pendingTopic: true });
  const answer = resolveRead('praktikum', pending.context, NOW);
  assert.equal(answer.line, '.jadwal 2026-10-23');
  assert.equal(answer.context.pendingTopic, undefined);
  assert.equal(resolveRead('tugas', pending.context, NOW).line, '.tugas tanggal 2026-10-23');
  assert.equal(resolveRead('praktikum besok', pending.context, NOW).line, '.jadwal 2026-10-22');
  const week = resolveRead('minggu ini?', null, NOW);
  assert.deepEqual(week.context, {
    topic: null, range: { start: '2026-10-19', end: '2026-10-25' }, pendingTopic: true
  });
  assert.equal(resolveRead('tugas', week.context, NOW).line, '.tugas semua');
  assert.equal(resolveRead('praktikum', week.context, NOW).line, '.jadwal');
  assert.deepEqual(resolveRead('praktikum', week.context, NOW).context.range, week.context.range);
});

test('course names stay literal in context and out of command text', () => {
  for (const text of ['tugas Basis Data apa?', 'tugas matkul Basis Data?', 'tugas mata kuliah Basis Data?']) {
    const first = resolveRead(text, null, NOW);
    assert.equal(first.line, '.tugas semua', text);
    assert.equal(first.context.course, 'Basis Data', text);
    const followup = resolveRead('yang deadline minggu ini aja', first.context, NOW);
    assert.equal(followup.line, '.tugas mingguini', text);
    assert.equal(followup.context.course, 'Basis Data', text);
  }
  const lab = resolveRead('praktikum matkul Jaringan Komputer besok?', null, NOW);
  assert.equal(lab.line, '.jadwal 2026-10-22');
  assert.equal(lab.context.course, 'Jaringan Komputer');
  const next = resolveRead('kalau Jumat?', lab.context, NOW);
  assert.equal(next.line, '.jadwal 2026-10-23');
  assert.equal(next.context.course, 'Jaringan Komputer');
});

test('date, filter, and detail vocabulary never becomes a course name', () => {
  for (const text of [
    'tugas besok?', 'tugas Jumat?', 'tugas 23 Oktober 2026?', 'tugas deadline minggu ini aja',
    'tugas terlambat?', 'tugas harian?', 'praktikum hari ini?', 'praktikum jam berapa?',
    'tugas deadline kapan?', 'tugas dikumpulin ke mana?', 'praktikum ruangannya di mana?',
    'tugas tenggatnya kapan?', 'tugas detailnya?', 'tugas link pengumpulannya?'
  ]) {
    const result = resolveRead(text, null, NOW);
    assert.ok(result, text);
    assert.equal(result.context?.course, undefined, text);
  }
});

test('course alternatives ask for one course instead of choosing one', () => {
  for (const text of ['tugas Basis Data atau Jaringan?', 'praktikum matkul Basis Data atau Jaringan?'])
    assert.equal(resolveRead(text, null, NOW).kind, 'clarify', text);
});

test('explicit new lists reset stale course, item, choices and choice state', () => {
  const previous = {
    topic: 'task', course: 'Basis Data', id: 'T8', date: '2026-10-23',
    choices: [{ id: 'T8', label: 'SQL' }], chooseItem: true
  };
  for (const text of ['tugas', 'praktikum', 'tugas besok?', 'praktikum Jumat?']) {
    const result = resolveRead(text, previous, NOW);
    assert.equal(result.kind, 'read', text);
    for (const field of ['course', 'id', 'choices', 'chooseItem'])
      assert.equal(result.context[field], undefined, `${text}: ${field}`);
  }
  assert.equal(resolveRead('tugas matkul Jaringan?', previous, NOW).context.course, 'Jaringan');
  assert.equal(resolveRead('praktikum detail?', previous, NOW).kind, 'clarify');
  const differentCourse = resolveRead('tugas matkul Jaringan detail?', previous, NOW);
  assert.equal(differentCourse.kind, 'clarify');
  assert.equal(differentCourse.context.course, 'Jaringan');
  assert.equal(differentCourse.context.id, undefined);
  assert.equal(differentCourse.context.choices, undefined);
});

test('a negated topic correction preserves a valid date, never stale item or course', () => {
  const previous = {
    topic: 'task', date: '2026-10-23', filter: 'deadline', course: 'Basis Data', id: 'T1',
    choices: [{ id: 'T1', label: 'SQL' }], chooseItem: true
  };
  const corrected = resolveRead('bukan tugas, maksudku praktikum', previous, NOW);
  assert.equal(corrected.line, '.jadwal 2026-10-23');
  assert.deepEqual(corrected.context, { topic: 'practical', date: '2026-10-23' });
  assert.equal(resolveRead('bukan tugas, maksudku praktikum besok', previous, NOW).line, '.jadwal 2026-10-22');
  assert.equal(resolveRead('bukan tugas, maksudku praktikum', { topic: 'task', filter: 'terlambat' }, NOW).line, '.praktikum');
  assert.equal(resolveRead('bukan praktikum, maksudku tugas', practical, NOW).line, '.tugas tanggal 2026-10-22');
  const scopedCorrection = resolveRead('  bukan tugas, maksudku praktikum matkul Jaringan Komputer', previous, NOW);
  assert.equal(scopedCorrection.line, '.jadwal 2026-10-23');
  assert.equal(scopedCorrection.context.course, 'Jaringan Komputer');
  for (const text of ['bukan tugas', 'jangan tugas Jumat', 'jangan catat tugas Jumat', 'tidak usah hapus tugas T1'])
    assert.equal(resolveRead(text, previous, NOW), null, text);
});

test('record followups retain an explicit item and ambiguous details retain choices', () => {
  const choices = [{ id: 'T1', label: 'SQL' }, { id: 'T7', label: 'Normalisasi' }];
  const previous = { topic: 'task', course: 'Basis Data', choices };
  const pending = resolveRead('dikumpulin ke mana?', previous, NOW);
  assert.equal(pending.kind, 'clarify');
  assert.equal(pending.context.chooseItem, true);
  assert.deepEqual(pending.context.choices, choices);
  assert.equal(pending.context.course, 'Basis Data');
  const selected = resolveRead('2', pending.context, NOW);
  assert.equal(selected.line, '.tugas T7');
  assert.equal(selected.context.course, 'Basis Data');
  assert.equal(selected.context.chooseItem, undefined);
  assert.equal(resolveRead('deadline kapan?', selected.context, NOW).line, '.tugas T7');
  assert.equal(resolveRead('dikumpulin ke mana?', selected.context, NOW).line, '.tugas T7');
  assert.equal(resolveRead('jam berapa?', { topic: 'practical', id: 'P4' }, NOW).line, '.praktikum P4');
});

test('numeric selection is bounded to a pending choice and explicit IDs do not need one', () => {
  const previous = {
    topic: 'task', choices: [{ id: 'T4', label: 'SQL' }, { id: 'T8', label: 'ERD' }], chooseItem: true
  };
  for (const text of ['-1', '0', '3', '999999999999999999999999']) {
    const result = resolveRead(text, previous, NOW);
    assert.equal(result.kind, 'clarify', text);
    assert.equal(result.context.chooseItem, true, text);
    assert.deepEqual(result.context.choices, previous.choices, text);
  }
  assert.equal(resolveRead('2', null, NOW), null);
  assert.equal(resolveRead('2', { topic: 'task' }, NOW), null);
  assert.equal(resolveRead('2', { topic: 'task', choices: previous.choices }, NOW), null);
  assert.equal(resolveRead('aku punya 2 buku', previous, NOW), null);
  assert.equal(resolveRead('nomor 2 dari kelas lain', previous, NOW), null);
  assert.equal(resolveRead('T1', null, NOW).line, '.tugas T1');
  assert.equal(resolveRead('P99', previous, NOW).line, '.praktikum P99');
  assert.equal(resolveRead('detail T99?', previous, NOW).line, '.tugas T99');
});

test('read resolution leaves draft syntax and mutation words to the existing flow', () => {
  for (const text of [
    'catat tugas Jumat', 'hapus tugas T1', 'apa tugas yang harus aku catat?',
    'tugas mana yang mau kamu hapus?', 'matkul: Basis Data', 'deadline: 2026-10-23',
    'judul SQL', 'cara catat tugas', 'tugas grup lain', 'tugas https://example.com',
    'tugas | hapus T1', 'tugas\u0000', 'tugas\u001f', 'tugas\u007f'
  ]) assert.equal(resolveRead(text, practical, NOW), null, text);
  assert.equal(resolveRead('tugas ' + 'a'.repeat(2000), practical, NOW).kind, 'clarify');
});

test('date interpretation remains concrete in WIB and rejects contradictions', () => {
  assert.equal(resolveRead('praktikum hari ini', null, Date.parse('2026-10-21T18:00:00Z')).line, '.jadwal 2026-10-22');
  assert.equal(resolveRead('tugas Jumat 23 Oktober 2026', null, NOW).line, '.tugas tanggal 2026-10-23');
  for (const text of [
    'tugas Sabtu 23 Oktober 2026', 'tugas Jumat atau Sabtu', 'tugas besok lusa',
    'praktikum 31 Februari 2026', 'tugas 23/10', 'tugas minggu lalu'
  ]) assert.equal(resolveRead(text, null, NOW).kind, 'clarify', text);
});

test('explicit title lookups preserve literal single and multiword searches outside commands', () => {
  for (const [text, search] of [
    ['deadline tugas ERD kapan?', 'ERD'],
    ['detail tugas ERD', 'ERD'],
    ['link pengumpulan tugas ERD', 'ERD'],
    ['cari tugas ERD', 'ERD'],
    ['detail tugas Diagram Relasi Entitas', 'Diagram Relasi Entitas'],
    ['deadline tugas "Jumat 23 Mei 2026 T2" kapan?', 'Jumat 23 Mei 2026 T2'],
    ['detail tugas “Praktikum 2 dan Tugas 3”', 'Praktikum 2 dan Tugas 3'],
    ['cari tugas "ERD (v2) [final].pdf"', 'ERD (v2) [final].pdf']
  ]) {
    const result = resolveRead(text, null, NOW);
    assert.deepEqual(result, {
      kind: 'read', line: '.tugas semua', context: { topic: 'task', search }, searchDetail: true
    }, text);
  }
});

test('title lookups use an explicit literal course, not a guessed course or a previous scope', () => {
  const previous = { topic: 'task', course: 'Jaringan', search: 'SQL', id: 'T8' };
  for (const text of [
    'deadline tugas ERD matkul BD kapan?',
    'detail tugas "ERD" mata kuliah BD'
  ]) assert.deepEqual(resolveRead(text, previous, NOW), {
    kind: 'read', line: '.tugas semua',
    context: { topic: 'task', search: 'ERD', course: 'BD' }, searchDetail: true
  }, text);
  const fresh = resolveRead('detail tugas ERD', previous, NOW);
  assert.equal(fresh.context.course, undefined);
  assert.equal(fresh.context.id, undefined);
  const course = resolveRead('tugas Basis Data apa?', previous, NOW);
  assert.deepEqual(course.context, { topic: 'task', course: 'Basis Data' });
});

test('search filter, date and detail followups retain the title and course intersection', () => {
  const first = resolveRead('detail tugas ERD matkul BD', null, NOW);
  const week = resolveRead('yang deadline minggu ini aja', first.context, NOW);
  assert.equal(week.line, '.tugas mingguini');
  assert.deepEqual(week.context, { topic: 'task', filter: 'mingguini', course: 'BD', search: 'ERD' });
  const detail = resolveRead('link pengumpulannya?', week.context, NOW);
  assert.deepEqual(detail, {
    kind: 'read', line: '.tugas mingguini',
    context: { topic: 'task', filter: 'mingguini', course: 'BD', search: 'ERD' }, searchDetail: true
  });
  const day = resolveRead('kalau Jumat?', first.context, NOW);
  assert.equal(day.line, '.tugas tanggal 2026-10-23');
  assert.deepEqual(day.context, { topic: 'task', date: '2026-10-23', course: 'BD', search: 'ERD' });
  const archived = resolveRead('yang arsip', first.context, NOW);
  assert.equal(archived.line, '.tugas arsip');
  assert.equal(archived.context.search, 'ERD');
  assert.equal(archived.context.course, 'BD');
});

test('remembered IDs and explicit or numeric choices take precedence over stale search', () => {
  const previous = {
    topic: 'task', course: 'BD', search: 'ERD', id: 'T7',
    choices: [{ id: 'T4', label: 'ERD' }, { id: 'T7', label: 'ERD revisi' }], chooseItem: true
  };
  for (const [text, id] of [
    ['deadline kapan?', 'T7'], ['link pengumpulannya?', 'T7'], ['T4', 'T4'],
    ['detail tugas T4', 'T4'], ['2', 'T7']
  ]) {
    const result = resolveRead(text, previous, NOW);
    assert.equal(result.line, `.tugas ${id}`, text);
    for (const field of ['search', 'choices', 'chooseItem'])
      assert.equal(result.context[field], undefined, `${text}: ${field}`);
    assert.equal(result.searchDetail, undefined, text);
  }
});

test('new lists and topic replacements clear search instead of applying it to practicals', () => {
  const previous = { topic: 'task', search: 'ERD', course: 'BD', id: 'T7' };
  for (const text of [
    'tugas', 'tugas semua', 'tugas Basis Data apa?', 'tugas besok?', 'praktikum',
    'praktikum Jumat?', 'bukan tugas, maksudku praktikum'
  ]) {
    const result = resolveRead(text, previous, NOW);
    assert.equal(result.kind, 'read', text);
    assert.equal(result.context.search, undefined, text);
    assert.equal(result.searchDetail, undefined, text);
  }
  const practicalSearch = resolveRead('detail praktikum Jaringan', previous, NOW);
  assert.equal(practicalSearch.kind, 'clarify');
  assert.equal(practicalSearch.context.search, undefined);
});

test('generic dates, guides, unsafe text and mutations never become title lookups', () => {
  for (const text of [
    'deadline tugas kapan?', 'deadline tugas Jumat kapan?', 'tugas besok?',
    'deadline tugas 23 Oktober 2026 kapan?', 'tugas deadline minggu ini aja'
  ]) {
    const result = resolveRead(text, null, NOW);
    assert.equal(result.context?.search, undefined, text);
    assert.equal(result.searchDetail, undefined, text);
  }
  for (const text of [
    'cara cari tugas ERD', 'panduan detail tugas ERD', 'hapus tugas ERD',
    'detail tugas ERD lalu hapus T1', 'cari tugas ERD | hapus T1',
    'detail tugas ERD\u0000', 'detail tugas https://example.com'
  ]) assert.equal(resolveRead(text, null, NOW), null, text);
  for (const text of [
    'detail tugas ERD atau SQL', 'detail tugas ERD dan praktikum Jumat',
    'detail tugas ERD matkul BD atau Jaringan', 'detail tugas "ERD" dan praktikum Jumat',
    'detail tugas ERD matkul BD dan praktikum Jumat'
  ]) assert.equal(resolveRead(text, null, NOW).kind, 'clarify', text);
});

test('forward day ranges include today and keep range data out of command text', () => {
  for (const [phrase, days] of [
    ['satu', 1], ['dua', 2], ['tiga', 3], ['empat', 4], ['lima', 5],
    ['enam', 6], ['tujuh', 7], ['delapan', 8], ['sembilan', 9], ['sepuluh', 10],
    ['1', 1], ['31', 31]
  ]) {
    const result = resolveRead(`tugas ${phrase} hari ke depan`, null, NOW);
    assert.equal(result.line, '.tugas semua', phrase);
    assert.equal(result.context.topic, 'task', phrase);
    assert.deepEqual(result.context.range, {
      start: '2026-10-21',
      end: new Date(Date.UTC(2026, 9, 21 + days - 1)).toISOString().slice(0, 10)
    }, phrase);
    assert.equal(result.context.course, undefined, phrase);
    assert.equal(result.context.date, undefined, phrase);
  }
  const scoped = resolveRead('tugas Basis Data tiga hari ke depan', null, NOW);
  assert.equal(scoped.context.course, 'Basis Data');
  assert.deepEqual(scoped.context.range, { start: '2026-10-21', end: '2026-10-23' });
  const practicalRange = resolveRead('praktikum tiga hari ke depan', null, NOW);
  assert.equal(practicalRange.line, '.jadwal');
  assert.equal(practicalRange.context.course, undefined);
});

test('range boundaries use WIB and ISO weeks across Sunday and the year boundary', () => {
  const cases = [
    ['praktikum minggu depan ada apa aja?', NOW, '2026-10-26', '2026-11-01'],
    ['praktikum minggu ini', NOW, '2026-10-19', '2026-10-25'],
    ['praktikum minggu depan', Date.parse('2026-10-25T12:00:00Z'), '2026-10-26', '2026-11-01'],
    ['praktikum minggu depan', Date.parse('2026-10-25T18:00:00Z'), '2026-11-02', '2026-11-08'],
    ['praktikum minggu depan', Date.parse('2026-12-31T12:00:00Z'), '2027-01-04', '2027-01-10'],
    ['tugas tiga hari ke depan', Date.parse('2026-12-31T18:00:00Z'), '2027-01-01', '2027-01-03']
  ];
  for (const [text, now, start, end] of cases) {
    const result = resolveRead(text, null, now);
    assert.equal(result.kind, 'read', text);
    assert.deepEqual(result.context.range, { start, end }, text);
    assert.equal(result.context.course, undefined, text);
  }
  assert.equal(resolveRead('praktikum minggu depan hari Jumat', null, NOW).line, '.jadwal 2026-10-30');
  assert.equal(resolveRead('tugas minggu ini', null, NOW).line, '.tugas mingguini');
});

test('explicit intervals and exclusive before-Friday ranges are bounded and unambiguous', () => {
  const before = resolveRead('tugas sebelum Jumat', null, NOW);
  assert.equal(before.line, '.tugas semua');
  assert.deepEqual(before.context.range, { start: '2026-10-21', end: '2026-10-22' });
  assert.equal(before.context.course, undefined);
  const interval = resolveRead('praktikum dari 2026-10-22 sampai 2026-11-21', null, NOW);
  assert.equal(interval.line, '.jadwal');
  assert.deepEqual(interval.context.range, { start: '2026-10-22', end: '2026-11-21' });
  const oneDay = resolveRead('tugas dari 2026-10-21 sampai 2026-10-21', null, NOW);
  assert.deepEqual(oneDay.context.range, { start: '2026-10-21', end: '2026-10-21' });
  for (const now of ['2026-10-23T00:00:00Z', '2026-10-24T00:00:00Z'])
    assert.equal(resolveRead('tugas sebelum Jumat', null, Date.parse(now)).kind, 'clarify', now);
});

test('invalid, past, reversed, oversized and contradictory ranges never fall back to today', () => {
  for (const text of [
    'tugas nol hari ke depan', 'tugas 0 hari ke depan', 'tugas -1 hari ke depan',
    'tugas 1.5 hari ke depan', 'tugas 1,5 hari ke depan', 'tugas 32 hari ke depan',
    'tugas sebelas hari ke depan', 'tugas hari ke depan', 'tugas tiga hari yang lalu',
    'tugas dari 2026-10-20 sampai 2026-10-23', 'tugas dari 2026-10-23 sampai 2026-10-22',
    'tugas dari 2026-10-21 sampai 2026-11-21', 'praktikum dari 2026-02-30 sampai 2026-03-01',
    'tugas dari besok sampai Jumat', 'tugas sebelum kemarin', 'tugas sebelum Jumat atau Sabtu',
    'tugas tiga hari ke depan besok', 'tugas tiga hari ke depan lima hari ke depan',
    'tugas minggu depan minggu ini', 'praktikum minggu depan besok',
    'tugas dari 2026-10-22 sampai 2026-10-23 atau 2026-10-24'
  ]) {
    const result = resolveRead(text, null, NOW);
    assert.equal(result?.kind, 'clarify', text);
    assert.equal(result.line, undefined, text);
  }
  assert.equal(resolveRead('sebelas hari ke depan', { topic: 'task' }, NOW).kind, 'clarify');
});

test('topic clarification carries ranges and accepts individual or combined topic answers', () => {
  const pending = resolveRead('kalau tiga hari ke depan?', null, NOW);
  assert.equal(pending.kind, 'clarify');
  assert.deepEqual(pending.context, {
    topic: null, range: { start: '2026-10-21', end: '2026-10-23' }, pendingTopic: true
  });
  for (const [text, topic, line] of [
    ['tugas', 'task', '.tugas semua'], ['praktikum', 'practical', '.jadwal'],
    ['tugas dan praktikum', 'summary', '.rekap']
  ]) {
    const result = resolveRead(text, pending.context, NOW);
    assert.equal(result.line, line, text);
    assert.deepEqual(result.context, { topic, range: pending.context.range }, text);
  }
  assert.deepEqual(resolveRead('tugas besok', pending.context, NOW).context, {
    topic: 'task', date: '2026-10-22'
  });
});

test('combined tasks and practicals produce one compact summary for current, date and range reads', () => {
  for (const [text, line, scope] of [
    ['ada tugas dan praktikum?', '.rekap 2026-10-21', { date: '2026-10-21' }],
    ['hari ini ada tugas dan praktikum?', '.rekap 2026-10-21', { date: '2026-10-21' }],
    ['besok ada tugas dan praktikum?', '.rekap 2026-10-22', { date: '2026-10-22' }],
    ['praktikum dan tugas 23 Oktober 2026?', '.rekap 2026-10-23', { date: '2026-10-23' }],
    ['tugas dan praktikum tiga hari ke depan', '.rekap', { range: { start: '2026-10-21', end: '2026-10-23' } }],
    ['tugas dan praktikum minggu ini', '.rekap', { range: { start: '2026-10-19', end: '2026-10-25' } }],
    ['tugas dan praktikum minggu depan', '.rekap', { range: { start: '2026-10-26', end: '2026-11-01' } }]
  ]) assert.deepEqual(resolveRead(text, null, NOW), {
    kind: 'read', line, context: { topic: 'summary', ...scope }
  }, text);
  assert.equal(resolveRead('tugas atau praktikum besok?', null, NOW).kind, 'clarify');
});

test('summary followup dates retain summary while explicit topics reset stale scope', () => {
  const previous = {
    topic: 'summary', date: '2026-10-22', course: 'Basis Data',
    range: { start: '2026-10-21', end: '2026-10-23' },
    id: 'T1', choices: [{ id: 'T1' }], chooseItem: true,
    courseChoices: ['Basis Data'], chooseCourse: true
  };
  const day = resolveRead('kalau Jumat?', previous, NOW);
  assert.deepEqual(day.context, { topic: 'summary', date: '2026-10-23', course: 'Basis Data' });
  assert.equal(day.line, '.rekap 2026-10-23');
  const week = resolveRead('kalau minggu depan?', previous, NOW);
  assert.deepEqual(week.context, {
    topic: 'summary', range: { start: '2026-10-26', end: '2026-11-01' }, course: 'Basis Data'
  });
  assert.equal(week.line, '.rekap');
  for (const [text, topic, line] of [
    ['tugas', 'task', '.tugas semua'], ['praktikum', 'practical', '.praktikum']
  ]) assert.deepEqual(resolveRead(text, previous, NOW), {
    kind: 'read', line, context: { topic }
  }, text);
  const resetSummary = resolveRead('tugas dan praktikum', previous, NOW);
  assert.equal(resetSummary.context.date, '2026-10-21');
  assert.equal(resetSummary.context.range, undefined);
  assert.equal(resetSummary.context.course, undefined);
  assert.deepEqual(resolveRead('praktikum besok', previous, NOW).context, {
    topic: 'practical', date: '2026-10-22'
  });
});

test('quoted title dates and range vocabulary remain opaque search data', () => {
  for (const title of [
    'Tiga Hari ke Depan', 'Minggu Depan', 'Sebelum Jumat', 'Tugas dan Praktikum Besok',
    'dari 2026-10-22 sampai 2026-11-30', '32 hari ke depan', 'minggu lalu'
  ]) assert.deepEqual(resolveRead(`detail tugas "${title}"`, null, NOW), {
    kind: 'read', line: '.tugas semua', context: { topic: 'task', search: title }, searchDetail: true
  }, title);
  const lookup = resolveRead('detail tugas "Minggu Depan" matkul BD', null, NOW);
  const followup = resolveRead('tiga hari ke depan', lookup.context, NOW);
  assert.deepEqual(followup.context, {
    topic: 'task', range: { start: '2026-10-21', end: '2026-10-23' }, course: 'BD', search: 'Minggu Depan'
  });
  assert.equal(resolveRead('detailnya?', followup.context, NOW).searchDetail, true);
});

test('course choice is explicit, bounded, and reconstructs the original read scope without item state', () => {
  const previous = {
    topic: 'task', course: 'Basis Dta', search: 'ERD', filter: 'deadline', date: '2026-10-23',
    range: { start: '2026-10-21', end: '2026-10-23' }, chooseCourse: true,
    courseChoices: ['Basis Data', 'Basis Data Lanjut'], id: 'T9',
    choices: [{ id: 'T9' }], chooseItem: true
  };
  const selected = resolveRead('2', previous, NOW);
  assert.deepEqual(selected, {
    kind: 'read', line: '.tugas deadline 2026-10-23', searchDetail: true,
    context: {
      topic: 'task', course: 'Basis Data Lanjut', search: 'ERD', filter: 'deadline',
      date: '2026-10-23', range: previous.range
    }
  });
  assert.equal(previous.chooseCourse, true);
  assert.equal(previous.id, 'T9');
  for (const text of ['-1', '0', '3', '999999999999999999999999']) {
    const result = resolveRead(text, previous, NOW);
    assert.equal(result.kind, 'clarify', text);
    assert.deepEqual(result.context, previous, text);
  }
  assert.equal(resolveRead('1', { topic: 'task', courseChoices: previous.courseChoices }, NOW), null);
  assert.equal(resolveRead('1', { topic: 'task', chooseCourse: true, chooseItem: true, choices: [{ id: 'T9' }] }, NOW).kind, 'clarify');
  const literal = resolveRead('tugas Basis Dta', null, NOW);
  assert.equal(literal.context.course, 'Basis Dta');
  assert.equal(literal.context.chooseCourse, undefined);
});

test('course choices preserve practical and summary date or range commands', () => {
  for (const [previous, line] of [
    [{ topic: 'practical', date: '2026-10-23' }, '.jadwal 2026-10-23'],
    [{ topic: 'practical', range: { start: '2026-10-21', end: '2026-10-23' } }, '.jadwal'],
    [{ topic: 'summary', date: '2026-10-23' }, '.rekap 2026-10-23'],
    [{ topic: 'summary', range: { start: '2026-10-21', end: '2026-10-23' } }, '.rekap']
  ]) {
    const result = resolveRead('1', {
      ...previous, chooseCourse: true, courseChoices: ['Basis Data']
    }, NOW);
    assert.deepEqual(result, { kind: 'read', line, context: { ...previous, course: 'Basis Data' } });
    assert.equal(result.searchDetail, undefined);
  }
});

test('range and combined requests never become cross-group reads or unrelated numeric choices', () => {
  for (const text of [
    'tugas tiga hari ke depan grup lain', 'tugas dan praktikum besok grup lain',
    'praktikum minggu depan 123@g.us', 'tugas dari 2026-10-21 sampai 2026-10-23 https://example.com'
  ]) assert.equal(resolveRead(text, { topic: 'summary' }, NOW), null, text);
  assert.equal(resolveRead('1', null, NOW), null);
  assert.equal(resolveRead('1 dari grup lain', {
    topic: 'task', chooseCourse: true, courseChoices: ['Basis Data']
  }, NOW), null);
});
