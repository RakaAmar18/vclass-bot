const test = require('node:test');
const assert = require('node:assert/strict');
const { splitText, PAGE_BREAK } = require('../storage/textMessages');

test('explicit pages produce separate messages without sending form-feed controls', () => {
  const pages = splitText(`*Satu*\n\n.tugas${PAGE_BREAK}*Dua*\n\n.praktikum`);
  assert.equal(pages.length, 2);
  assert.ok(pages.every((page) => !page.includes(PAGE_BREAK)));
  assert.match(pages[0], /\.tugas/);
  assert.match(pages[1], /\.praktikum/);
});

test('long copyable commands keep balanced code fences and all characters across message boundaries', () => {
  const body = `.tugas-add harian | Logbook | ${'laporan 📚 '.repeat(100)}| - | - | PDF`;
  const chunks = splitText(`\`\`\`\n${body}\n\`\`\``, 150);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 150));
  for (const chunk of chunks) {
    assert.equal((chunk.match(/```/g) || []).length, 2);
    assert.doesNotMatch(chunk, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
  }
  assert.equal(chunks.map((chunk) => chunk.slice(4, -4)).join(''), body);
});

test('long emphasis cannot leak unclosed formatting into following chat messages', () => {
  const body = 'Basis Data dan laporan '.repeat(70);
  const chunks = splitText(`*${body.trim()}*`, 120);
  assert.ok(chunks.every((chunk) => chunk.length <= 120));
  assert.ok(chunks.every((chunk) => (chunk.match(/\*/g) || []).length === 2));
  assert.equal(chunks.join('').replace(/\*/g, ''), body.trim());
});
