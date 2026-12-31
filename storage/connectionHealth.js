const fs = require('fs');
const path = require('path');
const { jakartaNow } = require('./academicTime');

const HEARTBEAT_MS = 60000;
const DOWNTIME_NOTICE_MS = 10 * 60000;
// Pairing codes expire after about two to three minutes. Retry quickly a few
// times for someone standing by, then slow down so WhatsApp is not spammed.
const PAIRING_DELAYS_MS = [0, 5000, 5000, 10 * 60000, 30 * 60000];
const REASONS = {
  logout: 'WhatsApp mengeluarkan perangkat bot (401), lalu bot ditautkan ulang',
  replaced: 'sesi dipakai koneksi lain (440)',
  forbidden: 'WhatsApp menolak akses nomor bot (403)',
  network: 'koneksi ke WhatsApp terputus',
  stopped: 'layanan bot dihentikan atau server dinyalakan ulang'
};

function stamp(value) {
  return jakartaNow(value).format('YYYYMMDD-HHmmss');
}

function duration(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} menit`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 24) return rest ? `${hours} jam ${rest} menit` : `${hours} jam`;
  const days = Math.floor(hours / 24), restHours = hours % 24;
  return restHours ? `${days} hari ${restHours} jam` : `${days} hari`;
}

function formatDowntime({ from, to, reason }) {
  const start = jakartaNow(from), end = jakartaNow(to);
  const sameDay = start.format('YYYY-MM-DD') === end.format('YYYY-MM-DD');
  const range = sameDay
    ? `${start.format('DD/MM HH:mm')}–${end.format('HH:mm')} WIB`
    : `${start.format('DD/MM HH:mm')} – ${end.format('DD/MM HH:mm')} WIB`;
  return [
    '*VClass Bot aktif lagi*',
    `Bot sempat offline ${duration(to - from)} (${range}).`,
    `Penyebab: ${REASONS[reason] || REASONS.stopped}.`,
    'Pengingat yang waktunya sudah lewat selama offline tidak dikirim ulang.'
  ].join('\n');
}

function createConnectionHealth({ directory, sessionDirectory, clock = Date.now, fileSystem = fs } = {}) {
  if (typeof directory !== 'string' || typeof sessionDirectory !== 'string') throw new Error('Direktori kesehatan koneksi wajib diisi.');
  const file = path.join(directory, 'connection-health.json');
  let pairingAttempts = 0;

  function read() {
    try {
      const data = JSON.parse(fileSystem.readFileSync(file, 'utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch { return {}; }
  }
  function write(data) {
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      fileSystem.mkdirSync(directory, { recursive: true });
      fileSystem.writeFileSync(temporary, `${JSON.stringify(data)}\n`, { mode: 0o600 });
      fileSystem.renameSync(temporary, file);
    } catch { try { fileSystem.unlinkSync(temporary); } catch { /* Health data is advisory. */ } }
  }

  return {
    heartbeatMs: HEARTBEAT_MS,
    // Called periodically while connected; downtime is measured from here.
    heartbeat() {
      write({ lastSeen: clock() });
    },
    // The first failure fixes the outage start; a logout stays the reported cause
    // even if later pairing attempts fail for network reasons.
    markDown(reason) {
      const state = read();
      if (!Number.isSafeInteger(state.lastSeen)) return;
      if (state.reason === 'logout' && reason !== 'logout') return;
      write({ lastSeen: state.reason ? state.lastSeen : clock(), reason });
    },
    // Returns the outage to report once, then forgets it.
    takeDowntime() {
      const state = read(), now = clock();
      write({ lastSeen: now });
      if (!Number.isSafeInteger(state.lastSeen) || now - state.lastSeen < DOWNTIME_NOTICE_MS) return null;
      return { from: state.lastSeen, to: now, reason: state.reason || 'stopped' };
    },
    // A logged-out session can never reconnect; keep it for diagnosis only.
    archiveSession() {
      if (!fileSystem.existsSync(sessionDirectory)) return null;
      const target = `${sessionDirectory}.loggedout-${stamp(clock())}`;
      fileSystem.renameSync(sessionDirectory, target);
      return target;
    },
    // Only for credentials that never completed pairing: nothing to preserve.
    discardUnregistered(credentials) {
      if (credentials?.registered) throw new Error('Sesi terdaftar tidak boleh dihapus.');
      fileSystem.rmSync(sessionDirectory, { recursive: true, force: true });
    },
    nextPairingDelay() {
      const delay = PAIRING_DELAYS_MS[Math.min(pairingAttempts, PAIRING_DELAYS_MS.length - 1)];
      pairingAttempts += 1;
      return delay;
    },
    pairingCompleted() { pairingAttempts = 0; }
  };
}

module.exports = { createConnectionHealth, formatDowntime, duration, DOWNTIME_NOTICE_MS };
