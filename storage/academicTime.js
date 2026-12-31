const moment = require('moment-timezone');

const TIMEZONE = 'Asia/Jakarta';
const DAY_NAMES_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const DEADLINE_FORMAT = 'YYYY-MM-DD HH:mm';

function jakartaNow(value = new Date()) {
  const date = moment.isMoment(value) ? value.clone().tz(TIMEZONE) : moment(value).tz(TIMEZONE);
  if (!date.isValid()) throw new Error('Waktu acuan tidak valid.');
  return date.locale('id');
}

function normalizeDay(value) {
  if (typeof value !== 'string') return null;
  return DAY_NAMES_ID.find((day) => day.toLowerCase() === value.trim().toLowerCase()) || null;
}

function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('Tanggal harus menggunakan format YYYY-MM-DD yang valid.');
  }
  const date = moment.tz(value, 'YYYY-MM-DD', true, TIMEZONE);
  if (!date.isValid()) throw new Error('Tanggal tidak valid.');
  return date.locale('id');
}

function parseDeadline(value) {
  if (value === '' || value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d(?: WIB)?$/.test(value)) {
    throw new Error('Deadline harus menggunakan format YYYY-MM-DD HH:mm WIB yang valid.');
  }
  const clean = value.replace(/ WIB$/, '');
  const deadline = moment.tz(clean, DEADLINE_FORMAT, true, TIMEZONE);
  if (!deadline.isValid()) throw new Error('Deadline berisi tanggal atau jam yang tidak valid.');
  return deadline.locale('id');
}

function normalizeDeadline(value, required = false) {
  const deadline = parseDeadline(value);
  if (!deadline && required) throw new Error('Deadline wajib diisi untuk tugas reguler.');
  return deadline ? deadline.format(`${DEADLINE_FORMAT} [WIB]`) : '';
}

function validateTime(value, label = 'Waktu') {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error(`${label} harus berformat HH:mm, dari 00:00 sampai 23:59.`);
  }
  return value;
}

function scheduleOccurrence(schedule, date) {
  const day = parseDate(date);
  validateTime(schedule.startTime, 'Waktu mulai');
  const [hour, minute] = schedule.startTime.split(':').map(Number);
  return day.hour(hour).minute(minute);
}

function getNextScheduleOccurrence(schedule, now = new Date()) {
  const day = normalizeDay(schedule.day);
  if (!day) throw new Error('Hari praktikum tidak valid.');
  const current = jakartaNow(now);
  const dayOffset = (DAY_NAMES_ID.indexOf(day) - current.day() + 7) % 7;
  const candidateDate = current.clone().startOf('day').add(dayOffset, 'days').format('YYYY-MM-DD');
  const candidate = scheduleOccurrence(schedule, candidateDate);
  if (!candidate.isAfter(current)) candidate.add(7, 'days');
  return candidate.format('YYYY-MM-DD');
}

module.exports = {
  TIMEZONE,
  DAY_NAMES_ID,
  jakartaNow,
  normalizeDay,
  parseDate,
  parseDeadline,
  normalizeDeadline,
  validateTime,
  scheduleOccurrence,
  getNextScheduleOccurrence
};
