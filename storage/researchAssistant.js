const { createJournalSearch } = require('./journalSearch');
const { createWebSearch } = require('./webSearch');
const { sourceReading } = require('./sourceReading');
const { load } = require('cheerio');
const { plainText } = require('./chatPresentation');
const { parseIndonesianKnowledge } = require('./indonesianNlu');
const { answerKnowledge, knowledgeSources } = require('./knowledgeResponse');
const { createPlaceSearch } = require('./placeSearch');
const { createPublicSourceReader } = require('./publicSource');
const { parseResearchFollowup, clarifyResearch, refinementStyle } = require('./researchFollowup');
const clean = (value, max = 300) => plainText(value || '').replace(/[*_~`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const STATUS = { 'no-notice-found': 'Tidak ditemukan pemberitahuan pembaruan/penarikan di registri saat dicek', corrected: 'Ada koreksi; baca pemberitahuannya', 'expression-of-concern': 'Ada pernyataan kekhawatiran; perlu kehati-hatian', retracted: 'DITARIK — bukan rekomendasi untuk dijadikan dasar', unknown: 'Status pembaruan belum dapat dipastikan' };

function journalFilters(value, old = {}) {
  let text = value; const options = { ...old };
  const range = /\b(?:tahun\s*)?(\d{4})\s*[-–—]\s*(\d{4})\b/i.exec(text);
  const since = /\b(?:sejak|mulai(?:\s+tahun)?)\s+(\d{4})\b/i.exec(text);
  const until = /\b(?:hingga|sampai)(?:\s+tahun)?\s+(\d{4})\b/i.exec(text);
  const exact = /\btahun\s+(\d{4})\b/i.exec(text);
  if (range) { options.fromYear = Number(range[1]); options.toYear = Number(range[2]); text = text.replace(range[0], ' '); }
  else if (since || until) {
    if (since) { options.fromYear = Number(since[1]); text = text.replace(since[0], ' '); }
    if (until) { options.toYear = Number(until[1]); text = text.replace(until[0], ' '); }
  } else if (exact) { options.fromYear = options.toYear = Number(exact[1]); text = text.replace(exact[0], ' '); }
  if (/\b(?:open[ -]?access|akses terbuka|gratis)\b/i.test(text)) { options.openAccess = true; text = text.replace(/\b(?:open[ -]?access|akses terbuka|gratis)\b/ig, ' '); }
  if (/\b(?:systematic review|tinjauan sistematis|review|meta[- ]analisis)\b/i.test(text)) {
    options.review = true; text = text.replace(/\b(?:systematic review|tinjauan sistematis|review|meta[- ]analisis)\b/ig, ' ');
  }
  text = text.replace(/^(?:tentang|mengenai|topik)\s+/i, '').replace(/\b(?:yang|saja|aja|dong|ya)\b/ig, ' ').replace(/\s+/g, ' ').trim();
  return { query: text, options };
}

function parseResearch(input, previous, { knowledge: allowKnowledge = true } = {}) {
  if (typeof input !== 'string' || input.length > 1000) return null;
  const continuation = parseResearchFollowup(input, previous);
  if (continuation?.kind === 'refine-filters') {
    const request = previous.request;
    return { kind: 'journal-search', query: request.query, options: journalFilters(continuation.text, request.options).options };
  }
  if (continuation) return continuation;
  if (allowKnowledge && refinementStyle(input)) return { kind: 'clarify', message: 'Balas penjelasan yang ingin disederhanakan atau dipersingkat dahulu, supaya topiknya tidak tertukar.' };
  let text = input.trim().replace(/[?!]+$/, '').replace(/^(?:(?:tolong|mohon|bantu|coba|bisa(?:kah)?|aku mau|saya mau)\s+)+/i, '');
  if (/^(?:batal|jangan|tidak usah)\b/i.test(text)) return null;
  text = text.replace(/^\.jurnal(?:\s+|$)/i, 'cari jurnal ').replace(/^\.cari(?:\s+|$)/i, 'cari web ');
  const journal = /^(?:cari(?:kan)?|temukan|search|berikan|beri|kasih|minta)\s+(?:saya\s+|aku\s+)?(?:jurnal(?:\s+ilmiah)?|artikel\s+(?:jurnal|ilmiah)|paper)\b\s*([\s\S]*)$/i.exec(text);
  if (journal) return { kind: 'journal-search', ...journalFilters(journal[1]) };
  const doi = /^(?:cek|periksa|verifikasi|detail(?:\s+jurnal)?)\s+(?:doi\s*)?((?:https:\/\/(?:dx\.)?doi\.org\/|10\.\d{4,9}\/)[^\s]+)$/i.exec(text);
  if (doi) return { kind: 'journal-detail', doi: doi[1] };
  if (previous?.topic === 'research') {
    const choice = /^(?:(buka|pilih|lihat|detail|ringkas(?:kan)?|rangkum(?:kan)?|abstrak|baca(?:\s+lengkap)?)\s+)?(?:(?:artikel|jurnal|hasil|nomor|no)\s*)?([1-5])$/i.exec(text);
    if (choice) return { kind: 'select', index: Number(choice[2]) - 1, mode: /ringkas|rangkum|abstrak/i.test(choice[1] || '') ? 'summary' : /baca/i.test(choice[1] || '') ? 'fulltext' : 'detail' };
    if (previous.selected && /^(?:rangkum|ringkas)(?:kan)?(?:\s+(?:artikel|jurnal|abstrak|ini|itu)){0,3}$/i.test(text)) return { kind: 'selected', mode: 'summary' };
    if (previous.selected && /^(?:baca|ambil)(?:\s+(?:teks lengkap|fulltext|artikel|jurnal|ini|itu)){1,3}$/i.test(text)) return { kind: 'selected', mode: 'fulltext' };
  }
  const web = /^(?:(?:cari(?:kan)?|temukan|search|telusuri|googling)(?:\s+(?:di\s+)?(?:web|internet|google))?|info(?:\s+tentang)?|rekomendasi)\s+([\s\S]+)$/i.exec(text);
  const explicitWeb = /^(?:cari(?:kan)?|temukan|search|telusuri|googling)\s+(?:di\s+)?(?:web|internet|google)\b/i.test(text);
  if (web && (explicitWeb || !/\b(?:materi|dokumen|file|tugas|praktikum|jadwal|pj|deadline|tenggat)\b/i.test(web[1]))) {
    const knowledge = parseIndonesianKnowledge(web[1].trim());
    return knowledge || { kind: 'web-search', query: web[1].trim() };
  }
  if (/^(?:cari|search)(?:\s+(?:web|google|internet))?$/i.test(text)) return { kind: 'help' };
  if (allowKnowledge) { const knowledge = parseIndonesianKnowledge(input); if (knowledge) return knowledge; }
  return null;
}

function createResearchAssistant({ clock = Date.now, journals = createJournalSearch({ clock }), web = createWebSearch({ clock }), places = createPlaceSearch({ clock }), sources = sourceReading, readPublic = createPublicSourceReader({ timeout: 10000 }), fetchImpl = globalThis.fetch } = {}) {
  let busy = 0;
  function contextFor(request, kind, items, extra = {}) {
    return {
      topic: 'research', kind, query: request.query,
      request: { ...request, ...(request.options ? { options: { ...request.options } } : {}) },
      items, ...extra
    };
  }
  function retainedCandidates(request, items) {
    return knowledgeSources(request, { items }).map((item) => ({ ...item, snippet: String(item.snippet || '').slice(0, 1400) }));
  }
  const contextItem = (item) => ({ doi: item.doi, title: clean(item.title, 220), url: item.url, snippet: clean(item.snippet, 700) });
  function journalWarning(item) {
    return item.status && item.status !== 'no-notice-found' ? `\n${STATUS[item.status] || STATUS.unknown}` : '';
  }
  function journalLink(item) {
    return `*${clean(item.title, 400)}*\n${item.url}` + journalWarning(item)
      + (item.notices?.length ? '\n' + item.notices.map((notice) => `${clean(notice.type, 50)}: ${notice.url || notice.doi || 'lihat penerbit'}`).join('\n') : '');
  }
  function journalText(item) {
    return journalLink(item)
      + `\n${item.authors?.length ? item.authors.slice(0, 4).map((name) => clean(name, 80)).join('; ') + (item.authors.length > 4 ? '; dkk.' : '') : 'Penulis belum tersedia'}`
      + `\n${clean(item.journal, 180)} · ${item.year}`
      + (item.openAccessUrl ? '\nTeks akses terbuka: ' + item.openAccessUrl : '');
  }
  function placeText(item, showMissingRating = true) {
    const rating = Number.isFinite(item.rating) && item.rating >= 0 && item.rating <= 5;
    const reviews = Number.isSafeInteger(item.reviewCount) && item.reviewCount >= 0;
    const ratingLine = rating
      ? `★ ${item.rating}/5${reviews ? ` · ${item.reviewCount.toLocaleString('id-ID')} ulasan` : ''}${item.ratingSource ? ` (${clean(item.ratingSource, 60)})` : ''}`
      : showMissingRating ? 'Rating dan ulasan belum tersedia.' : '';
    const mapLabel = Number.isFinite(item.latitude) && Number.isFinite(item.longitude) ? 'Maps (pin lokasi): ' : 'Maps: ';
    return [
      `*${clean(item.title, 180)}*`, ratingLine, clean(item.address, 180), mapLabel + item.url
    ].filter(Boolean).join('\n');
  }
  async function legalFulltext(item) {
    if (item.openAccess !== true || !item.openAccessUrl) throw new Error('Teks lengkap akses terbuka belum terverifikasi. Aku tidak melewati paywall/login. Gunakan PDF yang memang boleh kamu bagikan.');
    const match = /(?:^|\/)PMC(\d+)(?:[/?#]|$)/i.exec(item.openAccessUrl);
    if (!match) throw new Error('Lokasi teks lengkap OA belum didukung; buka sumber OA aslinya.');
    const pmc = 'PMC' + match[1];
    const response = await fetchImpl(`https://www.ebi.ac.uk/europepmc/webservices/rest/${pmc}/fullTextXML`, { signal: AbortSignal.timeout(15000), redirect: 'error' });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error('Teks lengkap OA belum berhasil dibaca dari Europe PMC.'); }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; if (size > 2 * 1024 * 1024) throw new Error('Teks lengkap OA melebihi batas unduhan.'); chunks.push(Buffer.from(chunk)); }
    const $ = load(Buffer.concat(chunks).toString('utf8'), { xmlMode: true });
    const actualDoi = $('article-id[pub-id-type="doi"]').first().text().trim().toLowerCase();
    if (actualDoi !== item.doi.toLowerCase()) throw new Error('DOI teks lengkap tidak cocok dengan artikel terpilih.');
    const body = $('article > body').first();
    body.find('script,style,ref-list').remove();
    const text = body.find('title,p').map((_i, el) => $(el).text().replace(/\s+/g, ' ').trim()).get().filter(Boolean).join('\n');
    if (text.length < 40 || text.length > 120000) throw new Error('Teks lengkap terlalu sedikit/besar untuk dibaca utuh dalam batas ini.');
    return { title: item.title, url: item.openAccessUrl, pages: [{ number: 1, text }], scope: 'teks lengkap OA Europe PMC (XML), nomor bagian bukan nomor halaman PDF' };
  }
  async function choose(socket, ctx, selected, state, mode) {
    if (state.kind === 'place') return { text: placeText(selected), context: { ...state, selected } };
    if (state.kind === 'web') {
      if (mode === 'detail') return { text: `*${clean(selected.title, 220)}*\n${clean(selected.snippet, 500)}\n${selected.url}`, context: { ...state, selected } };
      const result = await sources.answer(socket, ctx, { url: selected.url, mode: mode === 'summary' ? 'summary' : 'read' }, null);
      return result;
    }
    const result = await journals.detail(selected.doi);
    const item = result.items[0];
    if (!item) throw new Error('Metadata artikel tidak ditemukan.');
    const context = { ...state, selected: contextItem(item) };
    if (['retracted', 'unknown'].includes(item.status)) return { text: journalText(item) + '\n\nArtikel ini belum dapat direkomendasikan sebagai rujukan terverifikasi.', context };
    if (mode === 'detail') return { text: journalText(item), context };
    let source;
    if (mode === 'fulltext') source = await legalFulltext(item);
    else {
      if (!item.abstract) return { text: 'Abstrak belum tersedia dari sumber yang diperiksa. Aku belum membaca teks lengkap dan tidak membuat ringkasan pengganti.\n' + item.url, context };
      source = { title: item.title, url: item.url, pages: [{ number: 1, text: item.abstract }], scope: 'ABSTRAK saja, bukan teks lengkap' };
    }
    const reference = sources.remember(socket, ctx, source);
    const summary = await sources.answer(socket, ctx, { mode: 'summary' }, { sourceRef: reference });
    summary.text = `*${mode === 'fulltext' ? 'Berdasarkan teks lengkap OA' : 'Ringkasan abstrak — bukan teks lengkap'}*\n\n` + summary.text;
    return summary;
  }
  async function answer(socket, ctx, intent, prior) {
    if (intent.kind === 'clarify') return { text: intent.message, context: intent.keepContext ? prior : undefined };
    const clarification = clarifyResearch(intent);
    if (clarification) return {
      text: clarification.text, context: contextFor(intent, 'clarification', [], { pending: clarification.pending })
    };
    if (intent.kind === 'refine-answer') {
      if (prior?.topic !== 'research' || prior.kind !== 'web' || !prior.request) return { text: 'Balas penjelasan yang ingin diperjelas dahulu agar sumbernya tidak tertukar.' };
      const candidates = prior.candidates || prior.items || [];
      const items = prior.selected ? candidates.filter((item) => item.url === prior.selected.url) : candidates;
      const result = answerKnowledge({ ...prior.request, responseStyle: intent.style }, { items });
      return { text: result.text, context: { ...prior, items: result.items, ...(prior.selected && result.items[0] ? { selected: result.items[0] } : {}) } };
    }
    const searchKind = intent.kind === 'journal-search' ? 'journal' : intent.kind === 'web-search' ? intent.responseType === 'place' ? 'place' : 'web' : null;
    const searchContext = searchKind ? contextFor(intent, searchKind, []) : prior;
    if (busy >= 2) return { text: 'Dua pencarian/pembacaan sumber sedang berlangsung. Coba lagi setelah selesai.', context: searchContext };
    busy++;
    try {
      if (intent.kind === 'help') return { text: 'Contoh: cari jurnal normalisasi basis data tahun 2021–2026; cari jurnal malaria open access review; cari web panduan sitasi APA; cek DOI 10.xxxx/xxxxx.' };
      if (intent.kind === 'journal-search') {
        const result = await journals.search(intent.query, intent.options || {});
        const text = result.items.length
          ? result.items.map((item, index) => `${index + 1}. ${journalLink(item)}`).join('\n\n')
          : 'Belum menemukan artikel yang cocok dan lolos pemeriksaan. Coba kata kunci atau rentang tahun lain.';
        return { text, context: contextFor(intent, 'journal', result.items.map(contextItem)) };
      }
      if (intent.kind === 'journal-detail') {
        const result = await journals.detail(intent.doi);
        return { text: journalText(result.items[0]), context: contextFor(intent, 'journal', result.items.map(contextItem), { selected: contextItem(result.items[0]) }) };
      }
      if (intent.kind === 'web-search') {
        if (intent.responseType === 'place') {
          const result = await places(intent.query);
          const noRatings = result.items.every((item) => !Number.isFinite(item.rating));
          return {
            text: result.items.length
              ? `Data tempat © OpenStreetMap · https://osm.org/copyright${noRatings ? '\nRating/ulasan belum tersedia dari penyedia.' : ''}\n\n${result.items.map((item, index) => `${index + 1}. ${placeText(item, !noRatings)}`).join('\n\n')}`
              : 'Belum menemukan tempat yang dapat dipastikan. Coba lokasi atau patokan yang lebih spesifik.',
            context: contextFor(intent, 'place', result.items)
          };
        }
        const result = await web(intent.query);
        let candidates = retainedCandidates(intent, result.items);
        let response;
        if (intent.synthesize || intent.responseType) response = answerKnowledge(intent, result);
        else {
          const items = knowledgeSources(intent, result);
          response = {
            text: items.length
              ? items.map((item, index) => `${index + 1}. *${clean(item.title, 220)}*\n${clean(item.snippet, 350)}\n${item.url}`).join('\n\n')
              : 'Belum menemukan hasil yang cocok. Coba kata kunci yang lebih spesifik.',
            items
          };
        }
        if (!response.items.length && intent.responseType && intent.responseType !== 'place') {
          for (const item of knowledgeSources(intent, result).slice(0, 2)) {
            try {
              const source = await readPublic(item.url);
              const expanded = { ...item, snippet: source.pages.map((page) => page.text).join('\n').slice(0, 18000) };
              const extracted = answerKnowledge(intent, { items: [expanded] });
              if (extracted.items.length) {
                response = { text: extracted.text, items: [{ ...item, snippet: extracted.text.split('\n')[0].slice(0, 700) }] };
                const excerpt = source.pages.map((page) => page.text).join(' ').replace(/\s+/g, ' ');
                const selectedText = extracted.text.split('\n').find((line) => line.length > 30 && !/^https?:/.test(line)) || '';
                const position = excerpt.indexOf(selectedText);
                candidates = [{ ...item, snippet: position >= 0 ? excerpt.slice(position, position + 1400) : response.items[0].snippet }, ...candidates.filter((candidate) => candidate.url !== item.url)].slice(0, 5);
                break;
              }
            } catch {
              // A blocked/unreadable page is not evidence for a replacement answer.
            }
          }
        }
        return { text: response.text, context: contextFor(intent, 'web', response.items, { candidates }) };
      }
      if (intent.kind === 'select' || intent.kind === 'selected') {
        if (prior?.topic !== 'research') return { text: 'Cari jurnal/web dahulu agar ada daftar sumber milik percakapanmu.' };
        const selected = intent.kind === 'selected' ? prior.selected : prior.items?.[intent.index];
        if (!selected) return { text: 'Nomor sumber tidak tersedia pada daftar terakhir percakapanmu.', context: prior };
        return await choose(socket, ctx, selected, prior, intent.mode);
      }
      return { text: 'Permintaan sumber belum dipahami.' };
    } catch (error) {
      return { text: 'Sumber belum berhasil diproses: ' + (error?.code || /Sumber|sumber|jurnal|abstrak|Abstrak|Teks|teks|DOI|Backend|pencarian|Pencarian|Konteks|URL|Preview|Unduhan|HTTP|Metadata/.test(error?.message || '') ? error.message : 'layanan tidak tersedia atau melewati batas. Tidak ada hasil yang dikarang.'), context: searchContext };
    } finally { busy--; }
  }
  return { parse: parseResearch, answer };
}

module.exports = { parseResearch, createResearchAssistant, journalFilters };
