const test = require('node:test');
const assert = require('node:assert/strict');
const { createJournalSearch } = require('../storage/journalSearch');

const NOW = Date.parse('2026-10-27T10:00:00Z');
const DOI = '10.1234/article-one';
function article(doi = DOI, fields = {}) {
  return { DOI: doi, type: 'journal-article', title: ['Evidence in learning'], 'container-title': ['Journal of Evidence'],
    publisher: 'Example Publisher', ISSN: ['1234-5679'], published: { 'date-parts': [[2024, 6, 1]] },
    author: [{ given: 'Dewi', family: 'Putri' }, { name: 'Learning Consortium' }], ...fields };
}
function record(work = article(), fields = {}) {
  return { doi: work.DOI, title: work.title[0], pubYear: String(work.published['date-parts'][0][0]),
    journalInfo: { journal: { title: work['container-title'][0], issn: work.ISSN[0] } },
    pubTypeList: { pubType: ['Journal Article', 'research-article'] }, isOpenAccess: 'N', ...fields };
}
function json(value, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } }); }
function list(items, total = items.length) { return { status: 'ok', 'message-type': 'work-list', message: { items, 'total-results': total } }; }
function fixture({ works = [article()], candidates = works, records = [], notices = new Map(), intercept, testCrossrefIntervalMs = 0 } = {}) {
  const calls = [];
  const client = createJournalSearch({ clock: () => NOW, testCrossrefIntervalMs, fetchImpl: async (url, options) => {
    url = new URL(url);
    calls.push({ url, options });
    assert.ok(['https://api.crossref.org', 'https://www.ebi.ac.uk'].includes(url.origin));
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers.Authorization, undefined);
    const special = await intercept?.(url, options);
    if (special !== undefined) return special;
    if (url.origin === 'https://api.crossref.org') {
      if (url.pathname === '/works') {
        const filter = url.searchParams.get('filter') || '';
        if (filter.startsWith('updates:')) {
          const found = notices.get(filter.slice('updates:'.length)) || [];
          return json(Array.isArray(found) ? list(found) : found);
        }
        return json(list(candidates));
      }
      const doi = decodeURIComponent(url.pathname.slice('/works/'.length));
      const work = works.find((entry) => entry.DOI.toLowerCase() === doi);
      return work ? json({ status: 'ok', 'message-type': 'work', message: work }) : json({}, 404);
    }
    assert.equal(url.pathname, '/europepmc/webservices/rest/search');
    const query = url.searchParams.get('query');
    const match = /^DOI:"([^"]+)"$/.exec(query);
    const results = match ? records.filter((entry) => entry.doi?.toLowerCase() === match[1]) : records;
    return json({ hitCount: results.length, resultList: { result: results } });
  } });
  return { client, calls };
}

test('search returns independently DOI-verified journal identity with a five-result cap and no model/key', async () => {
  const works = Array.from({ length: 9 }, (_, i) => article('10.1234/article-' + i));
  const { client, calls } = fixture({ works });
  const result = await client.search('learning evidence', { fromYear: 2020, toYear: 2025 });
  assert.equal(result.items.length, 5);
  assert.equal(result.checkedAt, new Date(NOW).toISOString());
  assert.deepEqual(result.items[0].authors, ['Dewi Putri', 'Learning Consortium']);
  assert.deepEqual(result.items[0].issn, ['1234-5679']);
  assert.equal(result.items[0].status, 'no-notice-found');
  assert.equal(result.items[0].openAccess, null);
  assert.equal(result.items[0].abstract, null);
  const exact = calls.filter(({ url }) => url.origin === 'https://api.crossref.org' && url.pathname !== '/works');
  assert.equal(exact.length, 5);
  for (const item of result.items) assert.ok(exact.some(({ url }) => decodeURIComponent(url.pathname.slice(7)) === item.doi));
  assert.ok(calls[0].url.searchParams.get('filter').includes('type:journal-article'));
  assert.ok(calls[0].url.searchParams.get('filter').includes('from-pub-date:2020'));
  assert.ok(result.limitations.length >= 3);
});

test('book, proceedings, preprint, fake journal identity, invalid ISSN and inconsistent exact DOI are rejected', async () => {
  const invalid = [
    article('10.1234/book', { type: 'book-chapter' }),
    article('10.1234/proceedings', { type: 'proceedings-article' }),
    article('10.1234/preprint', { type: 'posted-content' }),
    article('10.1234/no-journal', { 'container-title': [] }),
    article('10.1234/no-year', { published: {} }),
    article('10.1234/bad-issn', { ISSN: ['1234-5678'] }),
    article('10.1234/no-title', { title: [] })
  ];
  const good = article();
  const { client } = fixture({ works: [...invalid, good], candidates: [...invalid, article('10.1234/swapped'), good], intercept: (url) => {
    if (decodeURIComponent(url.pathname) === '/works/10.1234/swapped') return json({ status: 'ok', 'message-type': 'work', message: good });
  } });
  const result = await client.search('evidence');
  assert.deepEqual(result.items.map((item) => item.doi), [DOI]);
  assert.ok(result.limitations.some((value) => value.includes('metadata gagal/tidak konsisten=8')));
});

test('candidate title, year, journal and ISSN must agree with the exact DOI record', async () => {
  for (const change of [{ title: ['Invented title'] }, { published: { 'date-parts': [[2023]] } }, { 'container-title': ['Invented journal'] }, { ISSN: ['0378-5955'] }]) {
    const { client } = fixture({ candidates: [article(DOI, change)] });
    assert.equal((await client.search('evidence')).items.length, 0);
  }
});

test('retraction and withdrawal notices are discovered in the correct notice-to-original direction', async () => {
  for (const type of ['retraction', 'withdrawal']) {
    const original = article();
    const notice = article('10.1234/notice', { 'update-to': [{ DOI, type, source: 'publisher' }] });
    const notices = new Map([[DOI, [notice]]]);
    const { client } = fixture({ works: [original, notice], candidates: [original, notice], notices });
    const detail = await client.detail(DOI);
    assert.equal(detail.items[0].status, 'retracted');
    assert.deepEqual(detail.items[0].notices, [{ type: 'retraction', doi: notice.DOI, url: 'https://doi.org/10.1234%2Fnotice' }]);
    const result = await client.search('evidence');
    assert.equal(result.items.length, 0);
    assert.ok(result.limitations.some((value) => value.includes('ditarik/withdrawn=1') && value.includes('pemberitahuan=1')));
    // The notice's update-to does not imply that the notice itself was retracted.
    assert.equal((await client.detail(notice.DOI)).items[0].status, 'no-notice-found');
  }
});

test('original updated-by records work even if reverse lookup omits them; duplicate notices are deduplicated', async () => {
  const notice = { DOI: '10.1234/retraction', type: 'retraction', source: 'retraction-watch' };
  const work = article(DOI, { 'updated-by': [notice, { ...notice, source: 'publisher' }] });
  const { client } = fixture({ works: [work] });
  assert.equal((await client.detail(DOI)).items[0].status, 'retracted');
  assert.equal((await client.detail(DOI)).items[0].notices.length, 1);
  assert.equal((await client.search('evidence')).items.length, 0);
});

test('corrections and expressions of concern have distinct, source-backed statuses', async () => {
  for (const [type, status] of [['correction', 'corrected'], ['expression-of-concern', 'expression-of-concern']]) {
    const work = article(DOI, { 'updated-by': [{ DOI: '10.1234/notice', type }] });
    const { client } = fixture({ works: [work] });
    assert.equal((await client.detail(DOI)).items[0].status, status);
    const result = await client.search('evidence');
    assert.equal(result.items[0].status, status);
    assert.equal(result.items[0].notices[0].doi, '10.1234/notice');
  }
});

test('unavailable, incomplete or malformed notice checks never produce a clean recommendation', async () => {
  const variants = [
    { intercept: (url) => url.searchParams.get('filter')?.startsWith('updates:') ? json({}, 503) : undefined },
    { notices: new Map([[DOI, list([], 25)]]) },
    { notices: new Map([[DOI, [article('10.1234/unrelated', { 'update-to': [{ DOI: '10.1234/other', type: 'retraction' }] })]]]) },
    { works: [article(DOI, { 'updated-by': { type: 'retraction' } })] },
    { works: [article(DOI, { 'updated-by': [{ DOI: '10.1234/notice', type: 'unrecognized-update' }] })] }
  ];
  for (const variant of variants) {
    const { client } = fixture(variant);
    assert.equal((await client.detail(DOI)).items[0].status, 'unknown');
    assert.equal((await client.search('evidence')).items.length, 0);
  }
});

test('Europe PMC retracted-publication and correction-in evidence are honored, not correction-of direction', async () => {
  const cases = [
    [record(article(), { pubTypeList: { pubType: ['Retracted Publication'] } }), 'retracted'],
    [record(article(), { commentCorrectionList: { commentCorrection: [{ type: 'Retraction in', source: 'MED', id: '12345' }] } }), 'retracted'],
    [record(article(), { commentCorrectionList: { commentCorrection: [{ type: 'Erratum in', source: 'MED', id: '12345' }] } }), 'corrected'],
    [record(article(), { commentCorrectionList: { commentCorrection: [{ type: 'Retraction of', source: 'MED', id: '12345' }] } }), 'no-notice-found']
  ];
  for (const [entry, status] of cases) {
    const { client } = fixture({ records: [entry] });
    assert.equal((await client.detail(DOI)).items[0].status, status);
    assert.equal((await client.search('evidence')).items.length, status === 'retracted' ? 0 : 1);
  }
});

test('OA requires the legal Europe PMC subset and a PMC identifier, not publisher/PDF/DOI links', async () => {
  const work = article(DOI, { link: [{ URL: 'https://publisher.test/paper.pdf', 'content-type': 'application/pdf' }] });
  const variants = [
    [record(work, { isOpenAccess: 'N', pmcid: 'PMC123', fullTextUrlList: { fullTextUrl: [{ url: 'https://evil.test/paper.pdf', availabilityCode: 'OA' }] } }), false],
    [record(work, { isOpenAccess: 'Y', pmcid: 'https://evil.test/' }), null],
    [record(work, { isOpenAccess: 'Y', pmcid: 'PMC123' }), true]
  ];
  for (const [entry, expected] of variants) {
    const { client, calls } = fixture({ works: [work], records: [entry] });
    const detail = await client.detail(DOI);
    assert.equal(detail.items[0].openAccess, expected);
    assert.equal(detail.items[0].openAccessUrl, expected === true ? 'https://europepmc.org/articles/PMC123' : null);
    const result = await client.search('evidence', { openAccess: true });
    assert.equal(result.items.length, expected === true ? 1 : 0);
    assert.ok(calls.every(({ url }) => !url.hostname.includes('publisher') && !url.hostname.includes('evil')));
  }
});

test('review filter uses provider publication types rather than matching a title keyword', async () => {
  const work = article(DOI, { title: ['A review of learning'] });
  const { client } = fixture({ works: [work], records: [record(work)] });
  assert.equal((await client.search('learning', { review: true })).items.length, 0);
  const reviewed = fixture({ works: [work], records: [record(work, { pubTypeList: { pubType: ['Journal Article', 'Systematic Review'] } })] });
  assert.equal((await reviewed.client.search('learning', { review: true })).items.length, 1);
  assert.equal((await reviewed.client.search('learning', { review: false })).items.length, 0);
});

test('unknown OA and review evidence are not treated as closed-access or non-review evidence', async () => {
  const { client } = fixture();
  assert.equal((await client.search('learning', { openAccess: false })).items.length, 0);
  assert.equal((await client.search('learning', { review: false })).items.length, 0);
  const known = fixture({ records: [record()] });
  assert.equal((await known.client.search('learning', { openAccess: false, review: false })).items.length, 1);
});

test('mismatched supplementary DOI, title, year or journal never supplies an abstract or legal OA claim', async () => {
  const work = article();
  for (const change of [{ doi: '10.1234/wrong' }, { title: 'Different article' }, { pubYear: '2001' }, { journalInfo: { journal: { title: 'Other Journal', issn: '0378-5955' } } }]) {
    const { client } = fixture({ records: [record(work, { abstractText: 'WRONG ARTICLE', isOpenAccess: 'Y', pmcid: 'PMC123', ...change })] });
    const result = await client.detail(DOI);
    assert.equal(result.items[0].abstract, null);
    assert.equal(result.items[0].openAccess, null);
  }
});

test('abstract returns actual JATS/HTML text with boundaries, entities and meaningful notation preserved', async () => {
  const work = article(DOI, { abstract: '<jats:abstract><jats:title>Methods</jats:title><jats:p>H<sub>2</sub>O &amp; learning.</jats:p><jats:p>Accuracy 95%.</jats:p><script>steal()</script></jats:abstract>' });
  const { client } = fixture({ works: [work] });
  assert.equal((await client.abstract(DOI)).items[0].abstract, 'Methods H2O & learning. Accuracy 95%.');
  const supplemental = fixture({ records: [record(article(), { abstractText: '<h4>Results</h4><p>Observed evidence.</p>' })] });
  assert.equal((await supplemental.client.abstract(DOI)).items[0].abstract, 'Results Observed evidence.');
  assert.equal((await fixture().client.abstract(DOI)).items[0].abstract, null);
});

test('DOIs normalize safely and URL-encode suffixes; arbitrary URLs and malicious input never fetch', async () => {
  const doi = '10.1234/a;b(c)/part';
  const { client, calls } = fixture({ works: [article(doi)] });
  assert.equal((await client.detail('https://doi.org/' + encodeURIComponent(doi.toUpperCase()))).items[0].doi, doi);
  assert.ok(calls.some(({ url }) => url.pathname === '/works/10.1234%2Fa%3Bb(c)%2Fpart'));
  const before = calls.length;
  for (const input of ['https://evil.test/10.1234/a', 'http://doi.org/10.1234/a', 'https://doi.org/10.1234/a?token=secret', 'https://doi.org/10.1234/a#fragment', '10.1234/a\nBAD', '10.1234/a" OR *:*', { DOI }]) await assert.rejects(client.detail(input), { code: 'INVALID_DOI' });
  assert.equal(calls.length, before);
});

test('query and filter validation happens before requests; Europe PMC query operators are literal topic words', async () => {
  const { client, calls } = fixture();
  for (const query of ['', 'x'.repeat(201), 'https://evil.test/', 'topic\nsecret', null]) await assert.rejects(client.search(query), { code: 'INVALID_QUERY' });
  for (const options of [null, [], { apiKey: 'secret' }, { fromYear: '2024' }, { fromYear: 2025, toYear: 2020 }, { openAccess: 'yes' }, { review: 1 }]) await assert.rejects(client.search('learning', options), { code: 'INVALID_OPTIONS' });
  assert.equal(calls.length, 0);
  await client.search('learning OR SRC:PPR', { openAccess: true });
  const query = calls[0].url.searchParams.get('query');
  assert.ok(query.includes('"learning" AND "OR" AND "SRC" AND "PPR"'));
  assert.ok(query.includes('OPEN_ACCESS:Y'));
});

test('quota, network, malformed schema and oversize failures are honest and do not leak upstream tokens', async () => {
  const cases = [
    [() => json({ token: 'PRIVATE_TOKEN' }, 429), 'QUOTA'],
    [() => { throw new Error('PRIVATE_TOKEN https://provider/?key=PRIVATE_TOKEN'); }, 'NETWORK'],
    [() => new Response('PRIVATE_TOKEN malformed'), 'INVALID_SCHEMA'],
    [() => json({ token: 'PRIVATE_TOKEN' }), 'INVALID_SCHEMA'],
    [() => new Response('{}', { headers: { 'content-length': String(3 * 1024 * 1024) } }), 'RESPONSE_LIMIT'],
    [() => new Response(' '.repeat(2 * 1024 * 1024 + 1)), 'RESPONSE_LIMIT']
  ];
  for (const [intercept, code] of cases) {
    const { client } = fixture({ intercept });
    await assert.rejects(client.search('learning'), (error) => error.code === code && !String(error).includes('PRIVATE_TOKEN') && !JSON.stringify(error).includes('PRIVATE_TOKEN'));
  }
});

test('Europe PMC outage preserves Crossref metadata without inventing abstracts or OA; required filters fail honestly', async () => {
  const { client } = fixture({ intercept: (url) => url.origin === 'https://www.ebi.ac.uk' ? json({}, 503) : undefined });
  const result = await client.detail(DOI);
  assert.equal(result.items[0].status, 'no-notice-found');
  assert.equal(result.items[0].abstract, null);
  assert.equal(result.items[0].openAccess, null);
  assert.ok(result.limitations.length > 3);
  await assert.rejects(client.search('learning', { openAccess: true }), { code: 'UPSTREAM' });
});

test('duplicate candidates are not repeated or repeatedly verified and year filters remain locally enforced', async () => {
  const { client, calls } = fixture({ candidates: [article(), article()] });
  assert.equal((await client.search('learning')).items.length, 1);
  assert.equal(calls.filter(({ url }) => url.pathname === '/works/10.1234%2Farticle-one').length, 1);
  assert.equal((await client.search('learning', { fromYear: 2025 })).items.length, 0);
});

test('documented in-situ updates target their own DOI and are not confused with separate notices', async () => {
  for (const [type, expected, count] of [['correction', 'corrected', 1], ['retraction', 'retracted', 0]]) {
    const work = article(DOI, { 'update-to': [{ DOI, type }] });
    const { client } = fixture({ works: [work] });
    assert.equal((await client.detail(DOI)).items[0].status, expected);
    assert.equal((await client.search('learning')).items.length, count);
  }
});

test('malformed supplementary status lists and invalid notice identifiers do not grant clean status', async () => {
  const entries = [
    record(article(), { pubTypeList: { pubType: { type: 'Review' } } }),
    record(article(), { commentCorrectionList: { commentCorrection: 'invalid' } })
  ];
  for (const entry of entries) {
    const { client } = fixture({ records: [entry] });
    assert.equal((await client.detail(DOI)).items[0].status, 'unknown');
    assert.equal((await client.search('learning')).items.length, 0);
  }
  const { client } = fixture({ works: [article(DOI, { 'updated-by': [{ DOI: 'https://evil.test/', type: 'correction' }] })] });
  assert.equal((await client.detail(DOI)).items[0].status, 'unknown');
});

test('explicit registry retracted/withdrawn title labels are excluded even without registered relationships', async () => {
  for (const label of ['RETRACTED:', 'WITHDRAWN:', '[RETRACTED]:']) {
    const work = article(DOI, { title: [label + ' Evidence in learning'] });
    const { client } = fixture({ works: [work] });
    assert.equal((await client.detail(DOI)).items[0].status, 'retracted');
    assert.equal((await client.search('learning')).items.length, 0);
  }
});

test('Europe PMC notice publication types do not become ordinary journal recommendations', async () => {
  for (const type of ['Retraction of Publication', 'Published Erratum']) {
    const { client } = fixture({ records: [record(article(), { pubTypeList: { pubType: [type] } })] });
    assert.equal((await client.search('learning')).items.length, 0);
  }
});

function delayedRequest(ms, signal, onActive = () => {}) {
  return new Promise((resolve, reject) => {
    onActive(1);
    const finish = () => {
      signal.removeEventListener('abort', abort);
      onActive(-1);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      onActive(-1);
      reject(new Error('simulated request aborted'));
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

test('search enforces a 45-second total deadline across discovery and verification, aborting all pending requests', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let active = 0;
  const works = [article(), article('10.1234/second')];
  const { client, calls } = fixture({ works, intercept: async (url, options) => {
    await delayedRequest(9000, options.signal, (change) => { active += change; });
  } });
  const rejected = assert.rejects(client.search('learning'), { code: 'TIMEOUT' });
  await new Promise(setImmediate);
  for (let step = 0; step < 5; step++) {
    t.mock.timers.tick(9000);
    await new Promise(setImmediate);
  }
  await rejected;
  assert.equal(active, 0);
  assert.equal(calls.length, 5);
  const completedCalls = calls.length;
  t.mock.timers.tick(120000);
  await new Promise(setImmediate);
  assert.equal(calls.length, completedCalls, 'No later candidates start after the total deadline');
});

test('a search timeout does not abort a concurrent detail operation with its own remaining budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const independent = '10.1234/independent';
  const works = [article(), article('10.1234/second'), article(independent)];
  const { client } = fixture({ works, intercept: async (url, options) => {
    await delayedRequest(9000, options.signal);
  } });
  const rejected = assert.rejects(client.search('learning'), { code: 'TIMEOUT' });
  await new Promise(setImmediate);
  for (let step = 0; step < 4; step++) {
    t.mock.timers.tick(9000);
    await new Promise(setImmediate);
  }
  const detail = client.detail(independent);
  await new Promise(setImmediate);
  t.mock.timers.tick(9000);
  await new Promise(setImmediate);
  await rejected;
  for (let step = 0; step < 3; step++) {
    t.mock.timers.tick(9000);
    await new Promise(setImmediate);
  }
  const result = await detail;
  assert.equal(result.items[0].doi, independent);
  assert.equal(result.items[0].status, 'no-notice-found');
});

test('a per-request notice timeout leaves detail unknown instead of supplying a clean status', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client } = fixture({ intercept: async (url, options) => {
    if (url.searchParams.get('filter')?.startsWith('updates:')) await delayedRequest(11000, options.signal);
  } });
  const detail = client.detail(DOI);
  await new Promise(setImmediate);
  t.mock.timers.tick(10000);
  await new Promise(setImmediate);
  assert.equal((await detail).items[0].status, 'unknown');
});

test('a quota response stops candidate verification immediately without retrying any provider', async () => {
  for (const phase of ['exact', 'notice', 'europe-pmc']) {
    const works = [article(), article('10.1234/second')];
    const { client, calls } = fixture({ works, intercept: (url) => {
      if (phase === 'exact' && url.pathname === '/works/10.1234%2Farticle-one'
        || phase === 'notice' && url.searchParams.get('filter')?.startsWith('updates:')
        || phase === 'europe-pmc' && url.origin === 'https://www.ebi.ac.uk') return json({}, 429);
    } });
    await assert.rejects(client.search('learning'), { code: 'QUOTA' });
    assert.equal(calls.length, phase === 'exact' ? 2 : phase === 'notice' ? 3 : 4);
    assert.ok(!calls.some(({ url }) => url.pathname === '/works/10.1234%2Fsecond'));
    const detailFixture = fixture({ works, intercept: (url) => {
      if (phase === 'exact' && url.pathname === '/works/10.1234%2Farticle-one'
        || phase === 'notice' && url.searchParams.get('filter')?.startsWith('updates:')
        || phase === 'europe-pmc' && url.origin === 'https://www.ebi.ac.uk') return json({}, 429);
    } });
    await assert.rejects(detailFixture.client.detail(DOI), { code: 'QUOTA' });
    assert.equal(detailFixture.calls.length, phase === 'exact' ? 1 : phase === 'notice' ? 2 : 3);
  }
});

test('Crossref requests are globally serialized with at least 1100ms start spacing across client instances', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const starts = [];
  let active = 0;
  const intercept = async (url, options) => {
    if (url.origin !== 'https://api.crossref.org') return;
    starts.push(Date.now());
    active++;
    assert.equal(active, 1, 'The prior Crossref response must finish before another starts');
    try { await delayedRequest(100, options.signal); }
    finally { active--; }
  };
  const first = fixture({ testCrossrefIntervalMs: 1100, intercept });
  const second = fixture({ testCrossrefIntervalMs: 1100, intercept });
  const completed = Promise.all([first.client.detail(DOI), second.client.detail(DOI)]);
  await new Promise(setImmediate);
  for (let step = 0; step < 8; step++) {
    t.mock.timers.tick(1100);
    await new Promise(setImmediate);
  }
  assert.equal((await completed).length, 2);
  assert.equal(starts.length, 4);
  assert.equal(active, 0);
  for (let index = 1; index < starts.length; index++) assert.ok(starts[index] - starts[index - 1] >= 1100);
});

test('operation expiry cancels active pacing waits and queued Crossref work before any fetch starts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  await fixture().client.detail(DOI);
  const first = fixture({ testCrossrefIntervalMs: 60000 });
  const second = fixture({ testCrossrefIntervalMs: 60000 });
  const firstExpired = assert.rejects(first.client.detail(DOI), { code: 'TIMEOUT' });
  const secondExpired = assert.rejects(second.client.detail(DOI), { code: 'TIMEOUT' });
  await new Promise(setImmediate);
  t.mock.timers.tick(45000);
  await new Promise(setImmediate);
  await Promise.all([firstExpired, secondExpired]);
  assert.equal(first.calls.length + second.calls.length, 0);
  t.mock.timers.tick(120000);
  await new Promise(setImmediate);
  assert.equal(first.calls.length + second.calls.length, 0);
});
