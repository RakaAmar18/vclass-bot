const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createDriveUploadAssistant, validateContent, mediaMetadata } = require('../storage/driveUpload');
const { createDriveUploadClient, SCOPE, MAX_BYTES } = require('../storage/driveUploadClient');
const { authorizeDrive } = require('../tools/authorize-drive');
const G = '100@g.us', H = '200@g.us', ID = 'folder_class_100', OTHER = 'folder_class_200';
const SA = 'reader@vclass-test.iam.gserviceaccount.com';
const ACTOR = '611111@s.whatsapp.net', OWNER = '622222@s.whatsapp.net';
const MIME = 'application/vnd.google-apps.folder';
const BYTES = Buffer.from('%PDF-1.7\nAcademic document\n%%EOF\n');
function privateDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-drive-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function credential(t, overrides = {}) {
  const dir = privateDirectory(t), file = path.join(dir, 'oauth.json');
  fs.writeFileSync(file, JSON.stringify({ client_id: 'fixture.apps.googleusercontent.com', client_secret: 'fixture-secret', refresh_token: 'fixture-refresh', scope: SCOPE, ...overrides }), { mode: 0o600 });
  return file;
}
function document(bytes = BYTES, overrides = {}) {
  return { fileName: 'Kuliah.pdf', mimetype: 'application/pdf', fileLength: bytes.length, mediaKey: Buffer.alloc(32, 2), fileSha256: createHash('sha256').update(bytes).digest(), directPath: '/v/t62.7119/academic.enc?oh=ok&oe=next', url: 'https://evil.invalid/never-fetch', ...overrides };
}
function fixture(t, options = {}) {
  let revision = 0, message = 0, now = 1000;
  const settings = new Map([[G, { materialFolder: { id: ID, name: 'Kelas 100', revision: 'r0' } }], [H, { materialFolder: { id: OTHER, name: 'Kelas 200', revision: 'h0' } }]]);
  const db = {
    getGroupSettings: (group) => settings.get(group) || {},
    getMaterialBindings: () => [...settings].filter(([, value]) => value.materialFolder).map(([group, value]) => ({ group, folder: { ...value.materialFolder } })),
    setMaterialFolder(group, folder, expected) {
      if ((settings.get(group)?.materialFolder?.revision || null) !== expected) throw new Error('Folder materi berubah sejak pengajuan.');
      if (this.getMaterialBindings().some((item) => item.group !== group && item.folder.id === folder.id)) throw new Error('Folder kelas lain.');
      settings.set(group, { materialFolder: { ...folder, revision: 'r' + ++revision } });
    }
  };
  const folders = new Map([[ID, { id: ID, name: 'Kelas 100', mimeType: MIME, parents: ['drive_root_fixture'], appProperties: { vclassManaged: 'true', vclassGroup: G } }], [OTHER, { id: OTHER, name: 'Kelas 200', mimeType: MIME, parents: ['drive_root_fixture'], appProperties: { vclassManaged: 'true', vclassGroup: H } }]]);
  const calls = [], uploads = [], permissions = [], replies = [], downloads = [];
  let admin = true, member = true;
  const fetchImpl = async (input, request) => {
    const url = new URL(input); calls.push({ url, request });
    assert.equal(url.origin, 'https://www.googleapis.com'); assert.equal(request.redirect, 'error'); assert.ok(request.signal);
    assert.equal(request.headers.Authorization, 'Bearer fixture-access');
    if (options.beforeRequest) await options.beforeRequest(url, request, { settings, folders });
    if (options.response) { const override = await options.response(url, request); if (override) return override; }
    if (url.pathname === '/upload/drive/v3/files') {
      assert.equal(request.method, 'POST'); assert.equal(request.duplex, 'half');
      assert.equal(url.searchParams.get('uploadType'), 'multipart');
      const chunks = []; for await (const chunk of request.body) chunks.push(Buffer.from(chunk));
      const payload = Buffer.concat(chunks), boundary = request.headers['Content-Type'].split('boundary=')[1];
      const pieces = payload.toString('latin1').split('--' + boundary);
      const metadata = JSON.parse(pieces[1].split('\r\n\r\n')[1]);
      const binary = Buffer.from(pieces[2].split('\r\n\r\n')[1].slice(0, -2), 'latin1');
      const record = { metadata, bytes: binary }; uploads.push(record);
      options.onUpload?.({ settings, record });
      return Response.json({ id: 'uploaded_document_123', name: metadata.name, parents: options.wrongParent ? [OTHER] : metadata.parents });
    }
    if (url.pathname.endsWith('/permissions')) {
      const value = JSON.parse(request.body); permissions.push(value);
      options.onShare?.({ settings, value });
      if (options.failShare) return new Response('denied', { status: 403 });
      return Response.json({ id: 'reader_permission', ...value });
    }
    if (url.pathname === '/drive/v3/files' && request.method === 'POST') {
      const value = JSON.parse(request.body); assert.equal(value.parents, undefined);
      const folder = { id: 'new_folder_created_123', ...value, parents: ['drive_root_fixture'] };
      folders.set(folder.id, folder); return Response.json(folder);
    }
    const id = url.pathname.split('/').pop(), folder = folders.get(id);
    return folder ? Response.json(folder) : new Response('missing', { status: 404 });
  };
  const client = createDriveUploadClient({ credentialPath: options.missingCredential ? '' : credential(t), fetchImpl, oauthFactory: () => ({ setCredentials(value) { assert.deepEqual(value, { refresh_token: 'fixture-refresh' }); }, async getAccessToken() { if (options.authFailure) throw new Error('fixture-refresh private provider detail'); return { token: 'fixture-access' }; } }) });
  const assistant = createDriveUploadAssistant({ db, client, clock: () => now, readerClient: { status: () => ({ configured: !options.readerMissing, serviceEmail: SA }) }, downloadImpl: async (media, signal) => {
    downloads.push(media); assert.ok(signal); assert.equal(media.url, undefined);
    if (options.onDownload) await options.onDownload({ settings, revokeAdmin: () => { admin = false; }, revokeMember: () => { member = false; } });
    return Buffer.from(options.bytes || BYTES);
  } });
  const socket = { async sendMessage(to, content, sendOptions) { replies.push({ to, text: content.text, quoted: sendOptions?.quoted }); } };
  const ctx = (body = '.unggah', overrides = {}) => {
    const msg = { key: { id: 'message-' + ++message } };
    return { socket, from: G, sender: ACTOR, senderAliases: [ACTOR], isOwner: false, body, msg, message: { documentMessage: document() }, isGroupAdmin: async (group, aliases) => { assert.equal(group, G); assert.ok(aliases.includes(ACTOR)); return admin; }, botInMaterialGroup: async () => member, ...overrides };
  };
  const send = async (body, overrides) => { const incoming = ctx(body, overrides); const result = await assistant.handleMessage(socket, incoming); if (result) assert.equal(replies.at(-1).quoted, incoming.msg); return { result, text: replies.at(-1)?.text }; };
  const preview = async (overrides = {}, kind = 'upload') => { const result = await send(kind === 'folder' ? '.folder-materi buat Materi baru' : '.unggah', overrides); const token = /konfirmasi ([a-f0-9]{32})/.exec(result.text)?.[1]; assert.ok(token, result.text); return token; };
  return { assistant, socket, ctx, send, preview, settings, folders, calls, uploads, permissions, replies, downloads, advance: (ms) => { now += ms; }, revokeAdmin: () => { admin = false; }, revokeMember: () => { member = false; } };
}

test('unsupported messages do not claim handling; DM nonowners and ordinary/quoted-admin senders never upload', async (t) => {
  const f = fixture(t);
  const ignored = await f.send('rangkum materi ini'); assert.equal(ignored.result, false); assert.equal(f.replies.length, 0);
  assert.match((await f.send('.unggah', { from: ACTOR })).text, /DM hanya untuk owner/);
  f.revokeAdmin();
  const quoted = { extendedTextMessage: { contextInfo: { participant: OWNER, stanzaId: 'quoted-admin-document', quotedMessage: { documentMessage: document() } } } };
  assert.match((await f.send('.unggah', { message: quoted })).text, /Hanya owner atau admin/);
  assert.match((await f.send('.folder-materi buat Materi')).text, /Hanya owner/);
  assert.equal(f.calls.length, 0); assert.equal(f.downloads.length, 0);
});

test('preview retains no plaintext, confirms real multipart parent/hash and refuses token replay', async (t) => {
  const f = fixture(t);
  const token = await f.preview({ body: '.unggah ../../Kuliah baru', message: { documentMessage: document() } });
  assert.equal(f.downloads.length, 0); assert.equal(f.uploads.length, 0);
  const result = await f.send('.unggah konfirmasi ' + token);
  assert.match(result.text, /Berhasil diunggah/); assert.match(result.text, /uploaded_document_123/); assert.match(result.text, /folder_class_100/);
  assert.equal(f.uploads.length, 1); assert.deepEqual(f.uploads[0].metadata.parents, [ID]);
  assert.deepEqual(f.uploads[0].metadata.appProperties, { vclassManaged: 'true', vclassGroup: G });
  assert.deepEqual(f.uploads[0].bytes, BYTES); assert.doesNotMatch(f.uploads[0].metadata.name, /[\\/\u0000-\u001f]/);
  assert.match((await f.send('.unggah konfirmasi ' + token)).text, /sudah dipakai/); assert.equal(f.uploads.length, 1);
});

test('confirmation is bound to verified actor, original chat, socket and expiry', async (t) => {
  const f = fixture(t), token = await f.preview();
  assert.match((await f.send('.unggah konfirmasi ' + token, { sender: OWNER, senderAliases: [OWNER], isOwner: true })).text, /bukan milikmu/);
  assert.match((await f.send('.unggah konfirmasi ' + token, { from: H })).text, /bukan milikmu/);
  const alternate = { sendMessage: f.socket.sendMessage };
  await f.assistant.handleMessage(alternate, f.ctx('.unggah konfirmasi ' + token)); assert.match(f.replies.at(-1).text, /bukan milikmu/);
  f.advance(10 * 60 * 1000);
  assert.match((await f.send('.unggah konfirmasi ' + token)).text, /kedaluwarsa/); assert.equal(f.uploads.length, 0);
});

test('owner DM can select a class explicitly; group callers cannot select another class', async (t) => {
  const f = fixture(t);
  assert.match((await f.send('.unggah | ' + H)).text, /grup itu sendiri/);
  const owner = { from: OWNER, sender: OWNER, senderAliases: [OWNER], isOwner: true };
  const first = await f.send('.unggah Catatan | ' + H, owner), token = /konfirmasi ([a-f0-9]{32})/.exec(first.text)?.[1]; assert.ok(token, first.text);
  const result = await f.send('.unggah konfirmasi ' + token, owner);
  assert.match(result.text, /Berhasil diunggah/); assert.deepEqual(f.uploads[0].metadata.parents, [OTHER]);
  assert.equal(f.uploads[0].metadata.appProperties.vclassGroup, H);
});

test('explicit natural upload captions and quoted documents use requester authority only', async (t) => {
  const f = fixture(t);
  const result = await f.send('tolong simpan dokumen ini ke folder materi', { message: { extendedTextMessage: { contextInfo: { stanzaId: 'document-id', participant: OWNER, quotedMessage: { documentMessage: document() } } } } });
  const token = /konfirmasi ([a-f0-9]{32})/.exec(result.text)?.[1]; assert.ok(token, result.text);
  assert.match((await f.send('.unggah konfirmasi ' + token)).text, /Berhasil diunggah/);
  assert.equal((await f.send('jangan upload ini ke drive')).result, false);
});

test('metadata rejects unsupported/oversized/traversal/missing-hash media before download', async (t) => {
  const variants = [ { fileLength: MAX_BYTES + 1 }, { fileName: 'macro.docm' }, { mimetype: 'text/html' }, { fileSha256: undefined }, { mediaKey: Buffer.alloc(2) }, { directPath: '//evil.invalid/a' }, { directPath: '/a/%252fsecret' }, { directPath: '/a/../secret' }, { directPath: 'https://evil.invalid/a' } ];
  for (const variant of variants) {
    const f = fixture(t), result = await f.send('.unggah', { message: { documentMessage: document(BYTES, variant) } });
    assert.doesNotMatch(result.text, /konfirmasi [a-f0-9]{32}/); assert.equal(f.downloads.length, 0); assert.equal(f.uploads.length, 0);
  }
});

test('final download revalidates size, checksum, file signatures and UTF-8 rather than trusting metadata', async (t) => {
  const f = fixture(t, { bytes: Buffer.from('not matching bytes') }), token = await f.preview();
  assert.match((await f.send('.unggah konfirmasi ' + token)).text, /Ukuran\/checksum/); assert.equal(f.uploads.length, 0);
  for (const [bytes, name, type] of [ [Buffer.from('pretend PDF'), 'a.pdf', 'application/pdf'], [Buffer.from([255, 0]), 'a.txt', 'text/plain'], [Buffer.from('text\u0000binary'), 'a.md', 'text/markdown'], [Buffer.from('plain fake Office'), 'a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'] ]) {
    assert.throws(() => validateContent(bytes, mediaMetadata(document(bytes, { fileName: name, mimetype: type }))));
  }
  const text = Buffer.from('Materi UTF-8: peluang dan statistik.');
  assert.doesNotThrow(() => validateContent(text, mediaMetadata(document(text, { fileName: 'catatan.md', mimetype: 'text/markdown' }))));
});

test('revision changes before confirmation or during download prevent any upload', async (t) => {
  const f = fixture(t), token = await f.preview();
  f.settings.get(G).materialFolder.revision = 'changed';
  assert.match((await f.send('.unggah konfirmasi ' + token)).text, /berubah/); assert.equal(f.downloads.length, 0);
  const g = fixture(t, { onDownload: ({ settings }) => { settings.get(G).materialFolder.revision = 'changed'; } }), second = await g.preview();
  assert.match((await g.send('.unggah konfirmasi ' + second)).text, /berubah/); assert.equal(g.uploads.length, 0);
});

test('admin and bot membership are rechecked immediately before writing', async (t) => {
  for (const permission of ['admin', 'membership']) {
    const f = fixture(t, { onDownload: ({ revokeAdmin, revokeMember }) => permission === 'admin' ? revokeAdmin() : revokeMember() }), token = await f.preview();
    assert.match((await f.send('.unggah konfirmasi ' + token)).text, permission === 'admin' ? /Hanya owner atau admin/ : /Bot tidak/); assert.equal(f.uploads.length, 0);
  }
});

test('post-side-effect revision change honestly reports uploaded file and owner reconciliation', async (t) => {
  const f = fixture(t, { onUpload: ({ settings }) => { settings.get(G).materialFolder.revision = 'changed-after-write'; } }), token = await f.preview();
  const result = await f.send('.unggah konfirmasi ' + token);
  assert.equal(f.uploads.length, 1); assert.match(result.text, /SUDAH diunggah/); assert.match(result.text, /mere konsiliasi|merekonsiliasi/); assert.match(result.text, /uploaded_document_123/);
});

test('class-owned appProperties, mutually exclusive IDs and nested foreign folders are enforced', async (t) => {
  for (const variant of ['properties', 'sameId', 'nested']) {
    const f = fixture(t);
    if (variant === 'properties') f.folders.get(ID).appProperties.vclassGroup = H;
    if (variant === 'sameId') f.settings.get(H).materialFolder.id = ID;
    if (variant === 'nested') f.folders.get(ID).parents = [OTHER];
    const result = await f.send('.unggah'); assert.doesNotMatch(result.text, /konfirmasi [a-f0-9]{32}/); assert.equal(f.uploads.length, 0);
  }
});

test('missing owner OAuth, refresh failure and provider failure have sanitized explicit errors', async (t) => {
  const missing = fixture(t, { missingCredential: true }); assert.match((await missing.send('.unggah')).text, /VCLASS_DRIVE_UPLOAD_CREDENTIALS/); assert.equal(missing.calls.length, 0);
  const failedAuth = fixture(t, { authFailure: true }); const authResult = await failedAuth.send('.unggah'); assert.match(authResult.text, /Autentikasi unggah/); assert.doesNotMatch(authResult.text, /fixture-refresh|private provider/);
  const failedProvider = fixture(t, { response: async () => new Response('private-secret-error', { status: 503 }) });
  const result = await failedProvider.send('.unggah'); assert.match(result.text, /Drive tidak mengakui/); assert.doesNotMatch(result.text, /private-secret/);
});

test('wrong acknowledged parent never reports success and consumed confirmation cannot retry a possibly completed upload', async (t) => {
  const f = fixture(t, { wrongParent: true }), token = await f.preview();
  const result = await f.send('.unggah konfirmasi ' + token);
  assert.match(result.text, /mungkin telah menyimpan/); assert.doesNotMatch(result.text, /Berhasil diunggah/); assert.equal(f.uploads.length, 1);
  await f.send('.unggah konfirmasi ' + token); assert.equal(f.uploads.length, 1);
});

test('one upload at a time refuses concurrent confirmations without duplicating multipart writes', async (t) => {
  let release, started;
  const waiting = new Promise((resolve) => { release = resolve; });
  const began = new Promise((resolve) => { started = resolve; });
  const f = fixture(t, { onDownload: async () => { started(); await waiting; } }), token = await f.preview();
  const first = f.send('.unggah konfirmasi ' + token); await began;
  assert.match((await f.send('.unggah konfirmasi ' + token)).text, /sedang diproses/);
  release(); await first; assert.equal(f.uploads.length, 1);
});

test('owner previews replacement then creates app-owned root folder, shares only SA Viewer and CAS binds', async (t) => {
  const f = fixture(t), owner = { sender: OWNER, senderAliases: [OWNER], isOwner: true };
  const initial = await f.send('.folder-materi buat Materi baru', owner);
  assert.match(initial.text, /MENGGANTI/); assert.match(initial.text, /file lama tetap utuh/); assert.equal(f.permissions.length, 0);
  const token = /konfirmasi ([a-f0-9]{32})/.exec(initial.text)[1];
  const result = await f.send('.folder-materi konfirmasi ' + token, owner);
  assert.match(result.text, /dibuat dan dihubungkan/); assert.equal(f.settings.get(G).materialFolder.id, 'new_folder_created_123');
  assert.deepEqual(f.permissions, [{ type: 'user', role: 'reader', emailAddress: SA }]);
  const create = f.calls.find((call) => call.url.pathname === '/drive/v3/files' && call.request.method === 'POST');
  assert.deepEqual(JSON.parse(create.request.body).appProperties, { vclassManaged: 'true', vclassGroup: G });
  assert.ok(f.calls.every((call) => call.request.method !== 'DELETE'));
});

test('owner DM folder creation needs an explicit class and honors bot membership', async (t) => {
  const f = fixture(t), owner = { from: OWNER, sender: OWNER, senderAliases: [OWNER], isOwner: true };
  assert.match((await f.send('.folder-materi buat Materi', owner)).text, /Sebut groupId/);
  const initial = await f.send('.folder-materi buat Materi | ' + G, owner), token = /konfirmasi ([a-f0-9]{32})/.exec(initial.text)[1];
  f.revokeMember(); assert.match((await f.send('.folder-materi konfirmasi ' + token, owner)).text, /Bot tidak/);
  assert.equal(f.calls.length, 0);
});

test('folder share failure and CAS conflict leave an honest unbound receipt without deleting old/new data', async (t) => {
  for (const options of [{ failShare: true }, { onShare: ({ settings }) => { settings.get(G).materialFolder.revision = 'concurrent-change'; } }]) {
    const f = fixture(t, options), owner = { sender: OWNER, senderAliases: [OWNER], isOwner: true }, token = await f.preview(owner, 'folder');
    const result = await f.send('.folder-materi konfirmasi ' + token, owner);
    assert.match(result.text, /sudah dibuat tetapi belum dihubungkan/); assert.match(result.text, /new_folder_created_123/);
    assert.equal(f.settings.get(G).materialFolder.id, ID); assert.ok(f.calls.every((call) => call.request.method !== 'DELETE'));
  }
});

test('upload credential loader rejects broader scopes, custom token endpoints and project-local credential paths', async (t) => {
  for (const value of [{ scope: SCOPE + ' https://www.googleapis.com/auth/drive' }, { token_uri: 'https://evil.invalid/token' }, { refresh_token: '' }]) {
    const client = createDriveUploadClient({ credentialPath: credential(t, value) }); assert.equal(client.status().configured, false); assert.match(client.status().reason, /Kredensial unggah/);
  }
  const local = createDriveUploadClient({ credentialPath: path.resolve(__dirname, '..', 'package.json') }); assert.equal(local.status().configured, false);
  if (process.platform !== 'win32') { const file = credential(t); fs.chmodSync(file, 0o644); assert.equal(createDriveUploadClient({ credentialPath: file }).status().configured, false); }
});

function oauthFixture(t, tokens = { refresh_token: 'fixture-offline-refresh', scope: SCOPE }, options = {}) {
  const dir = privateDirectory(t), clientPath = path.join(dir, 'desktop.json'), outPath = path.join(dir, 'private-upload.json');
  fs.writeFileSync(clientPath, JSON.stringify({ installed: { client_id: 'fixture.apps.googleusercontent.com', client_secret: 'fixture-desktop-secret', token_uri: 'https://oauth2.googleapis.com/token', auth_uri: 'https://accounts.google.com/o/oauth2/auth' } }), { mode: 0o600 });
  let consent, exchanged = 0;
  const ready = new Promise((resolve) => { consent = resolve; });
  const oauthFactory = (_key, redirectUri) => ({
    generateAuthUrl(args) {
      assert.deepEqual(args.scope, [SCOPE]); assert.equal(args.access_type, 'offline'); assert.equal(args.prompt, 'consent'); assert.equal(args.code_challenge_method, 'S256'); assert.equal(args.include_granted_scopes, false);
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      for (const [key, value] of Object.entries(args)) url.searchParams.set(key, value);
      url.searchParams.set('redirect_uri', redirectUri); return url.href;
    },
    async getToken(request) {
      exchanged++; if (options.tokenError) throw new Error('fixture-code private provider detail');
      assert.equal(request.code, 'fixture-code'); assert.equal(request.redirect_uri, new URL(await ready).searchParams.get('redirect_uri'));
      assert.equal(createHash('sha256').update(request.codeVerifier).digest('base64url'), new URL(await ready).searchParams.get('code_challenge'));
      return { tokens };
    }
  });
  const flow = authorizeDrive({ clientPath, outPath, oauthFactory, timeoutMs: options.timeoutMs || 5000, onConsent: (url) => consent(url) });
  // Attach a handler now so refusal/timeout cannot become an unhandled rejection while HTTP completes.
  flow.catch(() => {});
  return { ready, flow, outPath, clientPath, exchanged: () => exchanged };
}
async function callback(f, mode = 'valid') {
  const auth = new URL(await f.ready), url = new URL(auth.searchParams.get('redirect_uri'));
  assert.equal(url.hostname, '127.0.0.1'); assert.notEqual(url.port, '0');
  url.searchParams.set('state', mode === 'state' ? '0'.repeat(64) : auth.searchParams.get('state'));
  if (mode === 'refusal') url.searchParams.set('error', 'access_denied'); else url.searchParams.set('code', 'fixture-code');
  const response = await fetch(url); await response.text(); return response;
}

test('loopback PKCE authorization persists only exact drive.file offline credentials as exclusive private JSON', async (t) => {
  const f = oauthFixture(t), response = await callback(f); assert.equal(response.status, 200);
  const result = await f.flow; assert.equal(result.path, f.outPath); assert.equal(result.scope, SCOPE); assert.equal(f.exchanged(), 1);
  const key = JSON.parse(fs.readFileSync(f.outPath, 'utf8'));
  assert.deepEqual(Object.keys(key).sort(), ['client_id', 'client_secret', 'refresh_token', 'scope']); assert.equal(key.scope, SCOPE);
  if (process.platform !== 'win32') assert.equal(fs.statSync(f.outPath).mode & 0o777, 0o600);
  await assert.rejects(authorizeDrive({ clientPath: f.clientPath, outPath: f.outPath }), /sudah ada/);
});

test('authorization rejects wrong state, refusal, token failure, broadened scope and missing refresh without saving credentials', async (t) => {
  for (const [mode, tokens, options, expected] of [
    ['state', undefined, {}, /State OAuth/], ['refusal', undefined, {}, /ditolak/], ['valid', undefined, { tokenError: true }, /Penukaran OAuth gagal/],
    ['valid', { refresh_token: 'fixture', scope: SCOPE + ' https://www.googleapis.com/auth/drive' }, {}, /scope drive.file saja/],
    ['valid', { scope: SCOPE }, {}, /refresh token/]
  ]) {
    const f = oauthFixture(t, tokens, options); assert.equal((await callback(f, mode)).status, 400);
    await assert.rejects(f.flow, expected); assert.equal(fs.existsSync(f.outPath), false);
    if (['state', 'refusal'].includes(mode)) assert.equal(f.exchanged(), 0);
  }
});

test('loopback listener rejects noncallback paths and expires/cleans up without a token file', async (t) => {
  const f = oauthFixture(t, undefined, { timeoutMs: 300 });
  const auth = new URL(await f.ready), url = new URL(auth.searchParams.get('redirect_uri')); url.pathname = '/not-the-callback';
  assert.equal((await fetch(url)).status, 404);
  await assert.rejects(f.flow, /kedaluwarsa/); assert.equal(fs.existsSync(f.outPath), false); assert.equal(f.exchanged(), 0);
  await assert.rejects(fetch(url));
});
