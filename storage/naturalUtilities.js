const { calculate } = require('./calculator');
const { createWeather, label } = require('./weather');
const { summarize, extractPdf, downloadPdf } = require('./documentSummary');
const { parseNumeric, answerNumeric } = require('./numericTools');
const { parseResearch, createResearchAssistant } = require('./researchAssistant');
const { parseIndonesianKnowledge } = require('./indonesianNlu');
const { sourceReading, uploadedSource } = require('./sourceReading');
const { parseStoryMath, answerStoryMath } = require('./storyMath');
const { refinementStyle } = require('./researchFollowup');


function replacementOf(text) {
  const clean = text.replace(/^eh[\s,]+/, '');
  const contrast = /^bukan\s+.+?\s*,?\s+(?:tapi|melainkan|maksudku|maksud saya|maksudnya)\s+(.+)$/.exec(clean);
  if (contrast) return contrast[1];
  const explicit = /^(?:maksudku|maksud saya|maksudnya|ralat(?:\s+kota(?:nya)?)?|(?:ganti|ubah)\s+kota(?:nya)?(?:\s+(?:jadi|ke))?)\s+(.+)$/.exec(clean);
  if (explicit) return explicit[1];
  const suffix = /^(.+?)\s+maksud(?:ku|nya)$/.exec(clean);
  if (suffix) return suffix[1];
  return clean !== text ? clean : null;
}

function parseUtility(request, previous, { hasSource = false } = {}) {
  if (typeof request !== 'string') return null;
  const raw = request.normalize('NFKC').trim().replace(/^\.(calc|cuaca|ocr|rangkum|baca)(?=\s|$)/i, (_match, command) => command.toLowerCase() === 'calc' ? 'hitung' : command.toLowerCase());
  if (raw.length > 120000) return { action: 'clarify', message: 'Materi maksimal 120.000 karakter. Kirim bagian yang lebih pendek.' };
  let text = raw.toLowerCase().replace(/[?!]+$/, '').trim();
  for (let i = 0; i < 6; i++) text = text.replace(/^(?:tolong|mohon|bantu|bisa(?:kah)?|boleh(?:kah)?|coba|vclass|bot|aku mau|saya mau|mau|ingin)\s+(?!apa\b)/, '');
  const replacement = replacementOf(text);
  let correctedWeather = false;
  if (previous?.topic === 'weather' && replacement !== null) {
    const target = replacement.replace(/^(?:di|kota(?:nya)?|jadi|ke)\s+/, '').replace(/\s+(?:aja|saja|ya|dong)$/, '');
    if (!target || /\b(?:jangan|bukan|hapus|tugas|praktikum|jadwal|matkul|hitung|dan|atau)\b/.test(target)
      || !/^[\p{L}\p{M} .,'’\-]{2,100}$/u.test(target)) {
      return { action: 'clarify', message: 'Koreksi kotanya atau waktunya? Contoh: "maksudku Bandung" atau "maksudku lusa". Belum ada lokasi/waktu yang diganti.', keepContext: true };
    }
    text = `cuaca ${target}`; correctedWeather = true;
  } else if (previous?.topic === 'weather' && /^bukan\b/.test(text)) {
    return { action: 'clarify', message: 'Sebut penggantinya, misalnya "bukan Jakarta, maksudku Bandung". Lokasi belum diganti.', keepContext: true };
  }
  if (/^(?:jangan|jgn|batal(?:kan)?|cancel|gausah|gakusah|(?:ga|gak|tidak|nggak)\s+usah)\b/.test(text)) return null;
  const research = parseResearch(raw, hasSource ? undefined : previous, { knowledge: false });
  if (research) return { action: 'research', request: research };
  if (/^hitung\s+dari\s+teks\s+(?:ini|itu)$/i.test(text)) return { action: 'source-solve' };
  const urlRequest = /^(baca|ringkas(?:kan)?|rangkum(?:kan)?)\s+(https?:\/\/\S+)$/i.exec(raw);
  if (urlRequest) return { action: 'source', url: urlRequest[2], mode: /^baca/i.test(urlRequest[1]) ? 'read' : 'summary' };
  if (hasSource && /^(?:(?:bantu|kerjakan|selesaikan|jawab|hitung)\s+)(?:soal|cerita|ini|itu)/i.test(text)) return { action: 'source', hasSource: true, mode: 'math-preview' };
  if (/^(?:ocr|baca(?:kan)?(?:\s+teks)?|salin\s+teks)(?:\s+(?:dari|foto|gambar|pdf|dokumen|materi|ini|itu))*$/i.test(text)) return { action: 'source', hasSource, mode: 'read' };
  const question = /^(?:(?:menurut|berdasarkan|dari)\s+(?:materi|dokumen|pdf|foto|teks|artikel|sumber)(?:\s+(?:ini|itu))?|tanya\s+sumber)\s*[:,]?\s+(.+)$/i.exec(raw);
  if (question && (hasSource || previous?.sourceRef)) return { action: 'source', hasSource, mode: 'question', question: question[1] };
  if (!hasSource && previous?.sourceRef && /^(?:apa|apakah|bagaimana|kenapa|mengapa|jelaskan)\b/i.test(text)
    && !/\b(?:tugas|praktikum|jadwal|pj|deadline|tenggat)\b/i.test(text)) return { action: 'source', mode: 'question', question: raw };
  const story = parseStoryMath(raw);
  if (story) return { action: 'story-math', story };
  if (previous?.topic === 'summary-extract' && /^(?:(?:yang|buat|bikin|jadi|jadikan|ringkas(?:kan)?|rangkum(?:kan)?)\s+)*(?:lebih\s+singkat|lebih\s+pendek|singkat(?:\s+lagi)?|[1-7]\s+poin)(?:\s+(?:aja|saja|dong|ya))?[.!]*$/.test(text)) {
    const requested = /\b([1-7])\s+poin\b/.exec(text);
    const count = requested ? Number(requested[1]) : Math.max(1, Math.min(3, previous.excerpts.length - 1));
    if (count > previous.excerpts.length) return { action: 'clarify', message: 'Untuk menambah isi, balas materi aslinya lagi. Aku hanya menyimpan kutipan terpilih sementara, bukan seluruh dokumen.', keepContext: true };
    return { action: 'shorten-summary', count };
  }
  const summary = /^(?:rangkum(?:kan)?|ringkas(?:kan)?|buat(?:kan)?\s+ringkasan|ambil\s+poin\s+penting|apa\s+poin\s+penting)\b/.test(text);
  if (summary) {
    if (/\b(?:tugas|praktikum|jadwal)\b/.test(text) && !/\b(?:materi|pdf|teks|pesan|dokumen|foto|ini|itu)\b|:/.test(text)) return null;
    const colon = raw.indexOf(':');
    const count = /\b([1-7])\s+poin\b/.exec(text.slice(0, colon < 0 ? text.length : colon));
    return { action: 'summarize', text: colon >= 0 ? raw.slice(colon + 1).trim() : '', count: count ? Number(count[1]) : 5 };
  }
  if (/\b(?:tugas|praktikum|jadwal|deadline|matkul|pengumuman|pj)\b/.test(text)) return null;
  if (/^(?:materi|teks|dokumen|artikel|foto|gambar|pelajaran)\b/.test(text)) return null;
  const numeric = parseNumeric(text);
  if (numeric) return { action: 'numeric', numeric };
  const mathStart = /^(?:hitung(?:kan)?|kalkulasi(?:kan)?|kalkulator|(?:berapa|apa)\s+hasil(?:nya)?(?:\s+dari)?|berapa(?=\s+[\d(]))\s*/;
  let expression = text.replace(mathStart, '').replace(/\s*(?:=\s*\??|berapa|dong|ya|nih)?[?!]*$/, '').trim();
  if (raw.length > 2000) return { action: 'clarify', message: 'Pertanyaan maksimal 2000 karakter; untuk materi gunakan rangkum: <teks>.' };
  const arithmetic = /^[\d(][\d\s.,()+*/^%×÷x\-]*(?:\b(?:persen|dari|ribu|rb|juta|jt|tambah|kurang|kali|bagi|pangkat)\b[\d\s.,()+*/^%×÷x\-]*)*$/i.test(expression);
  const math = mathStart.test(text) || arithmetic;
  const weatherWord = /\b(?:cuaca(?:nya)?|hujan|suhu|prakiraan)\b/.test(text);
  const weatherContinuation = previous?.topic === 'weather' && /^(?:(?:kalau|kalo|untuk|bagaimana dengan|gimana kalau|terus)\s+)?(?:besok|lusa|hari ini|sekarang)(?:\s+(?:gimana|bagaimana))?[?!.]*$/.test(text);
  const cityContinuation = previous?.topic === 'weather' && /^(?:kalau|kalo)\s+(?:di\s+)?[\p{L}\p{M} .,'’\-]{2,80}$/u.test(text);
  if (weatherWord && mathStart.test(text)) return { action: 'clarify', message: 'Sebut satu permintaan dahulu: cuaca atau perhitungan?' };
  if (weatherWord || weatherContinuation || cityContinuation) {
    if (/\b(?:atau|dan)\b/.test(text)) return { action: 'clarify', message: 'Pilih satu kota dan satu waktu untuk cuaca.' };
    const days = [...new Set((text.match(/\b(?:besok|lusa|hari ini|sekarang)\b/g) || []).map((s) => s === 'besok' ? 1 : s === 'lusa' ? 2 : 0))];
    if (days.length > 1 || /\b(?:kemarin|minggu|tanggal|pagi|siang|sore|malam|jam)\b/.test(text)) return { action: 'clarify', message: 'Cuaca mendukung kondisi sekarang atau prakiraan harian besok/lusa; belum per jam atau tanggal bebas.', keepContext: correctedWeather };
    const city = text.replace(/\b(?:cek|lihat|bagaimana|gimana|kalau|kalo|untuk|dengan|cuaca(?:nya)?|prakiraan|hujan|suhu|di|hari ini|sekarang|besok|lusa|apakah|apa|lagi|akan|bakal|nggak|gak|ga|tidak|ya|dong|berapa|derajat)\b/g, ' ').replace(/[?!.]+$/, '').replace(/\s+/g, ' ').trim();
    return { action: 'weather', city: /^(?:sana|situ|sini|di sini|di sana)$/.test(city) ? '' : city, day: days[0] ?? ((correctedWeather || cityContinuation) ? previous?.day ?? 0 : weatherWord ? 0 : previous?.day ?? 0) };
  }
  if (previous?.topic === 'weather' && (previous.choices?.length || previous.pendingCity)) {
    if (/^[1-5][.!?]?$/.test(text) && previous.choices?.length) return { action: 'weather-choice', index: Number(text[0]) - 1 };
    if (/^[\p{L}\p{M} .,'’\-]{2,80}$/u.test(text) && !/\b(?:siapa|kenapa|apa|hapus|buat|tambah|selesai|batal|dan|atau|halo|hai|selamat|bagaimana|gimana|bisa|tolong|mohon|hitung|rangkum|ringkas)\b/.test(text)) return { action: 'weather', city: text, day: previous.day ?? 0 };
  }
  if (/^(?:hasil(?:nya)?(?:\s+tadi)?|yang\s+tadi)\s+(?:dibagi|bagi|dikali|kali|ditambah|tambah|dikurangi|kurang|[+*/^-])/.test(text)) {
    if (previous?.topic !== 'calculator' || !Number.isFinite(previous.value)) return { action: 'clarify', message: 'Belum ada hasil hitung yang bisa kupakai. Tulis perhitungan lengkapnya dahulu.' };
    expression = text.replace(/^(?:hasil(?:nya)?(?:\s+tadi)?|yang\s+tadi)\s+/, `${previous.value} `);
    return { action: 'calculate', expression };
  }
  if (previous?.topic === 'calculator' && replacement !== null) {
    if (/^bukan\b/.test(text) && !/[+*/^%-]|\b(?:kali|bagi|tambah|kurang|pangkat)\b/.test(replacement)) return { action: 'clarify', message: 'Tulis ulang perhitungan lengkapnya agar aku tidak mengganti angka yang salah.' };
    return { action: 'calculate', expression: replacement.replace(mathStart, '') };
  }
  if (math) return { action: 'calculate', expression };
  if (!hasSource && refinementStyle(raw)) return { action: 'clarify', message: 'Balas penjelasan yang ingin disederhanakan atau dipersingkat dahulu, supaya topiknya tidak tertukar.' };
  const knowledge = !hasSource ? parseIndonesianKnowledge(raw) : null;
  if (knowledge) return { action: 'research', request: knowledge };
  return null;
}

function createUtilityTools({ clock = Date.now, weather = createWeather({ clock }), downloadDocument = downloadPdf,
  research = createResearchAssistant({ clock }), sources = sourceReading } = {}) {
  let busy = 0;
  function summaryAnswer(pages, count) {
    const result = summarize(pages, count);
    return { text: result.text, context: { topic: 'summary-extract', excerpts: result.selected } };
  }
  async function answer(intent, ctx, previous) {
    if (intent.action === 'research') return research.answer(ctx.socket || null, ctx, intent.request, previous);
    if (intent.action === 'story-math') {
      const result = answerStoryMath(intent.story);
      return { text: result.text, context: !result.error && Number.isFinite(result.value) ? { topic: 'calculator', value: result.value } : undefined };
    }
    if (intent.action === 'source' || intent.action === 'source-solve') {
      try {
        if (intent.action === 'source-solve') {
          const source = sources.previous(ctx.socket || null, ctx, previous?.sourceRef);
          if (!source) return { text: 'Balas sumber aslinya lagi; konteks sumber tidak tersedia.' };
          const story = parseStoryMath(source.pages.map((page) => page.text).join('\n'));
          if (!story) return { text: 'Hubungan matematika pada teks ini belum dapat dipastikan secara otomatis. Tulis ulang apa yang diketahui dan yang ditanyakan; aku tidak menjumlahkan semua angka sembarangan.', context: previous };
          return { text: answerStoryMath(story).text + sources.describe(source), context: previous };
        }
        return await sources.answer(ctx.socket || null, ctx, intent, previous);
      } catch (error) { return { text: /sumber|Sumber|teks|Teks|PDF|OCR|gambar|foto|halaman|Halaman|materi|Materi|Batas|Ukuran|Metadata|Unduhan|Preview/.test(error.message) ? error.message : 'Sumber belum berhasil dibaca. Tidak ada isi yang ditebak.', context: previous }; }
    }
    if (intent.action === 'clarify') return { text: intent.message, context: intent.keepContext ? previous : undefined };
    if (intent.action === 'numeric') {
      const result = answerNumeric(intent.numeric);
      return { text: result.text, context: !result.error && ['mean', 'weighted', 'relative'].includes(result.type) ? { topic: 'calculator', value: result.value } : undefined };
    }
    if (intent.action === 'calculate') {
      try {
        const result = calculate(intent.expression);
        const notes = [];
        if (/\b\d{1,3}(?:\.\d{3})+\b/.test(intent.expression)) notes.push('Titik tiga digit dibaca sebagai pemisah ribuan.');
        if (/[+-]\s*\d+(?:[.,]\d+)?\s*(?:%|persen)/.test(intent.expression)) notes.push('Persen dibagi 100, bukan kenaikan relatif otomatis.');
        return { text: `Hasil: *${result.text}*\n${result.expression.replace(/\*/g, '×')}` + (notes.length ? `\n\n${notes.join(' ')}` : ''), context: { topic: 'calculator', value: result.value } };
      } catch (error) { return { text: `*Perhitungan tidak valid*\n\n${error.message}\nContoh: hitung 12,5 persen dari 840 ribu.` }; }
    }
    if (intent.action === 'shorten-summary') {
      if (previous?.topic !== 'summary-extract' || !Array.isArray(previous.excerpts)) return { text: 'Balas materi aslinya dahulu agar ada sumber yang bisa diringkas.' };
      const result = summaryAnswer(previous.excerpts.map((s) => ({ text: s.text, number: s.page })), intent.count);
      result.text = result.text.replace('*Ringkasan ekstraktif*', '*Ringkasan ekstraktif · dipersingkat*');
      if (previous.sourceRef) result.context.sourceRef = previous.sourceRef;
      return result;
    }
    if (busy >= 2) return { text: 'Dua permintaan cuaca/dokumen sedang diproses. Coba lagi setelah selesai.', context: previous };
    busy++;
    try {
      if (intent.action === 'weather' || intent.action === 'weather-choice') {
        const day = intent.day ?? previous?.day ?? 0;
        let place = previous?.place;
        if (intent.action === 'weather-choice') {
          place = previous?.choices?.[intent.index];
          if (!place) return { text: 'Nomor lokasi tidak tersedia. Pilih nomor yang ditampilkan.', context: previous };
        } else if (intent.city) {
          const choices = await weather.find(intent.city);
          if (!choices.length) return { text: 'Lokasi tidak ditemukan. Sebut kota beserta provinsi/negara, misalnya Bandung, Indonesia.', context: { topic: 'weather', day, pendingCity: true } };
          if (choices.length > 1) return { text: '*Pilih lokasi cuaca*\n\n' + choices.map((p, i) => `${i + 1}. ${label(p)}`).join('\n')
            + '\n\nBalas nomor melalui mention bot atau balas pesan ini. Aku tidak menebak kota yang dimaksud.', context: { topic: 'weather', choices, day } };
          place = choices[0];
        }
        if (!place && previous?.choices?.length && !intent.city) return {
          text: '*Pilih lokasi dahulu*\n\n' + previous.choices.map((p, i) => `${i + 1}. ${label(p)}`).join('\n') + '\n\nBalas nomor lokasinya.',
          context: { topic: 'weather', choices: previous.choices, day }
        };
        if (!place) return { text: 'Cuaca untuk kota mana? Balas nama kota melalui mention bot atau balas pesan ini.', context: { topic: 'weather', day, pendingCity: true } };
        return { text: await weather.forecast(place, day), context: { topic: 'weather', place, day } };
      }
      if (intent.action === 'summarize') {
        const source = uploadedSource(ctx);
        if (intent.text) {
          const result = summaryAnswer(intent.text, intent.count);
          if (ctx.from && ctx.sender) result.context.sourceRef = sources.remember(ctx.socket || null, ctx, { title: 'Teks yang kamu berikan', pages: [{ number: 1, text: intent.text }], scope: 'teks yang sengaja diminta untuk dirangkum' });
          return result;
        }
        if (source.imageMessage || source.viewOnceMessage || source.viewOnceMessageV2) {
          return await sources.answer(ctx.socket || null, ctx, { hasSource: true, mode: 'summary', count: intent.count }, previous);
        }
        if (source.documentMessage) {
          const pages = await extractPdf(await downloadDocument(source.documentMessage));
          const result = summaryAnswer(pages, intent.count);
          if (ctx.from && ctx.sender) result.context.sourceRef = sources.remember(ctx.socket || null, ctx, { title: 'PDF yang kamu pilih', pages, scope: 'teks PDF dan OCR pada halaman scan jika ada' });
          return result;
        }
        if (previous?.sourceRef) return await sources.answer(ctx.socket || null, ctx, { mode: 'summary', count: intent.count }, previous);
        const text = source.conversation || source.extendedTextMessage?.text;
        if (!text) return { text: 'Balas pesan teks/PDF/foto yang ingin dirangkum, atau tulis rangkum: <materi>.' };
        const result = summaryAnswer(text, intent.count);
        if (ctx.from && ctx.sender) result.context.sourceRef = sources.remember(ctx.socket || null, ctx, { title: 'Pesan yang kamu pilih', pages: [{ number: 1, text }], scope: 'teks pesan terpilih' });
        return result;
      }
      throw new Error('Tool tidak dikenal.');
    } catch (error) {
      const safe = intent.action === 'summarize' && /PDF|materi|Materi|Teks|teks|kalimat|Kalimat|Unduhan|Ukuran|Metadata|paragraf|ukuran|OCR|foto|gambar|Tesseract/.test(error.message);
      return { text: safe ? error.message : 'Data belum berhasil diperoleh atau diproses. Tidak ada jawaban yang ditebak. Coba lagi nanti.' };
    } finally { busy--; }
  }
  return { answer };
}

module.exports = { parseUtility, createUtilityTools };
