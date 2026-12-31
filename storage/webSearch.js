const { load } = require('cheerio');
const ipaddr = require('ipaddr.js');
const { publicUrl } = require('./publicSource');

function clean(value, max) { return typeof value === 'string' ? load(value).text().replace(/\s+/g, ' ').trim().slice(0, max) : ''; }
function resultUrl(value) {
  try {
    const url = publicUrl(value);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (/^(?:localhost|.*\.(?:localhost|local|internal))$/i.test(host) || ipaddr.isValid(host) && ipaddr.process(host).range() !== 'unicast') return null;
    url.hash = ''; return url.href;
  } catch { return null; }
}

function createWebSearch({ endpoint = process.env.VCLASS_SEARCH_URL || 'http://127.0.0.1:8891/search', fetchImpl = globalThis.fetch, clock = Date.now } = {}) {
  const cache = new Map(); let busy = false;
  return async function search(query) {
    if (typeof query !== 'string' || query.trim().length < 3 || query.length > 240 || /[\u0000-\u001f]/.test(query)) throw new Error('Tulis kata kunci pencarian web 3–240 karakter.');
    const key = query.trim();
    const hit = cache.get(key);
    if (hit && hit.expires > clock()) return hit.value;
    if (busy) throw new Error('Satu pencarian web sedang diproses. Coba lagi setelah selesai.');
    const url = new URL(endpoint);
    if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) throw new Error('Backend pencarian harus layanan lokal yang dikonfigurasi owner.');
    busy = true;
    try {
      const response = await fetchImpl(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ q: key, format: 'json', categories: 'general', language: 'id', safesearch: '2' }).toString()
      });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(`Backend pencarian membalas HTTP ${response.status}. Tidak ada hasil yang dikarang.`); }
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 1024 * 1024) { await response.body.cancel().catch(() => {}); throw new Error('Hasil pencarian terlalu besar. Persempit kata kunci.'); }
        chunks.push(Buffer.from(chunk));
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('Format hasil pencarian tidak valid.'); }
      if (!Array.isArray(data.results)) throw new Error('Backend pencarian belum mengembalikan daftar hasil.');
      const seen = new Set(), items = [];
      for (const row of data.results) {
        if (!row || typeof row !== 'object') continue;
        const url = resultUrl(row.url), title = clean(row.title, 220), snippet = clean(row.content, 700);
        if (!url || !title || seen.has(url)) continue;
        seen.add(url); items.push({ url, title, snippet, engine: clean(row.engine, 60) });
        if (items.length === 30) break;
      }
      const value = { items, checkedAt: new Date(clock()).toISOString(), source: 'SearXNG · mesin sumber pada tiap hasil', limitations: 'Cuplikan mesin pencari bukan verifikasi isi halaman; peringkat bukan jaminan kualitas.', unavailableEngines: Array.isArray(data.unresponsive_engines) ? data.unresponsive_engines.length : 0 };
      if (items.length) {
        for (const [k, v] of cache) if (v.expires <= clock()) cache.delete(k);
        while (cache.size >= 50) cache.delete(cache.keys().next().value);
        cache.set(key, { expires: clock() + 5 * 60 * 1000, value });
      }
      return value;
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError' || error instanceof TypeError) throw new Error('Pencarian web belum dapat diakses atau melewati batas waktu. Tidak ada hasil yang ditebak.');
      throw error;
    } finally { busy = false; }
  };
}

module.exports = { createWebSearch, resultUrl };
