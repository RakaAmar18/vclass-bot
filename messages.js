const NodeCache = require('node-cache');
const { logger: defaultLogger } = require('./logger');

function createMessageProcessor(handler, { logger = defaultLogger } = {}) {
  const seen = new NodeCache({ stdTTL: 600, checkperiod: 120, maxKeys: 10000, useClones: false });
  const queues = new Map();
  async function process(socket, event, store) {
    // History sync (append) must not replay old mutating commands.
    if (event?.type !== 'notify') return;
    const work = [];
    for (const msg of event.messages || []) {
      const from = msg?.key?.remoteJid || '';
      if (!msg?.message || !msg.key?.id || msg.key.fromMe
        || !(from.endsWith('@g.us') || from.endsWith('@s.whatsapp.net') || from.endsWith('@lid'))) continue;
      const key = `${from}:${msg.key.participant || ''}:${msg.key.id}`;
      if (seen.has(key)) continue;
      if (seen.getStats().keys >= 10000) seen.del(seen.keys()[0]);
      seen.set(key, true);
      const task = (queues.get(from) || Promise.resolve())
        .then(() => handler(socket, msg, event.messages, store))
        .catch((error) => logger.error('[PESAN] Gagal memproses perintah:', error));
      queues.set(from, task);
      work.push(task.finally(() => { if (queues.get(from) === task) queues.delete(from); }));
    }
    await Promise.all(work);
  }
  return { process, close() { seen.close(); } };
}

module.exports = { createMessageProcessor };
