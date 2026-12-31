const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { Worker } = require('node:worker_threads');
const { createOcr } = require('../storage/ocrText');
const { extractImage, downloadImage, extractPdf, summarize } = require('../storage/documentSummary');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWuQAAAAASUVORK5CYII=', 'base64');
const HEADER = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n';
function tsv(words = [['Materi', 95], ['tidak', 90], ['membuktikan', 92], ['sebab-akibat.', 91]]) {
  return HEADER + words.map(([word, confidence], i) => `5\t1\t1\t1\t${i > 1 ? 2 : 1}\t${i + 1}\t0\t0\t10\t10\t${confidence}\t${word}`).join('\n') + '\n';
}
function childProcess(action) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.killed = false;
  child.kill = (signal) => { child.killed = true; child.killSignal = signal; setImmediate(() => child.emit('close', null)); return true; };
  setImmediate(() => action(child));
  return child;
}
async function sandbox(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vclass-ocr-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}
const metadata = async () => ({ width: 1, height: 1, format: 'png' });

// A real PDF, including full-page grayscale image operators rather than invented worker messages.
function pdf(pages) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const children = [];
  for (const { text = '', image = false } of pages) {
    const page = objects.length + 1, stream = page + 1, font = page + 2, raster = page + 3;
    children.push(`${page} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >>${image ? ` /XObject << /Im1 ${raster} 0 R >>` : ''} >> /Contents ${stream} 0 R >>`);
    const content = (image ? 'q 612 0 0 792 0 0 cm /Im1 Do Q\n' : '') + `BT /F1 12 Tf 40 700 Td (${text}) Tj ET`;
    objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    if (image) objects.push('<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nZ\nendstream');
  }
  objects[1] = `<< /Type /Pages /Kids [${children.join(' ')}] /Count ${children.length} >>`;
  let body = '%PDF-1.4\n'; const offsets = [];
  for (let i = 0; i < objects.length; i++) { offsets.push(Buffer.byteLength(body)); body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body);
}
async function workerPages(buffer) {
  const worker = new Worker(path.join(__dirname, '../storage/pdfTextWorker.js'), { workerData: { data: Uint8Array.from(buffer) } });
  try {
    return await new Promise((resolve, reject) => {
      worker.once('message', resolve); worker.once('error', reject);
      worker.once('exit', (code) => { if (code) reject(new Error(`worker exit ${code}`)); });
    });
  } finally { await worker.terminate(); }
}

test('image/download validation rejects bytes and untrusted media metadata before native or network work', async () => {
  for (const input of [undefined, 'photo', Buffer.alloc(0), Buffer.from('<svg/>'), Buffer.alloc(8 * 1024 * 1024 + 1)]) await assert.rejects(extractImage(input));
  const valid = { mimetype: 'image/png', fileLength: PNG.length, directPath: '/v/test', mediaKey: Buffer.alloc(32), fileSha256: Buffer.alloc(32) };
  for (const change of [
    { directPath: '//other.test/a' }, { directPath: '/x/../y' }, { directPath: '/x/%2e%2e/y' }, { directPath: '/x/%252e/y' },
    { mediaKey: Buffer.alloc(31) }, { fileSha256: Buffer.alloc(0) }, { fileLength: 1.5 }, { fileLength: Infinity },
    { fileLength: 8 * 1024 * 1024 + 1 }, { mimetype: 'image/svg+xml' },
  ]) await assert.rejects(downloadImage({ ...valid, ...change }));
  await assert.rejects(downloadImage(null));
});

test('real sharp metadata rejects oversized decoded dimensions without allocating those pixels', async (t) => {
  const root = await sandbox(t);
  // JPEG SOF header declares enormous dimensions; no full image/pixel allocation is made.
  const oversized = Buffer.from([255, 216, 255, 192, 0, 17, 8, 0x7f, 0xff, 0x7f, 0xff, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 255, 217]);
  let starts = 0;
  const ocr = createOcr({ tempRoot: root, spawnImpl() { starts++; throw new Error('must not start'); } });
  await assert.rejects(ocr.extractImage(oversized), /piksel|megapiksel|rusak/);
  assert.equal(starts, 0);
  assert.deepEqual(await fs.readdir(root), []);
});

test('OCR parses native word confidence and lines, retains uncertainty, isolates private files, and cleans success', async (t) => {
  const root = await sandbox(t); let sourcePath, optionsSeen;
  const ocr = createOcr({ tempRoot: root, spawnImpl(binary, args, options) {
    sourcePath = args[0]; optionsSeen = options;
    assert.equal(args[1], 'stdout'); assert.ok(args.includes('eng+ind'));
    assert.equal(options.shell, false); assert.equal(options.env.OMP_THREAD_LIMIT, '1');
    return childProcess(async (child) => {
      try {
        assert.deepEqual(await fs.readFile(sourcePath), PNG);
        if (process.platform !== 'win32') {
          assert.equal((await fs.stat(sourcePath)).mode & 0o777, 0o600);
          assert.equal((await fs.stat(options.cwd)).mode & 0o777, 0o700);
        }
        child.stdout.write(tsv()); child.emit('close', 0);
      } catch (error) { child.emit('error', error); child.emit('close', 1); }
    });
  } });
  const pages = await ocr.extractImage(PNG);
  assert.equal(pages[0].extraction, 'ocr'); assert.equal(pages[0].number, 1);
  assert.equal(pages[0].text.split('\n').length, 2);
  assert.ok(pages[0].text.includes('tidak')); assert.ok(pages[0].warning);
  const summary = summarize(pages, 1);
  assert.ok(summary.text.includes(pages[0].warning));
  assert.equal(optionsSeen.cwd, path.dirname(sourcePath));
  assert.deepEqual(await fs.readdir(root), []);
});

test('empty and low-confidence native OCR fail honestly without retained text or files', async (t) => {
  const root = await sandbox(t);
  for (const result of [HEADER, tsv([['unreadable', 8], ['noise', 12]]), 'not TSV']) {
    const ocr = createOcr({ tempRoot: root, metadataImpl: metadata, spawnImpl: () => childProcess((child) => { child.stdout.write(result); child.emit('close', 0); }) });
    await assert.rejects(ocr.extractImage(PNG), /jelas|valid/);
    assert.deepEqual(await fs.readdir(root), []);
  }
});

test('native timeouts kill before releasing concurrency, clean files, and permit later work', async (t) => {
  const root = await sandbox(t); const children = [];
  const ocr = createOcr({ tempRoot: root, metadataImpl: metadata, processTimeoutMs: 30, operationTimeoutMs: 500,
    spawnImpl: () => { const child = childProcess(() => {}); children.push(child); return child; } });
  const first = ocr.extractImage(PNG);
  await assert.rejects(ocr.extractImage(PNG), /sedang/);
  await assert.rejects(first, /waktu/);
  assert.equal(children[0].killSignal, 'SIGKILL');
  assert.deepEqual(await fs.readdir(root), []);
  await assert.rejects(ocr.extractImage(PNG), /waktu/);
  assert.equal(children.length, 2);
});

test('total operation deadline also kills native work and cleans files', async (t) => {
  const root = await sandbox(t); let native;
  const ocr = createOcr({ tempRoot: root, metadataImpl: metadata, processTimeoutMs: 500, operationTimeoutMs: 20,
    spawnImpl: () => (native = childProcess(() => {})) });
  await assert.rejects(ocr.extractImage(PNG), /waktu/);
  assert.equal(native.killSignal, 'SIGKILL'); assert.deepEqual(await fs.readdir(root), []);
});

test('missing executables and missing language data preserve actionable errors and cleanup', async (t) => {
  const root = await sandbox(t);
  for (const action of [
    (child) => { const error = new Error('missing'); error.code = 'ENOENT'; child.emit('error', error); child.emit('close', -2); },
    (child) => { child.stderr.write('Failed loading language ind: ind.traineddata'); child.emit('close', 1); },
  ]) {
    const ocr = createOcr({ tempRoot: root, metadataImpl: metadata, spawnImpl: () => childProcess(action) });
    await assert.rejects(ocr.extractImage(PNG), /Prasyarat.*tesseract|Prasyarat.*bahasa/);
    assert.deepEqual(await fs.readdir(root), []);
  }
});

test('native stdout and stderr growth are bounded and terminate the offending process', async (t) => {
  const root = await sandbox(t);
  for (const channel of ['stdout', 'stderr']) {
    let native;
    const ocr = createOcr({ tempRoot: root, metadataImpl: metadata,
      spawnImpl: () => (native = childProcess((child) => child[channel].write(Buffer.alloc(channel === 'stdout' ? 4 * 1024 * 1024 + 1 : 65537)))) });
    await assert.rejects(ocr.extractImage(PNG), /batas|banyak/);
    assert.equal(native.killSignal, 'SIGKILL'); assert.deepEqual(await fs.readdir(root), []);
  }
});

test('real PDF worker distinguishes selectable text, scanned pages, and mixed-page images', async () => {
  const document = pdf([{ text: 'Selectable source is retained verbatim.' }, { image: true }, { text: 'Selectable header stays available.', image: true }]);
  const result = await workerPages(document);
  assert.equal(result.error, undefined); assert.deepEqual(result.pages.map((page) => page.needsOcr), [false, true, true]);
  assert.deepEqual(result.pages.map((page) => page.number), [1, 2, 3]);
  const selected = await extractPdf(pdf([{ text: 'This text-only document does not need native OCR.' }]));
  assert.equal(selected[0].extraction, 'text'); assert.equal(selected[0].needsOcr, undefined);
});

test('four real scanned PDF pages reject as a whole before starting OCR', async () => {
  const result = await workerPages(pdf(Array.from({ length: 4 }, () => ({ image: true }))));
  assert.match(result.error, /3 halaman scan/); assert.equal(result.pages, undefined);
});

test('mixed PDF completion keeps page order and original text with per-page OCR provenance', async (t) => {
  const root = await sandbox(t); let rasterCalls = 0;
  const document = pdf([{ text: 'Keep this exact selectable sentence.' }, { image: true, text: 'Keep this selectable header as well.' }]);
  const { pages } = await workerPages(document);
  const ocr = createOcr({ tempRoot: root, metadataImpl: metadata, spawnImpl(binary, args, options) {
    return childProcess(async (child) => {
      try {
        if (args.includes('-singlefile')) {
          rasterCalls++; assert.equal(args[args.indexOf('-f') + 1], '2');
          assert.equal(args[args.indexOf('-scale-to') + 1], '2200');
          assert.deepEqual(await fs.readFile(args.at(-1)), document);
          child.stdout.write(PNG);
        } else child.stdout.write(tsv());
        child.emit('close', 0);
      } catch (error) { child.emit('error', error); child.emit('close', 1); }
    });
  } });
  const completed = await ocr.completePdf(document, pages);
  assert.equal(rasterCalls, 1); assert.equal(completed.length, 2);
  assert.deepEqual(completed.map((page) => page.extraction), ['text', 'ocr']);
  assert.equal(completed[0].text, pages[0].text); assert.ok(completed[1].text.startsWith(pages[1].text));
  assert.deepEqual(completed.map((page) => page.number), [1, 2]); assert.deepEqual(await fs.readdir(root), []);
});

test('scan limit is checked before filesystem/native work and unreadable PDF scan never returns partial text', async (t) => {
  const root = await sandbox(t); let starts = 0;
  const ocr = createOcr({ tempRoot: root, metadataImpl: metadata, spawnImpl: () => { starts++; return childProcess((child) => { child.stdout.write(PNG); child.emit('close', 0); }); } });
  await assert.rejects(ocr.completePdf(Buffer.from('%PDF-test'), Array.from({ length: 4 }, (_, i) => ({ number: i + 1, text: '', needsOcr: true }))), /3 halaman scan/);
  assert.equal(starts, 0); assert.deepEqual(await fs.readdir(root), []);
  await assert.rejects(ocr.completePdf(Buffer.from('%PDF-test'), [{ number: 1, text: 'A retained text page.', extraction: 'text' }, { number: 2, text: '', needsOcr: true }]), /valid/);
  assert.deepEqual(await fs.readdir(root), []);
});
