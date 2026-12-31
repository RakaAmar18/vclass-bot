const MAX_MESSAGE_LENGTH = 3500;
const PAGE_BREAK = '\f';

function splitText(text, maxLength = MAX_MESSAGE_LENGTH) {
  if (!Number.isInteger(maxLength) || maxLength < 2 || maxLength > MAX_MESSAGE_LENGTH) {
    throw new Error(`Batas pesan harus 2-${MAX_MESSAGE_LENGTH} karakter.`);
  }
  const chunks = [];
  for (const page of String(text).split(PAGE_BREAK)) {
    for (const chunk of splitPage(page, maxLength)) chunks.push(chunk);
  }
  return chunks;
}

function splitPage(source, maxLength) {
  const chunks = [];
  let start = 0;
  let fenced = false;
  let bold = false;
  while (start < source.length) {
    const prefix = (bold ? '*' : '') + (fenced ? '```\n' : '');
    let cursor = start;
    let inFence = fenced;
    let inBold = bold;
    let visible = false;
    let lastFit;
    const boundaries = {};
    while (cursor < source.length) {
      const fence = source.startsWith('```', cursor);
      const width = fence ? 3 : source.codePointAt(cursor) > 0xffff ? 2 : 1;
      if (prefix.length + cursor + width - start > maxLength) break;
      if (fence) {
        inFence = !inFence;
      } else if (!inFence && source[cursor] === '*') {
        const before = source[cursor - 1];
        const after = source[cursor + 1];
        if (inBold && before && !/\s/.test(before) && (!after || /[\s.,!?;:)\]}]/.test(after))) inBold = false;
        else if (!inBold && after && !/\s/.test(after) && (!before || /[\s([{]/.test(before))) inBold = true;
      } else if (!/\s/.test(source[cursor])) {
        visible = true;
      }
      cursor += width;
      const suffixLength = (inFence ? 4 : 0) + (inBold ? 1 : 0);
      if (prefix.length + cursor - start + suffixLength > maxLength) continue;
      const point = { end: cursor, fenced: inFence, bold: inBold };
      lastFit = point;
      const previous = source[cursor - 1];
      if (!inFence && !inBold) {
        if (previous === '\n' && source[cursor - 2] === '\n') {
          boundaries.paragraph = point;
          if (source[cursor] === '*') boundaries.section = point;
        } else if (previous === '\n') boundaries.line = point;
        else if (previous === ' ' || previous === '\t') boundaries.word = point;
      } else if (visible) {
        if (previous === '\n') boundaries.formattedLine = point;
        else if (previous === ' ' || previous === '\t') boundaries.formattedWord = point;
      }
    }
    // Keep cards/actions whole first, then paragraphs and lines. Only an
    // oversized block needs a word/code-point split and reopened formatting.
    const end = lastFit?.end === source.length ? lastFit
      : boundaries.section || boundaries.paragraph || boundaries.line || boundaries.word
        || boundaries.formattedLine || boundaries.formattedWord || lastFit;
    if (!end || end.end === start) {
      throw new Error('Batas pesan terlalu kecil untuk mempertahankan format teks.');
    }
    const suffix = (end.fenced ? '\n```' : '') + (end.bold ? '*' : '');
    const body = source.slice(start, end.end);
    if (!fenced && !end.fenced && (bold || end.bold)) {
      const leading = bold ? body.match(/^\s*/)[0] : '';
      const trailing = end.bold ? body.slice(leading.length).match(/\s*$/)[0] : '';
      chunks.push(leading + prefix + body.slice(leading.length, body.length - trailing.length) + suffix + trailing);
    } else {
      chunks.push(prefix + body + suffix);
    }
    start = end.end;
    fenced = end.fenced;
    bold = end.bold;
  }
  return chunks;
}

async function sendText(socket, to, text, { msg, mentions = [], maxLength = MAX_MESSAGE_LENGTH, onSent, noPreview = false } = {}) {
  for (const chunk of splitText(text, maxLength)) {
    const content = { text: chunk };
    if (noPreview || chunk.includes('```')) content.linkPreview = null;
    if (mentions.length) content.mentions = mentions;
    const sent = msg ? await socket.sendMessage(to, content, { quoted: msg }) : await socket.sendMessage(to, content);
    if (onSent) await onSent(sent);
  }
}

module.exports = { MAX_MESSAGE_LENGTH, PAGE_BREAK, splitText, sendText };
