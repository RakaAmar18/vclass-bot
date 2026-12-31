const { randomBytes } = require('crypto');
const { personalStore, LIMITS } = require('./personalStore');
const { normalizeIdentity } = require('../identity');
const { jakartaNow, parseDate, parseDeadline, validateTime } = require('./academicTime');
const utilities = require('./naturalUtilities');
const { contextOf } = require('./naturalLanguage');
const { splitText } = require('./textMessages');
const { uploadedSource } = require('./sourceReading');
const { acknowledge } = require('./chatAcknowledge');

const SESSION_MS = 10 * 60 * 1000;
const CONFIRM_MS = 5 * 60 * 1000;
const LABEL = { agenda: 'agenda', note: 'catatan', 'study-target': 'target belajar' };
const PRIVACY = 'Privasi DM: hanya item yang kamu simpan setelah konfirmasi masuk penyimpanan pribadi bot, terpisah dari grup. Chat/riwayat tidak disimpan; konteks jawaban sementara maksimal 10 menit. Data bukan brankas terenkripsi dan operator server dapat mengakses berkas; jangan simpan rahasia. .pribadi ekspor / .pribadi reset hanya untuk data akunmu. Akun nomor dan LID tidak digabung tanpa alias terverifikasi.';
const HELP = `*Asisten Pribadi VClass*\n\n.agenda tambah Judul | 2026-12-01 08:00 WIB | rincian opsional\n.catatan tambah Judul | - | isi catatan\n.target tambah Belajar bab 2 | 2026-12-02 19:00 WIB | rincian\nGunakan tanggal nyata; "-" berarti tanpa pengingat.\n\n.agenda / .catatan / .target: daftar milikmu\n.agenda detail 1 / selesai 1 / buka 1 / hapus 1\n.agenda edit 1 judul Judul baru\n.agenda edit 1 isi Rincian baru\n.agenda edit 1 deadline 2026-12-03 09:00 WIB\nOperasi yang sama berlaku untuk catatan/target. ID bersifat pribadi.\n\nBahasa biasa: "tambah agenda konsultasi besok pukul 08:00" atau "catat catatan pribadi: ide skripsi". Tanggal/jam yang belum jelas akan ditanyakan, bukan ditebak. Perubahan ditinjau lewat pratinjau dan token konfirmasi 5 menit; "batal" membatalkan.\n\n.pribadi daftar / ekspor / reset / bantuan / privasi\nKamu juga dapat bertanya untuk hitungan/soal cerita, pencarian jurnal/web, cuaca, serta membaca dokumen/foto.\n\n${PRIVACY}`;

function identity(ctx) {
  const chat = normalizeIdentity(ctx.from);
  if (!chat) return null;
  const aliases = [...new Set([chat, ...(Array.isArray(ctx.senderAliases) ? ctx.senderAliases : [])].map(normalizeIdentity).filter(Boolean))];
  const phones = aliases.filter((id) => id.endsWith('@s.whatsapp.net'));
  if (phones.length > 1) return null;
  return { actor: phones[0] || chat, chat };
}
function replyId(ctx) {
  let message = ctx.message || ctx.msg?.message;
  for (let i = 0; i < 5; i++) {
    const inner = message?.ephemeralMessage?.message || message?.documentWithCaptionMessage?.message;
    if (!inner) break;
    message = inner;
  }
  return ctx.replyId || contextOf(message).stanzaId || '';
}
function render(item) {
  return `#${item.id ?? 'baru'} · ${LABEL[item.category]} · ${item.done ? 'selesai' : 'aktif'}\n${item.title}\n${item.dueAt || 'Tanpa deadline/pengingat'}${item.text ? `\n${item.text}` : ''}`;
}
function renderList(items) {
  return items.map((item) => render({ ...item, text: '' })).join('\n\n') + '\n\nGunakan detail ID untuk membaca rincian.';
}
async function sendWithin(send) {
  let timer;
  try {
    return await Promise.race([send(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Pengiriman DM melewati batas 15 detik.')), 15000);
    })]);
  } finally { clearTimeout(timer); }
}

// Resolve only an explicit calendar date or explicit relative day, never a
// weekday's guessed occurrence or an unspecified time. All output is validated
// by academicTime in WIB. Partial fields survive clarification in RAM only.
function deadline(value, previous = {}, now) {
  const raw = value.trim().toLowerCase();
  if (/^(?:-|tanpa (?:deadline|pengingat|batas)|tidak ada)$/.test(raw)) return { dueAt: null, parts: {}, complete: true };
  const parts = { ...previous };
  const dateMatches = raw.match(/\b\d{4}-\d{2}-\d{2}\b|\bhari ini\b|\bbesok\b|\blusa\b/g) || [];
  const timeMatches = [...raw.matchAll(/\b(?:(?:jam|pukul)\s*)?(\d{1,2})(?:[:.](\d{2}))?\s*(pagi|siang|sore|malam|wib)?\b/g)]
    .filter((match) => !dateMatches.some((date) => /^\d/.test(date) && match.index >= raw.indexOf(date) && match.index < raw.indexOf(date) + date.length));
  if (dateMatches.length > 1 || timeMatches.length > 1 || /\b(?:atau|bukan|jangan)\b/.test(raw)) throw new Error('Pilih satu tanggal dan jam pasti, bukan beberapa alternatif.');
  if (dateMatches.length) {
    const date = dateMatches[0];
    if (/^\d/.test(date)) {
      const parsed = parseDate(date);
      if (!parsed || !parsed.isValid()) throw new Error('Tanggal pribadi tidak valid.');
      parts.date = parsed.format('YYYY-MM-DD');
    } else parts.date = jakartaNow(now).add(date === 'besok' ? 1 : date === 'lusa' ? 2 : 0, 'days').format('YYYY-MM-DD');
  }
  if (timeMatches.length) {
    const [, hourText, minuteText, period] = timeMatches[0];
    let hour = Number(hourText), minute = Number(minuteText || 0);
    if (hour > 23 || minute > 59 || (period && period !== 'wib' && (hour > 12 || hour < 1))) throw new Error('Jam tidak valid. Gunakan 00:00 sampai 23:59 WIB.');
    if ((hour < 12 && minuteText === undefined && !period) || (hour === 12 && period === 'malam')) {
      delete parts.time;
      return { parts, complete: false, question: 'Jam tersebut belum pasti pagi/malam. Tulis 08:00 atau 20:00 WIB (00:00 untuk tengah malam).' };
    }
    if (hour < 12 && ['siang', 'sore', 'malam'].includes(period)) hour += 12;
    if (hour === 12 && period === 'pagi') hour = 0;
    parts.time = validateTime(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
  }
  if (!dateMatches.length && !timeMatches.length) throw new Error('Tanggal/jam belum dipahami. Gunakan YYYY-MM-DD HH:mm WIB, "besok pukul 08:00", atau "tanpa deadline".');
  if (!parts.date || !parts.time) return { parts, complete: false, question: !parts.date ? 'Tanggalnya kapan? Tulis YYYY-MM-DD atau besok; tanggal tidak ditebak.' : 'Jamnya berapa? Tulis HH:mm WIB, atau "tanpa deadline".' };
  const dueAt = parseDeadline(`${parts.date} ${parts.time} WIB`).format('YYYY-MM-DD HH:mm [WIB]');
  return { dueAt, parts, complete: true };
}
function categoryCommand(body) {
  const match = /^\.(agenda|catatan|target)(?:\s+([\s\S]*))?$/i.exec(body);
  return match ? { category: { agenda: 'agenda', catatan: 'note', target: 'study-target' }[match[1].toLowerCase()], rest: (match[2] || '').trim() } : null;
}
function natural(body, owner) {
  const clean = body.replace(/^(?:(?:tolong|mohon|bot|bantu|aku mau|saya mau)\s+)*/i, '').trim();
  const list = /^(?:lihat|daftar|tampilkan|cek)?\s*(agenda|catatan|target belajar)(?:\s+(?:saya|aku|pribadi))?[.!?]*$/i.exec(clean);
  if (list) return { category: { agenda: 'agenda', catatan: 'note', 'target belajar': 'study-target' }[list[1].toLowerCase()], rest: '' };
  let match = /^(?:tambah(?:kan)?|buat(?:kan)?|simpan|catat(?:kan)?)\s+(agenda|catatan(?: pribadi)?|target belajar)(?:\s+(?:saya|aku|pribadi))?\s*:?\s+([\s\S]+)$/i.exec(clean);
  if (match) return { category: /^agenda$/i.test(match[1]) ? 'agenda' : /^target/i.test(match[1]) ? 'study-target' : 'note', rest: `tambah ${match[2]}` };
  match = /^ingatkan\s+(?:saya|aku)\s+(?:untuk\s+)?([\s\S]+)$/i.exec(clean);
  if (match) return { category: 'agenda', rest: `tambah ${match[1]}` };
  if (!owner) {
    match = /^catat(?:kan)?\s+([\s\S]+)$/i.exec(clean);
    if (match) return { category: 'note', rest: `tambah ${match[1]}` };
  }
  return null;
}
function addFields(category, payload) {
  const segments = payload.split('|').map((part) => part.trim());
  if (segments.length > 3) throw new Error('Gunakan maksimal judul | deadline | rincian.');
  if (!segments[0]) throw new Error('Judul wajib diisi.');
  let title = segments[0], dateText = segments[1], text = segments[2] || '';
  if (segments.length === 1 && category !== 'note') {
    const temporal = /(?:\s+(?:deadline|tenggat|pada))?\s+(?=\d{4}-\d{2}-\d{2}\b|besok\b|lusa\b|hari ini\b|(?:jam|pukul)\s|tanpa (?:deadline|pengingat|batas)\b)/i.exec(title);
    if (temporal) { dateText = title.slice(temporal.index).replace(/^\s*(?:deadline|tenggat|pada)\s+/i, '').trim(); title = title.slice(0, temporal.index).trim(); }
  }
  if (!title || title.length > LIMITS.title || text.length > LIMITS.text) throw new Error('Batas judul 200 dan rincian 4000 karakter.');
  return { data: { category, title, text, dueAt: null }, dateText, needsDate: category !== 'note' || Boolean(dateText && dateText !== '-') };
}

function createPersonalAssistant({ store = personalStore, clock = Date.now, parseUtility = utilities.parseUtility, tools = utilities.createUtilityTools({ clock }) } = {}) {
  const sockets = new WeakMap();
  function sessionFor(socket, actor, chat, now) {
    if (!sockets.has(socket)) sockets.set(socket, new Map());
    const sessions = sockets.get(socket);
    for (const [key, row] of sessions) if (row.expires <= now) sessions.delete(key);
    let session = sessions.get(actor);
    if (!session || session.chat !== chat) {
      if (sessions.size >= 1000) sessions.delete(sessions.keys().next().value);
      session = { chat, expires: now + SESSION_MS, pending: null, context: undefined, contextExpires: 0, replies: new Set(), disclosed: false };
      sessions.set(actor, session);
    }
    session.expires = now + SESSION_MS;
    if (session.contextExpires <= now) session.context = undefined;
    if (session.pending?.expires <= now) session.pending = null;
    return session;
  }
  async function handleMessage(socket, ctx) {
    if (!normalizeIdentity(ctx?.from)) return false;
    const who = identity(ctx);
    if (!who) return true; // Ambiguous authenticated aliases fail closed, never route into group tools.
    const body = typeof ctx.body === 'string' ? ctx.body.trim() : '';
    const command = categoryCommand(body) || natural(body, ctx.isOwner);
    const personal = /^\.(?:pribadi|personal|privasi|bantuan-pribadi)(?:\s|$)/i.test(body);
    const now = Number(clock());
    const session = sessionFor(socket, who.actor, who.chat, now);
    const quoted = replyId(ctx);
    const inherits = !quoted || session.replies.has(quoted) || Boolean(session.context?.messageIds?.includes(quoted));
    const confirm = /^(?:\.(?:agenda|catatan|target|pribadi)\s+)?\.?konfirmasi\s+([a-f0-9]{16})$/i.exec(body);
    const cancel = /^(?:\.(?:agenda|catatan|target|pribadi)\s+)?\.?batal$/i.test(body);
    const pendingAllowed = inherits && session.pending;
    if (ctx.isOwner && !command && !personal && /^\./.test(body) && !(pendingAllowed && (confirm || cancel))) return false;
    if (ctx.isOwner && !command && !personal && !pendingAllowed && (confirm || cancel)) return false;
    const responseIds = [];
    async function send(text, payload) {
      await acknowledge(socket, who.chat, ctx.msg);
      const disclosure = !session.disclosed ? `${PRIVACY}\n\n` : '';
      const payloads = payload ? [payload] : splitText(disclosure + text).map((chunk) => ({ text: chunk }));
      let result;
      for (const part of payloads) {
        result = await sendWithin(() => socket.sendMessage(who.chat, part, ctx.msg ? { quoted: ctx.msg } : undefined));
        session.disclosed = true;
        if (result?.key?.id) {
          session.replies.add(result.key.id);
          responseIds.push(result.key.id);
          if (session.replies.size > 1000) session.replies.delete(session.replies.values().next().value);
        }
      }
      return result;
    }
    async function preview(pending) {
      pending.awaitingDate = false;
      pending.token = randomBytes(8).toString('hex'); pending.expires = now + CONFIRM_MS;
      const description = pending.action === 'add' ? `Simpan item baru:\n${render(pending.data)}`
        : pending.action === 'reset' ? 'Hapus SEMUA item pribadi akunmu (ID berikutnya tetap meningkat).'
          : pending.action === 'remove' ? `Hapus item milikmu:\n${render(store.get(who.actor, pending.id))}`
            : `Ubah item milikmu:\n${render({ ...store.get(who.actor, pending.id), ...pending.patch })}`;
      await send(`*Pratinjau pribadi — belum disimpan*\n${description}\n\nKetik konfirmasi ${pending.token} dalam 5 menit, atau batal. Token hanya berlaku untuk akun dan DM ini.`);
      session.pending = pending;
    }
    async function resolvePending(pending, text) {
      const result = deadline(text, pending.parts, now);
      pending.parts = result.parts;
      if (!result.complete) {
        pending.awaitingDate = true; pending.expires = now + SESSION_MS; pending.token = undefined;
        await send(`${result.question}\nBelum ada perubahan tersimpan. Ketik batal untuk membuang draf.`);
        session.pending = pending; return;
      }
      if (pending.action === 'add') pending.data.dueAt = result.dueAt;
      else pending.patch.dueAt = result.dueAt;
      await preview(pending);
    }
    try {
      if (body.length > 120000) { await send('Pesan terlalu panjang; batas 120.000 karakter. Tidak ada data disimpan.'); return true; }
      if (confirm) {
        const pending = pendingAllowed;
        if (!pending || pending.expires <= now || !pending.token || confirm[1].toLowerCase() !== pending.token) {
          await send('Konfirmasi tidak valid/kedaluwarsa untuk akun, DM, atau pesan ini. Tidak ada perubahan. Buat pratinjau baru.'); return true;
        }
        session.pending = null;
        let result;
        if (pending.action === 'add') result = store.add(who.actor, who.chat, pending.data);
        else if (pending.action === 'update') result = store.update(who.actor, pending.id, pending.patch, who.chat);
        else if (pending.action === 'remove') { store.remove(who.actor, pending.id); await send(`Item pribadi #${pending.id} dihapus.`); return true; }
        else { const count = store.reset(who.actor); session.context = undefined; await send(`${count} item pribadi dihapus. Data grup tidak berubah.`); return true; }
        await send(`Tersimpan pada akun pribadimu:\n${render(result)}`); return true;
      }
      if (cancel) { if (inherits) { session.pending = null; session.context = undefined; } await send(inherits ? 'Draf/konteks pribadi dibatalkan. Item tersimpan tidak berubah.' : 'Balasan ini bukan milik sesi pribadi aktif; tidak ada draf yang diubah.'); return true; }
      if (personal) {
        const operation = body.replace(/^\.(?:pribadi|personal|privasi|bantuan-pribadi)\s*/i, '').toLowerCase();
        if (/^\.(?:privasi|bantuan-pribadi)$/i.test(body) || !operation || /^(?:help|bantuan|privasi)$/.test(operation)) { await send(HELP); return true; }
        if (/^(?:daftar|list)$/.test(operation)) { const rows = store.list(who.actor); await send(rows.length ? renderList(rows) : 'Belum ada item pribadi.'); return true; }
        if (/^(?:ekspor|export)$/.test(operation)) {
          const buffer = Buffer.from(JSON.stringify(store.export(who.actor), null, 2));
          await send('', { document: buffer, mimetype: 'application/json', fileName: 'data-pribadi.json', caption: 'Ekspor item akunmu saja; bukan riwayat chat. Simpan berkas ini secara privat.' }); return true;
        }
        if (operation === 'reset') { await preview({ action: 'reset' }); return true; }
        await send(HELP); return true;
      }
      if (command) {
        const { category, rest } = command;
        if (!rest || /^(?:daftar|list|lihat|semua)$/i.test(rest)) {
          const rows = store.list(who.actor, category);
          await send(rows.length ? renderList(rows) : `Belum ada ${LABEL[category]} pribadi. Gunakan .${category === 'note' ? 'catatan' : category === 'study-target' ? 'target' : 'agenda'} tambah Judul | tanggal jam WIB | rincian.`); return true;
        }
        if (/^(?:help|bantuan|privasi)$/i.test(rest)) { await send(HELP); return true; }
        if (/^(?:reset|ekspor|export)$/i.test(rest)) { await send('Untuk seluruh item pribadimu gunakan .pribadi ekspor atau .pribadi reset. Tidak ada pemilih akun lain.'); return true; }
        const operation = /^(detail|baca|selesai|done|buka|hapus|delete|edit|ubah)\s+(\d+)(?:\s+([\s\S]+))?$/i.exec(rest)
          || (/^\d+$/.test(rest) ? [rest, 'detail', rest] : null);
        if (operation) {
          // IDs are resolved only inside this actor's requested category.
          const action = /^\d+$/.test(rest) ? 'detail' : operation[1].toLowerCase();
          const id = Number(/^\d+$/.test(rest) ? rest : operation[2]);
          const item = store.get(who.actor, id);
          if (item.category !== category) throw new Error('ID ini bukan pada kategori yang diminta.');
          if (action === 'detail' || action === 'baca') { await send(render(item)); return true; }
          if (['hapus', 'delete'].includes(action)) { await preview({ action: 'remove', id }); return true; }
          if (['done', 'selesai', 'buka'].includes(action)) { await preview({ action: 'update', id, patch: { done: action !== 'buka' } }); return true; }
          const field = /^(judul|title|isi|rincian|text|deadline|tenggat)\s+([\s\S]+)$/i.exec(operation[3] || '');
          if (!field) throw new Error('Format edit: .agenda edit 1 judul Judul baru / isi Rincian / deadline YYYY-MM-DD HH:mm WIB.');
          if (/deadline|tenggat/i.test(field[1])) { await resolvePending({ action: 'update', id, patch: {} }, field[2]); return true; }
          const key = /judul|title/i.test(field[1]) ? 'title' : 'text';
          if ((key === 'title' && (!field[2].trim() || field[2].length > LIMITS.title)) || (key === 'text' && field[2].length > LIMITS.text)) throw new Error('Isi perubahan melebihi batas judul/rincian.');
          await preview({ action: 'update', id, patch: { [key]: field[2] } }); return true;
        }
        if (/^(?:tambah|add|simpan|buat)\s+/i.test(rest)) {
          const fields = addFields(category, rest.replace(/^(?:tambah|add|simpan|buat)\s+/i, ''));
          const pending = { action: 'add', data: fields.data };
          if (fields.needsDate) {
            if (fields.dateText) await resolvePending(pending, fields.dateText);
            else { pending.awaitingDate = true; pending.parts = {}; pending.expires = now + SESSION_MS; await send('Tanggal dan jamnya kapan? Contoh besok pukul 08:00 WIB, atau tanpa deadline. Judul baru belum disimpan.'); session.pending = pending; }
          } else await preview(pending);
          return true;
        }
        await send(HELP); return true;
      }
      if (pendingAllowed?.awaitingDate && pendingAllowed.expires > now) {
        // Only date-shaped replies inherit a draft; unrelated requests remain tools.
        if (/^(?:tanggal\s+)?(?:\d{4}-\d{2}-\d{2}|hari ini|besok|lusa|jam\b|pukul\b|\d{1,2}[:.]\d{2}|tanpa\b|-)/i.test(body)) {
          await resolvePending(pendingAllowed, body.replace(/^tanggal\s+/i, '')); return true;
        }
      }
      const previous = !quoted || session.context?.messageIds?.includes(quoted) ? session.context : undefined;
      const source = uploadedSource({ ...ctx, message: ctx.message || ctx.msg?.message });
      const ownedQuote = Boolean(quoted && (session.replies.has(quoted) || session.context?.messageIds?.includes(quoted)));
      let direct = ctx.message || ctx.msg?.message || {};
      for (let i = 0; i < 5; i++) {
        const inner = direct.ephemeralMessage?.message || direct.documentWithCaptionMessage?.message;
        if (!inner) break;
        direct = inner;
      }
      const directMedia = Boolean(direct.imageMessage || direct.documentMessage || direct.viewOnceMessage || direct.viewOnceMessageV2);
      const info = contextOf(direct);
      const botIds = [socket?.user?.id, socket?.user?.lid].map(normalizeIdentity).filter(Boolean);
      const botQuoted = ownedQuote || (quoted && botIds.includes(normalizeIdentity(info.participant)));
      const hasSource = Boolean(directMedia || (!botQuoted && (source.imageMessage || source.documentMessage || source.viewOnceMessage
        || source.viewOnceMessageV2 || source.conversation || source.extendedTextMessage?.text)));
      const intent = await parseUtility(body, previous, { hasSource });
      if (intent) {
        const answer = await tools.answer(intent, { ...ctx, socket }, previous);
        if (!answer || typeof answer.text !== 'string' || !answer.text) throw new Error('Tool tidak menghasilkan jawaban yang dapat ditampilkan.');
        await send(answer.text);
        session.context = answer.context ? { ...answer.context, messageIds: responseIds.slice(-16) } : undefined;
        session.contextExpires = Number(clock()) + SESSION_MS;
        return true;
      }
      const faq = require('./botFaq').answerFaq(body);
      if (faq) {
        await send(faq.text);
        session.context = faq.preserveContext && session.context
          ? { ...session.context, messageIds: responseIds.slice(-16) }
          : { topic: 'faq', id: faq.id, messageIds: responseIds.slice(-16) };
        session.contextExpires = Number(clock()) + SESSION_MS;
        return true;
      }
      if (ctx.isOwner) return false;
      await send(HELP); return true;
    } catch (error) {
      // Store/tool errors never become fabricated success. A failed transport is
      // also contained; its retry must not repeat an already committed mutation.
      try { await send(`Permintaan pribadi belum berhasil: ${error?.message || 'operasi tidak tersedia'}`); } catch { /* Transport unavailable. */ }
      return true;
    }
  }
  return { handleMessage };
}
const personalAssistant = createPersonalAssistant();
module.exports = { createPersonalAssistant, personalAssistant };
