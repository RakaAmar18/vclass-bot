const cron = require('node-cron');
const defaultDatabase = require('./database/dbManager');
const {
  TIMEZONE, DAY_NAMES_ID, jakartaNow, normalizeDay, parseDeadline, scheduleOccurrence
} = require('./storage/academicTime');
const { splitText } = require('./storage/textMessages');
const { taskText, scheduleText } = require('./academic');
const { logger: defaultLogger } = require('./logger');
const { plainText } = require('./storage/chatPresentation');
const { isTestRunner } = require('./storage/chatAcknowledge');
const { buildDigestQuote } = require('./storage/announcementQuote');
const { personalReminders } = require('./storage/personalReminders');

function digestLabel(value) {
  return plainText(value).replace(/[_*~`]/g, ' ').replace(/\s+/g, ' ').trim();
}

function compareTasks(a, b) {
  const first = parseDeadline(a.deadline);
  const second = parseDeadline(b.deadline);
  const timeDifference = (first ? first.valueOf() : Infinity) - (second ? second.valueOf() : Infinity);
  if (timeDifference && !Number.isNaN(timeDifference)) return timeDifference;
  return a.matkul.localeCompare(b.matkul, 'id') || a.judul.localeCompare(b.judul, 'id') || a.id.localeCompare(b.id, 'id', { numeric: true });
}

function createScheduler({
  database = defaultDatabase, clock = () => new Date(), logger = defaultLogger,
  getParticipatingGroups = (sock) => {
    if (typeof sock.groupFetchAllParticipating !== 'function') throw new Error('Socket tidak menyediakan pemeriksaan keanggotaan grup.');
    return sock.groupFetchAllParticipating();
  }
} = {}) {
  let currentSock = null;
  let job = null;
  let running = null;
  const throttled = new WeakMap();

  function activeTasks(groupId, now) {
    return database.getTasks(groupId).filter((entry) => {
      const deadline = parseDeadline(entry.deadline);
      if (!deadline || now.isBefore(deadline)) return true;
      database.doneTask(groupId, entry.id);
      return false;
    }).sort(compareTasks);
  }

  function buildDailyDigestText(groupId, value = clock()) {
    const now = jakartaNow(value);
    const date = now.format('YYYY-MM-DD');
    const today = DAY_NAMES_ID[now.day()];
    const schedules = database.getSchedules(groupId).filter((entry) =>
      normalizeDay(entry.day) === today && entry.skipUntil !== date
    ).sort((a, b) => a.startTime.localeCompare(b.startTime) || a.id.localeCompare(b.id, 'id', { numeric: true }));
    const tasks = activeTasks(groupId, now);
    if (schedules.length === 0 && tasks.length === 0) return null;

    const regular = tasks.filter((entry) => entry.type === 'reguler');
    const dueToday = regular.filter((entry) => parseDeadline(entry.deadline)?.format('YYYY-MM-DD') === date);
    const upcoming = regular.filter((entry) => parseDeadline(entry.deadline)?.format('YYYY-MM-DD') !== date);
    const daily = tasks.filter((entry) => entry.type === 'harian');
    const sections = [
      ['⏳ *Deadline hari ini*', dueToday],
      ['⏳ *Tenggat terdekat*', upcoming],
      ['🔁 *Rutin harian*', daily]
    ];
    const visible = sections.flatMap(([, entries]) => entries).slice(0, 5);
    const visibleIds = new Set(visible.map((entry) => entry.id));
    const lines = ['── ☀️ VCLASS · REKAP PAGI ──\n' + now.format('dddd, DD MMMM YYYY')];
    for (const [heading, entries] of sections) {
      const shown = entries.filter((entry) => visibleIds.has(entry.id));
      if (!shown.length) continue;
      lines.push(heading);
      for (const entry of shown) {
        const deadline = parseDeadline(entry.deadline);
        const time = deadline
          ? deadline.format(deadline.year() === now.year() ? 'D MMM · HH.mm' : 'D MMM YYYY · HH.mm')
          : 'Sampai dinyatakan selesai';
        const label = entry.type === 'harian' && deadline ? `Batas akhir: ${time}` : time;
        lines.push(`*${digestLabel(entry.id)} · ${digestLabel(entry.matkul)}*\n${digestLabel(entry.judul)}\n${label}`);
      }
    }
    if (tasks.length > visible.length) {
      lines.push(`Ada ${tasks.length - visible.length} tugas lainnya — ketik .tugas semua`);
    }
    lines.push('🔬 *Praktikum hari ini*');
    if (!schedules.length) lines.push('Tidak ada jadwal.');
    for (const entry of schedules) {
      lines.push(`*${digestLabel(entry.id)} · ${digestLabel(entry.matkul)}*\n${entry.startTime.replace(':', '.')}–${entry.endTime.replace(':', '.')} · ${digestLabel(entry.room)}`);
    }
    const actions = [];
    if (visible.length) actions.push(`Detail & link: .tugas ${visible[0].id}`);
    if (tasks.length) actions.push('Semua tugas: .tugas semua');
    if (schedules.length) actions.push('Detail praktikum: .praktikum');
    if (actions.length) lines.push(actions.join('\n'));
    lines.push('vclass.co.id · Semua waktu WIB');
    return lines.join('\n\n');
  }


  function reminderKey(kind, group, id, occurrence, startTime = '') {
    return JSON.stringify([kind, group, id, occurrence, startTime]);
  }

  function eventsForGroup(group, now) {
    const events = [];
    const date = now.format('YYYY-MM-DD');
    // Catch up the daily digest after reconnect, but never send yesterday's.
    if (now.hour() >= 7) {
      const text = buildDailyDigestText(group, now);
      if (text) events.push({ kind: 'digest', key: reminderKey('digest', group, '', date), text });
    }

    const schedules = database.getSchedules(group).sort((a, b) => a.startTime.localeCompare(b.startTime) || a.id.localeCompare(b.id, 'id', { numeric: true }));
    for (const entry of schedules) {
      // Tomorrow must also be examined: a 00:10 Tuesday class has its H-15
      // reminder at 23:55 Monday, with Tuesday's skip date and ledger key.
      for (const offset of [0, 1]) {
        const occurrenceDay = now.clone().startOf('day').add(offset, 'days');
        const occurrenceDate = occurrenceDay.format('YYYY-MM-DD');
        if (normalizeDay(entry.day) !== DAY_NAMES_ID[occurrenceDay.day()] || entry.skipUntil === occurrenceDate) continue;
        const start = scheduleOccurrence(entry, occurrenceDate);
        const [endHour, endMinute] = entry.endTime.split(':').map(Number);
        const end = start.clone().hour(endHour).minute(endMinute);
        const warningAt = start.clone().subtract(15, 'minutes');
        if (!now.isBefore(warningAt) && now.isBefore(start)) {
          const remaining = Math.max(1, Math.ceil(start.diff(now) / 60000));
          events.push({
            kind: 'h15', key: reminderKey('h15', group, entry.id, occurrenceDate, entry.startTime),
            text: [
              '*Praktikum segera mulai*',
              `Dimulai dalam ${remaining} menit.`,
              scheduleText(entry, occurrenceDate, { occurrence: true })
            ].join('\n\n')
          });
        }
        // A failed/offline start alert may retry while the class is ongoing;
        // its text does not falsely claim a late delivery is exactly on time.
        if (!now.isBefore(start) && now.isBefore(end)) {
          events.push({
            kind: 'start', key: reminderKey('start', group, entry.id, occurrenceDate, entry.startTime),
            text: [
              '*Praktikum berlangsung*',
              scheduleText(entry, occurrenceDate, { occurrence: true })
            ].join('\n\n')
          });
        }
      }
    }

    for (const entry of activeTasks(group, now)) {
      const deadline = parseDeadline(entry.deadline);
      if (!deadline || now.isBefore(deadline.clone().subtract(1, 'hour')) || !now.isBefore(deadline)) continue;
      const remaining = Math.max(1, Math.ceil(deadline.diff(now) / 60000));
      events.push({
        kind: 'deadline', key: reminderKey('deadline', group, entry.id, deadline.toISOString()),
        text: [
          '*Pengingat deadline*',
          `Deadline dalam ${remaining} menit.`,
          taskText(entry, now)
        ].join('\n\n')
      });
    }
    return events;
  }

  async function deliverDue(sock, value, connected) {
    const result = { sent: 0, skipped: 0, errors: [] };
    const now = jakartaNow(value);
    let delivered;
    let groups;
    try {
      delivered = database.pruneReminderDeliveries(now);
      groups = database.getAllTrackedGroups();
    } catch (error) {
      result.errors.push({ kind: 'storage', error });
      logger.error('[SCHEDULER] Gagal membaca penyimpanan pengingat:', error.message);
      return result;
    }
    // Determine pending work locally before spending a WhatsApp query.
    const pending = new Map();
    for (const group of groups) {
      try {
        const events = eventsForGroup(group, now).filter((event) => {
          if (!Object.prototype.hasOwnProperty.call(delivered, event.key)) return true;
          result.skipped += 1;
          return false;
        });
        if (events.length) pending.set(group, {
          events, destination: database.getGroupSettings(group).announcementGroup || group
        });
      } catch (error) {
        result.errors.push({ group, kind: 'storage', error });
        logger.error('[SCHEDULER] Gagal menyiapkan pengingat:', error.message);
      }
    }
    if (!pending.size || !connected()) return result;
    const cooldown = throttled.get(sock);
    if (cooldown && now.valueOf() < cooldown.until) {
      result.errors.push({ kind: 'membership', error: cooldown.error });
      return result;
    }
    let participating;
    let membershipMetadata = {};
    try {
      const membership = await getParticipatingGroups(sock);
      if (membership instanceof Set) participating = membership;
      else if (Array.isArray(membership)) participating = new Set(membership);
      else if (membership && typeof membership === 'object') {
        participating = new Set(Object.keys(membership));
        membershipMetadata = membership;
      }
      else throw new Error('Daftar keanggotaan grup tidak valid.');
      throttled.delete(sock);
    } catch (error) {
      const rateLimited = error?.output?.statusCode === 429 || /rate-overlimit/.test(error.message || '');
      if (rateLimited) {
        const attempts = (cooldown?.attempts || 0) + 1;
        const minutes = Math.min(30, 5 * 2 ** Math.min(attempts - 1, 3));
        throttled.set(sock, { attempts, until: now.valueOf() + minutes * 60000, error });
        logger.error(`[SCHEDULER] WhatsApp membatasi permintaan grup; coba lagi dalam ${minutes} menit:`, error.message);
      } else {
        logger.error('[SCHEDULER] Gagal memeriksa keanggotaan grup:', error.message);
      }
      result.errors.push({ kind: 'membership', error });
      return result;
    }
    for (const [group, { events, destination }] of pending) {
      if (!connected()) return result;
      if (!participating.has(group)) { result.skipped += 1; continue; }
      if (!participating.has(destination)) {
        const error = new Error('Bot tidak mengikuti grup tujuan pengumuman; tidak ada pengiriman ke grup asal sebagai pengganti.');
        result.errors.push({ group, kind: 'destination', error });
        logger.error('[SCHEDULER] Tujuan pengumuman tidak tersedia:', error.message);
        continue;
      }
      for (const event of events) {
        if (!connected()) return result;
        if (Object.prototype.hasOwnProperty.call(delivered, event.key)) { result.skipped += 1; continue; }
        if (!isTestRunner && result.sent > 0) {
          const jitter = 800 + Math.floor(Math.random() * 700);
          await new Promise((resolve) => setTimeout(resolve, jitter));
        }
        try {
          const text = destination === group ? event.text
            : `*Dari: ${digestLabel(membershipMetadata[group]?.subject || group)}*\nJalankan perintah detail di grup asal.\n\n${event.text}`;
          const chunks = splitText(text);
          const quoted = event.kind === 'digest' ? buildDigestQuote() : null;
          for (let index = 0; index < chunks.length; index += 1) {
            if (!connected()) return result;
            const currentDestination = database.getGroupSettings(group).announcementGroup || group;
            if (currentDestination !== destination) throw new Error('Tujuan pengumuman berubah saat pengiriman; sisa pesan menunggu tick berikutnya.');
            const chunkKey = chunks.length === 1 ? event.key : destination === group
              ? JSON.stringify([event.key, 'chunk', index])
              : JSON.stringify([event.key, 'destination', destination, 'chunk', index]);
            if (Object.prototype.hasOwnProperty.call(delivered, chunkKey)) continue;
            await sock.sendMessage(destination, { text: chunks[index] }, quoted ? { quoted } : undefined);
            // Ack-before-ledger has an unavoidable at-least-once crash window.
            // Recording each part also lets large digests resume after failure.
            database.markReminderDelivered(chunkKey, now);
            delivered[chunkKey] = now.toISOString();
          }
          if (chunks.length > 1) {
            database.markReminderDelivered(event.key, now);
            delivered[event.key] = now.toISOString();
          }
          result.sent += 1;
        } catch (error) {
          result.errors.push({ group, kind: event.kind, error });
          logger.error(`[SCHEDULER] Gagal mengirim/menyimpan pengingat ${event.kind}:`, error.message);
        }
      }
    }
    return result;
  }

  function tick(sock, value, connected) {
    if (!sock || typeof sock.sendMessage !== 'function') return Promise.reject(new Error('Socket WhatsApp tidak tersedia.'));
    if (running) return running;
    running = deliverDue(sock, value, connected).finally(() => { running = null; });
    return running;
  }

  function runDueReminders(sock, now = clock()) {
    return tick(sock, now, () => true);
  }

  async function liveTick() {
    const sock = currentSock;
    if (!sock) return;
    const connected = () => currentSock === sock;
    const now = clock();
    const results = await Promise.allSettled([
      tick(sock, now, connected),
      personalReminders.deliver(sock, now.valueOf(), connected)
    ]);
    for (const result of results) if (result.status === 'rejected') {
      logger.error('[SCHEDULER] Tick pengingat gagal:', result.reason?.message || 'layanan tidak tersedia');
    }
  }

  function initScheduler(sock) {
    if (!sock || typeof sock.sendMessage !== 'function') throw new Error('Socket WhatsApp tidak tersedia.');
    currentSock = sock;
    if (!job) job = cron.schedule('* * * * *', liveTick, { timezone: TIMEZONE, noOverlap: true });
    liveTick();
    return { stop: stopScheduler, disconnect: disconnectScheduler };
  }

  function disconnectScheduler(sock) {
    // A delayed close event from an old socket must not disable its replacement.
    if (sock && currentSock !== sock) return;
    currentSock = null;
  }

  function stopScheduler() {
    currentSock = null;
    if (job) {
      job.stop();
      job.destroy();
      job = null;
    }
  }

  return { initScheduler, runDueReminders, buildDailyDigestText, stopScheduler, disconnectScheduler };
}

module.exports = { ...createScheduler(), createScheduler };
