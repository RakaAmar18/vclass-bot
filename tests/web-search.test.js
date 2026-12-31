const test = require('node:test');
const assert = require('node:assert/strict');
const { createWebSearch } = require('../storage/webSearch');

const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('web results reject private/credential URLs, deduplicate sources and expose missing engines without inventing results', async () => {
  const search = createWebSearch({ fetchImpl: async () => response({ results: [
    { title: 'Unsafe loopback', url: 'http://127.0.0.1/private', content: 'private' },
    { title: 'Unsafe credentials', url: 'https://user:pass@public.test/a', content: 'credentials' },
    { title: '<b>Research source</b>', url: 'https://example.org/paper', content: 'A registered DOI identifies a publication; it is not a guarantee of quality.', engine: 'bing' },
    { title: 'Duplicate', url: 'https://example.org/paper#top', content: 'duplicate', engine: 'duckduckgo' }
  ], unresponsive_engines: [['google', 'access denied']] }) });
  const result = await search('DOI metadata verification');
  assert.deepEqual(result.items.map((item) => item.url), ['https://example.org/paper']);
  assert.equal(result.unavailableEngines, 1);
  assert.match(result.items[0].snippet, /not a guarantee of quality/);
  assert.equal(result.items[0].engine, 'bing');
});

test('search cache expires and a failed provider response cannot become a fabricated answer', async () => {
  let now = 1000, calls = 0, fail = false;
  const search = createWebSearch({ clock: () => now, fetchImpl: async () => {
    calls++;
    return fail ? response({}, 429) : response({ results: [{ title: 'Sumber', url: 'https://example.org/' + calls, content: 'Verified source snippet remains provider-owned.' }] });
  } });
  assert.equal((await search('journal metadata')).items[0].url, 'https://example.org/1');
  assert.equal((await search('journal metadata')).items[0].url, 'https://example.org/1');
  now += 5 * 60 * 1000;
  assert.equal((await search('journal metadata')).items[0].url, 'https://example.org/2');
  fail = true;
  await assert.rejects(search('different topic'), /HTTP 429/);
  assert.equal(calls, 3);
});

test('web search cannot turn a user query into an arbitrary backend URL', async () => {
  let called = false;
  const search = createWebSearch({ endpoint: 'https://external.test/search', fetchImpl: async () => { called = true; return response({ results: [] }); } });
  await assert.rejects(search('source lookup'), /lokal/);
  assert.equal(called, false);
});
