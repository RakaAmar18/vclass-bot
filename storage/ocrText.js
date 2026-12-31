const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 12 * 1000 * 1000;
const MAX_DIMENSION = 6000;
const MAX_SCANNED_PAGES = 3;
const MAX_TEXT = 120000;
const OCR_WARNING = 'Hasil OCR dapat salah; periksa foto/halaman asli. Tulisan tangan, diagram, dan rumus tidak dapat diandalkan.';
const CLEARER = 'OCR tidak menemukan cukup teks yang terbaca. Kirim foto/scan lebih jelas, tegak, terang, dan tidak terpotong.';

function validateImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_IMAGE_BYTES) throw new Error('Kirim foto JPEG/PNG asli maksimal 8 MiB.');
  const png = buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  if (!png && !jpeg) throw new Error('OCR foto hanya menerima JPEG atau PNG asli, bukan animasi/dokumen lain.');
}

async function readMetadata(buffer) {
  let sharp;
  try { sharp = require('sharp'); }
  catch { throw new Error('Prasyarat OCR belum tersedia: operator perlu memasang dependensi sharp.'); }
  try {
    const metadata = await sharp(buffer, { limitInputPixels: MAX_PIXELS, failOn: 'warning', sequentialRead: true }).metadata();
    if (!['jpeg', 'png'].includes(metadata.format) || (metadata.pages || 1) !== 1
      || !Number.isInteger(metadata.width) || !Number.isInteger(metadata.height)
      || metadata.width < 1 || metadata.height < 1 || metadata.width > MAX_DIMENSION || metadata.height > MAX_DIMENSION
      || metadata.width * metadata.height > MAX_PIXELS) throw new Error('dimensions');
    return metadata;
  } catch { throw new Error('Foto rusak atau terlalu besar: maksimal 6.000 piksel per sisi dan 12 megapiksel, satu gambar.'); }
}

function executable(name) {
  const key = name === 'tesseract' ? 'VCLASS_TESSERACT_PATH' : 'VCLASS_PDFTOPPM_PATH';
  const configured = process.env[key];
  if (configured && (!path.isAbsolute(configured) || /[\u0000\r\n]/.test(configured))) throw new Error(`Konfigurasi operator ${key} harus berupa path executable absolut.`);
  return configured || name;
}

// TSV word confidence is native Tesseract's estimate, NOT a probability of correctness.
function parseTsv(output) {
  const lines = output.toString('utf8').split(/\r?\n/);
  if (lines[0] !== 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext') throw new Error('Output OCR lokal tidak valid. Operator perlu memeriksa instalasi Tesseract.');
  const parts = []; let previousLine, confidenceSum = 0, characters = 0, reliable = 0, total = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const columns = lines[i].split('\t');
    if (columns[0] !== '5') continue;
    if (columns.length !== 12) throw new Error('Output OCR lokal tidak valid.');
    const confidence = Number(columns[10]);
    const word = columns[11].replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!word) continue;
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 100) throw new Error('Output OCR lokal tidak valid.');
    const line = columns.slice(1, 5).join(':');
    parts.push((parts.length ? (line === previousLine ? ' ' : '\n') : '') + word);
    previousLine = line;
    characters += word.length;
    if (characters > MAX_TEXT) throw new Error('Teks OCR melebihi 120.000 karakter. Kirim bagian yang lebih pendek.');
    confidenceSum += confidence; total++;
    if (confidence >= 50) reliable++;
  }
  const text = parts.join('');
  if (text.replace(/[^\p{L}\p{N}]/gu, '').length < 8 || !total || confidenceSum / total < 45 || reliable / total < 0.5) throw new Error(CLEARER);
  if (text.length > MAX_TEXT) throw new Error('Teks OCR melebihi 120.000 karakter. Kirim bagian yang lebih pendek.');
  return text;
}

function spawnNative(binary, args, options) {
  if (process.platform !== 'linux') return spawn(binary, args, options);
  // prlimit execs the native tool in-place, so killing this PID also kills the tool.
  const child = spawn('prlimit', ['--as=805306368', '--cpu=20', '--core=0', '--fsize=16777216', '--', binary, ...args], options);
  child.ocrResourceLimiter = true;
  return child;
}

function createOcr({ spawnImpl = spawnNative, metadataImpl = readMetadata, tempRoot = os.tmpdir(), processTimeoutMs = 20000, operationTimeoutMs = 90000 } = {}) {
  let active = false;
  async function operation(work) {
    if (active) throw new Error('OCR sedang memproses satu dokumen/foto. Coba lagi setelah selesai.');
    active = true;
    let directory;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), operationTimeoutMs);
    try {
      directory = await fs.mkdtemp(path.join(tempRoot, 'vclass-ocr-'));
      await fs.chmod(directory, 0o700);
      return await work(directory, controller.signal);
    } finally {
      clearTimeout(timer);
      try { if (directory) await fs.rm(directory, { recursive: true, force: true }); }
      finally { active = false; }
    }
  }

  function run(name, args, directory, signal, maxOutput) {
    if (signal.aborted) throw new Error('OCR melebihi batas waktu. Kirim bagian yang lebih kecil atau foto lebih jelas.');
    const binary = executable(name);
    return new Promise((resolve, reject) => {
      let child, failure, size = 0, stderrSize = 0, stderr = '';
      const chunks = [];
      const stop = (error) => { failure ||= error; if (child && !child.killed) child.kill('SIGKILL'); };
      const onAbort = () => stop(new Error('OCR melebihi batas waktu. Kirim bagian yang lebih kecil atau foto lebih jelas.'));
      let timer;
      try {
        child = spawnImpl(binary, args, { shell: false, windowsHide: true, cwd: directory,
          env: { ...process.env, OMP_THREAD_LIMIT: '1', OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1', TMPDIR: directory, TMP: directory, TEMP: directory },
          stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) { reject(new Error(`Prasyarat OCR gagal dijalankan: ${name}. Operator perlu memeriksa executable (${error.code || 'spawn'}).`)); return; }
      timer = setTimeout(() => stop(new Error('OCR melebihi batas waktu proses. Kirim bagian yang lebih kecil atau foto lebih jelas.')), processTimeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      child.stdout.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxOutput) stop(new Error('Output OCR/raster melebihi batas aman. Kirim bagian lebih kecil.'));
        else chunks.push(chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderrSize += chunk.length;
        if (stderrSize > 65536) stop(new Error('Proses OCR/raster menghasilkan terlalu banyak kesalahan. Kirim sumber lebih jelas.'));
        else stderr += chunk.toString('utf8');
      });
      child.stdout.once('error', () => stop(new Error('Aliran output OCR terputus. Kirim ulang sumber.')));
      child.stderr.once('error', () => stop(new Error('Aliran proses OCR terputus. Kirim ulang sumber.')));
      child.once('error', (error) => {
        failure ||= new Error(error.code === 'ENOENT'
          ? (child.ocrResourceLimiter ? 'Prasyarat OCR belum tersedia: operator perlu memasang util-linux (prlimit) untuk batas memori/CPU.'
            : `Prasyarat OCR belum tersedia: pasang ${name === 'tesseract' ? 'tesseract-ocr beserta bahasa eng dan ind' : 'poppler-utils (pdftoppm)'}, atau atur ${name === 'tesseract' ? 'VCLASS_TESSERACT_PATH' : 'VCLASS_PDFTOPPM_PATH'}.`)
          : `Proses OCR ${name} gagal dijalankan (${error.code || 'spawn'}).`);
      });
      // Wait for close, not exit: all pipes/process resources must be closed before cleanup/unlock.
      child.once('close', (code) => {
        clearTimeout(timer); signal.removeEventListener('abort', onAbort);
        if (failure) reject(failure);
        else if (child.ocrResourceLimiter && /failed to execute|No such file or directory/i.test(stderr)) reject(new Error(`Prasyarat OCR belum tersedia: periksa executable ${name}, instalasi ${name === 'tesseract' ? 'tesseract-ocr' : 'poppler-utils'}, dan path operator.`));
        else if (code !== 0) reject(new Error(name === 'tesseract' && /traineddata|Failed loading language|couldn't load any languages/i.test(stderr)
          ? 'Prasyarat OCR bahasa belum tersedia: operator perlu memasang tesseract-ocr-eng dan tesseract-ocr-ind.'
          : `OCR lokal ${name} gagal membaca sumber. Kirim foto/scan lebih jelas; operator dapat memeriksa instalasi native.`));
        else resolve(Buffer.concat(chunks, size));
      });
    });
  }

  async function recognize(buffer, number, directory, signal) {
    validateImageBuffer(buffer);
    await metadataImpl(buffer);
    if (signal.aborted) throw new Error('OCR melebihi batas waktu.');
    const filename = path.join(directory, `page-${number}.image`);
    await fs.writeFile(filename, buffer, { mode: 0o600, flag: 'wx' });
    try {
      const output = await run('tesseract', [filename, 'stdout', '-l', 'eng+ind', '--psm', '3', '-c', 'tessedit_create_tsv=1'], directory, signal, 4 * 1024 * 1024);
      return { number, text: parseTsv(output), extraction: 'ocr', warning: OCR_WARNING };
    } finally { await fs.rm(filename, { force: true }); }
  }

  async function extractImage(buffer) {
    validateImageBuffer(buffer);
    return operation(async (directory, signal) => [await recognize(buffer, 1, directory, signal)]);
  }

  async function completePdf(buffer, pages) {
    const scanned = pages.filter((page) => page.needsOcr);
    if (scanned.length > MAX_SCANNED_PAGES) throw new Error('PDF memerlukan OCR lebih dari batas 3 halaman scan. Kirim bagian maksimal 3 halaman scan; tidak ada hasil parsial.');
    if (!scanned.length) return pages.map(({ needsOcr, ...page }) => page);
    return operation(async (directory, signal) => {
      const filename = path.join(directory, 'source.pdf');
      await fs.writeFile(filename, buffer, { mode: 0o600, flag: 'wx' });
      const results = []; let length = 0;
      for (const page of pages) {
        let result;
        if (page.needsOcr) {
          const raster = await run('pdftoppm', ['-f', String(page.number), '-l', String(page.number), '-singlefile', '-scale-to', '2200', '-gray', '-png', filename], directory, signal, MAX_IMAGE_BYTES);
          result = await recognize(raster, page.number, directory, signal);
          // Retain selectable text verbatim; OCR of a mixed page must not erase it.
          if (page.text && !result.text.replace(/\s+/g, ' ').includes(page.text)) result.text = `${page.text}\n${result.text}`;
        } else { const { needsOcr, ...original } = page; result = original; }
        length += result.text.length;
        if (length > MAX_TEXT) throw new Error('Teks PDF melebihi 120.000 karakter. Kirim bagian yang lebih pendek.');
        results.push(result);
      }
      return results;
    });
  }
  return { extractImage, completePdf };
}

module.exports = { ...createOcr(), createOcr, validateImageBuffer, MAX_IMAGE_BYTES, OCR_WARNING };
