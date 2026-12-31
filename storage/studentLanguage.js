const { jakartaNow, parseDate } = require('./academicTime');

// Everyday student chat is rewritten to the vocabulary the intent and read
// parsers already understand. The result is used to decide *what* is asked;
// draft field values (titles, courses, links) are always taken from the
// original message so a title such as "PR Bab 3" is stored as typed.

const MONTHS = ['januari', 'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus', 'september', 'oktober', 'november', 'desember'];
const MONTH_PATTERN = '(?:' + MONTHS.join('|') + '|jan|feb|mar|apr|jun|jul|agu|ags|agt|sep|sept|okt|nov|des)';
const WEEKDAYS = ['minggu', 'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu'];
// Assignment-like nouns that the class records as ordinary tasks.
const TASK_NOUNS = 'pr|peer|kuis|kuiz|quiz|makalah|paper|esai|essay|resume|proyek|projek|project|laprak';
const VOCATIVES = 'min|mimin|kak|kakak|ka|bang|abang|bro|sis|gan|gais|gaes|guys|gengs|rek|bos|bot|vclass|permisi|punten';
const TOPIC = /\b(?:tugas|tgs|laporan|assignment|praktikum|praktik|praktek|prak|prakt|pratikum|jadwal|jdwl|lab)\b/i;

function monthIndex(name) {
  const value = name.toLowerCase();
  if (['agt', 'ags'].includes(value)) return 7;
  if (value === 'sept') return 8;
  return MONTHS.findIndex((month) => month === value || month.slice(0, 3) === value);
}

function iso(date) { return date.format('YYYY-MM-DD'); }

// Day+month without a year means the next occurrence from today (WIB).
function completeDayMonth(day, month, reference) {
  const today = jakartaNow(reference).startOf('day');
  for (const year of [today.year(), today.year() + 1]) {
    let date;
    try { date = parseDate(`${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`); }
    catch { return null; }
    if (!date.isBefore(today)) return iso(date);
  }
  return null;
}

// "tanggal 12" means the 12th of this month, or of next month once it passed.
function completeDay(day, reference) {
  const today = jakartaNow(reference).startOf('day');
  for (let offset = 0; offset < 3; offset++) {
    const month = today.clone().startOf('month').add(offset, 'months');
    let date;
    try { date = parseDate(`${month.format('YYYY-MM')}-${String(day).padStart(2, '0')}`); }
    catch { continue; }
    if (!date.isBefore(today)) return iso(date);
  }
  return null;
}

// "senin depan" is the coming Monday, never today.
function nextWeekday(name, reference) {
  const today = jakartaNow(reference).startOf('day');
  const offset = ((WEEKDAYS.indexOf(name) - today.day() + 7) % 7) || 7;
  return iso(today.add(offset, 'days'));
}

// "selasa minggu depan" is Tuesday of the following Monday-to-Sunday week.
function weekdayNextWeek(name, reference) {
  const monday = jakartaNow(reference).startOf('day').startOf('isoWeek').add(1, 'weeks');
  return iso(monday.add((WEEKDAYS.indexOf(name) + 6) % 7, 'days'));
}

// Rewrites year-less and relative dates to ISO dates. Invalid dates (31/11)
// are left untouched so the existing parsers still reject them.
function completeDates(text, reference) {
  return String(text)
    .replace(/\bjum['’`]?\s?at\b/gi, 'jumat')
    .replace(new RegExp(`\\b(?:(?:tgl|tanggal)\\s+)?(\\d{1,2})\\s+(${MONTH_PATTERN})\\b(?!\\s+\\d{4})`, 'gi'),
      (match, day, month) => completeDayMonth(Number(day), monthIndex(month), reference) || match)
    .replace(/\b(?:(?:tgl|tanggal)\s+)?(\d{1,2})\/(\d{1,2})\b(?!\/\d)/gi,
      (match, day, month) => Number(month) >= 1 && Number(month) <= 12 ? completeDayMonth(Number(day), Number(month) - 1, reference) || match : match)
    .replace(/\b(?:tgl|tanggal)\s+(\d{1,2})-(\d{1,2})\b(?!-\d)/gi,
      (match, day, month) => Number(month) >= 1 && Number(month) <= 12 ? completeDayMonth(Number(day), Number(month) - 1, reference) || match : match)
    .replace(/\b(?:tgl|tanggal)\s+(\d{1,2})\b(?![/.:-]\d)/gi, (match, day) => completeDay(Number(day), reference) || match)
    .replace(/\b(?:hari\s+)?(senin|selasa|rabu|kamis|jumat|sabtu|minggu)\s+minggu\s+depan\b/gi,
      (_, day) => weekdayNextWeek(day.toLowerCase(), reference))
    .replace(/\b(?:hari\s+)?(senin|selasa|rabu|kamis|jumat|sabtu)\s+depan\b/gi, (_, day) => nextWeekday(day.toLowerCase(), reference));
}

function stripVocatives(text) {
  return String(text)
    .replace(new RegExp(`^(?:\\s*(?:${VOCATIVES})\\b[\\s,!.:]*)+`, 'i'), '')
    .replace(new RegExp(`[\\s,]+(?:${VOCATIVES})[\\s!.?]*$`, 'i'), (match) => /\?/.test(match) ? '?' : '')
    .trim();
}

const SLANG = [
  [/\b(?:prak|prakt|pratikum|praktikom|parktikum)\b/gi, 'praktikum'],
  [/\b(?:jdwl|jadwl|jdwal)\b/gi, 'jadwal'],
  [/\b(?:ddl|dedlain|dedline|dedlen)\b/gi, 'deadline'],
  [/\b(?:gaada|gada|gak\s+ada|ga\s+ada|gk\s+ada|nggak\s+ada|ngga\s+ada|tidak\s+ada)\b/gi, 'ada'],
  [/\b(?:gk|nggak|ngga|ngak|enggak|engga|kagak)\b/gi, 'gak'],
  [/\b(?:gak|ga|tidak|tak)\s+usah\b/gi, 'gausah'],
  [/\bblm\b/gi, 'belum'], [/\b(?:udh|udah|sdh|dah)\b/gi, 'sudah'],
  [/\b(?:kpn|kapn)\b/gi, 'kapan'], [/\b(?:brp|brapa|berapaan)\b/gi, 'berapa'], [/\bjm\b/gi, 'jam'],
  [/\bdmn\b/gi, 'di mana'], [/\b(?:gmn|gmna|gimna)\b/gi, 'gimana'], [/\byg\b/gi, 'yang'],
  [/\b(?:skrg|skrng|skg|skr)\b/gi, 'sekarang'], [/\bdpn\b/gi, 'depan'], [/\b(?:mgg|mggu|mng)\b/gi, 'minggu'],
  [/\b(?:adakah|adakan)\b/gi, 'ada'], [/\bapaan\b/gi, 'apa'], [/\b(?:hr|hri)\s*ini\b|\b(?:hrini|hariini)\b/gi, 'hari ini'],
  [/\b(?:bsk|bsok|besuk|besoq|bsq)\b/gi, 'besok'], [/\bmingguini\b/gi, 'minggu ini'], [/\btgs\b/gi, 'tugas'],
  // "ada tugas gak besok?" uses gak as a yes/no tag, not as a negation.
  [/\bgak\b(?!\s+(?:usah|jadi|perlu|mau|bisa|ikut|masuk))/gi, ' '],
  // Discourse particles carry tone, not meaning.
  [/\b(?:sih|deh|nih|tuh|kah|kok|kan|gitu|ges)\b/gi, ' ']
];

function canonicalIntent(text, reference = Date.now()) {
  let value = stripVocatives(String(text || ''));
  // Mid-sentence vocatives are dropped only when set off by commas ("tugas, kak, besok").
  value = value.replace(new RegExp(`,\\s*(?:${VOCATIVES})\\s*(?=,)`, 'gi'), '');
  // Only the first assignment noun becomes the topic, and only when no topic
  // word exists: "tugas Manajemen Proyek" keeps its course name intact.
  if (!TOPIC.test(value)) value = value.replace(new RegExp(`\\b(?:${TASK_NOUNS})\\b`, 'i'), 'tugas');
  for (const [pattern, replacement] of SLANG) value = value.replace(pattern, replacement);
  value = completeDates(value, reference);
  return value.replace(/\s+([?!.,])/g, '$1').replace(/\s+/g, ' ').trim();
}

function isAcademic(text) {
  return TOPIC.test(text) || /\b(?:deadline|tenggat|pj|pengumuman|matkul)\b/i.test(text);
}

const SMALL_TALK = [
  { kind: 'thanks', pattern: /^(?:(?:makasih|makasi|makasii|mksh|mks|makaseh|terima\s*kasih|terimakasih|trims|trimakasih|thx|thanks|thank\s+you|thankyou|tq|ty|tengkyu|suwun|matur\s+suwun|nuhun|hatur\s+nuhun)(?:\s+(?:banyak|ya|yaa|ya+|bgt|banget|sekali|loh|lho))*)$/,
    text: 'Sama-sama! Tag aku lagi kapan saja untuk cek tugas atau jadwal.' },
  { kind: 'ack', pattern: /^(?:ok|oke|okey|okay|okee|okeh|okk|sip|sipp|siap|siapp|mantap|mantab|mantul|noted|baik|nice|good|keren|top|wkwk\w*|haha\w*|hehe\w*|pinter|pintar|bagus|gg)(?:\s+(?:banget|bgt|sekali|deh|ya|nih|pinter|pintar|bagus|mantap|keren))*$/,
    text: 'Siap. Tag aku lagi kalau butuh cek tugas, jadwal, atau mencatat tugas baru.' },
  { kind: 'ping', pattern: /^(?:p|ping|tes|test|testing|cek|halo\s+bot|hadir|on|aktif|bangun|woi|woy|oi|oy)(?:\s+(?:tes|test|dong|ga|gak|kah|ya))*$/,
    text: 'Aku aktif. Coba tanya "tugas besok apa?", "deadline terdekat", atau "praktikum hari ini". Menu lengkap: .menu' },
  { kind: 'bye', pattern: /^(?:dadah|dada|bye|byee|babay|bye\s+bye|sampai\s+jumpa|see\s+you|duluan)(?:\s+(?:ya|yaa|semua))*$/,
    text: 'Sampai nanti! Jangan lupa cek deadline ya.' }
];

function smallTalk(text) {
  const clean = String(text || '').normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/(.)\1{2,}/gu, '$1$1').replace(/\s+/g, ' ').trim();
  const body = stripVocatives(clean).replace(/\s+/g, ' ').trim()
    // "mantap bot", "makasih ya min" -> vocatives anywhere carry no request.
    .replace(new RegExp(`\\b(?:${VOCATIVES})\\b`, 'g'), ' ').replace(/\s+/g, ' ').trim();
  const value = body || (clean ? 'p' : '');
  if (!value || value.split(' ').length > 5 || /\d/.test(value)) return null;
  const match = SMALL_TALK.find((entry) => entry.pattern.test(value));
  return match ? { kind: match.kind, text: match.text } : null;
}

module.exports = { canonicalIntent, isAcademic, stripVocatives, completeDates, smallTalk, completeDayMonth, completeDay, nextWeekday, weekdayNextWeek, TASK_NOUNS };
