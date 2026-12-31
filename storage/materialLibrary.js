const { createDriveClient, FOLDER, DOC } = require('./driveClient');
const { extractPdf, summarize } = require('./documentSummary');
const STOP = new Set('apa apakah itu yang dan atau di ke dari untuk dengan pada ini saya aku tolong cari carikan materi file pdf txt dokumen menurut jelaskan tentang matkul mata kuliah rangkum ringkas'.split(' '));
const termsOf = (text, limit = 8) => [...new Set((String(text).normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((s) => s.length >= 2 && !STOP.has(s)))].slice(0, limit);
const linkOf = (file) => `https://drive.google.com/open?id=${file.id}`;
const clean = (text) => String(text).replace(/[\u0000-\u001f\u200e\u200f\u202a-\u202e*_~`]/g, ' ').replace(/\s+/g, ' ').trim();

function createMaterialLibrary({ db, drive = createDriveClient(), clock = Date.now } = {}) {
  const cache = new Map(); let cacheBytes = 0;
  const binding = (group) => db.getMaterialBindings().find((row) => row.group === group)?.folder;
  function current(group, expected) {
    const folder = binding(group);
    if (!folder) throw new Error(expected ? 'Folder materi grup sudah dilepas. Cari ulang dari grup ini.' : 'Folder materi grup belum dihubungkan. Admin dapat mengajukan folder melalui .materi hubungkan <tautan>.');
    if (expected && (folder.id !== expected.id || folder.revision !== expected.revision)) throw new Error('Folder materi grup berubah. Cari ulang dari grup ini.');
    return folder;
  }
  function drop(group) {
    for (const [key, row] of cache) if (row.expires <= clock() || group && row.group === group) { cache.delete(key); cacheBytes -= row.bytes; }
  }
  function forbidden(group) { return new Set(db.getMaterialBindings().filter((row) => row.group !== group).map((row) => row.folder.id)); }
  const policy = () => db.getMaterialBindings().map((row) => `${row.group}:${row.folder.id}:${row.folder.revision}`).sort().join('|');
  function samePolicy(expected) {
    if (policy() !== expected) throw new Error('Pengaturan folder kelas berubah saat diperiksa. Cari ulang agar cakupan tetap aman.');
  }
  async function within(group, folder, file, signal) {
    const blocked = forbidden(group), stamp = policy(), visited = new Set(); let node = file;
    for (let depth = 0; depth <= 6; depth++) {
      if (node.trashed || node.mimeType === 'application/vnd.google-apps.shortcut' || blocked.has(node.id)) throw new Error('Materi berada di luar folder yang diizinkan untuk grup ini.');
      if (node.id === folder.id) { samePolicy(stamp); current(group, folder); return; }
      if (!Array.isArray(node.parents) || node.parents.length !== 1 || visited.has(node.id)) break;
      visited.add(node.id); node = await drive.get(node.parents[0], signal);
    }
    throw new Error('Materi tidak lagi berada dalam folder kelas ini, atau struktur folder terlalu dalam.');
  }
  async function catalog(group, folder, signal) {
    const root = await drive.get(folder.id, signal);
    if (root.mimeType !== FOLDER || root.trashed) throw new Error('Folder materi tidak tersedia.');
    const queue = [{ file: root, path: '', depth: 0 }], seen = new Set(), fileIds = new Set(), files = [], folders = [];
    while (queue.length) {
      const item = queue.shift();
      if (seen.has(item.file.id) || forbidden(group).has(item.file.id)) continue;
      if (item.depth > 5 || seen.size >= 20) throw new Error('Folder materi terlalu luas: maksimal 20 folder dan kedalaman 5. Pisahkan materi yang tidak diperlukan.');
      await within(group, folder, item.depth ? await drive.get(item.file.id, signal) : item.file, signal);
      seen.add(item.file.id); folders.push(item.file.id);
      let token; const pages = new Set();
      do {
        const result = await drive.list(item.file.id, { token, signal });
        const blocked = forbidden(group);
        for (const file of result.files) {
          if (file.trashed || file.mimeType === 'application/vnd.google-apps.shortcut' || blocked.has(file.id)) continue;
          if (!file.parents?.includes(item.file.id)) throw new Error('Cakupan hasil Drive tidak sesuai folder yang diminta.');
          if (file.mimeType === FOLDER) queue.push({ file, path: `${item.path} ${file.name}`.trim(), depth: item.depth + 1 });
          else if (!fileIds.has(file.id)) { fileIds.add(file.id); files.push({ ...file, coursePath: item.path }); if (files.length > 200) throw new Error('Folder materi maksimal 200 file. Persempit folder yang dihubungkan.'); }
        }
        token = result.next;
        if (token && (pages.has(token) || pages.size >= 5)) throw new Error('Daftar Drive belum dapat diselesaikan dalam batas halaman.');
        if (token) pages.add(token);
      } while (token);
    }
    current(group, folder);
    return { files, folders };
  }
  async function search(group, query) {
    if (typeof query !== 'string' || query.length > 200) throw new Error('Pencarian materi maksimal 200 karakter.');
    const terms = termsOf(query);
    if (!terms.length) throw new Error('Sebut judul, matkul, atau kata kunci materi yang lebih spesifik.');
    const folder = current(group); const signal = AbortSignal.timeout(25000);
    const stamp = policy();
    const all = await catalog(group, folder, signal);
    const native = new Set(); let token; let pageCount = 0;
    do {
      const result = await drive.list(folder.id, { parents: all.folders, terms, token, signal });
      for (const file of result.files) native.add(file.id);
      token = result.next;
      if (++pageCount > 5) throw new Error('Hasil pencarian terlalu banyak. Perjelas kata kuncinya.');
    } while (token);
    const ranked = all.files.map((file) => {
      const title = new Set(termsOf(file.name, Infinity)), path = new Set(termsOf(file.coursePath, Infinity));
      const matches = terms.filter((t) => title.has(t) || path.has(t));
      return { file, score: matches.length * 2 + terms.filter((t) => title.has(t)).length + (native.has(file.id) ? 3 : 0), qualified: matches.length === terms.length || native.has(file.id) };
    }).filter((row) => row.qualified).sort((a, b) => b.score - a.score || a.file.name.localeCompare(b.file.name, 'id'));
    const results = [];
    for (const row of ranked.slice(0, 5)) {
      const fresh = await drive.get(row.file.id, signal);
      await within(group, folder, fresh, signal);
      results.push({ id: fresh.id, name: fresh.name, mimeType: fresh.mimeType, version: String(fresh.version || fresh.modifiedTime || ''), link: linkOf(fresh), coursePath: row.file.coursePath });
    }
    current(group, folder);
    samePolicy(stamp);
    return { folder, results, truncated: ranked.length > results.length };
  }
  async function metadata(group, id, expectedFolder) {
    const folder = current(group, expectedFolder), signal = AbortSignal.timeout(15000);
    const file = await drive.get(id, signal);
    await within(group, folder, file, signal);
    return { file, folder };
  }

  async function pages(group, id, expectedFolder) {
    const folder = current(group, expectedFolder); const signal = AbortSignal.timeout(25000);
    const stamp = policy();
    try {
      const file = await drive.get(id, signal); await within(group, folder, file, signal);
      if (file.capabilities?.canDownload !== true) throw new Error('Pemilik Drive tidak mengizinkan ekstraksi materi ini.');
      const version = String(file.version || file.modifiedTime || '');
      if (!version) throw new Error('Versi materi belum tersedia untuk pemeriksaan cache.');
      drop(); const key = `${group}:${folder.revision}:${id}:${version}`;
      let extracted = cache.get(key)?.pages;
      if (!extracted) {
        const content = await drive.content(file, signal);
        if (file.mimeType === 'application/pdf' || file.mimeType === DOC) extracted = await extractPdf(content);
        else {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(content);
          if (text.length > 120000) throw new Error('Teks materi melebihi 120.000 karakter.');
          extracted = [{ number: 1, text }];
        }
      }
      const after = await drive.get(id, signal); await within(group, folder, after, signal);
      if (after.capabilities?.canDownload !== true || String(after.version || after.modifiedTime || '') !== version) throw new Error('Materi/izin berubah saat dibaca. Cari ulang agar tidak memakai versi lama.');
      if (!cache.has(key)) {
        const bytes = JSON.stringify(extracted).length * 2 + 8192;
        while (cache.size && cacheBytes + bytes > 16 * 1024 * 1024) { const first = cache.keys().next().value; cacheBytes -= cache.get(first).bytes; cache.delete(first); }
        if (bytes <= 16 * 1024 * 1024) { cache.set(key, { group, pages: extracted, bytes, expires: clock() + 10 * 60 * 1000 }); cacheBytes += bytes; }
      }
      current(group, folder);
      samePolicy(stamp);
      return { file: after, folder, pages: extracted };
    } catch (error) { drop(group); throw error; }
  }
  async function excerpt(group, id, expectedFolder, question) {
    const result = await pages(group, id, expectedFolder);
    const terms = termsOf(question);
    if (!terms.length || terms.length === 1 && terms[0].length < 3) throw new Error('Sebut istilah yang lebih spesifik agar kutipan tidak asal cocok.');
    const candidates = [];
    for (const page of result.pages) {
      for (const part of page.text.split(/(?<=[.!?])\s+|\n+/u)) {
        const text = part.replace(/\s+/g, ' ').trim(); if (text.length < 20 || text.length > 1200) continue;
        const tokens = new Set(termsOf(text, Infinity)); const score = terms.filter((t) => tokens.has(t)).length;
        if (score >= Math.min(2, terms.length)) candidates.push({ text, page: page.number, score });
      }
    }
    const chosen = [...new Map(candidates.sort((a, b) => b.score - a.score).map((s) => [s.text, s])).values()].slice(0, 2);
    if (!chosen.length) throw new Error('Belum ada kutipan yang cukup cocok di materi itu. Perjelas istilahnya; aku tidak mengarang jawaban.');
    return { text: `*Kutipan terkait · ${clean(result.file.name)}*\n\n` + chosen.map((s) => `• [hal. ${s.page}] ${s.text}`).join('\n\n')
      + `\n\n${linkOf(result.file)}\nKutipan sumber, bukan kesimpulan AI atau jaminan menjawab seluruh pertanyaan.`, folder: result.folder };
  }
  async function summary(group, id, expectedFolder, count = 5) {
    const result = await pages(group, id, expectedFolder);
    return { text: `${summarize(result.pages, count).text}\n\nSumber: ${clean(result.file.name)}\n${linkOf(result.file)}`, folder: result.folder };
  }
  return { search, metadata, pages, excerpt, summary, clear: drop, status: drive.status, drive };
}

module.exports = { createMaterialLibrary, termsOf, linkOf, clean };
