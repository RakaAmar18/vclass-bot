const test = require('node:test');
const assert = require('node:assert/strict');
const { createSourceReading } = require('../storage/sourceReading');
const { createPublicSourceReader } = require('../storage/publicSource');
const { parseResearch } = require('../storage/researchAssistant');
const { parseUtility, createUtilityTools } = require('../storage/naturalUtilities');

const ctx = (from = '100@g.us', sender = '61111@s.whatsapp.net') => ({ from, sender, senderAliases: [sender] });
const source = { title: 'Materi basis data', scope: 'dokumen uji', pages: [{ number: 7, text: 'Normalisasi tidak menjamin query lebih cepat pada semua beban kerja. Normalisasi memisahkan ketergantungan data untuk mengurangi anomali pembaruan.' }] };

test('document questions retain negation and source page, refuse foreign actor/group/socket and expire', async () => {
  let now = 1000;
  const reader = createSourceReading({ clock: () => now });
  const socket = {}, caller = ctx();
  const reference = reader.remember(socket, caller, source);
  const result = await reader.answer(socket, caller, { mode: 'question', question: 'Apakah normalisasi menjamin query cepat?' }, { sourceRef: reference });
  assert.match(result.text, /tidak menjamin query lebih cepat/);
  assert.match(result.text, /7/);
  for (const [otherSocket, other] of [[socket, ctx('200@g.us')], [socket, ctx('100@g.us', '62222@s.whatsapp.net')], [{}, caller]]) {
    await assert.rejects(reader.answer(otherSocket, other, { mode: 'read' }, { sourceRef: reference }), /Konteks sumber/);
  }
  now += 10 * 60 * 1000;
  await assert.rejects(reader.answer(socket, caller, { mode: 'read' }, { sourceRef: reference }), /Konteks sumber/);
});

test('an uploaded source replaces old document context and unrelated questions never invent missing source facts', async () => {
  const reader = createSourceReading();
  const socket = {}, caller = { ...ctx(), message: { extendedTextMessage: { contextInfo: { quotedMessage: { conversation: source.pages[0].text } } } } };
  const result = await reader.answer(socket, caller, { hasSource: true, mode: 'summary' });
  const answer = await reader.answer(socket, caller, { mode: 'question', question: 'Apa penyebab gunung meletus?' }, result.context);
  assert.doesNotMatch(answer.text, /penyebabnya adalah|tekanan magma/);
  assert.equal(answer.context.sourceRef, result.context.sourceRef);
  await assert.rejects(reader.answer(socket, { ...caller, message: { viewOnceMessage: { message: { imageMessage: {} } } } }, { hasSource: true, mode: 'read' }), /sekali lihat/);
});

test('public source fetching rejects private DNS and revalidates redirected destinations before any next request', async () => {
  let requests = 0;
  const reader = createPublicSourceReader({
    lookup: async (host) => [{ address: host === 'public.test' ? '8.8.8.8' : '127.0.0.1', family: 4 }],
    request: async () => { requests++; return { redirect: 'http://internal.test/secrets' }; }
  });
  await assert.rejects(reader('https://public.test/article'), /privat|loopback/);
  assert.equal(requests, 1);
  await assert.rejects(reader('http://internal.test/secrets'), /privat|loopback/);
  assert.equal(requests, 1);
  await assert.rejects(reader('https://user:pass@public.test/article'), /kredensial/);
  assert.equal(requests, 1);
});

test('public article reading removes navigation and executable content but preserves article facts and source URL', async () => {
  const reader = createPublicSourceReader({
    lookup: async () => [{ address: '8.8.8.8', family: 4 }],
    request: async () => ({ contentType: 'text/html', body: Buffer.from('<html><title>Research notes</title><nav>BUY NOW</nav><article><p>Results did not establish a causal relationship between the two variables.</p><script>delete_everything()</script></article></html>') })
  });
  const result = await reader('https://public.test/article');
  assert.match(result.pages[0].text, /did not establish a causal relationship/);
  assert.doesNotMatch(result.pages[0].text, /BUY NOW|delete_everything/);
  assert.equal(result.url, 'https://public.test/article');
});

test('journal filters and followups preserve topic while academic class searches are not sent to web', () => {
  const request = parseResearch('cari jurnal malaria tahun 2021–2026 open access review');
  assert.equal(parseResearch('cafe di jakarta selatan').kind, 'web-search');
  assert.equal(parseResearch('rekomendasi cafe di tebet').kind, 'web-search');
  assert.deepEqual(request.options, { fromYear: 2021, toYear: 2026, openAccess: true, review: true });
  assert.equal(request.query, 'malaria');
  const next = parseResearch('yang tahun 2024 saja', { topic: 'research', kind: 'journal', query: 'malaria', request });
  assert.equal(next.query, 'malaria');
  assert.equal(next.options.fromYear, 2024);
  assert.equal(next.options.toYear, 2024);
  assert.equal(next.options.openAccess, true);
  for (const input of ['cari tugas ERD', 'cari ERD di tugas minggu ini', 'cari materi normalisasi', 'cari PJ Basis Data']) assert.equal(parseResearch(input), null);
  assert.equal(parseResearch('cari web aturan pengumpulan tugas').kind, 'web-search');
});

test('utility story routing calculates multi-step purchases rather than treating narrative as calculator syntax', async () => {
  const request = 'Beli 4 pensil harga satuan 2,5 ribu. Bayar 20 ribu. Berapa kembalian?';
  const intent = parseUtility(request);
  assert.equal(intent.action, 'story-math');
  const result = await createUtilityTools().answer(intent, ctx());
  assert.match(result.text, /Rp10\.000/);
  assert.equal(result.context, undefined, 'currency cannot become a dimensionless continuation');
  const missing = parseUtility('soal cerita: Budi membeli buku. Berapa kembaliannya?');
  const clarification = await createUtilityTools().answer(missing, ctx());
  assert.equal(clarification.context, undefined);
  assert.doesNotMatch(clarification.text, /Rp0\b/);
});

test('Indonesian conversational NLU recognizes colloquial questions, comparisons, definitions, and places while preserving academic/privacy guards', async () => {
  const { createResearchAssistant } = require('../storage/researchAssistant');
  for (const input of [
    'cafe di jakarta selatan',
    'rekom tempat nongkrong di blok m dong',
    'jelasin bedanya TCP sm UDP dong',
    'normalisasi 3NF itu apa sih?',
    'knp langit warna biru?',
    'kasih tau manfaat indeks database',
    'gmn cara kerja protokol HTTPS?',
    'perpus dekat stasiun cikini'
  ]) {
    const parsed = parseResearch(input);
    assert.ok(parsed, `Expected parsed research intent for: ${input}`);
    assert.equal(parsed.kind, 'web-search', input);
    assert.equal(parsed.synthesize, true, input);
  }
  for (const guarded of [
    'tugas besok apa?',
    'jadwal praktikum hari ini',
    'jelaskan XYZNamaRahasia https://private.example.com/secret 081234567890 password=besok',
    'apa itu kalkulator?',
    'kamu sedang apa',
    'cuaca bandung besok'
  ]) {
    assert.equal(parseResearch(guarded), null, `Must not intercept guarded input: ${guarded}`);
  }
  const assistant = createResearchAssistant({
    web: async (query) => ({
      items: [
        { title: 'TCP vs UDP', snippet: 'TCP berorientasi koneksi sedangkan UDP tanpa koneksi.', url: 'https://example.org/tcp-udp', engine: 'wikipedia' },
        { title: 'Protokol Jaringan', snippet: 'TCP menjamin urutan paket.', url: 'https://example.org/net', engine: 'duckduckgo' }
      ],
      checkedAt: '2026-10-27T06:00:00.000Z',
      source: 'SearXNG',
      limitations: 'Cuplikan mesin pencari.'
    })
  });
  const response = await assistant.answer({}, ctx(), parseResearch('jelasin bedanya TCP sm UDP dong'), null);
  assert.match(response.text, /TCP berorientasi koneksi/);
});
