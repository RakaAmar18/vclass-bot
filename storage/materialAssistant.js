const { randomBytes } = require('node:crypto');
const database = require('../database/dbManager');
const { createMaterialLibrary, clean, linkOf } = require('./materialLibrary');
const { folderId, FOLDER } = require('./driveClient');

const HELP = '*Materi kelas dari Drive*\n\n.materi status\n.materi hubungkan <tautan folder> · admin mengajukan\n.materi periksa <kode> · owner lewat DM\n.materi setujui <kode> · owner lewat DM\n.materi lepas · admin/owner\n.materi cari <judul/kata kunci>\n.materi rangkum <judul/kata kunci>\n.materi tanya <pertanyaan/istilah>\n\nFile asli tetap di Drive. Pencarian hanya pada folder kelas ini. Menyetujui folder berarti mengizinkan materinya ditampilkan kepada anggota grup WhatsApp, bukan mengikuti akun Google tiap anggota.';
function parseMaterials(input, previous, { hasSource = false } = {}) {
  if (typeof input !== 'string' || input.length > 1000) return null;
  const text = input.trim().replace(/[?!]+$/, '').replace(/^(?:(?:tolong|mohon|bantu|coba|bisa(?:kah)?)\s+)+/i, '');
  if (previous?.topic === 'materials-request' && /^(?:batal|batalkan)$/i.test(text)) return { action: 'batal', token: previous.token };
  if (/^(?:jangan|batal(?:kan)?|tidak usah)\b/i.test(text)) return null;
  if (previous?.topic === 'material-folder-input' && /^https:\/\/\S+$/i.test(text)) return { action: 'request', value: text };
  const setup = /^(?:hubungkan|sambungkan|atur|daftarkan)\s+(?:folder\s+)?(?:materi|(?:google\s+)?drive|gdrive)(?:\s+(?:kelas|grup)(?:\s+ini)?)?(?:\s+(https:\/\/\S+))?$/i.exec(text);
  if (setup) return { action: 'request', value: setup[1] || '' };
  if (previous?.topic === 'materials' && /^(?:(?:buka|pilih|lihat|nomor|no)\s+)?[1-5]$/i.test(text)) return { action: 'select', index: Number(text.match(/[1-5]/)[0]) - 1 };
  if (previous?.topic === 'materials' && previous.file && /^(?:jadi|buat|ringkas(?:kan)?|rangkum(?:kan)?)\s+[1-7]\s+poin$/i.test(text)) return { action: 'resummary', count: Number(text.match(/[1-7]/)[0]) };
  if (previous?.topic === 'materials' && !hasSource && /^(?:rangkum|ringkas)(?:kan)?(?:\s+materi)?\s+(?:ini|itu)$/i.test(text)) {
    if (previous.file) return { action: 'resummary', count: 5 };
    if (previous.choices?.length === 1) return { action: 'select', index: 0, mode: 'summary' };
    return { action: 'choose-summary' };
  }
  if (previous?.topic === 'materials' && previous.file && /^(?:apa|apakah|bagaimana|kenapa|mengapa|jelaskan)\b/i.test(text)
    && !/\b(?:tugas|praktikum|jadwal|pj|deadline|tenggat)\b/i.test(text)) return { action: 'question-current', query: text };
  const attach = /^(?:hubungkan|sambungkan|daftarkan)\s+(?:folder\s+)?(?:materi\s+)?(https:\/\/\S+)$/i.exec(text);
  if (attach) return { action: 'request', value: attach[1] };
  if (/^(?:status|cek)\s+(?:folder\s+)?materi$/i.test(text)) return { action: 'status' };
  const search = /^(?:cari(?:kan)?|temukan|lihat|ada)\s+(?:materi|dokumen|file)\s+(.+)$/i.exec(text);
  if (search) return { action: 'search', query: search[1].replace(/\s+(?:nggak|gak|ga|tidak|ya|dong)$/i, ''), mode: 'link' };
  const summary = /^(?:rangkum|ringkas)(?:kan)?\s+materi\s+(.+)$/i.exec(text);
  if (summary && !hasSource && !/^(?:ini|itu)$/i.test(summary[1])) return { action: 'search', query: summary[1], mode: 'summary' };
  const question = /^(?:(?:menurut|berdasarkan|dari)\s+materi|tanya\s+materi)\s+(.+)$/i.exec(text);
  if (question) return { action: 'search', query: question[1], mode: 'quote' };
  return null;
}
function parseCommand(payload) {
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(String(payload || '').trim());
  const action = (match?.[1] || 'bantuan').toLowerCase(), value = (match?.[2] || '').trim();
  if (['status', 'lepas'].includes(action)) return { action };
  if (action === 'hubungkan') return { action: 'request', value };
  if (['periksa', 'setujui', 'tolak', 'batal'].includes(action)) return { action, token: value };
  if (['cari', 'rangkum', 'tanya'].includes(action)) return { action: 'search', query: value, mode: action === 'cari' ? 'link' : action === 'rangkum' ? 'summary' : 'quote' };
  if (action === 'buka' && /^[1-5]$/.test(value)) return { action: 'select', index: Number(value) - 1 };
  return { action: 'help' };
}

function createMaterialAssistant({ db = database, library = createMaterialLibrary({ db }), clock = Date.now } = {}) {
  const sockets = new WeakMap(); let busy = 0;
  function pending(socket) {
    if (!sockets.has(socket)) sockets.set(socket, new Map());
    const map = sockets.get(socket);
    for (const [key, value] of map) if (value.expires <= clock()) map.delete(key);
    return map;
  }
  const folder = (group) => db.getGroupSettings(group).materialFolder || null;
  async function administrator(ctx, group = ctx.from, aliases = ctx.senderAliases || [ctx.sender]) {
    return Boolean(ctx.isGroupAdmin && await ctx.isGroupAdmin(group, aliases));
  }
  function contextFor(found, mode, query) {
    return { topic: 'materials', folder: found.folder, choices: found.results, mode, query };
  }
  async function open(group, choice, context, mode = context.mode, count = 5) {
    if (!choice) return { text: 'Pilih nomor materi yang ditampilkan; pilihan tidak ditebak.', context };
    let result;
    if (mode === 'summary') result = await library.summary(group, choice.id, context.folder, count);
    else if (mode === 'quote') result = await library.excerpt(group, choice.id, context.folder, context.query);
    else {
      // Access and membership are rechecked even for an old selected link.
      const latest = await library.metadata(group, choice.id, context.folder);
      result = { text: `*${clean(latest.file.name)}*\n${linkOf(latest.file)}\n\nAkses tautan mengikuti izin Google Drive. Untuk mengutip isinya, gunakan .materi tanya <istilah>.`, folder: latest.folder };
    }
    return { text: result.text, context: { ...context, folder: result.folder, file: choice, mode } };
  }
  async function answer(socket, ctx, intent, previous) {
    if (intent.action === 'help') return { text: HELP };
    const ownerAction = ['periksa', 'setujui', 'tolak'].includes(intent.action);
    if (ownerAction) {
      if (!ctx.isOwner || ctx.from.endsWith('@g.us')) return { text: 'Peninjauan/persetujuan folder hanya melalui DM owner bot. Kode yang terlihat di grup tidak memberi hak persetujuan.' };
    } else if (!/^\d+(?:-\d+)?@g\.us$/.test(ctx.from)) return { text: 'Jalankan fitur materi di grup kelas yang dimaksud. DM owner hanya untuk meninjau/menyetujui kode pengajuan.' };
    if (busy >= 2) return { text: 'Dua permintaan materi sedang diproses. Coba lagi sesudahnya.' };
    busy++;
    try {
      if (!ownerAction && (!ctx.botInMaterialGroup || !await ctx.botInMaterialGroup(ctx.from))) throw new Error('Bot tidak lagi mengikuti grup kelas ini.');
      if (intent.action === 'batal') {
        const map = pending(socket), request = map.get(intent.token);
        const aliases = [ctx.sender, ...(ctx.senderAliases || [])];
        if (!request || request.group !== ctx.from || !ctx.isOwner && !request.requester.some((id) => aliases.includes(id))) return { text: 'Pengajuan ini bukan milikmu atau sudah tidak tersedia.' };
        map.delete(intent.token);
        return { text: 'Pengajuan materi dibatalkan. Folder grup tidak berubah.' };
      }
      if (intent.action === 'status') {
        const state = library.status(), current = folder(ctx.from);
        return { text: `*Materi grup ini*\n\n${current ? clean(current.name) + '\nhttps://drive.google.com/drive/folders/' + current.id : 'Belum ada folder yang disetujui.'}\n${state.configured ? 'Kredensial baca tersedia; izin file tetap diperiksa setiap permintaan.' : state.reason}\n\n${HELP}` };
      }
      if (intent.action === 'request') {
        if (!ctx.isOwner && !await administrator(ctx)) return { text: 'Hanya admin grup/owner yang boleh mengajukan folder materi.' };
        const state = library.status();
        if (!state.configured) return { text: `${state.reason}\n\nOwner menyiapkan akun baca bot sekali saja. Admin tiap kelas cukup menyiapkan folder, membagikannya sebagai Viewer ke akun baca, lalu mengirim tautannya di grup ini. Jangan kirim password atau JSON rahasia ke WhatsApp.` };
        if (!intent.value) return {
          text: 'Siapkan folder khusus kelas ini dan bagikan sebagai Viewer ke ' + (state.serviceEmail || 'akun baca bot yang diberikan owner') + '.\n\nKirim tautan foldernya lewat mention atau reply pesan ini. File asli tetap di Drive; folder tidak otomatis dipakai kelas lain. Owner akan meninjau pengajuannya lewat DM.',
          context: { topic: 'material-folder-input' }
        };
        const id = folderId(intent.value);
        if (db.getMaterialBindings().some((row) => row.group !== ctx.from && row.folder.id === id)) throw new Error('Folder ini sudah ditetapkan untuk grup lain. Tidak boleh dibaca lintas kelas.');
        const map = pending(socket); if (map.size >= 100) throw new Error('Terlalu banyak pengajuan yang belum ditinjau. Coba lagi nanti.');
        const token = randomBytes(12).toString('hex');
        map.set(token, { group: ctx.from, id, requester: [...new Set([ctx.sender, ...(ctx.senderAliases || [])])], requesterOwner: ctx.isOwner,
          previousRevision: folder(ctx.from)?.revision || null, expires: clock() + 30 * 60 * 1000 });
        // No Drive metadata is disclosed to the requester before owner review.
        return { text: `Pengajuan folder dicatat. Belum ada folder/data yang diubah.\n\nKode: ${token}\nOwner bot: DM .materi periksa ${token}, lalu .materi setujui ${token}.\nBerlaku 30 menit. Folder yang disetujui boleh dibaca anggota grup WhatsApp ini; jangan ajukan folder pribadi.\nBatal: .materi batal ${token}`, context: { topic: 'materials-request', token } };
      }
      if (ownerAction) {
        const map = pending(socket), request = /^[a-f0-9]{24}$/.test(intent.token || '') && map.get(intent.token);
        if (!request || request.running) return { text: 'Pengajuan tidak tersedia, kedaluwarsa, atau sedang diproses. Minta admin mengajukan ulang.' };
        if (intent.action === 'tolak') { map.delete(intent.token); return { text: 'Pengajuan ditolak. Folder grup tidak berubah.' }; }
        request.running = true;
        try {
          if (!ctx.botInMaterialGroup || !await ctx.botInMaterialGroup(request.group)) throw new Error('Bot tidak lagi mengikuti grup pengajuan.');
          if (!request.requesterOwner && !await administrator(ctx, request.group, request.requester)) throw new Error('Admin pengaju tidak lagi memiliki izin. Pengajuan harus dibuat ulang.');
          if ((folder(request.group)?.revision || null) !== request.previousRevision) throw new Error('Folder grup berubah sejak pengajuan. Ajukan ulang.');
          const meta = await library.drive.get(request.id, AbortSignal.timeout(10000));
          if (meta.mimeType !== FOLDER || meta.trashed || meta.capabilities?.canListChildren !== true) throw new Error('Folder tidak dapat didaftar dengan akses baca bot. Periksa sharing service account.');
          if (intent.action === 'periksa') {
            request.reviewed = { id: meta.id, name: meta.name, until: clock() + 10 * 60 * 1000 };
            return { text: `*Tinjau folder materi*\n\nGrup: ${request.group}\nFolder: ${clean(meta.name)}\nhttps://drive.google.com/drive/folders/${meta.id}\n\nPastikan folder memang milik kelas tersebut dan isinya boleh dikutip ke seluruh grup. Setujui: .materi setujui ${intent.token}` };
          }
          if (!request.reviewed || request.reviewed.until <= clock() || request.reviewed.id !== meta.id || request.reviewed.name !== meta.name) throw new Error('Tinjau ulang melalui .materi periksa <kode> sebelum menyetujui.');
          if (!ctx.botInMaterialGroup || !await ctx.botInMaterialGroup(request.group)
            || !request.requesterOwner && !await administrator(ctx, request.group, request.requester)) throw new Error('Keanggotaan/izin pengaju berubah saat diperiksa.');
          if (map.get(intent.token) !== request) throw new Error('Pengajuan sudah dibatalkan saat diperiksa.');
          db.setMaterialFolder(request.group, { id: meta.id, name: meta.name }, request.previousRevision);
          library.clear(request.group); map.delete(intent.token);
          return { text: `Folder ${clean(meta.name)} disetujui untuk grup ${request.group}. Admin dapat memakai .materi status; anggota dapat mencari materi. Tidak ada file asli yang disalin permanen ke VPS.` };
        } finally { request.running = false; }
      }
      if (intent.action === 'lepas') {
        if (!ctx.isOwner && !await administrator(ctx)) return { text: 'Hanya admin grup/owner yang boleh melepas folder materi.' };
        const current = folder(ctx.from);
        db.setMaterialFolder(ctx.from, null, current?.revision || null); library.clear(ctx.from);
        return { text: 'Folder dilepas dari grup ini dan cache teks dibersihkan. File asli di Google Drive tidak diubah/dihapus.' };
      }
      if (intent.action === 'search') {
        const found = await library.search(ctx.from, intent.query);
        if (!found.results.length) return { text: 'Belum menemukan materi yang cocok di folder kelas ini. Coba judul/matkul/kata kunci lain; tidak mencari folder kelas lain.' };
        const context = contextFor(found, intent.mode, intent.query);
        if (found.results.length === 1 && intent.mode !== 'link') return await open(ctx.from, found.results[0], context);
        return { text: '*Materi yang cocok di grup ini*\n\n' + found.results.map((file, index) => `${index + 1}. ${clean(file.name)}${file.coursePath ? ' · ' + clean(file.coursePath) : ''}\n${file.link}`).join('\n\n')
          + (found.truncated ? '\n\nAda hasil lain; perjelas kata kunci.' : '') + '\n\nBalas nomor dengan mention bot atau reply pesan ini. Tautan tetap mengikuti izin Google Drive.', context };
      }
      if (intent.action === 'choose-summary') return { text: 'Materi nomor berapa yang ingin dirangkum? Balas nomor dari daftar tadi.', context: { ...previous, mode: 'summary' } };
      if (intent.action === 'question-current') {
        if (previous?.topic !== 'materials' || !previous.file) return { text: 'Pilih materi dahulu agar sumber kutipannya jelas.' };
        return await open(ctx.from, previous.file, { ...previous, query: intent.query }, 'quote');
      }
      if (intent.action === 'select') {
        if (previous?.topic !== 'materials') return { text: 'Cari materi dahulu; nomor pilihan milik percakapanmu sendiri di grup ini.' };
        return await open(ctx.from, previous.choices[intent.index], previous, intent.mode || previous.mode);
      }
      if (intent.action === 'resummary') {
        if (previous?.topic !== 'materials' || !previous.file) return { text: 'Pilih materi yang akan diringkas dahulu.' };
        return await open(ctx.from, previous.file, previous, 'summary', intent.count);
      }
      return { text: HELP };
    } catch (error) {
      const message = String(error.message || '');
      return { context: intent.action === 'request' && previous?.topic === 'material-folder-input' ? previous : undefined, text: /^(?:Akses|Autentikasi|Kredensial|Folder|Materi|Pengaturan|Pemilik|Sebut|Tinjau|Bot tidak|Admin pengaju|Keanggotaan|Versi|Belum ada kutipan|Daftar Drive|Hasil pencarian|Pencarian materi|Isi yang|Teks materi|Kuota Drive|Layanan Drive|Terlalu banyak|Pengajuan|PDF|Pemrosesan PDF|Satu PDF|Kalimat|Teks PDF|Gunakan)/.test(message)
        ? message : 'Materi belum dapat diproses dengan aman. Coba lagi atau minta owner memeriksa akses Drive. Tidak ada jawaban yang ditebak.' };
    } finally { busy--; }
  }
  return { parse: parseMaterials, command: parseCommand, answer };
}

module.exports = { createMaterialAssistant, parseMaterials };
