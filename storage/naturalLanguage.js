const { normalizeIdentity } = require('../identity');
const { jakartaNow, parseDate, parseDeadline, DAY_NAMES_ID } = require('./academicTime');
const { completeDates, TASK_NOUNS } = require('./studentLanguage');

function contextOf(message) {
  return message?.extendedTextMessage?.contextInfo || message?.imageMessage?.contextInfo
    || message?.videoMessage?.contextInfo || message?.documentMessage?.contextInfo || {};
}

function directMentions(message) {
  const values = contextOf(message).mentionedJid;
  return Array.isArray(values) ? [...new Set(values.map(normalizeIdentity).filter(Boolean))] : [];
}

function botIdentities(socket) {
  return [socket.user?.id, socket.user?.lid, socket.authState?.creds?.me?.id, socket.authState?.creds?.me?.lid]
    .map(normalizeIdentity).filter(Boolean);
}

function mentionRequest(socket, message, body) {
  const self = botIdentities(socket);
  if (!directMentions(message).some((jid) => self.includes(jid))) return null;
  let text = String(body || '');
  for (const jid of self) text = text.replace(new RegExp('@' + jid.split('@')[0] + '\\b', 'g'), ' ');
  return text.replace(/^(?:\s*@\S+\s*)+/, '').trim();
}

function normalized(text) {
  return String(text).normalize('NFKC').toLowerCase()
    .replace(/penanggung\s*jawab/g, 'pj').replace(/\b(?:hr|hri)\s*ini\b|\bhrini\b/g, 'hari ini')
    .replace(/\bhariini\b/g, 'hari ini').replace(/\bmingguini\b/g, 'minggu ini').replace(/\bjangan lupa\b/g, 'tolong')
    .replace(/\b(?:bsk|bsok|besuk)\b/g, 'besok').replace(/\b(?:dl|dedlen|dedline|deadlinenya)\b/g, 'deadline')
    .replace(/\btgs\b/g, 'tugas').replace(/(.)\1{2,}/g, '$1$1')
    .replace(/\b(tugas|praktikum|praktik|jadwal|laporan|tenggat|pj)(?:nya|ku)\b/g, '$1')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

// At most one insertion/deletion/substitution or adjacent transposition.
// Only use for longer intent words, never IDs, dates, course names or numbers.
function similar(word, expected) {
  if (word === expected) return true;
  if (word.length < 4 || expected.length < 4 || Math.abs(word.length - expected.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < word.length && j < expected.length) {
    if (word[i] === expected[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (word.length === expected.length && word[i] === expected[j + 1] && word[i + 1] === expected[j]) { i += 2; j += 2; }
    else if (word.length > expected.length) i++;
    else if (expected.length > word.length) j++;
    else { i++; j++; }
  }
  return edits + (i < word.length || j < expected.length ? 1 : 0) <= 1;
}

function classify(text) {
  if (String(text).length > 2000) return { kind: 'clarify', message: 'Pesannya terlalu panjang. Ringkas pertanyaannya atau gunakan perintah berformat dari .menu.' };
  const clean = normalized(text), words = clean.split(' ');
  const has = (...candidates) => words.some((word) => candidates.some((candidate) => similar(word, candidate)));
  const task = has('tugas', 'laporan', 'deadline', 'tenggat', 'assignment');
  const practical = has('praktikum', 'praktek', 'praktik', 'jadwal', 'lab');
  const pj = words.includes('pj');
  const mainWord = clean.replace(/^(?:(?:tolong|mohon|bisa|bisakah|dong|vclass|aku|saya|mau|ingin|bantu)\s+)*/, '').split(' ')[0];
  const main = (...candidates) => candidates.some((candidate) => similar(mainWord, candidate));
  if (['batal', 'batalkan', 'cancel', 'jangan', 'jgn', 'gausah', 'gakusah'].includes(mainWord)) return { kind: 'cancel' };
  if (/\bgrup lain\b|@g\.us/i.test(text)) return { kind: 'clarify', message: 'Pertanyaan lewat tag memakai data grup ini saja. Gunakan perintah setup owner dengan ID grup eksplisit untuk pengelolaan lintas grup.' };
  const how = /\b(cara|bagaimana|gimana|format|panduan)\b/.test(clean);
  if (how) {
    if (pj) return { kind: 'menu', section: 'guide:pj-add' };
    if (task && words.includes('hapus')) return { kind: 'menu', section: 'guide:tugas-del' };
    if (task && (words.includes('edit') || words.includes('ubah'))) return { kind: 'menu', section: 'guide:tugas-edit' };
    if (task && words.includes('selesai')) return { kind: 'menu', section: 'guide:tugas-done' };
    if (task) return { kind: 'menu', section: 'task-form' };
    if (practical) return { kind: 'menu', section: 'practicum-form' };
  }
  if (pj && (main('jadikan', 'tetapkan', 'tunjuk', 'angkat', 'set', 'assign', 'tambah', 'tambahkan') || ['cabut', 'hapus'].includes(mainWord))) {
    return { kind: 'write', action: ['cabut', 'hapus'].includes(mainWord) ? 'pj-del' : 'pj-add' };
  }
  if (task && main('catat', 'catatkan', 'catet', 'catetin', 'tulis', 'input', 'tambahkan', 'tambah', 'tambahin', 'simpan', 'buat', 'buatkan', 'masukkan', 'masukin')) return { kind: 'write', action: 'task-add' };
  if (['hapus', 'ubah', 'edit', 'selesaikan', 'nonaktifkan', 'aktifkan', 'atur'].includes(mainWord)) {
    return { kind: 'menu', section: pj ? 'pj' : practical ? 'practicum-options' : task ? 'task-manage' : 'more' };
  }
  if (pj) return { kind: 'read', line: '.pj list' };
  if (has('pengumuman', 'announcements')) return { kind: 'read', line: '.pengumuman' };
  if (has('akses', 'onlypj', 'onlyadmin')) return { kind: 'read', line: '.akses' };
  const summary = has('rekap', 'ringkasan') || (task && practical);
  if (summary && /\bbesok\b|\blusa\b|\bminggu\b|\btanggal\b/.test(clean)) {
    return { kind: 'clarify', message: 'Rekap gabungan menampilkan kondisi saat ini. Untuk waktu lain, tanyakan tugas besok, tugas minggu ini, atau praktikum besok secara terpisah.' };
  }
  if (summary) return { kind: 'read', line: '.rekap' };
  if (/\bhari ini\b.*\batau\b.*\bbesok\b|\bbesok\b.*\batau\b.*\bhari ini\b/.test(clean)) {
    return { kind: 'clarify', message: 'Pilih satu waktu yang ingin dicek: hari ini atau besok?' };
  }
  if (/\bminggu depan\b|\blusa\b|\btanggal\b/.test(clean) && (task || practical)) {
    return { kind: 'clarify', message: 'Untuk pembacaan waktu, sebut hari ini, besok, minggu ini (tugas), atau deadline dekat (7 hari ke depan). Untuk rincian tertentu, sebut ID seperti T1 atau P1.' };
  }
  if (practical) {
    const id = /\bp\s*[-#]?\s*([1-9]\d*)\b/i.exec(text);
    if (id) return { kind: 'read', line: '.praktikum P' + id[1] };
    if (words.includes('besok')) return { kind: 'read', line: '.jadwal besok' };
    if (/\bhari ini\b/.test(clean) || has('sekarang')) return { kind: 'read', line: '.jadwal' };
    return { kind: 'read', line: '.praktikum' };
  }
  if (task) {
    const id = /\bt\s*[-#]?\s*([1-9]\d*)\b/i.exec(text);
    if (id) return { kind: 'read', line: '.tugas T' + id[1] };
    if (has('terlambat', 'telat', 'lewat', 'overdue')) return { kind: 'read', line: '.tugas terlambat' };
    if (has('arsip') || /\bsudah selesai\b/.test(clean)) return { kind: 'read', line: '.tugas arsip' };
    if (/\bhari ini\b/.test(clean)) return { kind: 'read', line: has('deadline', 'tenggat') ? '.tugas deadline-hariini' : '.tugas hariini' };
    if (words.includes('besok')) return { kind: 'read', line: '.tugas besok' };
    if (/\bminggu ini\b/.test(clean)) return { kind: 'read', line: '.tugas mingguini' };
    if (has('dekat', 'deket', 'terdekat', 'mepet', 'segera', 'mendekat')) return { kind: 'read', line: '.tugas dekat' };
    return { kind: 'read', line: '.tugas semua' };
  }
  if (has('halo', 'hai', 'helo', 'hello', 'hey', 'hei', 'assalamualaikum', 'samlikum')
    || /\b(?:selamat\s+)?(?:pagi|siang|sore|malam)\b/.test(clean)) {
    return { kind: 'greeting' };
  }
  if (has('menu', 'bantuan', 'help', 'mulai')) return { kind: 'menu', section: 'home' };
  return { kind: 'unknown' };
}

function cleanField(value) {
  return String(value || '').replace(/\s+/g, ' ').replace(/(?:\s+(?:ya|dong|tolong|please))+[.!?]*$/i, '').trim().replace(/^[\s:=]+|[\s,;]+$/g, '');
}

function fields(text) {
  // A single quoted replacement keeps words such as "deadline" inside a title
  // or note from being interpreted as another field marker.
  const quoted = /^(matkul|judul|catatan|link):\s*("(?:[^"\\]|\\.)*")\s*$/is.exec(text);
  if (quoted) {
    try {
      const key = { matkul: 'course', judul: 'title', catatan: 'notes', link: 'submission' }[quoted[1].toLowerCase()];
      return { front: '', [key]: JSON.parse(quoted[2]) };
    } catch { /* Invalid quoted input follows the ordinary field parser. */ }
  }
  const expression = /\b(?:(?:untuk\s+)?(?:mata\s+kuliah|matkul)|nama\s+tugas|namanya|judul(?:\s+tugas)?|deadline(?:\s*nya)?|tenggat(?:\s*nya)?|batas\s+akhir|batas\s+pengumpulan(?!\s+(?:di|ke|via)\b)|(?:pengumpulan(?:\s*nya)?|(?:di)?kumpul(?:kan|in)?(?:\s*nya)?)(?:\s+(?:di|ke|via)|\s*[:=])|link(?:\s+pengumpulan)?|catatan)\s*(?:(?:nya|adalah|di|ke)\b\s*)?[:=]?\s*/gi;
  const addresses = [...text.matchAll(/(?:https?:\/\/|mailto:)\S+|\b[^\s@]+@[^\s@]+\.[^\s@]+/gi)];
  const matches = [...text.matchAll(expression)].filter((match) =>
    !addresses.some((address) => match.index >= address.index && match.index < address.index + address[0].length));
  const result = { front: cleanField(text.slice(0, matches[0]?.index ?? text.length)) };
  matches.forEach((match, index) => {
    const marker = match[0].toLowerCase();
    const key = /matkul|mata\s+kuliah/.test(marker) ? 'course' : /deadline|tenggat|batas/.test(marker) ? 'deadline'
      : /pengumpulan|kumpul|link/.test(marker) ? 'submission' : /catatan/.test(marker) ? 'notes' : 'title';
    const value = cleanField(text.slice(match.index + match[0].length, matches[index + 1]?.index ?? text.length));
    // Keep repeated deadline clauses so negation/alternatives cannot disappear
    // when a later marker would otherwise overwrite the earlier one.
    result[key] = key === 'deadline' && result[key] !== undefined ? `${result[key]} ${value}` : value;
  });
  return result;
}

function normalizeHourWords(text) {
  const hours = { satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9, sepuluh: 10, sebelas: 11, 'dua belas': 12 };
  return text.replace(/\b(jam|pukul)\s+(setengah\s+)?(dua\s+belas|sebelas|sepuluh|sembilan|delapan|tujuh|enam|lima|empat|tiga|dua|satu)\b/gi,
    (_, marker, half, hour) => `${marker} ${half || ''}${hours[hour.toLowerCase().replace(/\s+/g, ' ')]}`)
    // "jam setengah 9" is 08:30, as spoken Indonesian counts toward the hour.
    .replace(/\b(jam|pukul)\s+setengah\s+(\d{1,2})\b(?![.:]\d)/gi, (match, marker, hour) => {
      const value = Number(hour);
      return value >= 1 && value <= 24 ? `${marker} ${value - 1}.30` : match;
    });
}

// This only recognizes an explicit correction. The conversation layer decides
// whether a draft exists and still requires the normal confirmation buttons.
function parseCorrection(text) {
  let body = String(text || '').trim(), cue = false;
  body = body.replace(/^(?:eh|oh|maaf)(?:\s*[,;]\s*|\s+)/i, () => { cue = true; return ''; });
  body = body.replace(/^(?:ralat|koreksi)(?:\s*[,;:]\s*|\s+)/i, () => { cue = true; return ''; });
  const dateToken = '(?:hari\\s+ini|besok|bsk|bsok|besuk|lusa|senin|selasa|rabu|kamis|jumat|sabtu|minggu|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{4})';
  const negated = /^bukan\s+([\s\S]+)$/i.exec(body);
  if (negated) {
    const [rejected, ...replacement] = normalizeHourWords(negated[1]).split(/\s*[,;]\s*|\s+(?:tapi|melainkan)\s+/i);
    if (!new RegExp('^' + dateToken + '(?:\\s+(?:jam|pukul)\\s*\\d{1,2}(?:[.:]\\d{2})?(?:\\s+(?:pagi|siang|sore|malam|wib))?)?$', 'i').test(rejected)) return null;
    const value = replacement.join(', ').trim();
    // Never discard a rejected date unless an actual replacement date follows.
    return { text: 'deadline ' + (value && new RegExp('^' + dateToken + '\\b', 'i').test(value) ? value : body) };
  }
  body = body.replace(/^(?:ganti|ubah)\s+/i, () => { cue = true; return ''; });
  const field = /^(deadline(?:\s*nya)?|tenggat(?:\s*nya)?|jam(?:nya)?|tanggal(?:nya)?|matkul(?:nya)?|mata\s+kuliah(?:nya)?|judul(?:nya)?|catatan(?:nya)?|link(?:nya)?|pengumpulan(?:nya)?)(?:\s*[:=]\s*|\s+|$)([\s\S]*)$/i.exec(body);
  if (!field || (!cue && !/nya$/i.test(field[1]) && !/^jadi\b/i.test(field[2]))) return null;
  const marker = field[1].toLowerCase(), value = field[2].replace(/^jadi(?:\s+|$)/i, '');
  if (/deadline|tenggat|tanggal|jam/.test(marker)) {
    const deadline = /^jam/.test(marker) && !/^(?:jam|pukul)\b/i.test(value) ? 'jam ' + value : value;
    return { text: 'deadline ' + normalizeHourWords(deadline) };
  }
  const key = /matkul|mata\s+kuliah/.test(marker) ? 'matkul' : /judul/.test(marker) ? 'judul'
    : /catatan/.test(marker) ? 'catatan' : 'link';
  return { text: key + ': ' + JSON.stringify(value) };
}

// "jam 21 malam" and "jam 15 sore" are 24-hour times with a matching period.
function periodFits(hour, period) {
  return (period === 'siang' && hour <= 15) || (period === 'sore' && hour >= 14 && hour <= 18)
    || (period === 'malam' && hour >= 18);
}

function deadlineParts(value, reference) {
  const spoken = normalizeHourWords(cleanField(value)).toLowerCase();
  if (/\bminggu\s+depan\b/.test(spoken.replace(/\b(?:senin|selasa|rabu|kamis|jumat|jum['’`]?\s?at|sabtu|minggu)\s+minggu\s+depan\b/g, ' '))) {
    return { date: null, weekday: null, time: null, errors: ['Minggu depan hari apa? Sebut harinya, misalnya "senin minggu depan jam 21:00".'] };
  }
  // Year-less dates and "senin depan" become concrete WIB dates; the preview
  // shows the resolved date and still needs Konfirmasi before anything is saved.
  const text = completeDates(spoken, reference ?? Date.now());
  const result = {}, errors = [];
  const dateChoices = text.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{1,2}\s+[a-z]+\s+\d{4}|hari\s+ini|(?:hr|hri)\s*ini|besok|bsk|bsok|besuk|lusa|senin|selasa|rabu|kamis|jumat|sabtu|minggu)\b/g) || [];
  const timeChoices = text.match(/\b(?:jam|pukul)\s*\d{1,2}(?:[.:]\d{2})?\s*(?:pagi|siang|sore|malam|wib)?\b|\b\d{1,2}[.:]\d{2}\s*(?:pagi|siang|sore|malam|wib)?\b/g) || [];
  if (/\b(?:bukan|jangan|tidak|atau)\b/.test(text) || dateChoices.length > 1 || timeChoices.length > 1) {
    return { date: null, weekday: null, time: null, errors: ['Pilih satu tanggal dan jam deadline yang pasti, bukan penolakan atau beberapa alternatif.'] };
  }
  const numeric = /\b(\d{4}-\d{2}-\d{2})\b/.exec(text);
  const local = /\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})\b/.exec(text);
  const months = ['januari', 'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus', 'september', 'oktober', 'november', 'desember'];
  const named = /\b(\d{1,2})\s+([a-z]+)\s+(\d{4})\b/.exec(text);
  const monthIndex = named ? months.findIndex((name) => name === named[2] || name.slice(0, 3) === named[2]) : -1;
  let date = numeric?.[1] || (local ? `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}` : null);
  if (named && monthIndex >= 0) date = `${named[3]}-${String(monthIndex + 1).padStart(2, '0')}-${named[1].padStart(2, '0')}`;
  if (date) {
    try { result.date = parseDate(date).format('YYYY-MM-DD'); result.weekday = null; }
    catch { result.date = null; result.weekday = null; errors.push('Tanggal deadline tidak valid.'); }
  } else if (/\bhari ini\b|\b(?:hr|hri)\s*ini\b/i.test(text) || /\b(besok|bsk|besuk|lusa)\b/.test(text)) {
    const offset = /\blusa\b/.test(text) ? 2 : /\b(besok|bsk|besuk)\b/.test(text) ? 1 : 0;
    result.date = jakartaNow(reference).add(offset, 'days').format('YYYY-MM-DD'); result.weekday = null;
  } else {
    const day = DAY_NAMES_ID.findIndex((name) => new RegExp('\\b' + name.toLowerCase() + '\\b').test(text));
    if (day >= 0) { result.weekday = day; result.date = null; }
  }
  if (!Object.hasOwn(result, 'date') && !Object.hasOwn(result, 'weekday')
    && (named || /\b(?:tanggal|akhir|semester|nanti|secepatnya)\b/.test(text)
      || months.some((name) => new RegExp('\\b(?:' + name + '|' + name.slice(0, 3) + ')\\b').test(text)))) {
    result.date = null; result.weekday = null;
    errors.push('Tanggal belum jelas. Sebut tanggal dan tahun atau hari relatif yang pasti.');
  }
  const time = /\b(?:jam|pukul)\s*(\d{1,2})(?:[.:](\d{2}))?\s*(pagi|siang|sore|malam|wib)?\b/.exec(text)
    || /\b(\d{1,2})[.:](\d{2})\s*(pagi|siang|sore|malam|wib)?\b/.exec(text);
  if (time) {
    let hour = Number(time[1]); const minute = Number(time[2] || 0), period = time[3];
    if (hour === 12 && period === 'malam') { result.date = null; result.weekday = null; result.time = null; errors.push('Jam 12 malam ambigu. Tulis 00:00 beserta tanggalnya.'); }
    else if (hour > 23 || minute > 59 || (period && period !== 'wib' && (hour === 0 || (hour > 12 && !periodFits(hour, period))))) { result.time = null; errors.push('Jam deadline tidak valid. Gunakan 00:00 sampai 23:59 WIB.'); }
    else {
      if (hour < 12 && ['siang', 'sore', 'malam'].includes(period)) hour += 12;
      if (hour === 12 && period === 'pagi') hour = 0;
      result.time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    }
  }
  return { ...result, errors };
}

function parseWrite(action, text, previous = {}, reference = new Date(), answerField) {
  const extracted = fields(text), data = { ...previous }, errors = [];
  if ([text, ...Object.values(extracted)].some((value) => /[|\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))) {
    return { data, errors: ['Jangan gunakan pemisah | atau karakter kontrol dalam chat bebas. Gunakan perintah berformat jika diperlukan.'] };
  }
  for (const key of ['course', 'title', 'submission', 'notes']) if (extracted[key] !== undefined) data[key] = cleanField(extracted[key]);
  if (action === 'task-add' && !Object.hasOwn(previous, 'daily')) data.daily = /\b(?:tugas|laporan)\s+harian\b/i.test(text);
  if (action === 'task-add' && !previous.title && extracted.title === undefined) {
    // "catat PR Kalkulus" keeps the assignment noun as part of the title.
    const front = extracted.front.replace(new RegExp(`^(?:(?:tolong|mohon|bisa|bisakah|dong|vclass|aku|saya|mau|ingin|bantu|jangan\\s+lupa)\\s+)*(?:catat(?:kan)?|catet(?:in)?|tulis|input|tambah(?:kan|in)?|masuk(?:kan|in)?|simpan(?:kan)?|buat(?:kan)?)\\s+(?:(?:tugas(?:\\s+baru)?|laporan)(?:\\s+harian)?\\s*|(?=(?:${TASK_NOUNS})\\b))`, 'i'), '');
    if (front !== extracted.front) data.title = cleanField(front);
  }
  if (action.startsWith('pj-') && extracted.course === undefined && !previous.course) {
    const match = /\b(?:pj|penanggung\s*jawab)\b\s*(?:(?:untuk|matkul|mata\s+kuliah)\s+)?([\s\S]*)/i.exec(text);
    if (match) data.course = cleanField(match[1].replace(/@\d+/g, '').replace(/^sebagai\s*/i, ''));
  }
  let deadline = extracted.deadline;
  if (answerField && !Object.keys(extracted).some((key) => key !== 'front')) {
    const answer = cleanField(text.replace(/@\d+/g, ''));
    if (!/^(?:ya|iya|oke|ok|siap|konfirmasi|simpan|batal)$/i.test(answer)) {
      if (['title', 'course', 'submission', 'notes'].includes(answerField)) data[answerField] = answer;
      if (['date', 'time'].includes(answerField)) deadline = answer;
    }
  }
  if (deadline !== undefined) {
    data.unbounded = Boolean(data.daily && /^(?:tanpa\s+batas|sampai\s+selesai|-)$/i.test(cleanField(deadline)));
    if (data.unbounded) { data.date = null; data.time = null; data.weekday = null; }
    else {
      const parsed = deadlineParts(deadline, reference); errors.push(...parsed.errors);
      if (!['date', 'weekday', 'time'].some((key) => Object.hasOwn(parsed, key))) {
        parsed.date = null; parsed.weekday = null; parsed.time = null;
        errors.push('Tanggal/jam deadline belum dipahami. Sebut tanggal yang pasti dan jam WIB.');
      }
      for (const key of ['date', 'time', 'weekday']) if (Object.hasOwn(parsed, key)) data[key] = parsed[key];
      if (Object.hasOwn(parsed, 'date') || Object.hasOwn(parsed, 'weekday')) data.deadlineReference = reference;
    }
  }
  for (const key of ['title', 'course']) if (data[key] && /^(?:[.\s]+|<.*>|\[.*\])$/.test(data[key])) data[key] = '';
  return { data, errors };
}

function resolveDeadline(data, reference) {
  if (data.daily && data.unbounded) return '';
  let date = data.date;
  if (data.weekday !== null && data.weekday !== undefined && data.time) {
    const now = jakartaNow(data.deadlineReference ?? reference);
    let candidate = now.clone().startOf('day').add((data.weekday - now.day() + 7) % 7, 'days');
    const [hour, minute] = data.time.split(':').map(Number);
    candidate.hour(hour).minute(minute);
    if (!candidate.isAfter(now)) candidate.add(7, 'days');
    date = candidate.format('YYYY-MM-DD');
  }
  if (!date || !data.time) return null;
  return parseDeadline(`${date} ${data.time}`).format('YYYY-MM-DD HH:mm');
}

module.exports = { contextOf, directMentions, botIdentities, mentionRequest, classify, parseCorrection, parseWrite, resolveDeadline };
