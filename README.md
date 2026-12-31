<div align="center">

<img src="assets/img/vclass-menu.png" alt="VClass Bot — Asisten Kelas WhatsApp" width="760" />

<h1>VClass Bot</h1>

<p>
  <strong>Asisten Kelas WhatsApp untuk Tugas per Grup, Jadwal Praktikum, Pengingat WIB, NLU Bahasa Indonesia, Riset Jurnal, OCR, &amp; Materi Google Drive</strong>
</p>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%3E%3D24.0-1f6f5b?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="https://github.com/WhiskeySockets/Baileys"><img src="https://img.shields.io/badge/Baileys-6.7.24-103731?style=flat-square&logo=whatsapp&logoColor=white" alt="Baileys 6.7.24" /></a>
  <img src="https://img.shields.io/badge/Tests-571%20passing-2e8555?style=flat-square&logo=checkmarx&logoColor=white" alt="571 tests passing" />
  <img src="https://img.shields.io/badge/NLU-Zero%20LLM%20API-4c7c34?style=flat-square" alt="Zero LLM API" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0f4c5c?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="#sorotan-fitur">Fitur</a> &nbsp;·&nbsp;
  <a href="#contoh-percakapan">Contoh Chat</a> &nbsp;·&nbsp;
  <a href="#arsitektur">Arsitektur</a> &nbsp;·&nbsp;
  <a href="#mulai-cepat">Mulai Cepat</a> &nbsp;·&nbsp;
  <a href="#daftar-perintah">Perintah</a> &nbsp;·&nbsp;
  <a href="#integrasi-opsional">Integrasi Opsional</a> &nbsp;·&nbsp;
  <a href="#pengujian">Pengujian</a>
</p>

</div>

---

> [!NOTE]
> **Tanpa daftar mata kuliah atau jurusan wajib.** Setiap grup WhatsApp dapat langsung mencatat tugas, jadwal praktikum, singkatan/alias matkul, PJ, dan FAQ kelasnya sendiri. Seluruh data terisolasi penuh per grup.

## Sorotan Fitur

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>📚 Akademik Kelas Terisolasi</h3>
      Kelola tugas reguler &amp; harian, jadwal praktikum mingguan (termasuk fitur libur 1 pertemuan), PJ per mata kuliah, alias singkatan lokal, mode akses (<code>standar</code> / <code>onlypj</code> / <code>onlyadmin</code>), dan FAQ kelas.
    </td>
    <td width="50%" valign="top">
      <h3>⏰ Pengingat Otomatis WIB</h3>
      Rekap pagi <strong>07:00 WIB</strong>, pengingat praktikum <strong>H-15 menit</strong> &amp; waktu mulai, serta deadline <strong>H-1 jam</strong> — lengkap dengan rute grup pengumuman terpisah dan ledger anti-duplikasi.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>💬 NLU Bahasa Indonesia Tanpa API AI</h3>
      Cukup mention bot di grup untuk bertanya, mencatat, atau mengedit tugas dengan kalimat sehari-hari. Menggunakan parser deterministik &amp; konteks 10 menit — <strong>tanpa biaya API LLM</strong> dan pratinjau konfirmasi sebelum simpan.
    </td>
    <td width="50%" valign="top">
      <h3>🎛️ Dashboard Tombol Interaktif</h3>
      Panel navigasi tombol native lewat <code>.start</code> / <code>.menu</code> dengan paginasi rapi, pemilih grup untuk owner DM, dan token sesi 15 menit yang terikat ke pengirim serta chat asal.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔬 Jurnal, PDF/OCR, Cuaca &amp; Kalkulator</h3>
      Cari jurnal terverifikasi DOI/ISSN &amp; cek retraksi lewat <strong>Crossref &amp; Europe PMC</strong>, rangkum teks/PDF/foto OCR lokal, cek cuaca <strong>Open-Meteo</strong>, serta kalkulator &amp; soal cerita aman tanpa <code>eval</code>.
    </td>
    <td width="50%" valign="top">
      <h3>🔒 Google Drive &amp; Asisten Pribadi DM</h3>
      Baca materi Google Drive kelas (baca-saja dengan alur persetujuan owner), unggah terkelola via OAuth <code>drive.file</code>, plus ruang agenda/catatan/target pribadi lewat DM (<code>.pribadi</code>) yang terisolasi dari grup.
    </td>
  </tr>
</table>

---

## Contoh Percakapan

Cukup mention akun bot asli di grup WhatsApp, atau balas pesan jawaban bot terakhir untuk pertanyaan lanjutan:

```text
👤 Mahasiswa : @vclass apakah ada tugas yang deadline nya dekat?
🤖 VClass    : Menampilkan daftar tugas dalam 7 hari ke depan (WIB) untuk grup ini.

👤 Mahasiswa : kalau praktikum besok jam berapa?
🤖 VClass    : Membaca jadwal praktikum besok sesuai zona WIB (termasuk status libur/skip).

👤 Pengurus  : @vclass catat tugas ERD matkul Basis Data deadline besok jam 23:59 catatan PDF
🤖 VClass    : Menampilkan pratinjau lengkap + tombol [Konfirmasi] / [Batal] sebelum menyimpan.

👤 Pengurus  : eh bukan besok, Senin jam delapan malam
🤖 VClass    : Memperbarui pratinjau dengan tanggal pasti WIB dan membatalkan tombol lama.

👤 Mahasiswa : @vclass hitung 12,5 persen dari 840 ribu
🤖 VClass    : 12.5% * 840000 = 105000  (lanjutan: "hasilnya kali 2" -> 210000)

👤 Mahasiswa : .jurnal machine learning education
🤖 VClass    : 5 artikel terverifikasi DOI (Crossref/Europe PMC) beserta status retraksi/koreksi.
```

---

## Arsitektur

```mermaid
flowchart LR
    WA["WhatsApp Web (Baileys)"] --> IDX["index.js (Koneksi, Pairing, Health)"]
    IDX --> MSG["messages.js & identity.js (PN/LID + Guard Izin)"]
    MSG --> ROUTER["case.js (Router Perintah & Percakapan)"]

    ROUTER --> ACAD["academic.js (Tugas, Praktikum, PJ, Alias)"]
    ROUTER --> NLU["storage/natural*.js (NLU Indonesia & Konteks)"]
    ROUTER --> DASH["storage/dashboard.js (Panel Tombol Native)"]
    ROUTER --> RES["Jurnal / Cuaca / PDF & OCR / Kalkulator"]
    ROUTER --> DRV["storage/drive*.js (Materi Google Drive)"]
    ROUTER --> PRIV["storage/personal*.js (DM Pribadi Terisolasi)"]

    ACAD --> DB["database/dbManager.js (JSON Atomik per Grup)"]
    PRIV --> DB
    IDX --> CRON["cron.js (Rekap 07:00 & Pengingat WIB)"]
    CRON --> DB
```

---

## Mulai Cepat

### Prasyarat
- **Node.js `>= 24.0.0`** (memakai `node:test`, `fetch` bawaan, dan `process.loadEnvFile`)
- Akun WhatsApp khusus bot (disarankan terpisah dari akun pribadi)

### 1. Clone & Instal Dependensi

```bash
git clone https://github.com/RakaAmar18/vclass-bot.git
cd vclass-bot
npm install
```

### 2. Konfigurasi `.env`

Salin template lingkungan dan isi nomor owner serta bot:

```bash
cp .env.example .env
```

| Variabel | Wajib | Default | Keterangan |
|---|:---:|---|---|
| `VCLASS_OWNER_NUMBER` | ✅ | *(kosong)* | Nomor WhatsApp owner, format internasional tanpa `+` (mis. `6281234567890`) |
| `VCLASS_BOT_NUMBER` | ✅* | *(kosong)* | Nomor WhatsApp bot untuk pairing code (*tidak wajib jika pakai QR) |
| `VCLASS_USE_PAIRING_CODE` | — | `true` | `true` untuk pairing code 8 digit, `false` untuk scan QR di terminal |
| `VCLASS_BOT_NAME` | — | `vclass bot` | Nama tampilan bot |
| `VCLASS_WEBSITE` | — | `https://vclass.co.id` | Tautan website pada info/footer |
| `VCLASS_OWNER_NAME` | — | `Owner` | Nama kontak owner pada perintah `.owner` |
| `VCLASS_DATA_DIR` | — | `./database` | Folder penyimpanan data JSON lokal |
| `VCLASS_DEBUG` | — | *(mati)* | Set `1` untuk log stack/trace detail |

### 3. Jalankan & Tautkan Perangkat

```bash
npm start
```

Saat kode pairing muncul di terminal:
1. Buka WhatsApp di HP bot → **Perangkat Tertaut** → **Tautkan Perangkat** → **Tautkan dengan nomor telepon**.
2. Masukkan kode pairing yang tampil di log.
3. Jika sesi keluar (`401`), bot otomatis mengarsipkan sesi lama ke `session.loggedout-<waktu>/` lalu meminta kode baru dengan jeda bertahap.

> [!IMPORTANT]
> Jalankan hanya **satu proses bot** untuk satu folder `session/` dan `database/`. Dua proses pada sesi yang sama akan memicu pemutusan `440 connectionReplaced` dari WhatsApp. Jangan pernah membagikan kode pairing atau isi folder `session/`.

---

## Daftar Perintah

<details open>
<summary><strong>🎓 Akademik, Dashboard &amp; Pengelolaan Kelas</strong></summary>

| Kategori | Perintah | Fungsi |
|---|---|---|
| **Dashboard &amp; Bantuan** | `.start`, `.menu`, `.dashboard`, `.help semua` | Buka dashboard tombol interaktif atau panduan teks lengkap |
| **Baca Tugas** | `.tugas`, `.tugas hariini`, `.tugas besok`, `.tugas minggu`, `.tugas dekat`, `.tugas T1` | Lihat daftar, filter tenggat WIB, atau rincian tugas berdasarkan ID |
| **Kelola Tugas** | `.tugasadd`, `.tugasharian`, `.tugas-edit`, `.tugas-done`, `.tugas-del` | Tambah tugas reguler/harian, ubah kolom, arsipkan, atau hapus |
| **Praktikum** | `.jadwal`, `.praktikum`, `.praktikumadd`, `.praktikum-edit`, `.praktikum-skip`, `.praktikum-off`, `.praktikum-del` | Kelola jadwal praktikum mingguan &amp; liburkan pertemuan tertentu |
| **Rekap &amp; PJ** | `.rekap [YYYY-MM-DD]`, `.pj`, `.pj-add`, `.pj-del` | Rekap gabungan tanggal tertentu &amp; kelola penanggung jawab matkul |
| **Akses, Alias &amp; Rute** | `.akses`, `.onlypj`, `.onlyadmin`, `.alias-add`, `.pengumuman` | Atur izin tulis grup, singkatan matkul, dan grup tujuan pengingat |
| **FAQ &amp; Materi** | `.faq tambah/daftar/lihat/ubah/hapus`, `.materi hubungkan/cari/rangkum/tanya` | Kelola FAQ khusus kelas &amp; akses materi Google Drive grup |

</details>

<details>
<summary><strong>🔬 Riset, Utilitas, Moderasi Grup, DM Pribadi &amp; Owner</strong></summary>

| Kategori | Perintah | Fungsi |
|---|---|---|
| **Riset &amp; Utilitas** | `.calc`, `.jurnal`, `.cari`, `.baca`, `.ocr`, `.ping`, `.id`, `.owner` | Kalkulator, jurnal DOI, pencarian web, baca/rangkum artikel &amp; OCR |
| **Moderasi Grup** | `.tagall`, `.hidetag`, `.antilink`, `.antipromosi`, `.kick`, `.promote`, `.demote` | Pengumuman kelas &amp; moderasi dasar (butuh izin admin) |
| **DM Pribadi (Non-Owner)** | `.pribadi`, `.agenda`, `.catatan`, `.target` | Ruang agenda, catatan, target, dan pengingat pribadi terisolasi |
| **Khusus Owner (DM)** | `.listgc`, `.join`, `.leave`, `.bc`, `.autoread`, `.materi periksa/setujui/tolak`, `.unggah`, `.folder-materi`, `.evaluasi` | Administrasi lintas grup, persetujuan folder Drive, &amp; evaluasi kualitas |

</details>

---

## Integrasi Opsional

Seluruh fitur akademik inti, NLU bahasa Indonesia, kalkulator, cuaca, dan pencarian jurnal berjalan **langsung tanpa konfigurasi tambahan**. Komponen di bawah ini hanya dibutuhkan jika Anda mengaktifkan fitur opsional terkait:

<details>
<summary><strong>1. Materi Google Drive Baca-Saja (<code>.materi</code>) &amp; Unggah Terkelola (<code>.unggah</code>)</strong></summary>

- **Baca-saja (`VCLASS_DRIVE_CREDENTIALS`):**
  1. Aktifkan **Google Drive API** di Google Cloud Console dan buat **Service Account** (tanpa role IAM Project Owner/Editor).
  2. Simpan JSON key **di luar direktori repo** (mis. `/etc/vclass-bot/drive-service-account.json`, permission `0600`).
  3. Set `VCLASS_DRIVE_CREDENTIALS` di `.env` ke path absolut file tersebut.
  4. Admin grup membagikan folder materi sebagai **Viewer** ke `client_email` service account, lalu mengajukan tautan di grup untuk ditinjau &amp; disetujui owner melalui DM.
- **Unggah terkelola khusus owner (`VCLASS_DRIVE_UPLOAD_CREDENTIALS`):**
  Jalankan helper [`tools/authorize-drive.js`](tools/authorize-drive.js) untuk membuat kredensial OAuth dengan scope terbatas `drive.file` di luar repo.

</details>

<details>
<summary><strong>2. OCR Lokal Foto &amp; PDF Scan (<code>.ocr</code> / <code>.baca</code>)</strong></summary>

Pasang **Tesseract OCR** (dengan paket bahasa `ind` dan `eng`) serta **Poppler** (`pdftoppm`):

```bash
# Contoh Ubuntu / Debian
sudo apt-get install -y tesseract-ocr tesseract-ocr-ind tesseract-ocr-eng poppler-utils
```

Jika binary berada di luar `PATH`, set `VCLASS_TESSERACT_PATH` dan `VCLASS_PDFTOPPM_PATH` di `.env`.

</details>

<details>
<summary><strong>3. Pencarian Web &amp; Tempat (<code>.cari</code> via SearXNG Lokal)</strong></summary>

Jalankan instance **SearXNG** pada loopback lokal (`http://127.0.0.1:8891/search`) dengan output `format=json` aktif (dan mesin `openstreetmap` untuk pencarian tempat), lalu sesuaikan `VCLASS_SEARCH_URL` bila menggunakan port lain.

</details>

---

## Pengujian

Bot ini dilengkapi **571 automated test** (`node:test`) yang berjalan sepenuhnya terisolasi tanpa membuka koneksi WhatsApp:

```bash
npm test
```

> [!TIP]
> Gunakan `npm test` untuk memverifikasi perubahan kode secara lokal — jangan jalankan `node index.js` hanya untuk smoke test karena proses tersebut langsung membuka koneksi ke WhatsApp.

---

## Struktur Proyek

```text
vclass-bot/
├── index.js                     # Entrypoint koneksi Baileys, pairing, reconnect & health
├── case.js                      # Router pesan, perintah umum, moderasi & asisten
├── academic.js                  # Engine akademik: tugas, praktikum, PJ, alias & pengumuman
├── cron.js                      # Penjadwal rekap pagi & pengingat WIB anti-duplikasi
├── config.js                    # Loader konfigurasi dari .env / environment variables
├── identity.js                  # Resolusi identitas PN/LID, verifikasi owner & admin
├── linkPreview.js               # Safe link preview dengan proteksi SSRF
├── whatsappInitialization.js    # Inisialisasi properti AB-props, privasi & daftar blokir
├── database/
│   └── dbManager.js             # Penyimpanan JSON atomik & validasi skema per grup
├── storage/                     # 50 modul NLU, tombol, Drive, jurnal, OCR, cuaca & DM pribadi
├── tools/
│   └── authorize-drive.js       # Helper OAuth drive.file privat di luar repo
├── assets/img/
│   └── vclass-menu.png          # Banner resmi VClass Bot
└── tests/                       # 39 file test otomatis (571 test case)
```

---

## Privasi & Keamanan

- **Isolasi data ketat:** Data kelas dipisahkan per ID grup di `database/` (diabaikan oleh `.gitignore`); DM pengguna non-owner tidak dapat membaca atau mengubah data grup.
- **Tanpa kebocoran ke AI eksternal:** Chat grup, pertanyaan akademik, dan isi PDF tidak dikirim ke layanan LLM pihak ketiga.
- **Proteksi jaringan & log:** Preview tautan dan bacaan sumber publik memvalidasi DNS publik untuk mencegah SSRF ke alamat lokal/privat; log terminal otomatis menyaring kredensial Signal dan identifier sensitif.
- **Izin terverifikasi:** Hak owner/admin/PJ hanya membaca identitas terautentikasi dari transport WhatsApp (tidak pernah mempercayai pesan kutipan palsu).

---

## Lisensi & Atribusi

Dirilis di bawah lisensi **[MIT](LICENSE)**.

- Dikembangkan dan dipelihara oleh **[RakaAmar18](https://github.com/RakaAmar18)**.
- Dibangun dari fondasi awal [rafashaalfiandi/BASE-BOT-WHATSHAPP](https://github.com/rafashaalfiandi/BASE-BOT-WHATSHAPP) (MIT), lalu dikembangkan secara menyeluruh untuk arsitektur akademik, NLU bahasa Indonesia, tombol interaktif, penjadwalan WIB, riset jurnal, OCR, dan integrasi Google Drive.
