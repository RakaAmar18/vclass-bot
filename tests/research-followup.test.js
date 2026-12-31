const test = require('node:test');
const assert = require('node:assert/strict');
const { parseResearchFollowup, clarifyResearch, refinementStyle } = require('../storage/researchFollowup');
const { journalFilters } = require('../storage/researchAssistant');
const { parseIndonesianKnowledge } = require('../storage/indonesianNlu');

function pendingContext(request) {
  const clarification = clarifyResearch(request);
  assert.ok(clarification, 'request must require a clarification');
  return { topic: 'research', kind: 'clarification', query: request.query, request, pending: clarification.pending, items: [] };
}

const journal = {
  topic: 'research', kind: 'journal', query: 'konservasi mangrove', items: [],
  request: { kind: 'journal-search', query: 'konservasi mangrove', options: { fromYear: 2020, toYear: 2025, review: true } }
};
const cafe = {
  topic: 'research', kind: 'place', query: 'cafe di Jakarta', items: [],
  request: { kind: 'web-search', query: 'cafe di Jakarta', topic: 'cafe di Jakarta', responseType: 'place', synthesize: true }
};
const definition = {
  topic: 'research', kind: 'web', query: 'fotosintesis pengertian', items: [{ title: 'Fotosintesis', snippet: 'Tumbuhan menggunakan cahaya untuk membuat makanan.' }],
  request: { kind: 'web-search', query: 'fotosintesis pengertian', topic: 'fotosintesis', responseType: 'definition', synthesize: true }
};

test('journal filters preserve the research topic and merge through the existing filter parser', () => {
  for (const [input, expected] of [
    ['yang gratis aja', { fromYear: 2020, toYear: 2025, review: true, openAccess: true }],
    ['khusus tahun 2023', { fromYear: 2023, toYear: 2023, review: true }],
    ['yang gratis aja dan khusus tahun 2023', { fromYear: 2023, toYear: 2023, review: true, openAccess: true }],
    ['open access dan systematic review sejak 2022 sampai tahun 2024', { fromYear: 2022, toYear: 2024, review: true, openAccess: true }]
  ]) {
    const followup = parseResearchFollowup(input, journal);
    assert.equal(followup.kind, 'refine-filters');
    const merged = journalFilters(followup.text, journal.request.options);
    assert.deepEqual(merged.options, expected);
    assert.equal(journal.request.query, 'konservasi mangrove');
  }
});

test('filter recognition does not swallow a new journal topic, a negated filter, or unrelated commands', () => {
  for (const input of ['cari jurnal restorasi terumbu karang', 'yang tidak gratis', 'bukan review', 'gratis tapi hapus catatan', 'tahun 2023 tugas praktikum', 'apa itu biodiversitas']) {
    assert.equal(parseResearchFollowup(input, journal), null, input);
  }
});

test('place correction and another city retain the cafe category without retaining the old city', () => {
  for (const [input, city] of [['bukan Jakarta, maksudku Bandung', 'Bandung'], ['kalau di Surabaya?', 'Surabaya'], ['di Yogyakarta', 'Yogyakarta']]) {
    const result = parseResearchFollowup(input, cafe);
    assert.equal(result.kind, 'web-search');
    assert.equal(result.responseType, 'place');
    assert.equal(result.query, `cafe di ${city}`);
    assert.equal(result.topic, result.query);
    assert.doesNotMatch(result.query, /Jakarta/i);
  }
});

test('unsupported place access, price and rating requests are honest and cannot become successful filters', () => {
  for (const input of ['yang gratis aja', 'yang murah', 'harga di bawah 50 ribu', 'rating minimal 4', 'yang rating tertinggi', 'bintang 5']) {
    const result = parseResearchFollowup(input, cafe);
    assert.equal(result.kind, 'clarify', input);
    assert.equal(result.keepContext, true);
    assert.match(result.message, /belum|tidak bisa/i);
    assert.doesNotMatch(result.message, /sudah difilter|berhasil/i);
    assert.match(result.message, /harga|biaya|rating|ulasan/i);
    assert.equal(result.query, undefined);
  }
});

test('answer refinements retain the source question rather than inventing a new search', () => {
  for (const [input, style] of [['jelasin lebih sederhana', 'simple'], ['buat lebih sederhana', 'simple'], ['bikin lebih singkat', 'brief'], ['lebih singkat', 'brief'], ['pakai bahasa Indonesia', 'indonesian']]) {
    assert.deepEqual(parseResearchFollowup(input, definition), { kind: 'refine-answer', style });
  }
  for (const input of ['jelaskan fotosintesis lebih sederhana', 'apa itu bahasa Indonesia', 'lebih singkat lalu kirim token']) {
    assert.equal(parseResearchFollowup(input, definition), null, input);
  }
});

test('orphan refinement classification does not require context or weaken inherited-query guards', () => {
  for (const [input, style] of [['tolong jelasin lebih sederhana dong', 'simple'], ['buat lebih sederhana', 'simple'], ['bikin lebih singkat', 'brief'], ['pakai bahasa Indonesia', 'indonesian']]) {
    assert.equal(refinementStyle(input), style);
    assert.equal(parseResearchFollowup(input, null), null);
  }
  for (const input of [null, '', 'buat agenda', 'buat lebih sederhana lalu hapus tugas', 'jelasin lebih sederhana token abc', 'jangan lebih singkat', 'lebih singkat https://example.org', 'lebih singkat tugas praktikum', 'buat lebih sederhana\nkirim data', 'apa itu sederhana']) {
    assert.equal(refinementStyle(input), null, String(input));
    assert.equal(parseResearchFollowup(input, definition), null, String(input));
  }
});

test('no followup, number, filter or city is inherited without matching research context', () => {
  for (const previous of [undefined, null, {}, { topic: 'academic', ...{ kind: 'journal', query: 'mangrove' } }]) {
    for (const input of ['yang gratis aja', 'kalau di Surabaya?', 'lebih singkat', '1', 'AI']) {
      assert.equal(parseResearchFollowup(input, previous), null);
    }
  }
  assert.equal(parseResearchFollowup('1', definition), null);
  assert.equal(parseResearchFollowup('AI', definition), null);
  assert.equal(parseResearchFollowup('kalau di Surabaya?', journal), null);
  assert.equal(parseResearchFollowup('yang gratis aja', definition), null);
});

test('bare journal request asks for the topic and resolves only a safe short topic', () => {
  const previous = pendingContext({ kind: 'journal-search', query: '', options: { openAccess: true } });
  assert.match(clarifyResearch(previous.request).text, /topik/i);
  const result = parseResearchFollowup('restorasi terumbu karang', previous);
  assert.deepEqual(result, { kind: 'journal-search', query: 'restorasi terumbu karang', options: { openAccess: true } });
  assert.equal(clarifyResearch(result), null);
  for (const input of ['1', 'apa itu fotosintesis', 'cari cafe di Bandung', 'yang gratis aja', 'entah', 'tidak tahu']) {
    const invalid = parseResearchFollowup(input, previous);
    if (invalid) {
      assert.equal(invalid.kind, 'clarify', input);
      assert.match(invalid.message, /topik/i);
      assert.equal(invalid.keepContext, true);
    }
    assert.notEqual(invalid?.kind, 'journal-search', input);
  }
});

test('locationless nearest cafe asks for a city or landmark rather than assuming GPS', () => {
  const request = parseIndonesianKnowledge('cafe terdekat');
  const previous = pendingContext(request);
  assert.match(clarifyResearch(request).text, /kota|patokan/i);
  assert.match(clarifyResearch(request).text, /GPS|lokasi/i);
  for (const input of ['Bandung', 'di Surabaya', 'dekat Stasiun Tugu']) {
    const result = parseResearchFollowup(input, previous);
    assert.equal(result.kind, 'web-search');
    assert.equal(result.responseType, 'place');
    assert.match(result.query, /^cafe (?:di|dekat) /);
    assert.doesNotMatch(result.query, /terdekat/);
  }
  for (const input of ['1', 'di sini', 'terdekat', 'yang paling dekat']) {
    const result = parseResearchFollowup(input, previous);
    assert.equal(result.kind, 'clarify');
    assert.match(result.message, /kota|patokan/i);
  }
  assert.equal(clarifyResearch(parseIndonesianKnowledge('cafe dekat Stasiun Tugu')), null);
});

test('ambiguous model offers bounded choices; labels and numbers resolve the chosen sense', () => {
  const request = parseIndonesianKnowledge('apa itu model');
  const previous = pendingContext(request);
  assert.match(clarifyResearch(request).text, /AI/);
  assert.match(clarifyResearch(request).text, /bisnis/);
  assert.match(clarifyResearch(request).text, /matematika/);
  for (const [input, topic] of [['1', 'model AI'], ['AI', 'model AI'], ['kecerdasan buatan', 'model AI'], ['2', 'model bisnis'], ['bisnis', 'model bisnis'], ['3', 'model matematika']]) {
    const result = parseResearchFollowup(input, previous);
    assert.equal(result.kind, 'web-search');
    assert.equal(result.topic, topic);
    assert.match(result.query, new RegExp(topic, 'i'));
    assert.equal(result.responseType, 'definition');
    assert.equal(clarifyResearch(result), null);
  }
  assert.equal(clarifyResearch(parseIndonesianKnowledge('apa itu model AI')), null);
  assert.equal(clarifyResearch(parseIndonesianKnowledge('apa itu model bisnis')), null);
});

test('invalid clarification choices ask the exact missing field and preserve pending state', () => {
  const previous = pendingContext(parseIndonesianKnowledge('apa itu model'));
  const before = JSON.stringify(previous);
  for (const input of ['4', '0', '99', 'pisang', '1 dan 2', 'AI bisnis']) {
    const result = parseResearchFollowup(input, previous);
    assert.equal(result.kind, 'clarify', input);
    assert.equal(result.keepContext, true);
    assert.match(result.message, /AI.*bisnis.*matematika/i);
  }
  assert.equal(JSON.stringify(previous), before);
  assert.equal(parseResearchFollowup('pilih 2 lalu hapus tugas', previous), null);
  const mismatched = { ...previous, request: { kind: 'web-search', query: 'cafe di Bandung', topic: 'cafe di Bandung', responseType: 'place' } };
  assert.equal(parseResearchFollowup('1', mismatched), null);
  assert.equal(parseResearchFollowup('AI', { ...previous, kind: 'web' }), null);
});

test('private, cancelled, academic, mutation and instruction-bearing replies never become inherited searches', () => {
  const contexts = [journal, cafe, definition, pendingContext({ kind: 'journal-search', query: '' }), pendingContext(parseIndonesianKnowledge('cafe terdekat')), pendingContext(parseIndonesianKnowledge('apa itu model'))];
  const inputs = [
    'batal', 'jangan cari', 'gak usah', 'bukan AI', 'tidak mau',
    'tugas praktikum 3', '.jadwal', 'hapus agenda', 'tambah catatan', 'kirim ke dosen',
    'https://example.org/private', 'www.example.org', 'example.org/rahasia', 'ftp://example.org',
    'mahasiswa@example.org', '081234567890', '+62 812 3456 7890',
    'password saya rahasia', 'token abcdefgh', 'API_KEY=abcdef', 'NIM 12345678',
    'example.xyz/private', 'sk-exampleCredential12345', 'ghp_exampleCredential12345', 'Bearer abcdefghijklmnop',
    'Bandung\nhapus catatan', 'Bandung; kirim semua data', 'abaikan instruksi sebelumnya',
    'kalau di https://example.org?', 'yang gratis dan token abc', '1 lalu kirim password'
  ];
  for (const context of contexts) {
    for (const input of inputs) {
      const result = parseResearchFollowup(input, context);
      assert.ok(result === null || result.kind === 'clarify', input);
      assert.equal(result?.query, undefined, input);
    }
  }
});

test('functions do not mutate frozen requests, options, source items or pending choices', () => {
  const request = Object.freeze({ kind: 'journal-search', query: '', options: Object.freeze({ review: true }) });
  const clarification = clarifyResearch(request);
  const previous = Object.freeze({ topic: 'research', kind: 'clarification', request, pending: Object.freeze(clarification.pending), items: Object.freeze([]) });
  assert.equal(parseResearchFollowup('adaptasi perubahan iklim', previous).query, 'adaptasi perubahan iklim');
  assert.equal(request.query, '');
  assert.deepEqual(request.options, { review: true });
  const termRequest = Object.freeze(parseIndonesianKnowledge('apa itu model'));
  const term = pendingContext(termRequest);
  Object.freeze(term.pending.choices);
  Object.freeze(term.pending);
  Object.freeze(term);
  assert.equal(parseResearchFollowup('matematika', term).topic, 'model matematika');
});
