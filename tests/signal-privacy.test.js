const test = require('node:test');
const assert = require('node:assert/strict');
const { Console } = require('node:console');
const { Writable } = require('node:stream');
const { createRequire } = require('node:module');
const { protectSignalSessionLogs } = require('../signalPrivacy');

test('real Signal session diagnostics redact private state without changing serialized sessions', () => {
  const load = createRequire(require.resolve('@whiskeysockets/baileys'));
  const { SessionRecord } = load('libsignal');
  const session = SessionRecord.createEntry();
  session.registrationId = 1;
  session.currentRatchet = {
    ephemeralKeyPair: { pubKey: Buffer.alloc(33, 1), privKey: Buffer.alloc(32, 2) },
    lastRemoteEphemeralKey: Buffer.alloc(33, 3), previousCounter: 0, rootKey: Buffer.alloc(32, 4)
  };
  session.indexInfo = {
    baseKey: Buffer.alloc(33, 5), baseKeyType: 1, closed: -1,
    used: 1, created: 1, remoteIdentityKey: Buffer.alloc(33, 6)
  };
  const before = session.serialize();
  protectSignalSessionLogs();
  let output = '';
  const sink = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } });
  const console = new Console({ stdout: sink, stderr: sink });
  console.info('Closing session:', session);
  console.error(new Error('Bad MAC'));
  assert.doesNotMatch(output, /privKey|rootKey|_chains|Buffer/);
  assert.match(output, /redacted/);
  assert.match(output, /Bad MAC/); // The underlying failure is not hidden.
  assert.deepEqual(session.serialize(), before);
});
