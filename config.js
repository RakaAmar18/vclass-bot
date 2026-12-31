const fs = require('node:fs');
const path = require('node:path');

const envPath = path.join(__dirname, '.env');
if (!process.env.NODE_TEST_CONTEXT && typeof process.loadEnvFile === 'function' && fs.existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

module.exports = {
  botName: process.env.VCLASS_BOT_NAME || 'vclass bot',
  website: process.env.VCLASS_WEBSITE || 'https://vclass.co.id',
  ownerName: process.env.VCLASS_OWNER_NAME || 'Owner',
  ownerNumber: (process.env.VCLASS_OWNER_NUMBER || '').replace(/\D/g, ''),
  botNumber: (process.env.VCLASS_BOT_NUMBER || '').replace(/\D/g, ''),
  usePairingCode: process.env.VCLASS_USE_PAIRING_CODE !== 'false',
  prefa: ['.', '/', '!', '#', '$', ',']
};
