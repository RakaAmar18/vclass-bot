const { randomBytes } = require('node:crypto');
const { version } = require('../package.json');

function buildDigestQuote() {
  // Display-only quote: no corresponding opener is sent or stored in the group.
  return {
    key: {
      remoteJid: 'status@broadcast', fromMe: false,
      id: `VCLASS_DIGEST_${randomBytes(12).toString('hex')}`,
      participant: '0@s.whatsapp.net'
    },
    participant: '0@s.whatsapp.net',
    message: { extendedTextMessage: { text: `VClass Bot · vclass.co.id\nv${version}` } }
  };
}

module.exports = { buildDigestQuote };
