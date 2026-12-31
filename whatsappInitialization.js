// Backport only the current AB-props request, not a Baileys major upgrade.
// Reference: https://github.com/WhiskeySockets/Baileys/blob/master/src/Socket/chats.ts
// Legacy 6.7.24 sends xmlns=w/protocol=2; the live server did not answer it.
async function initializeWhatsApp(socket) {
  async function fetchProperties() {
    const credentials = socket.authState.creds;
    const response = await socket.query({
      tag: 'iq',
      attrs: { to: 's.whatsapp.net', xmlns: 'abt', type: 'get' },
      content: [{ tag: 'props', attrs: {
        protocol: '1', ...(credentials.lastPropHash ? { hash: credentials.lastPropHash } : {})
      } }]
    });
    const properties = Array.isArray(response?.content)
      && response.content.find((node) => node.tag === 'props');
    if (!properties) throw new Error('Respons inisialisasi WhatsApp tidak memuat props.');
    if (properties.attrs?.hash) {
      credentials.lastPropHash = properties.attrs.hash;
      socket.ev.emit('creds.update', { lastPropHash: properties.attrs.hash });
    }
  }
  // Preserve all three startup operations; never hide errors or disable sync.
  await Promise.all([fetchProperties(), socket.fetchBlocklist(), socket.fetchPrivacySettings()]);
}

module.exports = { initializeWhatsApp };
