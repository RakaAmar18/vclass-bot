const { randomBytes, createHash } = require('node:crypto');
const { TextDecoder } = require('node:util');
const database = require('../database/dbManager');
const { normalizeIdentity } = require('../identity');
const { sendText } = require('./textMessages');
const { createDriveClient } = require('./driveClient');
const { createDriveUploadClient, MAX_BYTES } = require('./driveUploadClient');
const GROUP = /^\d+(?:-\d+)?@g\.us$/;
const TOKEN = /^[a-f0-9]{32}$/;
const TYPES = {
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
const HELP = '*Unggah materi ke My Drive*\n\n.folder-materi buat <nama> | <groupId> · owner lewat DM\n.folder-materi buat <nama> · owner di grup tujuan\n.unggah [judul] · admin/owner di grup, lampirkan/balas dokumen\n.unggah [judul] | <groupId> · owner lewat DM\n\nTinjau lalu konfirmasi kode yang diberikan (10 menit). PDF, TXT, MD, DOCX, PPTX, XLSX maksimal 8 MiB. Folder dibuat aplikasi, hanya akun baca bot yang diberi Viewer; bukan folder publik. Tidak ada file yang dihapus.';
function safeName(value, extension) {
  let name = String(value || '').normalize('NFKC').replace(/[\\/\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/[<>:"|?*]/g, ' ').replace(/\s+/g, ' ').replace(/^\.+|[. ]+$/g, '').trim();
  if (!name) name = extension ? 'materi' : 'Materi kelas';
  if (extension) {
    name = name.replace(/\.(pdf|txt|md|docx|pptx|xlsx)$/i, '');
    name = [...name].slice(0, 150).join('').replace(/[. ]+$/g, '') + '.' + extension;
  }
  return [...name].slice(0, 180).join('');
}
function unwrap(message) {
  for (let n = 0; n < 5; n++) { const inner = message?.ephemeralMessage?.message || message?.documentWithCaptionMessage?.message; if (!inner) break; message = inner; }
  return message || {};
}
function documentOf(ctx) {
  const message = unwrap(ctx.message);
  if (message.documentMessage) return { document: message.documentMessage, id: ctx.msg?.key?.id };
  const info = message.extendedTextMessage?.contextInfo || {};
  const quoted = unwrap(info.quotedMessage);
  return quoted.documentMessage ? { document: quoted.documentMessage, id: info.stanzaId } : null;
}
function mediaMetadata(document) {
  const length = Number(document?.fileLength);
  const extension = /\.([a-z0-9]+)$/i.exec(String(document?.fileName || ''))?.[1]?.toLowerCase();
  if (!document || !Object.hasOwn(TYPES, extension || '') || document.mimetype !== TYPES[extension]
    || !Number.isSafeInteger(length) || length < 1 || length > MAX_BYTES) throw new Error('Dokumen harus PDF/TXT/MD/DOCX/PPTX/XLSX asli maksimal 8 MiB, dengan nama, tipe, dan ukuran yang sesuai.');
  if (typeof document.directPath !== 'string' || document.directPath.length > 4096 || !/^\/[\w/?=&.%-]+$/.test(document.directPath)
    || document.directPath.startsWith('//') || document.directPath.includes('..') || /%(?:2e|2f|5c|00|25)/i.test(document.directPath)
    || !(document.mediaKey instanceof Uint8Array) || document.mediaKey.length !== 32
    || !(document.fileSha256 instanceof Uint8Array) || document.fileSha256.length !== 32) throw new Error('Metadata unduhan dokumen tidak aman/lengkap. Kirim ulang lampiran asli; URL tidak diunduh.');
  // Keep only CDN metadata, never message bodies, quoted identities, URLs, or document plaintext.
  return { directPath: document.directPath, mediaKey: Buffer.from(document.mediaKey), fileSha256: Buffer.from(document.fileSha256), fileLength: length, extension, mimetype: TYPES[extension], fileName: safeName(document.fileName, extension) };
}
function validateContent(bytes, media) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== media.fileLength || bytes.length > MAX_BYTES
    || !createHash('sha256').update(bytes).digest().equals(media.fileSha256)) throw new Error('Ukuran/checksum dokumen berbeda. Kirim ulang file asli.');
  if (media.extension === 'pdf') {
    if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-' || !bytes.subarray(Math.max(0, bytes.length - 1024)).includes(Buffer.from('%%EOF'))) throw new Error('Signature PDF tidak sesuai atau dokumen terpotong.');
  } else if (['txt', 'md'].includes(media.extension)) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('TXT/MD harus teks UTF-8 asli.'); }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw new Error('TXT/MD berisi data biner, bukan teks biasa.');
  } else validateOffice(bytes, media.extension);
}
function validateOffice(bytes, extension) {
  // Inspect bounded ZIP directory metadata only. Never extract, inflate, or execute Office content.
  if (bytes.readUInt32LE(0) !== 0x04034b50) throw new Error('Signature Office ZIP tidak sesuai.');
  let end = -1;
  for (let i = bytes.length - 22, min = Math.max(0, bytes.length - 65557); i >= min; i--) if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break; }
  if (end < 0 || bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6)) throw new Error('Arsip Office tidak valid atau multi-volume.');
  const count = bytes.readUInt16LE(end + 10), size = bytes.readUInt32LE(end + 12), start = bytes.readUInt32LE(end + 16);
  if (!count || count > 4096 || bytes.readUInt16LE(end + 8) !== count || start + size !== end) throw new Error('Struktur Office melebihi batas atau tidak valid.');
  const names = new Set(); let offset = start, expanded = 0;
  for (let n = 0; n < count; n++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('Direktori Office rusak.');
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10), length = bytes.readUInt16LE(offset + 28), extra = bytes.readUInt16LE(offset + 30), comment = bytes.readUInt16LE(offset + 32), local = bytes.readUInt32LE(offset + 42);
    expanded += bytes.readUInt32LE(offset + 24);
    if (flags & 1 || ![0, 8].includes(method) || expanded > 64 * 1024 * 1024 || offset + 46 + length + extra + comment > end || local + 30 > start || bytes.readUInt32LE(local) !== 0x04034b50) throw new Error('Arsip Office terenkripsi/terlalu besar/tidak valid.');
    const name = bytes.subarray(offset + 46, offset + 46 + length).toString('utf8');
    if (!name || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || /[\u0000-\u001f]/.test(name) || names.has(name) || /(?:vbaProject\.bin|\.(?:exe|dll|js|vbs|ps1))$/i.test(name)) throw new Error('Isi arsip bukan dokumen Office non-makro yang didukung.');
    const localNameLength = bytes.readUInt16LE(local + 26), localExtra = bytes.readUInt16LE(local + 28), compressed = bytes.readUInt32LE(offset + 20);
    if (local + 30 + localNameLength + localExtra + compressed > start || !bytes.subarray(local + 30, local + 30 + localNameLength).equals(bytes.subarray(offset + 46, offset + 46 + length))) throw new Error('Metadata anggota Office tidak sesuai.');
    names.add(name); offset += 46 + length + extra + comment;
  }
  const main = { docx: 'word/document.xml', pptx: 'ppt/presentation.xml', xlsx: 'xl/workbook.xml' }[extension];
  if (offset !== end || !names.has('[Content_Types].xml') || !names.has('_rels/.rels') || !names.has(main)
    || ['word/document.xml', 'ppt/presentation.xml', 'xl/workbook.xml'].some((name) => name !== main && names.has(name))) throw new Error('Signature paket Office tidak cocok dengan ekstensi dokumen.');
}
async function downloadDocument(media, signal) {
  const { downloadContentFromMessage } = await import('@whiskeysockets/baileys');
  let stream;
  const stop = () => stream?.destroy(new Error('Unduhan dokumen melebihi batas waktu.'));
  signal.addEventListener('abort', stop, { once: true });
  try {
    stream = await downloadContentFromMessage({ directPath: media.directPath, mediaKey: media.mediaKey }, 'document', { options: { timeout: 15000, signal, maxRedirects: 0, maxContentLength: MAX_BYTES + 65536 } });
    if (signal.aborted) throw new Error('Unduhan dokumen melebihi batas waktu.');
    const chunks = []; let size = 0;
    for await (const chunk of stream) { size += chunk.length; if (size > MAX_BYTES || size > media.fileLength) throw new Error('Unduhan melebihi ukuran dokumen yang disetujui.'); chunks.push(chunk); }
    return Buffer.concat(chunks, size);
  } finally { signal.removeEventListener('abort', stop); stream?.destroy(); }
}
function parse(body) {
  if (typeof body !== 'string' || body.length > 1200) return null;
  const input = body.trim();
  const command = /^\.(unggah|folder-materi)(?:\s+([\s\S]*))?$/i.exec(input);
  if (command) {
    const kind = command[1].toLowerCase() === 'unggah' ? 'upload' : 'folder', value = (command[2] || '').trim();
    const confirm = /^konfirmasi\s+(\S+)$/i.exec(value);
    if (confirm) return { kind, action: 'confirm', token: confirm[1] };
    if (kind === 'folder') { const create = /^buat\s+(.+)$/i.exec(value); return create ? { kind, action: 'preview', value: create[1] } : { kind, action: 'help' }; }
    return { kind, action: 'preview', value };
  }
  const natural = /^(?:(?:tolong|mohon|bantu)\s+)?(?:unggah(?:kan)?|upload|simpan)\s+(?:(?:dokumen|file|materi)\s+)?(?:ini\s+)?ke\s+(?:folder\s+materi|(?:google\s+)?drive)(?:\s+(?:kelas|grup)(?:\s+ini)?)?(?:\s*\|\s*(\d+(?:-\d+)?@g\.us))?[.!]?$/i.exec(input);
  return natural ? { kind: 'upload', action: 'preview', value: natural[1] ? '| ' + natural[1] : '' } : null;
}
function createDriveUploadAssistant({ db = database, client = createDriveUploadClient(), clock = Date.now, downloadImpl = downloadDocument, readerClient = createDriveClient(), serviceEmail } = {}) {
  const sockets = new WeakMap(); let busy = false;
  const current = (group) => db.getGroupSettings(group).materialFolder || null;
  function pending(socket) {
    if (!sockets.has(socket)) sockets.set(socket, new Map());
    const map = sockets.get(socket);
    for (const [token, row] of map) if (row.expires <= clock()) map.delete(token);
    return map;
  }
  const actors = (ctx) => [...new Set([ctx.sender, ...(ctx.senderAliases || [])].map(normalizeIdentity).filter(Boolean))];
  const revision = (group) => current(group)?.revision || null;
  async function permissions(ctx, group, kind) {
    if (!GROUP.test(group)) throw new Error('Sebut groupId kelas yang valid, bukan folder atau URL.');
    if (!ctx.isOwner && (!GROUP.test(ctx.from) || ctx.from !== group || kind === 'folder' || !ctx.isGroupAdmin || !await ctx.isGroupAdmin(group, actors(ctx)))) throw new Error('Hanya owner atau admin grup kelas tujuan yang boleh mengunggah. Pembuatan folder hanya oleh owner.');
    if (!ctx.botInMaterialGroup || !await ctx.botInMaterialGroup(group)) throw new Error('Bot tidak lagi menjadi anggota grup kelas tujuan.');
  }
  function target(ctx, value) {
    const parts = value.split('|');
    if (parts.length > 2) throw new Error('Format: <judul/nama> | <groupId>.');
    const group = (parts[1] || (GROUP.test(ctx.from) ? ctx.from : '')).trim();
    if (!ctx.isOwner && parts[1] || GROUP.test(ctx.from) && group !== ctx.from) throw new Error('Unggah di grup hanya boleh ke folder grup itu sendiri.');
    return { group, name: parts[0].trim() };
  }
  function unchanged(row) {
    if (revision(row.group) !== row.revision || row.kind === 'upload' && current(row.group)?.id !== row.folder.id) throw new Error('Folder kelas berubah sejak pratinjau. Ajukan ulang; belum ada unggahan yang dimulai.');
    if (row.kind === 'upload' && db.getMaterialBindings().some((item) => item.group !== row.group && item.folder.id === row.folder.id)) throw new Error('Folder sudah digunakan kelas lain. Unggah lintas kelas ditolak.');
  }
  async function scopedFolder(group, folder, signal) {
    const file = await client.getFolder(folder.id, group, signal);
    const foreign = new Set(db.getMaterialBindings().filter((item) => item.group !== group).map((item) => item.folder.id));
    if (foreign.has(file.id) || file.parents?.some((id) => foreign.has(id))) throw new Error('Folder unggah bertumpang tindih dengan kelas lain. Owner perlu memisahkan folder.');
    return file;
  }
  async function answer(socket, ctx, intent) {
    if (intent.action === 'help') return HELP;
    if (!ctx.isOwner && !GROUP.test(ctx.from)) throw new Error('Unggah lewat DM hanya untuk owner; admin mengunggah dari grup kelasnya.');
    const map = pending(socket);
    if (intent.action === 'confirm') {
      const row = TOKEN.test(intent.token) && map.get(intent.token);
      if (!row || row.kind !== intent.kind || row.chat !== ctx.from || !actors(ctx).some((id) => row.actors.includes(id))) throw new Error('Konfirmasi bukan milikmu/chat ini, sudah dipakai, atau kedaluwarsa. Ajukan ulang.');
      // Consume before the first await: concurrent/replayed confirmations cannot repeat a write.
      map.delete(intent.token);
      await permissions(ctx, row.group, row.kind); unchanged(row);
      if (row.kind === 'folder') {
        let made, shared = false;
        try {
          const state = readerClient.status();
          const email = serviceEmail || state.serviceEmail;
          if (!email || !state.configured) throw new Error('Akun baca service account belum siap; owner perlu memasangnya sebelum membuat folder.');
          await permissions(ctx, row.group, row.kind); unchanged(row);
          made = await client.createFolder(row.name, row.group, AbortSignal.timeout(20000));
          await permissions(ctx, row.group, row.kind); unchanged(row);
          await client.shareReader(made.id, row.group, email, AbortSignal.timeout(20000)); shared = true;
          await permissions(ctx, row.group, row.kind); unchanged(row);
          db.setMaterialFolder(row.group, { id: made.id, name: made.name }, row.revision);
          return `Folder materi dibuat dan dihubungkan ke ${row.group}:\n${safeName(made.name)}\nhttps://drive.google.com/drive/folders/${made.id}\n\nAkun baca bot mendapat Viewer saja. Folder/file lama tidak diubah atau dihapus. Admin dapat mengirim .unggah dengan dokumen.`;
        } catch (error) {
          if (made) return `Folder sudah dibuat tetapi belum dihubungkan ke kelas:\nhttps://drive.google.com/drive/folders/${made.id}\n${shared ? 'Izin Viewer akun baca sudah diberikan.' : 'Pemberian izin Viewer belum terkonfirmasi; folder awalnya privat dan owner perlu memeriksa sharing.'}\n${safeFailure(error)}\nOwner perlu merekonsiliasi My Drive; folder tidak dihapus dan folder kelas lama tidak ditimpa.`;
          throw error;
        }
      }
      await scopedFolder(row.group, row.folder, AbortSignal.timeout(10000));
      await permissions(ctx, row.group, row.kind); unchanged(row);
      let bytes;
      try { bytes = await downloadImpl(row.media, AbortSignal.timeout(15000)); validateContent(bytes, row.media); }
      catch (error) { if (bytes) bytes.fill(0); throw error; }
      let receipt;
      try {
        await scopedFolder(row.group, row.folder, AbortSignal.timeout(10000));
        await permissions(ctx, row.group, row.kind); unchanged(row);
        receipt = await client.upload({ folderId: row.folder.id, group: row.group, name: row.name, mimeType: row.media.mimetype, bytes, signal: AbortSignal.timeout(25000) });
      } finally { bytes.fill(0); }
      try { await permissions(ctx, row.group, row.kind); unchanged(row); }
      catch { return `Dokumen SUDAH diunggah ke folder yang disetujui sebelumnya, tetapi izin/keanggotaan atau revisi kelas berubah saat operasi berlangsung.\nhttps://drive.google.com/file/d/${receipt.id}/view\nFolder: https://drive.google.com/drive/folders/${row.folder.id}\nOwner perlu merekonsiliasi pengaturan. Jangan mengunggah ulang; tidak ada file yang dihapus.`; }
      return `Berhasil diunggah ke materi kelas ${row.group}:\n${row.name}\nhttps://drive.google.com/file/d/${receipt.id}/view\nFolder: https://drive.google.com/drive/folders/${row.folder.id}\nTanda terima Drive dikonfirmasi; file asli WhatsApp tidak dihapus.`;
    }
    const selection = target(ctx, intent.value);
    await permissions(ctx, selection.group, intent.kind);
    const status = client.status(); if (!status.configured) throw new Error(status.reason);
    if (map.size >= 64) throw new Error('Terlalu banyak pratinjau unggah; tunggu kedaluwarsa sebelum mencoba lagi.');
    const row = { kind: intent.kind, group: selection.group, chat: ctx.from, actors: actors(ctx), revision: revision(selection.group), expires: clock() + 10 * 60 * 1000, messageId: ctx.msg?.key?.id };
    if (!row.actors.length || !row.messageId) throw new Error('Identitas pesan unggah tidak lengkap. Kirim pesan baru.');
    if (intent.kind === 'folder') {
      if (!ctx.isOwner) throw new Error('Hanya owner boleh membuat folder materi.');
      const state = readerClient.status();
      if (!state.configured || !(serviceEmail || state.serviceEmail)) throw new Error('Akun baca service account belum siap. Owner perlu menyiapkannya sebelum membuat folder.');
      row.name = safeName(selection.name);
    } else {
      const source = documentOf(ctx);
      if (!source?.id) throw new Error('Lampirkan atau balas dokumen asli saat mengirim .unggah.');
      row.sourceMessageId = source.id;
      row.media = mediaMetadata(source.document); row.name = safeName(selection.name || source.document.fileName, row.media.extension);
      const folder = current(row.group);
      if (!folder) throw new Error('Belum ada folder materi kelas. Owner perlu .folder-materi buat dahulu.');
      row.folder = { id: folder.id, revision: folder.revision };
      await scopedFolder(row.group, row.folder, AbortSignal.timeout(10000));
      unchanged(row);
    }
    const token = randomBytes(16).toString('hex'); map.set(token, row);
    const old = current(row.group);
    return intent.kind === 'folder'
      ? `*Pratinjau folder baru — belum dibuat*\nNama: ${row.name}\nGrup: ${row.group}\n${old ? `MENGGANTI pemetaan folder ${safeName(old.name)} (${old.id}). Semua file lama tetap utuh; tidak dipindahkan/dihapus.` : 'Belum ada folder kelas yang terhubung.'}\nFolder baru My Drive hanya dibagikan Viewer ke akun baca bot; anggota kelas bisa membaca lewat bot.\nKonfirmasi dari pengirim dan chat ini: .folder-materi konfirmasi ${token}\nBerlaku 10 menit.`
      : `*Pratinjau unggah — belum diunggah*\nDokumen: ${row.name}\nUkuran: ${row.media.fileLength} byte\nGrup: ${row.group}\nFolder: ${safeName(old.name)}\nhttps://drive.google.com/drive/folders/${row.folder.id}\n\nDokumen ini akan tersedia sebagai materi bagi anggota kelas. Isi baru diunduh dari CDN WhatsApp dan diverifikasi saat konfirmasi; tidak disimpan sambil menunggu.\nKonfirmasi dari pengirim dan chat ini: .unggah konfirmasi ${token}\nBerlaku 10 menit.`;
  }
  async function handleMessage(socket, ctx) {
    const intent = parse(ctx.body); if (!intent) return false;
    let text;
    if (busy) text = 'Satu operasi unggah/folder sedang diproses. Coba lagi sesudahnya; kode belum dipakai.';
    else {
      busy = true;
      try { text = await answer(socket, ctx, intent); }
      catch (error) { text = safeFailure(error); }
      finally { busy = false; }
    }
    await sendText(socket, ctx.from, text, { msg: ctx.msg });
    return true;
  }
  return { handleMessage };
}
function safeFailure(error) {
  const message = String(error?.message || '');
  return /^(?:Unggah|Kredensial unggah|Autentikasi unggah|Token unggah|Drive |Folder |Cakupan |Nama\/grup|Akun baca|Hanya |Bot tidak|Sebut groupId|Format:|Konfirmasi |Dokumen |Metadata unduhan|Signature |Arsip Office|Struktur Office|Direktori Office|Isi arsip|TXT\/MD|Ukuran\/checksum|Unduhan |Terlalu banyak|Identitas pesan|Lampirkan |Belum ada folder)/.test(message)
    ? message : 'Unggah belum dapat dipastikan dengan aman. Jika operasi tulis sudah dimulai, owner perlu memeriksa My Drive sebelum mencoba lagi. Tidak ada file yang dihapus.';
}
const driveUploadAssistant = createDriveUploadAssistant();
module.exports = { createDriveUploadAssistant, driveUploadAssistant, mediaMetadata, validateContent, downloadDocument, safeName };
