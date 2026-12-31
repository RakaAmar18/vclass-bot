const fs = require('fs');
const path = require('path');
const os = require('os');
const config = require('./config');
const keywords = require('./storage/promoKeywords');
const { resolveSender, findParticipant, isAdmin, normalizeIdentity } = require('./identity');
const { logger } = require('./logger');
const { plainText, codeBlock } = require('./storage/chatPresentation');
const { dashboard, readButtonReply } = require('./storage/dashboard');
const { naturalAssistant } = require('./storage/naturalConversation');
const { acknowledge, isTestRunner } = require('./storage/chatAcknowledge');
const { evaluation } = require('./storage/conversationEvaluation');
const { calculate } = require('./storage/calculator');
const { botIdentities } = require('./storage/naturalLanguage');
const { personalAssistant } = require('./storage/personalAssistant');
const { driveUploadAssistant } = require('./storage/driveUpload');
const dataDirectory = process.env.VCLASS_DATA_DIR || path.join(__dirname, 'database');

const allowedHosts = ['vclass.co.id', 'github.com', 'github.io', 'githubusercontent.com',
  'drive.google.com', 'docs.google.com', 'classroom.google.com', 'zoom.us', 'meet.google.com'];
let autoread = false;

function unwrap(message) {
  let viewOnce = false;
  for (let depth = 0; depth < 6; depth++) {
    if (message?.viewOnceMessage || message?.viewOnceMessageV2 || message?.viewOnceMessageV2Extension) viewOnce = true;
    const inner = message?.ephemeralMessage?.message || message?.viewOnceMessage?.message
      || message?.viewOnceMessageV2?.message || message?.viewOnceMessageV2Extension?.message
      || message?.documentWithCaptionMessage?.message;
    if (!inner) break;
    message = inner;
  }
  const result = message || {};
  if (viewOnce) return { ...result, viewOnceMessage: result.viewOnceMessage || { message: result } };
  return result;
}

function textOf(message) {
  message = unwrap(message);
  return String(message.conversation || message.extendedTextMessage?.text
    || message.imageMessage?.caption || message.videoMessage?.caption
    || message.documentMessage?.caption || '')
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim();
}

function readToggle(name, group) {
  const file = path.join(dataDirectory, `${name}.json`);
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Struktur data tidak valid');
    return data[group] === true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw new Error(`Pengaturan ${name} tidak dapat dibaca; data tidak direset. ${error.message}`);
  }
}

function writeToggle(name, group, value) {
  const file = path.join(dataDirectory, `${name}.json`);
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Struktur pengaturan tidak valid');
  if (value) data[group] = true; else delete data[group];
  fs.mkdirSync(dataDirectory, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}

function blockedLink(text) {
  const links = text.match(/https?:\/\/[^\s<>()]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>()]*)?/gi) || [];
  return links.some((link) => {
    try {
      const host = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`).hostname.toLowerCase();
      return !(host.endsWith('.ac.id') || host.endsWith('.edu')
        || allowedHosts.some((domain) => host === domain || host.endsWith(`.${domain}`)));
    } catch { return true; }
  });
}

function duration(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${Math.floor(minutes / 1440)} hari ${Math.floor(minutes / 60) % 24} jam ${minutes % 60} menit`;
}

async function handleMessage(socket, msg) {
  const { handleAcademicCommand, sendText } = require('./academic');
  const from = msg?.key?.remoteJid || '';
  const isGroup = from.endsWith('@g.us');
  if (!msg?.message || msg.key.fromMe
    || !(isGroup || from.endsWith('@s.whatsapp.net') || from.endsWith('@lid'))) return;
  const resolvedSender = await resolveSender(socket, msg);
  if (!resolvedSender.sender) return;
  const { isOwner } = resolvedSender;
  const message = unwrap(msg.message);
  const body = textOf(message);
  const prefix = (config.prefa || []).filter(Boolean).find((item) => body.startsWith(item));
  const commandText = prefix ? body.slice(prefix.length).trim() : '';
  const match = commandText.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const command = (match?.[1] || '').toLowerCase();
  const payload = match?.[2]?.trim() || '';
  const args = payload ? payload.split(/\s+/) : [];
  const evaluationContext = { from, msg, sender: resolvedSender.sender, senderAliases: resolvedSender.aliases };
  const reply = (text, mentions) => sendText(socket, from, text, { msg, mentions, onSent: (sent) => evaluation.linkReply(socket, evaluationContext, sent?.key) });
  let contextPromise;
  const context = () => {
    if (!isGroup) return Promise.resolve(null);
    if (!contextPromise) contextPromise = socket.groupMetadata(from).then((metadata) => {
      const participants = metadata?.participants;
      if (!Array.isArray(participants)) throw new Error('Data anggota grup tidak tersedia.');
      const self = [socket.user?.id, socket.user?.lid].map(normalizeIdentity).filter(Boolean);
      return {
        metadata, participants,
        senderIsAdmin: isAdmin(findParticipant(participants, resolvedSender.aliases)),
        botIsAdmin: isAdmin(findParticipant(participants, self))
      };
    });
    return contextPromise;
  };
  try {
    if (!isGroup && isOwner && (['unggah', 'folder-materi'].includes(command) || await driveUploadAssistant.handleMessage(socket, {
      socket, from, msg, isOwner, sender: resolvedSender.sender, senderAliases: resolvedSender.aliases,
      body, message,
      isGroupAdmin: async (target, aliases) => {
        const metadata = await socket.groupMetadata(target);
        if (!Array.isArray(metadata?.participants)) throw new Error('Keanggotaan grup belum dapat diverifikasi.');
        return isAdmin(findParticipant(metadata.participants, aliases));
      },
      botInMaterialGroup: async (target) => {
        const metadata = await socket.groupMetadata(target);
        if (!Array.isArray(metadata?.participants)) return false;
        return Boolean(findParticipant(metadata.participants, botIdentities(socket)));
      }
    }))) {
      if (['unggah', 'folder-materi'].includes(command)) {
        await acknowledge(socket, from, msg);
        await driveUploadAssistant.handleMessage(socket, {
          socket, from, msg, isOwner, sender: resolvedSender.sender, senderAliases: resolvedSender.aliases,
          body, message,
          isGroupAdmin: async (target, aliases) => {
            const metadata = await socket.groupMetadata(target);
            if (!Array.isArray(metadata?.participants)) throw new Error('Keanggotaan grup belum dapat diverifikasi.');
            return isAdmin(findParticipant(metadata.participants, aliases));
          },
          botInMaterialGroup: async (target) => {
            const metadata = await socket.groupMetadata(target);
            if (!Array.isArray(metadata?.participants)) return false;
            return Boolean(findParticipant(metadata.participants, botIdentities(socket)));
          }
        });
      }
      return;
    }
    // Student DMs enter only the isolated private assistant, never class/admin routing.
    if (!isGroup) {
      const mentioned = !command ? require('./storage/naturalLanguage').mentionRequest(socket, message, body) : null;
      const dmBody = mentioned !== null ? mentioned : body;
      const handled = await personalAssistant.handleMessage(socket, {
        socket, from, msg, sender: resolvedSender.sender, senderAliases: resolvedSender.aliases,
        isOwner, body: dmBody, message
      });
      if (handled || !isOwner) return;
    }
    if (autoread) {
      try { await socket.readMessages([msg.key]); }
      catch (error) { logger.error('[AUTO-READ] Gagal menandai pesan terbaca:', error); }
    }
    if (isGroup) {
      const link = readToggle('antilink', from) && blockedLink(body);
      const promo = readToggle('antipromosi', from) && keywords.some((word) => body.toLowerCase().includes(word));
      if ((link || promo) && !isOwner) {
        const group = await context();
        if (!group.senderIsAdmin) {
          if (!group.botIsAdmin) await reply('*Moderasi belum dapat berjalan*\n\nJadikan bot admin agar dapat menghapus pesan.');
          else {
            await socket.sendMessage(from, { delete: msg.key });
            await reply(`*Pesan dihapus*\n\nAlasan: ${link ? 'tautan di luar daftar yang diizinkan' : 'kata kunci promosi'}.`);
          }
          return;
        }
      }
    }
    const buttonReply = readButtonReply(message);
    const dashboardContext = {
      socket, from, msg, isOwner, sender: resolvedSender.sender, senderAliases: resolvedSender.aliases,
      isGroupAdmin: async (target, aliases) => {
        const metadata = await socket.groupMetadata(target);
        if (!Array.isArray(metadata?.participants)) throw new Error('Keanggotaan grup belum dapat diverifikasi.');
        return isAdmin(findParticipant(metadata.participants, aliases));
      },
      botInMaterialGroup: async (target) => {
        const metadata = await socket.groupMetadata(target);
        if (!Array.isArray(metadata?.participants)) return false;
        return Boolean(findParticipant(metadata.participants, botIdentities(socket)));
      },
      openMenu: (section) => dashboard.open(socket, dashboardContext, section),
      execute: async (line, selectedGroup, executionOptions = {}) => {
        const parsed = /^\.([^\s]+)(?:\s+([\s\S]*))?$/.exec(line);
        if (!parsed) throw new Error('Format tindakan bot tidak valid.');
        const selectedCommand = parsed[1];
        let selectedPayload = parsed[2] || '';
        if (!isGroup && selectedGroup) selectedPayload += ` | ${selectedGroup}`;
        const replies = [];
        const handled = await handleAcademicCommand({
          socket, msg, from, command: selectedCommand, payload: selectedPayload, isGroup, isOwner,
          sender: resolvedSender.sender, senderAliases: resolvedSender.aliases,
          readCourse: executionOptions.course, readSearch: executionOptions.search, onReadRecords: executionOptions.onRecords,
          readRange: executionOptions.range, onReadCourses: executionOptions.onCourses,
          previewTaskEdit: executionOptions.previewEdit, expectedTask: executionOptions.expectedTask,
          onTaskEdited: executionOptions.onEdited,
          onEvaluationIssue: () => evaluation.failure(socket, evaluationContext),
          canManage: async () => (await context())?.senderIsAdmin === true,
          respond: async (text) => { replies.push(text); }
        });
        if (!handled) throw new Error('Tindakan dashboard tidak dikenal.');
        return replies;
      }
    };
    if (buttonReply) {
      await acknowledge(socket, from, msg, isTestRunner ? 0 : 350);
      if (!buttonReply.invalid && await naturalAssistant.handleReply(socket, dashboardContext, buttonReply)) return;
      if (buttonReply.invalid || !await dashboard.dispatch(socket, dashboardContext, buttonReply)) {
        await reply('Pilihan tombol tidak dikenali. Ketik .start untuk membuka dashboard baru.');
      }
      return;
    }
    if (['jurnal', 'cari', 'baca', 'ocr'].includes(command)) {
      await acknowledge(socket, from, msg);
      const requests = { jurnal: `cari jurnal ${payload}`, cari: `cari web ${payload}`, baca: `baca ${payload || 'ini'}`, ocr: 'ocr' };
      await naturalAssistant.handleUtilityCommand(socket, { ...dashboardContext, body, message }, requests[command]);
      return;
    }
    if (isGroup && ['agenda', 'catatan', 'target', 'pribadi', 'personal'].includes(command)) {
      await reply('Agenda, catatan dan target pribadi hanya lewat DM ke bot. Kirim .pribadi di DM; data pribadi tidak ditampilkan atau disimpan dari grup.');
      return;
    }
    if (['unggah', 'folder-materi'].includes(command)) {
      await acknowledge(socket, from, msg);
      await driveUploadAssistant.handleMessage(socket, { ...dashboardContext, body, message });
      return;
    }
    if (!command && isGroup) {
      const naturalLanguage = require('./storage/naturalLanguage');
      const info = naturalLanguage.contextOf(message);
      const mentions = Array.isArray(info.mentionedJid) ? info.mentionedJid.length : 0;
      const tagged = naturalLanguage.mentionRequest(socket, message, body) !== null;
      if (mentions || tagged || info.stanzaId) {
        logger.info(`[CHAT] Grup · ${tagged ? 'tag bot' : mentions ? `menyebut ${mentions} orang, bukan bot` : 'balasan pesan'} · ${Object.keys(message)[0] || '-'}`);
      }
    }
    if (!command && isGroup) {
      const mentioned = require('./storage/naturalLanguage').mentionRequest(socket, message, body);
      if (mentioned !== null && await driveUploadAssistant.handleMessage(socket, { ...dashboardContext, body: mentioned, message })) return;
    }
    if (command === 'materi') {
      await acknowledge(socket, from, msg);
      await naturalAssistant.handleMaterialCommand(socket, { ...dashboardContext, body, message }, payload);
      return;
    }
    if (command === 'faq') {
      await acknowledge(socket, from, msg);
      await naturalAssistant.handleClassFaqCommand(socket, { ...dashboardContext, body, message }, payload);
      return;
    }
    if (!command && await naturalAssistant.handleMessage(socket, { ...dashboardContext, body, message })) return;
    if (command) await acknowledge(socket, from, msg);
    if (command && !['evaluasi', 'salah'].includes(command)) {
      evaluation.remember(socket, evaluationContext, body, { kind: 'command', action: command });
    }
    const menuSections = { '': 'home', tugas: 'tasks', praktikum: 'practicum', pj: 'pj', alias: 'aliases', evaluasi: 'evaluation', admin: 'more', owner: 'owner', dasar: 'utilities', moderasi: 'moderation' };
    if (['start', 'dashboard', 'menu'].includes(command) && Object.hasOwn(menuSections, payload.toLowerCase())) {
      await dashboard.open(socket, dashboardContext, menuSections[payload.toLowerCase()]);
      return;
    }
    const addSections = {
      'tugas-add': 'task-form', tugasadd: 'task-regular', tugasharian: 'task-daily',
      'praktikum-add': 'practicum-form', praktikumadd: 'practicum-form',
      'pj-add': 'guide:pj-add', 'pj-del': 'guide:pj-del',
      'alias-add': 'guide:alias-add', 'alias-del': 'guide:alias-del',
      salah: 'guide:salah',
      'tugas-edit': 'guide:tugas-edit', 'tugas-done': 'guide:tugas-done', 'tugas-del': 'guide:tugas-del',
      'praktikum-edit': 'guide:praktikum-edit', 'praktikum-skip': 'guide:praktikum-skip',
      'praktikum-on': 'guide:praktikum-on', 'praktikum-off': 'guide:praktikum-off', 'praktikum-del': 'guide:praktikum-del'
    };
    if (!payload && Object.hasOwn(addSections, command)) {
      await dashboard.open(socket, dashboardContext, addSections[command]);
      return;
    }
    if (!command) {
      if (!isGroup && isOwner && body) {
        await acknowledge(socket, from, msg);
        await reply('Halo! Di DM owner, kamu bisa memakai asisten pribadi (.pribadi / .agenda / .catatan / .target), riset jurnal/web, kalkulator/soal cerita, OCR, atau membuka pengelolaan kelas lewat .start / .menu.');
      }
      return;
    }
    logger.info(`[PERINTAH] ${isGroup ? 'Grup' : 'Owner DM'} · .${/^[a-z][a-z0-9-]{0,31}$/.test(command) ? command : '(tidak dikenal)'}`);
    if (await handleAcademicCommand({ socket, msg, command, args, payload, isGroup, isOwner,
      chooseGroup: () => dashboard.open(socket, dashboardContext, 'groups'),
      onEvaluationIssue: () => evaluation.failure(socket, evaluationContext),
      canManage: async () => (await context())?.senderIsAdmin === true,
      sender: resolvedSender.sender, senderAliases: resolvedSender.aliases, from })) return;

    const ownerCommands = new Set(['bc', 'broadcast', 'listgc', 'join', 'leave', 'autoread']);
    if (ownerCommands.has(command) && !isOwner) {
      await reply('*Akses ditolak*\n\nPerintah ini hanya untuk owner bot.');
      return;
    }
    const adminCommands = new Set(['kick', 'promote', 'demote', 'tagall', 'hidetag', 'ht', 'antilink', 'antipromosi']);
    let group;
    if (adminCommands.has(command)) {
      if (!isGroup) { await reply('*Khusus grup*\n\nJalankan perintah ini di grup yang ingin dikelola.'); return; }
      group = await context();
      if (!isOwner && !group.senderIsAdmin) {
        await reply('*Akses ditolak*\n\nHanya admin grup atau owner yang dapat menjalankan perintah ini.'); return;
      }
    }
    switch (command) {
      case 'ping': {
        const start = Date.now();
        const memory = process.memoryUsage().rss / 1024 / 1024;
        let diskLine = 'Disk: tidak didukung sistem operasi ini';
        try {
          const disk = await fs.promises.statfs(__dirname);
          diskLine = `Disk: ${(disk.bavail * disk.bsize / 1024 ** 3).toFixed(1)} / ${(disk.blocks * disk.bsize / 1024 ** 3).toFixed(1)} GB tersedia`;
        } catch (error) {
          if (!['ENOSYS', 'ENOTSUP'].includes(error.code)) throw error;
        }
        await reply([
          '*VCLASS BOT · Status*', '', 'Pong! Bot aktif.', '',
          '*Bot*', '',
          `Waktu proses: ${Date.now() - start} ms (bukan latensi jaringan)`,
          `Uptime bot: ${duration(process.uptime())}`,
          `RAM proses: ${memory.toFixed(1)} MB`,
          `Node.js: ${process.version}`, '',
          '*Sistem*', '',
          `Uptime sistem: ${duration(os.uptime())}`,
          `RAM sistem: ${((os.totalmem() - os.freemem()) / 1024 ** 3).toFixed(1)} / ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB terpakai`,
          diskLine, `CPU: ${os.availableParallelism()} prosesor logis`,
          `Sistem: ${os.platform()} ${os.arch()}`
        ].join('\n'));
        break;
      }
      case 'calc': {
        try {
          const result = calculate(payload);
          await reply(`*Kalkulator*\n\n${plainText(result.expression)}\nHasil: *${result.text}*`);
        } catch (error) {
          await reply(`*Perhitungan tidak valid*\n\n${error.message}\n\nContoh:\n${codeBlock('.calc (25 * 4) / 2')}`);
        }
        break;
      }
      case 'owner':
        await reply(config.ownerNumber
          ? `*Kontak owner*\n\nNama: ${plainText(config.ownerName)}\nWhatsApp: https://wa.me/${config.ownerNumber}`
          : `*Kontak owner*\n\nNama: ${plainText(config.ownerName)}\nNomor WhatsApp owner belum dikonfigurasi.`);
        break;
      case 'id':
        await reply(isGroup ? `*Identitas grup*\n\n${plainText(from)}` : `*Khusus grup*\n\nJalankan di grup:\n${codeBlock('.id')}\n\nDaftar semua grup bot:\n${codeBlock('.listgc')}`);
        break;
      case 'tagall':
      case 'hidetag':
      case 'ht': {
        if (!payload) { await reply(`*Teks pengumuman belum diisi*\n\nFormat:\n${codeBlock(`.${command} <pesan>`)}\n\nContoh:\n${codeBlock(`.${command} Jangan lupa membawa modul praktikum.`)}`); break; }
        const mentions = group.participants.map((p) => p.id).filter(Boolean);
        const tags = command === 'tagall' ? `\n\n${mentions.map((jid) => `@${jid.split('@')[0]}`).join('\n')}` : '';
        await reply(`*Pengumuman kelas*\n\n${payload}${tags}`, mentions);
        break;
      }
      case 'kick':
      case 'promote':
      case 'demote': {
        if (!group.botIsAdmin) { await reply('*Bot belum menjadi admin*\n\nJadikan bot admin sebelum mengubah anggota grup.'); break; }
        const info = message.extendedTextMessage?.contextInfo || {};
        const targetId = info.mentionedJid?.[0] || info.participant;
        const target = findParticipant(group.participants, [targetId]);
        if (!target) { await reply(`*Anggota tidak ditemukan*\n\nFormat:\n${codeBlock(`.${command} @anggota`)}\n\nAtau balas pesan anggota dengan perintah:\n${codeBlock(`.${command}`)}`); break; }
        if (target.admin === 'superadmin') { await reply('*Tindakan ditolak*\n\nPembuat grup tidak dapat diubah oleh bot.'); break; }
        const self = findParticipant([target], [socket.user?.id, socket.user?.lid]);
        if (self) { await reply('*Tindakan ditolak*\n\nBot tidak dapat mengubah atau mengeluarkan dirinya sendiri melalui perintah ini.'); break; }
        if (command === 'kick' && isAdmin(target)) { await reply('*Tindakan ditolak*\n\nAdmin grup tidak dapat dikeluarkan melalui perintah ini.'); break; }
        if ((command === 'promote' && isAdmin(target)) || (command === 'demote' && !isAdmin(target))) {
          await reply(command === 'promote' ? '*Tidak ada perubahan*\n\nAnggota tersebut sudah menjadi admin.' : '*Tidak ada perubahan*\n\nAnggota tersebut bukan admin.'); break;
        }
        const results = await socket.groupParticipantsUpdate(from, [target.id], command === 'kick' ? 'remove' : command);
        if (!results?.length || results.some((item) => String(item.status) !== '200')) {
          throw new Error('WhatsApp menolak perubahan anggota. Periksa izin bot dan status anggota.');
        }
        const action = { kick: 'dikeluarkan dari grup', promote: 'dijadikan admin', demote: 'diturunkan menjadi anggota' }[command];
        await reply(`*Anggota diperbarui*\n\n@${target.id.split('@')[0]} berhasil ${action}.`, [target.id]);
        break;
      }
      case 'antilink':
      case 'antipromosi': {
        const title = command === 'antilink' ? 'Antilink' : 'Antipromosi';
        const option = args[0]?.toLowerCase();
        if (!option || option === 'status') {
          await reply(`*Moderasi · ${title}*\n\nStatus: ${readToggle(command, from) ? 'aktif' : 'nonaktif'}\n${command === 'antilink' ? 'Tautan VClass, Drive, Docs, Classroom, Meet, Zoom, GitHub, .ac.id dan .edu diizinkan.' : 'Deteksi berdasarkan kata kunci; dapat salah mendeteksi konteks akademik.'}\n\nAktifkan:\n${codeBlock(`.${command} on`)}\n\nNonaktifkan:\n${codeBlock(`.${command} off`)}`); break;
        }
        if (!['on', 'off'].includes(option) || args.length !== 1) { await reply(`*Pilihan tidak valid*\n\nGunakan salah satu perintah:\n${codeBlock(`.${command} on`)}\n\natau\n${codeBlock(`.${command} off`)}`); break; }
        if (option === 'on' && !group.botIsAdmin) { await reply('*Bot belum menjadi admin*\n\nJadikan bot admin sebelum mengaktifkan moderasi.'); break; }
        writeToggle(command, from, option === 'on');
        await reply(`*Moderasi diperbarui*\n\n${title}: *${option === 'on' ? 'aktif' : 'nonaktif'}* untuk grup ini.`);
        break;
      }
      case 'listgc': {
        const groups = await socket.groupFetchAllParticipating();
        const list = Object.entries(groups);
        await reply(`*Grup bot · ${list.length} grup*\n\n${list.map(([id, item], index) => `${index + 1}. *${plainText(item.subject || 'Tanpa nama')}*\n\nAnggota: ${item.participants?.length ?? '-'}\nID: ${plainText(id)}`).join('\n\n') || 'Bot belum bergabung di grup mana pun.'}`);
        break;
      }
      case 'join': {
        let invite;
        try {
          const url = new URL(payload);
          if (url.protocol === 'https:' && url.hostname === 'chat.whatsapp.com'
            && /^\/[A-Za-z0-9]{10,}$/.test(url.pathname)) invite = url.pathname.slice(1);
        } catch { /* A malformed URL is user input, not a connection failure. */ }
        if (!invite) { await reply(`*Link undangan tidak valid*\n\nFormat:\n${codeBlock('.join <link-undangan-WhatsApp>')}\n\nGunakan link https://chat.whatsapp.com/... dari admin grup.`); break; }
        await socket.groupAcceptInvite(invite);
        await reply('*Undangan diproses*\n\nWhatsApp menerima permintaan bergabung. Jika grup memakai persetujuan, tunggu admin menyetujui.');
        break;
      }
      case 'leave':
        if (!isGroup) { await reply(`*Khusus grup*\n\nJalankan di grup yang akan ditinggalkan:\n${codeBlock('.leave')}`); break; }
        await reply('*Bot keluar dari grup*\n\nData tugas dan jadwal tetap tersimpan. Pengingat berhenti selama bot tidak berada di grup.');
        await socket.groupLeave(from);
        break;
      case 'autoread':
        if (!['on', 'off'].includes(payload.toLowerCase())) { await reply(`*Pengaturan auto-read*\n\nHanya untuk grup dan DM owner; kembali nonaktif setelah restart.\n\nAktifkan:\n${codeBlock('.autoread on')}\n\nNonaktifkan:\n${codeBlock('.autoread off')}`); break; }
        autoread = payload.toLowerCase() === 'on';
        await reply(`*Auto-read diperbarui*\n\nStatus: ${autoread ? 'aktif' : 'nonaktif'}\nBerlaku hanya untuk grup dan DM owner. Reset saat bot restart.`);
        break;
      case 'bc':
      case 'broadcast': {
        const info = message.extendedTextMessage?.contextInfo || {};
        const quoted = unwrap(info.quotedMessage);
        const noTag = /(?:^|\s)notag$/i.test(payload);
        const text = payload.replace(/(?:^|\s)notag$/i, '').trim() || textOf(quoted);
        let image;
        if (quoted.imageMessage) {
          const { downloadMediaMessage } = await import('@whiskeysockets/baileys');
          image = await downloadMediaMessage({ key: { remoteJid: from, id: info.stanzaId, participant: info.participant }, message: quoted }, 'buffer', {}, { reuploadRequest: socket.updateMediaMessage });
        }
        if (!text && !image) { await reply(`*Pesan broadcast belum diisi*\n\nFormat:\n${codeBlock('.bc <pesan> [notag]')}\n\nContoh:\n${codeBlock('.bc Pengumpulan laporan diperpanjang. notag')}\n\nAtau balas teks/gambar dengan perintah:\n${codeBlock('.bc')}\n\nTanpa notag, semua anggota disebut.`); break; }
        const groups = Object.entries(await socket.groupFetchAllParticipating());
        await reply(`*Broadcast dimulai*\n\nTujuan: ${groups.length} grup.\n${noTag ? 'Tanpa mention massal.' : 'Semua anggota akan disebut.'}`);
        let success = 0;
        let failed = 0;
        for (const [id, metadata] of groups) {
          try {
            const mentions = noTag ? [] : (metadata.participants || []).map((p) => p.id).filter(Boolean);
            if (image) {
              await socket.sendMessage(id, { image, caption: text.length <= 1000 ? text : undefined, mentions });
              if (text.length > 1000) await sendText(socket, id, text);
            } else await sendText(socket, id, text, { mentions });
            success++;
          } catch (error) { failed++; logger.error('[BROADCAST] Gagal mengirim ke satu grup:', error); }
          if (id !== groups[groups.length - 1][0]) {
            const delay = isTestRunner ? 0 : (2500 + Math.floor(Math.random() * 2500));
            if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
          }
        }
        await reply(`*Broadcast selesai*\n\nTerkirim: ${success} grup\nGagal: ${failed} grup`);
        break;
      }
      default:
        evaluation.signal(socket, evaluationContext, 'unknown', body, { kind: 'unknown' });
        await reply(`*Perintah tidak dikenal*\n\nDaftar perintah dan contoh penggunaan:\n${codeBlock('.menu')}`);
    }
  } catch (error) {
    evaluation.failure(socket, evaluationContext);
    logger.error('[PERINTAH] Perintah gagal:', error);
    await reply(`*Perintah belum berhasil*\n\n${plainText(error.message)}\n\nPeriksa format:\n${codeBlock('.menu')}\n\nJika tetap gagal, hubungi owner.`);
  }
}

module.exports = handleMessage;
