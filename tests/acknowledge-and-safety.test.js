const test = require('node:test');
const assert = require('node:assert/strict');
const { acknowledge } = require('../storage/chatAcknowledge');

test('acknowledge sends hourglass reaction to the message key and respects delay', async () => {
  const sent = [];
  const fakeSocket = {
    sendMessage: async (to, content) => {
      sent.push({ to, content });
      return { key: { id: 'ack-1' } };
    }
  };
  const fakeMsg = { key: { remoteJid: '123456@s.whatsapp.net', id: 'msg-abc' } };
  const start = Date.now();
  await acknowledge(fakeSocket, '123456@s.whatsapp.net', fakeMsg, 50);
  const duration = Date.now() - start;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '123456@s.whatsapp.net');
  assert.equal(sent[0].content.react.text, '⏳');
  assert.equal(sent[0].content.react.key.id, 'msg-abc');
  assert.ok(duration >= 40, `expected at least 40ms wait, got ${duration}ms`);
});

test('acknowledge fails gracefully if reaction throws', async () => {
  const errorSocket = {
    sendMessage: async () => { throw new Error('Reaction failed'); }
  };
  const fakeMsg = { key: { id: 'msg-def' } };
  // Must not throw
  await assert.doesNotReject(async () => {
    await acknowledge(errorSocket, '123456@s.whatsapp.net', fakeMsg, 0);
  });
});
