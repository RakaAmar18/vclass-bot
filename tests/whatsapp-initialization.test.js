const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeWhatsApp } = require('../whatsappInitialization');

function fixture() {
  const writes = [];
  const socket = {
    authState: { creds: { lastPropHash: 'previous-hash' } },
    ev: { emit(name, value) { writes.push({ name, value }); } },
    async query(node) {
      assert.equal(node.attrs.xmlns, 'abt');
      assert.equal(node.attrs.type, 'get');
      assert.equal(node.content[0].attrs.protocol, '1');
      assert.equal(node.content[0].attrs.hash, 'previous-hash');
      return { tag: 'iq', content: [{ tag: 'props', attrs: { hash: 'new-hash' } }] };
    },
    async fetchBlocklist() { return []; },
    async fetchPrivacySettings() { return { readreceipts: 'all' }; }
  };
  return { socket, writes };
}

test('initialization accepts modern properties and persists the returned hash without losing credentials', async () => {
  const { socket, writes } = fixture();
  socket.authState.creds.marker = 'preserved';
  await initializeWhatsApp(socket);
  assert.equal(socket.authState.creds.lastPropHash, 'new-hash');
  assert.equal(socket.authState.creds.marker, 'preserved');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name, 'creds.update');
  assert.equal(writes[0].value.lastPropHash, 'new-hash');
});

test('initialization still loads blocklist and privacy and reports their failures', async () => {
  const { socket } = fixture();
  const failure = new Error('privacy unavailable');
  socket.fetchPrivacySettings = async () => { throw failure; };
  await assert.rejects(initializeWhatsApp(socket), (error) => error === failure);
  const other = fixture();
  other.socket.fetchBlocklist = async () => { throw new Error('blocklist unavailable'); };
  await assert.rejects(initializeWhatsApp(other.socket), /blocklist unavailable/);
});

test('malformed properties responses and query failures cannot mark initialization successful', async () => {
  const { socket, writes } = fixture();
  socket.query = async () => ({ tag: 'iq', content: [] });
  await assert.rejects(initializeWhatsApp(socket), /props/);
  assert.equal(socket.authState.creds.lastPropHash, 'previous-hash');
  assert.equal(writes.length, 0);
  socket.query = async () => { throw new Error('Timed Out'); };
  await assert.rejects(initializeWhatsApp(socket), /Timed Out/);
});

test('first initialization omits an absent hash rather than sending an empty hash', async () => {
  const { socket } = fixture();
  delete socket.authState.creds.lastPropHash;
  socket.query = async (node) => {
    assert.equal(Object.hasOwn(node.content[0].attrs, 'hash'), false);
    return { tag: 'iq', content: [{ tag: 'props', attrs: {} }] };
  };
  await initializeWhatsApp(socket);
  assert.equal(socket.authState.creds.lastPropHash, undefined);
});
