const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const { extractImage, completePdf, validateImageBuffer, MAX_IMAGE_BYTES, OCR_WARNING } = require('./ocrText');
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const STOP = new Set(('yang dan di ke dari ini itu adalah untuk dengan dalam pada sebagai atau juga karena oleh akan telah sudah dapat bisa tidak sebuah suatu para saat agar lebih hanya maka jika serta yaitu ada kita saya kamu mereka nya the a an of to in and is are for with').split(' '));

function summarize(pages, count = 5) {
  if (typeof pages === 'string') pages = [{ text: pages }];
  if (!Array.isArray(pages) || !pages.length || pages.some((p) => typeof p.text !== 'string')) throw new Error('Materi teks belum tersedia.');
  if (pages.reduce((n, p) => n + p.text.length, 0) > 120000) throw new Error('Materi maksimal 120.000 karakter. Kirim bagian yang lebih pendek.');
  if (!Number.isInteger(count) || count < 1 || count > 7) throw new Error('Jumlah poin harus 1 sampai 7.');
  const sentences = [], seen = new Set(), frequencies = new Map();
  for (const page of pages) {
    const parts = page.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').split(/(?<=[.!?])\s+|\n+/u);
    for (const part of parts) {
      const text = part.replace(/\s+/g, ' ').trim();
      const key = text.toLocaleLowerCase('id');
      if (text.length < 20 || seen.has(key)) continue;
      if (text.length > 2000) throw new Error('Ada paragraf tanpa pemisah kalimat yang terlalu panjang. Kirim bagian lebih pendek.');
      // 120,000 input characters and a 20-character minimum already bound
      // the candidate count to at most 6,000; scoring is not pairwise.
      seen.add(key);
      const terms = [...new Set((key.match(/[\p{L}\p{N}]+/gu) || []).filter((word) => word.length > 2 && !STOP.has(word)))];
      for (const word of terms) frequencies.set(word, (frequencies.get(word) || 0) + 1);
      sentences.push({ text, terms, page: page.number, order: sentences.length });
    }
  }
  if (!sentences.length) throw new Error('Teks terlalu sedikit untuk dirangkum. Kirim materi yang berisi beberapa kalimat.');
  for (const s of sentences) s.score = s.terms.reduce((n, word) => n + Math.log1p(frequencies.get(word)), 0) / Math.sqrt(Math.max(1, s.terms.length));
  const ranked = [...sentences].sort((a, b) => b.score - a.score || a.order - b.order);
  const selected = []; let length = 0;
  for (const candidate of ranked) {
    if (selected.length >= count) break;
    if (length + candidate.text.length > 2800) continue;
    selected.push(candidate); length += candidate.text.length;
  }
  if (!selected.length) throw new Error('Kalimat terlalu panjang untuk balasan ringkas. Kirim bagian yang lebih pendek.');
  selected.sort((a, b) => a.order - b.order);
  return { text: '*Ringkasan ekstraktif*\n\n' + selected.map((s) => `• ${s.page ? `[hal. ${s.page}] ` : ''}${s.text}`).join('\n\n')
    + `\n\n${selected.length} kutipan dari ${sentences.length} kalimat sumber · ekstraktif, bukan verifikasi isi.`
    + (pages.some((page) => page.extraction === 'ocr') ? `\n\n${OCR_WARNING}` : ''),
    selected: selected.map(({ text, page }) => ({ text, page })), totalSentences: sentences.length };
}

let activePdf = false;
async function extractPdf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_PDF_BYTES || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('Kirim PDF asli, maksimal 8 MiB.');
  if (activePdf) throw new Error('Satu PDF sedang diproses. Coba lagi setelah selesai.');
  activePdf = true;
  const data = Uint8Array.from(buffer);
  let worker;
  try {
    worker = new Worker(path.join(__dirname, 'pdfTextWorker.js'), { workerData: { data }, transferList: [data.buffer], resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 } });
    const pages = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Pemrosesan PDF melebihi 12 detik. Kirim PDF lebih kecil.')), 12000);
      worker.once('message', (result) => { clearTimeout(timer); result.error ? reject(new Error(result.error)) : resolve(result.pages); });
      worker.once('error', () => { clearTimeout(timer); reject(new Error('PDF tidak dapat diproses dalam batas memori.')); });
      worker.once('exit', () => { clearTimeout(timer); reject(new Error('Pemrosesan PDF dihentikan sebelum menghasilkan teks.')); });
    });
    await worker.terminate(); worker = undefined;
    return await completePdf(buffer, pages);
  } finally { if (worker) await worker.terminate(); activePdf = false; }
}

async function downloadMedia(message, type) {
  const document = type === 'document';
  const label = document ? 'PDF' : 'foto JPEG/PNG';
  const limit = document ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
  const length = Number(message?.fileLength);
  if (!message || !(document ? message.mimetype === 'application/pdf' : ['image/jpeg', 'image/png'].includes(message.mimetype))
    || !Number.isSafeInteger(length) || length <= 0 || length > limit) throw new Error(`Kirim ${label} maksimal 8 MiB dengan ukuran file yang tersedia.`);
  // Reject encoded traversal/separators as well as literal traversal. Metadata URLs and filenames are never used.
  if (typeof message.directPath !== 'string' || !/^\/[\w/?=&.%-]+$/.test(message.directPath) || message.directPath.startsWith('//')
    || message.directPath.includes('..') || /%(?:2e|2f|5c|00|25)/i.test(message.directPath)
    || !(message.mediaKey instanceof Uint8Array) || message.mediaKey.length !== 32
    || !(message.fileSha256 instanceof Uint8Array) || message.fileSha256.length !== 32) throw new Error(`Metadata unduhan ${label} tidak lengkap atau tidak aman. Kirim ulang file asli.`);
  const { downloadContentFromMessage } = await import('@whiskeysockets/baileys');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let stream;
  const abort = () => stream?.destroy(new Error(`Unduhan ${label} melebihi 15 detik.`));
  controller.signal.addEventListener('abort', abort, { once: true });
  try {
    // Baileys builds https://mmg.whatsapp.net from directPath. Do not pass a user URL.
    stream = await downloadContentFromMessage({ directPath: message.directPath, mediaKey: message.mediaKey }, type,
      { options: { timeout: 15000, signal: controller.signal, maxRedirects: 0 } });
    if (controller.signal.aborted) throw new Error(`Unduhan ${label} melebihi 15 detik.`);
    const chunks = []; let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > limit || size > length) throw new Error(`Unduhan melebihi ukuran ${label} yang diizinkan.`);
      chunks.push(chunk);
    }
    const buffer = Buffer.concat(chunks, size);
    if (buffer.length !== length || !createHash('sha256').update(buffer).digest().equals(Buffer.from(message.fileSha256))) throw new Error(`Ukuran/checksum ${label} berbeda. Kirim ulang file.`);
    if (document) {
      if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('Kirim PDF asli, maksimal 8 MiB.');
    } else {
      validateImageBuffer(buffer);
      const png = buffer[0] === 137;
      if ((message.mimetype === 'image/png') !== png) throw new Error('Format foto berbeda dari metadata. Kirim ulang foto asli.');
    }
    return buffer;
  } finally {
    clearTimeout(timer); controller.signal.removeEventListener('abort', abort);
    if (stream) stream.destroy();
  }
}

async function downloadPdf(document) { return downloadMedia(document, 'document'); }
async function downloadImage(imageMessage) { return downloadMedia(imageMessage, 'image'); }

module.exports = { summarize, extractPdf, downloadPdf, extractImage, downloadImage };
