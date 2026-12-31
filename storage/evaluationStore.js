const fs = require('fs');
const path = require('path');
const { createHmac, randomBytes, randomUUID } = require('crypto');

const RETENTION_MS = 7 * 86400000;
const LABELS = new Set(['read', 'search', 'task-add', 'task-edit', 'pj-add', 'pj-del', 'menu', 'cancel', 'clarify', 'out-of-scope']);
const KINDS = new Set(['unknown', 'ambiguous', 'correction', 'failure', 'report']);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PLACEHOLDERS = new Set(['teks', 'id_tugas', 'id_praktikum', 'tanggal', 'waktu', 'angka', 'mention', 'url', 'email', 'telepon', 'identitas', 'rahasia']);
// Only grammatical/intent vocabulary survives. This is not a list of PII patterns:
// every unknown word, noun, option value and nonce is discarded by default.
const WORDS = new Set(('tolong mohon bisa bisakah bantu bot vclass saya aku mau ingin dong ya untuk dengan dan atau tapi bukan jangan tidak yang di ke dari sampai pada ini itu nya adalah ' +
  'tugas tgs laporan deadline tenggat assignment praktikum praktik praktek jadwal lab pj penanggung jawab pengumuman akses onlypj onlyadmin rekap ringkasan ' +
  'tambah tambahkan tambahin catat catatkan catet catetin tulis input simpan buat buatkan masukkan masukin ubah edit ganti hapus cabut jadikan tetapkan tunjuk angkat set assign ' +
  'lihat tampilkan tampil cari carikan search baca cek daftar list semua detail rincian status pending done selesai selesaikan arsip aktif nonaktif aktifkan nonaktifkan atur ' +
  'hari hariini besok bsk bsok besuk lusa minggu mingguini depan sekarang dekat deket terdekat mepet segera mendekat terlambat telat lewat overdue sudah belum ' +
  'senin selasa rabu kamis jumat sabtu tanggal tgl jam pukul pagi siang sore malam wib ' +
  'matkul mata kuliah judul nama namanya catatan link pengumpulan kumpul dikumpulkan batas akhir jadi menjadi label ' +
  'eh oh maaf ralat koreksi melainkan cara bagaimana gimana format panduan menu bantuan help mulai halo hai batal batalkan cancel jgn gausah gakusah ' +
  'evaluasi salah on off hapus ekspor label status daftar read task-add task-edit pj-add pj-del clarify out-of-scope tugas-add tugas-edit tugas-del tugas-done praktikum-add praktikum-edit praktikum-del').split(/\s+/));

function invalid() { return new Error('Data evaluasi tidak valid atau tidak aman.'); }
function unavailable() { return new Error('Penyimpanan evaluasi tidak tersedia; data lama tidak direset.'); }

function safeTree(value, ancestors = new Set()) {
  if (!value || typeof value !== 'object') return;
  if ((!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) || ancestors.has(value)) throw invalid();
  ancestors.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || UNSAFE_KEYS.has(key)) throw invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!Object.hasOwn(descriptor, 'value')) throw invalid();
    safeTree(descriptor.value, ancestors);
  }
  ancestors.delete(value);
}

function redactTemplate(text) {
  if (typeof text !== 'string') throw invalid();
  let body = text.slice(0, 16000).normalize('NFKC').toLowerCase();
  body = body.replace(/\r\n?/g, '\n')
    .replace(/\b(?:password|passwd|passphrase|secret|token|api[\s_-]*key|authorization|bearer|credential|katasandi|kata\s+sandi|kunci\s+api)\b[\s\S]*/gi, ' <rahasia> ')
    .replace(/\b(?:nama\s+(?:saya|aku)|namaku|saya\s+bernama|aku\s+bernama|panggil\s+saya|alamat|nim|npm|nik|tanggal\s+lahir|tgl\s+lahir|nomor\s+(?:hp|wa|telepon))\b[\s\S]*/gi, ' <identitas> ')
    .replace(/(?:https?:\/\/|www\.|mailto:)[^\s<>]+/gi, ' <url> ')
    .replace(/\b[^\s<>@]+@(?:s\.whatsapp\.net|g\.us|lid)\b/gi, ' <identitas> ')
    .replace(/[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/g, ' <email> ')
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|net|org|id|io|dev|app)(?:\/[^\s<>]*)?/gi, ' <url> ')
    .replace(/@[\p{L}\p{N}_+.-]+/gu, ' <mention> ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, ' <tanggal> ')
    .replace(/\b\d{1,2}[.:]\d{2}(?::\d{2})?\b/g, ' <waktu> ')
    .replace(/\b(t|p)\s*[-#]?\s*\d+\b/gi, (_, prefix) => prefix.toLowerCase() === 't' ? ' <id_tugas> ' : ' <id_praktikum> ')
    .replace(/\+?\d(?:[\s().-]*\d){6,}/g, ' <telepon> ')
    .replace(/"[^"\n]*"|'[^'\n]*'|`[^`\n]*`/g, ' <teks> ')
    .replace(/\|[^\n|]*/g, '| <teks> ')
    // Field payload is opaque even when its words happen to be intent words.
    .replace(/\b(jadi|menjadi|label|judul(?:nya)?|berjudul|catatan(?:nya)?|matkul(?:nya)?|mata\s+kuliah|namanya|nama\s+tugas|link(?:nya)?|ruangan?)\b([\s\S]*)/gi,
      (_, marker, value) => marker + ' ' + value.split('\n').slice(0, 8).map(() => '<teks>').join('\n'))
    .replace(/\b((?:tambah(?:kan|in)?|catat(?:kan)?|catet(?:in)?|buat(?:kan)?|tulis|input|simpan|masuk(?:kan|in))\s+(?:tugas|laporan))\b[^\n]*/gi, '$1 <teks> ')
    .replace(/\b((?:tugas|task|praktikum)-add)\s+[^\n]+/gi, '$1 <teks> ');
  const tokens = body.match(/<[a-z_]+>|[\p{L}\p{N}_-]+|\n|[|:=?,;]/gu) || [];
  const lines = [[]];
  let length = 0;
  for (const token of tokens) {
    if (token === '\n') {
      if (lines.length < 8 && lines[lines.length - 1].length && length < 499) { lines.push([]); length++; }
      continue;
    }
    const placeholder = /^<([a-z_]+)>$/.exec(token);
    const safe = placeholder && PLACEHOLDERS.has(placeholder[1]) ? token
      : WORDS.has(token) || /^[|:=?,;]$/.test(token) ? token
        : /^\d+$/.test(token) ? '<angka>' : '<teks>';
    const line = lines[lines.length - 1];
    if (safe === '<teks>' && line[line.length - 1] === safe) continue;
    const extra = safe.length + (line.length ? 1 : 0);
    if (length + extra > 500) break;
    line.push(safe);
    length += extra;
  }
  return lines.map((line) => line.join(' ')).join('\n').trim();
}

const SUMMARY_ENUMS = {
  kind: new Set(['command', 'greeting', 'unknown', 'ambiguous', 'clarify', 'read', 'search', 'write', 'menu', 'cancel', 'correction', 'failure', 'out-of-scope']),
  action: new Set(['task-add', 'task-edit', 'pj-add', 'pj-del']),
  section: new Set(['home', 'more', 'pj', 'task-form', 'practicum-form', 'practicum-options', 'task-manage', 'guide:pj-add', 'guide:tugas-del', 'guide:tugas-edit', 'guide:tugas-done']),
  field: new Set(['judul', 'matkul', 'deadline', 'link', 'catatan']),
  missing: new Set(['date', 'time']),
  type: new Set(['reguler', 'harian']),
  topic: new Set(['task', 'practical', 'summary']),
  command: new Set(['tugas', 'tugasadd', 'tugasharian', 'tugas-add', 'tugas-edit', 'tugas-done', 'tugas-del', 'praktikum', 'praktikumadd', 'praktikum-add', 'praktikum-edit', 'praktikum-del', 'praktikum-skip', 'praktikum-on', 'praktikum-off', 'jadwal', 'rekap', 'pj', 'pj-add', 'pj-del', 'alias', 'alias-add', 'alias-del', 'akses', 'onlypj', 'onlyadmin', 'pengumuman', 'menu', 'start', 'dashboard', 'ping', 'calc', 'owner', 'id'])
};
function summarizeParsed(intent) {
  if (intent === undefined || intent === null) return {};
  if (typeof intent !== 'object' || Array.isArray(intent)) throw invalid();
  safeTree(intent);
  const result = {};
  for (const [key, allowed] of Object.entries(SUMMARY_ENUMS)) {
    if (Object.hasOwn(intent, key) && allowed.has(intent[key])) result[key] = intent[key];
  }
  if (intent.kind === 'command' && SUMMARY_ENUMS.command.has(intent.action)) result.command = intent.action;
  if (!result.topic && SUMMARY_ENUMS.topic.has(intent.context?.topic)) result.topic = intent.context.topic;
  for (const key of ['searchDetail', 'ambiguous', 'requiresConfirmation', 'hasTaskId', 'hasCourse', 'hasDate', 'hasRange']) {
    if (Object.hasOwn(intent, key) && typeof intent[key] === 'boolean') result[key] = intent[key];
  }
  if (intent.context) {
    for (const [key, field] of [['hasTaskId', 'id'], ['hasCourse', 'course'], ['hasDate', 'date'], ['hasRange', 'range']]) {
      if (Object.hasOwn(intent.context, field)) result[key] = Boolean(intent.context[field]);
    }
  }
  return result;
}

function groupId(group) {
  if (typeof group !== 'string' || !/^\d+(?:-\d+)?@g\.us$/.test(group)) throw invalid();
  return group;
}
function actorId(actor) {
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 256) throw invalid();
  return actor;
}
function sampleId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) throw invalid();
  return id;
}
function publicSample(row) {
  return { id: row.id, kind: row.kind, input: row.input, parsed: { ...row.parsed },
    ...(row.expected !== undefined ? { expected: row.expected } : {}),
    ...(row.review ? { review: { ...row.review } } : {}), createdAt: row.createdAt };
}

function createEvaluationStore({ directory, clock = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || typeof clock !== 'function') throw invalid();
  const root = path.resolve(directory);
  const file = path.join(root, 'evaluation.json');
  const keyFile = path.join(root, 'evaluation.key');

  function now() {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw invalid();
    return value;
  }
  function ensureDirectory() {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.chmodSync(root, 0o700);
  }
  function flushDirectory() {
    if (process.platform === 'win32') return;
    const descriptor = fs.openSync(root, 'r');
    try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
  }
  function atomicWrite(records) {
    const temporary = path.join(root, `evaluation.${randomUUID()}.tmp`);
    let descriptor;
    try {
      ensureDirectory();
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, `${JSON.stringify({ version: 1, records })}\n`, 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporary, file);
      flushDirectory();
    } catch {
      if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch { /* Preserve failure. */ } }
      try { fs.unlinkSync(temporary); } catch { /* Destination is never removed. */ }
      throw unavailable();
    }
  }
  function readKey(create = false) {
    try {
      let contents;
      try { contents = fs.readFileSync(keyFile, 'utf8'); }
      catch (error) {
        if (error.code !== 'ENOENT' || !create) throw error;
        ensureDirectory();
        const key = randomBytes(32).toString('hex');
        let descriptor;
        try {
          descriptor = fs.openSync(keyFile, 'wx', 0o600);
          fs.writeFileSync(descriptor, key, 'utf8');
          fs.fsyncSync(descriptor);
        } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
        flushDirectory();
        contents = fs.readFileSync(keyFile, 'utf8');
      }
      if (!/^[a-f0-9]{64}$/.test(contents)) throw invalid();
      fs.chmodSync(keyFile, 0o600);
      return Buffer.from(contents, 'hex');
    } catch { throw unavailable(); }
  }
  function pseudonym(key, domain, value) {
    return createHmac('sha256', key).update(`${domain}\0${value}`).digest('hex');
  }
  function readState() {
    let contents;
    try { contents = fs.readFileSync(file, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return { records: [], key: null };
      throw unavailable();
    }
    try {
      const data = JSON.parse(contents);
      safeTree(data);
      if (!data || Object.keys(data).sort().join(',') !== 'records,version' || data.version !== 1 || !Array.isArray(data.records)) throw invalid();
      const seen = new Set();
      for (const row of data.records) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid();
        if (Object.keys(row).some((key) => !['id', 'group', 'actor', 'kind', 'input', 'parsed', 'expected', 'review', 'createdAt'].includes(key))) throw invalid();
        sampleId(row.id);
        if (seen.has(row.id)) throw invalid();
        seen.add(row.id);
        if (!/^[a-f0-9]{64}$/.test(row.group) || !/^[a-f0-9]{64}$/.test(row.actor) || !KINDS.has(row.kind)) throw invalid();
        if (typeof row.input !== 'string' || row.input !== redactTemplate(row.input) || row.input.length > 500) throw invalid();
        if (!row.parsed || JSON.stringify(row.parsed) !== JSON.stringify(summarizeParsed(row.parsed))) throw invalid();
        if (row.expected !== undefined && (typeof row.expected !== 'string' || row.expected !== redactTemplate(row.expected) || row.expected.length > 500)) throw invalid();
        if (!Number.isSafeInteger(row.createdAt) || row.createdAt < 0) throw invalid();
        if (row.review && (Object.keys(row.review).sort().join(',') !== 'label,reviewedAt' || !LABELS.has(row.review.label) || !Number.isSafeInteger(row.review.reviewedAt) || row.review.reviewedAt < 0)) throw invalid();
        if (row.review !== undefined && (!row.review || typeof row.review !== 'object' || Array.isArray(row.review))) throw invalid();
      }
      const key = readKey();
      fs.chmodSync(root, 0o700);
      fs.chmodSync(file, 0o600);
      return { records: data.records, key };
    } catch { throw unavailable(); }
  }
  function retained(records, timestamp) {
    const counts = new Map();
    // Stable sort makes the newest insertion win when the clock has not moved.
    const sorted = records.filter((row) => row.createdAt > timestamp - RETENTION_MS)
      .sort((a, b) => a.createdAt - b.createdAt);
    const result = [];
    for (let index = sorted.length - 1; index >= 0 && result.length < 2000; index--) {
      const row = sorted[index];
      const count = counts.get(row.group) || 0;
      if (count < 200) { result.push(row); counts.set(row.group, count + 1); }
    }
    return result.reverse();
  }
  function access(group) {
    groupId(group);
    const timestamp = now();
    const state = readState();
    const records = retained(state.records, timestamp);
    if (records.length !== state.records.length) atomicWrite(records);
    return { records, hash: state.key ? pseudonym(state.key, 'group', group) : null, timestamp };
  }
  function list(group) {
    const { records, hash } = access(group);
    return records.filter((row) => row.group === hash).map(publicSample);
  }
  function get(group, id) {
    sampleId(id);
    return list(group).find((row) => row.id === id) || null;
  }
  function add(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw invalid();
    safeTree(options);
    const group = groupId(options.group), actor = actorId(options.actor);
    if (!KINDS.has(options.kind) || typeof options.input !== 'string' || (options.expected !== undefined && typeof options.expected !== 'string')) throw invalid();
    const sample = { id: randomUUID(), kind: options.kind, input: redactTemplate(options.input), parsed: summarizeParsed(options.parsed),
      ...(options.expected !== undefined ? { expected: redactTemplate(options.expected) } : {}), createdAt: now() };
    const state = readState();
    const key = state.key || readKey(true);
    const row = { ...sample, group: pseudonym(key, 'group', group), actor: pseudonym(key, 'actor', `${group}\0${actor}`) };
    atomicWrite(retained([...state.records, row], sample.createdAt));
    return publicSample(row);
  }
  function review(group, id, label) {
    groupId(group); sampleId(id);
    if (!LABELS.has(label)) throw invalid();
    const { records, hash, timestamp } = access(group);
    const row = records.find((entry) => entry.group === hash && entry.id === id);
    if (!row) return null;
    row.review = { label, reviewedAt: timestamp };
    atomicWrite(records);
    return publicSample(row);
  }
  function purgeGroup(group) {
    const { records, hash } = access(group);
    const remaining = records.filter((row) => row.group !== hash);
    if (remaining.length !== records.length) atomicWrite(remaining);
    return records.length - remaining.length;
  }
  function prune() {
    const timestamp = now(), state = readState();
    const records = retained(state.records, timestamp);
    if (records.length !== state.records.length) atomicWrite(records);
    return state.records.length - records.length;
  }
  return { add, list, get, review, purgeGroup, prune, exportRows: list };
}

module.exports = { createEvaluationStore, redactTemplate, summarizeParsed };
