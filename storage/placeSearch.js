const { load } = require('cheerio');
const { resultUrl } = require('./webSearch');

const TTL = 5 * 60 * 1000;
const clean = (value, limit) => typeof value === 'string' ? load(value).text().replace(/\s+/g, ' ').trim().slice(0, limit) : '';

function number(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !/^-?\d+(?:[.,]\d+)?$/.test(value.trim())) return null;
  const parsed = Number(value.trim().replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function reviewCount(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^\d+$/.test(text)) value = Number(text);
    else if (/^\d{1,3}(?:,\d{3})+$/.test(text)) value = Number(text.replace(/,/g, ''));
    else if (/^\d{1,3}(?:\.\d{3})+$/.test(text)) value = Number(text.replace(/\./g, ''));
    else return null;
  }
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function mapQuery(query) {
  return query.normalize('NFKC')
    .replace(/^(?:(?:tolong|mohon|bantu|coba|cari(?:kan)?|temukan|rekomendasi(?:kan)?|rekomen|saran(?:kan)?|info|beri(?:kan)?|kasih)\s+)+/i, '')
    .replace(/\b(?:kafe|coffee\s+shop|kedai\s+kopi)\b/ig, 'cafe')
    .replace(/\b(?:di|sekitar|dekat)\b/ig, ' ')
    .replace(/\b(?:dong|ya|nih|terbaik|bagus|enak)\b/ig, ' ')
    .replace(/[?!]+$/g, '').replace(/\s+/g, ' ').trim();
}

function placeRow(row, cafesOnly) {
  if (!row || typeof row !== 'object' || row.template !== 'map.html' || row.engine !== 'openstreetmap') return null;
  // A map search may return a district, a road, or an internet cafe. None is a coffeehouse recommendation.
  const type = clean(row.type, 100).toLowerCase();
  if (cafesOnly && !/^(?:coffeehouse|café|cafe|coffee shop)$/.test(type)) return null;
  const title = clean(row.title, 220), name = clean(row.address?.name, 220);
  if (!title || !name || title.toLowerCase() !== name.toLowerCase()) return null;
  const latitude = number(row.latitude), longitude = number(row.longitude);
  if (latitude === null || longitude === null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const url = resultUrl(row.url);
  if (!url) return null;
  const parsed = new URL(url);
  const identity = /^\/(node|way|relation)\/(\d+)\/?$/.exec(parsed.pathname);
  if (!['openstreetmap.org', 'www.openstreetmap.org'].includes(parsed.hostname) || !identity) return null;
  if (row.osm && (row.osm.type !== identity[1] || String(row.osm.id) !== identity[2])) return null;
  // Pin the provider's coordinates; a Google pin is not a verified business listing.
  const sourceUrl = `https://www.openstreetmap.org/${identity[1]}/${identity[2]}`;
  const address = ['house_number', 'road', 'locality', 'postcode', 'country']
    .map((key) => clean(row.address[key], 180)).filter(Boolean).join(', ');
  const maps = new URL('https://www.google.com/maps/search/');
  maps.searchParams.set('api', '1');
  maps.searchParams.set('query', `${latitude},${longitude}`);
  const item = { title, url: maps.href, sourceUrl, address, latitude, longitude, engine: 'openstreetmap' };
  // Only explicit aggregate-review fields qualify; OSM's hotel "stars" and article prose are not ratings.
  const rating = number(row.rating), count = reviewCount(row.reviewCount ?? row.review_count);
  if (rating !== null && rating >= 0 && rating <= 5) {
    item.rating = rating;
    item.ratingSource = 'OpenStreetMap · data hasil penyedia';
  }
  if (count !== null) item.reviewCount = count;
  return item;
}

function createPlaceSearch({ endpoint = process.env.VCLASS_SEARCH_URL || 'http://127.0.0.1:8891/search', fetchImpl = globalThis.fetch, clock = Date.now } = {}) {
  const cache = new Map();
  let busy = false, lastRequest = -Infinity;
  return async function search(query) {
    if (typeof query !== 'string' || query.trim().length < 3 || query.length > 240 || /[\u0000-\u001f\u007f]/.test(query)) throw new Error('Tulis nama tempat dan wilayah, 3–240 karakter.');
    let url;
    try { url = new URL(endpoint); } catch { throw new Error('Backend pencarian tempat harus layanan lokal yang dikonfigurasi owner.'); }
    if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/search' || url.search || url.hash) throw new Error('Backend pencarian tempat harus layanan lokal yang dikonfigurasi owner.');
    const key = mapQuery(query);
    if (key.length < 3) throw new Error('Sebut nama tempat dan wilayah pencarian.');
    const cacheKey = key.toLowerCase(), hit = cache.get(cacheKey);
    if (hit && hit.expires > clock()) return hit.value;
    if (busy || clock() - lastRequest < 1000) throw new Error('Pencarian tempat sedang diproses. Tunggu sebentar sebelum mencari tempat lain.');
    busy = true;
    lastRequest = clock();
    try {
      const response = await fetchImpl(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ q: key, format: 'json', categories: 'map', engines: 'openstreetmap', language: 'en', safesearch: '1' }).toString()
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`Penyedia peta membalas HTTP ${response.status}. Tidak ada tempat atau rating yang dikarang.`);
      }
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 1024 * 1024) throw new Error('Hasil peta terlalu besar. Persempit wilayah pencarian.');
        chunks.push(Buffer.from(chunk));
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('Format hasil penyedia peta tidak valid.'); }
      if (!Array.isArray(data.results)) throw new Error('Penyedia peta belum mengembalikan daftar tempat.');
      const seenUrls = new Set(), seenPlaces = new Set(), items = [];
      const cafesOnly = /\b(?:cafe|kafe|coffee\s+shop|kedai\s+kopi)\b/i.test(key);
      for (const row of data.results) {
        const item = placeRow(row, cafesOnly);
        if (!item) continue;
        const identity = `${item.title.toLowerCase()}|${item.latitude.toFixed(5)}|${item.longitude.toFixed(5)}`;
        if (seenUrls.has(item.sourceUrl) || seenPlaces.has(identity)) continue;
        seenUrls.add(item.sourceUrl); seenPlaces.add(identity); items.push(item);
        if (items.length === 5) break;
      }
      const value = {
        items, query: key, checkedAt: new Date(clock()).toISOString(), source: 'OpenStreetMap melalui SearXNG',
        attribution: '© OpenStreetMap contributors · ODbL · https://www.openstreetmap.org/copyright',
        limitations: 'Daftar tempat dari OpenStreetMap, bukan peringkat kualitas. Tautan Google Maps menunjuk koordinat tempat, bukan listing bisnis Google yang diverifikasi. Rating dan jumlah ulasan hanya ditampilkan bila tersedia pada data penyedia; jam buka dan keberadaan tempat dapat berubah.',
        unavailableEngines: Array.isArray(data.unresponsive_engines) ? data.unresponsive_engines.length : 0,
        ...(items.length ? {} : { reason: 'no-structured-places', prerequisite: 'Owner perlu mengaktifkan mesin openstreetmap pada keep_only dan engines SearXNG; bila sudah aktif, tidak ada tempat yang cocok atau penyedia sedang tidak tersedia.' })
      };
      for (const [storedKey, entry] of cache) if (entry.expires <= clock()) cache.delete(storedKey);
      while (cache.size >= 50) cache.delete(cache.keys().next().value);
      cache.set(cacheKey, { expires: clock() + (items.length ? TTL : 30000), value });
      return value;
    } catch (error) {
      if (['TimeoutError', 'AbortError'].includes(error.name) || error instanceof TypeError) throw new Error('Penyedia peta belum dapat diakses atau melewati batas waktu. Tidak ada tempat atau rating yang ditebak.');
      throw error;
    } finally { busy = false; }
  };
}

module.exports = { createPlaceSearch };
