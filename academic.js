const { isDeepStrictEqual } = require('node:util');
const defaultDb = require('./database/dbManager');
const { PAGE_BREAK, splitText, sendText } = require('./storage/textMessages');
const { plainText, codeBlock } = require('./storage/chatPresentation');
const { TASK_FORMAT, DAILY_FORMAT, PRACTICUM_FORMAT, taskGuide, practicumGuide } = require('./storage/taskFormats');
const { findParticipant, isAdmin: participantIsAdmin } = require('./identity');
const { memberGroups } = require('./storage/groupChoices');
const { resolveCourse, validateCourseAliases } = require('./storage/courseAliases');
const { handleEvaluationCommand } = require('./storage/evaluationCommands');
const {
  DAY_NAMES_ID: DAYS, jakartaNow, parseDeadline: readDeadline, parseDate, scheduleOccurrence
} = require('./storage/academicTime');

const GROUP_ID = /^\d+(?:-\d+)?@g\.us$/;
const ALIASES = {
  tambahtugas: 'tugas-add', selesaitugas: 'tugas-done', hapustugas: 'tugas-del',
  tugasadd: 'tugas-add', tugasharian: 'tugas-add', praktikumadd: 'praktikum-add',
  listpraktikum: 'praktikum', tambahpraktikum: 'praktikum-add', digest: 'rekap', help: 'menu', dashboard: 'menu', start: 'menu'
};
const COMMANDS = new Set([
  'tugas', 'tugas-add', 'tugas-edit', 'tugas-done', 'tugas-del', 'praktikum',
  'praktikum-add', 'praktikum-edit', 'praktikum-del', 'praktikum-skip',
  'praktikum-on', 'praktikum-off', 'jadwal', 'rekap', 'pj', 'pj-add', 'pj-del', 'menu',
  'akses', 'onlypj', 'onlyadmin', 'pengumuman', 'alias', 'alias-add', 'alias-del', 'evaluasi', 'salah'
]);
const USAGE = {
  tugasadd: [TASK_FORMAT], tugasharian: [DAILY_FORMAT], praktikumadd: [PRACTICUM_FORMAT],
  tugas: ['.tugas [hariini|besok|tanggal YYYY-MM-DD|deadline YYYY-MM-DD|deadline-hariini|dekat|mingguini|harian|terlambat|semua|arsip|cari <nama tugas>|ID]', '.tugas cari ERD'],
  'tugas-add': ['.tugas-add <tipe> | <Matkul> | <Judul> | <Deadline atau -> | [Link] | [Catatan]', '.tugas-add reguler | Basis Data | ERD | 2026-10-25 23:59 | https://vclass.co.id | PDF'],
  'tugas-edit': ['.tugas-edit <ID> | <kolom> | <Nilai>', '.tugas-edit T1 | deadline | 2026-10-26 23:59'],
  'tugas-done': ['.tugas-done <ID>', '.tugas-done T1'],
  'tugas-del': ['.tugas-del <ID>', '.tugas-del T1'],
  praktikum: ['.praktikum [ID]', '.praktikum P1'],
  'praktikum-add': ['.praktikum-add <Hari> | <HH:mm-HH:mm> | <Matkul> | <Ruang> | [Catatan]', '.praktikum-add Senin | 08:00-10:00 | Jaringan | Lab 2 | Bawa modul'],
  'praktikum-edit': ['.praktikum-edit <ID> | <kolom> | <Nilai>', '.praktikum-edit P1 | jam | 09:00-11:00'],
  'praktikum-del': ['.praktikum-del <ID>', '.praktikum-del P1'],
  'praktikum-skip': ['.praktikum-skip <ID> [YYYY-MM-DD]', '.praktikum-skip P1 2026-10-26'],
  'praktikum-on': ['.praktikum-on <ID>', '.praktikum-on P1'],
  'praktikum-off': ['.praktikum-off <ID>', '.praktikum-off P1'],
  jadwal: ['.jadwal [hariini|besok|YYYY-MM-DD]', '.jadwal 2026-10-26'], rekap: ['.rekap [YYYY-MM-DD]', '.rekap 2026-10-26'],
  pj: ['.pj [list]', '.pj list'],
  akses: ['.akses [status|standar]', '.akses'],
  onlypj: ['.onlypj', '.onlypj'],
  onlyadmin: ['.onlyadmin', '.onlyadmin'],
  pengumuman: ['.pengumuman [status|daftar|set <ID grup tujuan>|reset]', '.pengumuman daftar'],
  'pj-add': ['.pj-add <Matkul> | <@tag anggota>', '.pj-add Basis Data | @628123456789'],
  'pj-del': ['.pj-del <Matkul> | <@tag anggota>', '.pj-del Basis Data | @628123456789'],
  alias: ['.alias [list]', '.alias'],
  'alias-add': ['.alias-add <singkatan> | <nama matkul lengkap>', '.alias-add BD | Basis Data'],
  'alias-del': ['.alias-del <singkatan>', '.alias-del BD'],
  evaluasi: ['.evaluasi [daftar|ekspor|label <id> | <intent>]', '.evaluasi'],
  salah: ['.salah <maksud yang benar>', '.salah ingin mencari tugas, bukan menambah'],
  menu: ['.menu [tugas|praktikum|admin|owner|semua]', '.menu tugas'],
  ping: ['.ping'],
  calc: ['.calc <ekspresi angka>'],
  owner: ['.owner'],
  id: ['.id'],
  kick: ['.kick <@tag anggota>'],
  promote: ['.promote <@tag anggota>'],
  demote: ['.demote <@tag anggota>'],
  tagall: ['.tagall <pesan>'],
  hidetag: ['.hidetag <pesan>'],
  antilink: ['.antilink <on|off|status>'],
  antipromosi: ['.antipromosi <on|off|status>'],
  listgc: ['.listgc'],
  join: ['.join <link undangan>'],
  leave: ['.leave'],
  bc: ['.bc <pesan> [notag]'],
  autoread: ['.autoread <on|off>']
};

function chatError(message, kind = 'input') {
  return Object.assign(new Error(message), { chatKind: kind });
}


function normalizeJid(jid) {
  return String(jid || '').replace(/:\d+(?=@)/, '').replace(/@c\.us$/, '@s.whatsapp.net');
}

function participantJids(participant) {
  return [...new Set([participant.id, participant.jid, participant.lid, participant.phoneNumber]
    .filter(Boolean).map(normalizeJid))];
}

function courseKey(course) {
  return String(course).trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID');
}

function required(value, label) {
  if (!value || value === '-') throw chatError(`${label} wajib diisi, bukan '-'.`);
  return value;
}

function optional(value = '') {
  return value === '-' ? '' : value;
}

function partsOf(payload, min, max) {
  const parts = payload.split('|').map((part) => part.trim());
  if (parts.length < min || parts.length > max || parts.some((part) => !part)) {
    throw chatError('Jumlah kolom tidak sesuai. Pisahkan kolom dengan | dan gunakan - untuk melewati kolom opsional.');
  }
  return parts;
}

function parseDeadline(value, isRequired) {
  let parsed;
  try { parsed = readDeadline(optional(value)); }
  catch (error) { throw chatError(error.message); }
  if (!parsed && isRequired) throw chatError('Deadline wajib diisi: YYYY-MM-DD HH:mm WIB.');
  return parsed ? parsed.format('YYYY-MM-DD HH:mm [WIB]') : '';
}

function parseReadDate(value) {
  try { return parseDate(value); }
  catch (error) { throw chatError(`${error.message} Gunakan tanggal nyata dengan format YYYY-MM-DD (WIB).`); }
}

function parseReadRange(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || typeof value.start !== 'string' || typeof value.end !== 'string') {
    throw chatError('Rentang wajib berisi tanggal awal dan akhir YYYY-MM-DD (WIB).');
  }
  const start = parseReadDate(value.start);
  const end = parseReadDate(value.end);
  const days = end.diff(start, 'days') + 1;
  if (days < 1 || days > 31) throw chatError('Rentang tanggal harus berurutan dan mencakup 1–31 hari (WIB).');
  return { start: start.format('YYYY-MM-DD'), end: end.format('YYYY-MM-DD') };
}

function taskInRange(task, range) {
  const deadline = readDeadline(task.deadline)?.format('YYYY-MM-DD');
  return task.type === 'harian' ? !deadline || deadline >= range.start
    : Boolean(deadline && deadline >= range.start && deadline <= range.end);
}

function scheduleOccurrences(schedules, range) {
  const occurrences = [];
  for (const date = parseReadDate(range.start); date.format('YYYY-MM-DD') <= range.end; date.add(1, 'day')) {
    for (const schedule of schedules) {
      if (schedule.active !== false && schedule.day === DAYS[date.day()]) {
        occurrences.push({ schedule, date: date.format('YYYY-MM-DD') });
      }
    }
  }
  return occurrences;
}

function rangeDescription(range, now) {
  return `Rentang: ${range.start} sampai ${range.end} WIB (inklusif${range.start <= now.format('YYYY-MM-DD') && range.end >= now.format('YYYY-MM-DD') ? '; termasuk hari ini' : ''}).`;
}

function compactLabel(value) {
  const text = plainText(value).replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${Array.from(text).slice(0, 79).join('')}…` : text;
}

function parseLink(value) {
  const text = optional(value);
  if (!text) return '';
  const errorMessage = 'Link harus URL http://, https://, atau mailto: dengan alamat email yang valid. Gunakan - untuk dikosongkan.';
  let valid = false;
  try {
    const parsed = new URL(text);
    if (parsed.protocol === 'mailto:' && !parsed.host && !parsed.hash) {
      const recipients = decodeURIComponent(parsed.pathname).split(',');
      valid = recipients.every((email) => /^[^\s@<>,:;/?#]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email));
    } else {
      valid = ['http:', 'https:'].includes(parsed.protocol) && Boolean(parsed.hostname);
    }
  } catch {
    throw chatError(errorMessage);
  }
  if (!valid || /[\s\u0000-\u001f\u007f]/.test(text)) throw chatError(errorMessage);
  return text;
}

function parseTimeRange(value) {
  const match = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/.exec(value);
  if (!match || !match.slice(1).every((time) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) || match[2] <= match[1]) {
    throw chatError('Jam wajib HH:mm-HH:mm; selesai harus setelah mulai pada hari yang sama (WIB).');
  }
  return { startTime: match[1], endTime: match[2] };
}

function parseTask(payload) {
  const [type, matkul, judul, deadline, link = '', catatan = ''] = partsOf(payload, 4, 6);
  if (!['reguler', 'harian'].includes(type.toLowerCase())) throw chatError('Tipe wajib reguler atau harian.');
  const normalizedType = type.toLowerCase();
  return {
    type: normalizedType, matkul: required(matkul, 'Mata kuliah'), judul: required(judul, 'Judul'),
    deadline: parseDeadline(deadline, normalizedType === 'reguler'), link: parseLink(link), catatan: optional(catatan)
  };
}

function parseFriendlyTask(payload, daily) {
  const [judul, second, third, link = '', catatan = ''] = partsOf(payload, 3, 5);
  return {
    type: daily ? 'harian' : 'reguler',
    judul: required(judul, 'Nama tugas'),
    matkul: required(daily ? second : third, 'Mata kuliah'),
    deadline: parseDeadline(daily ? third : second, !daily),
    link: parseLink(link), catatan: optional(catatan)
  };
}

function parseSchedule(payload, db) {
  const [day, time, matkul, room, catatan = ''] = partsOf(payload, 4, 5);
  const normalizedDay = db.normalizeDay(day);
  if (!normalizedDay) throw chatError('Hari harus Senin, Selasa, Rabu, Kamis, Jumat, Sabtu, atau Minggu.');
  return {
    day: normalizedDay, ...parseTimeRange(time), matkul: required(matkul, 'Mata kuliah'),
    room: required(room, 'Ruang'), catatan: optional(catatan)
  };
}

function parseTaskPatch(field, value, task) {
  switch (field.toLowerCase()) {
    case 'tipe':
      if (!['reguler', 'harian'].includes(value.toLowerCase())) throw chatError('Tipe wajib reguler atau harian.');
      if (value.toLowerCase() === 'reguler') parseDeadline(task.deadline, true);
      return { type: value.toLowerCase() };
    case 'matkul': return { matkul: required(value, 'Mata kuliah') };
    case 'judul': return { judul: required(value, 'Judul') };
    case 'deadline': return { deadline: parseDeadline(value, task.type === 'reguler') };
    case 'link': return { link: parseLink(value) };
    case 'catatan': return { catatan: optional(value) };
    default: throw chatError('Kolom tugas tidak dikenal. Pilih tipe, matkul, judul, deadline, link, atau catatan.');
  }
}

function parseSchedulePatch(field, value, db) {
  switch (field.toLowerCase()) {
    case 'hari': {
      const day = db.normalizeDay(value);
      if (!day) throw chatError('Hari tidak valid. Gunakan nama hari Indonesia.');
      return { day, skipUntil: null };
    }
    case 'jam': return parseTimeRange(value);
    case 'matkul': return { matkul: required(value, 'Mata kuliah') };
    case 'ruang': return { room: required(value, 'Ruang') };
    case 'catatan': return { catatan: optional(value) };
    default: throw chatError('Kolom praktikum tidak dikenal. Pilih hari, jam, matkul, ruang, atau catatan.');
  }
}

function clockValue(now) {
  return jakartaNow(typeof now === 'function' ? now() : (now === undefined ? new Date() : now));
}

function isOverdue(task, now) {
  const deadline = readDeadline(task.deadline);
  return Boolean(deadline && !deadline.isAfter(now));
}

function displayDate(value, withTime = false) {
  const parsed = withTime ? readDeadline(value) : parseDate(value);
  return parsed.format(withTime ? 'DD MMM YYYY HH:mm [WIB]' : 'DD MMM YYYY [WIB]');
}

function taskOrder(first, second) {
  return (first.deadline || '\uffff').localeCompare(second.deadline || '\uffff') || Number(first.id.slice(1)) - Number(second.id.slice(1));
}

function scheduleOrder(first, second) {
  const weekday = (schedule) => (DAYS.indexOf(schedule.day) + 6) % 7;
  return weekday(first) - weekday(second) || first.startTime.localeCompare(second.startTime) || Number(first.id.slice(1)) - Number(second.id.slice(1));
}

function taskText(task, now) {
  const status = task.status === 'done' ? 'ARSIP / SELESAI' : (isOverdue(task, now) ? 'TERLAMBAT' : 'AKTIF');
  const deadline = task.deadline
    ? displayDate(task.deadline, true)
    : task.type === 'harian' ? 'Tanpa batas akhir' : 'Belum diisi; perlu diperbarui';
  return [
    `*[${task.id}] ${plainText(task.matkul)}*`,
    plainText(task.judul),
    `${task.type === 'harian' ? 'Batas akhir rutin' : 'Deadline'}: ${deadline}`,
    `Status: ${status} · ${task.type === 'harian' ? 'Harian' : 'Reguler'}`,
    ...(task.catatan ? [`Catatan: ${plainText(task.catatan)}`] : []),
    ...(task.link ? ['', 'Pengumpulan:', plainText(task.link)] : [])
  ].join('\n');
}

function scheduleText(schedule, date, { occurrence = false, day: showDay = true } = {}) {
  const status = schedule.active === false ? 'NONAKTIF' : (date && schedule.skipUntil === date ? 'DILEWATI' : 'AKTIF');
  const day = occurrence && date ? parseDate(date).format('dddd, DD MMM YYYY') : schedule.day;
  return [
    `*[${schedule.id}] ${plainText(schedule.matkul)}*`,
    `${showDay ? `${day} · ` : ''}${schedule.startTime}–${schedule.endTime} WIB`,
    `Ruang: ${plainText(schedule.room)}`,
    `Status: ${status}`,
    ...(schedule.catatan ? [`Catatan: ${plainText(schedule.catatan)}`] : []),
    ...(schedule.skipUntil ? [`Libur satu pertemuan: ${displayDate(schedule.skipUntil)}`] : [])
  ].join('\n');
}

function commandBlock(text, multiline = false) {
  return codeBlock(text, { multiline });
}

function guideAction(title, command, description, format) {
  return [
    [`*${title}*`, description].filter(Boolean).join('\n'),
    codeBlock(format || command, { multiline: true })
  ].join('\n\n');
}

const COMMAND_DETAILS = {
  tugas: 'Pilih hariini untuk deadline reguler hari ini + rutin yang masih berjalan hari ini; besok untuk tanggal besok. tanggal YYYY-MM-DD membaca deadline reguler pada tanggal WIB pilihan ditambah rutin yang belum berakhir sebelum tanggal itu. deadline YYYY-MM-DD hanya deadline/batas akhir pada tanggal pilihan, tanpa rutin tanpa akhir. deadline-hariini hanya deadline/batas akhir yang jatuh hari ini. Semua filter tanggal hanya tugas belum selesai, termasuk deadline yang sudah terlambat. dekat = setelah sekarang sampai 7 hari ke depan (batas akhir termasuk). mingguini = deadline dalam pekan WIB Senin–Minggu, termasuk terlambat, ditambah rutin yang masih berjalan hari ini. harian hanya rutin belum selesai dan belum melewati batas akhir. Filter bawaan hanya belum selesai dan belum terlambat; semua mencakup terlambat, arsip hanya yang selesai. ID membuka rincian.',
  'tugas-add': 'Kolom: tipe reguler atau harian, matkul, judul, deadline, link opsional, catatan opsional. Deadline reguler wajib; deadline harian adalah batas akhir rutin dan boleh - untuk tanpa akhir. Link harus URL http/https atau mailto.',
  'tugas-edit': 'Kolom 1 ID tugas dari .tugas semua; kolom 2 pilih tipe, matkul, judul, deadline, link, atau catatan; kolom 3 nilai baru. Nilai - hanya untuk link, catatan, atau deadline harian. Mengganti matkul memerlukan hak atas matkul asal dan tujuan.',
  'tugas-done': 'Isi satu ID tugas dari .tugas semua. Mengarsipkan tugas atau menghentikan rutin untuk SELURUH GRUP, bukan laporan setor/selesai pribadi. Riwayat tetap tersedia di .tugas arsip.',
  'tugas-del': 'Isi satu ID tugas. Menghapus data tugas secara permanen dari grup, termasuk riwayatnya. Gunakan .tugas-done jika ingin menyimpan arsip.',
  praktikum: 'Tanpa ID menampilkan jadwal mingguan termasuk yang nonaktif; isi satu ID praktikum untuk rinciannya.',
  'praktikum-add': 'Kolom: hari Indonesia, rentang jam HH:mm-HH:mm (selesai setelah mulai pada hari yang sama), matkul, ruang, catatan opsional. Jadwal berulang setiap minggu.',
  'praktikum-edit': 'Kolom 1 ID dari .praktikum; kolom 2 pilih hari, jam, matkul, ruang, atau catatan; kolom 3 nilai baru. Jam: HH:mm-HH:mm, selesai setelah mulai pada hari yang sama. Nilai - hanya untuk catatan. Mengganti hari menghapus tanggal skip lama; mengganti matkul memerlukan hak atas asal dan tujuan.',
  'praktikum-skip': 'Isi ID praktikum dan tanggal opsional YYYY-MM-DD. Tanpa tanggal memilih pertemuan berikutnya yang belum dimulai. Tanggal harus sesuai hari jadwal dan belum dimulai; jadwal harus aktif. Hanya SATU pertemuan dilewati, bukan libur sampai tanggal tersebut; minggu berikutnya normal.',
  'praktikum-on': 'Isi satu ID praktikum. Mengaktifkan kembali jadwal mingguan dan pengingat; tanggal skip yang tersimpan tetap berlaku.',
  'praktikum-off': 'Isi satu ID praktikum. Menghentikan jadwal mingguan dan pengingat sampai diaktifkan kembali dengan .praktikum-on; data tidak dihapus.',
  'praktikum-del': 'Isi satu ID praktikum. Menghapus jadwal mingguan secara permanen dari grup beserta pengingatnya.',
  jadwal: 'Pilih hariini (bawaan), besok, atau tanggal nyata YYYY-MM-DD berdasarkan WIB. Hanya jadwal aktif pada tanggal pilihan; pertemuan yang diliburkan tetap terlihat dengan status DILEWATI hanya pada tanggal skip tersebut, minggu berikutnya normal.',
  rekap: 'Tanpa argumen membaca seluruh tugas belum selesai termasuk terlambat dan praktikum aktif hari ini dengan rincian lengkap. Isi YYYY-MM-DD untuk rekap ringkas tanggal tersebut: jumlah total, maksimal 5 tugas dan 5 pertemuan, tanpa link/catatan; gunakan ID untuk rincian. Lewat mention, minta misalnya "rekap 3 hari ke depan" atau "tugas dan praktikum minggu depan": rentang 1–31 hari inklusif WIB, termasuk hari ini untuk N hari ke depan. Rutin masuk jika belum berakhir sebelum awal rentang; pertemuan libur tetap ditandai DILEWATI.',
  pj: 'Membaca daftar penanggung jawab per mata kuliah. Kelola PJ memakai .pj-add untuk menetapkan dan .pj-del untuk mencabut.',
  'pj-add': 'Kolom 1 Matkul: nama mata kuliah (tidak membedakan huruf besar/kecil). Kolom 2 @tag anggota: tepat satu anggota grup yang masih bergabung, bukan nama bebas. Menetapkan PJ hanya untuk matkul tersebut, bukan menjadikannya admin grup.',
  'pj-del': 'Kolom 1 Matkul: mata kuliah penugasan PJ. Kolom 2 @tag anggota: tepat satu anggota grup yang masih bergabung dan sudah menjadi PJ matkul tersebut. Mencabut penugasan itu saja; data tugas/praktikum tidak dihapus.',
  alias: 'Daftar singkatan matkul yang disetel di grup ini. Semua anggota boleh membaca; alias tidak ditebak otomatis dan tidak mengubah nama tugas.',
  'alias-add': 'Kolom 1 singkatan, misalnya BD; kolom 2 nama matkul lengkap, misalnya Basis Data. Berlaku hanya di grup ini. Alias harus unik, bukan nama matkul yang sudah dipakai, dan tidak boleh menunjuk alias lain. Untuk mengganti, hapus alias lama lalu tambahkan ulang dengan izin matkul terkait.',
  'alias-del': 'Isi satu singkatan dari .alias. Hanya menghapus pemetaan singkatan; tidak mengubah atau menghapus tugas/praktikum/PJ. Memerlukan izin pengelolaan matkul yang dirujuk alias.',
  akses: 'status atau tanpa argumen membaca mode. standar mengembalikan admin + PJ; hanya admin grup atau owner boleh mengganti mode.',
  onlypj: 'Tanpa argumen. Hanya admin grup atau owner boleh mengaktifkan. Sesudah aktif, admin yang bukan PJ ditolak untuk perubahan akademik; owner tetap boleh.',
  onlyadmin: 'Tanpa argumen. Hanya admin grup atau owner boleh mengaktifkan. Sesudah aktif, PJ yang bukan admin ditolak untuk perubahan akademik; owner tetap boleh.',
  pengumuman: 'status membaca tujuan. daftar mencari ID grup yang boleh diatur. set <ID grup tujuan> mengarahkan pengumuman otomatis berikutnya; reset kembali ke grup asal. Pengatur harus admin di asal dan tujuan atau owner. Bot wajib mengikuti tujuan dan wajib admin jika tujuan hanya mengizinkan admin mengirim. Data dan balasan perintah tidak berpindah; pesan lama tidak dikirim ulang.',
  evaluasi: 'Melihat status evaluasi asisten bot. Tinjauan sampel dan ekspor hanya tersedia melalui DM owner dengan ID grup: .evaluasi daftar | <groupId>.',
  salah: 'Melaporkan respons bot yang salah dipahami: .salah <maksud yang benar>.',
  menu: 'Pilih kategori tugas, praktikum, admin (termasuk kelola PJ), owner, atau semua untuk panduan lengkap.',
  ping: 'Tanpa argumen. Memeriksa respons bot dan informasi proses.',
  calc: 'Isi ekspresi angka dengan operator + - * / dan tanda kurung. Maksimal 120 karakter; bukan perintah untuk menjalankan kode.',
  owner: 'Tanpa argumen. Menampilkan kontak owner bot.',
  id: 'Tanpa argumen. Menampilkan ID grup tempat perintah dikirim.',
  kick: 'Tag satu anggota atau balas pesan target lalu ketik .kick. Mengeluarkan anggota nonadmin dari grup; bot harus admin.',
  promote: 'Tag satu anggota atau balas pesan target lalu ketik .promote. Memberikan hak admin grup; bot harus admin.',
  demote: 'Tag satu anggota atau balas pesan target lalu ketik .demote. Mencabut hak admin grup; bot harus admin.',
  tagall: 'Isi pesan pengumuman. Menyebut seluruh anggota grup dengan daftar mention yang terlihat.',
  hidetag: 'Isi pesan pengumuman. Menyebut seluruh anggota grup tanpa daftar mention yang terlihat. Alias: .ht.',
  antilink: 'Pilih on untuk mengaktifkan, off untuk mematikan, status untuk melihat pengaturan filter tautan grup. Penghapusan pesan memerlukan bot sebagai admin.',
  antipromosi: 'Pilih on untuk mengaktifkan, off untuk mematikan, status untuk melihat pengaturan filter promosi grup. Penghapusan pesan memerlukan bot sebagai admin.',
  listgc: 'Tanpa argumen. Menampilkan grup yang bot ikuti beserta ID dan jumlah anggotanya.',
  join: 'Isi tautan undangan WhatsApp grup yang valid agar bot bergabung.',
  leave: 'Tanpa argumen. Bot keluar dari grup tempat perintah dikirim. Data akademik tetap disimpan; pengingat berhenti selama bot tidak berada di grup.',
  bc: 'Isi teks broadcast atau balas teks/gambar yang akan disiarkan. Dikirim ke SEMUA grup bot, secara bawaan menyebut seluruh anggota. Tambahkan notag paling akhir untuk tanpa mention. Alias: .broadcast.',
  autoread: 'Pilih on atau off. Tanda baca otomatis hanya berlaku untuk grup dan DM owner; kembali nonaktif saat bot restart.'
};
const GROUP_COMMANDS = new Set(['id', 'kick', 'promote', 'demote', 'tagall', 'hidetag', 'antilink', 'antipromosi', 'leave']);
const OWNER_COMMANDS = new Set(['listgc', 'join', 'leave', 'bc', 'autoread']);
const PJ_COMMANDS = new Set(['pj-add', 'pj-del']);
const ACADEMIC_WRITES = new Set(['tugas-add', 'tugas-edit', 'tugas-done', 'tugas-del', 'praktikum-add', 'praktikum-edit', 'praktikum-skip', 'praktikum-on', 'praktikum-off', 'praktikum-del', 'alias-add', 'alias-del']);

function commandGuide(command, { group } = {}) {
  const key = String(command || '').replace(/^\./, '').toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(USAGE, key)) throw new Error(`Panduan perintah tidak dikenal: ${key}`);
  if (key === 'tugasadd' || key === 'tugasharian') return taskGuide({ daily: key === 'tugasharian', group });
  if (key === 'praktikumadd') return practicumGuide({ group });
  const academic = COMMANDS.has(key) && key !== 'menu';
  const format = `${USAGE[key][0]}${academic && group ? ` | ${group}` : ''}`;
  const access = PJ_COMMANDS.has(key)
    ? 'Hanya admin grup sebenarnya atau owner bot; PJ saja tidak boleh menetapkan/mencabut PJ.'
    : ACADEMIC_WRITES.has(key)
      ? 'Hak ubah mengikuti .akses grup: standar = admin + PJ matkul terkait, onlypj = PJ matkul terkait, onlyadmin = admin. Owner bot tetap boleh.'
      : OWNER_COMMANDS.has(key)
        ? 'Hanya owner bot.'
        : GROUP_COMMANDS.has(key) && key !== 'id'
          ? 'Hanya admin grup atau owner bot.'
          : academic ? 'Semua anggota dapat membaca di grup; pengaturan yang mengubah data memerlukan hak yang dijelaskan di atas.' : '';
  return [
    `*Panduan .${key}*`,
    COMMAND_DETAILS[key],
    access,
    academic ? 'Tanggal YYYY-MM-DD dan jam HH:mm memakai Asia/Jakarta (WIB). Data terpisah per grup.' : '',
    academic && group ? 'Di DM hanya owner bot; ID grup tujuan wajib menjadi kolom terakhir.' : '',
    GROUP_COMMANDS.has(key) ? 'Jalankan langsung di grup tujuan, bukan dengan selector grup lewat DM.' : '',
    'Ketik perintah sesuai format di bawah; ganti <...> dengan nilai wajib dan [...] dengan nilai opsional. Pisahkan kolom dengan | jika tercantum.',
    `Format:\n${commandBlock(format, true)}`
  ].filter(Boolean).join('\n\n');
}

const GUIDE_COMMON = [
  '*VCLASS · Format dan akses*',
  '<...> wajib. [...] opsional. Isi - untuk melewati kolom opsional.',
  'Pisahkan kolom dengan |. Contoh panjang boleh disalin utuh, termasuk baris barunya.',
  'Tanggal: YYYY-MM-DD HH:mm. Semua waktu memakai Asia/Jakarta (WIB).',
  '*Di grup*',
  'Semua anggota dapat membaca. Mode .akses menentukan siapa yang boleh mengubah tugas/praktikum: standar = admin + PJ, onlypj = PJ matkul terkait, onlyadmin = admin grup. Owner bot tetap dapat mengelola semua matkul.',
  'Mengganti matkul membutuhkan hak atas matkul asal dan tujuan.',
  'Perintah hanya mengakses data grup tempat dikirim, bukan grup lain.',
  '*Di DM*',
  'Hanya owner. Tambahkan | <groupId> sebagai kolom terakhir pada perintah akademik. Panduan .menu tidak memerlukan ID grup.',
  'Contoh:\n' + commandBlock('.tugas semua | 120363000000000@g.us', true)
].join('\n\n');

const GUIDES = {
  tugas: [
    '*VCLASS · Tugas*',
    'Pilih tindakan, lalu baca format dan penjelasan kolom yang perlu diisi.',
    guideAction('Lihat tugas aktif', '.tugas', 'Belum selesai dan belum terlambat, termasuk harian tanpa batas akhir.'),
    guideAction('Tugas hari ini atau besok', '.tugas hariini', 'Deadline reguler pada tanggal pilihan WIB, termasuk terlambat pada hari itu, ditambah rutin yang masih berjalan pada tanggal tersebut. Untuk besok gunakan .tugas besok.'),
    guideAction('Deadline atau batas akhir hari ini', '.tugas deadline-hariini', 'Hanya tugas dengan deadline/batas akhir pada tanggal hari ini; bukan rutin tanpa akhir atau yang berakhir setelah hari ini.'),
    guideAction('Tugas pada tanggal tertentu', '.tugas tanggal YYYY-MM-DD', 'Deadline reguler pada tanggal WIB pilihan ditambah rutin yang belum berakhir sebelum tanggal itu. Hanya tugas belum selesai, termasuk deadline yang sudah terlambat.'),
    guideAction('Deadline pada tanggal tertentu', '.tugas deadline YYYY-MM-DD', 'Hanya deadline/batas akhir yang jatuh pada tanggal WIB pilihan. Tidak mencakup rutin tanpa akhir atau yang berakhir pada tanggal lain. Hanya tugas belum selesai.'),
    guideAction('Deadline 7 hari ke depan', '.tugas dekat', 'Belum selesai, bertanggal, setelah sekarang sampai tepat 7 hari ke depan (termasuk batas akhir). Tidak mencakup terlambat atau tanpa tanggal.'),
    guideAction('Tugas pekan ini', '.tugas mingguini', 'Deadline/batas akhir pada pekan WIB Senin–Minggu, termasuk yang sudah terlambat pada pekan itu, ditambah rutin yang masih berjalan hari ini.'),
    'Lewat mention: "tugas 3 hari ke depan" atau "tugas minggu depan". Rentang 1–31 hari inklusif WIB; N hari ke depan mencakup hari ini. Deadline reguler harus dalam rentang; rutin masuk jika tidak berakhir sebelum awal rentang. Nama matkul dan pencarian judul tetap menyaring hasil.',
    guideAction('Lihat yang terlambat', '.tugas terlambat', 'Tugas belum selesai yang melewati deadline atau batas akhir rutin.'),
    guideAction('Lihat semua yang belum selesai', '.tugas semua', 'Termasuk tugas yang terlambat.'),
    guideAction('Lihat arsip', '.tugas arsip', 'Tugas dan rutin yang sudah dihentikan untuk seluruh grup.'),
    guideAction('Lihat satu tugas', '.tugas T1', 'Gunakan ID tugas, termasuk tugas di arsip.'),
    guideAction('Cari nama tugas', '.tugas cari <nama tugas>', 'Mencari potongan judul secara literal tanpa membedakan huruf besar/kecil atau spasi berulang. Hanya tugas belum selesai, termasuk yang terlambat. Untuk rincian lewat mention: @vclass deadline tugas ERD kapan? Jika beberapa hasil cocok, bot meminta pilihan nomor/ID.'),
    taskGuide(),
    taskGuide({ daily: true }),
    guideAction('Ubah satu kolom', USAGE['tugas-edit'][1], 'Kolom: tipe, matkul, judul, deadline, link, catatan. Nilai - hanya untuk link, catatan, atau deadline harian.', USAGE['tugas-edit'][0]),
    guideAction('Arsipkan atau hentikan rutin', '.tugas-done T1', 'Berlaku untuk SELURUH GRUP, bukan absensi atau laporan setor pribadi. Data tetap tersedia di arsip.'),
    guideAction('Hapus permanen', '.tugas-del T1', 'Menghapus tugas dari grup. Untuk menyimpan riwayat, gunakan tugas-done.'),
    '*Pengingat dan alias*\n\nDeadline diingatkan H-1 jam. Yang terlambat tetap tampil di .rekap.\n\n.tambahtugas, .selesaitugas, .hapustugas memakai format perintah utamanya.'
  ].join('\n\n'),
  praktikum: [
    '*VCLASS · Praktikum*',
    'Jadwal berulang setiap minggu. Semua jam dalam WIB.',
    guideAction('Lihat jadwal mingguan', '.praktikum', 'Termasuk jadwal nonaktif.'),
    guideAction('Lihat satu praktikum', '.praktikum P1', 'Gunakan ID praktikum.'),
    guideAction('Lihat hari ini, besok, atau tanggal tertentu', USAGE.jadwal[0], 'Praktikum aktif pada tanggal pilihan WIB. Tanpa pilihan berarti hari ini. Isi tanggal nyata YYYY-MM-DD untuk tanggal lain. Pertemuan libur tetap ditandai DILEWATI hanya pada tanggal skip.'),
    guideAction('Lihat rekap kelas', USAGE.rekap[0], 'Tanpa tanggal: semua tugas belum selesai (termasuk terlambat) dan praktikum aktif hari ini dengan rincian lengkap. Dengan tanggal: ringkas maksimal 5 tugas dan 5 pertemuan, jumlah total dan sisa, tanpa link/catatan. Gunakan .tugas <ID> atau .praktikum <ID> untuk rincian.'),
    'Lewat mention: "praktikum minggu depan" atau "tugas dan praktikum 3 hari ke depan". Rentang 1–31 hari inklusif WIB; N hari ke depan termasuk hari ini. Setiap pertemuan aktif ditampilkan pada tanggal sebenarnya; DILEWATI hanya pada tanggal skip, minggu berikutnya normal.',
    practicumGuide(),
    guideAction('Ubah satu kolom', USAGE['praktikum-edit'][1], 'Kolom: hari, jam, matkul, ruang, catatan. Nilai - hanya untuk catatan. Mengganti hari menghapus tanggal skip lama.', USAGE['praktikum-edit'][0]),
    guideAction('Liburkan pertemuan berikutnya', '.praktikum-skip P1', 'Melewati SATU pertemuan yang belum dimulai. Minggu berikutnya normal.'),
    guideAction('Liburkan tanggal tertentu', USAGE['praktikum-skip'][1], 'Tanggal harus sesuai hari jadwal dan pertemuannya belum dimulai. Ini bukan libur sampai tanggal tersebut.', USAGE['praktikum-skip'][0]),
    guideAction('Nonaktifkan jadwal', '.praktikum-off P1', 'Menghentikan jadwal mingguan sampai diaktifkan kembali.'),
    guideAction('Aktifkan kembali', '.praktikum-on P1'),
    guideAction('Hapus permanen', '.praktikum-del P1', 'Menghapus jadwal mingguan dari grup.'),
    '*Pengingat dan alias*\n\nPengingat 15 menit sebelum mulai dan tepat mulai.\n\n.listpraktikum, .tambahpraktikum, .digest memakai format perintah utamanya.'
  ].join('\n\n'),
  admin: [
    '*VCLASS · Admin dan PJ*',
    'Hak pengelolaan tugas/praktikum mengikuti mode per grup (.akses). Pada mode standar, admin mengelola semua matkul dan PJ hanya matkul yang ditetapkan. Owner bot tetap memiliki akses; anggota lain dapat membaca.',
    guideAction('Lihat PJ per matkul', '.pj list'),
    guideAction('Lihat mode akses grup', '.akses', 'Semua anggota boleh melihat mode saat ini.'),
    guideAction('Hanya PJ mengelola tugas/praktikum', '.onlypj', 'Admin yang bukan PJ ditolak untuk perubahan akademik. Hanya admin grup atau owner bot yang dapat mengaktifkan mode ini.'),
    guideAction('Hanya admin mengelola tugas/praktikum', '.onlyadmin', 'PJ yang bukan admin ditolak untuk perubahan akademik. Hanya admin grup atau owner bot yang dapat mengaktifkan mode ini.'),
    guideAction('Kembali ke admin + PJ', '.akses standar', 'Mode awal grup. Pengaturan tiap grup terpisah dan tetap tersimpan setelah restart.'),
    guideAction('Tetapkan PJ', USAGE['pj-add'][1], COMMAND_DETAILS['pj-add'] + ' Hanya admin grup sebenarnya atau owner, bukan PJ.', USAGE['pj-add'][0]),
    guideAction('Cabut PJ', USAGE['pj-del'][1], COMMAND_DETAILS['pj-del'] + ' Hanya admin grup sebenarnya atau owner.', USAGE['pj-del'][0]),
    guideAction('Daftar alias matkul', '.alias', 'Semua anggota boleh membaca. Singkatan hanya berlaku di grup ini.'),
    guideAction('Tambahkan alias matkul', '.alias-add BD | Basis Data', 'Izin mengikuti mode .akses dan matkul tujuan; bukan menebak singkatan.'),
    guideAction('Hapus alias matkul', '.alias-del BD', 'Tidak mengubah data tugas/praktikum/PJ.'),
    guideAction('Lihat tujuan pengumuman', '.pengumuman', 'Rekap pagi, deadline, dan praktikum dikirim hanya ke grup tujuan. Data dan balasan perintah tetap di grup asal.'),
    guideAction('Cari ID grup tujuan', '.pengumuman daftar', 'Untuk admin grup dan owner bot. Daftar hanya menampilkan grup yang dapat kamu atur.'),
    guideAction('Atur grup pengumuman', '.pengumuman set <ID grup tujuan>', 'Admin harus admin di kedua grup; owner bot dapat mengatur semua grup. Bot harus menjadi anggota tujuan, dan harus admin jika tujuan hanya mengizinkan admin mengirim.'),
    guideAction('Kembali mengumumkan di grup asal', '.pengumuman reset', 'Tidak memindahkan atau mengirim ulang pengumuman yang sudah terkirim.'),
    guideAction('Status evaluasi opsional', '.evaluasi status', 'Semua anggota dapat membaca; awalnya nonaktif. Hanya template interaksi terarah, bukan rekaman seluruh grup, dengan retensi 7 hari.'),
    guideAction('Aktifkan evaluasi dengan pemberitahuan publik', '.evaluasi on', 'Hanya admin sebenarnya atau owner, juga dalam mode onlypj. Aktif hanya setelah pemberitahuan berhasil dikirim ke grup asal. Tidak ada pembelajaran otomatis.'),
    guideAction('Matikan dan hapus evaluasi', '.evaluasi off', 'Menghapus sampel dan ingatan interaksi sementara grup. .evaluasi hapus menghapus tanpa mengganti status. Hanya admin sebenarnya atau owner.'),
    guideAction('Laporkan salah paham milik sendiri', '.salah <maksud yang seharusnya>', 'Setelah interaksi sendiri yang diarahkan ke bot, maksimal 10 menit, ketika evaluasi aktif. Isi maksud secara eksplisit; balasan hanya ID laporan.'),
    '*Moderasi grup*\n\nHanya admin grup. Aksi terhadap anggota dan hapus pesan memerlukan bot sebagai admin.',
    guideAction('Keluarkan anggota', '.kick @628123456789', 'Hanya anggota nonadmin. Bisa juga membalas pesan target dengan .kick.'),
    guideAction('Jadikan admin', '.promote @628123456789', 'Bisa juga membalas pesan target dengan .promote.'),
    guideAction('Cabut peran admin', '.demote @628123456789', 'Bisa juga membalas pesan target dengan .demote.'),
    guideAction('Pengumuman dengan daftar mention', '.tagall Kelas mulai 08:00 WIB', 'Sebut semua anggota grup.'),
    guideAction('Pengumuman dengan mention tersembunyi', '.hidetag Praktikum mulai 08:00 WIB', 'Alias: .ht.'),
    guideAction('Atur filter tautan', '.antilink on', 'Pilihan: on, off, status. Awalnya nonaktif.', '.antilink <on|off|status>'),
    guideAction('Atur filter promosi', '.antipromosi status', 'Pilihan: on, off, status. Awalnya nonaktif.', '.antipromosi <on|off|status>'),
    guideAction('Lihat ID grup', '.id', 'Tersedia untuk semua anggota, dijalankan di grup.')
  ].join('\n\n'),
  owner: [
    '*VCLASS · Owner*',
    'Pengelolaan akademik tersedia di grup dan DM owner. Di DM, tambahkan ID grup yang bot ikuti sebagai kolom terakhir.',
    guideAction('Baca tugas lewat DM', '.tugas semua | <groupId>'),
    guideAction('Tambah tugas lewat DM', `${TASK_FORMAT} | <groupId>`),
    guideAction('Edit praktikum lewat DM', '.praktikum-edit <ID> | <kolom> | <nilai> | <groupId>'),
    guideAction('Tetapkan PJ lewat DM', '.pj-add <mata kuliah> | <@anggota> | <groupId>'),
    guideAction('Atur mode akses lewat DM', '.onlypj | <groupId>', 'Pilihan lain: .onlyadmin | <groupId>, .akses | <groupId>, .akses standar | <groupId>.'),
    guideAction('Atur tujuan pengumuman lewat DM', '.pengumuman set <ID grup tujuan> | <ID grup asal>', 'Bot harus mengikuti kedua grup. .pengumuman reset | <ID grup asal> mengembalikan pengumuman ke grup asal.'),
    'Pola ID grup terakhir juga berlaku untuk tugas-edit/done/del, praktikum/skip/on/off/del, jadwal, rekap, dan pj.',
    guideAction('Tinjau template evaluasi di DM', '.evaluasi daftar | <groupId>', 'Hanya DM owner, tidak pernah menampilkan sampel di grup. .evaluasi ekspor | <groupId> mengirim JSON tersamarkan tanpa file sementara.'),
    guideAction('Beri label tinjauan manusia', '.evaluasi label <id> | <intent> | <groupId>', 'Intent: read, search, task-add, task-edit, pj-add, pj-del, menu, cancel, clarify, out-of-scope. Label bukan ground truth otomatis dan tidak mengubah parser/regex.'),
    guideAction('Lihat grup bot', '.listgc', 'Menampilkan ID grup dan jumlah anggotanya.'),
    guideAction('Gabung grup', '.join <link undangan>', 'Ganti <link undangan> dengan tautan undangan WhatsApp grup.'),
    guideAction('Keluar dari grup', '.leave', 'Dijalankan di grup tujuan. Data akademik tetap disimpan.'),
    guideAction('Broadcast ke semua grup', '.broadcast Pengumuman kelas besok pukul 08:00 WIB.', 'Alias: .bc. Bisa membalas gambar atau teks. Secara default semua anggota disebut.'),
    guideAction('Broadcast tanpa mention', '.bc Pengumuman kelas besok pukul 08:00 WIB. notag', 'Tambahkan notag paling akhir.'),
    guideAction('Aktifkan auto-read', '.autoread on', 'Tanda baca otomatis hanya pada chat yang diizinkan. Kembali nonaktif saat bot dimulai ulang.'),
    guideAction('Matikan auto-read', '.autoread off')
  ].join('\n\n')
};

function futureExamples(text, now) {
  const nextMonday = now.clone().day(1).startOf('day');
  if (!nextMonday.isAfter(now)) nextMonday.add(1, 'week');
  const dates = {
    '2026-10-25': now.clone().add(7, 'days').format('YYYY-MM-DD'),
    '2026-10-26': nextMonday.format('YYYY-MM-DD'),
    '2026-12-31': now.clone().add(90, 'days').format('YYYY-MM-DD')
  };
  return text.replace(/2026-10-25|2026-10-26|2026-12-31/g, (date) => dates[date]);
}

function guidePages(text) {
  const titleEnd = text.indexOf('\n');
  const title = text.slice(0, titleEnd);
  const pages = splitText(text.slice(titleEnd).trim(), 1100);
  return pages.map((page, index) => [
    pages.length > 1 ? `${title.slice(0, -1)} · ${index + 1}/${pages.length}*` : title,
    page
  ].join('\n\n')).join(PAGE_BREAK);
}

function menuText(section, now) {
  const footer = 'Kembali: .menu\nFormat dan akses lengkap: .menu semua';
  if (section === 'semua') return futureExamples([...Object.values(GUIDES).map((guide) => guidePages(guide)), guidePages(`${GUIDE_COMMON}\n\nKembali: .menu`)].join(PAGE_BREAK), now);
  if (Object.prototype.hasOwnProperty.call(GUIDES, section)) return futureExamples(guidePages(`${GUIDES[section]}\n\n${footer}`), now);
  if (section) throw chatError('Bagian menu tidak dikenal. Pilih tugas, praktikum, admin, owner, atau semua.');

  const overview = [
    '*VCLASS BOT · MENU KELAS*',
    'https://vclass.co.id\n',
    'Pilih kategori supaya fitur mudah ditemukan:\n',
    '• `.menu tugas`',
    'Tugas kuliah · tambah, lihat, edit, arsip, dan hapus.\n',
    '• `.menu praktikum`',
    'Praktikum · jadwal mingguan, pengingat, dan libur.\n',
    '• `.menu admin`',
    'Grup dan PJ · pengumuman, penanggung jawab, dan moderasi.\n',
    '• `.menu owner`',
    'Khusus owner · setup lewat DM, broadcast, dan kontrol grup.\n',
    '• `.menu semua`',
    'Bantuan lengkap · seluruh format dan contoh penggunaan.\n',
    'Untuk menambah data, buka panduan format:',
    '`.tugasadd` · Tugas reguler',
    '`.tugasharian` · Tugas harian',
    '`.praktikumadd` · Jadwal praktikum',
    'Contoh: ketik `.menu tugas` untuk fitur tugas.',
    'Semua waktu menggunakan WIB.'
  ].join('\n');
  return futureExamples(overview, now);
}

async function participatingMetadata(socket, group) {
  if (typeof socket.groupFetchAllParticipating === 'function') {
    const all = await socket.groupFetchAllParticipating();
    const metadata = all && (Array.isArray(all) ? all.find((item) => item.id === group) : all[group]);
    if (!metadata) throw chatError('Bot tidak mengikuti grup tersebut. Pilih ID dari .listgc.');
    return metadata;
  }
  if (typeof socket.groupMetadata !== 'function') throw chatError('Keanggotaan bot di grup tidak dapat diverifikasi.', 'service');
  const metadata = await socket.groupMetadata(group);
  const botJids = [socket.user?.id, socket.user?.lid].filter(Boolean).map(normalizeJid);
  if (!metadata || !(metadata.participants || []).some((participant) => participantJids(participant).some((jid) => botJids.includes(jid)))) {
    throw chatError('Bot tidak mengikuti grup tersebut. Pilih ID dari .listgc.');
  }
  return metadata;
}

function extractScope(payload, from, isGroup, isOwner, command) {
  const parts = payload.split('|');
  const last = parts[parts.length - 1].trim();
  let group = isGroup ? from : null;
  let selected = false;
  if (GROUP_ID.test(last) && parts.length > 1) {
    selected = true;
    if (isGroup && last !== from) throw chatError('Di dalam grup tidak dapat memilih grup lain. Jalankan di grup tujuan atau DM owner.', 'access');
    group = last;
    parts.pop();
  }
  const cleanPayload = parts.join('|').trim();
  const destinationPayload = command === 'pengumuman' && /^set\s+\d+(?:-\d+)?@g\.us$/i.test(cleanPayload);
  if (!destinationPayload && cleanPayload.split('|').some((part) => /@g\.us\s*$/.test(part.trim()))) {
    throw chatError('ID grup hanya boleh menjadi kolom terakhir, didahului |. Contoh: .tugas semua | 120363000000000@g.us');
  }
  const unselectedAllowed = command === 'menu' || (command === 'evaluasi' && (!cleanPayload || cleanPayload.toLowerCase() === 'status'));
  if (!isGroup && (!unselectedAllowed || selected)) {
    if (!isOwner) throw chatError('Perintah akademik lewat DM hanya untuk owner. Anggota gunakan perintah di grup.', 'access');
    if (!selected) {
      const needed = chatError('DM owner wajib memilih grup: tambahkan | <groupId> di akhir. Contoh: .tugas | 120363000000000@g.us');
      needed.needsGroup = true;
      throw needed;
    }
  }
  return { group, payload: cleanPayload, selected };
}

function lookup(records, id, kind) {
  if (!new RegExp(`^${kind}\\d+$`, 'i').test(id)) throw chatError(`ID harus seperti ${kind}1.`);
  const result = records.find((item) => item.id.toUpperCase() === id.toUpperCase());
  if (!result) throw chatError(`${kind === 'T' ? 'Tugas' : 'Praktikum'} ${id.toUpperCase()} tidak ditemukan di grup ini.`);
  return result;
}

function oneId(payload, kind) {
  if (!new RegExp(`^${kind}\\d+$`, 'i').test(payload)) throw chatError(`Isi tepat satu ID, misalnya ${kind}1.`);
  return payload;
}

async function handleAcademicCommand(options) {
  const { socket, msg, args = [], isOwner = false, canManage = false, db = defaultDb } = options;
  const originalCommand = String(options.command || '').toLowerCase();
  const command = ALIASES[originalCommand] || originalCommand;
  const academicPrefix = /^(?:tugas|praktikum|pj)-/.test(command);
  if (!COMMANDS.has(command) && !academicPrefix) return false;
  const from = options.from || msg?.key?.remoteJid;
  const isGroup = options.isGroup === undefined ? /@g\.us$/.test(from || '') : options.isGroup;
  const rawPayload = options.payload === undefined ? args.join(' ') : String(options.payload);
  const reply = (text, mentions = []) => options.respond
    ? options.respond(text, mentions) : sendText(socket, from, text, { msg, mentions });
  const guideCommand = USAGE[originalCommand] ? originalCommand : USAGE[command] ? command : (command.startsWith('tugas-') ? 'tugas' : command.startsWith('praktikum-') ? 'praktikum' : 'pj');
  let now = jakartaNow();
  try {
    const scope = extractScope(rawPayload.trim(), from, isGroup, isOwner, command);
    let metadata = !isGroup && scope.selected ? await participatingMetadata(socket, scope.group) : null;
    const payload = scope.payload;
    const group = scope.group;
    now = clockValue(options.now);
    if (command === 'menu') {
      if (payload.includes('|')) throw chatError('Pilih tepat satu bagian menu.');
      const sub = payload.toLowerCase();
      // Explicit text help remains available even when a client's buttons do not render.

      const pages = splitText(menuText(sub, now));
      for (const page of pages) await reply(page);
      return true;
    }
    if (!COMMANDS.has(command)) throw chatError(`Perintah .${originalCommand} tidak dikenal. Buka .menu ${guideCommand === 'pj' ? 'admin' : guideCommand}.`);
    let admin;
    async function isAdmin() {
      if (admin === undefined) admin = isGroup && (typeof canManage === 'function' ? await canManage(group) : canManage) === true;
      return admin;
    }
    const senderJids = [...new Set([options.sender, ...(options.senderAliases || [])].filter(Boolean).map(normalizeJid))];
    async function requireWrite(course, newCourse = course, fresh = false) {
      if (isOwner) return;
      const settings = db.getGroupSettings(group);
      const adminAllowed = settings.academicAccess !== 'onlypj' && await isAdmin();
      if (fresh) {
        metadata = await socket.groupMetadata(group);
        if (!isDeepStrictEqual(settings, db.getGroupSettings(group))) {
          throw chatError('Hak akses atau pengaturan grup berubah saat diperiksa. Ulangi permintaan edit.', 'access');
        }
      }
      const currentActor = () => (metadata?.participants || []).find((participant) => participantJids(participant).some((jid) => senderJids.includes(jid)));
      if (adminAllowed && (!fresh || participantIsAdmin(currentActor()))) return;
      if (settings.academicAccess === 'onlyadmin') {
        throw chatError('Mode onlyadmin aktif. Hanya admin grup atau owner bot yang dapat mengelola tugas dan praktikum.', 'access');
      }
      if (!metadata || !Array.isArray(metadata.participants)) metadata = await socket.groupMetadata(group);
      const actor = currentActor();
      const verifiedJids = actor ? [...new Set([...senderJids, ...participantJids(actor)])] : [];
      const assigned = (name) => (settings.pj || []).some((entry) => courseKey(entry.matkul) === courseKey(name) && entry.jids.some((jid) => verifiedJids.includes(normalizeJid(jid))));
      if (!assigned(course) || !assigned(newCourse)) {
        throw chatError(settings.academicAccess === 'onlypj'
          ? 'Mode onlypj aktif. Perlu PJ untuk matkul asal dan tujuan, atau owner bot. Admin yang bukan PJ tidak dapat mengelola data ini.'
          : 'Tidak diizinkan. Perlu admin, owner, atau PJ untuk matkul asal dan tujuan.', 'access');
      }
    }
    const allTasks = () => db.getTasks(group, { includeDone: true }).sort(taskOrder);
    const courseAliases = db.getGroupSettings(group).courseAliases || [];
    const canonicalCourse = (value) => resolveCourse(value, courseAliases);
    const allSchedules = () => db.getSchedules(group, { onlyActive: false }).sort(scheduleOrder);
    const readCourse = typeof options.readCourse === 'string' ? canonicalCourse(options.readCourse) : '';
    const selectedCourseKey = courseKey(readCourse);
    const matchesReadCourse = (record) => !selectedCourseKey || courseKey(record.matkul) === selectedCourseKey;
    const courseDescription = readCourse ? `Mata kuliah: ${plainText(readCourse)}` : '';
    const readRange = ['tugas', 'praktikum', 'jadwal', 'rekap'].includes(command) ? parseReadRange(options.readRange) : null;
    async function reportReadCourses(records) {
      if (typeof options.onReadCourses !== 'function') return;
      const courses = new Map();
      for (const record of records) {
        const name = canonicalCourse(record.matkul);
        if (!courses.has(courseKey(name))) courses.set(courseKey(name), name);
      }
      await options.onReadCourses([...courses.values()], readCourse);
    }
    switch (command) {
      case 'evaluasi':
      case 'salah':
        await handleEvaluationCommand({
          command, payload, group, from, msg, socket, db, isOwner, isAdmin, reply,
          sender: options.sender, senderAliases: options.senderAliases,
          evaluation: options.evaluation
        });
        break;
      case 'alias': {
        if (payload && payload.toLowerCase() !== 'list') throw chatError('Gunakan .alias untuk daftar, .alias-add untuk menambah, atau .alias-del untuk menghapus.');
        await reply(['*Alias mata kuliah grup*',
          courseAliases.length ? courseAliases.map((entry) => `${plainText(entry.alias)} → ${plainText(entry.matkul)}`).join('\n') : 'Belum ada alias matkul.',
          'Alias berlaku di grup ini saja, untuk filter bacaan dan kolom matkul tugas/praktikum/PJ. Nama tugas tidak diubah.',
          'Tambah: .alias-add <singkatan> | <nama matkul lengkap>\nHapus: .alias-del <singkatan>\nPengaturan mengikuti izin pengelolaan matkul (.akses).'
        ].join('\n\n'));
        break;
      }
      case 'alias-add': {
        const [alias, matkul] = partsOf(payload, 2, 2);
        await requireWrite(matkul);
        const canonicalNames = [
          ...allTasks().map((entry) => entry.matkul), ...allSchedules().map((entry) => entry.matkul),
          ...(db.getGroupSettings(group).pj || []).map((entry) => entry.matkul),
          ...courseAliases.map((entry) => entry.matkul)
        ];
        if (canonicalNames.some((name) => courseKey(name) === courseKey(alias))) {
          throw chatError('Singkatan bertabrakan dengan nama matkul yang sudah dipakai. Pilih singkatan lain; data lama tidak diubah.');
        }
        const updated = [...courseAliases, { alias, matkul }];
        try { validateCourseAliases(updated); }
        catch (error) { throw chatError(error.message); }
        db.setGroupSettings(group, { courseAliases: updated });
        await reply(`*Alias ditambahkan*\n\n${plainText(alias)} → ${plainText(matkul)}\nBerlaku hanya di grup ini. Lihat: .alias`);
        break;
      }
      case 'alias-del': {
        const entry = courseAliases.find((item) => courseKey(item.alias) === courseKey(payload));
        if (!entry) throw chatError('Alias tidak ditemukan di grup ini. Lihat .alias.');
        await requireWrite(entry.matkul);
        db.setGroupSettings(group, { courseAliases: courseAliases.filter((item) => item !== entry) });
        await reply(`*Alias dihapus*\n\n${plainText(entry.alias)} → ${plainText(entry.matkul)}\nData tugas, praktikum, dan PJ tidak diubah.`);
        break;
      }
      case 'pengumuman': {
        const settings = db.getGroupSettings(group);
        if (!payload || payload.toLowerCase() === 'status') {
          const target = settings.announcementGroup || group;
          await reply(`*Pengumuman otomatis*\n\nGrup asal: ${group}\nTujuan: ${target === group ? 'Grup ini' : target}\n\nRekap pagi, deadline, dan pengingat praktikum hanya dikirim ke tujuan ini. Data dan balasan perintah tetap di grup asal.\n\nAtur: .pengumuman daftar\n.pengumuman set <ID grup tujuan>\n.pengumuman reset`);
          break;
        }
        if (!isOwner && !await isAdmin()) throw chatError('Hanya admin grup atau owner bot yang dapat mengatur tujuan pengumuman.', 'access');
        if (payload.toLowerCase() === 'daftar') {
          const all = await socket.groupFetchAllParticipating();
          // Owner role never widens visibility: only groups the sender is really in.
          const eligible = memberGroups(all, senderJids, { admin: !isOwner, exclude: group });
          const lines = eligible.map(([id, entry]) =>
            `*${plainText(entry.subject || 'Tanpa nama')}*\n${commandBlock(`.pengumuman set ${id}${!isGroup ? ` | ${group}` : ''}`, true)}`);
          await reply(['*Grup tujuan pengumuman*', 'Pilih grup yang bot ikuti. Selain owner bot, pengatur harus admin di grup asal dan tujuan.', lines.length ? lines.join('\n\n') : 'Tidak ada grup tujuan yang dapat diverifikasi untukmu. Pastikan bot sudah bergabung dan kamu admin di grup tujuan.'].join('\n\n'));
          break;
        }
        if (payload.toLowerCase() === 'reset') {
          db.setGroupSettings(group, { announcementGroup: null });
          await reply('*Tujuan pengumuman diperbarui*\n\nPengumuman berikutnya dikirim ke grup asal ini. Pesan lama tidak dipindahkan atau dikirim ulang.');
          break;
        }
        const selection = /^set\s+(\d+(?:-\d+)?@g\.us)$/i.exec(payload);
        if (!selection) throw chatError('Gunakan .pengumuman daftar, .pengumuman set <ID grup tujuan>, atau .pengumuman reset.');
        const target = selection[1].toLowerCase();
        const targetMetadata = await socket.groupMetadata(target);
        const self = [socket.user?.id, socket.user?.lid, socket.authState?.creds?.me?.id, socket.authState?.creds?.me?.lid].filter(Boolean);
        const bot = findParticipant(targetMetadata?.participants, self);
        if (!bot) throw chatError('Bot harus menjadi anggota grup tujuan. Tambahkan bot dahulu.', 'access');
        if (!isOwner && !participantIsAdmin(findParticipant(targetMetadata.participants, senderJids))) {
          throw chatError('Kamu harus menjadi admin di grup asal dan grup tujuan pengumuman.', 'access');
        }
        if (targetMetadata.announce === true && !participantIsAdmin(bot)) {
          throw chatError('Grup tujuan hanya mengizinkan admin mengirim pesan. Jadikan bot admin di grup tujuan dahulu.', 'access');
        }
        db.setGroupSettings(group, { announcementGroup: target === group ? null : target });
        await reply(`*Tujuan pengumuman diperbarui*\n\nTujuan: ${plainText(targetMetadata.subject || target)}\n${target}\n\nRekap pagi, deadline, dan praktikum berikutnya hanya dikirim ke grup tujuan. Data tetap di grup asal. Pesan lama tidak dipindahkan atau dikirim ulang.`);
        break;
      }
      case 'akses':
      case 'onlypj':
      case 'onlyadmin': {
        const selection = payload.toLowerCase();
        const changing = command !== 'akses' || selection === 'standar';
        if (command === 'akses' ? !['', 'status', 'standar'].includes(selection) : Boolean(payload)) {
          throw chatError(command === 'akses' ? 'Gunakan .akses untuk melihat mode, atau .akses standar untuk kembali ke admin + PJ.' : `Gunakan .${command} tanpa argumen.`);
        }
        let settings = db.getGroupSettings(group);
        if (changing) {
          if (!isOwner && !await isAdmin()) throw chatError('Hanya admin grup atau owner bot yang dapat mengganti mode akses.', 'access');
          settings = db.setGroupSettings(group, { academicAccess: command === 'akses' ? 'standar' : command });
        }
        const descriptions = {
          standar: 'Admin grup mengelola semua matkul. PJ hanya matkul yang ditetapkan.',
          onlypj: 'Hanya PJ matkul terkait yang mengelola tugas dan praktikum. Admin yang bukan PJ ditolak.',
          onlyadmin: 'Hanya admin grup yang mengelola tugas dan praktikum. PJ yang bukan admin ditolak.'
        };
        await reply(`*Akses akademik grup*\n\nMode: *${settings.academicAccess}*\n${descriptions[settings.academicAccess]}\n\nOwner bot tetap dapat mengelola semua matkul. Semua anggota tetap dapat membaca.\nAdmin grup dan owner bot dapat mengganti mode:\n.onlypj · .onlyadmin · .akses standar\n\nLihat PJ: .pj list`);
        break;
      }
      case 'tugas': {
        const dated = /^(tanggal|deadline)(?:\s+([\s\S]*))?$/i.exec(payload);
        const searchMatch = /^cari(?:\s+([\s\S]*))?$/i.exec(payload);
        const search = searchMatch ? required(searchMatch[1] || '', 'Nama tugas yang dicari') : options.readSearch || '';
        const filter = searchMatch ? 'semua' : dated ? dated[1].toLowerCase() : payload.toLowerCase();
        if (/^t\d+$/i.test(payload)) {
          const task = lookup(allTasks().filter(matchesReadCourse), payload, 'T');
          await reply(['*Rincian tugas*', courseDescription, taskText(task, now)].filter(Boolean).join('\n\n'));
          if (typeof options.onReadRecords === 'function') await options.onReadRecords([task]);
          await reportReadCourses(allTasks());
          break;
        }
        const filters = ['', 'hariini', 'besok', 'tanggal', 'deadline', 'deadline-hariini', 'dekat', 'mingguini', 'harian', 'terlambat', 'semua', 'arsip'];
        if (!filters.includes(filter)) throw chatError('Filter tugas tidak dikenal. Pilih hariini, besok, tanggal YYYY-MM-DD, deadline YYYY-MM-DD, deadline-hariini, dekat, mingguini, harian, terlambat, semua, arsip, atau ID.');
        const today = now.format('YYYY-MM-DD');
        const selectedDate = dated ? parseReadDate(dated[2]).format('YYYY-MM-DD')
          : filter === 'besok' ? now.clone().add(1, 'day').format('YYYY-MM-DD') : today;
        const weekStart = now.clone().startOf('isoWeek');
        const weekEnd = weekStart.clone().add(1, 'week');
        const horizon = now.clone().add(7, 'days');
        const tasks = allTasks().filter((task) => {
          if (!matchesReadCourse(task)) return false;
          if (search && !courseKey(task.judul).includes(courseKey(search))) return false;
          if (filter === 'arsip') return task.status === 'done' && (!readRange || taskInRange(task, readRange));
          if (task.status === 'done') return false;
          if (readRange) return taskInRange(task, readRange) && (filter !== 'harian' || task.type === 'harian');
          if (filter === 'semua') return true;
          if (filter === 'harian') return task.type === 'harian' && !isOverdue(task, now);
          const deadline = readDeadline(task.deadline);
          const deadlineDate = deadline?.format('YYYY-MM-DD');
          if (filter === 'hariini' || filter === 'besok' || filter === 'tanggal') {
            return task.type === 'harian'
              ? !deadline || deadlineDate >= selectedDate
              : deadlineDate === selectedDate;
          }
          if (filter === 'deadline-hariini') return deadlineDate === today;
          if (filter === 'deadline') return deadlineDate === selectedDate;
          if (filter === 'dekat') return Boolean(deadline && deadline.isAfter(now) && !deadline.isAfter(horizon));
          if (filter === 'mingguini') {
            return Boolean(deadline && !deadline.isBefore(weekStart) && deadline.isBefore(weekEnd))
              || (task.type === 'harian' && (!deadline || deadlineDate >= today));
          }
          return filter === 'terlambat' ? isOverdue(task, now) : !isOverdue(task, now);
        });
        const titles = {
          '': 'Tugas aktif', hariini: 'Tugas hari ini', besok: 'Tugas besok',
          'deadline-hariini': 'Deadline hari ini', dekat: 'Deadline 7 hari ke depan',
          tanggal: `Tugas tanggal ${displayDate(selectedDate)}`, deadline: `Deadline tanggal ${displayDate(selectedDate)}`,
          mingguini: 'Tugas minggu ini', harian: 'Tugas harian', arsip: 'Arsip tugas', terlambat: 'Tugas terlambat', semua: 'Semua tugas'
        };
        const descriptions = {
          '': 'Belum selesai dan belum terlambat.',
          harian: 'Rutin belum selesai dan belum melewati batas akhir, termasuk yang tanpa batas akhir.',
          hariini: `Tanggal ${displayDate(today)}: deadline reguler hari ini (termasuk terlambat hari ini) dan rutin yang masih berjalan hari ini.`,
          besok: `Tanggal ${displayDate(selectedDate)}: deadline reguler besok dan rutin yang masih berjalan besok.`,
          'deadline-hariini': `Deadline/batas akhir pada ${displayDate(today)}, termasuk yang sudah terlambat hari ini. Rutin tanpa akhir atau dengan akhir setelah hari ini tidak termasuk.`,
          tanggal: `Tanggal ${displayDate(selectedDate)}: deadline reguler pada tanggal pilihan (termasuk yang sudah terlambat) dan rutin yang belum berakhir sebelum tanggal tersebut.`,
          deadline: `Deadline/batas akhir pada ${displayDate(selectedDate)}, termasuk yang sudah terlambat. Rutin tanpa akhir atau dengan akhir pada tanggal lain tidak termasuk.`,
          dekat: `Setelah ${displayDate(now.format('YYYY-MM-DD HH:mm'), true)} sampai ${displayDate(horizon.format('YYYY-MM-DD HH:mm'), true)} (7 hari; batas akhir termasuk). Tidak termasuk terlambat dan tanpa tanggal.`,
          mingguini: `Pekan WIB Senin–Minggu, ${displayDate(weekStart.format('YYYY-MM-DD'))} sampai ${displayDate(weekEnd.clone().subtract(1, 'day').format('YYYY-MM-DD'))}: deadline/batas akhir dalam pekan ini termasuk terlambat, ditambah rutin yang masih berjalan hari ini.`
        };
        await reply([`*VCLASS · ${readRange ? 'Tugas dalam rentang' : titles[filter]}*`, courseDescription, search ? `Pencarian nama: ${plainText(search)}` : '', readRange ? rangeDescription(readRange, now) : descriptions[filter], `Jumlah tugas: ${tasks.length}`, tasks.length ? tasks.map((task) => taskText(task, now)).join('\n\n') : 'Tidak ada tugas pada daftar ini.', 'Filter dan pengelolaan: .menu tugas'].filter(Boolean).join('\n\n'));
        if (typeof options.onReadRecords === 'function') await options.onReadRecords(tasks);
        await reportReadCourses(allTasks());
        break;
      }
      case 'tugas-add': {
        if (!payload) {
          await reply(originalCommand === 'tugasharian' ? taskGuide({ daily: true, group: !isGroup ? group : undefined }) : taskGuide({ group: !isGroup ? group : undefined }));
          break;
        }
        const task = ['tugasadd', 'tugasharian'].includes(originalCommand)
          ? parseFriendlyTask(payload, originalCommand === 'tugasharian') : parseTask(payload);
        task.matkul = canonicalCourse(task.matkul);
        await requireWrite(task.matkul);
        const created = db.addTask(group, { ...task, createdBy: options.sender || '' });
        await reply(`*Tugas ditambahkan*\n\n${taskText(created, now)}\n\nEdit, arsip, hapus: .menu tugas`);
        break;
      }
      case 'tugas-edit': {
        const [id, field, value] = partsOf(payload.replace(/\r\n/g, '\n'), 3, 3);
        const task = lookup(allTasks(), id, 'T');
        const patch = parseTaskPatch(field, value, task);
        if (patch.matkul) patch.matkul = canonicalCourse(patch.matkul);
        const settings = db.getGroupSettings(group);
        await requireWrite(task.matkul, patch.matkul || task.matkul, true);
        // Permissions await transport data; never apply a patch to a different snapshot.
        const current = allTasks().find((entry) => entry.id === task.id);
        if (!current) throw chatError('Tugas tidak ditemukan saat disimpan. Jalankan .tugas semua kembali.');
        if (!isDeepStrictEqual(current, task)
          || (options.expectedTask !== undefined && !isDeepStrictEqual(current, options.expectedTask))) {
          throw chatError('Data tugas sudah berubah. Baca tugas terbaru lalu ulangi permintaan edit.');
        }
        if (!isDeepStrictEqual(settings, db.getGroupSettings(group))) {
          throw chatError('Hak akses atau pengaturan grup berubah saat diperiksa. Ulangi permintaan edit.', 'access');
        }
        if (typeof options.previewTaskEdit === 'function') {
          const canonicalField = Object.keys(patch)[0];
          await options.previewTaskEdit({ before: current, after: { ...current, ...patch }, field: canonicalField, value: patch[canonicalField] });
          break;
        }
        const updated = db.updateTask(group, task.id, patch);
        if (!updated) throw chatError('Tugas tidak ditemukan saat disimpan. Jalankan .tugas semua kembali.');
        if (typeof options.onTaskEdited === 'function') await options.onTaskEdited(updated);
        await reply(`*Tugas diperbarui*\n\n${taskText(updated, now)}`);
        break;
      }
      case 'tugas-done':
      case 'tugas-del': {
        const task = lookup(allTasks(), oneId(payload, 'T'), 'T');
        await requireWrite(task.matkul);
        const result = command === 'tugas-done' ? db.doneTask(group, task.id) : db.deleteTask(group, task.id);
        if (!result) throw chatError('Tugas tidak ditemukan saat disimpan. Jalankan .tugas semua kembali.');
        await reply(command === 'tugas-done'
          ? `*Tugas diarsipkan*\n\n*[${task.id}] ${task.matkul}*\n${task.judul}\n\nTugas/rutin dihentikan untuk seluruh grup, bukan laporan selesai pribadi.\n\nLihat: .tugas arsip`
          : `*Tugas dihapus*\n\n*[${task.id}] ${task.matkul}*\n${task.judul}\n\nData tugas dihapus permanen dari grup ini.`);
        break;
      }
      case 'praktikum': {
        if (readRange && !payload) {
          const occurrences = scheduleOccurrences(allSchedules().filter(matchesReadCourse), readRange);
          await reply(['*VCLASS · Praktikum dalam rentang*', rangeDescription(readRange, now), courseDescription,
            `Jumlah pertemuan: ${occurrences.length}`, occurrences.length
              ? occurrences.map(({ schedule, date }) => scheduleText(schedule, date, { occurrence: true })).join('\n\n')
              : 'Tidak ada praktikum aktif pada rentang ini.', 'Rincian: .praktikum <ID>'].filter(Boolean).join('\n\n'));
          if (typeof options.onReadRecords === 'function') await options.onReadRecords(occurrences.map(({ schedule }) => schedule));
          await reportReadCourses(allSchedules());
          break;
        }
        const matching = allSchedules().filter(matchesReadCourse);
        const schedules = payload ? [lookup(matching, oneId(payload, 'P'), 'P')] : matching;
        await reply(['*VCLASS · Praktikum*', courseDescription, 'Jadwal mingguan, termasuk yang nonaktif.', schedules.length ? schedules.map((schedule) => scheduleText(schedule)).join('\n\n') : 'Belum ada jadwal praktikum.', 'Hari ini: .jadwal\n\nPengelolaan: .menu praktikum'].filter(Boolean).join('\n\n'));
        if (typeof options.onReadRecords === 'function') await options.onReadRecords(schedules);
        await reportReadCourses(allSchedules());
        break;
      }
      case 'praktikum-add': {
        if (!payload) {
          await reply(practicumGuide({ group: !isGroup ? group : undefined }));
          break;
        }
        const schedule = parseSchedule(payload, db);
        schedule.matkul = canonicalCourse(schedule.matkul);
        await requireWrite(schedule.matkul);
        const created = db.addSchedule(group, { ...schedule, createdBy: options.sender || '' });
        await reply(`*Praktikum ditambahkan*\n\n${scheduleText(created)}\n\nPengingat: 15 menit sebelum mulai dan tepat mulai.`);
        break;
      }
      case 'praktikum-edit': {
        const [id, field, value] = partsOf(payload, 3, 3);
        const schedule = lookup(allSchedules(), id, 'P');
        const patch = parseSchedulePatch(field, value, db);
        if (patch.matkul) patch.matkul = canonicalCourse(patch.matkul);
        await requireWrite(schedule.matkul, patch.matkul || schedule.matkul);
        const updated = db.updateSchedule(group, schedule.id, patch);
        if (!updated) throw chatError('Praktikum tidak ditemukan saat disimpan. Jalankan .praktikum kembali.');
        await reply(`*Praktikum diperbarui*\n\n${scheduleText(updated)}`);
        break;
      }
      case 'praktikum-on':
      case 'praktikum-off':
      case 'praktikum-skip':
      case 'praktikum-del': {
        const match = command === 'praktikum-skip' ? /^(P\d+)(?:\s+(\d{4}-\d{2}-\d{2}))?$/i.exec(payload) : null;
        if (command === 'praktikum-skip' && !match) throw chatError('Isi ID dan tanggal opsional yang valid, misalnya P1 atau P1 2026-10-26.');
        const schedule = lookup(allSchedules(), match ? match[1] : oneId(payload, 'P'), 'P');
        await requireWrite(schedule.matkul);
        let result;
        if (command === 'praktikum-del') result = db.deleteSchedule(group, schedule.id);
        else if (command === 'praktikum-skip') {
          if (schedule.active === false) throw chatError(`Jadwal nonaktif. Aktifkan dahulu: .praktikum-on ${schedule.id}`);
          const nextDate = match[2] || db.getNextScheduleOccurrence(schedule, now);
          const occurrence = scheduleOccurrence(schedule, nextDate);
          if (!occurrence.isValid() || DAYS[occurrence.day()] !== schedule.day || !occurrence.isAfter(now)) {
            throw chatError('Tanggal skip harus sesuai hari jadwal dan pertemuannya belum dimulai (WIB).');
          }
          result = db.skipSchedule(group, schedule.id, nextDate, now);
        } else result = db.toggleSchedule(group, schedule.id, command === 'praktikum-on');
        if (!result) throw chatError('Praktikum tidak ditemukan saat disimpan. Jalankan .praktikum kembali.');
        await reply(command === 'praktikum-del'
          ? `*Praktikum dihapus*\n\n*[${schedule.id}] ${schedule.matkul}*\n\nJadwal mingguan dihapus permanen dari grup ini.`
          : `*${command === 'praktikum-skip' ? 'Pertemuan dilewati' : 'Praktikum diperbarui'}*\n\n${scheduleText(result)}${command === 'praktikum-skip' ? '\n\nHanya tanggal tersebut yang dilewati; minggu berikutnya normal.' : ''}`);
        break;
      }
      case 'jadwal':
      case 'rekap': {
        const selection = payload.toLowerCase();
        const explicitDate = command === 'rekap' ? Boolean(payload) : !['', 'hariini', 'besok'].includes(selection);
        const selected = explicitDate ? parseReadDate(selection) : selection === 'besok' ? now.clone().add(1, 'day') : now;
        const date = selected.format('YYYY-MM-DD');
        const dateLabel = explicitDate ? `pada ${displayDate(date)}` : selection === 'besok' ? 'besok' : 'hari ini';
        const interval = readRange || { start: date, end: date };
        const compact = command === 'rekap' && Boolean(explicitDate || readRange);
        const matchingSchedules = allSchedules().filter((schedule) => (command === 'rekap' && !compact) || matchesReadCourse(schedule));
        const occurrences = scheduleOccurrences(matchingSchedules, interval);
        if (compact) {
          const tasks = allTasks().filter((task) => task.status !== 'done' && matchesReadCourse(task)
            && (!options.readSearch || courseKey(task.judul).includes(courseKey(options.readSearch))) && taskInRange(task, interval));
          const lines = ['*VCLASS · Rekap akademik ringkas*', rangeDescription(interval, now), readCourse ? `Mata kuliah: ${compactLabel(readCourse)}` : '',
            options.readSearch ? `Pencarian nama tugas: ${compactLabel(options.readSearch)}` : '',
            '*Tugas belum selesai*', `Jumlah tugas: ${tasks.length}`,
            tasks.length ? tasks.slice(0, 5).map((task) => `[${task.id}] ${compactLabel(task.judul)} · ${compactLabel(task.matkul)}\n${task.type === 'harian' ? 'Batas akhir rutin' : 'Deadline'}: ${task.deadline ? displayDate(task.deadline, true) : 'Tanpa batas akhir'}`).join('\n\n') : 'Tidak ada tugas pada rentang ini.',
            ...(tasks.length > 5 ? [`${tasks.length - 5} tugas lainnya tidak ditampilkan.`] : []),
            '*Praktikum*', `Jumlah pertemuan: ${occurrences.length}`,
            occurrences.length ? occurrences.slice(0, 5).map(({ schedule, date: occurrenceDate }) => `[${schedule.id}] ${compactLabel(schedule.matkul)} · ${schedule.day}, ${occurrenceDate}\n${schedule.startTime}–${schedule.endTime} WIB${schedule.skipUntil === occurrenceDate ? ' · DILEWATI' : ''}`).join('\n\n') : 'Tidak ada praktikum aktif pada rentang ini.',
            ...(occurrences.length > 5 ? [`${occurrences.length - 5} pertemuan lainnya tidak ditampilkan.`] : []),
            'Rincian tugas: .tugas <ID>\nRincian praktikum: .praktikum <ID>\nDaftar lengkap: .tugas semua · .praktikum'];
          await reply(lines.filter(Boolean).join('\n\n'));
        } else {
          const lines = [`*VCLASS · ${command === 'rekap' ? 'Rekap akademik' : readRange ? 'Praktikum dalam rentang' : `Praktikum ${dateLabel}`}*`,
            readRange ? rangeDescription(readRange, now) : `${DAYS[selected.day()]}, ${displayDate(date)}`];
          if (command === 'jadwal' && courseDescription) lines.push(courseDescription);
          if (command === 'rekap') {
            const tasks = allTasks().filter((task) => task.status !== 'done');
            lines.push('*Tugas belum selesai*', `Jumlah tugas: ${tasks.length}`, tasks.length ? tasks.map((task) => taskText(task, now)).join('\n\n') : 'Tidak ada tugas belum selesai.', '*Praktikum hari ini*');
          }
          if (readRange) lines.push(`Jumlah pertemuan: ${occurrences.length}`);
          lines.push(occurrences.length ? occurrences.map(({ schedule, date: occurrenceDate }) => scheduleText(schedule, occurrenceDate, { occurrence: Boolean(readRange) })).join('\n\n')
            : readRange ? 'Tidak ada praktikum aktif pada rentang ini.' : `Tidak ada praktikum aktif ${dateLabel}.`, 'Panduan: .menu praktikum');
          await reply(lines.join('\n\n'));
        }
        if (command === 'jadwal' && typeof options.onReadRecords === 'function') await options.onReadRecords(occurrences.map(({ schedule }) => schedule));
        await reportReadCourses(command === 'rekap' ? [...allTasks(), ...allSchedules()] : allSchedules());
        break;
      }
      case 'pj': {
        if (payload && payload.toLowerCase() !== 'list') throw chatError('Subperintah PJ tidak dikenal. Gunakan .pj list; penetapan memakai .pj-add atau .pj-del.');
        const assignments = db.getGroupSettings(group).pj || [];
        const lines = assignments.map((entry) => `*${entry.matkul}*\n${entry.jids.map((jid) => `@${jid.split('@')[0]}`).join(', ')}`);
        const ownerGroup = !isGroup ? group : undefined;
        await reply(['*VCLASS · PJ matkul*', lines.length ? lines.join('\n\n') : 'Belum ada PJ yang ditetapkan.', 'Kelola PJ: hanya admin grup sebenarnya atau owner. Isi matkul dan tag tepat satu anggota grup.', commandBlock(`${USAGE['pj-add'][0]}${ownerGroup ? ` | ${ownerGroup}` : ''}`, true), commandBlock(`${USAGE['pj-del'][0]}${ownerGroup ? ` | ${ownerGroup}` : ''}`, true), 'Panduan: .menu admin'].join('\n\n'), assignments.flatMap((entry) => entry.jids));
        break;
      }
      case 'pj-add':
      case 'pj-del': {
        if (!isOwner && !await isAdmin()) throw chatError('Hanya admin grup sebenarnya atau owner yang dapat menetapkan/mencabut PJ.', 'access');
        const [courseInput, tag] = partsOf(payload, 2, 2);
        const matkul = canonicalCourse(required(courseInput, 'Mata kuliah'));
        if (!/^@\d+$/.test(tag)) throw chatError('Tag tepat satu anggota grup, misalnya @628123456789.');
        if (!metadata || !Array.isArray(metadata.participants)) metadata = await socket.groupMetadata(group);
        const target = (metadata.participants || []).find((participant) => participantJids(participant).some((jid) => jid.split('@')[0] === tag.slice(1)));
        if (!target) throw chatError('Target PJ harus anggota grup saat ini. Gunakan tag anggota yang benar.');
        const targetJids = participantJids(target);
        const settings = db.getGroupSettings(group);
        const assignments = (settings.pj || []).map((entry) => ({ ...entry, jids: [...entry.jids] }));
        const entry = assignments.find((item) => courseKey(item.matkul) === courseKey(matkul));
        if (command === 'pj-add') {
          const storedJid = targetJids.find((jid) => jid.endsWith('@s.whatsapp.net')) || targetJids[0];
          if (entry) entry.jids = [...new Set([...entry.jids.filter((jid) => !targetJids.includes(normalizeJid(jid))), storedJid])];
          else assignments.push({ matkul, jids: [storedJid] });
        } else {
          if (!entry || !entry.jids.some((jid) => targetJids.includes(normalizeJid(jid)))) throw chatError('Anggota tersebut bukan PJ matkul ini. Lihat .pj list.');
          entry.jids = entry.jids.filter((jid) => !targetJids.includes(normalizeJid(jid)));
        }
        db.setGroupSettings(group, { ...settings, pj: assignments.filter((item) => item.jids.length) });
        await reply(`*PJ ${command === 'pj-add' ? 'ditetapkan' : 'dicabut'}*\n\n*${matkul}*\n${tag}\n\nLihat daftar: .pj list`, targetJids);
        break;
      }
    }
  } catch (error) {
    if (typeof options.onEvaluationIssue === 'function') {
      try { await options.onEvaluationIssue(error.chatKind || 'service'); }
      catch { /* Optional evaluation must not block the command error response. */ }
    }
    // Owner DM without a group: open the clickable picker instead of asking to type an ID.
    if (error.needsGroup && typeof options.chooseGroup === 'function') { await options.chooseGroup(); return true; }
    const [format, example] = USAGE[guideCommand];
    const section = guideCommand === 'menu' ? 'semua' : guideCommand.startsWith('tugas') ? 'tugas' : ['pj', 'pj-add', 'pj-del', 'akses', 'onlypj', 'onlyadmin', 'pengumuman', 'alias', 'alias-add', 'alias-del', 'evaluasi', 'salah'].includes(guideCommand) ? 'admin' : 'praktikum';
    const input = error.chatKind === 'input';
    const access = error.chatKind === 'access';
    await reply(futureExamples([
      access ? '*Akses ditolak*' : '*Perintah belum diproses*',
      plainText(error.message),
      ...(input ? [
        `Format:\n${commandBlock(format, true)}`,
        ...(example ? [`Contoh:\n${commandBlock(example, true)}`] : []),
        ...(!isGroup && isOwner ? ['Di DM owner, tambahkan | <groupId> paling akhir.'] : [])
      ] : [access ? 'Hubungi admin grup atau owner untuk pengelolaan data ini.' : 'Perintah ini belum berhasil. Hubungi owner dengan pesan ini untuk pemeriksaan.']),
      `Panduan: .menu ${section}`
    ].join('\n\n'), now));
  }
  return true;
}

module.exports = { handleAcademicCommand, commandGuide, menuText, taskText, scheduleText, sendText, splitText, COMMANDS, ALIASES };
