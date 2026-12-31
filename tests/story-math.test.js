const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseStoryMath, answerStoryMath } = require('../storage/storyMath');

function solve(input) {
  const intent = parseStoryMath(input);
  assert.ok(intent, `Expected a recognized story: ${input}`);
  assert.equal(intent.type, 'story-math');
  return answerStoryMath(intent);
}
function rejected(input) {
  const answer = solve(input);
  assert.ok(answer.error, input);
  assert.equal(Object.hasOwn(answer, 'value'), false, input);
  return answer;
}

test('inventory follows one owner and object through explicit additions and subtractions', () => {
  for (const [input, expected] of [
    ['Budi punya 12 apel, lalu membeli 5 apel dan memberikan 4 apel kepada Ani. Berapa sisa apel Budi?', '13 apel'],
    ['soal cerita: saya memiliki dua puluh pensil. Saya mendapat lima pensil, lalu kehilangan tiga pensil. Berapa sisanya?', '22 pensil'],
    ['Ada 18 buku di rak. Ditambah 7 buku, kemudian diambil 9 buku. Berapa buku tersisa?', '16 buku']
  ]) {
    const answer = solve(input);
    assert.equal(answer.error, undefined, input);
    assert.equal(Object.hasOwn(answer, 'value'), false);
    assert.ok(answer.text.includes(expected), input);
    assert.ok(answer.expression.includes('+') && answer.expression.includes('-'));
  }
});

test('inventory ignores explicitly labelled dates, IDs, and ages, not unrelated object quantities', () => {
  const answer = solve('Pada tanggal 27/10/2026, Budi berumur 12 tahun dengan ID 982341. Budi punya 10 apel, mendapat 3 apel. Berapa sisa apel?');
  assert.equal(answer.error, undefined);
  assert.match(answer.text, /13 apel/);
  for (const input of [
    'Budi punya 10 apel dan 4 jeruk. Berapa buah semuanya?',
    'Budi punya 10 apel. Ani membeli 3 apel. Berapa sisa apel?',
    'Budi punya 10 apel. Dia memberikan 3 apel. Berapa sisanya?',
    'Budi punya 10 apel, ralat 12 apel, lalu mendapat 3 apel. Berapa sisanya?',
    'Budi punya 2 apel dan memberikan 5 apel. Berapa sisanya?',
    'Budi punya 10 apel merah lalu mendapat 3 apel hijau. Berapa sisanya?',
    'Budi punya 10 apel. Budi mendapat 3 apel. Berapa sisa apel Ani?',
    'Budi punya 10 apel lalu memberikan setengahnya. Berapa sisanya?',
    'Budi punya 10 apel dan tidak memberikan 3 apel. Berapa sisanya?',
    'Budi punya apel dan mendapat 3 apel. Berapa sisanya?'
  ]) rejected(input);
});

test('ordinary class facts and expression calculator requests are not intercepted', () => {
  for (const input of ['Kelas 4 mulai jam 10?', 'Ada 25 mahasiswa di kelas 2, dosennya siapa?', 'Apa materi matematika pertemuan 8?', 'Diskon dibahas di bab 3', '2 + 3 * 4', 'Hitung 15 persen dari 200', '', null]) {
    assert.equal(parseStoryMath(input), null, String(input));
  }
});

test('purchases multiply an explicit unit price, apply ordered percentages, then subtract from payment', () => {
  const answer = solve('Budi membeli 3 buku dengan harga Rp20.000 per buku, diskon 10% lalu pajak 10%. Budi membayar Rp100.000. Berapa kembaliannya?');
  assert.equal(answer.error, undefined);
  assert.equal(answer.unit, 'rupiah');
  assert.equal(Object.hasOwn(answer, 'value'), false);
  assert.match(answer.text, /Rp40\.600/);
  assert.match(answer.expression, /3/);
  assert.match(answer.expression, /20\.000/);
  assert.match(answer.text, /diskon/i);
  assert.match(answer.text, /pajak/i);
  for (const [input, expected] of [
    ['Beli 4 pensil harga satuan 2,5 ribu. Bayar 20 ribu. Berapa kembalian?', 'Rp10.000'],
    ['Harga awal Rp200.000, diskon 20% lalu diskon 10%. Berapa harga akhirnya?', 'Rp144.000'],
    ['Harga Rp100.000, pajak 11%. Berapa total bayar?', 'Rp111.000'],
    ['Membeli 2 buku Rp5.000/buku. Berapa total belanja?', 'Rp10.000']
  ]) {
    const result = solve(input);
    assert.equal(result.error, undefined, input);
    assert.ok(result.text.includes(expected), input);
  }
});

test('purchases do not guess unit price, tax basis, sufficient payment, or rates', () => {
  for (const input of [
    'Budi membeli 3 buku seharga Rp20.000. Berapa total belanja?',
    'Harga Rp100.000 diskon 10% dan pajak 10%. Berapa total bayar?',
    'Harga Rp100.000 diskon 120%. Berapa harga akhir?',
    'Beli 4 buku harga satuan Rp5.000. Bayar Rp10.000. Berapa kembalian?',
    'Beli 2 buku harga satuan Rp5.000 dan 3 pensil harga satuan Rp2.000. Berapa total belanja?',
    'Beli 2 buku Rp5.000 per pensil. Berapa total bayar?',
    'Harga Rp100.000 diskon 10% lalu pajak 10% dari harga awal. Berapa total bayar?'
  ]) rejected(input);
});

test('equal sharing reports whole shares and the actual remainder', () => {
  const answer = solve('Ada 23 permen dibagikan sama rata kepada 5 anak. Berapa permen masing-masing dan sisanya?');
  assert.equal(answer.error, undefined);
  assert.match(answer.text, /4 permen/);
  assert.match(answer.text, /3 permen/);
  assert.equal(Object.hasOwn(answer, 'value'), false);
  const divisible = solve('24 buku dibagi rata ke 6 kelompok. Berapa tiap kelompok?');
  assert.equal(divisible.error, undefined);
  assert.match(divisible.text, /4 buku/);
  for (const input of [
    '12 apel dibagi rata kepada 0 anak. Berapa masing-masing?',
    '12 apel dibagi rata kepada anak. Berapa masing-masing?',
    '12 apel dan 4 jeruk dibagi rata kepada 3 anak. Berapa masing-masing?',
    '2,5 apel dibagi rata kepada 2 anak. Berapa masing-masing?'
  ]) rejected(input);
});

test('averages use the supplied total and count, or an explicit list with a consistent count', () => {
  for (const [input, expected] of [
    ['Total nilai 5 siswa adalah 400. Berapa rata-ratanya?', 80],
    ['Nilai 4 siswa: 70, 80, 90, 100. Berapa rata-ratanya?', 85],
    ['Berapa rata-rata dari 2,5; 3,5; 6?', 4],
    ['Jumlah 120 dari 6 angka. Tentukan rata-rata.', 20]
  ]) {
    const answer = solve(input);
    assert.equal(answer.error, undefined, input);
    assert.equal(answer.value, expected, input);
    assert.ok(answer.expression.includes('/'));
  }
  for (const input of [
    'Total nilai 0 siswa adalah 400. Berapa rata-ratanya?',
    'Nilai 5 siswa: 70, 80, 90, 100. Berapa rata-ratanya?',
    'Total nilai adalah 400. Berapa rata-ratanya?',
    'Nilai 70,80,90,100. Berapa rata-ratanya?'
  ]) rejected(input);
});

test('ratios allocate a given total without silently treating the parts as quantities', () => {
  const answer = solve('Perbandingan apel dan jeruk 2:3, total 40 buah. Berapa masing-masing?');
  assert.equal(answer.error, undefined);
  assert.match(answer.text, /16 apel/);
  assert.match(answer.text, /24 jeruk/);
  assert.equal(Object.hasOwn(answer, 'value'), false);
  for (const input of [
    'Perbandingan apel dan jeruk 2:3. Berapa masing-masing?',
    'Perbandingan apel dan jeruk 0:3, total 40 buah. Berapa masing-masing?',
    'Perbandingan apel dan jeruk 2:3, total 41 buah. Berapa masing-masing?',
    'Perbandingan apel dan jeruk 2:3:4, total 40 buah. Berapa masing-masing?'
  ]) rejected(input);
});

test('distance speed and time normalize length and time units before computing', () => {
  for (const [input, expected, unit] of [
    ['Kecepatan 60 km/jam selama 30 menit. Berapa jarak yang ditempuh?', '30 km', 'km'],
    ['Jarak 150 km dengan kecepatan 50 km/jam. Berapa waktu tempuh dalam menit?', '180 menit', 'menit'],
    ['Jarak 120 km ditempuh dalam 2 jam. Berapa kecepatan?', '60 km/jam', 'km/jam'],
    ['Kecepatan 10 m/detik selama 2 menit. Berapa jaraknya?', '1.200 m', 'm'],
    ['Jarak 500 m, waktu tempuh 2 menit. Berapa kecepatan dalam m/detik?', '4,16666667 m/detik', 'm/detik']
  ]) {
    const answer = solve(input);
    assert.equal(answer.error, undefined, input);
    assert.equal(answer.unit, unit, input);
    assert.ok(answer.text.includes(expected), input);
    assert.equal(Object.hasOwn(answer, 'value'), false);
  }
  for (const input of [
    'Jarak 10 km dengan kecepatan 0 km/jam. Berapa waktu tempuh?',
    'Jarak 10 km ditempuh dalam 0 jam. Berapa kecepatan?',
    'Jarak 10 kg, waktu tempuh 2 jam. Berapa kecepatan?',
    'Jarak 10 km dan 20 km, waktu tempuh 2 jam. Berapa kecepatan?',
    'Kecepatan 10 km/jam. Berapa waktu tempuh?',
    'Kecepatan 60 km/jam selama 2 jam, berhenti 30 menit. Berapa jarak?'
  ]) rejected(input);
});

test('elementary geometry requires named dimensions and explains the selected formula', () => {
  for (const [input, expected, unit] of [
    ['Persegi panjang, panjang 8 cm dan lebar 5 cm. Berapa luasnya?', '40 cm²', 'cm²'],
    ['Persegi panjang panjang 2 m lebar 50 cm. Hitung keliling.', '5 m', 'm'],
    ['Segitiga dengan alas 12 cm dan tinggi 8 cm. Tentukan luas.', '48 cm²', 'cm²'],
    ['Segitiga sisi a 3 cm, sisi b 4 cm, sisi c 5 cm. Berapa keliling?', '12 cm', 'cm'],
    ['Lingkaran jari-jari 7 cm, pi = 22/7. Berapa luas?', '154 cm²', 'cm²'],
    ['Lingkaran diameter 10 m, pi = 3,14. Hitung keliling.', '31,4 m', 'm'],
    ['Persegi panjang panjang 1 m lebar 10 mm. Hitung luas.', '0,01 m²', 'm²'],
    ['Persegi panjang panjang 0,125 m lebar 8 m. Hitung luas.', '1 m²', 'm²']
  ]) {
    const answer = solve(input);
    assert.equal(answer.error, undefined, input);
    assert.equal(answer.unit, unit, input);
    assert.ok(answer.text.includes(expected), input);
    assert.equal(Object.hasOwn(answer, 'value'), false);
  }
  const unitless = solve('Persegi panjang panjang 8 lebar 5. Hitung luas.');
  assert.equal(unitless.value, 40);
  const circle = solve('Lingkaran radius 1 m. Berapa luas?');
  assert.ok(circle.text.includes('π'));
  assert.match(circle.text, /3,14159265/);
  for (const input of [
    'Persegi panjang panjang 8 cm. Berapa luas?',
    'Persegi panjang panjang 8 kg lebar 5 cm. Berapa luas?',
    'Persegi panjang panjang 8 cm lebar 5. Berapa luas?',
    'Persegi panjang panjang -8 cm lebar 5 cm. Berapa luas?',
    'Segitiga alas 8 cm tinggi 5 cm. Berapa keliling?',
    'Segitiga sisi a 1 cm sisi b 2 cm sisi c 5 cm. Berapa keliling?',
    'Lingkaran radius 7 cm diameter 20 cm. Berapa luas?',
    'Lingkaran radius 7 cm. Berapa luas dan keliling?',
    'Lingkaran radius 7 cm pi=1/0. Berapa luas?'
  ]) rejected(input);
});

test('bounded parsing declines unsupported relations and never executes supplied syntax', () => {
  for (const input of [
    'soal cerita: Budi berusia 12 dan Ani 8. Berapa umur mereka lima tahun lagi?',
    'soal cerita: Hitung keuntungan dari 2 proyek tanpa harga jual.',
    'soal cerita: process.exit(1)',
    'Budi punya -5 apel dan mendapat 3 apel. Berapa sisanya?',
    'Budi punya - 5 apel dan mendapat 3 apel. Berapa sisanya?',
    'Budi punya 1000000000001 apel dan mendapat 3 apel. Berapa sisanya?',
    'Budi punya 1e100 apel dan mendapat 3 apel. Berapa sisanya?',
    'Budi punya 10 apel dan mendapat 3 apel pada 12345. Berapa sisanya?',
    'soal cerita: ' + '1 '.repeat(1300)
  ]) rejected(input);
  for (const malformed of [null, {}, { type: 'story-math', operation: 'average', total: 10, count: 0 }, { type: 'story-math', operation: 'purchase', quantity: Infinity, unitPrice: 1, adjustments: [], question: 'total' }]) {
    const answer = answerStoryMath(malformed);
    assert.ok(answer.error);
    assert.equal(Object.hasOwn(answer, 'value'), false);
  }
});

test('operand boundaries permit a trillion and zero stock, while calculations remain finite', () => {
  const large = solve('Budi punya 1000000000000 apel dan mendapat 1 apel. Berapa sisanya?');
  assert.equal(large.error, undefined);
  assert.match(large.text, /1\.000\.000\.000\.001 apel/);
  const zero = solve('Budi punya 3 apel lalu memberikan 3 apel. Berapa sisanya?');
  assert.equal(zero.error, undefined);
  assert.match(zero.text, /= 0 apel/);
  rejected('Beli 1000000000000 buku harga satuan Rp1000000000000. Berapa total bayar?');
});

test('natural dimension variants and stock questions retain the same explicit relations', () => {
  for (const [input, expected] of [
    ['Segitiga sisi-sisinya 3 cm, 4 cm, 5 cm. Hitung kelilingnya.', '12 cm'],
    ['Lingkaran berjari-jari 7 cm pi=22/7. Berapa luasnya?', '154 cm²'],
    ['Persegi panjang p=8 cm l=5 cm. Berapa luas?', '40 cm²'],
    ['Budi punya 10 kelereng dan mendapat 3 kelereng. Berapa kelereng yang ada sekarang?', '13 kelereng']
  ]) {
    const answer = solve(input);
    assert.equal(answer.error, undefined, input);
    assert.ok(answer.text.includes(expected), input);
  }
});

test('a recognized scenario does not override which quantity the question actually asks for', () => {
  for (const input of [
    'Harga Rp100.000 diskon 10%. Berapa besar diskonnya?',
    'Budi membeli 3 buku harga satuan Rp5.000. Berapa buku yang dibeli?',
    'Budi punya 10 apel lalu memberikan 3 apel. Berapa jumlah yang diberikan?',
    '23 permen dibagi rata kepada 5 anak. Berapa anak?',
    'Lingkaran radius 7 cm, luas diketahui. Berapa radius?',
    'Lalu Budi membeli 3 buku harga Rp20.000 per buku diskon 10% dan pajak 10%. Berapa total bayar?',
    'Budi punya 10 apel lalu dibakar semuanya. Berapa sisanya?'
  ]) rejected(input);
});

test('whole-item ratios reduce common factors instead of overflowing intermediate products', () => {
  for (const [input, first, second] of [
    ['Perbandingan apel dan jeruk 6:9 total 5 buah. Berapa masing-masing?', '2 apel', '3 jeruk'],
    ['Perbandingan apel dan jeruk 3:4 total 35 buah. Berapa masing-masing?', '15 apel', '20 jeruk'],
    ['Perbandingan apel dan jeruk 1000000000000:1000000000000 total 1000000000000 buah. Berapa masing-masing?', '500.000.000.000 apel', '500.000.000.000 jeruk']
  ]) {
    const answer = solve(input);
    assert.equal(answer.error, undefined, input);
    assert.ok(answer.text.includes(first), input);
    assert.ok(answer.text.includes(second), input);
  }
});
