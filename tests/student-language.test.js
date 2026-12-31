const { test } = require('node:test');
const assert = require('node:assert/strict');
const { canonicalIntent, completeDates, smallTalk, stripVocatives, isAcademic } = require('../storage/studentLanguage');
const language = require('../storage/naturalLanguage');
const { resolveRead } = require('../storage/naturalRead');

const SATURDAY = Date.parse('2026-11-07T03:00:00Z'); // Saturday 10:00 WIB.
const MONDAY = Date.parse('2026-11-09T03:00:00Z'); // Monday 10:00 WIB.

function interpret(text, reference = SATURDAY) {
  const canonical = canonicalIntent(text, reference);
  return resolveRead(canonical, undefined, reference) || language.classify(canonical);
}

test('student slang, assignment nouns and vocatives reach the right live-data query', () => {
  for (const [text, line] of [
    ['ada pr gak bsk?', '.tugas tanggal 2026-11-08'],
    ['pr besok apa aja', '.tugas tanggal 2026-11-08'],
    ['min tugas besok apa?', '.tugas tanggal 2026-11-08'],
    ['kak, deadline terdekat apa ya', '.tugas dekat'],
    ['ddl tugas terdekat', '.tugas dekat'],
    ['gaada tugas kan besok?', '.tugas tanggal 2026-11-08'],
    ['prak besok jam berapa', '.jadwal 2026-11-08'],
    ['jdwl praktikum hari ini', '.jadwal 2026-11-07'],
    ["jadwal jum'at", '.jadwal 2026-11-13'],
    ['tgs yg deadline minggu ini apa aja', '.tugas mingguini']
  ]) assert.equal(interpret(text).line, line, text);
  const quiz = interpret('kuis basdat kapan');
  assert.equal(quiz.context.topic, 'task');
  assert.equal(quiz.context.course, 'basdat');
});

test('year-less dates resolve to their next occurrence in WIB', () => {
  for (const [text, line] of [
    ['tugas tgl 12 apa', '.tugas tanggal 2026-11-12'],
    ['tugas tanggal 3', '.tugas tanggal 2026-12-03'],
    ['tugas 12 nov ada?', '.tugas tanggal 2026-11-12'],
    ['tugas 12/11 apa', '.tugas tanggal 2026-11-12'],
    ['tugas 5 januari', '.tugas tanggal 2027-01-05'],
    ['tugas tanggal 7', '.tugas tanggal 2026-11-07']
  ]) assert.equal(interpret(text).line, line, text);
  assert.equal(interpret('tugas 31/11').kind, 'clarify', 'an impossible date still asks');
  assert.equal(completeDates('tugas 12/11/2026', SATURDAY), 'tugas 12/11/2026', 'explicit years are untouched');
});

test('"senin depan" is the coming Monday, never today; weekday "minggu depan" is next week', () => {
  assert.equal(interpret('praktikum senin depan', MONDAY).line, '.jadwal 2026-11-16');
  assert.equal(interpret('praktikum senin', MONDAY).line, '.jadwal 2026-11-09', 'bare weekday still includes today');
  assert.equal(interpret('praktikum selasa depan', MONDAY).line, '.jadwal 2026-11-10');
  assert.equal(completeDates('selasa minggu depan', SATURDAY), '2026-11-10');
  assert.equal(completeDates('minggu minggu depan', SATURDAY), '2026-11-15');
  assert.equal(completeDates('minggu depan', SATURDAY), 'minggu depan', 'a whole week is left to the range parser');
});

test('course names containing assignment nouns are not rewritten when a topic exists', () => {
  assert.match(canonicalIntent('tugas Manajemen Proyek besok', SATURDAY), /Manajemen Proyek/);
  assert.match(canonicalIntent('kuis Manajemen Proyek besok', SATURDAY), /^tugas Manajemen Proyek/);
});

test('cancel phrases keep their negation', () => {
  assert.equal(interpret('gak usah dicatat').kind, 'cancel');
  assert.equal(interpret('jangan catat tugas itu').kind, 'cancel');
});

test('vocatives are stripped only at the edges or between commas', () => {
  assert.equal(stripVocatives('min catat tugas ERD'), 'catat tugas ERD');
  assert.equal(stripVocatives('tugas besok apa kak?'), 'tugas besok apa?');
  assert.equal(stripVocatives('catat tugas min 3 halaman'), 'catat tugas min 3 halaman');
  assert.equal(canonicalIntent('akses admin', SATURDAY), 'akses admin');
});

test('academic text never goes to web/utility lookup', () => {
  assert.equal(isAcademic(canonicalIntent('makalah kpn dikumpul', SATURDAY)), true);
  assert.equal(isAcademic(canonicalIntent('cuaca bandung besok', SATURDAY)), false);
});

test('small talk gets a short reply instead of the fallback', () => {
  for (const [text, kind] of [
    ['makasih min', 'thanks'], ['Terima kasih banyak!', 'thanks'], ['thx', 'thanks'], ['makasiii', 'thanks'],
    ['ok', 'ack'], ['siap kak', 'ack'], ['mantap bot', 'ack'], ['wkwkwk', 'ack'],
    ['p', 'ping'], ['tes', 'ping'], ['bot', 'ping'], ['dadah', 'bye']
  ]) assert.equal(smallTalk(text)?.kind, kind, text);
  for (const text of ['ok catat tugas ERD', 'makasih, tugas besok apa?', 'tes 1 2 3', 'siapa pj basdat', 'tugas besok apa', ''])
    assert.equal(smallTalk(text), null, text);
});

test('deadline writes accept everyday dates and times, and still reject ambiguity', () => {
  const NOW = SATURDAY;
  const deadline = (text) => {
    const parsed = language.parseWrite('task-add', text, {}, NOW);
    return parsed.errors.length ? parsed.errors.join(' ') : language.resolveDeadline(parsed.data, NOW);
  };
  assert.equal(deadline('catat tugas ERD matkul PPSI deadline 25 november jam 21:00'), '2026-11-25 21:00');
  assert.equal(deadline('catat tugas ERD matkul PPSI deadline 12/11 jam 23:59'), '2026-11-12 23:59');
  assert.equal(deadline('catat tugas ERD matkul PPSI deadline tgl 20 jam 8 pagi'), '2026-11-20 08:00');
  assert.equal(deadline("catat tugas ERD matkul PPSI deadline jum'at jam setengah 9 malam"), '2026-11-13 20:30');
  assert.equal(deadline('catat tugas ERD matkul PPSI deadline jumat jam 21 malam'), '2026-11-13 21:00');
  assert.equal(deadline('catat tugas ERD matkul PPSI deadline jumat jam 15 sore'), '2026-11-13 15:00');
  assert.equal(deadline('catat tugas ERD matkul PPSI deadline selasa minggu depan jam 10'), '2026-11-10 10:00');
  assert.equal(deadline('catat tugas ERD matkul PPSI deadline senin depan jam 9 malam'), '2026-11-09 21:00');
  assert.match(deadline('catat tugas ERD matkul PPSI deadline minggu depan jam 10'), /hari apa/);
  assert.match(deadline('catat tugas ERD matkul PPSI deadline jumat jam 21 pagi'), /tidak valid/);
  assert.match(deadline('catat tugas ERD matkul PPSI deadline jumat jam 12 malam'), /ambigu/);
  // Monday morning: "senin depan" is a week away, not later today.
  const monday = language.parseWrite('task-add', 'catat tugas ERD matkul PPSI deadline senin depan jam 21:00', {}, MONDAY);
  assert.equal(language.resolveDeadline(monday.data, MONDAY), '2026-11-16 21:00');
});

test('assignment nouns stay in the recorded title', () => {
  const pr = language.parseWrite('task-add', 'catat pr kalkulus bab 3 deadline besok jam 21:00', {}, SATURDAY);
  assert.equal(pr.data.title, 'pr kalkulus bab 3');
  const quiz = language.parseWrite('task-add', 'tambahin kuis basdat deadline besok jam 08:00', {}, SATURDAY);
  assert.equal(quiz.data.title, 'kuis basdat');
  const plain = language.parseWrite('task-add', 'catat tugas ERD deadline besok jam 21:00', {}, SATURDAY);
  assert.equal(plain.data.title, 'ERD');
  assert.equal(language.classify(canonicalIntent('min catat tugas ERD matkul Basis Data deadline besok jam 23:59', SATURDAY)).kind, 'write');
});
