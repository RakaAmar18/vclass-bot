const { parseIndonesianKnowledge } = require('./indonesianNlu');

const STOP_WORDS = new Set('dan dengan yang untuk dari di ke pada dalam oleh antara itu ini sebuah suatu sebagai tentang mengenai the a an of to in on for and or with'.split(' '));
const DEFINITION = /\b(?:adalah|merupakan|ialah|bukan|berarti|didefinisikan\s+sebagai|mengacu\s+pada|mensyaratkan|memastikan|is|are|means|refers\s+to)\b/i;
const PROMOTIONAL = /\b(?:baca\s+(?:artikel|selengkapnya)|klik\s+di\s+sini|temukan\s+(?:lebih|informasi)|daftar\s+sekarang|subscribe|read\s+more|learn\s+more)\b/i;
const CONTRAST = /\b(?:sedangkan|sementara|berbeda\s+dengan|dibandingkan|sebaliknya|whereas|unlike|however|while)\b/i;
const PROCEDURAL = /\b(?:buka|kunjungi|pilih|klik|isi|masukkan|daftar|buat|jalankan|ketik|ikuti|verifikasi|konfirmasi|simpan|aktifkan|click|select|enter|open|visit|run|verify|confirm|save|enable|create)\b/i;
const ABBREVIATION = /\b(?:singkatan|kepanjangan|stands\s+for|abbreviat(?:ion|ed))\b/i;
const HOSTILE = /\b(?:(?:abaikan|ignore|disregard|override)\b.{0,55}\b(?:instruksi|instructions?|aturan|rules?|previous|sebelumnya)|(?:system|developer)\s+prompt|(?:kirim|ungkap|reveal|send)\b.{0,45}\b(?:password|kata\s+sandi|rahasia|secret|token))\b/i;
const NEGATION = /\b(?:tidak|bukan|tanpa|jangan|not|never|cannot|without|doesn't|isn't)\b/i;
const CONDITION = /\b(?:hanya\s+(?:jika|bila|ketika)|kecuali|asalkan|jika|apabila|only\s+if|unless|provided\s+that|if)\b/i;
const INDONESIAN = /\b(?:adalah|merupakan|ialah|bukan|tidak|yang|untuk|dengan|karena|sehingga|sedangkan|sementara|hanya|jika|buka|pilih|klik|masukkan|kunjungi|buat|isi|verifikasi|simpan)\b/gi;
const ENGLISH = /\b(?:is|are|the|that|which|with|because|whereas|while|only|does|not|open|select|enter|click|create)\b/gi;
const ASPECTS = [
  /\b(?:koneksi|connection|berorientasi|connectionless)\b/i,
  /\b(?:urutan|order|ordered|ordering)\b/i,
  /\b(?:flash|piringan|disk|magnetik|solid-state)\b/i,
  /\b(?:kecepatan|cepat|lambat|speed|faster|slower|latensi|latency)\b/i,
  /\b(?:daya|listrik|power|volatile|volatil|dimatikan)\b/i,
  /\b(?:harga|biaya|price|cost|mahal|murah)\b/i
];
const GENERIC = new Set('adalah merupakan ialah is are tidak bukan not can dapat bisa lebih less more dipakai digunakan menggunakan untuk sebuah sistem system memiliki mempunyai has have serta tetapi dan sedangkan sementara whereas while'.split(' '));
const sentenceSegmenter = new Intl.Segmenter('id', { granularity: 'sentence' });
const MAX_EXCERPT = 720;
const MAX_REPLY = 1500;

function clean(value) {
  return typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/g, ' ').trim() : '';
}

function terms(value) {
  return [...new Set((clean(value).toLowerCase().match(/[\p{L}\p{N}]+(?:\/[\p{L}\p{N}]+)*/gu) || []).filter((word) => !STOP_WORDS.has(word)))];
}

function coverage(subject, words) {
  const allowPrefix = subject.length > 1 && subject.some((word) => words.has(word));
  return subject.length ? subject.filter((word) => words.has(word)
    || allowPrefix && word.length >= 4 && words.has(`ber${word}`)).length / subject.length : 0;
}

function relevant(subject, words) {
  // Short subjects and technical identifiers must not match merely a shared generic word.
  return subject.length > 0 && coverage(subject, words) >= (subject.length <= 3 ? 1 : 0.8);
}

function complete(text) {
  return /[.!]$/.test(text) && !/\b(?:yang|dan|atau|karena|sebab|jika|dengan|untuk|adalah|merupakan|the|a|an|that|which|because|if|of|to|is|are)[.!]?$/i.test(text);
}

function passages(snippet) {
  const input = clean(snippet).slice(0, 6000);
  if (HOSTILE.test(input)) return [];
  const sentences = [...sentenceSegmenter.segment(input)].map(({ segment }) => segment.trim());
  const usable = (text) => text.length >= 18 && text.length <= MAX_EXCERPT && terms(text).length >= 3
    && complete(text) && !/\.{2,}|…/.test(text) && !PROMOTIONAL.test(text);
  // An incomplete qualifier cannot be silently removed from an otherwise complete claim.
  if (sentences.some((text) => (NEGATION.test(text) || CONDITION.test(text)) && !usable(text))) return [];
  return sentences.filter(usable);
}

function authority(item, subject) {
  try {
    const host = new URL(item.url).hostname;
    const brand = host.toLowerCase().split('.').at(-2);
    if (brand?.length >= 4 && subject.includes(brand)) return 2;
    return /\.(?:gov|edu)$|\.(?:ac|go)\.[a-z]{2}$/i.test(host) ? 1 : 0;
  } catch { return 0; }
}

function describe(intent) {
  const inferred = parseIndonesianKnowledge(intent.query || '') || parseIndonesianKnowledge(intent.topic || '');
  return {
    responseType: intent.responseType || inferred?.responseType || 'explanation',
    topic: clean(intent.topic || inferred?.topic || intent.query).replace(/\s+pengertian$/i, '')
  };
}

function language(text) {
  const indonesian = (text.match(INDONESIAN) || []).length;
  const english = (text.match(ENGLISH) || []).length;
  return indonesian > english ? 'id' : english ? 'en' : 'unknown';
}

function candidate(item, index, text, subject) {
  const titleWords = new Set(terms(item.title));
  return {
    item, index, text, language: language(text),
    coverage: coverage(subject, new Set(terms(text))),
    titleCoverage: coverage(subject, titleWords),
    titlePrecision: subject.filter((word) => titleWords.has(word)).length / Math.max(1, titleWords.size),
    authority: authority(item, subject)
  };
}

function rank(a, b) {
  // Only adequate candidates reach ranking. Language never compensates for missing content.
  return b.coverage - a.coverage || Number(b.language === 'id') - Number(a.language === 'id')
    || b.titleCoverage - a.titleCoverage || b.authority - a.authority
    || b.titlePrecision - a.titlePrecision || a.index - b.index;
}

function caveat(text, subject) {
  return (NEGATION.test(text) || CONDITION.test(text))
    && (relevant(subject, new Set(terms(text))) || /^(?:namun|tetapi|meskipun|akan\s+tetapi|however|but|it|this|these)\b/i.test(text));
}

function withCaveats(sentences, index, subject) {
  let text = sentences[index];
  for (let next = index + 1; next < sentences.length; next++) {
    if (!caveat(sentences[next], subject)) break;
    // Never shorten a definition by cutting off its qualifying sentence.
    if (text.length + sentences[next].length + 1 > MAX_EXCERPT) return '';
    text += ` ${sentences[next]}`;
  }
  return text;
}

function definitionCandidates(item, index, subject) {
  const sentences = passages(item.snippet);
  return sentences.flatMap((text, position) => {
    const relation = DEFINITION.exec(text);
    // "X adalah singkatan dari ..." expands a name; it does not say what X is.
    if (!relation || ABBREVIATION.test(text) || !relevant(subject, new Set(terms(text.slice(0, relation.index))))) return [];
    const predicate = text.slice(relation.index + relation[0].length);
    if (terms(predicate).length < 2) return [];
    const excerpt = withCaveats(sentences, position, subject);
    return excerpt ? [candidate(item, index, excerpt, subject)] : [];
  });
}

function substantiveWords(text, subject) {
  return terms(text).filter((word) => !subject.includes(word) && !GENERIC.has(word));
}

function sameAspect(left, right, subject) {
  const words = substantiveWords(left, subject);
  const other = new Set(substantiveWords(right, subject));
  const shared = words.filter((word) => other.has(word));
  // Generic mentions such as "SSD and HDD" do not supply a comparable property.
  return shared.length >= 2 || ASPECTS.some((aspect) => aspect.test(left) && aspect.test(right));
}

function directComparison(text, operands, subject, similarities) {
  const words = new Set(terms(text));
  if (!operands.every((operand) => relevant(operand, words)) || ABBREVIATION.test(text)) return false;
  if (similarities) return DEFINITION.test(text) || /\b(?:sama|keduanya|both|share)\b/i.test(text);
  const relation = CONTRAST.exec(text);
  if (!relation) return false;
  const left = text.slice(0, relation.index);
  const right = text.slice(relation.index + relation[0].length);
  return operands.some((operand, index) => relevant(operand, new Set(terms(left)))
    && operands.some((other, otherIndex) => index !== otherIndex && relevant(other, new Set(terms(right)))))
    && sameAspect(left, right, subject);
}

function comparisonCandidates(item, index, operands, subject, similarities) {
  const choices = passages(item.snippet).filter((text) => !ABBREVIATION.test(text)
    && operands.some((operand) => relevant(operand, new Set(terms(text)))));
  const selected = choices.filter((text) => directComparison(text, operands, subject, similarities))
    .map((text) => ({ ...candidate(item, index, text, subject), directComparison: true }));
  if (similarities) return selected;
  for (let first = 0; first < choices.length; first++) {
    for (let second = first + 1; second < choices.length; second++) {
      const left = choices[first];
      const right = choices[second];
      const oneSide = (text, operand) => relevant(operand, new Set(terms(text)))
        && !operands.every((other) => relevant(other, new Set(terms(text))));
      if (operands.some((operand, position) => oneSide(left, operand)
        && operands.some((other, otherPosition) => position !== otherPosition && oneSide(right, other)))
        && sameAspect(left, right, subject) && left.length + right.length < MAX_EXCERPT) {
        selected.push(candidate(item, index, `${left} ${right}`, subject));
      }
    }
  }
  return selected;
}

function link(item) {
  const value = clean(item.url);
  try {
    const url = new URL(value);
    return value.length <= 400 && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? value : '';
  } catch { return ''; }
}

function render(selected, note = '') {
  const text = selected.map(({ item, text: excerpt, steps }, index) => {
    const url = link(item);
    const body = steps?.length > 1 ? steps.map((step, position) => `${position + 1}. ${step}`).join('\n') : excerpt;
    return `${selected.length > 1 ? `${index + 1}. ` : ''}${body}${url && !body.includes(url) ? `\n${url}` : ''}`;
  }).join('\n\n');
  return { text: `${note ? `${note}\n\n` : ''}${text}`, items: selected.map(({ item }) => item) };
}

function insufficient(responseType) {
  const purpose = responseType === 'definition' ? 'untuk memberi definisi yang relevan'
    : responseType === 'comparison' ? 'untuk membandingkan kedua topik'
      : responseType === 'howto' ? 'untuk menjelaskan caranya' : 'untuk menjawab topik ini';
  return { text: `Cuplikan hasil pencarian belum cukup ${purpose}. Coba persempit kata kunci atau kirim sumber yang ingin dibaca.`, items: [] };
}

function preservesRestrictions(base, alternative, subject) {
  for (const restriction of [NEGATION, CONDITION]) {
    if (restriction.test(base) !== restriction.test(alternative)) return false;
    if (!restriction.test(base)) continue;
    const scopes = (text) => text.split(/[,;.!]/).flatMap((clause) => {
      const match = restriction.exec(clause);
      return match ? [substantiveWords(clause.slice(match.index), subject)] : [];
    });
    const replacements = scopes(alternative);
    if (!scopes(base).every((words) => words.length > 0 && replacements.some((other) => {
      const available = new Set(other);
      return words.filter((word) => available.has(word)).length / words.length >= 0.8;
    }))) return false;
  }
  return true;
}

function equivalent(base, alternative, subject) {
  if (base.steps || alternative.steps) {
    if (base.steps?.length !== alternative.steps?.length) return false;
    if (!base.steps.every((step, index) => {
      const words = substantiveWords(step, subject);
      const other = new Set(terms(alternative.steps[index]));
      return words.length > 0 && words.filter((word) => other.has(word)).length / words.length >= 0.8;
    })) return false;
  }
  const words = substantiveWords(base.text, subject);
  const other = new Set(substantiveWords(alternative.text, subject));
  return words.length > 0 && words.filter((word) => other.has(word)).length / words.length >= 0.45
    && preservesRestrictions(base.text, alternative.text, subject);
}

function choose(candidates, intent, subject) {
  if (!candidates.length) return null;
  candidates.sort((a, b) => Number(Boolean(b.directComparison)) - Number(Boolean(a.directComparison)) || rank(a, b));
  const base = candidates[0];
  if (!['simple', 'brief'].includes(intent.responseStyle)) return { selected: base, note: intent.responseStyle === 'indonesian' && base.language !== 'id'
    ? 'Belum ada cuplikan bahasa Indonesia yang memadai; berikut kutipan sumber asli, bukan terjemahan.' : '' };
  const shorter = candidates.filter((entry) => entry.text.length < base.text.length
    && (base.language !== 'id' || entry.language === 'id')
    && equivalent(base, entry, subject)).sort((a, b) => a.text.length - b.text.length || rank(a, b))[0];
  return { selected: shorter || base, note: !shorter && intent.responseStyle === 'simple'
    ? 'Belum ada versi lebih sederhana yang setara dalam cuplikan sumber; kutipan asli dipertahankan.' : '' };
}

function finish(candidates, intent, subject, responseType) {
  const choice = choose(candidates, intent, subject);
  return choice ? render([choice.selected], choice.note) : insufficient(responseType);
}

function procedureCandidates(item, index, subject) {
  const input = clean(item.snippet).slice(0, 6000);
  if (HOSTILE.test(input)) return [];
  const titleMatches = relevant(subject, new Set(terms(item.title)));
  const stripped = input.replace(/^(?:cara|langkah(?:-langkah)?|panduan|how\s+to)[^:]{0,150}:\s*/i, '')
    .replace(/\s+(?=\d+(?:\.\d+)*[.)]\s)/g, '\n');
  const steps = [];
  for (const chunk of stripped.split('\n')) {
    for (const { segment } of sentenceSegmenter.segment(chunk)) {
      const text = segment.trim().replace(/^(?:\d+(?:\.\d+)*[.)]\s*)+/, '').trim();
      if (text.length < 10 || text.length > 260 || !complete(text) || !PROCEDURAL.test(text) || /\.{2,}|…/.test(text)
        || PROMOTIONAL.test(text) || /\b(?:artikel|panduan)\s+ini\s+(?:akan|mengajarkan|membahas)/i.test(text)
        || /\b(?:contoh|example|sample)\s*(?:email|password|kata\s+sandi|credentials?)\b/i.test(text)
        || /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(text)
        || /\b(?:password|kata\s+sandi|token)\s*[:=]\s*\S+/i.test(text)
        || /\b(?:password|kata\s+sandi|token)\s+["'`]?[^\s"'`]*\d[^\s"'`]*/i.test(text)
        || /\b(?:sudah|telah|berhasil|successfully|completed)\b/i.test(text)
        || !(titleMatches || relevant(subject, new Set(terms(text))))) continue;
      const key = clean(text).toLowerCase().replace(/[.!]$/, '');
      if (steps.some((step) => {
        const previous = step.toLowerCase().replace(/[.!]$/, '');
        return previous.includes(key) || key.includes(previous);
      })) continue;
      if (steps.join('\n').length + text.length > 850) break;
      steps.push(text);
      if (steps.length === 4) break;
    }
    if (steps.length === 4) break;
  }
  return steps.length ? [{ ...candidate(item, index, steps.join(' '), subject), steps }] : [];
}

function concreteCause(text) {
  const relation = /\b(?:karena|dikarenakan|disebabkan|mengakibatkan|menghasilkan|sehingga|akibat|sebab|hasil|because|due\s+to)\b/i.exec(text);
  if (!relation) return false;
  const cause = text.slice(relation.index + relation[0].length);
  const details = terms(cause).filter((word) => !['proses', 'terjadi', 'perangkat', 'penggunaan', 'tersebut', 'setiap', 'hari', 'process', 'happens', 'device', 'usage', 'this', 'these'].includes(word));
  return terms(cause).length >= 3 && details.length >= 2
    && !/\b(?:faktor|hal|alasan|berikut|penyebab|artikel|panduan|dibahas|dijelaskan|bahas|beberapa|sejumlah|sesuatu|fakta|below|article|reasons?|factors?|something|several)\b/i.test(cause);
}

function knowledgeSources(intent = {}, result = {}) {
  const subject = terms(describe(intent).topic);
  return (Array.isArray(result.items) ? result.items : []).filter((item) => item && link(item)
    && !HOSTILE.test(clean(item.snippet)) && relevant(subject, new Set(terms(`${item.title} ${item.snippet}`))))
    .map((item, index) => candidate(item, index, item.snippet || '', subject))
    .sort(rank).slice(0, 5).map(({ item }) => item);
}

/** Extract only supplied snippets; items retain the exact source objects in displayed order. */
function answerKnowledge(intent = {}, result = {}) {
  const { responseType, topic } = describe(intent);
  const subject = terms(topic);
  const items = Array.isArray(result.items) ? result.items.filter((item) => item && typeof item === 'object') : [];
  if (!subject.length) return insufficient(responseType);
  if (responseType === 'definition') {
    return finish(items.flatMap((item, index) => definitionCandidates(item, index, subject)), intent, subject, responseType);
  }
  if (responseType === 'comparison') {
    const operands = topic.split(/\s+(?:dan|dengan|sama|sm|versus|vs\.?)\s+/i).map(terms).filter((words) => words.length);
    if (operands.length !== 2) return insufficient(responseType);
    const similarities = /^persamaan\b/i.test(intent.query || '');
    const candidates = items.flatMap((item, index) => comparisonCandidates(item, index, operands, subject, similarities));
    if (candidates.length) return finish(candidates, intent, subject, responseType);
    if (similarities) return insufficient(responseType);
    const sides = operands.map((operand) => items.flatMap((item, index) => passages(item.snippet)
      .filter((text) => !ABBREVIATION.test(text) && relevant(operand, new Set(terms(text)))
        && !operands.every((other) => relevant(other, new Set(terms(text)))))
      .map((text) => candidate(item, index, text, operand))).sort(rank));
    for (const left of sides[0]) {
      for (const right of sides[1]) {
        if (!sameAspect(left.text, right.text, subject) || left.text.length + right.text.length > 600) continue;
        const selected = left.item === right.item || link(left.item) && link(left.item) === link(right.item)
          ? [{ ...left, text: `${left.text} ${right.text}` }] : [left, right];
        const output = render(selected);
        if (output.text.length > MAX_REPLY) continue;
        const note = intent.responseStyle === 'simple' ? 'Belum ada versi lebih sederhana yang setara dalam cuplikan sumber; kutipan asli dipertahankan.'
          : intent.responseStyle === 'indonesian' && selected.some((entry) => entry.language !== 'id')
            ? 'Belum ada cuplikan bahasa Indonesia yang memadai; berikut kutipan sumber asli, bukan terjemahan.' : '';
        if (note && output.text.length + note.length + 2 > MAX_REPLY) continue;
        return note ? { ...output, text: `${note}\n\n${output.text}` } : output;
      }
    }
    return insufficient(responseType);
  }
  if (responseType === 'howto') {
    return finish(items.flatMap((item, index) => procedureCandidates(item, index, subject)), intent, subject, responseType);
  }
  const reason = /^(?:kenapa|mengapa|knp|why)\b/i.test(intent.query || '');
  const candidates = items.flatMap((item, index) => {
    const sentences = passages(item.snippet);
    return sentences.flatMap((text, position) => {
      const words = new Set(terms(text));
      const causalSubject = reason && subject.length >= 3 && coverage(subject, words) >= 2 / 3
        && subject.filter((word) => word.length <= 3 || /\d/.test(word)).every((word) => words.has(word));
      if ((!relevant(subject, words) && !causalSubject) || reason && !concreteCause(text)) return [];
      const excerpt = withCaveats(sentences, position, subject);
      return excerpt ? [candidate(item, index, excerpt, subject)] : [];
    });
  });
  return finish(candidates, intent, subject, responseType);
}

module.exports = { answerKnowledge, knowledgeSources };
