const test = require('node:test');
const assert = require('node:assert/strict');
const { answerFaq } = require('../storage/botFaq');

test('FAQ recognizes scoped guide questions without answering dynamic class records', () => {
  const cases = [
    ['gimana cara nambah tugas?', 'task-add'], ['bagaimana mencatat tugas baru?', 'task-add'],
    ['cara melihat daftar tugas', 'task-read'], ['bagaimana cara cek jadwal praktikum?', 'schedule-read'],
    ['apa itu penanggung jawab matkul?', 'pj-definition'], ['siapa yang boleh mengedit tugas?', 'permissions'],
    ['apa itu onlypj?', 'permissions'], ['cara merangkum PDF?', 'summary-use'],
    ['apakah bisa membaca foto?', 'photo-limit'], ['apakah kamu pakai AI?', 'technology'],
    ['bagaimana privasi materi?', 'privacy'], ['siapa pengelola bot?', 'owner-contact'],
    ['makasih ya', 'thanks']
  ];
  for (const [question, id] of cases) {
    const result = answerFaq(question);
    assert.equal(result?.id, id, question);
    assert.equal(typeof result.source, 'string');
  }
  for (const question of ['siapa PJ matkul Basis Data?', 'tugas hari ini apa?', 'jadwal praktikum besok jam berapa?', 'deadline tugas T1 kapan?', 'siapa presiden Indonesia?', 'hapus tugas T1', 'jangan tambah tugas', 'berapa tugas yang belum selesai?', 'apakah saya admin sekarang?']) {
    assert.equal(answerFaq(question), null, question);
  }
});

test('social acknowledgement alone may retain a previous task context; guidance does not imply current permission', () => {
  assert.equal(answerFaq('terima kasih').preserveContext, true);
  assert.equal(answerFaq('siapa yang boleh menghapus tugas').preserveContext, false);
  assert.equal(answerFaq('apa itu onlyadmin').id, 'permissions');
  assert.equal(answerFaq('siapa yang boleh menghapus tugas T12'), null);
});

test('self identity and model questions accept common pronouns while user identity remains unknown', () => {
  for (const pronoun of ['kau', 'kamu', 'anda', 'lu', 'lo', 'loe', 'elu', 'ente', 'bot', 'vclass']) {
    for (const question of [`${pronoun} siapa`, `siapa ${pronoun}?`, `halo, ${pronoun} siapa dong?`]) assert.equal(answerFaq(question)?.id, 'identity', question);
    for (const question of [`${pronoun} model apa?`, `${pronoun} pake model apa sih?`, `model ${pronoun} apa?`]) assert.equal(answerFaq(question)?.id, 'technology', question);
  }
  for (const question of ['siapa aku?', 'nama saya siapa?', 'model atom itu apa?', 'siapa PJ kelas saya?', 'jangan jawab kamu siapa']) assert.equal(answerFaq(question), null, question);
});
