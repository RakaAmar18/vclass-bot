const path = require('node:path');
const database = require('../database/dbManager');
const { normalizeIdentity } = require('../identity');
const { logger: defaultLogger } = require('../logger');
const { createEvaluationStore, redactTemplate, summarizeParsed } = require('./evaluationStore');

const TTL = 10 * 60 * 1000;
const LIMIT = 1000;

function createConversationEvaluation({ db = database, store, clock = Date.now, logger = defaultLogger } = {}) {
  const storage = store || createEvaluationStore({
    directory: path.join(process.env.VCLASS_DATA_DIR || path.join(__dirname, '..', 'database'), 'evaluation'), clock
  });
  const sockets = new WeakMap();
  const caches = new Set();
  let timer, lastWarning = -Infinity;
  const groupOf = (ctx) => ctx.group || ctx.from;
  const aliasesOf = (ctx) => [...new Set([ctx.sender, ...(ctx.senderAliases || [])].map(normalizeIdentity).filter(Boolean))];
  function enabled(group) { return /@g\.us$/.test(group || '') && db.getGroupSettings(group).evaluationEnabled !== false; }
  function warn() {
    if (clock() - lastWarning >= 60000) {
      lastWarning = clock();
      logger.warn('[EVALUASI] Catatan evaluasi tidak tersedia; pemrosesan bot tetap berjalan.');
    }
  }
  function pruneMemory() {
    for (const map of caches) {
      for (const [id, entry] of map) if (entry.expires <= clock()) map.delete(id);
      if (!map.size) caches.delete(map);
    }
  }
  function entries(socket) {
    if (!sockets.has(socket)) sockets.set(socket, new Map());
    const map = sockets.get(socket);
    pruneMemory();
    caches.add(map);
    return map;
  }
  function find(socket, ctx) {
    const aliases = aliasesOf(ctx), group = groupOf(ctx);
    return [...entries(socket).values()].find((entry) => entry.group === group && entry.aliases.some((id) => aliases.includes(id)));
  }
  function remember(socket, ctx, input, parsed) {
    try {
      const group = groupOf(ctx), aliases = aliasesOf(ctx);
      // Only an authenticated group interaction accepted by the caller is eligible.
      if (ctx.from !== group || !aliases.length || !ctx.msg?.key?.id || !enabled(group)) return;
      const map = entries(socket), previous = find(socket, ctx);
      if (previous?.inputId === ctx.msg.key.id) {
        if (parsed) previous.parsed = summarizeParsed(parsed);
        return previous;
      }
      if (previous) map.delete(previous.cacheId);
      while (map.size >= LIMIT) map.delete(map.keys().next().value);
      const entry = {
        group, aliases, actor: aliases.find((id) => id.endsWith('@s.whatsapp.net')) || aliases[0],
        inputId: ctx.msg.key.id, cacheId: `${group}:${aliases[0]}:${ctx.msg.key.id}`, responseIds: [], input: redactTemplate(input),
        parsed: summarizeParsed(parsed), expires: clock() + TTL
      };
      map.set(entry.cacheId, entry);
      return entry;
    } catch { warn(); }
  }
  function signal(socket, ctx, kind, input, parsed) {
    try {
      const entry = remember(socket, ctx, input, parsed);
      if (!entry || entry.sampleId) return entry?.sampleId;
      const sample = storage.add({ group: entry.group, actor: entry.actor, kind, input: entry.input, parsed: entry.parsed });
      entry.sampleId = sample.id;
      return sample.id;
    } catch { warn(); }
  }
  function failure(socket, ctx) {
    try {
      const entry = find(socket, ctx);
      if (entry?.inputId === ctx.msg?.key?.id) signal(socket, ctx, 'failure', entry.input, entry.parsed);
    } catch { warn(); }
  }
  function linkReply(socket, ctx, key) {
    try {
      if (!key?.id || !enabled(groupOf(ctx))) return;
      const entry = find(socket, ctx);
      if (entry?.inputId === ctx.msg?.key?.id && !entry.responseIds.includes(key.id)) {
        entry.responseIds.push(key.id);
        if (entry.responseIds.length > 16) entry.responseIds.shift();
      }
    } catch { warn(); }
  }
  function quoteId(ctx) {
    let message = ctx.msg?.message || {};
    for (let i = 0; i < 6; i++) {
      const inner = message.ephemeralMessage?.message || message.viewOnceMessage?.message
        || message.viewOnceMessageV2?.message || message.documentWithCaptionMessage?.message;
      if (!inner) break;
      message = inner;
    }
    return (message.extendedTextMessage?.contextInfo || message.imageMessage?.contextInfo
      || message.videoMessage?.contextInfo || message.documentMessage?.contextInfo)?.stanzaId;
  }
  function report(socket, ctx, expected) {
    const group = groupOf(ctx);
    if (!enabled(group)) return { reason: 'Evaluasi grup belum aktif. Admin dapat melihat .evaluasi terlebih dahulu.' };
    if (typeof expected !== 'string' || !expected.trim()) return { reason: 'Isi maksud yang benar: .salah <maksud sebenarnya>. Contoh: .salah saya ingin mengedit judul tugas, bukan melihat daftar.' };
    const entry = find(socket, ctx);
    if (!entry) return { reason: 'Tidak ada interaksimu dengan bot yang masih aktif. Coba pertanyaanmu lagi, lalu laporkan dalam 10 menit.' };
    const quoted = quoteId(ctx);
    if (quoted && quoted !== entry.inputId && !entry.responseIds.includes(quoted)) {
      return { reason: 'Pesan yang dibalas bukan interaksimu terakhir dengan bot. Laporkan interaksimu sendiri; isi pesan kutipan tidak digunakan sebagai bukti.' };
    }
    if (entry.reportId) return { id: entry.reportId, duplicate: true };
    const sample = storage.add({ group, actor: entry.actor, kind: 'report', input: entry.input, parsed: entry.parsed, expected });
    entry.reportId = sample.id;
    return { id: sample.id };
  }
  function clearGroup(group) {
    try { storage.purgeGroup(group); }
    finally {
      for (const map of caches) for (const [id, entry] of map) if (entry.group === group) map.delete(id);
    }
  }
  function status(group) { return { enabled: enabled(group), count: storage.list(group).length, retentionDays: 7 }; }
  function maintain() {
    pruneMemory();
    try { storage.prune(); } catch { warn(); }
  }
  function startMaintenance() {
    if (timer) return;
    maintain();
    timer = setInterval(maintain, 15 * 60 * 1000);
    timer.unref?.();
  }
  function stopMaintenance() { clearInterval(timer); timer = undefined; }
  return { store: storage, remember, signal, failure, linkReply, report, clearGroup, status, startMaintenance, stopMaintenance };
}

module.exports = { createConversationEvaluation, evaluation: createConversationEvaluation() };
