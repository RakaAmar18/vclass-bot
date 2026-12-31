const test = require('node:test');
const assert = require('node:assert/strict');
const { createResearchAssistant, parseResearch } = require('../storage/researchAssistant');

const ctx = { from: '100@g.us', sender: '61111@s.whatsapp.net' };
const article = { title: 'A study of database normalization', doi: '10.1234/normal', url: 'https://doi.org/10.1234/normal', authors: ['Dewi'], journal: 'Journal of Data', year: 2025, status: 'no-notice-found', notices: [], issn: ['1234-5679'] };

test('journal list gives title and link while retaining consequential notices and rechecking selected DOI', async () => {
  let checks = 0;
  const corrected = { ...article, doi: '10.1234/corrected', url: 'https://doi.org/10.1234/corrected', status: 'corrected', notices: [{ type: 'correction', url: 'https://doi.org/10.1234/notice' }] };
  const assistant = createResearchAssistant({ journals: {
    search: async () => ({ items: [article, corrected], source: 'Crossref', checkedAt: '2026-10-27', limitations: ['INTERNAL_AUDIT_ONLY'] }),
    detail: async (doi) => { checks++; assert.equal(doi, article.doi); return { items: [{ ...article, status: 'retracted', notices: [{ type: 'retraction', url: 'https://doi.org/10.1234/retraction' }] }] }; }
  } });
  const result = await assistant.answer({}, ctx, parseResearch('berikan jurnal normalisasi'), null);
  assert.deepEqual(result.text.split('\n\n')[0].split('\n'), ['1. *A study of database normalization*', article.url]);
  assert.doesNotMatch(result.text, /INTERNAL_AUDIT_ONLY|ISSN:|Dicek:|Sumber:|Akses terbuka:|Penulis/);
  assert.match(result.text, /koreksi/);
  assert.ok(result.text.includes('https://doi.org/10.1234/notice'));
  const selected = await assistant.answer({}, ctx, parseResearch('1', result.context), result.context);
  assert.equal(checks, 1);
  assert.match(selected.text, /DITARIK/);
  assert.ok(selected.text.includes('https://doi.org/10.1234/retraction'));
});

test('natural and explicit definition requests select the same relevant source rather than a noisy top hit', async () => {
  const assistant = createResearchAssistant({ web: async () => ({ items: [
    { title: 'American Psychological Association (APA)', snippet: 'The American Psychological Association represents psychologists.', url: 'https://www.apa.org/' },
    { title: 'Apa itu model AI?', snippet: 'Model AI adalah program yang dilatih menggunakan data untuk mengenali pola atau membuat prediksi.', url: 'https://www.ibm.com/id-id/think/topics/ai-model' }
  ] }) });
  for (const query of ['apa itu model AI', 'cari web apa itu model AI']) {
    const answer = await assistant.answer({}, ctx, parseResearch(query), null);
    assert.match(answer.text, /Model AI adalah program/);
    assert.doesNotMatch(answer.text, /Psychological|Referensi Sumber|Dicek:|keyakinan.*%/);
    assert.deepEqual(answer.context.items.map((item) => item.url), ['https://www.ibm.com/id-id/think/topics/ai-model']);
    const choice = await assistant.answer({}, ctx, parseResearch('1', answer.context), answer.context);
    assert.ok(choice.text.includes('https://www.ibm.com/id-id/think/topics/ai-model'));
  }
});

test('place requests bypass listicle snippets and retain matching place identity on followup', async () => {
  let webCalls = 0;
  const assistant = createResearchAssistant({
    web: async () => { webCalls++; return { items: [{ title: '15 cafe terbaik', url: 'https://example.org/list' }] }; },
    places: async () => ({ items: [
      { title: 'Cafe Uji A', url: 'https://www.google.com/maps/search/?api=1&query=Cafe+Uji+A', rating: 4.6, reviewCount: 123, ratingSource: 'Google Maps', address: 'Tebet, Jakarta Selatan' },
      { title: 'Cafe Uji B', url: 'https://www.google.com/maps/search/?api=1&query=Cafe+Uji+B' }
    ] })
  });
  for (const query of ['cafe di jakarta selatan', 'cari cafe di jakarta selatan', 'rekomendasi cafe di tebet']) {
    const result = await assistant.answer({}, ctx, parseResearch(query), null);
    assert.equal(result.context.kind, 'place');
    assert.match(result.text, /Cafe Uji A/);
    assert.match(result.text, /4\.6\/5.*123 ulasan/);
    assert.doesNotMatch(result.text.split('Cafe Uji B')[1], /★/);
    const chosen = await assistant.answer({}, ctx, parseResearch('2', result.context), result.context);
    assert.match(chosen.text, /Cafe Uji B/);
    assert.doesNotMatch(chosen.text, /Cafe Uji A|4\.6|15 cafe/);
  }
  assert.equal(webCalls, 0);
});

test('insufficient comparison snippets read a relevant public source, never unrelated results', async () => {
  const reads = [];
  const assistant = createResearchAssistant({
    web: async () => ({ items: [
      { title: 'APA', snippet: 'A psychology association.', url: 'https://www.apa.org/' },
      { title: 'TCP dan UDP', snippet: 'TCP dan UDP adalah protokol transport untuk mengirim data.', url: 'https://example.org/protocols' }
    ] }),
    readPublic: async (url) => {
      reads.push(url);
      return { pages: [{ text: 'TCP memastikan urutan data sedangkan UDP tidak menjamin urutan data.' }] };
    }
  });
  const answer = await assistant.answer({}, ctx, parseResearch('bedanya TCP dan UDP'), null);
  assert.deepEqual(reads, ['https://example.org/protocols']);
  assert.match(answer.text, /UDP tidak menjamin urutan data/);
  assert.doesNotMatch(answer.text, /psychology|APA/);
  assert.deepEqual(answer.context.items.map((item) => item.url), reads);
});

test('a useful secondary-engine result beyond the first five survives provider ingestion and relevance selection', async () => {
  const { createWebSearch } = require('../storage/webSearch');
  const rows = Array.from({ length: 6 }, (_, index) => ({ title: 'Unrelated association', content: 'An association organizes sporting events.', url: `https://example.org/unrelated/${index}`, engine: 'bing' }));
  rows.push({ title: 'Model AI', content: 'Model AI adalah sistem yang dipelajari dari data untuk mengenali pola.', url: 'https://example.org/model-ai', engine: 'brave' });
  const web = createWebSearch({ fetchImpl: async () => new Response(JSON.stringify({ results: rows })) });
  const assistant = createResearchAssistant({ web });
  const result = await assistant.answer({}, ctx, parseResearch('apa itu model AI'), null);
  assert.deepEqual(result.context.items.map((item) => item.url), ['https://example.org/model-ai']);
  assert.match(result.text, /dipelajari dari data/);
  assert.doesNotMatch(result.text, /sporting|association/);
});

test('explicit general search also rejects unrelated provider listings', async () => {
  const assistant = createResearchAssistant({ web: async () => ({ items: [
    { title: 'Unrelated entertainment', snippet: 'Latest entertainment videos.', url: 'https://example.org/irrelevant' }
  ] }) });
  const result = await assistant.answer({}, ctx, parseResearch('cari web panduan sitasi APA'), null);
  assert.deepEqual(result.context.items, []);
  assert.doesNotMatch(result.text, /entertainment|https:\/\/example.org/);
});

const { parseUtility, createUtilityTools } = require('../storage/naturalUtilities');
function conversation(overrides = {}) {
  const queries = [];
  const assistant = createResearchAssistant({
    web: async (query) => { queries.push(query); return { items: overrides.items || [] }; },
    places: async (query) => { queries.push(query); return { items: [{ title: `Cafe ${query}`, url: 'https://www.google.com/maps/search/?api=1&query=-6.2,106.8', latitude: -6.2, longitude: 106.8 }] }; },
    journals: overrides.journals,
    readPublic: async () => { throw new Error('offline'); }
  });
  const tools = createUtilityTools({ research: assistant });
  let context;
  return {
    queries,
    async say(text, prior = context) {
      const intent = parseUtility(text, prior);
      assert.ok(intent, `Expected an intent for: ${text}`);
      const result = await tools.answer(intent, ctx, prior);
      context = result.context;
      return result;
    },
    get context() { return context; }
  };
}

test('a place correction reuses the cafe category and replaces only the city', async () => {
  const chat = conversation();
  await chat.say('cafe di Jakarta Selatan');
  const fixed = await chat.say('bukan Jakarta, maksudku Bandung');
  assert.equal(chat.queries.at(-1), 'cafe di Bandung');
  assert.match(fixed.text, /Cafe cafe di Bandung/);
  assert.doesNotMatch(chat.queries.at(-1), /Jakarta/);
});

test('an ambiguous term asks which sense, then searches only the chosen sense', async () => {
  const chat = conversation({ items: [{ title: 'Model AI', snippet: 'Model AI adalah program yang dilatih dari data untuk mengenali pola.', url: 'https://example.org/ai' }] });
  const ask = await chat.say('apa itu model');
  assert.equal(chat.queries.length, 0, 'no search before the sense is chosen');
  assert.match(ask.text, /AI.*bisnis.*matematika/s);
  const answer = await chat.say('1');
  assert.equal(chat.queries.at(-1), 'model AI pengertian');
  assert.match(answer.text, /Model AI adalah program/);
});

test('a missing cafe location asks for a place instead of searching or assuming GPS', async () => {
  const chat = conversation();
  const ask = await chat.say('cafe terdekat');
  assert.equal(chat.queries.length, 0);
  assert.match(ask.text, /kota|patokan/i);
  await chat.say('Surabaya');
  assert.match(chat.queries.at(-1), /^cafe di Surabaya$/);
});

test('simplifying an answer reuses retained source candidates and never searches the instruction words', async () => {
  const items = [
    { title: 'DNS', snippet: 'DNS adalah sistem penamaan hierarkis terdistribusi yang menerjemahkan nama domain menjadi alamat IP melalui banyak server otoritatif dan resolver rekursif.', url: 'https://example.org/long' },
    { title: 'DNS', snippet: 'DNS adalah sistem yang menerjemahkan nama domain menjadi alamat IP.', url: 'https://example.org/short' }
  ];
  const chat = conversation({ items });
  await chat.say('apa itu DNS');
  const searches = chat.queries.length;
  const simple = await chat.say('jelasin lebih sederhana');
  assert.equal(chat.queries.length, searches, 'a refinement never triggers a new web search');
  assert.doesNotMatch(chat.queries.join(' '), /sederhana/);
  assert.match(simple.text, /menerjemahkan nama domain menjadi alamat IP/);
});

test('a refinement with no research context asks for the answer instead of searching its own words', async () => {
  const chat = conversation();
  const result = await chat.say('jelasin lebih sederhana', undefined);
  assert.equal(chat.queries.length, 0);
  assert.match(result.text, /Balas penjelasan/);
});

test('journal filters merge into the retained request and keep the original topic', async () => {
  const searches = [];
  const journals = { search: async (query, options) => { searches.push({ query, options }); return { items: [], source: 'x', checkedAt: 'x' }; } };
  const chat = conversation({ journals });
  await chat.say('berikan jurnal konservasi mangrove sejak 2020');
  await chat.say('yang gratis aja');
  await chat.say('khusus tahun 2023');
  assert.deepEqual(searches.map((row) => row.query), ['konservasi mangrove', 'konservasi mangrove', 'konservasi mangrove']);
  assert.deepEqual(searches.at(-1).options, { fromYear: 2023, toYear: 2023, openAccess: true });
});

test('place price and rating filters are declined rather than reported as applied', async () => {
  const chat = conversation();
  await chat.say('cafe di Tebet');
  const before = chat.queries.length;
  const result = await chat.say('yang rating tertinggi');
  assert.equal(chat.queries.length, before);
  assert.match(result.text, /belum bisa/i);
});

test('an expansion-only snippet makes the assistant read the source page for a real definition', async () => {
  const reads = [];
  const assistant = createResearchAssistant({
    web: async () => ({ items: [{ title: 'SSD', snippet: 'SSD adalah singkatan dari Solid-State Drive.', url: 'https://example.org/ssd' }] }),
    readPublic: async (url) => { reads.push(url); return { pages: [{ text: 'SSD adalah media penyimpanan yang memakai memori flash tanpa bagian yang bergerak.' }] }; }
  });
  const result = await assistant.answer({}, ctx, parseResearch('apa itu SSD'), null);
  assert.deepEqual(reads, ['https://example.org/ssd']);
  assert.match(result.text, /memori flash/);
  assert.doesNotMatch(result.text, /singkatan dari/);
});
