const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseTaskEdit, normalizeTaskEditValue } = require('../storage/taskEditLanguage');

const NOW = Date.parse('2026-10-21T00:00:00Z'); // Wednesday 07:00 WIB.
const SOURCE = { id: 'T4', type: 'reguler', matkul: 'Sistem Terdistribusi', judul: 'Tugas 4', deadline: '2026-10-25 23:59 WIB', link: '', catatan: '' };

function parse(text, previous = {}) {
  const result = parseTaskEdit(text, previous, NOW);
  assert.ok(result, text);
  return result;
}

function normalized(text, previous = {}) {
  const result = parse(text, previous);
  assert.deepEqual(result.errors, [], text);
  return normalizeTaskEditValue(result.field, result.value, SOURCE, NOW);
}

test('the screenshot edits one literal multiline title, preserving checklist lines', () => {
  const value = 'Tugas Kelompok\n· [ ] Contoh sistem terdistribusi\n· [ ] Cari 1 perusahaan';
  const result = parse('@Vclass Bot tolong edit nama tugas T4 jadi ' + value.replace(/\n/g, '\r\n'));
  assert.deepEqual(result, { id: 'T4', field: 'judul', value, errors: [] });
  assert.deepEqual(normalizeTaskEditValue(result.field, result.value, SOURCE, NOW), { value, errors: [] });
});

test('explicit edit variants select canonical fields', () => {
  for (const [text, field, value] of [
    ['ubah judul T4 menjadi Tugas Kelompok', 'judul', 'Tugas Kelompok'],
    ['edit tugas T4 judulnya jadi Tugas Kelompok', 'judul', 'Tugas Kelompok'],
    ['ganti deadline tugas T4 ke besok jam delapan malam', 'deadline', 'besok jam delapan malam'],
    ['ubah link pengumpulan T4 jadi https://vclass.example/submit?id=T99', 'link', 'https://vclass.example/submit?id=T99'],
    ['ubah matkul T4 jadi Basis Data', 'matkul', 'Basis Data'],
    ['ganti mata kuliah T4 menjadi Basis Data', 'matkul', 'Basis Data'],
    ['ubah catatan T4 jadi PDF\nSertakan diagram', 'catatan', 'PDF\nSertakan diagram'],
    ['edit judul T4: Nama Baru', 'judul', 'Nama Baru'],
    ['edit judul T4 = Nama Baru', 'judul', 'Nama Baru'],
    ['ubah judul tugas t-4 jadi Nama Baru', 'judul', 'Nama Baru']
  ]) assert.deepEqual(parse(text), { id: 'T4', field, value, errors: [] }, text);
});

test('replacement IDs, names, date words and field words never become header instructions', () => {
  for (const value of [
    'Tugas T5 dan T99',
    'Deadline Besok Bukan Jumat',
    'judul matkul deadline link catatan',
    'Nama Tugas T4 jadi Nama T5',
    'Ganti deadline dan hapus T99',
    'Bukan Besok: Riset Sistem Terdistribusi',
    'A  B\n\n· [ ] Cari 1 perusahaan\n· [ ] deadline besok jam delapan malam'
  ]) assert.deepEqual(parse('ubah judul T4 jadi ' + value), { id: 'T4', field: 'judul', value, errors: [] });
  const note = 'judul A\nmatkul Basis Data\ndeadline besok\nlink https://example.com';
  assert.equal(parse('ubah catatan T4 jadi ' + note).value, note);
});

test('incomplete edits request missing parts without selecting a task arbitrarily', () => {
  const bare = parse('edit tugas T4');
  assert.equal(bare.id, 'T4');
  assert.equal(bare.field, undefined);
  assert.equal(bare.value, undefined);
  assert.match(bare.errors.join(' '), /kolom/);
  const noID = parse('ganti namanya jadi Tugas Kelompok');
  assert.equal(noID.id, undefined);
  assert.equal(noID.field, 'judul');
  assert.equal(noID.value, 'Tugas Kelompok');
  assert.match(noID.errors.join(' '), /ID/);
  const noValue = parse('ubah judul T4 jadi');
  assert.equal(noValue.value, '');
  assert.match(noValue.errors.join(' '), /nilai baru/);
  const noSeparator = parse('ubah judul T4 Tugas Kelompok');
  assert.ok(noSeparator.errors.length);
  assert.equal(noSeparator.value, undefined);
});

test('active drafts accept explicit field answers, contextual corrections and pending IDs only', () => {
  const previous = { id: 'T4', field: 'judul', value: 'Lama', source: SOURCE };
  assert.deepEqual(parse('ganti namanya jadi Baru', previous), { id: 'T4', field: 'judul', value: 'Baru', errors: [] });
  assert.deepEqual(parse('judul Tugas Kelompok', previous), { id: 'T4', field: 'judul', value: 'Tugas Kelompok', errors: [] });
  assert.deepEqual(parse('judul Bukan Besok', previous), { id: 'T4', field: 'judul', value: 'Bukan Besok', errors: [] });
  assert.deepEqual(parse('eh catatan PDF\nSertakan T99', previous), { id: 'T4', field: 'catatan', value: 'PDF\nSertakan T99', errors: [] });
  assert.deepEqual(parse('link https://example.com/tugas/T5', previous), { id: 'T4', field: 'link', value: 'https://example.com/tugas/T5', errors: [] });
  assert.deepEqual(parse('judul T5 jadi Judul Baru', previous), { id: 'T5', field: 'judul', value: 'Judul Baru', errors: [] });
  assert.deepEqual(parse('T4', { field: 'judul', value: 'Baru' }), { id: 'T4', field: 'judul', value: 'Baru', errors: [] });
  assert.equal(parseTaskEdit('T5', previous, NOW), null);
  assert.equal(parseTaskEdit('T4', {}, NOW), null);
  assert.equal(parseTaskEdit('judul Tugas Kelompok', {}, NOW), null);
  assert.equal(parseTaskEdit('iya nanti saya kerjakan', previous, NOW), null);
  assert.equal(previous.value, 'Lama');
});

test('multiple IDs and multiple field instructions in the header are never guessed', () => {
  for (const text of [
    'ubah judul T4 dan T5 jadi Baru',
    'edit tugas T4 T5 jadi Baru',
    'ubah judul T4, T5 menjadi Baru'
  ]) {
    const result = parse(text);
    assert.ok(result.errors.length, text);
    assert.equal(result.id, undefined, text);
    assert.equal(result.value, undefined, text);
  }
  for (const text of ['ubah judul dan deadline T4 jadi Baru', 'edit matkul T4 dan catatan jadi Baru']) {
    const result = parse(text);
    assert.equal(result.field, undefined, text);
    assert.equal(result.value, undefined, text);
    assert.match(result.errors.join(' '), /satu kolom/, text);
  }
  const unknown = parse('ubah prioritas tugas T4 jadi tinggi');
  assert.equal(unknown.id, 'T4');
  assert.equal(unknown.field, undefined);
  assert.equal(unknown.value, undefined);
  assert.match(unknown.errors.join(' '), /belum dikenali/);
  const unsupported = parse('ubah tipe tugas T4 jadi harian');
  assert.equal(unsupported.field, undefined);
  assert.ok(unsupported.errors.length);
});

test('guide requests, questions, negations and generic chat do not start edit drafts', () => {
  for (const text of [
    'bagaimana cara edit nama tugas T4 jadi Baru?',
    'cara ubah tugas T4',
    'bisa edit judul T4 jadi Baru?',
    'bisakah ganti deadline T4 ke besok?',
    'jangan ubah judul T4 jadi Baru',
    'tolong jangan edit tugas T4',
    'tidak usah ganti judul T4',
    'ubah judul tugas T4?',
    'ubah format tugas T4 jadi Baru',
    'ubah bukan judul T4 jadi Baru',
    'aku sudah edit tugas T4 kemarin',
    'tugas T4 judulnya bagus',
    'ganti ban motor besok',
    'halo bot',
    'selesaikan tugas T4',
    'hapus tugas T4'
  ]) assert.equal(parseTaskEdit(text, {}, NOW), null, text);
});

test('unsafe separators, controls, excessive length and unsupported multiline fields are rejected', () => {
  for (const text of [
    'ubah judul T4 jadi aman | .tugas-del T5',
    'ubah catatan T4 jadi PDF\u0001injected',
    'ubah judul T4 jadi A\tB',
    'ubah judul T4 jadi A\u007fB',
    'ubah judul T4 jadi ' + 'x'.repeat(2001),
    'ubah matkul T4 jadi Basis\nData',
    'ubah link T4 jadi https://example.com\nhttps://other.example',
    'ubah deadline T4 jadi besok\njam delapan malam'
  ]) {
    const result = parse(text);
    assert.ok(result.errors.length, text.slice(0, 60));
    assert.equal(result.value, undefined, text.slice(0, 60));
  }
  for (const value of ['A|B', 'A\u0000B', 'x'.repeat(2001)]) {
    const result = normalizeTaskEditValue('judul', value, SOURCE, NOW);
    assert.ok(result.errors.length);
    assert.equal(result.value, undefined);
  }
});

test('deadline edits use spoken hours, deterministic relative WIB dates and canonical display', () => {
  assert.deepEqual(normalized('ganti deadline tugas T4 ke besok jam delapan malam'), { value: '2026-10-22 20:00 WIB', errors: [] });
  assert.deepEqual(normalized('ubah deadline T4 jadi Jumat jam sembilan malam'), { value: '2026-10-23 21:00 WIB', errors: [] });
  assert.deepEqual(normalized('ubah deadline T4 jadi 24/10/2026 00:00'), { value: '2026-10-24 00:00 WIB', errors: [] });
  assert.deepEqual(normalized('ubah deadline T4 jadi 24 Oktober 2026 jam 23:59'), { value: '2026-10-24 23:59 WIB', errors: [] });
  const midnightWIB = Date.parse('2026-10-22T17:15:00Z');
  assert.deepEqual(normalizeTaskEditValue('deadline', 'besok jam delapan malam', SOURCE, midnightWIB), { value: '2026-10-24 20:00 WIB', errors: [] });
  assert.deepEqual(normalizeTaskEditValue('deadline', 'Jumat jam delapan malam', SOURCE, midnightWIB), { value: '2026-10-23 20:00 WIB', errors: [] });
});

test('partial deadline edits never invent a date or time or silently borrow the old deadline', () => {
  for (const [value, missing] of [['besok', 'time'], ['Jumat', 'time'], ['jam delapan malam', 'date'], ['20:00', 'date']]) {
    const result = normalizeTaskEditValue('deadline', value, SOURCE, NOW);
    assert.equal(result.value, undefined);
    assert.equal(result.missing, missing);
    assert.ok(result.errors.length);
  }
  for (const value of ['besok atau Jumat jam 20:00', 'bukan besok', 'tanggal 32 jam delapan malam', 'Jumat jam dua belas malam', '2026-02-31 20:00', 'besok jam 29:00']) {
    const result = normalizeTaskEditValue('deadline', value, SOURCE, NOW);
    assert.equal(result.value, undefined, value);
    assert.ok(result.errors.length, value);
  }
  assert.equal(normalizeTaskEditValue('deadline', 'tanggal 25 jam delapan malam', SOURCE, NOW).value, '2026-10-25 20:00 WIB');
});

test('active deadline date/time corrections compose partials and clear rejected ambiguity', () => {
  let previous = { id: 'T4', field: 'deadline', value: 'Jumat', source: SOURCE };
  let result = parse('jam delapan malam', previous);
  assert.deepEqual(normalizeTaskEditValue(result.field, result.value, SOURCE, NOW), { value: '2026-10-23 20:00 WIB', errors: [] });
  previous = result;
  result = parse('eh tanggalnya jadi Sabtu', previous);
  assert.deepEqual(normalizeTaskEditValue(result.field, result.value, SOURCE, NOW), { value: '2026-10-24 20:00 WIB', errors: [] });
  result = parse('ganti jamnya jadi sembilan malam', result);
  assert.deepEqual(normalizeTaskEditValue(result.field, result.value, SOURCE, NOW), { value: '2026-10-24 21:00 WIB', errors: [] });
  result = parse('eh bukan besok, Senin jam delapan malam', result);
  assert.deepEqual(normalizeTaskEditValue(result.field, result.value, SOURCE, NOW), { value: '2026-10-26 20:00 WIB', errors: [] });
  const ambiguous = { id: 'T4', field: 'deadline', value: 'Jumat atau Sabtu jam delapan malam' };
  result = parse('deadline besok', ambiguous);
  assert.equal(normalizeTaskEditValue(result.field, result.value, SOURCE, NOW).missing, 'time');
  result = parse('jam sembilan malam', ambiguous);
  assert.equal(normalizeTaskEditValue(result.field, result.value, SOURCE, NOW).missing, 'date');
  result = parse('deadline besok jam delapan malam', ambiguous);
  assert.deepEqual(normalizeTaskEditValue(result.field, result.value, SOURCE, NOW), { value: '2026-10-22 20:00 WIB', errors: [] });
});

test('link normalization accepts email without turning physical submission into another field', () => {
  assert.deepEqual(normalized('ubah link pengumpulan T4 jadi dosen@example.com'), { value: 'mailto:dosen@example.com', errors: [] });
  assert.deepEqual(normalized('ubah link T4 jadi https://vclass.example/upload'), { value: 'https://vclass.example/upload', errors: [] });
  const physical = parse('ubah link pengumpulan T4 jadi dikumpulkan di ruang dosen');
  assert.equal(physical.field, 'link');
  const rejected = normalizeTaskEditValue(physical.field, physical.value, SOURCE, NOW);
  assert.equal(rejected.value, undefined);
  assert.match(rejected.errors.join(' '), /panduan.*catatan/);
  assert.deepEqual(normalizeTaskEditValue('deadline', '-', { type: 'harian' }, NOW), { value: '-', errors: [] });
  assert.ok(normalizeTaskEditValue('deadline', '-', SOURCE, NOW).errors.length);
});
