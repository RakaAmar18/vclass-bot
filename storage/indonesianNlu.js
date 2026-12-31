const ACADEMIC_GUARD = /\b(?:tugas|tgs|praktikum|praktik|praktek|jadwal|deadline|tenggat|dedlen|dedline|matkul|mata\s+kuliah|pj|penanggung\s+jawab|pengumuman|rekap|arsip|onlypj|onlyadmin|akses|grup\s+ini|kelas\s+ini|agenda|catatan|target\s+belajar|materi\s+kelas|folder\s+materi|evaluasi|poin\s+penting|ringkas(?:an|kan)?|rangkum(?:an|kan)?|pesan\s+ini|teks\s+ini|dokumen\s+ini|foto\s+ini|pdf\s+ini|hasil\s+dari|hasilnya)\b|\b[tp]\s*[-#]?\s*[1-9]\d*\b/i;
const SENSITIVE_GUARD = /(?:https?:\/\/|mailto:|www\.|\b\S+@\S+\.\S+|\b08\d{7,13}\b|\b628\d{7,13}\b|\b(?:password|passwd|secret|token|api[_-]?key|kunci\s+api|rahasia|nik|nim|npm)\b)/i;
const CALC_GUARD = /\b(?:kalkulator|perhitungan|hitung(?:lah|kan)?|rumus\s+hitung)\b|[\d\s]+[+*/^=-][\d\s]+/i;
const WEATHER_GUARD = /\b(?:cuaca(?:nya)?|prakiraan|hujan|mendung|suhu)\b/i;

function normalizeColloquial(input) {
  if (typeof input !== 'string') return '';
  return input.normalize('NFKC').trim()
    .replace(/\b(?:yg)\b/gi, 'yang')
    .replace(/\b(?:gk|ga|gak|ngga|nggak|kagak|tak)\b/gi, 'tidak')
    .replace(/\b(?:dmn|dimana|di\s+mn)\b/gi, 'di mana')
    .replace(/\b(?:kmn|kemana|ke\s+mn)\b/gi, 'ke mana')
    .replace(/\b(?:gmn|gmna|gimana|bgmn|bagaimana)\b/gi, 'bagaimana')
    .replace(/\b(?:knp|knpa|kenapa|mengapa)\b/gi, 'kenapa')
    .replace(/\b(?:kpn|kapan)\b/gi, 'kapan')
    .replace(/\b(?:brp|brpa|berapa)\b/gi, 'berapa')
    .replace(/\b(?:bljr|bljar)\b/gi, 'belajar')
    .replace(/\b(?:jlsin|jelasin|jelaskan|terangkan|jabarkan)\b/gi, 'jelaskan')
    .replace(/\b(?:kasih\s+tau|kasi\s+tau|kasitau|beritahu|beri\s+tahu|spill|infoin|infokan)\b/gi, 'info')
    .replace(/\b(?:rekom|rekomen|rekomendasiin|rekomendasikan|saranin|sarankan)\b/gi, 'rekomendasi')
    .replace(/\b(?:bedanya|perbedaan|beda)\b/gi, 'perbedaan')
    .replace(/\b(?:persamaannya|persamaan)\b/gi, 'persamaan')
    .replace(/\b(?:artinya|arti|maksudnya|maksud|pengertiannya|pengertian|definisinya|definisi)\b/gi, 'pengertian')
    .replace(/\b(?:fungsi|fungsinya|kegunaan|kegunaannya|manfaat|manfaatnya)\b/gi, 'manfaat')
    .replace(/\b(?:kelebihan|keunggulan)\b/gi, 'kelebihan')
    .replace(/\b(?:kekurangan|kelemahan)\b/gi, 'kekurangan')
    .replace(/\b(?:utk|buat)\b/gi, 'untuk')
    .replace(/\b(?:dgn|dg|ama|sama)\b/gi, 'dengan')
    .replace(/\b(?:dr|dri)\b/gi, 'dari')
    .replace(/\b(?:pd|pda)\b/gi, 'pada')
    .replace(/\b(?:dlm)\b/gi, 'dalam')
    .replace(/\b(?:spt|kyk|kayak)\b/gi, 'seperti')
    .replace(/\b(?:krn|karna)\b/gi, 'karena')
    .replace(/\b(?:tp|tpi)\b/gi, 'tapi')
    .replace(/\b(?:kl|klo|kalau|kalo)\b/gi, 'kalau')
    .replace(/\b(?:cm|cma|cuman)\b/gi, 'cuma')
    .replace(/\b(?:bgt|banget)\b/gi, 'sekali')
    .replace(/\s+/g, ' ').trim();
}

function stripPolite(input) {
  let text = input.replace(/[?!.]+$/, '').trim();
  for (let i = 0; i < 6; i++) {
    text = text.replace(/^(?:(?:halo|hai|hi|hei|permisi|punten|kak|min|bang|bro|sis|gan|bot|vclass|tolong|mohon|bantu|bisa(?:kah)?|boleh(?:kah)?|coba|aku\s+mau|saya\s+mau|mau|ingin|pengen|nanya|tanya|mau\s+nanya|mau\s+tanya)\s+)+/i, '');
  }
  return text.replace(/\s+(?:dong|ya|yah|deh|sih|nih|pliis|please|plis|makasih|terima\s+kasih)$/i, '').trim();
}

function comparisonTopic(topic) {
  // Expand slang only between operands; an acronym/name such as SM Entertainment stays intact.
  const connector = /\s+(?:dan|dengan|versus|vs\.?)\s+/i;
  return topic.replace(connector.test(topic) ? connector : /\s+(?:sm|sama)\s+/i, ' dan ');
}

function parseIndonesianKnowledge(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.normalize('NFKC').trim();
  if (trimmed.length < 4 || trimmed.length > 300 || /\n/.test(trimmed)) return null;
  if (ACADEMIC_GUARD.test(trimmed) || SENSITIVE_GUARD.test(trimmed) || CALC_GUARD.test(trimmed) || WEATHER_GUARD.test(trimmed)) return null;
  if (/^(?:jangan|jgn|batal(?:kan)?|cancel|gausah|gakusah|(?:ga|gak|tidak|nggak)\s+usah)\b/i.test(trimmed)) return null;
  if (/^(?:aku|saya|gue|gua|gw|kamu|kau|anda|lu|lo|loe|ente|kita|mereka)\s+(?:sedang|lagi)\b/i.test(trimmed)) return null;

  const norm = stripPolite(normalizeColloquial(trimmed));
  if (!norm || ACADEMIC_GUARD.test(norm) || CALC_GUARD.test(norm) || WEATHER_GUARD.test(norm)) return null;

  // Places must precede the generic "info ..." concept form.
  const place = /^(?:(?:rekomendasi|info|daftar|tempat|lokasi)\s+)?((?:cafe|kafe|coffee\s*shop|warkop|restoran|resto|rumah\s+makan|tempat\s+makan|tempat\s+nongkrong|tempat\s+belajar|kuliner|jajanan|perpustakaan|perpus|toko\s+buku|fotokopi|percetakan|coworking(?:\s+space)?|stasiun|halte|terminal|bandara|kampus|universitas|sekolah|hotel|penginapan|kos|kost|apotek|klinik|rumah\s+sakit|puskesmas|atm|bank|masjid|gereja|minimarket|supermarket|mall|bengkel|laundry|wisata|taman|museum|bioskop)\b[\p{L}\p{N}\s.,'’\-]{2,160})$/iu.exec(norm);
  if (place) {
    const topic = place[1].trim();
    return { kind: 'web-search', query: topic, topic, responseType: 'place', synthesize: true };
  }

  // Unwrap "jelasin bedanya ..." without leaving the comparison instruction in the subject.
  const request = norm
    .replace(/^(?:jelaskan(?:\s+tentang)?|info(?:\s+tentang)?)\s+(?=(?:apa|pengertian|perbedaan|persamaan|cara|bagaimana|kenapa)\b)/i, '')
    .replace(/^apa(?:\s+sih)?\s+(?=(?:perbedaan|persamaan)\b)/i, '');
  const concept = /^((?:apa(?:\s+itu|\s+yang\s+dimaksud(?:\s+dengan)?|\s+sih)?|jelaskan(?:\s+tentang)?|info(?:\s+tentang)?|pengertian(?:\s+dari)?|perbedaan(?:\s+antara)?|persamaan(?:\s+antara)?|manfaat(?:\s+dari)?|kelebihan(?:\s+dan\s+kekurangan)?|kekurangan|sejarah(?:\s+dari)?|contoh(?:\s+dari)?|cara(?:\s+(?:kerja|membuat|menggunakan|mengatasi|belajar))?|kenapa|bagaimana(?:\s+cara(?:\s+(?:kerja|membuat|menggunakan|mengatasi|belajar))?|\s+proses)?|kapan\s+terjadinya|siapa(?:\s+penemu|\s+pendiri|\s+tokoh|\s+presiden|\s+menteri|\s+rektor|\s+itu)?|di\s+mana\s+(?:letak|lokasi|tempat))\s+)([\p{L}\p{N}][\p{L}\p{N}\s.,'’"()\-+/]{1,200})$/iu.exec(request);
  if (concept) {
    const prefix = concept[1].trim();
    let topic = concept[2].replace(/\b(?:itu\s+apa|apa\s+ya|apaan\s+sih)\b/gi, '').trim();
    if (topic.length >= 2 && !/^(?:kamu|kau|anda|lu|lo|bot|vclass|saya|aku|ini|itu)$/i.test(topic)) {
      const responseType = /^(?:apa|pengertian)\b/i.test(prefix) ? 'definition'
        : /^(?:perbedaan|persamaan)\b/i.test(prefix) ? 'comparison'
          : /^(?:cara|bagaimana)\b/i.test(prefix) ? 'howto' : /^di\s+mana\b/i.test(prefix) ? 'place' : 'explanation';
      if (responseType === 'comparison') topic = comparisonTopic(topic);
      const query = responseType === 'definition' ? `${topic} pengertian`
        : responseType === 'comparison' ? `${/^persamaan\b/i.test(prefix) ? 'persamaan' : 'perbedaan'} ${topic}`
          : responseType === 'howto' ? `${topic} ${prefix}`
            : /^(?:jelaskan|info)\b/i.test(prefix) ? topic : `${prefix} ${topic}`;
      return { kind: 'web-search', query, topic, responseType, synthesize: true };
    }
  }

  // Suffix questions retain the same subject/query contract as prefix questions.
  const suffix = /^([\p{L}\p{N}][\p{L}\p{N}\s.,'’"()\-+/]{1,140}?)\s+(itu\s+apa(?:\s+ya|\s+sih)?|apa\s+itu|pengertian\s+apa|artinya\s+apa|perbedaan\s+apa|di\s+mana(?:\s+ya)?|letaknya\s+di\s+mana)$/iu.exec(norm);
  if (suffix) {
    let topic = suffix[1].trim();
    if (topic.length >= 2 && !/^(?:kamu|kau|anda|lu|lo|bot|vclass|saya|aku|ini|itu)$/i.test(topic)) {
      const responseType = /(?:di\s+mana)/i.test(suffix[2]) ? 'place' : /^perbedaan\b/i.test(suffix[2]) ? 'comparison' : 'definition';
      if (responseType === 'comparison') topic = comparisonTopic(topic);
      const query = responseType === 'definition' ? `${topic} pengertian` : responseType === 'comparison' ? `perbedaan ${topic}` : topic;
      return { kind: 'web-search', query, topic, responseType, synthesize: true };
    }
  }

  // 4. General "<kata benda/topik> di/dekat/sekitar <nama tempat>" (at least 3 words, no personal pronouns)
  const located = /^([\p{L}\p{N}][\p{L}\p{N}\s]{2,80}\s+(?:di|dekat|sekitar|daerah|kawasan|area|wilayah)\s+[\p{L}\p{N}][\p{L}\p{N}\s]{2,80})$/iu.exec(norm);
  if (located && !/\b(?:aku|saya|gue|kamu|kau|grup|kelas|wa|whatsapp|chat|bot)\b/i.test(located[1])) {
    return { kind: 'web-search', query: located[1].trim(), topic: located[1].trim(), responseType: 'place', synthesize: true };
  }

  return null;
}

module.exports = { normalizeColloquial, stripPolite, parseIndonesianKnowledge };
