const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const { load } = require('cheerio');
const { publicUrl, pinnedAddress } = require('../linkPreview');

function requestResource(url, address, signal, maxBytes) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.get(url, {
      agent: false, signal,
      headers: { 'user-agent': 'vclass-bot/1.0 (+https://vclass.co.id)', accept: 'text/html,application/xhtml+xml,application/pdf,text/plain', 'accept-encoding': 'identity' },
      lookup: (_host, options, callback) => options?.all ? callback(null, [address]) : callback(null, address.address, address.family)
    }, (response) => {
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.destroy(); resolve({ redirect: response.headers.location }); return;
      }
      if (status < 200 || status >= 300) {
        response.destroy(); reject(new Error(`Sumber membalas HTTP ${status}; tidak ada upaya melewati login/paywall.`)); return;
      }
      const contentType = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!['text/html', 'application/xhtml+xml', 'application/pdf', 'text/plain', 'text/markdown'].includes(contentType)) {
        response.destroy(); reject(new Error('Tipe sumber belum didukung untuk dibaca.')); return;
      }
      if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') {
        response.destroy(); reject(new Error('Kompresi sumber belum didukung; buka tautan aslinya.')); return;
      }
      const limit = contentType === 'application/pdf' ? maxBytes : Math.min(maxBytes, 1024 * 1024);
      const declared = Number(response.headers['content-length']);
      if (Number.isFinite(declared) && declared > limit) { response.destroy(); reject(new Error('Sumber melebihi batas ukuran unduhan.')); return; }
      const chunks = []; let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) response.destroy(new Error('Sumber melebihi batas ukuran unduhan.'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        if (!response.complete) { reject(new Error('Unduhan sumber tidak lengkap.')); return; }
        resolve({ body: Buffer.concat(chunks), contentType });
      });
      response.on('error', reject);
      response.on('aborted', () => reject(new Error('Unduhan sumber dibatalkan.')));
    });
    request.on('error', reject);
  });
}

function createPublicSourceReader({ lookup = dns.lookup, request = requestResource, timeout = 15000 } = {}) {
  return async function readSource(value) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      let url = publicUrl(value);
      for (let index = 0; index <= 3; index++) {
        const address = await pinnedAddress(url, lookup);
        if (controller.signal.aborted) throw new Error('Pembacaan sumber melewati batas waktu.');
        const result = await request(url, address, controller.signal, 8 * 1024 * 1024);
        if (result.redirect) { url = publicUrl(new URL(result.redirect, url).href); continue; }
        if (result.contentType === 'application/pdf') {
          const { extractPdf } = require('./documentSummary');
          return { title: 'Dokumen PDF', url: url.href, pages: await extractPdf(result.body), scope: 'teks dokumen PDF yang berhasil diekstrak' };
        }
        const raw = result.body.toString('utf8');
        let title = url.hostname, text = raw;
        if (['text/html', 'application/xhtml+xml'].includes(result.contentType)) {
          const $ = load(raw);
          title = $('title').first().text().trim().slice(0, 240) || title;
          $('script,style,nav,header,footer,aside,form,iframe,noscript,svg').remove();
          const main = $('article').first().length ? $('article').first() : $('main').first().length ? $('main').first() : $('body');
          text = main.find('h1,h2,h3,p,li').map((_i, el) => $(el).text().replace(/\s+/g, ' ').trim()).get().filter(Boolean).join('\n');
          if (!text) text = main.text().replace(/\s+/g, ' ').trim();
        }
        if (text.length > 120000) throw new Error('Teks sumber melebihi 120.000 karakter; tidak diringkas sebagai dokumen lengkap.');
        if (text.trim().length < 40) throw new Error('Teks sumber terlalu sedikit atau memerlukan JavaScript/login.');
        return { title, url: url.href, pages: [{ number: 1, text }], scope: 'teks halaman publik, bukan verifikasi klaim halaman' };
      }
      throw new Error('Terlalu banyak pengalihan sumber.');
    } finally { clearTimeout(timer); }
  };
}

module.exports = { createPublicSourceReader, publicUrl };
