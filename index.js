const path = require('path');
const config = require('./config');
const caseHandler = require('./case');
const { initScheduler, disconnectScheduler, stopScheduler } = require('./cron');
const { ownerIdentity } = require('./identity');
const { createMessageProcessor } = require('./messages');
const { logger } = require('./logger');
const { attachSafePreviews } = require('./linkPreview');
const { protectSignalSessionLogs } = require('./signalPrivacy');
const { initializeWhatsApp } = require('./whatsappInitialization');
const NodeCache = require('node-cache');
const { evaluation } = require('./storage/conversationEvaluation');
const { createConnectionHealth, formatDowntime } = require('./storage/connectionHealth');

let activeSocket;
let startPromise;
let reconnectTimer;
let heartbeatTimer;
let reconnectAttempts = 0;
let shuttingDown = false;
const processor = createMessageProcessor(caseHandler);
const messages = new NodeCache({ stdTTL: 600, checkperiod: 120, maxKeys: 1000, useClones: false });
const groupMetadataCache = new NodeCache({ stdTTL: 300, checkperiod: 60, maxKeys: 200, useClones: false });
const whatsappLogger = logger.child({ subsystem: 'WHATSAPP' }, { level: logger.level === 'trace' ? 'trace' : 'warn' });
const sessionDirectory = path.join(__dirname, 'session');
const health = createConnectionHealth({
  directory: process.env.VCLASS_DATA_DIR || path.join(__dirname, 'database'),
  sessionDirectory
});

function scheduleReconnect(delayMs) {
  if (reconnectTimer || shuttingDown) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startBot().catch((error) => {
      logger.error('[KONEKSI] Gagal menghubungkan:', error);
      reconnectAttempts += 1;
      scheduleReconnect(Math.min(60000, Math.round(2000 * Math.pow(1.5, Math.min(reconnectAttempts - 1, 8)))));
    });
  }, delayMs);
}

function stopHeartbeat() {
  clearInterval(heartbeatTimer);
  heartbeatTimer = undefined;
}

async function startBot() {
  if (startPromise || shuttingDown) return startPromise;
  startPromise = connect().finally(() => { startPromise = null; });
  return startPromise;
}

async function connect() {
  protectSignalSessionLogs();
  const baileys = await import('@whiskeysockets/baileys');
  const { state, saveCreds } = await baileys.useMultiFileAuthState(sessionDirectory);
  const versionInfo = await baileys.fetchLatestBaileysVersion({ timeout: 10000, signal: AbortSignal.timeout(10000) });
  const { version } = versionInfo;
  if (!versionInfo.isLatest) logger.warn('[KONEKSI] Versi terbaru belum dapat diambil; memakai versi bawaan Baileys.');
  if (activeSocket) {
    activeSocket.ev.removeAllListeners();
    activeSocket.end(new Error('Mengganti koneksi lama'));
  }
  const socket = baileys.default({
    version,
    auth: { creds: state.creds, keys: baileys.makeCacheableSignalKeyStore(state.keys, whatsappLogger) },
    logger: whatsappLogger,
    browser: baileys.Browsers.ubuntu('Chrome'),
    printQRInTerminal: !config.usePairingCode,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 30000,
    // Replace the obsolete properties request, retaining privacy and blocklist.
    fireInitQueries: false,
    keepAliveIntervalMs: 25000,
    cachedGroupMetadata: async (jid) => {
      let cached = groupMetadataCache.get(jid);
      if (!cached && socket?.groupMetadata) {
        try {
          cached = await socket.groupMetadata(jid);
          if (cached) groupMetadataCache.set(jid, cached);
        } catch {
          cached = undefined;
        }
      }
      return cached;
    },
    syncFullHistory: false,
    markOnlineOnConnect: false,
    generateHighQualityLinkPreview: false,
    getMessage: async (key) => messages.get(`${key.remoteJid}:${key.id}`)?.message
  });
  attachSafePreviews(socket);
  activeSocket = socket;
  let pairingRequested = false;
  let connectionOpen = false;
  let credentialsWrite = Promise.resolve();
  socket.ev.on('creds.update', () => {
    credentialsWrite = credentialsWrite.then(saveCreds).catch((error) => {
      logger.error('[SESI] Gagal menyimpan sesi:', error);
    });
  });
  socket.ev.on('groups.update', (updates) => {
    for (const update of updates || []) if (update?.id) groupMetadataCache.del(update.id);
  });
  socket.ev.on('group-participants.update', (event) => {
    if (event?.id) groupMetadataCache.del(event.id);
  });
  socket.ev.on('connection.update', (update) => {
    if (activeSocket !== socket || shuttingDown) return;
    if (update.qr && config.usePairingCode && !state.creds.registered && !pairingRequested) {
      pairingRequested = true;
      if (!config.botNumber) {
        logger.error('[PAIRING] Nomor bot belum dikonfigurasi. Isi VCLASS_BOT_NUMBER di .env atau botNumber di config.js, atau set VCLASS_USE_PAIRING_CODE=false untuk scan QR.');
        socket.end(new Error('Nomor bot belum dikonfigurasi'));
        return;
      }
      // QR availability signals that the authentication handshake is ready.
      socket.requestPairingCode(config.botNumber).then((code) => {
        logger.info(`[PAIRING] Kode: ${code} · Buka Perangkat Tertaut di HP bot. Jangan bagikan kode ini.`);
        logger.info('[PAIRING] Kode berlaku sekitar 2 menit. Kode baru dibuat otomatis saat kedaluwarsa.');
      }).catch((error) => {
        logger.error('[PAIRING] Tidak dapat mengambil kode:', error);
        socket.end(error);
      });
    }
    if (update.connection === 'open') {
      connectionOpen = true;
      reconnectAttempts = 0;
      health.pairingCompleted();
      const outage = health.takeDowntime();
      stopHeartbeat();
      heartbeatTimer = setInterval(() => health.heartbeat(), health.heartbeatMs);
      heartbeatTimer.unref?.();
      logger.info('[KONEKSI] WhatsApp terhubung.');
      initializeWhatsApp(socket).then(() => {
        logger.info('[INISIALISASI] Properti server, privasi, dan daftar blokir dimuat.');
      }).catch((error) => {
        logger.error('[INISIALISASI] Gagal memuat konfigurasi WhatsApp:', error);
      }).finally(() => {
        if (activeSocket !== socket || shuttingDown || !connectionOpen) return;
        logger.info('[PENGINGAT] Rekap 07:00 · Praktikum H-15 menit & mulai · Deadline H-1 jam · Semua waktu WIB.');
        initScheduler(socket);
      });
      ownerIdentity(socket).then(({ pn, lid }) => {
        logger.info(lid
          ? '[OWNER] Nomor dan LID terverifikasi.'
          : '[OWNER] Nomor aktif; LID belum terverifikasi. DM LID tetap ditolak.');
        if (!outage || !pn || activeSocket !== socket || !connectionOpen) return;
        socket.sendMessage(pn, { text: formatDowntime(outage) })
          .then(() => logger.info('[KONEKSI] Owner diberi tahu tentang waktu offline.'))
          .catch((error) => logger.warn('[KONEKSI] Pemberitahuan offline ke owner gagal:', error));
      });
    }
    if (update.connection === 'close') {
      connectionOpen = false;
      stopHeartbeat();
      disconnectScheduler(socket);
      const code = update.lastDisconnect?.error?.output?.statusCode;
      const registered = Boolean(state.creds.registered);
      if (code === baileys.DisconnectReason.connectionReplaced) {
        health.markDown('replaced');
        logger.error('[KONEKSI] Sesi digantikan oleh koneksi lain (440). Hentikan bot lain untuk menghindari ban WhatsApp.');
        return;
      }
      if (code === baileys.DisconnectReason.forbidden) {
        health.markDown('forbidden');
        logger.error('[KONEKSI] Akses dilarang oleh WhatsApp (403). Periksa status nomor bot.');
        return;
      }
      if (code === baileys.DisconnectReason.loggedOut && registered) health.markDown('logout');
      else health.markDown('network');
      if (!config.usePairingCode && code === baileys.DisconnectReason.loggedOut) {
        logger.error('[KONEKSI] WhatsApp keluar (401). Tautkan ulang sesi secara manual; sesi tidak dihapus otomatis.');
        return;
      }
      // A logged-out or never-paired session cannot log in again. Retire it and
      // request a fresh pairing code instead of looping on 401 forever. 515 is
      // the normal restart right after a successful pairing and is never retired.
      if (config.usePairingCode && code !== baileys.DisconnectReason.restartRequired
        && (code === baileys.DisconnectReason.loggedOut || !registered)) {
        const delayMs = health.nextPairingDelay();
        credentialsWrite.then(() => {
          if (activeSocket !== socket || shuttingDown) return;
          socket.ev.removeAllListeners();
          if (registered) {
            const archived = health.archiveSession();
            logger.error(`[KONEKSI] WhatsApp keluar (401). Sesi lama disimpan di ${archived ? path.basename(archived) : 'tidak ada'}; bot akan meminta kode pairing baru.`);
          } else {
            health.discardUnregistered(state.creds);
            logger.warn('[PAIRING] Pairing belum selesai atau kode kedaluwarsa; sesi kosong diganti.');
          }
          if (delayMs) logger.info(`[PAIRING] Kode baru diminta dalam ${Math.round(delayMs / 1000)} detik.`);
          scheduleReconnect(delayMs);
        }).catch((error) => {
          logger.error('[KONEKSI] Sesi tidak dapat diganti; bot tidak akan mencoba ulang otomatis:', error);
        });
        return;
      }
      reconnectAttempts += 1;
      const delayMs = Math.min(60000, Math.round(2000 * Math.pow(1.5, Math.min(reconnectAttempts - 1, 8))));
      logger.warn(`[KONEKSI] Terputus (${code || 'tanpa kode'}); mencoba menghubungkan kembali dalam ${(delayMs / 1000).toFixed(1)} detik (upaya ${reconnectAttempts}).`);
      scheduleReconnect(delayMs);
    }
  });
  socket.ev.on('messages.upsert', (event) => {
    if (activeSocket !== socket || shuttingDown) return;
    for (const msg of event.messages || []) {
      // Group messages that arrive without content usually failed decryption.
      if (!msg?.message && !msg?.key?.fromMe && String(msg?.key?.remoteJid || '').endsWith('@g.us')) {
        logger.warn(`[PESAN] Pesan grup tidak dapat dibaca (${event.type}, stub ${msg?.messageStubType ?? '-'}${msg?.messageStubParameters?.[0] ? `: ${String(msg.messageStubParameters[0]).slice(0, 60)}` : ''}).`);
      }
      if (!msg?.message || !msg.key?.id) continue;
      if (messages.getStats().keys >= 1000) messages.del(messages.keys()[0]);
      messages.set(`${msg.key.remoteJid}:${msg.key.id}`, msg);
    }
    processor.process(socket, event).catch((error) => logger.error('[PESAN] Gagal memproses pesan:', error));
  });
  return socket;
}

function stopBot() {
  shuttingDown = true;
  clearTimeout(reconnectTimer);
  stopHeartbeat();
  stopScheduler();
  evaluation.stopMaintenance();
  processor.close();
  messages.close();
  groupMetadataCache.close();
  if (activeSocket) {
    activeSocket.ev.removeAllListeners();
    activeSocket.end(new Error('Bot dihentikan'));
  }
}

if (require.main === module) {
  logger.info('[STARTUP] VCLASS BOT · Asisten kelas WhatsApp');
  logger.info('[KONEKSI] Menghubungkan ke WhatsApp…');
  evaluation.startMaintenance();
  process.once('SIGINT', () => { stopBot(); process.exit(0); });
  process.once('SIGTERM', () => { stopBot(); process.exit(0); });
  startBot().catch((error) => { logger.error('[STARTUP] Bot tidak dapat dimulai:', error); stopBot(); process.exitCode = 1; });
}

module.exports = { startBot, stopBot };
