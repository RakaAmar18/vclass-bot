const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { normalizeIdentity } = require('../identity');
const { parseDeadline } = require('./academicTime');

const LIMITS = Object.freeze({ users: 1000, itemsPerUser: 100, title: 200, text: 4000, fileBytes: 4 * 1024 * 1024 });
const CATEGORIES = new Set(['agenda', 'note', 'study-target']);
const unavailable = () => new Error('Penyimpanan pribadi tidak tersedia atau rusak. Data lama tidak direset; perubahan belum dapat dipastikan tersimpan.');
function privateId(value) {
  const id = normalizeIdentity(value);
  if (!id || id !== value) throw new Error('Identitas pribadi tidak valid.');
  return id;
}
function timestamp(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Waktu tidak valid.');
  return value;
}
function keys(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== [...expected].sort().join(',')) throw unavailable();
}
function content(data) {
  keys(data, ['category', 'title', 'text', 'dueAt']);
  if (!CATEGORIES.has(data.category) || typeof data.title !== 'string' || !data.title.trim()
    || data.title.length > LIMITS.title || typeof data.text !== 'string' || data.text.length > LIMITS.text
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(data.title + data.text)) throw new Error('Isi pribadi tidak valid atau melebihi batas (judul 200, rincian 4000 karakter).');
  if (data.dueAt !== null) {
    if (typeof data.dueAt !== 'string' || parseDeadline(data.dueAt)?.format('YYYY-MM-DD HH:mm [WIB]') !== data.dueAt) throw new Error('Deadline pribadi harus YYYY-MM-DD HH:mm WIB.');
  }
  return { category: data.category, title: data.title.trim(), text: data.text, dueAt: data.dueAt };
}
function validate(state) {
  keys(state, ['version', 'users']);
  if (state.version !== 1 || !Array.isArray(state.users) || state.users.length > LIMITS.users) throw unavailable();
  const actors = new Set();
  for (const user of state.users) {
    keys(user, ['actor', 'recipient', 'nextId', 'items']);
    privateId(user.actor); privateId(user.recipient);
    if (user.actor.endsWith('@lid') && user.actor !== user.recipient) throw unavailable();
    if (user.recipient.endsWith('@s.whatsapp.net') && user.actor !== user.recipient) throw unavailable();
    if (actors.has(user.actor) || !Number.isSafeInteger(user.nextId) || user.nextId < 1
      || !Array.isArray(user.items) || user.items.length > LIMITS.itemsPerUser) throw unavailable();
    actors.add(user.actor);
    const ids = new Set();
    for (const item of user.items) {
      keys(item, ['id', 'category', 'title', 'text', 'dueAt', 'done', 'createdAt', 'updatedAt', 'remindedAt']);
      content({ category: item.category, title: item.title, text: item.text, dueAt: item.dueAt });
      if (!Number.isSafeInteger(item.id) || item.id < 1 || item.id >= user.nextId || ids.has(item.id) || typeof item.done !== 'boolean') throw unavailable();
      ids.add(item.id); timestamp(item.createdAt); timestamp(item.updatedAt);
      if (item.remindedAt !== null) { timestamp(item.remindedAt); if (!item.dueAt) throw unavailable(); }
    }
  }
  return state;
}

// One bot process owns this file. Every mutation rereads and atomically replaces the
// bounded snapshot; JSON corruption is never treated as an empty account.
function createPersonalStore({ directory = process.env.VCLASS_DATA_DIR || path.join(__dirname, '..', 'database'), clock = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || typeof clock !== 'function') throw new Error('Konfigurasi penyimpanan pribadi tidak valid.');
  const root = path.resolve(directory);
  const file = path.join(root, 'personal.json');
  function readState() {
    try {
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > LIMITS.fileBytes) throw unavailable();
      fs.chmodSync(file, 0o600);
      return validate(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, users: [] };
      throw unavailable();
    }
  }
  function persist(state) {
    validate(state);
    const encoded = `${JSON.stringify(state)}\n`;
    if (Buffer.byteLength(encoded) > LIMITS.fileBytes) throw new Error('Kapasitas penyimpanan pribadi penuh; data lama tidak berubah.');
    const temp = path.join(root, `.personal-${randomUUID()}.tmp`);
    let fd;
    try {
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      fd = fs.openSync(temp, 'wx', 0o600);
      fs.writeFileSync(fd, encoded, 'utf8'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      fs.renameSync(temp, file);
      if (process.platform !== 'win32') {
        const dir = fs.openSync(root, 'r');
        try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
      }
    } catch {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* Keep original error. */ } }
      try { fs.unlinkSync(temp); } catch { /* Never remove the destination. */ }
      throw unavailable();
    }
  }
  function account(state, actor, create = false, recipient = actor) {
    privateId(actor); privateId(recipient);
    if ((actor.endsWith('@lid') || recipient.endsWith('@s.whatsapp.net')) && actor !== recipient) throw new Error('Penerima pribadi tidak cocok.');
    let user = state.users.find((row) => row.actor === actor);
    if (!user && create) {
      if (state.users.length >= LIMITS.users) throw new Error('Kapasitas akun pribadi penuh.');
      user = { actor, recipient, nextId: 1, items: [] }; state.users.push(user);
    }
    return user;
  }
  function mutate(actor, operation, recipient) {
    const state = readState(), user = account(state, actor, true, recipient || actor);
    const result = operation(user); persist(state); return result;
  }
  function idNumber(id) {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('ID pribadi harus angka positif.');
    return id;
  }
  function find(user, id) {
    idNumber(id);
    const item = user.items.find((row) => row.id === id);
    if (!item) throw new Error('Item pribadi tidak ditemukan pada akunmu.');
    return item;
  }
  return {
    file,
    list(actor, category) {
      if (category !== undefined && !CATEGORIES.has(category)) throw new Error('Kategori tidak valid.');
      const user = account(readState(), actor);
      return (user?.items || []).filter((item) => !category || item.category === category).map((item) => ({ ...item }));
    },
    get(actor, id) { const user = account(readState(), actor); return { ...find(user || { items: [] }, id) }; },
    add(actor, recipient, data) {
      const fields = content(data), at = timestamp(clock());
      return mutate(actor, (user) => {
        if (user.items.length >= LIMITS.itemsPerUser || user.nextId >= Number.MAX_SAFE_INTEGER) throw new Error('Batas 100 item pribadi tercapai. Hapus item milikmu dahulu.');
        const item = { id: user.nextId++, ...fields, done: false, createdAt: at, updatedAt: at, remindedAt: null };
        user.recipient = recipient; user.items.push(item); return { ...item };
      }, recipient);
    },
    update(actor, id, patch, recipient = actor) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length
        || Object.keys(patch).some((key) => !['title', 'text', 'dueAt', 'done'].includes(key))
        || (Object.hasOwn(patch, 'done') && typeof patch.done !== 'boolean')) throw new Error('Perubahan item tidak valid.');
      return mutate(actor, (user) => {
        const item = find(user, id);
        const fields = content({ category: item.category, title: patch.title ?? item.title, text: patch.text ?? item.text,
          dueAt: Object.hasOwn(patch, 'dueAt') ? patch.dueAt : item.dueAt });
        if (fields.dueAt !== item.dueAt) item.remindedAt = null;
        Object.assign(item, fields, { done: patch.done ?? item.done, updatedAt: timestamp(clock()) });
        user.recipient = recipient; return { ...item };
      }, recipient);
    },
    remove(actor, id) { return mutate(actor, (user) => { const item = find(user, id); user.items.splice(user.items.indexOf(item), 1); return { ...item }; }); },
    reset(actor) { return mutate(actor, (user) => { const count = user.items.length; user.items = []; return count; }); },
    export(actor) { return { version: 1, exportedAt: timestamp(clock()), items: this.list(actor) }; },
    due(at = clock()) {
      timestamp(at);
      return readState().users.flatMap((user) => user.items.filter((item) => !item.done && item.dueAt && item.remindedAt === null
        && parseDeadline(item.dueAt).valueOf() <= at).map((item) => ({ actor: user.actor, recipient: user.recipient, item: { ...item } })));
    },
    acknowledge(actor, id, dueAt, at = clock()) {
      return mutate(actor, (user) => {
        const item = find(user, id);
        if (item.dueAt !== dueAt || item.done || item.remindedAt !== null) throw new Error('Pengingat berubah sebelum tanda terima disimpan.');
        item.remindedAt = timestamp(at); return { ...item };
      });
    }
  };
}
const personalStore = createPersonalStore();
module.exports = { createPersonalStore, personalStore, LIMITS };
