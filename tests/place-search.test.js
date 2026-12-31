const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlaceSearch } = require('../storage/placeSearch');

const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
// Business identity/coordinates from a live Nominatim response; shape follows the installed SearXNG OSM engine.
const cafe = (overrides = {}) => ({
  template: 'map.html', engine: 'openstreetmap', type: 'coffeehouse', title: 'Black Champ Cafe',
  url: 'https://openstreetmap.org/node/14148705201', osm: { type: 'node', id: 14148705201 },
  latitude: '-6.2296937', longitude: '106.8563801',
  address: { name: 'Black Champ Cafe', road: 'Jalan Tebet Timur Dalam II A', locality: 'Daerah Khusus Ibukota Jakarta', postcode: '12820', country: 'Indonesia' },
  content: '', ...overrides
});
const provider = (rows, options = {}) => createPlaceSearch({ fetchImpl: async () => response({ results: rows }), ...options });

test('Indonesian cafe requests use the explicit map engine and a useful Nominatim location query', async () => {
  for (const [input, expected] of [['cafe di jakarta selatan', 'cafe jakarta selatan'], ['rekomendasi cafe di tebet', 'cafe tebet']]) {
    let request;
    const search = createPlaceSearch({ endpoint: 'http://127.0.0.1:8891/search', fetchImpl: async (url, options) => {
      request = { url: url.href, ...options };
      return response({ results: [cafe()] });
    } });
    const result = await search(input);
    const form = new URLSearchParams(request.body);
    assert.equal(request.url, 'http://127.0.0.1:8891/search');
    assert.equal(form.get('q'), expected);
    assert.equal(form.get('engines'), 'openstreetmap');
    assert.equal(form.get('categories'), 'map');
    assert.equal(form.get('language'), 'en');
    assert.equal(request.redirect, 'error');
    assert.equal(request.signal.aborted, false);
    assert.equal(result.items[0].title, 'Black Champ Cafe');
    assert.equal(result.query, expected);
  }
});

test('Google Maps pin preserves the verified provider coordinates without long address query strings', async () => {
  const original = cafe();
  const item = (await provider([original])('cafe di tebet')).items[0];
  const maps = new URL(item.url);
  const coordinates = maps.searchParams.get('query').split(',').map(Number);
  assert.deepEqual(coordinates, [Number(original.latitude), Number(original.longitude)]);
  assert.ok(item.url.length < 110, 'coordinate links must not grow with long place names or addresses');
  assert.equal(item.sourceUrl, 'https://www.openstreetmap.org/node/14148705201');
  assert.equal(item.latitude, -6.2296937);
  assert.equal(item.longitude, 106.8563801);
  assert.equal(Object.hasOwn(item, 'rating'), false);
  assert.equal(Object.hasOwn(item, 'reviewCount'), false);
});

test('articles, locality names, internet cafes, unnamed maps and wrong engines cannot become cafe recommendations', async () => {
  const result = await provider([
    { title: '10 Cafe Terbaik di Tebet', url: 'https://example.org/cafe', content: 'Black Champ Cafe 4.9 (200 reviews)', engine: 'bing', template: 'default.html' },
    cafe({ title: 'Tebet', type: 'suburb', address: {} }),
    cafe({ type: 'internet café' }),
    cafe({ title: '', address: { name: '' } }),
    cafe({ engine: 'bing' }),
    cafe({ address: { name: 'Different business' } }),
    cafe()
  ])('rekomendasi cafe di tebet');
  assert.deepEqual(result.items.map((item) => item.title), ['Black Champ Cafe']);
});

test('explicit structured ratings/counts accept valid values, including decimal commas and grouped counts', async () => {
  for (const [rating, count, expectedRating, expectedCount] of [[4.7, 123, 4.7, 123], ['4,8', '1.234', 4.8, 1234], ['5', '2,345', 5, 2345], [0, 0, 0, 0]]) {
    const item = (await provider([cafe({ rating, reviewCount: count })])('cafe tebet')).items[0];
    assert.equal(item.rating, expectedRating);
    assert.equal(item.reviewCount, expectedCount);
    assert.match(item.ratingSource, /OpenStreetMap/);
  }
  const item = (await provider([cafe({ rating: '4.2', review_count: '120' })])('cafe tebet')).items[0];
  assert.equal(item.reviewCount, 120);
});

test('absent/malformed ratings and counts are never inferred from prose, stars or opening hours', async () => {
  for (const [rating, count] of [[undefined, undefined], [null, null], [true, true], ['', ''], [5.1, -1], [-0.1, 1.5], ['4.8/5', '1.2k'], [{ value: 4.9 }, '1,2'], ['NaN', Number.MAX_SAFE_INTEGER + 1]]) {
    const item = (await provider([cafe({ rating, reviewCount: count, content: '4.9 stars from 500 reviews', stars: '5', data: [{ label: 'stars', value: '5' }] })])('cafe tebet')).items[0];
    assert.equal(Object.hasOwn(item, 'rating'), false);
    assert.equal(Object.hasOwn(item, 'reviewCount'), false);
    assert.equal(Object.hasOwn(item, 'ratingSource'), false);
  }
});

test('duplicates collapse by OSM identity or same name/coordinates without merging different branches', async () => {
  const alternateId = cafe({ url: 'https://www.openstreetmap.org/way/100', osm: { type: 'way', id: 100 } });
  const branch = cafe({ url: 'https://www.openstreetmap.org/node/200', osm: { type: 'node', id: 200 }, latitude: '-6.2396937' });
  const result = await provider([cafe(), cafe({ url: 'https://www.openstreetmap.org/node/14148705201#map' }), alternateId, branch])('cafe tebet');
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.items.map((item) => item.sourceUrl), ['https://www.openstreetmap.org/node/14148705201', 'https://www.openstreetmap.org/node/200']);
});

test('map source URLs, coordinates and OSM identity must match an actual public map object', async () => {
  const rows = [
    ...['http://127.0.0.1/node/14148705201', 'https://user:pass@openstreetmap.org/node/14148705201', 'https://openstreetmap.org.evil.test/node/14148705201', 'https://openstreetmap.org/search?query=Black+Champ', 'file:///node/14148705201', 'https://example.org/node/14148705201'].map((url) => cafe({ url })),
    cafe({ latitude: 91 }), cafe({ longitude: -181 }), cafe({ latitude: '' }), cafe({ latitude: null }),
    cafe({ osm: { type: 'node', id: 999 } }), cafe()
  ];
  assert.equal((await provider(rows)('cafe tebet')).items.length, 1);
});

test('only configured numeric loopback search endpoints are allowed, never user-controlled destinations', async () => {
  for (const endpoint of ['https://external.test/search', 'http://192.168.1.1/search', 'http://localhost/search', 'http://127.0.0.1.evil.test/search', 'http://owner:password@127.0.0.1:8891/search', 'http://127.0.0.1:8891/admin', 'http://127.0.0.1:8891/search?engines=bing', 'http://127.0.0.1:8891/search#unsafe', 'not a URL']) {
    let calls = 0;
    const search = createPlaceSearch({ endpoint, fetchImpl: async () => { calls++; return response({ results: [] }); } });
    await assert.rejects(search('cafe tebet'), /lokal/);
    assert.equal(calls, 0);
  }
  let destination;
  const search = createPlaceSearch({ endpoint: 'http://[::1]:8891/search', fetchImpl: async (url) => { destination = url.href; return response({ results: [] }); } });
  await search('https://attacker.test/private cafe tebet');
  assert.equal(destination, 'http://[::1]:8891/search');
});

test('cache expires, failed providers stay isolated, and no-results remain honest', async () => {
  let now = 1000, calls = 0, fail = false;
  const search = createPlaceSearch({ clock: () => now, fetchImpl: async () => {
    calls++;
    return fail ? response({}, 429) : response({ results: [cafe()] });
  } });
  await search('cafe di tebet');
  await search('rekomendasi cafe di tebet');
  assert.equal(calls, 1);
  now += 5 * 60 * 1000;
  await search('cafe tebet');
  assert.equal(calls, 2);
  fail = true; now += 1000;
  await assert.rejects(search('cafe jakarta selatan'), /HTTP 429/);
  fail = false; now += 1000;
  assert.equal((await search('cafe jakarta selatan')).items.length, 1);
});

test('general-search fallback cannot disguise a disabled map engine as successful place discovery', async () => {
  const search = createPlaceSearch({ fetchImpl: async () => response({ results: [{ title: '10 cafe di Jakarta Selatan', url: 'https://example.org/listicle', engine: 'bing', template: 'default.html' }], unresponsive_engines: [['openstreetmap', 'timeout']] }) });
  const result = await search('cafe di jakarta selatan');
  assert.deepEqual(result.items, []);
  assert.equal(result.reason, 'no-structured-places');
  assert.equal(result.unavailableEngines, 1);
  assert.match(result.prerequisite, /openstreetmap.*keep_only/);
  assert.match(result.limitations, /bukan listing bisnis Google yang diverifikasi/);
});

test('provider timeout, malformed data and oversized response fail without synthesizing places', async () => {
  await assert.rejects(provider([], { fetchImpl: async () => { throw new DOMException('timeout', 'TimeoutError'); } })('cafe tebet'), /batas waktu/);
  await assert.rejects(provider([], { fetchImpl: async () => new Response('not JSON') })('cafe tebet'), /Format hasil/);
  await assert.rejects(provider([], { fetchImpl: async () => response({}) })('cafe tebet'), /daftar tempat/);
  await assert.rejects(provider([], { fetchImpl: async () => new Response('x'.repeat(1024 * 1024 + 1)) })('cafe tebet'), /terlalu besar/);
});

test('concurrent or sub-second uncached lookups do not flood the public map provider', async () => {
  let finish;
  const search = createPlaceSearch({ clock: () => 1000, fetchImpl: () => new Promise((resolve) => { finish = resolve; }) });
  const first = search('cafe tebet');
  await assert.rejects(search('cafe jakarta selatan'), /Tunggu/);
  finish(response({ results: [cafe()] }));
  await first;
  await assert.rejects(search('cafe jakarta selatan'), /Tunggu/);
  assert.equal((await search('cafe tebet')).items.length, 1);
});
