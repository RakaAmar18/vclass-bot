const { calculate } = require('./calculator');

// This is a small relation parser, not a general natural-language reasoner.
const MAX_INPUT = 2400;
const MAX_OPERAND = 1e12;
const NUMBER = '[+-]?(?:\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?|\\d+(?:[.,]\\d+)?)(?:\\s*(?:ribu|rb|juta|jt)\\b)?';
const CLASSIFIER = '(?:buah|butir|batang|lembar|bungkus|kotak|botol|unit)';
const LENGTH = '(?:milimeter|sentimeter|kilometer|meter|mm|cm|km|m)';
const TIME = '(?:jam|menit|detik)';
const lengthScale = { mm: .001, milimeter: .001, cm: .01, sentimeter: .01, m: 1, meter: 1, km: 1000, kilometer: 1000 };
const timeScale = { jam: 3600, menit: 60, detik: 1 };
const shortLength = (unit) => ({ milimeter: 'mm', sentimeter: 'cm', kilometer: 'km', meter: 'm' }[unit] || unit);
const format = (value) => new Intl.NumberFormat('id-ID', { maximumFractionDigits: 8 }).format(Object.is(value, -0) ? 0 : value);
const money = (value) => `Rp${format(value)}`;
const intent = (operation, data) => ({ type: 'story-math', operation, ...data });
const clarify = (error) => intent('clarify', { error });
const fail = (message) => { throw new Error(message); };
const bounded = (value) => {
  if (!Number.isFinite(value) || value < 0 || value > MAX_OPERAND) fail('Kuantitas harus berupa angka nonnegatif paling besar 10^12.');
  return value;
};
function number(text) {
  const match = String(text).trim().match(new RegExp(`^(${NUMBER})$`));
  if (!match) fail('Penulisan angka tidak jelas; gunakan angka desimal Indonesia tanpa notasi pangkat.');
  const suffix = match[1].match(/\s*(ribu|rb|juta|jt)$/);
  let value = match[1].replace(/\s*(ribu|rb|juta|jt)$/, '').trim();
  if (/^[-+]?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(value)) value = value.replace(/\./g, '');
  value = Number(value.replace(',', '.')) * (suffix ? /^(ribu|rb)$/.test(suffix[1]) ? 1000 : 1000000 : 1);
  return bounded(value);
}
function wordsToDigits(text) {
  const ones = ['nol', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan'];
  const small = (part) => {
    const tokens = part.trim().split(/\s+/);
    const single = (token) => ones.indexOf(token);
    if (tokens.length === 1) return tokens[0] === 'sepuluh' ? 10 : tokens[0] === 'sebelas' ? 11 : single(tokens[0]);
    if (tokens.length === 2 && single(tokens[0]) > 0 && tokens[1] === 'belas') return single(tokens[0]) + 10;
    if ((tokens.length === 2 || tokens.length === 3) && single(tokens[0]) > 0 && tokens[1] === 'puluh' && (tokens.length === 2 || single(tokens[2]) >= 0)) return single(tokens[0]) * 10 + (tokens.length === 3 ? single(tokens[2]) : 0);
    return -1;
  };
  const hundreds = (part) => {
    const match = part.match(/^(seratus|(?:satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan) ratus)(?: (.+))?$/);
    if (!match) return small(part);
    const tail = match[2] ? small(match[2]) : 0;
    return tail < 0 ? -1 : (match[1] === 'seratus' ? 100 : ones.indexOf(match[1].split(' ')[0]) * 100) + tail;
  };
  return text.replace(/\b(?:nol|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh|sebelas|seratus|seribu|sejuta)(?:\s+(?:nol|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh|sebelas|belas|puluh|ratus|ribu|juta))*\b/g, (phrase) => {
    let value;
    if (phrase === 'seribu') value = 1000;
    else if (phrase === 'sejuta') value = 1000000;
    else {
      const match = phrase.match(/^(.+?) (ribu|juta)(?: (.+))?$/);
      if (match) {
        const head = hundreds(match[1]), tail = match[3] ? hundreds(match[3]) : 0;
        value = head > 0 && tail >= 0 ? head * (match[2] === 'ribu' ? 1000 : 1000000) + tail : -1;
      } else value = hundreds(phrase);
    }
    return value >= 0 ? String(value) : phrase;
  });
}
function prepare(input) {
  return wordsToDigits(input.normalize('NFKC').toLowerCase())
    .replace(/\b(?:pada\s+)?tanggal\s+\d{1,4}[/-]\d{1,2}[/-]\d{1,4}\b/g, ' ')
    .replace(/\b(?:pada\s+)?tanggal\s+\d{1,2}\s+[a-z]+\s+\d{4}\b/g, ' ')
    .replace(/\b(?:berumur|berusia|umur|usia)\s+\d+\s+tahun\b/g, ' ')
    .replace(/\b(?:id|nim|nomor induk)\s*[:#]?\s*\d+\b/g, ' ')
    .replace(/^\s*soal\s+cerita\s*:\s*/, '').trim();
}
function reader(text) {
  const numbers = [...text.matchAll(new RegExp(NUMBER, 'g'))];
  const used = new Set();
  return {
    cover(match) {
      for (const numeric of numbers) if (numeric.index >= match.index && numeric.index < match.index + match[0].length) used.add(numeric.index);
      return match;
    },
    all(regex) { return [...text.matchAll(regex)].map((match) => this.cover(match)); },
    one(regex) {
      const matches = this.all(regex);
      if (matches.length > 1) fail('Ada lebih dari satu nilai untuk data yang sama. Jelaskan data mana yang dipakai.');
      return matches[0];
    },
    finish() {
      if (numbers.some((numeric) => !used.has(numeric.index))) fail('Ada angka tambahan yang hubungannya belum jelas. Sebutkan fungsi tiap angka atau pisahkan soalnya.');
    }
  };
}
function arithmetic(expression) {
  // Calculator accepts Indonesian grouping; serialize internal decimals as scientific
  // literals so a conversion such as 0.001 meters can never become 1 meter.
  const canonical = expression.replace(/(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/gi, (token) => Number(token).toExponential());
  return calculate(canonical).value;
}
function result(formula, expression, value, unit = '', description = '') {
  if (!Number.isFinite(value) || Math.abs(value) > 1e15) fail('Hasil melampaui batas perhitungan 10^15.');
  const text = `${formula}\n${expression} = ${unit === 'rupiah' ? money(value) : format(value) + (unit ? ` ${unit}` : '')}${description ? `\n${description}` : ''}`;
  return { text, expression, ...(unit ? { unit } : { value }) };
}
function inventory(text) {
  const read = reader(text);
  if (/\b(?:diberikan|memberikan|dibeli|membeli|didapat|mendapat|diambil|ditambah|dikurangi|terjual|dijual)\b/.test(questionText(text))) fail('Pola stok menghitung jumlah yang tersisa, bukan mencari besar perubahan. Sebutkan pertanyaan stok akhirnya.');
  const verb = '(punya|memiliki|mempunyai|membawa|ada|tersedia|mendapatkan|mendapat|menerima|diberi|membeli|beli|ditambah|menambah|memberikan|memberi|menjual|memakan|menghabiskan|kehilangan|menyumbangkan|menggunakan|diambil|dimakan|terjual|berkurang)';
  const regex = new RegExp(`\\b${verb}\\s+(${NUMBER})\\s+(?:${CLASSIFIER}\\s+)?([a-z]+)`, 'g');
  const matches = read.all(regex);
  if (!matches.length) fail('Sebutkan stok awal, nama benda, serta jumlah yang ditambah atau dikurangi.');
  const questionIndex = [...text.matchAll(/\b(?:berapa|hitung(?:lah)?|tentukan|cari(?:lah)?)\b/g)].at(-1)?.index ?? text.length;
  if ([...text.matchAll(new RegExp(`\\b${verb}\\b`, 'g'))].some((mention) => mention.index < questionIndex && !matches.some((match) => match.index === mention.index))) fail('Ada perubahan stok tanpa jumlah atau benda yang eksplisit.');
  for (const link of text.matchAll(/\b(?:lalu|kemudian|dan|setelah itu)\b/g)) {
    const start = link.index + link[0].length;
    const rest = text.slice(start);
    const boundary = rest.search(/[.!?;]|,\s|\b(?:lalu|kemudian|dan|setelah itu)\b/);
    const end = boundary < 0 ? text.length : start + boundary;
    if (!matches.some((match) => match.index >= start && match.index < end) && !/^\s*(?:berapa|hitung(?:lah)?|tentukan|cari(?:lah)?)\b/.test(rest)) fail('Salah satu langkah belum menjelaskan operasi, jumlah, dan benda yang berubah.');
  }
  let owner, object;
  const events = [];
  let previousEnd = 0;
  for (const match of matches) {
    const prefix = text.slice(previousEnd, match.index).split(/[;.!?]|,\s|\b(?:lalu|kemudian|dan|setelah itu)\b/).pop().trim();
    previousEnd = match.index + match[0].length;
    const passiveLocation = /^(?:di\s+[a-z ]+|sekarang|stok)$/.test(prefix);
    if (prefix && !passiveLocation && !/^[a-z]+(?:\s+[a-z]+){0,2}$/.test(prefix)) fail('Pelaku atau hubungan antarperubahan belum jelas. Pisahkan tiap langkah dengan nama pelaku dan kata lalu.');
    const actor = prefix && !passiveLocation ? prefix : null;
    if (actor && owner && actor !== owner) fail('Ada beberapa pelaku. Jelaskan perubahan milik siapa yang ditanyakan.');
    if (actor) owner = actor;
    const item = match[3];
    if (object && object !== item) fail('Ada beberapa benda atau satuan. Pisahkan perhitungan untuk setiap benda.');
    object = item;
    const initial = /^(?:punya|memiliki|mempunyai|membawa|ada|tersedia)$/.test(match[1]);
    const minus = /^(?:memberikan|memberi|menjual|memakan|menghabiskan|kehilangan|menyumbangkan|menggunakan|diambil|dimakan|terjual|berkurang)$/.test(match[1]);
    if ((initial && events.length) || (!initial && !events.length)) fail('Stok awal belum jelas atau disebutkan lebih dari sekali.');
    events.push({ kind: initial ? 'initial' : minus ? 'subtract' : 'add', quantity: number(match[2]) });
  }
  for (const match of matches) {
    const suffix = text.slice(match.index + match[0].length).trimStart();
    if (suffix && !/^(?:[.,;!?]|\b(?:lalu|kemudian|dan|setelah itu|kepada|untuk|di|sekarang|berapa|hitung(?:lah)?|tentukan|cari(?:lah)?)\b)/.test(suffix)) fail('Keterangan benda atau hubungan perubahan belum jelas. Gunakan satu jenis benda tanpa membaurkan ciri atau kondisi.');
  }
  const questionObject = text.match(/berapa\s+(?:(?:jumlah|sisa|total)\s+)?([a-z]+)/);
  if (questionObject && !/^(?:yang|sisanya|semuanya|semua|sekarang|tersisa|jumlahnya|totalnya)$/.test(questionObject[1]) && questionObject[1] !== object) fail('Benda yang ditanyakan tidak sama dengan data stok.');
  const requestedOwner = text.match(new RegExp(`berapa\\s+(?:(?:jumlah|sisa|total)\\s+)?${object}\\s+(?:milik\\s+)?([a-z]+)`));
  if (requestedOwner && owner && !/^(?:yang|tersisa|sekarang|di)$/.test(requestedOwner[1]) && requestedOwner[1] !== owner) fail('Pemilik yang ditanyakan tidak sama dengan pelaku dalam data.');
  read.finish();
  return intent('inventory', { owner, object, events });
}

function parseStoryMath(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const lower = input.normalize('NFKC').toLowerCase();
  const explicit = /^\s*soal\s+cerita\s*:/.test(lower);
  const question = /\b(?:berapa|hitung(?:lah)?|tentukan|cari(?:lah)?)\b/.test(lower);
  const geometry = /\b(?:persegi panjang|segitiga|lingkaran)\b/.test(lower) && /\b(?:luas|keliling)(?:nya)?\b/.test(lower);
  const motion = /\b(?:jarak(?:nya)?|kecepatan(?:nya)?|waktu tempuh|lama perjalanan)\b/.test(lower) && /\b(?:km|meter|kilometer|m|jam|menit|detik)\b/.test(lower);
  const average = /rata[ -]rata/.test(lower);
  const ratio = /\b(?:perbandingan|rasio)\b/.test(lower);
  const sharing = /\b(?:dibagi(?:kan)?|bagi)\s+(?:sama\s+)?rata\b/.test(lower);
  const purchase = /\b(?:diskon|potongan|pajak|ppn|kembalian(?:nya)?|harga satuan|harga per)\b/.test(lower) || /\b(?:beli|membeli)\b/.test(lower) && /\brp(?=\s*[+-]?\d)|\b(?:rupiah|harga|seharga)\b/.test(lower);
  const stock = /\b(?:punya|memiliki|mempunyai|ada|tersedia|membawa)\b/.test(lower) && /\b(?:sisa|sisanya|tersisa|jumlah|total|semuanya|berapa)\b/.test(lower) && /\b(?:apel|buku|pensil|permen|buah|butir|stok|mendapat(?:kan)?|membeli|memberikan|memberi|diambil|ditambah|kehilangan|terjual|menjual|menerima|memakan|menggunakan|berkurang)\b/.test(lower);
  const unsupported = /\b(?:untung|keuntungan|rugi|bunga|cicilan|tabungan|modal|probabilitas|peluang|volume|umur|usia|persamaan)\b/.test(lower) && /\d/.test(lower);
  if (!explicit && (!question || !(geometry || motion || average || ratio || sharing || purchase || stock || unsupported))) return null;
  if (input.length > MAX_INPUT) return clarify(`Soal terlalu panjang; maksimal ${MAX_INPUT} karakter. Pisahkan soalnya.`);
  const text = prepare(input);
  try {
    if (/\b(?:ralat|koreksi|sebenarnya|ternyata|bukan|melainkan)\b/.test(text)) fail('Ada koreksi atau pengecualian. Tulis ulang data akhir yang benar agar angka lama tidak ikut dihitung.');
    if (/\b(?:dia|ia|mereka|miliknya|punyanya)\b/.test(text)) fail('Rujukan pelaku belum jelas. Ganti kata ganti dengan nama pelaku.');
    if (/\d\s*(?:e[+-]?\d|\^|\*\*)/i.test(text) || /(?:^|\s)-\s+\d/.test(text)) fail('Gunakan kuantitas nonnegatif yang ditulis langsung, bukan ekspresi atau notasi pangkat.');
    if (/\b(?:tidak|belum|mungkin|atau|jika|apabila|setengah(?:nya)?|separuh(?:nya)?|sepertiga(?:nya)?|seperempat(?:nya)?|sebagian|lipat|akar|pangkat)\b/.test(text)) fail('Ada kondisi, negasi, pilihan, atau operasi yang belum didukung. Tulis hubungan atau rumusnya secara eksplisit.');
    if (geometry) return geometryStory(text);
    if (motion) return motionStory(text);
    if (average) return averageStory(text);
    if (ratio) return ratioStory(text);
    if (sharing) return sharingStory(text);
    if (purchase) return purchaseStory(text);
    if (stock) return inventory(text);
    return clarify('Hubungan matematikanya belum didukung. Sebutkan rumus atau hubungan antarangka, beserta apa yang ditanyakan.');
  } catch (error) { return clarify(error.message); }
}
function answerStoryMath(value) {
  try {
    if (!value || value.type !== 'story-math') fail('Maksud soal cerita tidak valid.');
    if (value.operation === 'clarify') fail(value.error || 'Data soal belum cukup jelas.');
    if (value.operation === 'inventory') {
      if (!Array.isArray(value.events) || !value.events.length || value.events.length > 40 || !/^[a-z]+$/.test(value.object)) fail('Data stok tidak valid.');
      let total = 0;
      const parts = [];
      for (const [index, event] of value.events.entries()) {
        const quantity = bounded(event.quantity);
        if (index === 0 && event.kind !== 'initial' || index > 0 && !['add', 'subtract'].includes(event.kind)) fail('Urutan stok tidak valid.');
        total = arithmetic(`${total}${event.kind === 'subtract' ? '-' : '+'}${quantity}`);
        if (total < 0) fail('Jumlah yang diambil melebihi stok pada langkah tersebut. Periksa datanya.');
        parts.push(`${index ? event.kind === 'subtract' ? ' - ' : ' + ' : ''}${format(quantity)}`);
      }
      return result('Stok akhir = stok awal + tambahan − pengurangan.', parts.join(''), total, value.object);
    }
    return answerPattern(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Data soal tidak valid.';
    return { text: `Belum dapat dihitung: ${message}`, error: message };
  }
}
function purchaseStory(text) {
  const read = reader(text);
  const purchase = read.one(new RegExp(`\\b(?:membeli|beli)\\s+(${NUMBER})\\s+(?:${CLASSIFIER}\\s+)?([a-z]+)`, 'g'));
  const adjustments = read.all(new RegExp(`\\b(diskon|potongan|pajak|ppn)\\s*(?:sebesar\\s*)?(${NUMBER})\\s*(?:%|persen)`, 'g'));
  const pricePatterns = [
    new RegExp(`\\b(?:harga(?:nya)?\\s+(?:satuan|per\\s+([a-z]+)))\\s*(?:adalah\\s*|[:=]\\s*)?(?:rp\\s*)?(${NUMBER})(?:\\s*rupiah)?`, 'g'),
    new RegExp(`(?:rp\\s*)?(${NUMBER})\\s*(?:rupiah\\s*)?(?:per\\s+|tiap\\s+|/)([a-z]+)`, 'g')
  ];
  const prices = pricePatterns.flatMap((regex, index) => read.all(regex).map((match) => ({
    match, amount: number(match[index === 0 ? 2 : 1]), object: match[index === 0 ? 1 : 2]
  })));
  const paidMatch = read.one(new RegExp(`\\b(?:membayar|bayar|dibayar|uang pembayaran)\\s*(?:(?:dengan|pakai)\\s*)?(?:rp\\s*)?(${NUMBER})(?:\\s*rupiah)?`, 'g'));
  let base, quantity, unitPrice, object;
  if (purchase) {
    quantity = number(purchase[1]);
    object = purchase[2];
    if (!Number.isInteger(quantity) || quantity <= 0) fail('Jumlah barang pembelian harus bilangan bulat positif.');
    if (prices.length !== 1) fail('Sebutkan satu harga per barang secara eksplisit, misalnya Rp5.000 per buku.');
    if (prices[0].object && prices[0].object !== object && !new RegExp(`^${CLASSIFIER}$`).test(prices[0].object)) fail('Satuan harga tidak sama dengan barang yang dibeli.');
    unitPrice = prices[0].amount;
  } else {
    if (prices.length) fail('Jumlah barang yang dibeli belum disebutkan.');
    const baseMatch = read.one(new RegExp(`\\b(?:harga(?:\\s+awal|\\s+barang)?|seharga|senilai)\\s*(?:adalah\\s*|[:=]\\s*)?(?:rp\\s*)?(${NUMBER})(?:\\s*rupiah)?`, 'g'));
    if (!baseMatch) fail('Sebutkan harga awal atau jumlah barang beserta harga satuannya.');
    base = number(baseMatch[1]);
  }
  if (adjustments.length > 6) fail('Maksimal enam tahap diskon atau pajak dalam satu soal.');
  if (adjustments.length > 1 && !/\bberturut-turut\b/.test(text) && adjustments.slice(1).some((step, index) => !/\b(?:lalu|kemudian|baru)\b/.test(text.slice(adjustments[index].index + adjustments[index][0].length, step.index)))) fail('Urutan dan dasar diskon/pajak belum jelas. Sebutkan tahapnya, misalnya diskon lalu pajak dari harga setelah diskon.');
  if (/\b(?:dari|atas|berdasarkan)\s+harga\s+awal\b/.test(text)) fail('Pajak atau potongan dari harga awal perlu rumus dasar yang eksplisit; pola ini hanya menghitung tahap berurutan dari harga terakhir.');
  const steps = adjustments.map((match) => {
    const rate = number(match[2]);
    if (rate > 100) fail('Persentase diskon/pajak harus di antara 0% dan 100%.');
    return { kind: /^(?:diskon|potongan)$/.test(match[1]) ? 'discount' : 'tax', rate };
  });
  const query = questionText(text);
  const question = /\bkembali(?:an|annya)?\b|\buang kembali\b/.test(query) ? 'change' : 'total';
  if (!/\b(?:total|belanja|harga(?:nya)?|biaya|bayar|dibayar|membayar|habis|kembali(?:an|annya)?)\b/.test(query) || /\b(?:diskon|potongan|pajak|ppn)(?:nya)?\b/.test(query) && !/\b(?:harga(?:nya)?|akhir(?:nya)?|bayar|dibayar|biaya|kembali(?:an|annya)?)\b/.test(query) || /\bharga\s+(?:per|satuan)\b|\bberapa\s+persen\b/.test(query)) fail('Sebutkan apakah yang dicari total harga akhir atau kembalian. Pola ini tidak menebak jumlah barang, harga satuan, atau nominal potongannya.');
  if (question === 'change' && !paidMatch) fail('Jumlah uang yang dibayarkan belum disebutkan.');
  read.finish();
  return intent('purchase', { ...(purchase ? { quantity, unitPrice, object } : { base }), adjustments: steps, question, ...(paidMatch ? { paid: number(paidMatch[1]) } : {}) });
}

function sharingStory(text) {
  const read = reader(text);
  const divideIndex = text.search(/\b(?:dibagi(?:kan)?|bagi)\s+(?:sama\s+)?rata\b/);
  const before = text.slice(0, divideIndex);
  const source = [...before.matchAll(new RegExp(`(${NUMBER})\\s+(?:${CLASSIFIER}\\s+)?([a-z]+)`, 'g'))];
  if (source.length !== 1) fail('Sebutkan satu jumlah benda yang dibagi rata.');
  read.cover(source[0]);
  const recipients = read.one(new RegExp(`\\b(?:dibagi(?:kan)?|bagi)\\s+(?:sama\\s+)?rata\\s+(?:(?:kepada|untuk|ke|antara)\\s+)?(${NUMBER})\\s+(orang|anak|teman|kelompok|kotak|kantong|bagian)\\b`, 'g'));
  if (!recipients) fail('Jumlah penerima atau kelompok pembagian belum jelas.');
  if (!/\b(?:masing|tiap|setiap|sisa|sisanya|bagian|diterima|mendapat|dapat)\b/.test(questionText(text))) fail('Sebutkan bahwa yang dicari bagian tiap penerima atau sisa pembagiannya.');
  const total = number(source[0][1]), count = number(recipients[1]);
  if (!Number.isInteger(total) || !Number.isInteger(count) || count <= 0) fail('Pembagian benda utuh memerlukan jumlah benda bulat dan jumlah penerima bulat lebih dari nol.');
  read.finish();
  return intent('sharing', { total, count, object: source[0][2], recipient: recipients[2] });
}

function averageStory(text) {
  if (!/rata[ -]rata/.test(questionText(text))) fail('Pola rata-rata memerlukan pertanyaan tentang rata-rata, bukan mencari total atau banyak data yang belum diketahui.');
  const read = reader(text);
  const countMatch = read.one(new RegExp(`(${NUMBER})\\s+(?:siswa|anak|orang|data|angka|nilai|hari)\\b`, 'g'));
  const count = countMatch ? number(countMatch[1]) : undefined;
  let totalMatch = read.one(new RegExp(`\\b(?:total|jumlah)\\s+(?:nilai\\s+)?(?:${NUMBER}\\s+(?:siswa|anak|orang|data|angka)\\s+)?(?:adalah\\s*|[:=]\\s*)?(${NUMBER})(?=\\s*(?:dari\\b|untuk\\b|[.!?;]|$))`, 'g'));
  if (totalMatch) {
    if (count === undefined || !Number.isInteger(count) || count <= 0) fail('Rata-rata memerlukan jumlah data bulat lebih dari nol.');
    read.finish();
    return intent('average', { total: number(totalMatch[1]), count });
  }
  const prefix = /\b(?:nilai(?:\s+\d+\s+(?:siswa|anak|orang))?\s*(?:adalah|yaitu|:)|rata[ -]rata\s+(?:dari|untuk))\s*/g;
  const listStart = prefix.exec(text);
  if (!listStart) fail('Sebutkan total beserta jumlah data, atau daftar nilai yang dipisahkan koma-spasi atau titik koma.');
  const tail = text.slice(listStart.index + listStart[0].length);
  const listText = tail.split(/\.(?=\s|$)|[!?]|\b(?:berapa|hitung|tentukan)\b/)[0].trim().replace(/[,;]\s*$/, '');
  if (!listText || /[^0-9.,;+\-\s]/.test(listText)) fail('Daftar nilai belum jelas; gunakan koma-spasi atau titik koma antarangka.');
  if (/\d,\d.*\d,\d/.test(listText) && !/[,;]\s/.test(listText) && !/;/.test(listText)) fail('Pemisah daftar dan koma desimal ambigu; pisahkan nilai dengan titik koma.');
  const values = listText.split(/\s*;\s*|,\s+|\s+dan\s+/).map((item) => number(item));
  if (!values.length || values.length > 80 || count !== undefined && count !== values.length) fail('Jumlah data tidak sesuai dengan banyaknya nilai dalam daftar (maksimal 80).');
  read.cover({ index: listStart.index + listStart[0].length, 0: listText });
  read.finish();
  return intent('average', { values, count: values.length });
}

function ratioStory(text) {
  if (/\b(?:total|jumlah\s+semua|jumlah\s+keseluruhan)\b/.test(questionText(text))) fail('Pola rasio mencari masing-masing bagian dari total yang sudah diketahui, bukan menebak total.');
  const read = reader(text);
  const ratio = read.one(new RegExp(`\\b(?:perbandingan|rasio)\\s+(?:([a-z]+)\\s+dan\\s+([a-z]+)\\s*)?(${NUMBER})\\s*:\\s*(${NUMBER})(?!\\s*:)`, 'g'));
  if (!ratio) fail('Gunakan perbandingan dua bagian, misalnya apel dan jeruk 2:3.');
  const total = read.one(new RegExp(`\\b(?:total|jumlah)\\s*(?:keduanya\\s*|buah\\s*|adalah\\s*|[:=]\\s*)?(${NUMBER})(?:\\s+(?:buah|orang|unit|benda))?`, 'g'));
  if (!total) fail('Jumlah total kedua bagian belum disebutkan.');
  const first = number(ratio[3]), second = number(ratio[4]), quantity = number(total[1]);
  if (![first, second, quantity].every(Number.isInteger) || first <= 0 || second <= 0) fail('Pola rasio benda utuh memerlukan dua bagian bulat positif dan total bulat.');
  read.finish();
  return intent('ratio', { first, second, total: quantity, labels: [ratio[1] || 'bagian pertama', ratio[2] || 'bagian kedua'] });
}

function answerPattern(value) {
  if (value.operation === 'purchase') {
    if (!Array.isArray(value.adjustments) || value.adjustments.length > 6 || !['total', 'change'].includes(value.question)) fail('Data pembelian tidak valid.');
    let total, expression;
    if (value.base !== undefined) {
      total = bounded(value.base);
      expression = money(total);
    } else {
      const quantity = bounded(value.quantity), unitPrice = bounded(value.unitPrice);
      if (!Number.isInteger(quantity) || quantity <= 0) fail('Jumlah barang harus bulat positif.');
      total = arithmetic(`${quantity}*${unitPrice}`);
      expression = `${format(quantity)} × ${money(unitPrice)}`;
    }
    const explanations = ['Total awal = jumlah barang × harga per barang (atau harga awal yang diberikan).'];
    for (const step of value.adjustments) {
      const rate = bounded(step.rate);
      if (rate > 100 || !['discount', 'tax'].includes(step.kind)) fail('Tahap diskon/pajak tidak valid.');
      const discount = step.kind === 'discount';
      total = arithmetic(`${total}*(1${discount ? '-' : '+'}${rate}/100)`);
      expression = `(${expression}) × (1 ${discount ? '−' : '+'} ${format(rate)}/100)`;
      explanations.push(`${discount ? 'Diskon' : 'Pajak'} ${format(rate)}% diterapkan pada hasil tahap sebelumnya.`);
    }
    if (value.question === 'change') {
      const paid = bounded(value.paid);
      if (paid < total) fail('Uang pembayaran kurang dari total belanja; tidak ada kembalian.');
      total = arithmetic(`${paid}-${total}`);
      expression = `${money(paid)} − (${expression})`;
      explanations.push('Kembalian = uang dibayar − total akhir.');
    }
    return result(explanations.join('\n'), expression, total, 'rupiah');
  }
  if (value.operation === 'sharing') {
    const total = bounded(value.total), count = bounded(value.count);
    if (!Number.isInteger(total) || !Number.isInteger(count) || count <= 0 || !/^[a-z]+$/.test(value.object) || !/^[a-z]+$/.test(value.recipient)) fail('Data pembagian benda utuh tidak valid.');
    const each = Math.floor(arithmetic(`${total}/${count}`));
    const remainder = arithmetic(`${total}-${each}*${count}`);
    return {
      text: `Bagian utuh = lantai(jumlah benda / jumlah penerima).\n${format(total)} / ${format(count)} = ${format(each)} ${value.object} per ${value.recipient}.\nSisa = ${format(total)} − (${format(each)} × ${format(count)}) = ${format(remainder)} ${value.object}.`,
      expression: `${format(total)} / ${format(count)}; ${format(total)} - ${format(each)} × ${format(count)}`, unit: value.object
    };
  }
  if (value.operation === 'average') {
    const count = bounded(value.count);
    if (!Number.isInteger(count) || count <= 0) fail('Jumlah data harus bulat lebih dari nol.');
    let total, expression;
    if (value.values !== undefined) {
      if (!Array.isArray(value.values) || value.values.length !== count || count > 80) fail('Daftar nilai tidak sesuai jumlah data.');
      const values = value.values.map(bounded);
      total = values.reduce((sum, entry) => arithmetic(`${sum}+${entry}`), 0);
      expression = `(${values.map(format).join(' + ')}) / ${format(count)}`;
    } else {
      total = bounded(value.total);
      expression = `${format(total)} / ${format(count)}`;
    }
    return result('Rata-rata = jumlah seluruh nilai / banyak data.', expression, arithmetic(`${total}/${count}`));
  }
  if (value.operation === 'ratio') {
    const first = bounded(value.first), second = bounded(value.second), total = bounded(value.total);
    if (![first, second, total].every(Number.isInteger) || first <= 0 || second <= 0 || !Array.isArray(value.labels) || value.labels.length !== 2 || value.labels.some((label) => !/^[a-z ]{1,30}$/.test(label))) fail('Data rasio tidak valid.');
    let left = first, right = second;
    while (right) {
      const remainder = left % right;
      left = right;
      right = remainder;
    }
    const firstPart = first / left, secondPart = second / left, parts = firstPart + secondPart;
    if (total % parts !== 0) fail('Total tidak dapat dibagi menjadi benda utuh dengan perbandingan itu. Periksa total atau jelaskan jika pecahan diperbolehkan.');
    const sum = first + second, a = arithmetic(`${total / parts}*${firstPart}`), b = arithmetic(`${total / parts}*${secondPart}`);
    return {
      text: `Setiap bagian = total × bobot / jumlah bobot.\n${format(total)} × ${format(first)} / (${format(first)} + ${format(second)}) = ${format(a)} ${value.labels[0]}.\n${format(total)} × ${format(second)} / (${format(first)} + ${format(second)}) = ${format(b)} ${value.labels[1]}.`,
      expression: `${format(total)} × ${format(first)} / ${format(sum)}; ${format(total)} × ${format(second)} / ${format(sum)}`, unit: 'bagian'
    };
  }
  return answerDimensions(value);
}

function motionStory(text) {
  if (/\b(?:berhenti|istirahat|percepatan|berubah|bolak-balik)\b/.test(text)) fail('Pola ini hanya mendukung kecepatan tetap tanpa jeda atau perubahan arah. Sebutkan hubungan tiap tahap perjalanan.');
  const read = reader(text);
  const measures = read.all(new RegExp(`(${NUMBER})\\s*(${LENGTH})(?:\\s*(?:/|per\\s+)(${TIME}))?\\b|(${NUMBER})\\s*(${TIME})\\b`, 'g'));
  const data = {};
  for (const match of measures) {
    const kind = match[5] ? 'time' : match[3] ? 'speed' : 'distance';
    if (data[kind]) fail('Ada beberapa nilai untuk besaran perjalanan yang sama. Pisahkan tiap tahap perjalanan.');
    data[kind] = match[5]
      ? { value: number(match[4]), unit: match[5] }
      : { value: number(match[1]), unit: shortLength(match[2]), ...(match[3] ? { timeUnit: match[3] } : {}) };
  }
  const query = text.match(/\b(?:berapa|hitung(?:lah)?|tentukan|cari(?:lah)?)\s+(?:besar\s+)?(jarak(?:nya)?|kecepatan(?:nya)?|waktu(?:\s+tempuh)?|lama(?:\s+perjalanan)?)(.*)$/);
  if (!query) fail('Sebutkan yang dicari: jarak, kecepatan, atau waktu tempuh.');
  const target = query[1].startsWith('jarak') ? 'distance' : query[1].startsWith('kecepatan') ? 'speed' : 'time';
  const required = target === 'distance' ? ['speed', 'time'] : target === 'speed' ? ['distance', 'time'] : ['distance', 'speed'];
  if (!required.every((key) => data[key]) || data[target]) fail('Berikan tepat dua besaran yang diketahui dan tanyakan besaran ketiganya.');
  let outputUnit;
  if (target === 'time') outputUnit = (query[2].match(new RegExp(`\\b(${TIME})\\b`)) || [])[1] || data.speed.timeUnit;
  else if (target === 'distance') outputUnit = shortLength((query[2].match(new RegExp(`\\b(${LENGTH})\\b`)) || [])[1] || data.speed.unit);
  else {
    const requested = query[2].match(new RegExp(`\\b(${LENGTH})\\s*(?:/|per\\s+)(${TIME})\\b`));
    outputUnit = requested ? `${shortLength(requested[1])}/${requested[2]}` : data.distance.unit === 'km' ? 'km/jam' : 'm/detik';
  }
  read.finish();
  return intent('motion', { target, data, outputUnit });
}

function geometryStory(text) {
  const shapes = ['persegi panjang', 'segitiga', 'lingkaran'].filter((shape) => text.includes(shape));
  if (shapes.length !== 1) fail('Sebutkan tepat satu bangun datar untuk satu soal.');
  const query = questionText(text);
  const area = /\bluas(?:nya)?\b/.test(query), perimeter = /\bkeliling(?:nya)?\b/.test(query);
  if (area === perimeter) fail('Pilih satu pertanyaan: luas atau keliling.');
  if (/\b(?:kg|kilogram|gram|liter|ml|jam|menit|detik)\b/.test(text) || /\b(?:mm|cm|m|km)(?:2|²)\b/.test(text)) fail('Dimensi bangun harus berupa panjang, bukan massa, waktu, atau luas.');
  const read = reader(text);
  const fields = shapes[0] === 'persegi panjang'
    ? { length: 'panjang(?:nya)?|p', width: 'lebar(?:nya)?|l' }
    : shapes[0] === 'segitiga'
      ? area ? { base: 'alas(?:nya)?', height: 'tinggi(?:nya)?' } : { a: 'sisi\\s+a', b: 'sisi\\s+b', c: 'sisi\\s+c' }
      : { radius: '(?:ber)?jari[ -]jari(?:nya)?|radius|r', diameter: 'diameter(?:nya)?|d' };
  const dimensions = {};
  for (const [key, label] of Object.entries(fields)) {
    const match = read.one(new RegExp(`\\b(?:${label})\\s*(?:(?:adalah|=|:)\\s*)?(${NUMBER})\\s*(${LENGTH})?\\b`, 'g'));
    if (match) {
      const nextWord = text.slice(match.index + match[0].length).match(/^\s*([a-z]+)/);
      if (!match[2] && nextWord && !/^(?:dan|lalu|lebar|panjang|tinggi|alas|sisi|diameter|radius|jari|hitung|hitunglah|tentukan|cari|carilah|berapa|luas|keliling|pi)$/.test(nextWord[1])) fail('Satuan panjang belum dikenali. Gunakan mm, cm, m, atau km.');
      dimensions[key] = { value: number(match[1]), unit: shortLength(match[2] || '') };
    }
  }
  if (shapes[0] === 'segitiga' && perimeter && !Object.keys(dimensions).length) {
    const dimension = `(${NUMBER})\\s*(${LENGTH})?`;
    const list = read.one(new RegExp(`\\b(?:sisi(?:-sisinya|nya)?|ketiga sisi)\\s*(?:(?:adalah|=|:)\\s*)?${dimension}\\s*(?:,|;|dan)\\s*${dimension}\\s*(?:,|;|dan)\\s*${dimension}\\b`, 'g'));
    if (list) for (const [index, key] of ['a', 'b', 'c'].entries()) dimensions[key] = { value: number(list[index * 2 + 1]), unit: shortLength(list[index * 2 + 2] || '') };
  }
  if (shapes[0] === 'lingkaran' ? !dimensions.radius && !dimensions.diameter : Object.keys(fields).some((key) => !dimensions[key])) fail('Dimensi belum lengkap. Sebutkan panjang dan lebar; alas dan tinggi untuk luas segitiga; tiga panjang sisi untuk keliling; atau radius/diameter lingkaran.');
  const units = Object.values(dimensions).map((dimension) => dimension.unit);
  if (units.some(Boolean) && units.some((unit) => !unit)) fail('Sebagian dimensi belum memiliki satuan. Tulis satuan pada setiap dimensi.');
  const piMatch = read.one(new RegExp(`(?:\\bpi|π)\\s*(?:=|adalah|:)\\s*(${NUMBER})(?:\\s*/\\s*(${NUMBER}))?`, 'g'));
  let pi = Math.PI;
  if (piMatch) {
    if (shapes[0] !== 'lingkaran') fail('Nilai pi tidak diperlukan untuk bangun ini.');
    pi = piMatch[2] ? arithmetic(`${number(piMatch[1])}/${number(piMatch[2])}`) : number(piMatch[1]);
    if (pi < 3.1 || pi > 3.2) fail('Nilai pi harus pendekatan π yang masuk akal (3,1–3,2), misalnya 3,14 atau 22/7.');
  }
  read.finish();
  return intent('geometry', { shape: shapes[0], target: area ? 'area' : 'perimeter', dimensions, unit: units[0], pi, piExpression: piMatch ? piMatch[2] ? `${format(number(piMatch[1]))}/${format(number(piMatch[2]))}` : format(pi) : 'π ≈ 3,14159265' });
}

function answerDimensions(value) {
  if (value.operation === 'motion') {
    const data = value.data;
    if (!data || !['distance', 'time', 'speed'].includes(value.target)) fail('Data perjalanan tidak valid.');
    const distance = data.distance ? bounded(data.distance.value) * lengthScale[data.distance.unit] : undefined;
    const time = data.time ? bounded(data.time.value) * timeScale[data.time.unit] : undefined;
    const speed = data.speed ? bounded(data.speed.value) * lengthScale[data.speed.unit] / timeScale[data.speed.timeUnit] : undefined;
    if (Object.values(data).length !== 2 || ![distance, time, speed].filter((entry) => entry !== undefined).every(Number.isFinite)) fail('Satuan perjalanan tidak valid.');
    if (value.target === 'distance') {
      if (speed === undefined || time === undefined || !lengthScale[value.outputUnit]) fail('Data jarak tidak valid.');
      const meters = arithmetic(`${speed}*${time}`);
      return result('Jarak = kecepatan × waktu. Semua besaran dinormalisasi ke meter dan detik.', `${format(speed)} m/detik × ${format(time)} detik / ${format(lengthScale[value.outputUnit])} m per ${value.outputUnit}`, arithmetic(`${meters}/${lengthScale[value.outputUnit]}`), value.outputUnit);
    }
    if (value.target === 'time') {
      if (distance === undefined || speed === undefined || !timeScale[value.outputUnit]) fail('Data waktu tempuh tidak valid.');
      const seconds = arithmetic(`${distance}/${speed}`);
      return result('Waktu = jarak / kecepatan. Semua besaran dinormalisasi ke meter dan detik.', `${format(distance)} m / ${format(speed)} m/detik / ${format(timeScale[value.outputUnit])} detik per ${value.outputUnit}`, arithmetic(`${seconds}/${timeScale[value.outputUnit]}`), value.outputUnit);
    }
    if (distance === undefined || time === undefined) fail('Data kecepatan tidak valid.');
    const [lengthUnit, timeUnit] = String(value.outputUnit).split('/');
    if (!lengthScale[lengthUnit] || !timeScale[timeUnit]) fail('Satuan hasil kecepatan tidak valid.');
    const metersPerSecond = arithmetic(`${distance}/${time}`);
    return result('Kecepatan = jarak / waktu. Konversi hasil memakai satuan yang diminta.', `(${format(distance)} m / ${format(time)} detik) × ${format(timeScale[timeUnit])} / ${format(lengthScale[lengthUnit])}`, arithmetic(`${metersPerSecond}*${timeScale[timeUnit]}/${lengthScale[lengthUnit]}`), value.outputUnit);
  }
  if (value.operation === 'geometry') {
    if (!['persegi panjang', 'segitiga', 'lingkaran'].includes(value.shape) || !['area', 'perimeter'].includes(value.target) || !value.dimensions) fail('Data bangun datar tidak valid.');
    const scale = value.unit ? lengthScale[value.unit] : 1;
    if (!scale) fail('Satuan panjang tidak valid.');
    const dims = {};
    for (const [name, dimension] of Object.entries(value.dimensions)) {
      if (Boolean(value.unit) !== Boolean(dimension.unit) || dimension.unit && !lengthScale[dimension.unit]) fail('Satuan dimensi tidak konsisten.');
      const amount = bounded(dimension.value);
      if (amount <= 0) fail('Dimensi bangun harus lebih besar dari nol.');
      dims[name] = arithmetic(`${amount}*${dimension.unit ? lengthScale[dimension.unit] : 1}/${scale}`);
    }
    const area = value.target === 'area';
    const unit = value.unit ? `${value.unit}${area ? '²' : ''}` : '';
    let formula, expression, numeric;
    if (value.shape === 'persegi panjang') {
      if (dims.length === undefined || dims.width === undefined) fail('Panjang dan lebar diperlukan.');
      formula = area ? 'Luas persegi panjang = panjang × lebar.' : 'Keliling persegi panjang = 2 × (panjang + lebar).';
      expression = area ? `${format(dims.length)} × ${format(dims.width)}` : `2 × (${format(dims.length)} + ${format(dims.width)})`;
      numeric = area ? `${dims.length}*${dims.width}` : `2*(${dims.length}+${dims.width})`;
    } else if (value.shape === 'segitiga') {
      if (area) {
        if (dims.base === undefined || dims.height === undefined) fail('Alas dan tinggi diperlukan.');
        formula = 'Luas segitiga = ½ × alas × tinggi.';
        expression = `½ × ${format(dims.base)} × ${format(dims.height)}`;
        numeric = `.5*${dims.base}*${dims.height}`;
      } else {
        if (['a', 'b', 'c'].some((key) => dims[key] === undefined) || dims.a + dims.b <= dims.c || dims.a + dims.c <= dims.b || dims.b + dims.c <= dims.a) fail('Ketiga panjang sisi tidak membentuk segitiga yang valid.');
        formula = 'Keliling segitiga = sisi a + sisi b + sisi c.';
        expression = `${format(dims.a)} + ${format(dims.b)} + ${format(dims.c)}`;
        numeric = `${dims.a}+${dims.b}+${dims.c}`;
      }
    } else {
      const pi = bounded(value.pi);
      if (pi < 3.1 || pi > 3.2 || dims.radius === undefined && dims.diameter === undefined) fail('Radius/diameter atau pi tidak valid.');
      if (dims.radius !== undefined && dims.diameter !== undefined && Math.abs(dims.radius * 2 - dims.diameter) > Math.max(1, dims.diameter) * 1e-10) fail('Radius dan diameter bertentangan: diameter harus dua kali radius.');
      const radius = dims.radius === undefined ? arithmetic(`${dims.diameter}/2`) : dims.radius;
      formula = `${area ? 'Luas lingkaran = π × radius².' : 'Keliling lingkaran = 2 × π × radius.'}\nGunakan ${value.piExpression || `π ≈ ${format(pi)}`}.`;
      expression = area ? `${format(pi)} × ${format(radius)}²` : `2 × ${format(pi)} × ${format(radius)}`;
      numeric = area ? `${pi}*${radius}^2` : `2*${pi}*${radius}`;
    }
    return result(formula + (unit ? ` Semua panjang disamakan ke ${value.unit}.` : ''), expression, arithmetic(numeric), unit);
  }
  fail('Hubungan matematikanya belum didukung. Sebutkan rumus atau hubungan antarangka.');
}

module.exports = { parseStoryMath, answerStoryMath };


function questionText(text) {
  const question = [...text.matchAll(/\b(?:berapa|hitung(?:lah)?|tentukan|cari(?:lah)?)\b/g)].at(-1);
  return question ? text.slice(question.index) : text;
}
