const { randomBytes } = require('node:crypto');
const { normalizeIdentity } = require('../identity');
const documents = require('./documentSummary');
const { createPublicSourceReader } = require('./publicSource');
const STOP = new Set('apa apakah bagaimana kenapa mengapa jelaskan menurut berdasarkan dalam materi dokumen artikel jurnal ini itu yang dan atau untuk dengan dari pada tentang saya aku kamu tolong bisa sebutkan kutipan terkait'.split(' '));
const words = (text, limit = 16) => [...new Set((String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((word) => word.length >= 3 && !STOP.has(word)))].slice(0, limit);
function unwrap(value) {
  let viewOnce = false;
  for (let n = 0; n < 5; n++) {
    if (value?.viewOnceMessage || value?.viewOnceMessageV2 || value?.viewOnceMessageV2Extension) viewOnce = true;
    const inner = value?.ephemeralMessage?.message || value?.documentWithCaptionMessage?.message;
    if (!inner) break;
    value = inner;
  }
  const result = value || {};
  return viewOnce ? { ...result, viewOnceMessage: result.viewOnceMessage || { message: result } } : result;
}
function uploadedSource(ctx) {
  const message = unwrap(ctx.message);
  const info = message.extendedTextMessage?.contextInfo || message.imageMessage?.contextInfo || message.documentMessage?.contextInfo || {};
  const quoted = unwrap(info.quotedMessage);
  return message.imageMessage || message.documentMessage || message.viewOnceMessage || message.viewOnceMessageV2 ? message : quoted;
}
function aliases(ctx) { return [...new Set([ctx.sender, ...(ctx.senderAliases || [])].map(normalizeIdentity).filter(Boolean))]; }

function relatedQuotes(pages, question) {
  const terms = words(question);
  if (!terms.length) return { text: 'Sebut istilah atau pertanyaan yang lebih spesifik agar aku dapat menemukan kutipan sumber.' };
  const candidates = [];
  for (const page of pages) for (const sentence of page.text.split(/(?<=[.!?])\s+|\n+/u)) {
    const text = sentence.replace(/\s+/g, ' ').trim();
    if (text.length < 20 || text.length > 1800) continue;
    const tokens = new Set(words(text, Infinity));
    const score = terms.filter((term) => tokens.has(term)).length;
    if (score >= Math.min(2, terms.length)) candidates.push({ text, page: page.number, score });
  }
  const seen = new Set();
  const selected = candidates.sort((a, b) => b.score - a.score).filter((row) => !seen.has(row.text) && seen.add(row.text)).slice(0, 2);
  if (!selected.length) return { text: 'Belum menemukan kutipan yang cukup cocok dalam sumber yang dibaca. Coba istilah yang dipakai dokumen; aku tidak mengarang jawabannya.' };
  return { text: '*Kutipan terkait dari sumber*\n\n' + selected.map((row) => `• [hal./bagian ${row.page || 1}] ${row.text}`).join('\n\n') + '\n\nKecocokan kata kunci, bukan penjelasan generatif atau verifikasi kebenaran sumber.' };
}

function createSourceReading({ clock = Date.now, readPublic = createPublicSourceReader(), documentTools = documents } = {}) {
  const cache = new Map(); let bytes = 0, busy = 0;
  function remove(id) { const row = cache.get(id); if (!row) return; clearTimeout(row.timer); bytes -= row.bytes; cache.delete(id); }
  function remember(socket, ctx, source) {
    if (!Array.isArray(source.pages) || !source.pages.length || source.pages.some((page) => typeof page.text !== 'string')) throw new Error('Sumber tidak memiliki teks yang bisa dibaca.');
    const size = source.pages.reduce((n, page) => n + Buffer.byteLength(page.text, 'utf8') + 256, 1024);
    if (size > 16 * 1024 * 1024) throw new Error('Sumber melebihi budget cache teks.');
    for (const [id, row] of cache) if (row.expires <= clock()) remove(id);
    while (cache.size >= 64 || bytes + size > 16 * 1024 * 1024) remove(cache.keys().next().value);
    const id = randomBytes(16).toString('hex');
    const row = { source, from: ctx.from, aliases: aliases(ctx), socket, bytes: size, expires: clock() + 10 * 60 * 1000 };
    row.timer = setTimeout(() => remove(id), 10 * 60 * 1000); row.timer.unref?.();
    cache.set(id, row); bytes += size;
    return id;
  }
  function previous(socket, ctx, reference) {
    const row = cache.get(reference);
    if (!row || row.expires <= clock()) { if (row) remove(reference); return null; }
    if (row.socket !== socket || row.from !== ctx.from || !aliases(ctx).some((id) => row.aliases.includes(id))) return null;
    return row.source;
  }
  async function extractUploaded(ctx) {
    const source = uploadedSource(ctx);
    if (source.viewOnceMessage || source.viewOnceMessageV2 || source.viewOnceMessageV2Extension || source.imageMessage?.viewOnce || source.documentMessage?.viewOnce) throw new Error('Media sekali lihat tidak dibaca atau disimpan. Kirim lampiran biasa bila memang boleh diproses.');
    if (source.imageMessage) return { title: 'Foto yang kamu pilih', pages: await documentTools.extractImage(await documentTools.downloadImage(source.imageMessage)), scope: 'teks hasil OCR lokal; angka/ejaan perlu diperiksa' };
    if (source.documentMessage) return { title: 'PDF yang kamu pilih', pages: await documentTools.extractPdf(await documentTools.downloadPdf(source.documentMessage)), scope: 'teks PDF; halaman scan memakai OCR lokal' };
    const text = source.conversation || source.extendedTextMessage?.text;
    if (!text) throw new Error('Balas pesan teks, PDF atau foto yang ingin dibaca. Caption bukan isi foto.');
    if (text.length > 120000) throw new Error('Materi maksimal 120.000 karakter.');
    return { title: 'Pesan teks yang kamu pilih', pages: [{ number: 1, text }], scope: 'teks pesan terpilih' };
  }
  function describe(source) {
    const warnings = [...new Set(source.pages.filter((page) => page.extraction === 'ocr').map((page) => page.warning || 'OCR lokal dapat salah membaca angka/ejaan. Periksa dengan sumber asli.'))];
    return `\n\nSumber: ${source.title}${source.url ? '\n' + source.url : ''}\nCakupan: ${source.scope}` + (warnings.length ? '\n' + warnings.join('\n') : '');
  }
  async function answer(socket, ctx, intent, prior) {
    if (busy >= 2) throw new Error('Dua pembacaan sumber sedang diproses. Coba lagi setelah selesai.');
    busy++;
    try {
      let source, reference;
      if (intent.url) source = await readPublic(intent.url);
      else if (intent.hasSource) source = await extractUploaded(ctx);
      else { reference = prior?.sourceRef; source = previous(socket, ctx, reference); }
      if (!source) throw new Error('Konteks sumber sudah tidak tersedia atau bukan milik percakapan ini. Balas sumber aslinya lagi.');
      if (!reference) reference = remember(socket, ctx, source);
      let result;
      if (intent.mode === 'question') result = relatedQuotes(source.pages, intent.question);
      else if (intent.mode === 'read' || intent.mode === 'math-preview') {
        const preview = source.pages.map((page) => `[hal./bagian ${page.number || 1}] ${page.text}`).join('\n\n');
        result = { text: '*Teks sumber*\n\n' + preview.slice(0, 2400) + (preview.length > 2400 ? '\n\nPratinjau dipotong; rangkuman/pertanyaan tetap memakai teks yang tersimpan dalam batas.' : '') };
        if (intent.mode === 'math-preview') result.text += '\n\nPeriksa dulu angka dan teksnya. Jika benar, balas "hitung dari teks ini". Aku tidak menebak isi diagram atau simbol yang tidak terbaca.';
      } else result = documentTools.summarize(source.pages, intent.count || 5);
      return { text: result.text + describe(source), context: { topic: result.selected ? 'summary-extract' : 'document', sourceRef: reference, ...(result.selected ? { excerpts: result.selected } : {}) } };
    } finally { busy--; }
  }
  return { answer, remember, previous, describe, relatedQuotes, extractUploaded };
}

const sourceReading = createSourceReading();
module.exports = { createSourceReading, sourceReading, relatedQuotes, uploadedSource };
