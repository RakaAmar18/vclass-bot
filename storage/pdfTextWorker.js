const { parentPort, workerData } = require('node:worker_threads');

// Detect a scan beneath a small selectable header as well as wholly scanned pages.
// Track PDF graphics transforms; tiny logos must not turn a text-only paper into a scan.
function hasLargeImage(operatorList, OPS, viewport, minimumRatio) {
  let matrix = [1, 0, 0, 1, 0, 0]; const stack = [];
  const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
  const area = viewport.width * viewport.height;
  if (operatorList.fnArray.length > 100000) throw new Error('PDF melebihi batas kompleksitas halaman.');
  for (let i = 0; i < operatorList.fnArray.length; i++) {
    const op = operatorList.fnArray[i], args = operatorList.argsArray[i];
    if (op === OPS.save) stack.push(matrix.slice());
    else if (op === OPS.restore) matrix = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (op === OPS.transform) {
      const [a, b, c, d, e, f] = matrix, [g, h, j, k, l, m] = args;
      matrix = [a * g + c * h, b * g + d * h, a * j + c * k, b * j + d * k, a * l + c * m + e, b * l + d * m + f];
    } else if (imageOps.has(op) && Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) >= area * minimumRatio) return true;
  }
  return false;
}

(async () => {
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({ data: workerData.data, isEvalSupported: false, useWasm: false, useSystemFonts: false,
    disableFontFace: true, stopAtErrors: true, verbosity: 0, maxImageSize: 12000000 });
  try {
    const pdf = await loading.promise;
    if (pdf.numPages > 30) throw new Error('PDF melebihi batas 30 halaman. Kirim bagian yang ingin dirangkum.');
    const pages = []; let length = 0;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      // PDF layout line breaks are not sentence boundaries. Rejoin wrapped
      // lines before the extractive scorer segments sentences.
      const text = content.items.filter((item) => typeof item.str === 'string').map((item) => item.str).join(' ').replace(/\s+/g, ' ').trim();
      length += text.length;
      if (length > 120000) throw new Error('Teks PDF melebihi 120.000 karakter. Kirim bagian yang lebih pendek.');
      const operators = await page.getOperatorList();
      const needsOcr = hasLargeImage(operators, OPS, page.getViewport({ scale: 1 }), text ? 0.2 : 0);
      pages.push({ number, text, extraction: 'text', needsOcr }); page.cleanup();
      if (pages.filter((item) => item.needsOcr).length > 3) throw new Error('PDF memerlukan OCR lebih dari batas 3 halaman scan. Kirim bagian maksimal 3 halaman scan; tidak ada hasil parsial.');
    }
    if (length < 20 && !pages.some((page) => page.needsOcr)) throw new Error('PDF tidak memiliki cukup teks terbaca untuk OCR/rangkuman. Kirim foto/scan yang jelas.');
    parentPort.postMessage({ pages });
  } finally { await loading.destroy(); }
})().catch((error) => parentPort.postMessage({ error: /batas|melebihi|OCR/.test(error.message) ? error.message : 'PDF rusak, terkunci, atau tidak dapat dibaca dengan aman.' }));
