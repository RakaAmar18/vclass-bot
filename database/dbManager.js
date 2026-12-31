const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const {
  normalizeDay, parseDate, parseDeadline, normalizeDeadline,
  validateTime, jakartaNow, DAY_NAMES_ID, getNextScheduleOccurrence
} = require('../storage/academicTime');
const { validateCourseAliases } = require('../storage/courseAliases');
const { validateMaterialFolder } = require('../storage/materialPolicy');
const { questionKey, requireFaqQuestion } = require('../storage/classFaqPolicy');

const META = '__meta';
const LEDGER_RETENTION_DAYS = 35;
const LEDGER_MAX_ENTRIES = 50000;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireObject(value, label) {
  if (!isObject(value)) throw new Error(`${label} harus berupa objek data.`);
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) throw new Error(`${label} berisi kunci yang tidak aman.`);
  }
  return value;
}

function groupKey(value) {
  if (typeof value !== 'string' || !/^[^\s@]+@g\.us$/.test(value)) {
    throw new Error('ID grup WhatsApp tidak valid.');
  }
  return value;
}

function text(value, label, required = false) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || (required && !value.trim())) {
    throw new Error(`${label} ${required ? 'wajib diisi berupa teks' : 'harus berupa teks'}.`);
  }
  return value.trim();
}

function itemId(value, prefix) {
  if (typeof value !== 'string' || !new RegExp(`^${prefix}[1-9]\\d*$`, 'i').test(value)) {
    throw new Error(`ID harus berformat ${prefix} diikuti angka positif.`);
  }
  const id = value.toUpperCase();
  if (!Number.isSafeInteger(Number(id.slice(1)))) throw new Error('Angka ID terlalu besar.');
  return id;
}

function validateTask(entry, stored = false) {
  requireObject(entry, 'Tugas');
  if (!['reguler', 'harian'].includes(entry.type)) throw new Error('Jenis tugas harus reguler atau harian.');
  text(entry.matkul, 'Mata kuliah', true);
  text(entry.judul, 'Judul tugas', true);
  // Old versions allowed an empty regular deadline; keep that record readable,
  // but require the deadline when creating or editing it.
  normalizeDeadline(entry.deadline, !stored && entry.type === 'reguler');
  for (const key of ['link', 'catatan', 'createdBy']) {
    if (entry[key] !== undefined) text(entry[key], key);
  }
  if (!['pending', 'done'].includes(entry.status)) throw new Error('Status tugas harus pending atau done.');
}

function validateSchedule(entry, allowLegacySkip = false) {
  requireObject(entry, 'Jadwal praktikum');
  if (!normalizeDay(entry.day)) throw new Error('Hari praktikum tidak valid. Gunakan nama hari dalam bahasa Indonesia.');
  validateTime(entry.startTime, 'Waktu mulai');
  validateTime(entry.endTime, 'Waktu selesai');
  if (entry.endTime <= entry.startTime) {
    throw new Error('Waktu selesai harus setelah waktu mulai. Praktikum lintas tengah malam belum didukung.');
  }
  text(entry.matkul, 'Mata kuliah', true);
  text(entry.room, 'Ruangan', true);
  if (entry.catatan !== undefined) text(entry.catatan, 'Catatan');
  if (entry.createdBy !== undefined) text(entry.createdBy, 'Pembuat');
  if (entry.active !== undefined && typeof entry.active !== 'boolean') throw new Error('Status aktif harus boolean.');
  if (entry.skipUntil !== null && entry.skipUntil !== undefined) {
    const skip = parseDate(entry.skipUntil);
    // Legacy commands stored today's date even for a different weekday.
    // Retain that harmless historical value; newly assigned skip dates must match.
    if (!allowLegacySkip && DAY_NAMES_ID[skip.day()] !== normalizeDay(entry.day)) throw new Error('Tanggal skip tidak sesuai hari praktikum.');
  }
}

function validateCollection(data, prefix) {
  requireObject(data, 'Database');
  for (const [group, entries] of Object.entries(data)) {
    if (group === META) {
      requireObject(entries, 'Metadata database');
      if (entries.nextIds !== undefined) {
        requireObject(entries.nextIds, 'Counter ID');
        for (const [idGroup, next] of Object.entries(entries.nextIds)) {
          groupKey(idGroup);
          if (!Number.isSafeInteger(next) || next < 1) throw new Error('Counter ID database tidak valid.');
        }
      }
      continue;
    }
    groupKey(group);
    if (!Array.isArray(entries)) throw new Error(`Data grup ${group} harus berupa daftar.`);
    const seen = new Set();
    for (const entry of entries) {
      requireObject(entry, 'Data akademik');
      const id = itemId(entry.id, prefix);
      if (seen.has(id)) throw new Error(`Database berisi ID duplikat ${id} pada grup ${group}.`);
      seen.add(id);
      if (prefix === 'T') validateTask(entry, true);
      else validateSchedule(entry, true);
    }
  }
  return data;
}

function validateSettings(settings) {
  requireObject(settings, 'Pengaturan grup');
  if (settings.academicAccess !== undefined && !['standar', 'onlypj', 'onlyadmin'].includes(settings.academicAccess)) {
    throw new Error('Mode akses akademik harus standar, onlypj, atau onlyadmin.');
  }
  if (settings.announcementGroup !== undefined && settings.announcementGroup !== null
    && (typeof settings.announcementGroup !== 'string' || !/^\d+(?:-\d+)?@g\.us$/.test(settings.announcementGroup))) {
    throw new Error('ID grup tujuan pengumuman tidak valid.');
  }
  if (settings.courseAliases !== undefined) validateCourseAliases(settings.courseAliases);
  if (settings.materialFolder !== undefined) validateMaterialFolder(settings.materialFolder);
  if (settings.evaluationEnabled !== undefined && typeof settings.evaluationEnabled !== 'boolean') {
    throw new Error('Status evaluasi harus boolean.');
  }
  if (settings.pj === undefined) return;
  if (!Array.isArray(settings.pj)) throw new Error('Daftar PJ harus berupa array.');
  for (const pj of settings.pj) {
    requireObject(pj, 'PJ');
    text(pj.matkul, 'Mata kuliah PJ', true);
    if (!Array.isArray(pj.jids) || pj.jids.length === 0 || pj.jids.some((jid) => typeof jid !== 'string' || !/^\d+@(?:s\.whatsapp\.net|lid)$/.test(jid))) {
      throw new Error('PJ harus memiliki daftar JID pengguna WhatsApp yang valid.');
    }
  }
}

function assertSafeTree(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) throw new Error('Data berisi kunci JSON yang tidak aman.');
    assertSafeTree(child);
  }
}

function createDatabase(directory = __dirname, options = {}) {
  if (isObject(directory)) {
    options = directory;
    directory = options.dataDir || options.directory;
  }
  if (typeof directory !== 'string' || !directory) throw new Error('Direktori database wajib diisi.');
  const dataDirectory = path.resolve(directory);
  const clock = options.now || (() => new Date());
  const files = {
    tasks: path.join(dataDirectory, 'tasks.json'),
    schedules: path.join(dataDirectory, 'schedules.json'),
    settings: path.join(dataDirectory, 'group-settings.json'),
    deliveries: path.join(dataDirectory, 'reminder-deliveries.json'),
    classFaq: path.join(dataDirectory, 'class-faq.json')
  };

  function readJSON(file) {
    let contents;
    try {
      contents = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw new Error(`Gagal membaca database ${path.basename(file)}: ${error.message}`, { cause: error });
    }
    try {
      return JSON.parse(contents, (key, value) => {
        if (UNSAFE_KEYS.has(key)) throw new Error('Kunci JSON tidak aman.');
        return value;
      });
    } catch (error) {
      throw new Error(`JSON database ${path.basename(file)} rusak atau tidak aman; file tidak diubah: ${error.message}`, { cause: error });
    }
  }

  function writeJSON(file, data) {
    assertSafeTree(data);
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    let descriptor;
    try {
      fs.mkdirSync(dataDirectory, { recursive: true });
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      // Same-directory replacement keeps the old file intact if rename fails.
      // Never unlink the destination as a Windows replacement workaround.
      fs.renameSync(temporary, file);
      // Windows cannot fsync directories; file data is flushed before rename.
      if (process.platform !== 'win32') {
        const directoryFd = fs.openSync(dataDirectory, 'r');
        try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
      }
    } catch (error) {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor); } catch (_) { /* Preserve the original failure. */ }
      }
      try { fs.unlinkSync(temporary); } catch (_) { /* The rename may already have succeeded. */ }
      throw new Error(`Gagal menyimpan database ${path.basename(file)}: ${error.message}`, { cause: error });
    }
  }

  function readCollection(kind) {
    return validateCollection(readJSON(files[kind]), kind === 'tasks' ? 'T' : 'P');
  }

  function ensureCounter(data, group, prefix) {
    if (!data[META]) data[META] = { version: 1, nextIds: {} };
    if (!data[META].nextIds) data[META].nextIds = {};
    let next = data[META].nextIds[group] || 1;
    for (const entry of data[group] || []) next = Math.max(next, Number(itemId(entry.id, prefix).slice(1)) + 1);
    if (!Number.isSafeInteger(next)) throw new Error('Counter ID database melebihi batas aman.');
    data[META].nextIds[group] = next;
    return next;
  }

  function getTasks(groupId, { includeDone = false } = {}) {
    const group = groupKey(groupId);
    const list = readCollection('tasks')[group] || [];
    return includeDone ? list : list.filter((entry) => entry.status !== 'done');
  }

  function addTask(groupId, input) {
    const group = groupKey(groupId);
    requireObject(input, 'Tugas');
    const entry = {
      type: input.type === undefined ? 'reguler' : text(input.type, 'Jenis tugas', true).toLowerCase(),
      matkul: text(input.matkul, 'Mata kuliah', true),
      judul: text(input.judul, 'Judul tugas', true),
      deadline: normalizeDeadline(input.deadline, input.type === undefined || String(input.type).toLowerCase() === 'reguler'),
      link: text(input.link, 'Link'), catatan: text(input.catatan, 'Catatan'),
      status: 'pending', createdAt: jakartaNow(clock()).toISOString(), createdBy: text(input.createdBy, 'Pembuat')
    };
    validateTask(entry);
    const data = readCollection('tasks');
    const next = ensureCounter(data, group, 'T');
    if (!Number.isSafeInteger(next + 1)) throw new Error('Counter ID database melebihi batas aman.');
    entry.id = `T${next}`;
    data[META].nextIds[group] = next + 1;
    if (!data[group]) data[group] = [];
    data[group].push(entry);
    writeJSON(files.tasks, data);
    return entry;
  }

  function updateTask(groupId, taskId, patch) {
    const group = groupKey(groupId);
    const id = itemId(taskId, 'T');
    const data = readCollection('tasks');
    const entry = (data[group] || []).find((value) => value.id.toUpperCase() === id);
    if (!entry) return null;
    requireObject(patch, 'Perubahan tugas');
    const allowed = new Set(['type', 'matkul', 'judul', 'deadline', 'link', 'catatan', 'status']);
    for (const key of Object.keys(patch)) if (!allowed.has(key)) throw new Error(`Kolom tugas ${key} tidak boleh diubah.`);
    const updated = { ...entry, ...patch };
    updated.type = text(updated.type, 'Jenis tugas', true).toLowerCase();
    for (const key of ['matkul', 'judul', 'link', 'catatan']) updated[key] = text(updated[key], key, key === 'matkul' || key === 'judul');
    updated.deadline = normalizeDeadline(updated.deadline, updated.type === 'reguler');
    validateTask(updated);
    if (updated.status === 'done' && entry.status !== 'done') updated.doneAt = jakartaNow(clock()).toISOString();
    if (updated.status === 'pending') delete updated.doneAt;
    data[group][data[group].indexOf(entry)] = updated;
    ensureCounter(data, group, 'T');
    writeJSON(files.tasks, data);
    return updated;
  }

  function doneTask(groupId, taskId) {
    const group = groupKey(groupId);
    const id = itemId(taskId, 'T');
    const data = readCollection('tasks');
    const target = (data[group] || []).find((entry) => entry.id.toUpperCase() === id);
    if (!target) return null;
    if (target.status === 'done') return target;
    target.status = 'done';
    target.doneAt = jakartaNow(clock()).toISOString();
    ensureCounter(data, group, 'T');
    writeJSON(files.tasks, data);
    return target;
  }

  function deleteEntry(kind, groupId, valueId, prefix) {
    const group = groupKey(groupId);
    const id = itemId(valueId, prefix);
    const data = readCollection(kind);
    const list = data[group] || [];
    const position = list.findIndex((entry) => entry.id.toUpperCase() === id);
    if (position === -1) return null;
    ensureCounter(data, group, prefix);
    list.splice(position, 1);
    writeJSON(files[kind], data);
    return true;
  }

  function getSchedules(groupId, { onlyActive = true } = {}) {
    const group = groupKey(groupId);
    const list = readCollection('schedules')[group] || [];
    return onlyActive ? list.filter((entry) => entry.active !== false) : list;
  }

  function addSchedule(groupId, input) {
    const group = groupKey(groupId);
    requireObject(input, 'Jadwal praktikum');
    const entry = {
      day: normalizeDay(input.day), startTime: input.startTime, endTime: input.endTime,
      matkul: text(input.matkul, 'Mata kuliah', true), room: text(input.room, 'Ruangan', true),
      catatan: text(input.catatan, 'Catatan'), active: true, skipUntil: null,
      createdAt: jakartaNow(clock()).toISOString(), createdBy: text(input.createdBy, 'Pembuat')
    };
    validateSchedule(entry);
    const data = readCollection('schedules');
    const next = ensureCounter(data, group, 'P');
    if (!Number.isSafeInteger(next + 1)) throw new Error('Counter ID database melebihi batas aman.');
    entry.id = `P${next}`;
    data[META].nextIds[group] = next + 1;
    if (!data[group]) data[group] = [];
    data[group].push(entry);
    writeJSON(files.schedules, data);
    return entry;
  }

  function updateSchedule(groupId, schedId, patch) {
    const group = groupKey(groupId);
    const id = itemId(schedId, 'P');
    const data = readCollection('schedules');
    const entry = (data[group] || []).find((value) => value.id.toUpperCase() === id);
    if (!entry) return null;
    requireObject(patch, 'Perubahan jadwal');
    const allowed = new Set(['day', 'startTime', 'endTime', 'matkul', 'room', 'catatan', 'active', 'skipUntil']);
    for (const key of Object.keys(patch)) if (!allowed.has(key)) throw new Error(`Kolom jadwal ${key} tidak boleh diubah.`);
    if (Object.prototype.hasOwnProperty.call(patch, 'active') && typeof patch.active !== 'boolean') throw new Error('Status aktif harus boolean.');
    const updated = { ...entry, ...patch };
    updated.day = normalizeDay(updated.day);
    for (const key of ['matkul', 'room', 'catatan']) updated[key] = text(updated[key], key, key !== 'catatan');
    // A moved recurrence no longer has the same skipped occurrence.
    if (updated.day !== normalizeDay(entry.day) && patch.skipUntil === undefined) updated.skipUntil = null;
    validateSchedule(updated, !Object.prototype.hasOwnProperty.call(patch, 'skipUntil'));
    data[group][data[group].indexOf(entry)] = updated;
    ensureCounter(data, group, 'P');
    writeJSON(files.schedules, data);
    return updated;
  }

  function skipSchedule(groupId, schedId, date, now = clock()) {
    const id = itemId(schedId, 'P');
    const target = getSchedules(groupId, { onlyActive: false }).find((entry) => entry.id.toUpperCase() === id);
    if (!target) return null;
    const occurrenceDate = date === undefined ? getNextScheduleOccurrence(target, now) : date;
    parseDate(occurrenceDate);
    return updateSchedule(groupId, schedId, { skipUntil: occurrenceDate });
  }

  function readSettings() {
    const data = requireObject(readJSON(files.settings), 'Pengaturan grup');
    for (const [group, settings] of Object.entries(data)) {
      groupKey(group);
      validateSettings(settings);
    }
    return data;
  }

  function getGroupSettings(groupId) {
    const settings = readSettings()[groupKey(groupId)] || {};
    return { pj: [], academicAccess: 'standar', announcementGroup: null, ...settings };
  }

  function setGroupSettings(groupId, settings) {
    const group = groupKey(groupId);
    requireObject(settings, 'Pengaturan grup');
    assertSafeTree(settings);
    const data = readSettings();
    const merged = { pj: [], academicAccess: 'standar', announcementGroup: null, ...(data[group] || {}), ...settings };
    validateSettings(merged);
    data[group] = merged;
    writeJSON(files.settings, data);
    return merged;
  }

  function getMaterialBindings() {
    return Object.entries(readSettings()).filter(([, settings]) => settings.materialFolder)
      .map(([group, settings]) => ({ group, folder: { ...settings.materialFolder } }));
  }

  function setMaterialFolder(group, folder, expectedRevision) {
    groupKey(group);
    const previous = getGroupSettings(group).materialFolder;
    if ((previous?.revision || null) !== expectedRevision) throw new Error('Folder materi berubah sejak pengajuan. Ajukan ulang, bukan menimpa pengaturan baru.');
    const value = folder === null ? null : { id: folder.id, name: folder.name, revision: randomUUID() };
    validateMaterialFolder(value);
    if (value && getMaterialBindings().some((row) => row.group !== group && row.folder.id === value.id)) throw new Error('Folder ini sudah ditetapkan untuk grup lain. Tidak boleh dibaca lintas kelas.');
    setGroupSettings(group, { materialFolder: value });
    return value;
  }

  function classFaqCollection() {
    try { if (fs.statSync(files.classFaq).size > 4 * 1024 * 1024) throw new Error('Penyimpanan FAQ melebihi batas 4 MiB.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const data = requireObject(readJSON(files.classFaq), 'FAQ kelas');
    for (const [group, record] of Object.entries(data)) {
      groupKey(group); requireObject(record, 'FAQ grup');
      if (!Number.isSafeInteger(record.next) || record.next < 1 || !Array.isArray(record.entries) || record.entries.length > 50) throw new Error('Data FAQ kelas tidak valid.');
      const seen = new Set(), ids = new Set();
      for (const entry of record.entries) {
        requireObject(entry, 'Entri FAQ');
        if (!/^F[1-9]\d*$/.test(entry.id) || ids.has(entry.id) || Number(entry.id.slice(1)) >= record.next
          || typeof entry.answer !== 'string' || !entry.answer.trim() || entry.answer.length > 2000
          || !Array.isArray(entry.aliases) || entry.aliases.length > 5) throw new Error('Data FAQ kelas tidak valid.');
        ids.add(entry.id);
        for (const question of [entry.question, ...entry.aliases]) {
          const key = requireFaqQuestion(question);
          if (seen.has(key)) throw new Error('Pertanyaan/alias FAQ bertabrakan.');
          seen.add(key);
        }
      }
    }
    return data;
  }

  function getClassFaq(group) {
    return structuredClone(classFaqCollection()[groupKey(group)]?.entries || []);
  }

  function saveClassFaq(group, { id, question, answer, alias }) {
    groupKey(group);
    const data = classFaqCollection(), record = data[group] || { next: 1, entries: [] };
    let entry = id ? record.entries.find((row) => row.id === id) : null;
    if (id && !entry) throw new Error('FAQ tidak ditemukan di grup ini.');
    if (alias !== undefined) {
      requireFaqQuestion(alias);
      if (!entry || entry.aliases.length >= 5) throw new Error('FAQ maksimal 5 variasi pertanyaan.');
      entry.aliases.push(alias.trim());
    } else {
      requireFaqQuestion(question);
      if (typeof answer !== 'string' || !answer.trim() || answer.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(answer)) throw new Error('Jawaban FAQ harus 1 sampai 2000 karakter tanpa kontrol tersembunyi.');
      if (!entry) {
        if (record.entries.length >= 50) throw new Error('FAQ maksimal 50 entri per grup.');
        if (!Number.isSafeInteger(record.next + 1)) throw new Error('ID FAQ telah mencapai batas aman.');
        entry = { id: `F${record.next++}`, question: question.trim(), answer: answer.trim(), aliases: [] };
        record.entries.push(entry);
      } else { entry.question = question.trim(); entry.answer = answer.trim(); }
    }
    entry.updatedAt = new Date(clock()).toISOString();
    const keys = record.entries.flatMap((row) => [row.question, ...row.aliases].map(questionKey));
    if (new Set(keys).size !== keys.length) throw new Error('Pertanyaan/alias FAQ sudah dipakai. Perbarui entri yang sesuai.');
    data[group] = record;
    if (Buffer.byteLength(JSON.stringify(data)) > 4 * 1024 * 1024) throw new Error('Penyimpanan FAQ melebihi batas 4 MiB.');
    writeJSON(files.classFaq, data);
    return structuredClone(entry);
  }

  function deleteClassFaq(group, id) {
    groupKey(group);
    const data = classFaqCollection(), record = data[group];
    if (!record || !record.entries.some((entry) => entry.id === id)) return false;
    record.entries = record.entries.filter((entry) => entry.id !== id);
    writeJSON(files.classFaq, data);
    return true;
  }

  function getAllTrackedGroups() {
    const groups = new Set([
      ...Object.keys(readCollection('tasks')), ...Object.keys(readCollection('schedules')), ...Object.keys(readSettings())
    ]);
    groups.delete(META);
    return Array.from(groups).sort();
  }

  function getReminderDeliveries() {
    const ledger = requireObject(readJSON(files.deliveries), 'Ledger pengingat');
    for (const [key, deliveredAt] of Object.entries(ledger)) {
      if (!key || typeof deliveredAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(deliveredAt) || !Number.isFinite(Date.parse(deliveredAt))) {
        throw new Error('Data ledger pengingat tidak valid.');
      }
    }
    return ledger;
  }

  function pruneLedger(ledger, now) {
    const cutoff = jakartaNow(now).valueOf() - LEDGER_RETENTION_DAYS * 86400000;
    let changed = false;
    for (const [key, date] of Object.entries(ledger)) {
      if (Date.parse(date) < cutoff) { delete ledger[key]; changed = true; }
    }
    const entries = Object.entries(ledger);
    if (entries.length > LEDGER_MAX_ENTRIES) {
      entries.sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]));
      for (let i = 0; i < entries.length - LEDGER_MAX_ENTRIES; i += 1) delete ledger[entries[i][0]];
      changed = true;
    }
    return changed;
  }

  function pruneReminderDeliveries(now = clock()) {
    const ledger = getReminderDeliveries();
    if (pruneLedger(ledger, now)) writeJSON(files.deliveries, ledger);
    return ledger;
  }

  function markReminderDelivered(key, deliveredAt = clock()) {
    if (typeof key !== 'string' || !key || UNSAFE_KEYS.has(key)) throw new Error('Kunci pengingat tidak valid.');
    const ledger = getReminderDeliveries();
    ledger[key] = jakartaNow(deliveredAt).toISOString();
    pruneLedger(ledger, deliveredAt);
    writeJSON(files.deliveries, ledger);
  }

  return {
    getTasks, addTask, updateTask, doneTask,
    deleteTask: (group, id) => deleteEntry('tasks', group, id, 'T'),
    getSchedules, addSchedule, updateSchedule,
    deleteSchedule: (group, id) => deleteEntry('schedules', group, id, 'P'),
    toggleSchedule: (group, id, active) => updateSchedule(group, id, { active }),
    skipSchedule, getAllTrackedGroups, getGroupSettings, setGroupSettings,
    getMaterialBindings, setMaterialFolder,
    getClassFaq, saveClassFaq, deleteClassFaq,
    getReminderDeliveries, pruneReminderDeliveries, markReminderDelivered,
    hasReminderDelivery: (key) => Object.prototype.hasOwnProperty.call(getReminderDeliveries(), key),
    normalizeDay, parseDeadline, getNextScheduleOccurrence
  };
}

module.exports = { ...createDatabase(process.env.VCLASS_DATA_DIR || __dirname), createDatabase };
