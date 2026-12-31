const test = require('node:test');
const assert = require('node:assert/strict');
process.env.VCLASS_OWNER_NUMBER = '628111111111';
const { resolveSender, senderIdentities, findParticipant, isAdmin } = require('../identity');
const { createMessageProcessor } = require('../messages');
const owner = '628111111111';
const pn = `${owner}@s.whatsapp.net`;
const lid = '987654321012345@lid';

test('owner recognition accepts exact phone and verified LID, rejects substring impersonation and quoted owner', async () => {
  const socket = { onWhatsApp: async () => [{ jid: pn, exists: true, lid }] };
  assert.equal((await resolveSender(socket, { key: { remoteJid: `${owner}:2@s.whatsapp.net` } })).isOwner, true);
  assert.equal((await resolveSender(socket, { key: { remoteJid: lid } })).isOwner, true);
  assert.equal((await resolveSender(socket, { key: { remoteJid: `1${owner}@lid` } })).isOwner, false);
  assert.equal((await resolveSender(socket, {
    key: { remoteJid: '123@s.whatsapp.net', participant: pn },
    participant: pn, message: { extendedTextMessage: { contextInfo: { participant: pn } } }
  })).isOwner, false);
  assert.equal((await resolveSender(socket, {
    key: { remoteJid: '123@g.us', participant: '456@lid' },
    message: { extendedTextMessage: { contextInfo: { participant: pn } } }
  })).isOwner, false);
});

test('transport phone field resolves owner in LID chat; unsupported mapping fails closed', async () => {
  assert.equal((await resolveSender({}, { key: { remoteJid: lid, senderPn: pn } })).isOwner, true);
  assert.equal((await resolveSender({}, { key: { remoteJid: lid } })).isOwner, false);
  assert.equal((await resolveSender({ onWhatsApp: async () => [{ jid: '111@s.whatsapp.net', exists: true, lid }] }, {
    key: { remoteJid: lid }
  })).isOwner, false);
});

test('admin identity uses real roles and PN/LID aliases without numeric domain collisions', () => {
  const participants = [{ id: '123@lid', jid: pn, admin: 'admin' }, { id: '456@lid', admin: false }];
  assert.equal(isAdmin(findParticipant(participants, [pn])), true);
  assert.equal(isAdmin(findParticipant(participants, ['123@s.whatsapp.net'])), false);
  assert.equal(isAdmin(findParticipant(participants, ['456@lid'])), false);
  assert.deepEqual(senderIdentities({ key: { remoteJid: '1@g.us' }, participant: pn }), []);
});

test('all fresh messages in batch execute once, in chat order, without replaying history', async () => {
  const ids = [];
  const processor = createMessageProcessor(async (_socket, msg) => {
    if (msg.key.id === 'first') await new Promise((resolve) => setImmediate(resolve));
    ids.push(msg.key.id);
  });
  const message = (id, options = {}) => ({ key: { remoteJid: '123@g.us', id, ...options }, message: { conversation: '.menu' } });
  try {
    await processor.process({}, { type: 'append', messages: [message('old')] });
    await processor.process({}, { type: 'notify', messages: [message('first'), message('second'), message('self', { fromMe: true }), message('status', { remoteJid: 'status@broadcast' })] });
    await processor.process({}, { type: 'notify', messages: [message('first'), message('third')] });
    assert.deepEqual(ids, ['first', 'second', 'third']);
  } finally { processor.close(); }
});
