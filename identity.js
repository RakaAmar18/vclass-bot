const config = require('./config');
const { logger } = require('./logger');

function normalizeIdentity(value) {
  if (typeof value !== 'string') return '';
  const match = value.trim().match(/^(\d+)(?::\d+)?@(s\.whatsapp\.net|c\.us|lid)$/);
  return match ? `${match[1]}@${match[2] === 'c.us' ? 's.whatsapp.net' : match[2]}` : '';
}

function senderIdentities(msg) {
  const key = msg?.key || {};
  const group = String(key.remoteJid || '').endsWith('@g.us');
  // Only transport-authenticated sender fields, never quoted-message participants or mentions.
  const values = group
    ? [key.participant, key.participantPn, key.participantLid]
    : [key.remoteJid, key.senderPn, key.senderLid];
  return [...new Set(values.map(normalizeIdentity).filter(Boolean))];
}

const ownerLookups = new WeakMap();
async function ownerIdentity(socket, ownerNumber = config.ownerNumber) {
  const phone = String(ownerNumber || '').replace(/\D/g, '');
  const pn = phone ? `${phone}@s.whatsapp.net` : '';
  if (!pn || typeof socket?.onWhatsApp !== 'function') return { pn, lid: '' };
  const cached = ownerLookups.get(socket);
  if (cached?.pn === pn && Date.now() < cached.expires) return cached.promise;
  const promise = (async () => {
    try {
      const rows = await socket.onWhatsApp(pn);
      const verified = rows?.find((row) => row.exists === true && normalizeIdentity(row.jid) === pn);
      const lid = normalizeIdentity(verified?.lid);
      return { pn, lid: lid.endsWith('@lid') ? lid : '' };
    } catch (error) {
      logger.warn('[OWNER] Pemetaan nomor ke LID belum tersedia:', error);
      return { pn, lid: '' };
    }
  })();
  ownerLookups.set(socket, { pn, promise, expires: Date.now() + 60000 });
  return promise;
}

async function resolveSender(socket, msg, ownerNumber = config.ownerNumber) {
  const aliases = senderIdentities(msg);
  const phone = String(ownerNumber || '').replace(/\D/g, '');
  const ownerPn = phone ? `${phone}@s.whatsapp.net` : '';
  let isOwner = Boolean(ownerPn && aliases.includes(ownerPn));
  if (!isOwner && aliases.some((id) => id.endsWith('@lid'))) {
    const verified = await ownerIdentity(socket, ownerNumber);
    isOwner = Boolean(verified.lid && aliases.includes(verified.lid));
    if (isOwner && !aliases.includes(ownerPn)) aliases.push(ownerPn);
  }
  return { sender: aliases[0] || '', aliases, isOwner };
}

function participantIdentities(participant) {
  return [participant?.id, participant?.jid, participant?.phoneNumber, participant?.lid]
    .map(normalizeIdentity).filter(Boolean);
}

function findParticipant(participants, aliases) {
  const ids = new Set(aliases.map(normalizeIdentity).filter(Boolean));
  return (participants || []).find((p) => participantIdentities(p).some((id) => ids.has(id)));
}

function isAdmin(participant) {
  return participant?.admin === 'admin' || participant?.admin === 'superadmin'
    || participant?.isAdmin === true || participant?.isSuperAdmin === true;
}

module.exports = { normalizeIdentity, senderIdentities, resolveSender, ownerIdentity, participantIdentities, findParticipant, isAdmin };
