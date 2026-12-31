const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const ipaddr = require('ipaddr.js');
const { load } = require('cheerio');

const MAX_BYTES = 256 * 1024;
function reject(message, code = 'EPREVIEW_UNSAFE') {
  return Object.assign(new Error(message), { code });
}

function publicUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || (url.port && !['80', '443'].includes(url.port))) {
    throw reject('Preview hanya mendukung URL HTTP/HTTPS publik tanpa kredensial dan port khusus.');
  }
  return url;
}

async function pinnedAddress(url, lookup) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (!addresses?.length || addresses.some(({ address }) => {
    try { return ipaddr.process(address).range() !== 'unicast'; }
    catch { return true; }
  })) throw reject('Preview menolak alamat privat, loopback, atau jaringan nonpublik.');
  return addresses[0];
}

function requestPage(url, address, signal) {
  return new Promise((resolve, rejectRequest) => {
    const client = url.protocol === 'https:' ? https : http;
    const request = client.get(url, {
      signal, agent: false,
      headers: { 'user-agent': 'vclass-bot/1.0', accept: 'text/html,application/xhtml+xml' },
      // Pin the validated address into this connection, preventing DNS rebinding.
      lookup: (_host, options, callback) => options?.all
        ? callback(null, [address]) : callback(null, address.address, address.family)
    }, (response) => {
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.destroy();
        resolve({ redirect: response.headers.location });
        return;
      }
      if (status < 200 || status >= 300) {
        response.destroy();
        rejectRequest(reject(`Server preview membalas HTTP ${status}.`, 'EPREVIEW_HTTP'));
        return;
      }
      const type = String(response.headers['content-type'] || '').toLowerCase();
      if (!type.includes('text/html') && !type.includes('application/xhtml+xml')) {
        response.destroy();
        resolve(null);
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          const error = reject('Halaman preview melebihi batas 256 KB.', 'EPREVIEW_SIZE');
          response.destroy(error);
          rejectRequest(error);
        } else chunks.push(chunk);
      });
      response.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8') }));
      response.on('error', rejectRequest);
    });
    request.on('error', rejectRequest);
  });
}

function createPreviewFetcher({ lookup = dns.lookup, request = requestPage, timeout = 3000 } = {}) {
  return async function getUrlInfo(value) {
    const controller = new AbortController();
    let timer;
    const fetch = async () => {
      let url = publicUrl(value);
      for (let redirects = 0; redirects <= 3; redirects++) {
        const address = await pinnedAddress(url, lookup);
        if (controller.signal.aborted) throw controller.signal.reason;
        const page = await request(url, address, controller.signal);
        if (!page) return undefined;
        if (page.redirect) {
          url = publicUrl(new URL(page.redirect, url).href);
          continue;
        }
        const $ = load(page.html);
        const title = ($('meta[property="og:title"]').attr('content') || $('title').text()).trim().slice(0, 200);
        if (!title) return undefined;
        const description = ($('meta[property="og:description"]').attr('content')
          || $('meta[name="description"]').attr('content') || '').trim().slice(0, 500);
        return { title, description, 'canonical-url': url.href, 'matched-text': value };
      }
      throw reject('Terlalu banyak pengalihan URL preview.', 'EPREVIEW_REDIRECT');
    };
    try {
      return await Promise.race([fetch(), new Promise((_resolve, rejectTimeout) => {
        timer = setTimeout(() => {
          const error = reject('Preview URL melewati batas waktu.', 'ETIMEDOUT');
          controller.abort(error);
          rejectTimeout(error);
        }, timeout);
      })]);
    } finally { clearTimeout(timer); }
  };
}

const getUrlInfo = createPreviewFetcher();
function attachSafePreviews(socket) {
  const send = socket.sendMessage.bind(socket);
  socket.sendMessage = (jid, content, options = {}) => send(jid, content, { ...options, getUrlInfo });
}

module.exports = { createPreviewFetcher, getUrlInfo, attachSafePreviews, publicUrl, pinnedAddress };
