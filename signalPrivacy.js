const { createRequire } = require('node:module');
const { inspect } = require('node:util');

function protectSignalSessionLogs() {
  // Use the same dependency instance as Baileys, even if npm nests it later.
  const baileysRequire = createRequire(require.resolve('@whiskeysockets/baileys'));
  const { SessionRecord } = baileysRequire('libsignal');
  const entryPrototype = Object.getPrototypeOf(SessionRecord.createEntry());
  // libsignal's legacy inspect() method is not used by modern Node Console.
  // Its normal close/open-session logs otherwise dump private ratchet keys.
  // Only diagnostic inspection changes; serialization and crypto remain intact.
  Object.defineProperty(entryPrototype, inspect.custom, {
    value() { return '<Signal session: cryptographic state redacted>'; },
    configurable: true
  });
}

module.exports = { protectSignalSessionLogs };
