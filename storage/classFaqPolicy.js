function questionKey(value) {
  return String(value).normalize('NFKC').toLowerCase().trim().replace(/[?!.,]+$/, '').replace(/\s+/g, ' ').trim();
}
function requireFaqQuestion(value) {
  if (typeof value !== 'string' || value.trim().length < 3 || value.length > 240 || /[\u0000-\u001f]/.test(value)) throw new Error('Pertanyaan FAQ harus 3 sampai 240 karakter tanpa baris/kontrol tersembunyi.');
  const key = questionKey(value);
  if (/^(?:batal(?:kan)?|cancel|jangan|jgn|gausah|gakusah|halo|hai|hello|hey|hei|assalamualaikum|menu|start|help|bantuan)\b/.test(key)) throw new Error('Pertanyaan itu memakai intent sistem yang tidak boleh diganti FAQ kelas.');
  if (/\b(?:nama (?:saya|aku)|namaku|siapa (?:saya|aku)|(?:nilai|nim|npm|umur|alamat)(?:ku| (?:saya|aku))|(?:saya|aku) (?:admin|pj|owner)|(?:hak akses|izin|peran)(?:ku| (?:saya|aku)))\b/.test(key)) throw new Error('Pertanyaan itu memerlukan data pribadi/izin pengirim, bukan FAQ bersama kelas.');
  const live = /\b[tp]\d+\b|\b(?:hari ini|besok|lusa|minggu ini|minggu depan|sekarang)\b/.test(key)
    || /^(?:siapa|daftar|lihat|cek).*\bpj\b|^(?:deadline|tenggat|link pengumpulan|jam praktikum)\b/.test(key)
    || /^(?:apa|ada|berapa|lihat|cek|tampilkan|cari|kapan|jam berapa).*\b(?:tugas|praktikum|jadwal|deadline|tenggat|pj)\b/.test(key) && !/^apa (?:itu|aturan|ketentuan)\b/.test(key);
  if (live) throw new Error('Pertanyaan itu memakai data aktual. FAQ tidak boleh mengganti tugas/jadwal/PJ atau data waktu nyata.');
  return key;
}
module.exports = { questionKey, requireFaqQuestion };
