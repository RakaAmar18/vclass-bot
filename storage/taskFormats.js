const { codeBlock } = require('./chatPresentation');

const TASK_FORMAT = '.tugasadd <nama tugas> | <deadline> | <mata kuliah> | [link] | [catatan]';
const DAILY_FORMAT = '.tugasharian <nama tugas> | <mata kuliah> | <batas akhir atau -> | [link] | [catatan]';
const PRACTICUM_FORMAT = '.praktikumadd <hari> | <jam mulai-jam selesai> | <mata kuliah> | <ruang> | [catatan]';

function taskGuide({ daily = false, group } = {}) {
  const format = daily ? DAILY_FORMAT : TASK_FORMAT;
  return [
    daily ? '*Menambah tugas harian*' : '*Menambah tugas reguler*',
    'Ketik perintah dengan urutan kolom berikut. Ganti nama kolom dengan datamu, tanpa tanda < > atau [ ].',
    codeBlock(format + (group ? ` | ${group}` : ''), { multiline: true }),
    daily
      ? '1. Nama tugas: judul laporan atau kegiatan rutin.\n2. Mata kuliah: matkul yang terkait.\n3. Batas akhir: YYYY-MM-DD HH:mm WIB, atau - bila belum ditentukan.'
      : '1. Nama tugas: judul pekerjaan yang harus dikumpulkan.\n2. Deadline: tanggal dan jam YYYY-MM-DD HH:mm dalam WIB.\n3. Mata kuliah: matkul yang terkait.',
    '4. Link: alamat pengumpulan, opsional. Bisa http://, https://, atau mailto:dosen@gmail.com untuk pengumpulan lewat email.\n5. Catatan: keterangan tambahan, opsional.',
    'Pisahkan kolom dengan |. Kolom wajib harus diisi. Kolom opsional di belakang boleh dihilangkan; gunakan - jika ingin melewati link tetapi tetap mengisi catatan.',
    'Hak menyimpan mengikuti mode grup (.akses): standar = admin + PJ matkul, onlypj = PJ matkul, onlyadmin = admin. Owner bot tetap dapat menyimpan.',
  ].join('\n\n');
}

function practicumGuide({ group } = {}) {
  return [
    '*Menambah jadwal praktikum*',
    'Ketik perintah dengan urutan kolom berikut. Ganti nama kolom dengan datamu, tanpa tanda < > atau [ ].',
    codeBlock(PRACTICUM_FORMAT + (group ? ` | ${group}` : ''), { multiline: true }),
    '1. Hari: Senin sampai Minggu.\n2. Jam: HH:mm-HH:mm WIB; jam selesai harus setelah mulai.\n3. Mata kuliah: matkul praktikum.\n4. Ruang: nama lab, ruang, atau tautan pertemuan.\n5. Catatan: keterangan tambahan, opsional.',
    'Pisahkan kolom dengan |. Jadwal berulang setiap minggu sampai dinonaktifkan. Waktu lintas tengah malam tidak didukung.',
    'Hak menyimpan mengikuti mode grup (.akses): standar = admin + PJ matkul, onlypj = PJ matkul, onlyadmin = admin. Owner bot tetap dapat menyimpan.',
  ].join('\n\n');
}

module.exports = { TASK_FORMAT, DAILY_FORMAT, PRACTICUM_FORMAT, taskGuide, practicumGuide };
