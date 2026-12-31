const { jakartaNow, parseDate, DAY_NAMES_ID } = require('./academicTime');

const MONTHS = ['januari', 'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus', 'september', 'oktober', 'november', 'desember'];
const ASK_TOPIC = 'Mau cek tugas, praktikum, atau tugas dan praktikum? Sebut topiknya supaya waktunya tidak salah konteks.';
const ASK_ID = 'Sebut ID tugas atau praktikum yang dimaksud, misalnya T1 atau P1. Daftar sebelumnya bisa berisi beberapa item.';
const ASK_DATE = 'Sebut satu tanggal atau rentang maksimal 31 hari yang jelas, misalnya besok, tiga hari ke depan, minggu depan, atau dari 2026-10-22 sampai 2026-10-24.';
const ASK_COURSE = 'Pilih nomor mata kuliah dari daftar saran tadi, atau sebut mata kuliahnya secara lengkap.';
const DAY_COUNTS = ['nol', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh'];

function clarify(message, context) {
  return { kind: 'clarify', message, ...(context ? { context } : {}) };
}

function normalize(text) {
  return text.normalize('NFKC').toLowerCase()
    .replace(/\b(?:hr|hri)\s*ini\b|\bhrini\b|\bhariini\b/g, 'hari ini')
    .replace(/\b(?:bsk|bsok|besuk)\b/g, 'besok')
    .replace(/\btgs\b/g, 'tugas').replace(/\bmingguini\b/g, 'minggu ini')
    .replace(/\b(?:deadlinenya|dedline|dedlen)\b/g, 'deadline nya')
    .replace(/\b(tugas|praktikum|praktik|jadwal|laporan|tenggat|pengumpulan|ruangan|ruang|link|detail|rincian|jam|pukul)(?:nya|ku)\b/g, '$1')
    .replace(/\s+/g, ' ').trim();
}

function read(topic, options = {}, searchDetail = false) {
  const context = { topic, ...options };
  let line;
  if (topic === 'summary') line = context.date ? `.rekap ${context.date}` : '.rekap';
  else if (context.id) line = `${topic === 'task' ? '.tugas' : '.praktikum'} ${context.id}`;
  else if (context.date) line = topic === 'practical' ? `.jadwal ${context.date}`
    : `.tugas ${context.filter === 'deadline' ? 'deadline' : 'tanggal'} ${context.date}`;
  else if (topic === 'practical') line = context.range ? '.jadwal' : '.praktikum';
  else line = `.tugas ${context.filter || 'semua'}`;
  return { kind: 'read', line, context, ...(searchDetail ? { searchDetail: true } : {}) };
}

function rangeOf(text, reference) {
  const today = jakartaNow(reference).startOf('day');
  if (/\bhari (?:yang )?(?:lalu|sebelumnya|ke belakang)\b/.test(text)) return { error: true };
  const interval = /\bdari\s+(\d{4}-\d{2}-\d{2})\s+sampai\s+(\d{4}-\d{2}-\d{2})\b/.exec(text);
  const count = /(?:^|\s)(-?\d+(?:[.,]\d+)?|[a-z]+)\s+hari\s+ke\s+depan\b/.exec(text);
  const before = /\bsebelum\s+(minggu|senin|selasa|rabu|kamis|jumat|sabtu)\b/.exec(text);
  const week = /\bminggu (depan|ini)\b/.exec(text);
  // A weekday within a named week is still a single-day read.
  const standaloneWeek = week && !/\b(?:minggu|senin|selasa|rabu|kamis|jumat|sabtu)\b/.test(text.replace(week[0], ' '));
  if ([interval, count, before, standaloneWeek].filter(Boolean).length > 1) return { error: true };
  let start;
  let end;
  let match;
  try {
    if (interval) {
      start = parseDate(interval[1]);
      end = parseDate(interval[2]);
      if (start.isBefore(today)) return { error: true };
      match = interval[0];
    } else if (count) {
      const days = /^\d+$/.test(count[1]) ? Number(count[1]) : DAY_COUNTS.indexOf(count[1]);
      if (!Number.isInteger(days) || days < 1 || days > 31) return { error: true };
      start = today.clone();
      end = today.clone().add(days - 1, 'days');
      match = count[0];
    } else if (before) {
      const weekday = DAY_NAMES_ID.findIndex((day) => day.toLowerCase() === before[1]);
      const offset = weekday - today.day();
      if (offset <= 0) return { error: true };
      start = today.clone();
      end = today.clone().add(offset - 1, 'days');
      match = before[0];
    } else if (standaloneWeek) {
      start = today.clone().startOf('isoWeek').add(week[1] === 'depan' ? 1 : 0, 'weeks');
      end = start.clone().add(6, 'days');
      match = week[0];
    } else {
      return /\bhari ke depan\b|\bsebelum\b|\bdari\b.*\bsampai\b/.test(text) ? { error: true } : null;
    }
    if (end.isBefore(start) || end.diff(start, 'days') >= 31) return { error: true };
    const rest = text.replace(match, ' ');
    if (/\bhari ke depan\b|\bsebelum\b|\bdari\b.*\bsampai\b/.test(rest)) return { error: true };
    const remainder = dateOf(rest, reference, false);
    if (remainder.error || remainder.date || remainder.week) return { error: true };
    return { range: { start: start.format('YYYY-MM-DD'), end: end.format('YYYY-MM-DD') },
      ...(standaloneWeek && week[1] === 'ini' ? { week: true } : {}) };
  } catch { return { error: true }; }
}

// Dates are resolved in WIB, not the machine's local timezone. A bare weekday
// includes today; "minggu depan" means the following Monday-to-Sunday week.
function dateOf(text, reference, allowRange = true) {
  if (allowRange) {
    const range = rangeOf(text, reference);
    if (range) return range;
  }
  let rest = text;
  const explicit = [];
  rest = rest.replace(/\b(\d{4}-\d{2}-\d{2})\b|\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b|\b(\d{1,2})\s+([a-z]+)\s+(\d{4})\b/g,
    (match, iso, day, month, year, namedDay, namedMonth, namedYear) => {
      if (iso) explicit.push(iso);
      else if (day) explicit.push(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
      else {
        const index = MONTHS.findIndex((name) => name === namedMonth || name.slice(0, 3) === namedMonth);
        if (index < 0) return match;
        explicit.push(`${namedYear}-${String(index + 1).padStart(2, '0')}-${namedDay.padStart(2, '0')}`);
      }
      return ' ';
    });
  const relative = [...rest.matchAll(/\bhari ini\b|\bsekarang\b|\bbesok\b|\blusa\b/g)];
  const nextWeek = /\bminggu depan\b/.test(rest);
  const thisWeek = /\bminggu ini\b/.test(rest);
  const dayText = rest.replace(/\bminggu (?:depan|ini|lalu)\b/g, ' ');
  const weekdays = [...dayText.matchAll(/\b(?:minggu|senin|selasa|rabu|kamis|jumat|sabtu)\b/g)];
  const incomplete = /\b(?:tanggal|tgl)\s+\d|\b\d{4}[-/]\d|\b\d{1,2}[/-]\d|\b\d{1,2}\s+(?:januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|jan|feb|mar|apr|jun|jul|agu|ags|sep|okt|nov|des)\b/.test(rest);
  const unsupported = /\b(?:kemarin|pekan|bulan|tahun|kemarin dulu|minggu lalu)\b/.test(rest);
  if (explicit.length > 1 || relative.length > 1 || weekdays.length > 1 || incomplete || unsupported
    || (relative.length && (explicit.length || weekdays.length || nextWeek || thisWeek))
    || (nextWeek && thisWeek)) return { error: true };
  if (explicit.length) {
    try {
      const date = parseDate(explicit[0]);
      if (nextWeek || thisWeek || (weekdays.length && DAY_NAMES_ID[date.day()].toLowerCase() !== weekdays[0][0])) return { error: true };
      return { date: date.format('YYYY-MM-DD') };
    } catch { return { error: true }; }
  }
  if (relative.length) {
    const offset = relative[0][0] === 'lusa' ? 2 : relative[0][0] === 'besok' ? 1 : 0;
    return { date: jakartaNow(reference).add(offset, 'days').format('YYYY-MM-DD') };
  }
  if (weekdays.length) {
    const now = jakartaNow(reference);
    const weekday = DAY_NAMES_ID.findIndex((day) => day.toLowerCase() === weekdays[0][0]);
    let offset = (weekday - now.day() + 7) % 7;
    if (nextWeek) offset = 7 - ((now.day() + 6) % 7) + ((weekday + 6) % 7);
    else if (thisWeek) return { error: true };
    return { date: now.add(offset, 'days').format('YYYY-MM-DD') };
  }
  if (nextWeek || /\b(?:tanggal|tgl)\b/.test(rest)) return { error: true };
  return thisWeek ? { week: true } : {};
}

// Keep the user's course spelling out of the command grammar. Only text after
// an explicit topic/course marker can become a course, never an inherited hint.
function courseOf(text) {
  const marker = /\b(?:mata\s+kuliah|matkul|tugas(?:nya|ku)?|tgs|laporan(?:nya|ku)?|assignment|praktikum(?:nya|ku)?|praktik|praktek|jadwal(?:nya|ku)?|lab)\b/gi;
  const match = marker.exec(text);
  if (!match) return null;
  const course = text.slice(match.index + match[0].length)
    .replace(/\b(tugas|praktikum|praktik|jadwal|laporan|deadline|tenggat|pengumpulan|ruangan|ruang|link|detail|rincian|jam|pukul)(?:nya|ku)\b/gi, '$1')
    .replace(/\b(?:-?\d+(?:[.,]\d+)?|nol|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh)\s+hari\s+ke\s+depan\b/gi, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{4}\b|\b\d{1,2}\s+[a-z]+\s+\d{4}\b/gi, ' ')
    .replace(/\b[tp]\s*[-#]?\s*[1-9]\d*\b/gi, ' ')
    .replace(/\b(?:mata\s+kuliah|matkul|hari\s*ini|hr\s*ini|hri\s*ini|minggu\s*ini|minggu\s+depan|jam\s+berapa|pukul\s+berapa)\b/gi, ' ')
    .replace(/\b(?:tugas|tgs|laporan|assignment|praktikum|praktik|praktek|jadwal|lab|apa|apakah|ada|aja|saja|yang|untuk|dari|sampai|sebelum|dan|di|ke|mana|kapan|berapa|nya|itu|tadi|dong|ya|tolong|mohon|cek|lihat|nanya|tanya|mau|kalau|terus|lalu|hari|ini|sekarang|besok|besuk|bsk|bsok|lusa|minggu|depan|senin|selasa|rabu|kamis|jumat|sabtu|tanggal|tgl|pekan|bulan|tahun|kemarin|januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|jan|feb|mar|apr|jun|jul|agu|ags|sep|okt|nov|des|deadline|deadlinenya|dedline|dedlen|tenggat|terlambat|telat|lewat|overdue|arsip|sudah|selesai|dekat|deket|terdekat|mepet|segera|mendekat|semua|harian|jam|pukul|link|pengumpulan|pengumpulannya|dikumpulin|dikumpulkan|dikumpul|kumpul|detail|rincian|ruang|ruangan)\b/gi, ' ')
    .replace(/[?!.,"'():]/g, ' ').replace(/\s+/g, ' ').trim();
  return course && /[\p{L}]/u.test(course) ? course : null;
}

// Separate a literal course entity before interpreting intent/date vocabulary.
// Quoting makes any course name unambiguous; common unquoted names keep their
// conjunctions rather than losing words such as "dan".
function courseMentionOf(text) {
  const explicit = /\b(?:matkul|mata\s+kuliah)\s+/i.exec(text);
  const implicit = /^(?:(?:tolong|mohon|lihat|cek|apa|apakah|ada)\s+)*(?:tugas|praktikum|jadwal)\s+/i.exec(text);
  const match = explicit || implicit;
  if (!match) return null;
  const start = match.index + match[0].length;
  const rest = text.slice(start).trimStart();
  const quoted = /^["'“‘]/.test(rest);
  let course, suffix;
  if (quoted) {
    const close = { '"': '"', "'": "'", '“': '”', '‘': '’' }[rest[0]];
    const end = rest.indexOf(close, 1);
    if (end < 0) return { error: true };
    course = rest.slice(1, end).trim();
    suffix = rest.slice(end + 1);
  } else {
    if (!explicit && (/^(?:dan|atau|yang|mana|kapan|apa|hari|hariini|hrini|minggu|mingguini|senin|selasa|rabu|kamis|jumat|sabtu|besok|lusa|sekarang|kemarin|pekan|bulan|tahun|jam|pukul|deadline|tenggat|dekat|deket|terlambat|telat|arsip|semua|harian|tanggal|tgl|sebelum|dari|detail|rincian|ruang|ruangan|link|pengumpulan|dikumpulin|dikumpulkan|dikumpul|kumpul|[TP]\d+|-?\d+|nol|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh)\b/i.test(normalize(rest))
      || /^\S+\s+hari\s+ke\s+depan\b/i.test(rest)
      || /\b(?:cara|panduan|hapus|ubah|edit|catat|buat|simpan|batalkan)\b/i.test(rest))) return null;
    const boundary = /\s+(?:apa|apakah|ada|kapan|hari\s+ini|besok|lusa|minggu\s+(?:ini|depan)|(?:\d+|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh)\s+hari\s+ke\s+depan|sebelum|dari\s+\d{4}-|deadline|tenggat|tanggal|tgl|dekat|terlambat|arsip|semua|detail(?:nya)?|rincian(?:nya)?|link|pengumpulan(?:nya)?|dikumpulin|jam\s+berapa|pukul\s+berapa|ruang(?:an)?(?:nya)?)\b|[?!]/i.exec(rest);
    course = rest.slice(0, boundary?.index ?? rest.length).trim();
    suffix = boundary ? rest.slice(boundary.index) : '';
    if (!explicit && /^(?:praktikum|pratikum|praktik|praktek|jadwal|lab|kapan|apa)$/i.test(course)) return null;
    if (/\batau\b|\bdan\s+(?:tugas|praktikum|jadwal)\b/i.test(course)) return { error: true };
  }
  if (!course || !/[\p{L}]/u.test(course)) return { error: true };
  return { course, syntax: text.slice(0, match.index) + (explicit ? '' : match[0]) + ' ' + suffix, quoted };
}

// A title requires an explicit lookup phrase; a plain "tugas Basis Data apa?"
// remains a course query. Quoted titles are opaque to date/ID/topic parsing.
function taskSearchOf(text) {
  const match = /^(?:(?:tolong|mohon|cek|lihat|mau|nanya|tanya)\s+)*(deadline(?:nya)?|tenggat(?:nya)?|detail|rincian|link(?:\s+pengumpulan)?|pengumpulan|cari|temukan)\s+(?:tugas(?:nya|ku)?|tgs|laporan|assignment)\s+(.+?)\s*[?!.]*$/i.exec(text.trim());
  if (!match) return null;
  let tail = match[2].replace(/[?!.]+$/, '').trim().replace(/\s+kapan$/i, '').trim();
  let title;
  let quoted = false;
  if (/^["'“‘]/.test(tail)) {
    const closing = { '"': '"', "'": "'", '“': '”', '‘': '’' }[tail[0]];
    const end = tail.indexOf(closing, 1);
    if (end < 0) return { error: true };
    title = tail.slice(1, end).trim();
    tail = tail.slice(end + 1).trim();
    quoted = true;
    if (tail && !/^(?:matkul|mata\s+kuliah)\s+/i.test(tail)) return { error: true };
  } else {
    const marker = /\s+(?:matkul|mata\s+kuliah)\s+/i.exec(tail);
    title = marker ? tail.slice(0, marker.index).trim() : tail;
    tail = marker ? tail.slice(marker.index).trim() : '';
  }
  const courseValue = tail.replace(/^(?:matkul|mata\s+kuliah)\s+/i, '').trim();
  const courseEntity = courseValue ? courseMentionOf(`matkul ${courseValue}`) : null;
  if (courseEntity?.error) return { error: true };
  const course = courseEntity?.course || '';
  if (!title || (tail && !course)) return { error: true };
  if (!quoted) {
    if (/\b[tp]\s*[-#]?\s*[1-9]\d*\b/i.test(title)) return null;
    if (/\b(?:atau|tugas|tgs|laporan|assignment|praktikum|praktik|praktek|jadwal|lab)\b/i.test(title))
      return { error: true };
    // Generic dates, filters and questions are not guessed to be task titles.
    if (!courseOf(`tugas ${title}`)) return null;
  }
  if (/\b(?:dan|atau)\s+(?:tugas|praktikum|jadwal)\b/i.test(course) && !courseEntity?.quoted) return { error: true };
  return { search: title, course: course || null, syntax: `${match[1]} tugas`, quoted: quoted || Boolean(courseEntity?.quoted) };
}

function rememberedId(context, topic) {
  return typeof context?.id === 'string' && /^(?:T|P)[1-9]\d*$/.test(context.id)
    && (context.id[0] === 'T' ? 'task' : 'practical') === topic ? context.id : null;
}

/** Resolve a scoped read only; the caller owns expiry, authorization and context storage. */
function resolveRead(text, previous, reference = new Date()) {
  if (typeof text !== 'string') return null;
  if (text.length > 2000) return clarify('Pesannya terlalu panjang. Ringkas pertanyaannya atau gunakan perintah berformat dari .menu.');
  if (/[|\u0000-\u001f\u007f]/.test(text)) return null;
  let clean = normalize(text);
  if (!clean || /^[.!/]/.test(clean)) return null;
  if (/\bgrup lain\b|@g\.us|https?:\/\/|mailto:/.test(clean)) return null;
  const prior = previous && typeof previous === 'object' ? previous : null;
  const known = ['task', 'practical', 'summary'].includes(prior?.topic) ? prior : null;

  // This narrow correction is a read-topic replacement, not a draft negation.
  const correction = /^bukan\s+(tugas|laporan|praktikum|praktik|praktek|jadwal)\s*,?\s*maksud(?:ku|nya)?\s+(tugas|laporan|praktikum|praktik|praktek|jadwal)\b/.exec(clean);
  if (correction) clean = clean.slice(correction[0].lastIndexOf(correction[2]));
  const literal = correction ? text.normalize('NFKC').trim().replace(
    /^bukan\s+(?:tugas|laporan|praktikum|praktik|praktek|jadwal)\s*,?\s*maksud(?:ku|nya)?\s+/i, ''
  ) : text.normalize('NFKC');
  const search = taskSearchOf(literal);
  const courseEntity = search ? null : courseMentionOf(literal);
  if (courseEntity?.error) return clarify('Nama matkul belum jelas. Sebut satu nama lengkap; gunakan tanda kutip jika namanya mengandung kata perintah atau waktu.');
  if (courseEntity) clean = normalize(courseEntity.syntax);
  // A quoted title is opaque data: words such as "buat", "cara", or "hapus"
  // inside it must not become instructions or help intent.
  if (search?.quoted) clean = normalize(search.syntax);
  // Guides, labelled draft fields and mutations remain owned by the caller.
  if (/\b(?:cara|format|panduan)\b|\b(?:bagaimana|gimana)\b(?!\s+kalau\b)/.test(clean)
    || /\b(?:jangan|jgn|bukan|batalkan|batal|cancel|gausah|gakusah)\b|\b(?:gak|ga|tidak)\s+usah\b/.test(clean)
    || /\b(?:catat|catatkan|catet|catetin|tulis|input|tambahkan|tambah|tambahin|simpan|simpankan|buat|buatkan|masukkan|masukin|hapus|hapuskan|ubah|edit|selesaikan|aktifkan|nonaktifkan|atur|set|setup|konfigurasi|jadikan|tetapkan|tunjuk|angkat|cabut)\b/.test(clean)
    || /\b(?:nama tugas|judul|namanya|catatan)\b/.test(clean)
    || /^(?:matkul|mata kuliah)\s*[:=]/.test(clean)
    || /\b(?:deadline|tenggat|link(?: pengumpulan)?|pengumpulan|jam|pukul)\s*(?:nya\s*)?[:=]/.test(clean)
    || /\bgrup lain\b|@g\.us|https?:\/\/|mailto:/.test(clean)) return null;
  if (search?.error) return clarify('Sebut satu judul tugas yang jelas; gunakan tanda kutip untuk judul lengkap.');
  if (search) clean = normalize(search.syntax);

  if (/^-?\d+$/.test(clean)) {
    if (prior?.chooseCourse) {
      if (!Array.isArray(prior.courseChoices) || !prior.courseChoices.length)
        return clarify(ASK_COURSE, { ...prior, chooseCourse: true });
      const index = Number(clean) - 1;
      const course = Number.isSafeInteger(index) && index >= 0 ? prior.courseChoices[index] : null;
      if (typeof course !== 'string' || !course.trim() || !known)
        return clarify(ASK_COURSE, { ...prior, chooseCourse: true });
      return read(known.topic, {
        ...(typeof prior.date === 'string' ? { date: prior.date } : {}),
        ...(prior.range ? { range: prior.range } : {}),
        ...(typeof prior.search === 'string' ? { search: prior.search } : {}),
        ...(typeof prior.filter === 'string' ? { filter: prior.filter } : {}), course
      }, typeof prior.search === 'string');
    }
    if (!prior?.chooseItem || !Array.isArray(prior.choices) || !prior.choices.length) return null;
    const index = Number(clean) - 1;
    const choice = Number.isSafeInteger(index) && index >= 0 ? prior.choices[index] : null;
    if (!choice || typeof choice.id !== 'string' || !/^[TP][1-9]\d*$/.test(choice.id))
      return clarify(ASK_ID, { ...prior, chooseItem: true });
    return read(choice.id[0] === 'T' ? 'task' : 'practical', {
      id: choice.id, ...(typeof prior.course === 'string' ? { course: prior.course } : {})
    });
  }
  const words = clean.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const detail = /\b(?:jam berapa|pukul berapa|link(?: pengumpulan)?(?: nya)?|pengumpulan(?: nya)?|dikumpulin|dikumpulkan|dikumpul|deadline(?: nya)?|tenggat(?: nya)?|yang tadi|detail|rincian|ruang(?:an)?(?: nya)?|di mana|ke mana)\b/.test(words);
  const detailOnly = /^(?:(?:terus|lalu|kalau|yang|untuk|nanya|mau|tanya|dong|tolong|lihat|cek|apa|berapa|kapan|di|ke|mana|ya|nya|itu|tadi|jam|pukul|link|pengumpulan|dikumpulin|dikumpulkan|dikumpul|deadline|tenggat|detail|rincian|ruang|ruangan)\s*)+$/.test(words) && detail;
  const task = /\b(?:tugas|laporan|assignment)\b/.test(words);
  const practical = /\b(?:praktikum|praktik|praktek|jadwal|lab)\b/.test(words);
  const ids = [...clean.matchAll(/\b([tp])\s*[-#]?\s*([1-9]\d*)\b/g)].map((match) => match[1].toUpperCase() + match[2]);
  const temporal = /\b(?:hari|sekarang|besok|lusa|minggu|senin|selasa|rabu|kamis|jumat|sabtu|tanggal|tgl|pekan|bulan|tahun|kemarin|sebelum)\b|\b\d{4}-\d|\b\d{1,2}[/-]\d|\b\d{1,2}\s+[a-z]+\s+\d{4}\b/.test(clean);
  const filter = /\b(?:terlambat|telat|lewat|overdue|arsip|selesai|dekat|deket|terdekat|mepet|segera|mendekat|semua|harian)\b/.test(words);
  if (!task && !practical && !ids.length && !detail && !temporal && !filter) return null;
  const date = dateOf(clean, reference);
  if (date.error) return clarify(ASK_DATE);
  // Inherited context is useful only for recognizable followups, not prose.
  if (!task && !practical && !ids.length && !detailOnly) {
    const remainder = words.replace(/\b(?:nanya|tanya|kalau|bagaimana|gimana|terus|lalu|untuk|yang|hari|ini|sekarang|besok|lusa|minggu|depan|ke|dari|sampai|sebelum|nol|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh|senin|selasa|rabu|kamis|jumat|sabtu|tanggal|tgl|pekan|bulan|tahun|kemarin|apa|ada|aja|saja|ya|dong|tolong|cek|lihat|dan|atau|tidak|gak|ga|terlambat|telat|lewat|overdue|arsip|sudah|selesai|dekat|deket|terdekat|mepet|segera|mendekat|semua|harian|deadline|tenggat|\d+)\b/g, '').trim();
    const namedDate = MONTHS.some((month) => new RegExp('\\b(?:' + month + '|' + month.slice(0, 3) + ')\\b').test(remainder));
    if (remainder && !namedDate) return null;
  }
  const combined = task && practical;
  if (combined && (!/\bdan\b|&/.test(clean) || /\batau\b/.test(clean)))
    return clarify('Pilih tugas, praktikum, atau sebut tugas dan praktikum untuk ringkasan gabungan.');
  if (ids.length > 1) return clarify('Sebut satu ID saja, misalnya T1 atau P1, supaya rincian itemnya jelas.');
  const idTopic = ids[0] ? (ids[0][0] === 'T' ? 'task' : 'practical') : null;
  const explicitTopic = combined ? 'summary' : practical ? 'practical' : task ? 'task' : null;
  if (idTopic && explicitTopic && idTopic !== explicitTopic) return clarify('ID tugas dimulai T dan ID praktikum dimulai P. Pilih satu topik dan ID yang sesuai.');
  const topic = idTopic || explicitTopic || known?.topic || (!detailOnly && /\b(?:deadline|tenggat)\b/.test(words) ? 'task' : null);
  if (date.week && topic === 'task') delete date.range;
  const filters = [];
  if (/\b(?:terlambat|telat|lewat|overdue)\b/.test(words)) filters.push('terlambat');
  if (/\barsip\b|\bsudah selesai\b/.test(words)) filters.push('arsip');
  if (/\b(?:dekat|deket|terdekat|mepet|segera|mendekat)\b/.test(words)) filters.push('dekat');
  if (/\bsemua\b/.test(words)) filters.push('semua');
  if (/\bharian\b/.test(words)) filters.push('harian');
  if (date.week && !date.range) filters.push('mingguini');
  if (filters.length > 1 || (filters.length && (date.date || date.range)))
    return clarify('Pilih satu filter, satu tanggal, atau satu rentang untuk dicek.');
  if (!topic) return detailOnly ? clarify(ASK_ID) : clarify(ASK_TOPIC, {
    topic: null, ...(date.date ? { date: date.date } : {}),
    ...(date.range ? { range: date.range } : {}),
    ...(filters.length ? { filter: filters[0] } : {}), pendingTopic: true
  });

  const extractedCourse = search ? search.course : courseEntity?.course || courseOf(literal);
  if (extractedCourse && /\batau\b/i.test(extractedCourse) && !courseEntity?.quoted)
    return clarify('Pilih satu mata kuliah yang dimaksud, bukan beberapa alternatif.');
  const course = extractedCourse || (!explicitTopic && !ids.length && typeof known?.course === 'string' ? known.course : null);
  const inheritedSearch = topic === 'task' && !explicitTopic && !ids.length && !correction
    && typeof known?.search === 'string' ? known.search : null;
  const scope = {
    ...(course ? { course } : {}),
    ...(inheritedSearch ? { search: inheritedSearch } : {})
  };
  if (ids.length) {
    if (date.date || date.range || filters.length) return clarify('Pilih rincian satu ID atau daftar berdasarkan tanggal/filter, bukan keduanya sekaligus.');
    return read(topic, { id: ids[0], ...(course ? { course } : {}) });
  }
  if (date.range) return read(topic, { range: date.range, ...scope });
  if (date.date) return read(topic, {
    date: date.date, ...(topic === 'task' && /\b(?:deadline|tenggat)\b/.test(words) ? { filter: 'deadline' } : {}), ...scope
  });
  if (filters.length) {
    if (topic !== 'task') return clarify('Untuk praktikum, sebut satu hari atau tanggal, atau ID seperti P1.');
    return read(topic, { filter: filters[0], ...scope });
  }
  if (search) return read('task', { search: search.search, ...scope }, true);
  if (detail) {
    // A list never implies an arbitrary record, and a topic switch clears IDs.
    const sameScope = known?.topic === topic && !correction
      && (!extractedCourse || extractedCourse === known.course);
    const id = sameScope ? rememberedId(known, topic) : null;
    if (id) return read(topic, { id, ...(course ? { course } : {}) });
    if (inheritedSearch) return read(topic, {
      ...(typeof known.date === 'string' ? { date: known.date } : {}),
      ...(known.range ? { range: known.range } : {}),
      ...(typeof known.filter === 'string' ? { filter: known.filter } : {}), ...scope
    }, true);
    return clarify(ASK_ID, {
      ...(sameScope ? known : { topic, ...scope }), chooseItem: true
    });
  }
  // Topic answers consume a pending date. Corrections may keep a prior date,
  // but never carry an item/course or an unsupported practical list filter.
  if ((prior?.pendingTopic || correction) && prior?.range) {
    try {
      const start = parseDate(prior.range.start);
      const end = parseDate(prior.range.end);
      if (end.isBefore(start) || end.diff(start, 'days') >= 31) return clarify(ASK_DATE);
      return read(topic, { range: { start: start.format('YYYY-MM-DD'), end: end.format('YYYY-MM-DD') }, ...scope });
    } catch { return clarify(ASK_DATE); }
  }
  if ((prior?.pendingTopic || correction) && typeof prior?.date === 'string') {
    try { return read(topic, { date: parseDate(prior.date).format('YYYY-MM-DD'), ...scope }); }
    catch { return clarify(ASK_DATE); }
  }
  if ((prior?.pendingTopic || correction) && topic === 'task' && typeof prior?.filter === 'string'
    && ['terlambat', 'arsip', 'dekat', 'semua', 'harian', 'mingguini'].includes(prior.filter))
    return read(topic, { filter: prior.filter, ...scope });
  if (prior?.pendingTopic && prior.filter && topic === 'practical')
    return clarify('Untuk praktikum, sebut satu hari atau tanggal, atau ID seperti P1.', { topic });
  return read(topic, topic === 'summary' ? { date: jakartaNow(reference).format('YYYY-MM-DD'), ...scope } : scope);
}

module.exports = { resolveRead };
