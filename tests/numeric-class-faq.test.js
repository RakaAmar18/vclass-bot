const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseNumeric, answerNumeric } = require('../storage/numericTools');
const { createDatabase } = require('../database/dbManager');
const { createClassFaqAssistant } = require('../storage/classFaqAssistant');
const A = '100@g.us', B = '200@g.us', ADMIN = '62111@s.whatsapp.net';
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-class-faq-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const db = createDatabase(directory); const faq = createClassFaqAssistant({ db });
  const admin = { from: A, sender: ADMIN, senderAliases: [ADMIN], isGroupAdmin: async () => true };
  return { directory, db, faq, admin };
}

test('unit conversion checks dimensions, affine temperature and absolute-zero boundaries', () => {
  const cases = [['2,5 km ke meter', 2500], ['konversi 1500 gram ke kg', 1.5], ['30 celsius ke fahrenheit', 86], ['32 fahrenheit ke celsius', 0], ['0 kelvin ke celsius', -273.15], ['120 menit berapa jam', 2], ['2 gib ke mib', 2048]];
  for (const [input, expected] of cases) {
    const result = answerNumeric(parseNumeric(input));
    assert.equal(result.error, undefined, input);
    assert.ok(Math.abs(result.value - expected) < 1e-8, input);
  }
  for (const input of ['2 meter ke kg', '-274 celsius ke kelvin', '1 km ke sapi']) assert.equal(answerNumeric(parseNumeric(input)).error, true, input);
  assert.equal(parseNumeric('tugas besok apa?'), null);
});

test('means, weighted grades and percentage changes never silently normalize ambiguous inputs', () => {
  for (const [input, expected] of [['rata-rata 80;90;100', 90], ['nilai berbobot 80@30%;90@70%', 87], ['naik dari 80 ke 100 berapa persen', 25], ['turun dari 100 ke 80', -20], ['naik 20 persen dari 100', 120], ['turun 20% dari 100', 80]]) {
    const result = answerNumeric(parseNumeric(input)); assert.equal(result.error, undefined, input); assert.ok(Math.abs(result.value - expected) < 1e-8, input);
  }
  for (const input of ['nilai berbobot 80@30%;90@30%', 'rata-rata 80,90', 'persen perubahan dari 0 ke 10', 'turun 120 persen dari 100']) assert.equal(answerNumeric(parseNumeric(input)).error, true, input);
});

test('class FAQ lifecycle is persisted per group, aliases are explicit and IDs never recycle', async (t) => {
  const f = fixture(t);
  await f.faq.command({ ...f.admin, isGroupAdmin: async () => false }, 'tambah Bagaimana format sampul? | Sampul berwarna biru.');
  assert.deepEqual(f.db.getClassFaq(A), []);
  await f.faq.command(f.admin, 'tambah Bagaimana format sampul? | Sampul berwarna biru.');
  assert.equal(f.db.getClassFaq(A)[0].id, 'F1');
  await f.faq.command(f.admin, 'alias F1 | Warna cover laporan apa?');
  assert.ok(f.faq.lookup(A, 'warna cover laporan apa?'));
  assert.equal(f.faq.lookup(B, 'warna cover laporan apa?'), null);
  assert.equal(f.faq.lookup(A, 'cover apa?'), null);
  await f.faq.command(f.admin, 'ubah F1 | Bagaimana format sampul? | Sampul kini berwarna hijau.');
  const restarted = createClassFaqAssistant({ db: createDatabase(f.directory) });
  assert.match(restarted.lookup(A, 'Bagaimana format sampul?').text, /hijau/);
  await f.faq.command(f.admin, 'hapus F1');
  assert.equal(f.faq.lookup(A, 'warna cover laporan apa?'), null);
  await f.faq.command(f.admin, 'tambah Di mana ruang diskusi tetap? | Ruang bersama lantai dua.');
  assert.equal(f.db.getClassFaq(A)[0].id, 'F2');
});

test('custom FAQ cannot override bot identity or live class records and failed writes preserve previous records', async (t) => {
  const f = fixture(t);
  for (const question of ['kau siapa', 'kamu model apa', 'tugas hari ini apa', 'siapa PJ matkul Basis Data', 'deadline tugas T1 kapan', 'batal', 'halo', 'menu', 'nama saya siapa', 'apakah saya admin', 'nilai saya berapa']) await f.faq.command(f.admin, `tambah ${question} | Jawaban yang tidak boleh dipakai`);
  assert.deepEqual(f.db.getClassFaq(A), []);
  await f.faq.command(f.admin, 'tambah Bagaimana format sampul? | Biru.');
  await f.faq.command(f.admin, 'tambah Bagaimana format sampul? | Merah.');
  assert.equal(f.db.getClassFaq(A).length, 1);
  assert.match(f.db.getClassFaq(A)[0].answer, /Biru/);
  fs.writeFileSync(path.join(f.directory, 'class-faq.json'), '{broken');
  await f.faq.command(f.admin, 'tambah Di mana kantin fakultas? | Di lantai satu.');
  assert.equal(fs.readFileSync(path.join(f.directory, 'class-faq.json'), 'utf8'), '{broken');
});
