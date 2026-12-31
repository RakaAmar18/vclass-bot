const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCorrection, parseWrite, resolveDeadline } = require('../storage/naturalLanguage');

const NOW = Date.parse('2026-10-21T00:00:00Z'); // Wednesday 07:00 WIB.
function draft() {
  return parseWrite('task-add', 'catat tugas ERD matkul Basis Data deadline besok jam 23:59 catatan PDF', {}, NOW).data;
}
function correct(text, previous = draft(), reference = NOW) {
  const correction = parseCorrection(text);
  assert.ok(correction, `not recognized: ${text}`);
  return parseWrite('task-add', correction.text, previous, reference);
}

test('colloquial deadline corrections replace the rejected date and normalize spoken hours', () => {
  assert.deepEqual(parseCorrection('eh bukan besok, Senin jam delapan malam'), { text: 'deadline Senin jam 8 malam' });
  const previous = draft();
  const parsed = correct('eh bukan besok, Senin jam delapan malam', previous);
  assert.deepEqual(parsed.errors, []);
  assert.equal(resolveDeadline(parsed.data, NOW), '2026-10-26 20:00');
  assert.equal(parsed.data.title, previous.title);
  assert.equal(parsed.data.course, previous.course);
  assert.equal(resolveDeadline(previous, NOW), '2026-10-22 23:59');
});

test('explicit corrections and partial date or time replacements retain unrelated fields', () => {
  let parsed = correct('ralat deadline jadi Jumat jam sembilan malam');
  assert.equal(resolveDeadline(parsed.data, NOW), '2026-10-23 21:00');
  parsed = correct('ganti jamnya jadi delapan malam', parsed.data);
  assert.equal(resolveDeadline(parsed.data, NOW), '2026-10-23 20:00');
  parsed = correct('eh tanggalnya jadi Sabtu', parsed.data);
  assert.equal(resolveDeadline(parsed.data, NOW), '2026-10-24 20:00');
  parsed = correct('eh matkulnya Rekayasa Perangkat Lunak', parsed.data);
  assert.equal(parsed.data.course, 'Rekayasa Perangkat Lunak');
  parsed = correct('judulnya Bukan Besok', parsed.data);
  assert.equal(parsed.data.title, 'Bukan Besok');
  assert.equal(resolveDeadline(parsed.data, NOW), '2026-10-24 20:00');
});

test('spoken Indonesian hours satu through dua belas reach the real deadline resolver', () => {
  const words = ['satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas', 'dua belas'];
  words.forEach((word, index) => {
    const parsed = correct(`ganti jamnya jadi ${word} siang`);
    assert.deepEqual(parsed.errors, [], word);
    assert.equal(resolveDeadline(parsed.data, NOW), `2026-10-22 ${String(index === 11 ? 12 : index + 13).padStart(2, '0')}:00`, word);
  });
  const midnight = correct('ganti jamnya jadi dua belas malam');
  assert.match(midnight.errors.join(' '), /ambigu/i);
  assert.equal(resolveDeadline(midnight.data, NOW), null);
  const explicit = correct('ralat deadline jadi 2026-10-24 jam 00:00', midnight.data);
  assert.equal(resolveDeadline(explicit.data, NOW), '2026-10-24 00:00');
});

test('relative correction dates use the correction message clock, not the initial draft clock', () => {
  const later = Date.parse('2026-10-22T17:15:00Z'); // Friday 00:15 WIB.
  const parsed = correct('ralat deadline jadi besok jam delapan malam', draft(), later);
  assert.equal(resolveDeadline(parsed.data, NOW), '2026-10-24 20:00');
  const weekday = correct('ralat deadline jadi Jumat jam delapan malam', draft(), later);
  assert.equal(resolveDeadline(weekday.data, NOW), '2026-10-23 20:00');
});

test('partials do not invent a missing date or time, and ordinary writes accept hour words', () => {
  let parsed = parseWrite('task-add', 'catat tugas ERD matkul Basis Data deadline Jumat', {}, NOW);
  assert.equal(resolveDeadline(parsed.data, NOW), null);
  parsed = correct('ganti jamnya jadi tujuh malam', parsed.data);
  assert.deepEqual(parsed.errors, []);
  assert.equal(resolveDeadline(parsed.data, NOW), '2026-10-23 19:00');
  const missingDate = correct('ganti jamnya jadi delapan malam', { title: 'ERD', course: 'Basis Data' });
  assert.equal(missingDate.data.time, '20:00');
  assert.equal(resolveDeadline(missingDate.data, NOW), null);
  const direct = parseWrite('task-add', 'catat tugas ERD matkul Basis Data deadline besok jam sebelas malam', {}, NOW);
  assert.equal(resolveDeadline(direct.data, NOW), '2026-10-22 23:00');
});

test('negation without a replacement date cannot silently keep a confirmed old deadline', () => {
  for (const text of ['bukan besok', 'eh bukan besok', 'eh bukan besok, jam delapan malam', 'ralat deadline jadi bukan Jumat']) {
    const parsed = correct(text);
    assert.ok(parsed.errors.length, text);
    assert.equal(resolveDeadline(parsed.data, NOW), null, text);
    assert.equal(parsed.data.title, 'ERD');
    const unrelated = parseWrite('task-add', 'catatan PDF terbaru', parsed.data, NOW);
    assert.equal(resolveDeadline(unrelated.data, NOW), null, text);
  }
});

test('ambiguous dates and conflicting alternatives invalidate an old deadline', () => {
  // A year-less date is completed to its next occurrence and shown for confirmation.
  const yearless = correct('ralat deadline jadi tanggal 25 jam delapan malam');
  assert.deepEqual(yearless.errors, []);
  assert.equal(resolveDeadline(yearless.data, NOW), '2026-10-25 20:00');
  for (const text of [
    'ralat deadline jadi tanggal 32 jam delapan malam',
    'ralat deadline jadi nanti jam delapan malam',
    'ralat deadline jadi Jumat atau Sabtu jam delapan malam',
    'ralat deadline jadi Jumat atau deadline Sabtu jam delapan malam',
    'ralat deadline jadi bukan deadline besok jam delapan malam',
    'ralat deadline jadi Jumat dan Sabtu jam delapan malam',
    'ralat deadline jadi besok Jumat jam delapan malam',
    'ralat deadline jadi Jumat jam delapan malam atau jam sembilan malam',
    'ralat deadline jadi Jumat jam delapan malam jam sembilan malam'
  ]) {
    const parsed = correct(text);
    assert.ok(parsed.errors.length, text);
    assert.equal(resolveDeadline(parsed.data, NOW), null, text);
  }
  const answer = parseWrite('task-add', 'Jumat atau Sabtu jam delapan malam', draft(), NOW, 'date');
  assert.ok(answer.errors.length);
  assert.equal(resolveDeadline(answer.data, NOW), null);
});

test('correction normalization never launders command separators or changes the original draft', () => {
  const previous = draft();
  for (const text of [
    'eh bukan besok, Senin jam delapan malam | .tugasadd injected',
    'eh matkulnya Basis Data | .pj-add X',
    'judulnya ERD\u0001injected'
  ]) {
    const correction = parseCorrection(text);
    assert.ok(correction);
    const parsed = parseWrite('task-add', correction.text, previous, NOW);
    assert.ok(parsed.errors.length);
    assert.deepEqual(parsed.data, previous);
  }
});

test('ordinary titles, notes, and chat containing correction words are not interpreted as corrections', () => {
  for (const text of [
    'catat tugas Bukan Besok matkul Basis Data deadline Jumat jam delapan malam',
    'catatan eh bukan besok, Senin jam delapan malam',
    'catatan ralat deadline jadi besok',
    'Bukan Besok adalah judul film',
    'aku sudah ganti jamnya kemarin',
    'tolong baca judulnya dulu'
  ]) assert.equal(parseCorrection(text), null, text);
  const parsed = parseWrite('task-add', 'judul Bukan Besok catatan ganti jamnya di laporan', draft(), NOW);
  assert.equal(parsed.data.title, 'Bukan Besok');
  assert.equal(parsed.data.notes, 'ganti jamnya di laporan');
  assert.equal(resolveDeadline(parsed.data, NOW), '2026-10-22 23:59');
});

test('explicit title and note replacements treat correction and field words as literal text', () => {
  for (const [text, key, expected] of [
    ['judulnya Ralat Deadline Bukan Besok', 'title', 'Ralat Deadline Bukan Besok'],
    ['eh judulnya Analisis "Deadline" dan Catatan', 'title', 'Analisis "Deadline" dan Catatan'],
    ['eh catatannya ralat deadline jadi Jumat, bukan besok', 'notes', 'ralat deadline jadi Jumat, bukan besok'],
    ['eh matkulnya Manajemen Pengumpulan Catatan', 'course', 'Manajemen Pengumpulan Catatan']
  ]) {
    const parsed = correct(text);
    assert.deepEqual(parsed.errors, [], text);
    assert.equal(parsed.data[key], expected);
    assert.equal(resolveDeadline(parsed.data, NOW), '2026-10-22 23:59', text);
  }
});

test('negated unbounded corrections cannot bypass daily deadline validation', () => {
  const previous = parseWrite('task-add', 'catat tugas harian Logbook matkul PPSI deadline tanpa batas', {}, NOW).data;
  assert.equal(resolveDeadline(previous, NOW), '');
  const parsed = correct('ralat deadline jadi bukan tanpa batas', previous);
  assert.ok(parsed.errors.length);
  assert.equal(resolveDeadline(parsed.data, NOW), null);
});
