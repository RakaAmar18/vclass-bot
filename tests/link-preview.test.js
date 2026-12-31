const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createPreviewFetcher } = require('../linkPreview');
const PUBLIC = { address: '93.184.216.34', family: 4 };

test('a URL message generates metadata through the safe preview fetcher without an optional peer dependency', async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
    res.end('<!doctype html><html><head><title>VClass assignment</title><meta property="og:title" content="Laporan praktikum"><meta property="og:description" content="Pengumpulan laporan kelas"></head><body>Assignment</body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const getUrlInfo = createPreviewFetcher({
    lookup: async () => [PUBLIC],
    request: async (url, pinned, signal) => {
      assert.equal(url.hostname, 'example.com');
      assert.equal(pinned.address, PUBLIC.address);
      const response = await fetch(`http://127.0.0.1:${server.address().port}/`, { signal });
      return { html: await response.text() };
    }
  });
  const { generateWAMessage } = await import('@whiskeysockets/baileys');
  const message = await generateWAMessage('123456@g.us', {
    text: 'Kumpulkan laporan: https://example.com/tugas'
  }, { userJid: '628555555555@s.whatsapp.net', getUrlInfo });
  assert.equal(message.message.extendedTextMessage.title, 'Laporan praktikum');
  assert.equal(message.message.extendedTextMessage.description, 'Pengumpulan laporan kelas');
  assert.match(message.message.extendedTextMessage.matchedText, /https:\/\/example.com\/tugas/);
});

test('previews reject private, loopback, link-local and IPv4-mapped internal addresses before transport', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fc00::1']) {
    let requested = false;
    const preview = createPreviewFetcher({
      lookup: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
      request: async () => { requested = true; throw new Error('must not connect'); }
    });
    await assert.rejects(preview('https://example.com/'), { code: 'EPREVIEW_UNSAFE' });
    assert.equal(requested, false);
  }
});

test('every redirect is revalidated and unsupported schemes/credentials/ports never connect', async () => {
  let requests = 0;
  const preview = createPreviewFetcher({
    lookup: async (host) => host === 'example.com' ? [PUBLIC] : [{ address: '10.0.0.1', family: 4 }],
    request: async () => { requests++; return { redirect: 'http://internal.invalid/secrets' }; }
  });
  await assert.rejects(preview('https://example.com/'), { code: 'EPREVIEW_UNSAFE' });
  assert.equal(requests, 1);
  for (const url of ['file:///secret', 'https://user:pass@example.com/', 'http://example.com:9000/']) {
    await assert.rejects(preview(url), { code: 'EPREVIEW_UNSAFE' });
  }
  assert.equal(requests, 1);
});

test('preview redirect loops and stalled lookups have finite limits', async () => {
  const loop = createPreviewFetcher({ lookup: async () => [PUBLIC], request: async () => ({ redirect: 'https://example.com/again' }) });
  await assert.rejects(loop('https://example.com/'), { code: 'EPREVIEW_REDIRECT' });
  const stalled = createPreviewFetcher({ lookup: () => new Promise(() => {}), timeout: 5 });
  await assert.rejects(stalled('https://example.com/'), { code: 'ETIMEDOUT' });
});
