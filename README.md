# VClass Bot

![VClass Bot](assets/img/vclass-menu.png)

Bot WhatsApp asisten kelas berbasis [Baileys](https://github.com/WhiskeySockets/Baileys) untuk mengelola tugas per grup, jadwal praktikum mingguan, pengingat otomatis zona waktu WIB, bahasa alami bahasa Indonesia tanpa API LLM berbayar, pencarian jurnal ilmiah, rangkuman PDF/OCR, integrasi materi Google Drive baca-saja, dan asisten pribadi terisolasi lewat DM.

> **Tanpa daftar mata kuliah/jurusan wajib.** Setiap grup dapat langsung mencatat tugas, praktikum, alias singkatan, PJ matkul, dan FAQ kelasnya sendiri secara terisolasi.

---

## Fitur Utama

### 1. Manajemen Akademik Kelas (Per Grup)
- **Tugas reguler & rutin harian:** tambah, lihat detail, filter (`hari ini`, `besok`, `minggu ini`, `dekat`, tanggal/rentang WIB, arsip), ubah, selesaikan, dan hapus.
- **Jadwal praktikum mingguan:** jadwal rutin per hari/jam WIB, liburkan satu pertemuan (`skip`), aktif/nonaktif, dan ubah jadwal.
- **Penanggung Jawab (PJ) & mode akses:** tetapkan/cabut PJ per mata kuliah, dengan mode izin grup `standar`, `onlypj`, dan `onlyadmin`.
- **Alias mata kuliah & rute pengumuman:** daftarkan singkatan matkul lokal per grup (`.alias-add`) dan arahkan pengingat otomatis ke grup pengumuman terpisah (`.pengumuman`).
- **FAQ kelas:** pengurus dapat mencatat tanya-jawab khusus kelas beserta alias pertanyaan (`.faq`).
- **Pengingat otomatis WIB (`cron.js`):** rekap pagi `07:00 WIB`, pengingat praktikum H-15 menit & waktu mulai, serta pengingat deadline H-1 jam dengan ledger anti-duplikasi.

### 2. Dashboard Tombol & Chat Bahasa Indonesia Alami
- **Dashboard interaktif (`.start` / `.menu`):** navigasi tombol native dengan token terikat pengguna, grup, dan batas waktu 15 menit.
- **NLU bahasa Indonesia deterministik (tanpa API AI berbayar):** mention akun bot di grup untuk bertanya atau mencatat tugas/PJ/edit tugas dengan konfirmasi sebelum simpan.
  ```text
  @bot tugas hari ini apa?
  @bot apakah ada tugas yang deadline nya dekat?
  @bot jadwal praktikum besok jam berapa?
  @bot catat tugas ERD matkul Basis Data deadline besok jam 23:59 catatan PDF
  @bot ubah deadline tugas T1 ke lusa jam delapan malam
  ```
- **Konteks tindak lanjut 10 menit:** dukung pertanyaan lanjutan (`kalau Jumat?`, `yang deadline minggu ini aja`, `dikumpulin ke mana?`) per pengguna dan per grup.

### 3. Utilitas Belajar & Riset Sumber Terverifikasi
- **Kalkulator, soal cerita & konversi satuan:** parser ekspresi deterministik tanpa `eval` (mendukung persen, ribu/juta, konversi satuan, rata-rata/nilai berbobot, dan lanjutan `hasilnya kali 2`).
- **Pencarian jurnal ilmiah (`.jurnal`):** verifikasi DOI, ISSN, dan status retraksi/koreksi melalui **Crossref** dan **Europe PMC** tanpa API key.
- **Rangkuman teks, PDF, & OCR lokal (`.baca`, `.ocr`):** ekstraksi teks PDF via `pdfjs-dist` dan OCR foto/PDF scan hingga 3 halaman menggunakan Tesseract + `pdftoppm` (opsional).
- **Cuaca (Open-Meteo):** cuaca saat ini, besok, dan lusa berdasarkan lokasi geocoding GeoNames.
- **Pencarian web & tempat (`.cari`, opsional):** menggunakan instance SearXNG lokal + OpenStreetMap tanpa membocorkan data ke layanan AI eksternal.

### 4. Materi Google Drive & Asisten Pribadi DM
- **Materi Google Drive per kelas (`.materi`, opsional):** baca-saja via Google Drive API dengan alur pengajuan admin grup dan persetujuan owner lewat DM. Mendukung unggah terkelola khusus owner (`.unggah`, `.folder-materi`) via OAuth `drive.file`.
- **Asisten pribadi di DM (`.pribadi`):** pengguna non-owner yang mengirim DM masuk ke ruang agenda, catatan, target, dan pengingat pribadi yang terisolasi penuh dari data grup mana pun.

---

## Prasyarat

- **Node.js `>= 24.0.0`** (memakai `node:test`, `fetch` bawaan, dan `process.loadEnvFile`)
- **Opsional** (hanya jika fitur terkait diaktifkan):
  - `tesseract` (bahasa `ind` + `eng`) dan `poppler-utils` (`pdftoppm`) untuk OCR foto/PDF scan
  - Instance **SearXNG** lokal (`127.0.0.1:8891`) untuk pencarian web & tempat
  - Kredensial **Google Drive API** (service account baca-saja dan/atau OAuth `drive.file`) yang disimpan di luar repo

---

## Instalasi & Menjalankan

```bash
git clone https://github.com/RakaAmar18/vclass-bot.git
cd vclass-bot
npm install
cp .env.example .env
```

Edit `.env` lalu isi minimal `VCLASS_OWNER_NUMBER` dan `VCLASS_BOT_NUMBER` (format internasional tanpa `+`, misalnya `6281234567890`). Untuk login dengan QR alih-alih pairing code, set `VCLASS_USE_PAIRING_CODE=false`.

Jalankan bot:

```bash
npm start
```

> **Penting:** Jalankan hanya **satu proses bot** untuk satu folder `session/` dan `database/`. Menjalankan dua proses dengan sesi yang sama dapat memicu pemutusan `440 connectionReplaced` dari WhatsApp.

### Menautkan Perangkat (Pairing Code)
1. Pastikan `VCLASS_BOT_NUMBER` sesuai nomor WhatsApp yang akan dijadikan bot.
2. Saat kode pairing muncul di log terminal, buka WhatsApp di HP bot: **Perangkat Tertaut → Tautkan Perangkat → Tautkan dengan nomor telepon**.
3. Jangan pernah membagikan kode pairing atau isi folder `session/`.
4. Jika sesi keluar (`401`), bot otomatis mengarsipkan sesi lama ke `session.loggedout-<waktu>/` dan meminta kode pairing baru dengan jeda bertahap.

---

## Daftar Perintah Singkat

| Kategori | Contoh Perintah |
|---|---|
| Dashboard & Bantuan | `.start`, `.menu`, `.help tugas`, `.help praktikum`, `.help admin`, `.help semua` |
| Tugas | `.tugas`, `.tugas hariini`, `.tugas besok`, `.tugas minggu`, `.tugas T1`, `.tugasadd`, `.tugasharian`, `.tugas-edit`, `.tugas-done`, `.tugas-del` |
| Praktikum | `.jadwal`, `.praktikum`, `.praktikumadd`, `.praktikum-edit`, `.praktikum-skip`, `.praktikum-off`, `.praktikum-del` |
| Rekap & Pengelola | `.rekap [YYYY-MM-DD]`, `.pj`, `.pj-add`, `.pj-del`, `.akses`, `.onlypj`, `.onlyadmin`, `.alias-add`, `.pengumuman` |
| FAQ & Materi | `.faq tambah`, `.faq daftar`, `.materi hubungkan`, `.materi cari`, `.materi rangkum` |
| Riset & Utilitas | `.calc`, `.jurnal`, `.cari`, `.baca`, `.ocr`, `.ping`, `.id`, `.owner` |
| Moderasi Grup | `.tagall`, `.hidetag`, `.antilink`, `.antipromosi`, `.kick`, `.promote`, `.demote` |
| DM Pribadi | `.pribadi`, `.agenda`, `.catatan`, `.target` |
| Khusus Owner (DM) | `.listgc`, `.join`, `.leave`, `.bc`, `.autoread`, `.materi periksa/setujui/tolak`, `.evaluasi` |

---

## Konfigurasi Fitur Opsional

### Google Drive Baca-Saja (`.materi`)
1. Aktifkan **Google Drive API** di Google Cloud Console dan buat **Service Account** khusus pembaca (tanpa role IAM Project Owner/Editor).
2. Simpan file JSON key **di luar direktori repo** (mis. `/etc/vclass-bot/drive-service-account.json`, permission `0600`).
3. Set `VCLASS_DRIVE_CREDENTIALS` di `.env` atau unit service ke path absolut file tersebut.
4. Admin grup membagikan folder kelas sebagai **Viewer** ke `client_email` service account, lalu mengajukan lewat `.materi hubungkan <url folder>` di grup untuk disetujui owner via DM.

### Google Drive Unggah Terkelola (`.unggah`, `.folder-materi`)
Gunakan helper [tools/authorize-drive.js](tools/authorize-drive.js) untuk membuat kredensial OAuth dengan scope terbatas `drive.file` di luar folder repo, lalu arahkan `VCLASS_DRIVE_UPLOAD_CREDENTIALS` ke file tersebut.

### Pencarian Web & Tempat (SearXNG Lokal)
Jalankan SearXNG lokal dengan format JSON aktif di `http://127.0.0.1:8891/search` (atau atur `VCLASS_SEARCH_URL` ke loopback lokal lain). Untuk pencarian tempat, aktifkan mesin `openstreetmap`.

---

## Pengujian

Jalankan seluruh unit & integration test (terisolasi tanpa membuka koneksi WhatsApp):

```bash
npm test
```

> Jangan menjalankan `node index.js` hanya untuk pengujian lokal karena proses tersebut langsung membuka koneksi ke WhatsApp.

---

## Struktur Proyek

```text
├── index.js                 # Entrypoint koneksi Baileys, pairing, reconnect, & health
├── case.js                  # Router pesan, perintah umum, moderasi, & asisten
├── academic.js              # Handler penuh tugas, praktikum, PJ, alias, & pengumuman
├── cron.js                  # Penjadwal rekap pagi & pengingat WIB anti-duplikasi
├── config.js                # Konfigurasi bot berbasis .env / environment variable
├── identity.js              # Resolusi identitas PN/LID, verifikasi owner & admin
├── linkPreview.js           # Safe link preview dengan proteksi SSRF
├── database/
│   └── dbManager.js         # Penyimpanan JSON atomik & validasi skema per grup
├── storage/                 # Modul NLU, tombol interaktif, Drive, jurnal, OCR, cuaca, DM pribadi
├── tools/
│   └── authorize-drive.js   # Helper OAuth drive.file di luar repo
└── tests/                   # Suite pengujian otomatis (node:test)
```

---

## Privasi & Keamanan

- Data tugas, jadwal, alias, FAQ, dan pengaturan tersimpan terpisah per grup di `database/` (diabaikan oleh `.gitignore`).
- Pesan pribadi pengguna non-owner diproses secara terisolasi dan tidak dapat mengakses data grup.
- Tidak ada pengiriman riwayat chat atau dokumen PDF ke API AI eksternal.
- Pengambilan tautan web/preview memvalidasi alamat DNS publik untuk mencegah SSRF ke alamat lokal/privat.
- Log terminal menyaring kredensial Signal dan identifier sensitif.

---

## Lisensi & Atribusi

Dirilis di bawah lisensi [MIT](LICENSE).  
Bot ini dikembangkan dari fondasi awal [rafashaalfiandi/BASE-BOT-WHATSHAPP](https://github.com/rafashaalfiandi/BASE-BOT-WHATSHAPP) (MIT) dengan arsitektur akademik, NLU bahasa Indonesia, sistem tombol interaktif, penjadwalan WIB, riset jurnal, OCR, dan integrasi Google Drive oleh [RakaAmar18](https://github.com/RakaAmar18).
