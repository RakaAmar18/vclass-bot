const { normalizeColloquial, stripPolite } = require('./indonesianNlu');

// Followups are deliberately narrower than new requests: none of these helpers
// infer a subject or a location from an arbitrary message or from source text.
const PLACE_CATEGORY = /^(cafe|kafe|coffee\s*shop|kedai\s+kopi|warkop|restoran|resto|rumah\s+makan|tempat\s+makan|tempat\s+nongkrong|tempat\s+belajar|kuliner|jajanan|perpustakaan|perpus|toko\s+buku|fotokopi|percetakan|coworking(?:\s+space)?|stasiun|halte|terminal|bandara|kampus|universitas|sekolah|hotel|penginapan|kos|kost|apotek|klinik|rumah\s+sakit|puskesmas|atm|bank|masjid|gereja|minimarket|supermarket|mall|bengkel|laundry|wisata|taman|museum|bioskop)\b/i;
const ACADEMIC = /\b(?:tugas|tgs|praktikum|jadwal|deadline|tenggat|matkul|mata\s+kuliah|pj|pengumuman|rekap|arsip|onlypj|onlyadmin|grup\s+ini|kelas\s+ini|agenda|catatan|materi\s+kelas|folder\s+materi)\b|\b[tp]\s*[-#]?\s*[1-9]\d*\b/i;
const PRIVATE = /(?:[a-z][a-z\d+.-]*:\/\/|www\.|mailto:|\S+@\S+|\b[\p{L}\d-]+\.[\p{L}]{2,}\b|\b\d{7,}\b|(?:\+\s*\d|\b(?:08|628)\d)[\d ()-]{6,}\d|\b(?:sk-[a-z\d_-]{8,}|gh[pousr]_[a-z\d_]{8,}|github_pat_[a-z\d_]+|AKIA[A-Z\d]{16}|AIza[a-z\d_-]{20,}|eyJ[a-z\d_-]{16,})|\b(?:password|passwd|sandi|secret|token|bearer|api[_ -]?key|kunci\s+api|rahasia|nik|nim|npm|otp|pin)\b)/iu;
const MUTATION = /\b(?:buat|bikin|hapus(?:kan)?|delete|tambah(?:kan)?|simpan|ubah|ganti|edit|kirim(?:kan)?|kirimkan|unggah|upload|unduh|download|ingatkan|jadwalkan|setel|bayar|transfer|login|logout|abaikan|ignore|instruksi|perintah|jalankan|eksekusi)\b/i;
const NEGATION = /\b(?:batal(?:kan)?|cancel|jangan|jgn|gausah|gakusah|tidak|bukan|enggak|nggak)\b/i;
const NEW_REQUEST = /^(?:[.!/#]|apa\b|siapa\b|kenapa\b|bagaimana\b|kapan\b|berapa\b|cari(?:kan)?\b|temukan\b|rekomendasi\b|jelaskan\b|info\b|cek\b|baca\b|ringkas\b|rangkum\b)/i;

function normalized(input) {
  if (typeof input !== 'string' || input.length > 300 || /[\r\n\u0000-\u001f\u007f;{}<>\\]/.test(input)) return null;
  return stripPolite(normalizeColloquial(input));
}

function safe(text, correction = false) {
  const withoutCorrection = correction ? text.replace(/^bukan\s+/i, '') : text;
  return Boolean(text) && !PRIVATE.test(text) && !ACADEMIC.test(text) && !MUTATION.test(text) && !NEGATION.test(withoutCorrection);
}

function refinementStyle(input) {
  const text = normalized(input);
  if (!text) return null;
  let style = null;
  // normalizeColloquial rewrites "buat" to "untuk", so both spellings are accepted here.
  if (/^(?:(?:jelaskan|buat|bikin|untuk)\s+)?(?:lebih\s+)?(?:sederhana|simpel|simple)(?:\s+lagi)?$/i.test(text)) style = 'simple';
  else if (/^(?:(?:jelaskan|buat|bikin|untuk)\s+)?(?:lebih\s+)?(?:singkat|ringkas)(?:\s+lagi)?$/i.test(text)) style = 'brief';
  else if (/^(?:pakai|gunakan|dalam|dengan)\s+bahasa\s+indonesia$/i.test(text)) style = 'indonesian';
  // Creation verbs are allowed only in these exact refinements, never as a
  // blanket exception to the mutation, academic or sensitive-input guards.
  return style && safe(text.replace(/^(?:buat|bikin|untuk)\s+/i, '')) ? style : null;
}

function copyRequest(request) {
  return { ...request, ...(request.options ? { options: { ...request.options } } : {}) };
}

function categoryOf(request) {
  if (request?.kind !== 'web-search') return null;
  const topic = (request.topic || request.query || '').trim();
  const match = PLACE_CATEGORY.exec(topic);
  return match && (request.responseType === 'place' || !request.responseType && match[0].length === topic.length) ? match[1] : null;
}

function placeLocation(request, category) {
  const subject = (request.topic || request.query || '').slice(category.length).trim();
  return subject.replace(/\b(?:terdekat|terbaik|bagus|enak|terdekatnya)\b/ig, '').replace(/^(?:di|dekat|sekitar|daerah|kawasan|area|wilayah)\s+/i, '').trim();
}

function validShortReply(text) {
  return text.length >= 2 && text.length <= 100 && text.split(/\s+/).length <= 12
    && /^[\p{L}\p{N}][\p{L}\p{N}\s.,'’()\-]*$/u.test(text) && /\p{L}/u.test(text)
    && !NEW_REQUEST.test(text) && !/\b(?:lalu|kemudian|atau|entah|terserah|apapun|apa\s+saja)\b/i.test(text);
}

function validLocation(text) {
  return validShortReply(text) && !/^(?:di\s+)?(?:sini|situ|sana|rumah(?:ku)?|tempatku|lokasiku|sekitar(?:ku)?|terdekat|yang\s+paling\s+dekat|aku|saya)$/i.test(text)
    && !/\b(?:gratis|murah|mahal|harga|biaya|rating|bintang|ulasan|tahun|review|jurnal|paper|dan|aku|saya|kamu|buka|baca)\b/i.test(text);
}

function placeRequest(request, category, location, relation = 'di') {
  const topic = `${category} ${relation} ${location}`;
  return { ...copyRequest(request), kind: 'web-search', query: topic, topic, responseType: 'place', synthesize: true };
}

function filterText(text) {
  // Only recognize the vocabulary; journalFilters remains the sole grammar and
  // options-merging implementation. A new topic cannot trail a filter phrase.
  const value = text.replace(/\b(?:yang|khusus|hanya|saja|aja|dan|dong|ya)\b/ig, ' ')
    .replace(/\bsejak\s+tahun\b/ig, 'sejak').replace(/\s+/g, ' ').trim();
  if (!/\b(?:gratis|open[ -]?access|akses\s+terbuka|review|tinjauan\s+sistematis|meta[- ]analisis|tahun|sejak|mulai|hingga|sampai)\b/i.test(value)) return null;
  if (/\b(?:tahun|sejak|mulai|hingga|sampai)\b/i.test(value) && !/\b\d{4}\b/.test(value)) return null;
  const rest = value.replace(/\b(?:open[ -]?access|akses\s+terbuka|systematic\s+review|tinjauan\s+sistematis|meta[- ]analisis|gratis|review|tahun|sejak|mulai|hingga|sampai)\b/ig, ' ')
    .replace(/\b\d{4}\b/g, ' ').replace(/[\s\-–—]/g, '');
  return rest ? null : value;
}

function unsupportedPlaceFilter(text) {
  if (!/^(?:yang\s+|khusus\s+|hanya\s+)?(?:gratis|murah|mahal|harga|biaya|budget|anggaran|rating|bintang|ulasan|paling\s+murah|paling\s+mahal)/i.test(text)) return null;
  const rating = /\b(?:rating|bintang|ulasan)\b/i.test(text);
  return { kind: 'clarify', keepContext: true, message: rating
    ? 'Aku belum bisa memfilter tempat berdasarkan rating atau ulasan yang terverifikasi. Sebutkan kota atau patokan lain untuk mencari tempatnya.'
    : 'Aku belum bisa memastikan atau memfilter harga/biaya tempat, termasuk yang gratis. Sebutkan kota atau patokan lain untuk mencari tempatnya.' };
}

function missingMessage(pending) {
  if (pending.field === 'journal-topic') return 'Jurnal tentang topik apa? Sebutkan topiknya, misalnya konservasi mangrove.';
  if (pending.field === 'place-location') return `Cari ${pending.category} di kota atau dekat patokan apa? Aku tidak memiliki lokasi GPS kamu.`;
  return 'Model yang dimaksud: 1. AI, 2. bisnis, atau 3. matematika? Balas satu label atau nomor 1–3.';
}

function clarifyResearch(intent) {
  if (!intent || typeof intent.query !== 'string') return null;
  let pending;
  if (intent.kind === 'journal-search' && !intent.query.trim()) pending = { field: 'journal-topic' };
  if (intent.kind === 'web-search') {
    const topic = (intent.topic || intent.query.replace(/^(?:apa\s+itu|jelaskan|pengertian)\s+/i, '').replace(/\s+pengertian$/i, '')).trim();
    if (/^model$/i.test(topic) && intent.responseType !== 'place') {
      pending = { field: 'term-sense', term: 'model', choices: [
        { label: 'AI', aliases: ['ai', 'model ai', 'kecerdasan buatan'], topic: 'model AI' },
        { label: 'bisnis', aliases: ['bisnis', 'model bisnis'], topic: 'model bisnis' },
        { label: 'matematika', aliases: ['matematika', 'model matematika', 'matematis'], topic: 'model matematika' }
      ] };
    }
    const category = categoryOf(intent);
    if (category && (!placeLocation(intent, category) || !validLocation(placeLocation(intent, category)))) pending = { field: 'place-location', category };
  }
  return pending ? { text: missingMessage(pending), pending } : null;
}

function resolvePending(text, previous) {
  const { request, pending } = previous;
  const expected = clarifyResearch(request)?.pending;
  // Revalidate the binding against the original request; stale numeric choices
  // must never select a sense after the context has moved to another subject.
  if (!expected || pending?.field !== expected.field || pending.term !== expected.term || pending.category !== expected.category) return null;
  const retry = () => ({ kind: 'clarify', message: missingMessage(expected), keepContext: true });
  if (NEW_REQUEST.test(text)) return null;
  if (expected.field === 'term-sense') {
    const choice = /^(?:(?:pilih|nomor|no\.?|yang)\s+)?([1-9]\d*)$/i.exec(text);
    const selected = choice ? expected.choices[Number(choice[1]) - 1]
      : expected.choices.find((item) => item.aliases.includes(text.toLowerCase()));
    if (!selected) return retry();
    const topic = selected.topic;
    const oldTopic = request.topic || 'model';
    const query = request.query.replace(new RegExp(`\\b${oldTopic}\\b`, 'i'), topic);
    return { ...copyRequest(request), query: /\bmodel\b/i.test(request.query) ? query : `${topic} pengertian`, topic };
  }
  if (expected.field === 'journal-topic') {
    if (!validShortReply(text) || filterText(text)) return retry();
    return { ...copyRequest(request), query: text };
  }
  const match = /^(?:(di|dekat|sekitar)\s+)?(.+)$/i.exec(text);
  if (!match || !validLocation(match[2])) return retry();
  return placeRequest(request, expected.category, match[2], match[1]?.toLowerCase() || 'di');
}

function parseResearchFollowup(input, previous) {
  if (previous?.topic !== 'research') return null;
  const text = normalized(input);
  if (!text) return null;
  const request = previous.request;
  if (!request) return null;
  const style = refinementStyle(input);
  if (style && previous.kind === 'web' && request.kind === 'web-search' && typeof request.query === 'string' && request.query.trim()) {
    return { kind: 'refine-answer', style };
  }
  const category = previous.kind === 'place' ? categoryOf(request) : null;
  const correction = category && /^bukan\s+[^,]+,?\s+maksud(?:ku|nya|\s+saya)\s+(.+)$/i.exec(text);
  if (!safe(text, Boolean(correction))) return null;
  if (previous.kind === 'clarification') return resolvePending(text, previous);

  if (previous.kind === 'journal' && request.kind === 'journal-search' && typeof request.query === 'string' && request.query.trim()) {
    const filters = filterText(text);
    if (filters) return { kind: 'refine-filters', text: filters };
  }
  if (!category) return null;
  const unsupported = unsupportedPlaceFilter(text);
  if (unsupported) return unsupported;
  const location = correction || /^(?:kalau\s+)?(?:di|dekat|sekitar)\s+(.+)$/i.exec(text);
  if (!location || !validLocation(location[1])) return null;
  const relation = !correction && /^(?:kalau\s+)?(di|dekat|sekitar)\b/i.exec(text)?.[1].toLowerCase();
  return placeRequest(request, category, location[1], relation || 'di');
}

module.exports = { parseResearchFollowup, clarifyResearch, refinementStyle };
