const cheerio = require('cheerio');

const CROSSREF = 'https://api.crossref.org';
const EUROPE_PMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const MAX_BYTES = 2 * 1024 * 1024;
const crossrefQueue = [];
let crossrefBusy = false;
let lastCrossrefStartedAt = null;
const BASE_LIMITATIONS = [
  'Metadata Crossref/Europe PMC memverifikasi identitas artikel, bukan mutu, akreditasi Scopus, atau jaminan peer review.',
  'no-notice-found hanya berarti tidak ditemukan pemberitahuan pada registri yang diperiksa saat ini; bukan jaminan artikel bebas masalah.',
  'Cakupan abstrak, tipe review, dan akses terbuka Europe PMC terutama ilmu hayati/biomedis. Abstrak bukan teks lengkap; lisensi tiap sumber tetap berlaku.'
];

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function deadlineFailure() {
  return failure('TIMEOUT', 'Operasi jurnal melewati batas waktu total 45 detik; hasil tidak dapat dipastikan.');
}
function waitForCrossref(milliseconds, signal) {
  if (signal.aborted) return Promise.reject(deadlineFailure());
  if (milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(deadlineFailure());
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
async function drainCrossrefQueue() {
  if (crossrefBusy) return;
  crossrefBusy = true;
  try {
    while (crossrefQueue.length) {
      const entry = crossrefQueue.shift();
      entry.signal.removeEventListener('abort', entry.cancel);
      try {
        const delay = entry.interval === 0 || lastCrossrefStartedAt === null ? 0
          : Math.max(0, lastCrossrefStartedAt + entry.interval - Date.now());
        await waitForCrossref(delay, entry.signal);
        if (entry.signal.aborted) throw deadlineFailure();
        lastCrossrefStartedAt = Date.now();
        // Hold the slot through response parsing/cancellation, not just fetch headers.
        entry.resolve(await entry.run());
      } catch (error) { entry.reject(error); }
    }
  } finally { crossrefBusy = false; }
}
function scheduleCrossref(run, signal, interval) {
  if (signal.aborted) return Promise.reject(deadlineFailure());
  return new Promise((resolve, reject) => {
    const entry = { run, signal, interval, resolve, reject };
    entry.cancel = () => {
      const index = crossrefQueue.indexOf(entry);
      if (index !== -1) crossrefQueue.splice(index, 1);
      reject(deadlineFailure());
    };
    signal.addEventListener('abort', entry.cancel, { once: true });
    crossrefQueue.push(entry);
    void drainCrossrefQueue();
  });
}
function normalizeDoi(input) {
  if (typeof input !== 'string' || input.length > 600) throw failure('INVALID_DOI', 'DOI tidak valid.');
  let value = input.trim();
  if (/^https:\/\/(?:dx\.)?doi\.org\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.search || url.hash || url.username || url.password || url.port) throw new Error();
      value = decodeURIComponent(url.pathname.slice(1));
    } catch { throw failure('INVALID_DOI', 'DOI tidak valid.'); }
  } else value = value.replace(/^doi:\s*/i, '');
  if (!/^10\.\d{4,9}\/[^\s<>"\\?#\x00-\x1f\x7f]{1,480}$/i.test(value)) throw failure('INVALID_DOI', 'Gunakan DOI, bukan URL penerbit atau URL bebas.');
  return value.toLowerCase();
}
function doiOrNull(value) { try { return normalizeDoi(value); } catch { return null; } }
function doiUrl(doi) { return 'https://doi.org/' + encodeURIComponent(doi); }
function text(value, max = 2000) {
  if (typeof value !== 'string' || value.length > max * 8) return '';
  const $ = cheerio.load(value);
  $('script,style,iframe,object').remove();
  $('p,div,br,sec,title,h1,h2,h3,h4,jats\\:p,jats\\:title').before(' ').after(' ');
  return $.root().text().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function comparable(value) { return text(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); }
function issn(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{3}[\dX]$/i.test(value)) return null;
  const digits = value.replace('-', '').toUpperCase();
  const sum = [...digits].reduce((n, digit, i) => n + (digit === 'X' ? 10 : Number(digit)) * (8 - i), 0);
  return sum % 11 === 0 ? value.toUpperCase() : null;
}
function years(work) {
  return ['published', 'issued', 'published-print', 'published-online'].map((key) => work[key]?.['date-parts']?.[0]?.[0]).filter(Number.isInteger);
}
function workItem(work, expected, currentYear) {
  if (!work || typeof work !== 'object' || doiOrNull(work.DOI) !== expected || work.type !== 'journal-article') throw failure('INVALID_METADATA', 'Metadata DOI bukan artikel jurnal yang konsisten.');
  const title = Array.isArray(work.title) ? text(work.title[0]) : '';
  const journal = Array.isArray(work['container-title']) ? text(work['container-title'][0]) : '';
  const year = years(work)[0];
  const ids = Array.isArray(work.ISSN) ? [...new Set(work.ISSN.map(issn).filter(Boolean))] : [];
  if (!title || !journal || !Number.isInteger(year) || year < 1000 || year > currentYear + 1 || !ids.length
    || work.ISSN.some((id) => !issn(id))) throw failure('INVALID_METADATA', 'Judul, jurnal, tahun, atau ISSN tidak lengkap/valid.');
  if (work.author !== undefined && !Array.isArray(work.author)) throw failure('INVALID_METADATA', 'Metadata penulis tidak valid.');
  return { doi: expected, title, authors: (work.author || []).slice(0, 100).map((author) => text(author?.name || [author?.given, author?.family].filter((v) => typeof v === 'string').join(' '), 300)).filter(Boolean),
    year, journal, publisher: text(work.publisher, 500), issn: ids, url: doiUrl(expected), openAccess: null, openAccessUrl: null,
    abstract: text(work.abstract, 30000) || null, status: 'unknown', notices: [] };
}
function crossrefList(data) {
  if (data?.status !== 'ok' || !Array.isArray(data.message?.items) || !Number.isInteger(data.message['total-results']) || data.message['total-results'] < data.message.items.length) throw failure('INVALID_SCHEMA', 'Respons daftar Crossref tidak valid.');
  return data.message;
}
function epmcList(data) {
  if (!Number.isInteger(data?.hitCount) || data.hitCount < 0 || !Array.isArray(data.resultList?.result) || data.hitCount < data.resultList.result.length) throw failure('INVALID_SCHEMA', 'Respons Europe PMC tidak valid.');
  return data.resultList.result;
}
function sameEpmc(record, item, work) {
  const journal = record?.journalInfo?.journal;
  return doiOrNull(record?.doi) === item.doi && comparable(record.title) === comparable(item.title)
    && comparable(journal?.title) === comparable(item.journal)
    && years(work).includes(Number(record.pubYear))
    && [journal?.issn, journal?.essn].some((id) => item.issn.includes(issn(id)));
}
function noticeType(value) {
  const type = typeof value === 'string' ? value.toLowerCase().replace(/[ _]+/g, '-') : '';
  if (/^(retraction|withdrawal|withdrawn|retracted|retracted-publication|retraction-in|withdrawal-in)$/.test(type)) return 'retraction';
  if (/^(expression-of-concern|expression-of-concern-in)$/.test(type)) return 'expression-of-concern';
  if (/^(correction|erratum|corrigendum|erratum-in|correction-in|corrigendum-in)$/.test(type)) return 'correction';
  return null;
}
function reviewEvidence(record) {
  return Array.isArray(record?.pubTypeList?.pubType) && record.pubTypeList.pubType.some((type) => typeof type === 'string' && /^(review|review-article|systematic review|meta-analysis|scoping review|systematic-review)$/i.test(type));
}
function enrich(item, record) {
  if (!record) return;
  if (!item.abstract) item.abstract = text(record.abstractText, 30000) || null;
  // Only the licensed Europe PMC OA subset is used, not a DOI or arbitrary PDF link.
  if (record.isOpenAccess === 'Y' && /^PMC\d+$/.test(record.pmcid || '')) {
    item.openAccess = true;
    item.openAccessUrl = 'https://europepmc.org/articles/' + record.pmcid;
  } else if (record.isOpenAccess === 'N') item.openAccess = false;
}

// testCrossrefIntervalMs is trusted dependency injection only; chat options never expose it.
function createJournalSearch({ fetchImpl = globalThis.fetch, clock = Date.now, testCrossrefIntervalMs = 1100 } = {}) {
  if (!Number.isFinite(testCrossrefIntervalMs) || testCrossrefIntervalMs < 0 || testCrossrefIntervalMs > 60000) throw new TypeError('Interval pengujian Crossref tidak valid.');
  function ensureActive(signal) {
    if (signal.aborted) throw deadlineFailure();
  }
  async function operation(run) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    timer.unref?.();
    try {
      const result = await run(controller.signal);
      ensureActive(controller.signal);
      return result;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  async function request(url, operationSignal) {
    ensureActive(operationSignal);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    timer.unref?.();
    const signal = AbortSignal.any([operationSignal, controller.signal]);
    let response;
    try {
      response = await fetchImpl(url, { redirect: 'error', headers: { Accept: 'application/json', 'User-Agent': 'vclass-bot-journal-search/1.0' }, signal });
      ensureActive(operationSignal);
      if (!response.ok) throw failure(response.status === 429 ? 'QUOTA' : response.status === 404 ? 'NOT_FOUND' : 'UPSTREAM', response.status === 429 ? 'Kuota penyedia jurnal terbatas. Coba lagi nanti.' : response.status === 404 ? 'DOI tidak ditemukan pada Crossref.' : 'Penyedia metadata jurnal belum dapat diakses.');
      const length = response.headers.get('content-length');
      if (length && Number(length) > MAX_BYTES) throw failure('RESPONSE_LIMIT', 'Respons metadata jurnal terlalu besar.');
      if (!response.body) throw failure('INVALID_SCHEMA', 'Respons metadata jurnal kosong.');
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        ensureActive(operationSignal);
        size += chunk.length;
        if (size > MAX_BYTES) throw failure('RESPONSE_LIMIT', 'Respons metadata jurnal terlalu besar.');
        chunks.push(Buffer.from(chunk));
      }
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { throw failure('INVALID_SCHEMA', 'Respons metadata jurnal bukan JSON valid.'); }
    } catch (error) {
      ensureActive(operationSignal);
      if (['QUOTA', 'NOT_FOUND', 'UPSTREAM', 'RESPONSE_LIMIT', 'INVALID_SCHEMA'].includes(error?.code)) throw error;
      throw failure('NETWORK', 'Permintaan metadata jurnal gagal atau melewati batas waktu.');
    } finally {
      clearTimeout(timer);
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
    }
  }
  function crossref(path, params = {}, signal) {
    const url = new URL(path, CROSSREF);
    url.search = new URLSearchParams(params);
    return scheduleCrossref(() => request(url, signal), signal, testCrossrefIntervalMs);
  }
  function epmc(query, pageSize = 2, signal) {
    const url = new URL(EUROPE_PMC);
    url.search = new URLSearchParams({ query, format: 'json', resultType: 'core', pageSize: String(pageSize) });
    return request(url, signal).then(epmcList);
  }
  function envelope(items, limitations = []) {
    return { items, checkedAt: new Date(clock()).toISOString(), source: 'Crossref REST API + Europe PMC REST API', limitations: [...BASE_LIMITATIONS, ...new Set(limitations)] };
  }
  async function verified(doi, limitations, seed, signal) {
    const data = await crossref('/works/' + encodeURIComponent(doi), {}, signal);
    if (data?.status !== 'ok' || data['message-type'] !== 'work') throw failure('INVALID_SCHEMA', 'Respons DOI Crossref tidak valid.');
    const work = data.message;
    const item = workItem(work, doi, new Date(clock()).getUTCFullYear());
    let complete = true;
    const add = (type, noticeDoi, url) => {
      if (!type) { complete = false; return; }
      const normalized = doiOrNull(noticeDoi);
      if (!normalized && !url) complete = false;
      item.notices.push({ type, doi: normalized, url: normalized ? doiUrl(normalized) : url || null });
    };
    if (/^(?:\[\s*)?(?:retracted|withdrawn)(?:\s*\])?\s*[:\-–]/i.test(item.title)) {
      add('retraction', doi);
      limitations.push('Label ditarik/withdrawn pada judul metadata DOI diperlakukan sebagai peringatan penarikan.');
    }
    if (work['updated-by'] !== undefined && !Array.isArray(work['updated-by'])) complete = false;
    for (const update of Array.isArray(work['updated-by']) ? work['updated-by'] : []) add(noticeType(update?.type), update?.DOI);
    // update-to normally belongs to a separate notice; a self-target is an in-situ update.
    let isNotice = false;
    if (work['update-to'] !== undefined && !Array.isArray(work['update-to'])) complete = false;
    for (const update of Array.isArray(work['update-to']) ? work['update-to'] : []) {
      const target = doiOrNull(update?.DOI);
      if (!target) complete = false;
      else if (target === doi) add(noticeType(update.type), doi);
      else isNotice = true;
    }
    if (isNotice) limitations.push('DOI ' + doi + ' merupakan pemberitahuan pembaruan, bukan rekomendasi artikel biasa.');
    try {
      const reverse = crossrefList(await crossref('/works', { filter: 'updates:' + doi, rows: '20' }, signal));
      if (reverse['total-results'] > reverse.items.length) complete = false;
      for (const notice of reverse.items) {
        const noticeDoi = doiOrNull(notice?.DOI);
        if (!noticeDoi || !Array.isArray(notice['update-to'])) { complete = false; continue; }
        let matches = false;
        for (const update of notice['update-to']) {
          if (doiOrNull(update?.DOI) !== doi) continue;
          matches = true;
          add(noticeType(update.type), noticeDoi);
        }
        if (!matches) complete = false;
      }
    } catch (error) {
      if (['TIMEOUT', 'QUOTA'].includes(error.code)) throw error;
      complete = false; limitations.push('Pemeriksaan pemberitahuan Crossref tidak tersedia/lengkap; status yang belum terbukti ditandai unknown.');
    }
    let records;
    try { records = seed ? [seed] : await epmc('DOI:"' + doi.replace(/"/g, '') + '"', 2, signal); }
    catch (error) {
      if (['TIMEOUT', 'QUOTA'].includes(error.code)) throw error;
      limitations.push('Europe PMC tidak tersedia: abstrak tambahan, akses terbuka, dan tipe review tidak dapat dipastikan.');
    }
    const record = records?.find((candidate) => sameEpmc(candidate, item, work));
    if (records?.length && !record) limitations.push('Metadata Europe PMC berbeda/tidak lengkap untuk ' + doi + '; tidak digunakan.');
    enrich(item, record);
    if (record?.pubTypeList !== undefined && !Array.isArray(record.pubTypeList?.pubType)) complete = false;
    for (const type of Array.isArray(record?.pubTypeList?.pubType) ? record.pubTypeList.pubType : []) {
      if (/^(retracted publication|withdrawn publication)$/i.test(type)) add('retraction', doi);
      if (/^expression of concern$/i.test(type)) add('expression-of-concern', doi);
      if (/^(retraction of publication|published erratum)$/i.test(type)) {
        isNotice = true;
        limitations.push('Tipe publikasi Europe PMC mengidentifikasi ' + doi + ' sebagai pemberitahuan, bukan rekomendasi artikel biasa.');
      }
    }
    const corrections = record?.commentCorrectionList?.commentCorrection;
    if (record?.commentCorrectionList !== undefined && !Array.isArray(corrections)) complete = false;
    for (const correction of Array.isArray(corrections) ? corrections : []) {
      // “Retraction of” describes a notice ABOUT another article; only “in” updates this article.
      const type = noticeType(correction?.type);
      if (type && / in$/i.test(correction.type)) {
        const id = typeof correction.id === 'string' && /^\d+$/.test(correction.id) ? correction.id : null;
        add(type, null, id ? 'https://europepmc.org/article/MED/' + id : null);
      }
    }
    item.notices = [...new Map(item.notices.map((notice) => [JSON.stringify(notice), notice])).values()];
    const types = item.notices.map((notice) => notice.type);
    item.status = types.includes('retraction') ? 'retracted' : types.includes('expression-of-concern') ? 'expression-of-concern'
      : !complete ? 'unknown' : types.includes('correction') ? 'corrected' : 'no-notice-found';
    return { item, work, record, isNotice };
  }
  async function detailWithSignal(input, signal) {
    const limitations = [];
    const { item } = await verified(normalizeDoi(input), limitations, null, signal);
    return envelope([item], limitations);
  }
  function detail(input) { return operation((signal) => detailWithSignal(input, signal)); }
  async function abstract(input) {
    const result = await detail(input);
    if (!result.items[0].abstract) result.limitations.push('Abstrak tidak tersedia dari Crossref/Europe PMC; teks lengkap tidak diunduh dan tidak dibuat ringkasan pengganti.');
    return result;
  }
  async function searchWithSignal(query, options = {}, signal) {
    if (typeof query !== 'string' || !query.trim() || query.trim().length > 200 || /[\x00-\x1f\x7f]|https?:\/\//i.test(query)) throw failure('INVALID_QUERY', 'Topik harus teks biasa 1–200 karakter, bukan URL.');
    if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some((key) => !['fromYear', 'toYear', 'openAccess', 'review'].includes(key))) throw failure('INVALID_OPTIONS', 'Filter jurnal tidak valid.');
    for (const key of ['openAccess', 'review']) if (options[key] !== undefined && typeof options[key] !== 'boolean') throw failure('INVALID_OPTIONS', 'Filter akses/review harus boolean.');
    const maxYear = new Date(clock()).getUTCFullYear() + 1;
    for (const key of ['fromYear', 'toYear']) if (options[key] !== undefined && (!Number.isInteger(options[key]) || options[key] < 1000 || options[key] > maxYear)) throw failure('INVALID_OPTIONS', 'Rentang tahun tidak valid.');
    if (options.fromYear !== undefined && options.toYear !== undefined && options.fromYear > options.toYear) throw failure('INVALID_OPTIONS', 'Tahun awal melebihi tahun akhir.');
    const limitations = [], items = [], excluded = { retracted: 0, unknown: 0, invalid: 0, filtered: 0, notice: 0 };
    let candidates, epmcSeeds = false;
    if (options.openAccess === true || options.review === true) {
      epmcSeeds = true;
      const words = query.trim().match(/[\p{L}\p{N}]+/gu);
      if (!words?.length) throw failure('INVALID_QUERY', 'Topik harus memiliki kata pencarian.');
      const terms = words.map((word) => '"' + word + '"').join(' AND ');
      const filters = [terms, 'SRC:MED'];
      if (options.openAccess === true) filters.push('OPEN_ACCESS:Y');
      if (options.review === true) filters.push('(PUB_TYPE:review OR PUB_TYPE:"systematic review" OR PUB_TYPE:"meta-analysis")');
      if (options.fromYear || options.toYear) filters.push('FIRST_PDATE:[' + (options.fromYear || 1000) + '-01-01 TO ' + (options.toYear || maxYear) + '-12-31]');
      candidates = await epmc(filters.join(' AND '), 10, signal);
      limitations.push('Filter OA/review memakai bukti Europe PMC; jurnal di luar cakupannya tidak otomatis tidak-OA atau bukan-review.');
    } else {
      const filters = ['type:journal-article'];
      if (options.fromYear) filters.push('from-pub-date:' + options.fromYear);
      if (options.toYear) filters.push('until-pub-date:' + options.toYear);
      candidates = crossrefList(await crossref('/works', { 'query.bibliographic': query.trim(), filter: filters.join(','), rows: '10' }, signal)).items;
    }
    const seen = new Set();
    for (const candidate of candidates.slice(0, 10)) {
      ensureActive(signal);
      if (items.length >= 5) break;
      const doi = doiOrNull(epmcSeeds ? candidate?.doi : candidate?.DOI);
      if (!doi) { excluded.invalid++; continue; }
      if (seen.has(doi)) continue;
      seen.add(doi);
      let verifiedItem;
      try { verifiedItem = await verified(doi, limitations, epmcSeeds ? candidate : null, signal); }
      catch (error) {
        if (['TIMEOUT', 'QUOTA', 'NETWORK', 'UPSTREAM', 'RESPONSE_LIMIT'].includes(error.code)) throw error;
        excluded.invalid++; continue;
      }
      const { item, work, record, isNotice } = verifiedItem;
      if (!epmcSeeds) {
        try {
          const original = workItem(candidate, doi, maxYear - 1);
          if (comparable(original.title) !== comparable(item.title) || comparable(original.journal) !== comparable(item.journal)
            || original.year !== item.year || !original.issn.some((id) => item.issn.includes(id))) throw new Error();
        } catch { excluded.invalid++; continue; }
      } else if (!record) { excluded.invalid++; continue; }
      if (item.status === 'retracted') { excluded.retracted++; continue; }
      if (item.status === 'unknown') { excluded.unknown++; continue; }
      if (isNotice) { excluded.notice++; continue; }
      if (options.fromYear && item.year < options.fromYear || options.toYear && item.year > options.toYear
        || options.openAccess !== undefined && item.openAccess !== options.openAccess
        || options.review === true && !reviewEvidence(record)
        || options.review === false && (!record?.pubTypeList?.pubType?.length || reviewEvidence(record))) { excluded.filtered++; continue; }
      items.push(item);
    }
    limitations.push('Dikecualikan dari kandidat yang diperiksa: ditarik/withdrawn=' + excluded.retracted + ', status unknown=' + excluded.unknown + ', metadata gagal/tidak konsisten=' + excluded.invalid + ', pemberitahuan=' + excluded.notice + ', tidak memenuhi filter/bukti tidak tersedia=' + excluded.filtered + '.');
    limitations.push('Maksimal 10 kandidat diperiksa dan 5 hasil ditampilkan; ini bukan pencarian sistematis lengkap.');
    return envelope(items, limitations);
  }
  function search(query, options = {}) { return operation((signal) => searchWithSignal(query, options, signal)); }
  return { search, detail, abstract };
}

module.exports = { createJournalSearch };
