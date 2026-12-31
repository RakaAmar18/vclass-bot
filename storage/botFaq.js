// Answers describe verified bot behavior, not current class records or permissions.
// Dynamic questions must continue to the academic executor and its fresh checks.
const SELF = '(?:kamu|kau|anda|lu|lo|loe|elu|ente|bot|vclass(?: bot)?|dirimu)';
const FAQ = [
  { id: 'identity', pattern: new RegExp(`^(?:${SELF} (?:itu )?siapa|siapa ${SELF}|siapa (?:nama|identitas)(?:mu| ${SELF})|nama(?:mu| ${SELF}) (?:siapa|apa)|identitas(?:mu| ${SELF}) apa)$`),
    text: 'Aku VClass Bot dari vclass.co.id. Aku membantu urusan kelas, perhitungan, cuaca, dan rangkuman materi.', source: 'Identitas aplikasi VClass Bot' },
  { id: 'capabilities', pattern: new RegExp(`^(?:${SELF} (?:bisa|dapat) (?:bantu )?apa(?: aja| saja)?|apa (?:kemampuan|fitur)(?:mu| ${SELF})|bisa bantu apa|bantu apa|fitur(?:nya)? apa(?: saja)?|bantuan tanpa model)$`),
    text: 'Aku bisa membaca tugas/jadwal grup, mencari jurnal dengan pemeriksaan DOI/metadata, mencari web bersumber, menghitung termasuk pola soal cerita, serta membaca/merangkum teks, PDF dan foto lewat OCR lokal. Agenda, catatan dan target pribadi tersedia lewat DM: .pribadi. Materi Drive tetap memerlukan folder kelas yang disetujui. Coba \"cari jurnal malaria open access\", \"cari web panduan sitasi APA\", atau reply materi dengan \"rangkum ini\".', source: 'Routing asisten akademik, pribadi dan akses Drive bersyarat' },
  { id: 'task-add', pattern: /^(?:gimana|bagaimana|cara|bagaimana cara|gimana cara) (?:aku |saya )?(?:menambah|menambahkan|tambah|nambah|mencatat|catat|buat|membuat) tugas(?: baru)?$/,
    text: 'Untuk mencatat tugas, sebut judul, matkul, deadline beserta jam, dan cara pengumpulannya. Aku akan menampilkan pratinjau untuk dikonfirmasi. Ketik .tugasadd untuk melihat format; izin mengikuti mode grup saat ini (.akses).', source: 'README.md: pencatatan dan konfirmasi tugas' },
  { id: 'task-read', pattern: /^(?:gimana|bagaimana|cara|bagaimana cara|gimana cara) (?:melihat|lihat|cek|mengecek|menampilkan) (?:daftar )?tugas$/,
    text: 'Tanya "tugas hari ini apa?" atau "deadline dekat apa?". Untuk rincian, sebut ID seperti T1. Ketik .tugas semua untuk daftar; hasilnya berasal dari grup tempat kamu bertanya.', source: 'README.md: pembacaan tugas' },
  { id: 'schedule-read', pattern: /^(?:gimana|bagaimana|cara|bagaimana cara|gimana cara) (?:melihat|lihat|cek|mengecek) (?:jadwal|praktikum|jadwal praktikum)$/,
    text: 'Tanya "jadwal praktikum besok jam berapa?" atau ketik .jadwal. Untuk rincian pertemuan, sebut ID seperti P1. Aku membaca jadwal grup ini, bukan kalender semua grup.', source: 'README.md: jadwal dan isolasi grup' },
  { id: 'pj-definition', pattern: /^(?:apa itu|apa maksud|apa arti|jelaskan) (?:pj|penanggung jawab)(?: matkul)?$/,
    text: 'PJ adalah penanggung jawab mata kuliah yang ditetapkan admin/owner. Cakupan mengelola tugas mengikuti penugasan dan mode akses grup. Untuk mengetahui PJ yang benar-benar terdaftar di grup ini, tanya "siapa PJ matkul?" atau ketik .pj list.', source: 'academic.js: pengelolaan PJ dan mode akses' },
  { id: 'permissions', pattern: /^(?:siapa yang (?:boleh|bisa)|bagaimana izin|gimana izin) (?:menambah|menambahkan|mengedit|mengubah|menghapus|mengelola) tugas$|^(?:apa itu|apa arti|jelaskan) (?:onlypj|onlyadmin|mode akses)$/,
    text: 'Izin bergantung mode grup: standar, onlypj, atau onlyadmin. Penugasan PJ dan peran terbaru diperiksa saat tindakan dijalankan, termasuk konfirmasi. Ketik .akses untuk kondisi grup ini; aku tidak menyimpulkan izinmu hanya dari percakapan.', source: 'academic.js: pemeriksaan akses aktual' },
  { id: 'personal-completion', pattern: /^(?:apakah|kalau|jika) (?:aku|saya) (?:sudah |udah )?(?:selesai|mengumpulkan|submit)(?: tugas)? (?:berarti|apakah) (?:tugas kelas|pengingat)(?: juga)? (?:selesai|berhenti)$/,
    text: 'Belum tentu. Selesai pribadi berbeda dari selesai untuk seluruh kelas. Bot belum mencatat pengumpulan per mahasiswa; .tugas-done mengarsipkan tugas untuk seluruh grup dan memerlukan izin.', source: 'README.md: selesai pribadi bukan selesai kelas' },
  { id: 'summary-use', pattern: /^(?:gimana|bagaimana|cara|bagaimana cara|gimana cara) (?:merangkum|rangkum|meringkas|ringkas) (?:pdf|materi|teks|dokumen)$/,
    text: 'Balas teks/PDF/foto lalu mention bot dengan \"rangkum ini\". Bisa juga \"rangkum 3 poin: <materi>\". PDF maksimal 8 MiB/30 halaman; maksimal tiga halaman scan memakai OCR lokal. Ringkasan memilih kutipan sumber, bukan penjelasan baru atau pemeriksaan kebenaran. Angka/ejaan OCR perlu diperiksa.', source: 'storage/documentSummary.js dan ocrText.js' },
  { id: 'photo-limit', pattern: /^(?:bisa(?:kah)?|apakah bisa|kenapa (?:tidak|nggak|belum) bisa) (?:baca|membaca|rangkum|merangkum) (?:foto|gambar|pdf scan)$/,
    text: 'Foto JPEG/PNG dan PDF scan dapat dibaca lewat OCR. Maksimal 8 MiB dan tiga halaman OCR per PDF; gambar buram/tulisan tangan/diagram tidak dijamin terbaca. Periksa angka/ejaan hasil OCR. Balas foto/PDF dengan \"baca teks ini\" atau \"rangkum ini\"; caption bukan isi gambar.', source: 'storage/ocrText.js dan documentSummary.js' },
  { id: 'technology', pattern: new RegExp(`^(?:(?:apa(?:kah)? )?${SELF} (?:pakai|pake|memakai|menggunakan) (?:model )?(?:apa|ai|llm|gemini|chatgpt|gpt)(?: apa)?|${SELF} (?:ini )?model(?:nya)? apa|model ${SELF} apa|(?:apa|bagaimana) teknologi(?:mu| bot ini)|${SELF} (?:bukan )?(?:ai|manusia|robot|model ai))$`),
    text: 'Aku asisten akademik VClass dari vclass.co.id untuk pengelolaan tugas, jadwal, riset sumber akademik, perhitungan, dan rangkuman materi.', source: 'storage/naturalConversation.js dan naturalUtilities.js' },
  { id: 'privacy', pattern: /^(?:apakah|apa) (?:chat|pesan|pdf|dokumen|materi)(?: saya|ku)? (?:disimpan|dikirim ke ai|dipakai (?:untuk )?training)$|^(?:bagaimana|gimana) privasi(?: chat| materi| bot ini)?$/,
    text: 'FAQ/pemetaan kelas dan item pribadi yang sengaja dikonfirmasi disimpan terpisah di server. Konteks/teks sumber bersifat sementara; OCR berjalan langsung di server. Pencarian mengirim kata kunci ke penyedia pencarian/registri akademik dan cuaca mengirim lokasi ke Open-Meteo. Agenda pribadi hanya melalui DM; balasan grup terlihat anggota. Operator server dapat mengakses berkas, jadi jangan simpan rahasia.', source: 'Penyimpanan pribadi/kelas, pembacaan sumber dan privasi pencarian' },
  { id: 'owner-contact', pattern: /^(?:siapa|bagaimana menghubungi|gimana menghubungi) (?:owner|pengelola bot|pemilik bot)$/,
    text: 'Kontak pengelola yang dikonfigurasi tersedia lewat .owner. Aku tidak menebak identitas pengelola dari nama anggota grup.', source: 'case.js: .owner' },
  { id: 'materials-guide', pattern: /^(?:cara|gimana|bagaimana)(?: cara)? (?:cari|mencari|hubungkan|menghubungkan) (?:materi|folder materi|folder drive)$/,
    text: 'Admin menyiapkan folder khusus kelas dan mengajukan .materi hubungkan <tautan>. Owner meninjau/menyetujui lewat DM agar folder tidak tertukar lintas kelas. Setelah akses siap, cari dengan \"cari materi normalisasi\" atau .materi cari <kata kunci>. Status: .materi status. File asli tidak disalin permanen ke VPS.', source: 'storage/materialAssistant.js' },
  { id: 'thanks', pattern: /^(?:makasih|makasi|terima kasih|terimakasih|thanks|thank you)(?: ya| banyak| bot)?$/,
    text: 'Sama-sama. Kalau ada yang perlu dicek lagi, tinggal tanya.', source: 'sapaan, tanpa klaim data kelas', preserveContext: true }
];

function answerFaq(input) {
  if (typeof input !== 'string' || input.length > 500) return null;
  const question = input.normalize('NFKC').toLowerCase().trim().replace(/[?!.,]+$/, '').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:halo|hai|hei|hey|tolong|mohon|boleh|bisa bantu)[, ]+(?!apa\b))+/, '').replace(/\s+(?:ya|dong|nih|sih)$/, '');
  if (/\b(?:jangan|batalkan)\b|\b[tp]\d+\b/.test(question)) return null;
  const hits = FAQ.filter((entry) => entry.pattern.test(question));
  if (hits.length !== 1) return null;
  const { id, text, preserveContext, source } = hits[0];
  return { id, text, preserveContext: Boolean(preserveContext), source };
}

module.exports = { answerFaq };
