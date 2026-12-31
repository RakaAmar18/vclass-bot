const { personalStore } = require('./personalStore');
const { normalizeIdentity } = require('../identity');

async function acknowledgedWithin(send) {
  let timer;
  try {
    return await Promise.race([send(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Pengiriman pengingat melewati batas 15 detik.')), 15000);
    })]);
  } finally { clearTimeout(timer); }
}

function createPersonalReminders({ store = personalStore, clock = Date.now } = {}) {
  let running = false, cursor = 0;
  async function deliver(socket, now = clock(), connected = () => true) {
    const stats = { due: 0, attempted: 0, acknowledged: 0, delivered: 0, failed: 0, skipped: 0, errors: 0, busy: false };
    if (running) { stats.busy = true; return stats; }
    running = true;
    try {
      let rows;
      try { rows = store.due(now); } catch { stats.errors++; return stats; }
      stats.due = rows.length;
      if (!rows.length) { cursor = 0; return stats; }
      cursor %= rows.length;
      const ordered = rows.slice(cursor).concat(rows.slice(0, cursor));
      const deadline = Date.now() + 25000;
      let considered = 0;
      for (const row of ordered) {
        if (considered >= 5 || Date.now() >= deadline) { stats.skipped += rows.length - considered; break; }
        considered++;
        try {
          const recipient = normalizeIdentity(row.recipient);
          if (!recipient || recipient !== row.recipient || !(await connected()) || typeof socket?.sendMessage !== 'function') {
            stats.skipped++; continue;
          }
          // Recheck after a preceding network await: a user may have edited,
          // deleted, or completed the item while another recipient was sending.
          let current;
          try { current = store.get(row.actor, row.item.id); } catch { stats.skipped++; continue; }
          if (current.done || current.dueAt !== row.item.dueAt || current.remindedAt !== null) { stats.skipped++; continue; }
          stats.attempted++;
          const result = await acknowledgedWithin(() => socket.sendMessage(recipient, { text: `*Pengingat pribadi #${current.id}*\n${current.title}\nWaktu: ${current.dueAt}${current.text ? `\n${current.text}` : ''}\n\nItem belum ditandai selesai. Gunakan .${current.category === 'note' ? 'catatan' : current.category === 'study-target' ? 'target' : 'agenda'} selesai ${current.id}.` }));
          if (typeof result?.key?.id !== 'string' || !result.key.id) throw new Error('Tidak ada tanda terima pengiriman.');
          stats.acknowledged++;
          // At-least-once delivery: the transport ACK precedes the durable ledger.
          // A crash/write failure in this window can repeat a reminder next tick;
          // we never mark a failed/unacknowledged send as delivered or finish it.
          store.acknowledge(row.actor, current.id, current.dueAt, now);
          stats.delivered++;
        } catch { stats.failed++; }
      }
      cursor = (cursor + considered) % rows.length;
      return stats;
    } finally { running = false; }
  }
  return { deliver };
}
const personalReminders = createPersonalReminders();
module.exports = { createPersonalReminders, personalReminders };
