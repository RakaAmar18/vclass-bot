const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const runtimeDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-drive-runtime-'));
process.env.VCLASS_DATA_DIR = runtimeDirectory;
const { createDatabase } = require('../database/dbManager');
const { createDriveClient, folderId, FOLDER } = require('../storage/driveClient');
const { createMaterialLibrary } = require('../storage/materialLibrary');
const { createMaterialAssistant } = require('../storage/materialAssistant');
test.after(() => {
  require('../storage/conversationEvaluation').evaluation.stopMaintenance();
  fs.rmSync(runtimeDirectory, { recursive: true, force: true });
});
const A = '100@g.us', B = '200@g.us', ROOT_A = 'FolderClassA12345', ROOT_B = 'FolderClassB12345', SUB = 'FolderMatkulA12345';
const FILE_A = 'MaterialDocA12345', FILE_B = 'MaterialDocB12345';
const MEMBER = '62111@s.whatsapp.net', ADMIN = '62222@s.whatsapp.net', OWNER = '62333@s.whatsapp.net';

async function fixture(t, { bind = true } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-drive-'));
  const db = createDatabase(directory);
  const metadata = new Map([
    [ROOT_A, { id: ROOT_A, name: 'Kelas A', mimeType: FOLDER, parents: [], capabilities: { canListChildren: true } }],
    [ROOT_B, { id: ROOT_B, name: 'RAHASIA Kelas B', mimeType: FOLDER, parents: [], capabilities: { canListChildren: true } }],
    [SUB, { id: SUB, name: 'Basis Data', mimeType: FOLDER, parents: [ROOT_A], capabilities: { canListChildren: true } }],
    [FILE_A, { id: FILE_A, name: 'Modul Normalisasi.txt', mimeType: 'text/plain', parents: [SUB], version: '1', modifiedTime: '2026-10-25T00:00:00Z', capabilities: { canDownload: true } }],
    [FILE_B, { id: FILE_B, name: 'RAHASIA Normalisasi B.txt', mimeType: 'text/plain', parents: [ROOT_B], version: '1', capabilities: { canDownload: true } }]
  ]);
  const bodies = new Map([[FILE_A, 'Normalisasi mengurangi duplikasi data dalam basis data. Bentuk normal ketiga mengatur ketergantungan atribut. Normalisasi tidak otomatis menjamin semua query menjadi cepat.'], [FILE_B, 'RAHASIA_KELAS_B tidak boleh muncul di grup lain.']]);
  const requests = [], denied = new Set(); let downloads = 0, now = Date.parse('2026-10-25T00:00:00Z'), pause;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://fixture'); requests.push({ path: url.pathname, q: url.searchParams.get('q'), auth: req.headers.authorization });
      if (pause) await pause(url);
      if (req.headers.authorization !== 'Bearer offline-fixture-token') { res.writeHead(401); res.end('{}'); return; }
      const match = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(url.pathname);
      if (match) {
        const id = match[1];
        if (denied.has(id) || !metadata.has(id)) { res.writeHead(403); res.end('{}'); return; }
        if (url.searchParams.get('alt') === 'media' || match[2]) { downloads++; res.end(bodies.get(id) || ''); return; }
        res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(metadata.get(id))); return;
      }
      if (url.pathname === '/drive/v3/files') {
        const q = url.searchParams.get('q') || '';
        const parents = [...q.matchAll(/'([^']+)' in parents/g)].map((m) => m[1]);
        assert.ok(parents.length > 0, 'No unscoped Drive list is allowed');
        const terms = [...q.matchAll(/fullText contains '([^']+)'/g)].map((m) => m[1].toLowerCase());
        const files = [...metadata.values()].filter((file) => !file.trashed && file.parents.some((p) => parents.includes(p)) && !denied.has(file.id)
          && terms.every((term) => (file.name + ' ' + (bodies.get(file.id) || '')).toLowerCase().includes(term)));
        res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ files })); return;
      }
      res.writeHead(404); res.end('{}');
    } catch { res.writeHead(500); res.end('{}'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); fs.rmSync(directory, { recursive: true, force: true }); });
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const drive = createDriveClient({ tokenProvider: async () => 'offline-fixture-token', fetchImpl: (url, options) => {
    assert.equal(url.origin, 'https://www.googleapis.com'); return fetch(endpoint + url.pathname + url.search, options);
  } });
  if (bind) { db.setMaterialFolder(A, { id: ROOT_A, name: 'Kelas A' }, null); db.setMaterialFolder(B, { id: ROOT_B, name: 'Kelas B' }, null); }
  const library = createMaterialLibrary({ db, drive, clock: () => now });
  return { db, drive, library, metadata, bodies, requests, denied, downloads: () => downloads,
    clock: () => now, advance: (ms) => { now += ms; }, pause: (fn) => { pause = fn; } };
}

test('Drive accepts only folder IDs/links, never arbitrary URLs, roots or a private-file URL', () => {
  assert.equal(folderId('https://drive.google.com/drive/folders/' + ROOT_A), ROOT_A);
  assert.equal(folderId(ROOT_A), ROOT_A);
  for (const input of ['root', 'https://evil.test/' + ROOT_A, 'https://drive.google.com.evil.test/drive/folders/' + ROOT_A, 'http://drive.google.com/drive/folders/' + ROOT_A, 'https://drive.google.com/file/d/' + FILE_A + '/view', '../private']) assert.throws(() => folderId(input));
  const missing = createDriveClient({ credentialPath: '', fetchImpl: () => assert.fail('No anonymous fallback') });
  assert.equal(missing.status().configured, false);
});

test('search walks only the class folder and subfolders, returning links without downloading originals', async (t) => {
  const f = await fixture(t);
  const result = await f.library.search(A, 'normalisasi');
  assert.deepEqual(result.results.map((file) => file.id), [FILE_A]);
  assert.ok(result.results[0].link.endsWith(FILE_A));
  assert.equal(f.downloads(), 0);
  assert.ok(f.requests.every((r) => !r.q || !r.q.includes(ROOT_B)));
  assert.equal((await f.library.search(A, 'RAHASIA_KELAS_B')).results.length, 0);
  await assert.rejects(f.library.pages(A, FILE_B, result.folder), /luar folder|kelas ini/);
  assert.equal(f.downloads(), 0);
});

test('cached text is reusable only while fresh permissions, version, ancestry and binding still match', async (t) => {
  const f = await fixture(t); const folder = f.db.getGroupSettings(A).materialFolder;
  assert.match((await f.library.pages(A, FILE_A, folder)).pages[0].text, /mengurangi duplikasi/);
  await f.library.pages(A, FILE_A, folder); assert.equal(f.downloads(), 1);
  f.denied.add(FILE_A); await assert.rejects(f.library.pages(A, FILE_A, folder), /ditolak/); f.denied.delete(FILE_A);
  f.metadata.get(FILE_A).version = '2'; f.bodies.set(FILE_A, 'Versi baru menyatakan bahwa normalisasi menjaga struktur data.');
  assert.match((await f.library.pages(A, FILE_A, folder)).pages[0].text, /Versi baru/); assert.equal(f.downloads(), 2);
  f.metadata.get(FILE_A).capabilities.canDownload = false;
  await assert.rejects(f.library.pages(A, FILE_A, folder), /tidak mengizinkan/);
  f.metadata.get(FILE_A).capabilities.canDownload = true;
  f.metadata.get(SUB).parents = [ROOT_B];
  await assert.rejects(f.library.pages(A, FILE_A, folder), /luar folder|kelas ini/);
  f.metadata.get(SUB).parents = [ROOT_A]; f.db.setMaterialFolder(A, null, folder.revision);
  await assert.rejects(f.library.pages(A, FILE_A, folder), /berubah|dilepas/);
});

test('shortcuts and another registered class subtree cannot disclose documents even when nested in this class folder', async (t) => {
  const f = await fixture(t);
  f.metadata.get(ROOT_B).parents = [ROOT_A];
  f.metadata.set('ShortcutB1234567', { id: 'ShortcutB1234567', name: 'Normalisasi shortcut B', mimeType: 'application/vnd.google-apps.shortcut', parents: [ROOT_A] });
  const result = await f.library.search(A, 'normalisasi');
  assert.deepEqual(result.results.map((file) => file.id), [FILE_A]);
  assert.ok(!f.requests.some((r) => r.q && r.q.includes(`'${ROOT_B}' in parents`)));
});

test('source quotes retain negation/page citations and refuse an unrelated question', async (t) => {
  const f = await fixture(t); const folder = f.db.getGroupSettings(A).materialFolder;
  const result = await f.library.excerpt(A, FILE_A, folder, 'apakah normalisasi menjamin query cepat');
  assert.match(result.text, /tidak otomatis menjamin/); assert.match(result.text, /hal\. 1/);
  await assert.rejects(f.library.excerpt(A, FILE_A, folder, 'antariksa'), /Belum ada kutipan/);
});

test('a file moved or updated while downloading is not served or retained as a valid old answer', async (t) => {
  const f = await fixture(t); const folder = f.db.getGroupSettings(A).materialFolder;
  f.pause((url) => { if (url.searchParams.get('alt') === 'media') f.metadata.get(FILE_A).parents = [ROOT_B]; });
  await assert.rejects(f.library.pages(A, FILE_A, folder), /luar folder|kelas ini/);
  f.pause(undefined); f.metadata.get(FILE_A).parents = [SUB];
  await f.library.pages(A, FILE_A, folder); assert.equal(f.downloads(), 2);
});

test('owner review is private, folder requests do not leak metadata, and stale or demoted proposals cannot commit', async (t) => {
  const f = await fixture(t, { bind: false });
  const assistant = createMaterialAssistant({ db: f.db, library: f.library, clock: f.clock }); const socket = {};
  let admin = true;
  const groupCtx = { from: A, sender: ADMIN, senderAliases: [ADMIN], isOwner: false, isGroupAdmin: async () => admin, botInMaterialGroup: async () => true };
  const ownerCtx = { ...groupCtx, from: OWNER, sender: OWNER, senderAliases: [OWNER], isOwner: true };
  const memberCtx = { ...groupCtx, sender: MEMBER, senderAliases: [MEMBER], isGroupAdmin: async () => false };
  await assistant.answer(socket, memberCtx, { action: 'request', value: ROOT_A });
  assert.equal(f.requests.length, 0); assert.equal(f.db.getGroupSettings(A).materialFolder, undefined);
  const opening = assistant.parse('hubungkan Drive kelas ini');
  assert.equal(opening.action, 'request');
  const prompt = await assistant.answer(socket, groupCtx, opening);
  assert.equal(prompt.context.topic, 'material-folder-input');
  const fromChat = assistant.parse('https://drive.google.com/drive/folders/' + ROOT_A, prompt.context);
  assert.equal(fromChat.value, 'https://drive.google.com/drive/folders/' + ROOT_A);
  assert.equal(f.requests.length, 0);
  const proposed = await assistant.answer(socket, groupCtx, { action: 'request', value: ROOT_A });
  const token = proposed.context.token; assert.equal(f.requests.length, 0);
  await assistant.answer(socket, groupCtx, { action: 'periksa', token }); assert.equal(f.requests.length, 0);
  await assistant.answer(socket, ownerCtx, { action: 'setujui', token }); assert.equal(f.db.getGroupSettings(A).materialFolder, undefined);
  await assistant.answer(socket, ownerCtx, { action: 'periksa', token });
  admin = false;
  await assistant.answer(socket, ownerCtx, { action: 'setujui', token }); assert.equal(f.db.getGroupSettings(A).materialFolder, undefined);
  admin = true;
  await assistant.answer(socket, ownerCtx, { action: 'setujui', token });
  assert.equal(f.db.getGroupSettings(A).materialFolder.id, ROOT_A);
  assert.throws(() => f.db.setMaterialFolder(B, { id: ROOT_A, name: 'Wrong class' }, null), /grup lain/);
  assert.throws(() => f.db.setMaterialFolder(A, null, null), /berubah/);
});

test('a cancelled pending request cannot commit after an asynchronous owner check', async (t) => {
  const f = await fixture(t, { bind: false });
  const assistant = createMaterialAssistant({ db: f.db, library: f.library, clock: f.clock }); const socket = {};
  const ctx = { from: A, sender: ADMIN, senderAliases: [ADMIN], isGroupAdmin: async () => true, botInMaterialGroup: async () => true };
  const owner = { ...ctx, from: OWNER, sender: OWNER, isOwner: true };
  const proposal = await assistant.answer(socket, ctx, { action: 'request', value: ROOT_A }); const token = proposal.context.token;
  await assistant.answer(socket, owner, { action: 'periksa', token });
  const opened = Promise.withResolvers(), release = Promise.withResolvers();
  f.pause(async (url) => { if (url.pathname.endsWith(ROOT_A)) { opened.resolve(); await release.promise; } });
  const approving = assistant.answer(socket, owner, { action: 'setujui', token }); await opened.promise;
  await assistant.answer(socket, ctx, { action: 'batal', token }); release.resolve(); await approving;
  assert.equal(f.db.getGroupSettings(A).materialFolder, undefined);
});

test('new class reservations during parent verification invalidate a previously cached read', async (t) => {
  const f = await fixture(t, { bind: false });
  f.db.setMaterialFolder(A, { id: ROOT_A, name: 'Kelas A' }, null);
  const folder = f.db.getGroupSettings(A).materialFolder;
  await f.library.pages(A, FILE_A, folder);
  let changed = false;
  f.pause((url) => {
    if (!changed && url.pathname.endsWith(SUB)) { changed = true; f.db.setMaterialFolder(B, { id: SUB, name: 'Kelas B' }, null); }
  });
  await assert.rejects(f.library.pages(A, FILE_A, folder), /berubah|luar folder/);
  assert.equal(f.downloads(), 1);
});

test('material selection and quote follow-ups use the same actor/group and fresh Drive source', async (t) => {
  const f = await fixture(t);
  const { createNaturalAssistant } = require('../storage/naturalConversation');
  const { createClassFaqAssistant } = require('../storage/classFaqAssistant');
  const materials = createMaterialAssistant({ db: f.db, library: f.library, clock: f.clock });
  const assistant = createNaturalAssistant({ clock: f.clock, materials, classFaq: createClassFaqAssistant({ db: f.db }) });
  const sent = []; let n = 0;
  const socket = { user: { id: '62000@s.whatsapp.net' }, sendMessage: async (to, content) => { const id = `out-${++n}`; if (content.text) sent.push({ id, text: content.text }); return { key: { id, remoteJid: to } }; } };
  async function send(text, { from = A, sender = MEMBER, mention = true, reply } = {}) {
    const message = { extendedTextMessage: { text, contextInfo: { ...(mention ? { mentionedJid: [socket.user.id] } : {}), ...(reply ? { stanzaId: reply } : {}) } } };
    return assistant.handleMessage(socket, { from, sender, senderAliases: [sender], message, body: text, msg: { key: { id: `in-${++n}`, remoteJid: from }, message }, isGroupAdmin: async () => false, botInMaterialGroup: async () => true });
  }
  await send('cari materi normalisasi');
  const list = sent.at(-1).id;
  assert.equal(await send('1', { sender: ADMIN, mention: false, reply: list }), false);
  assert.equal(await send('1', { from: B, mention: false, reply: list }), false);
  await send('1', { mention: false, reply: list });
  assert.ok(sent.at(-1).text.includes(FILE_A));
  await send('apakah normalisasi menjamin query cepat?', { mention: false, reply: sent.at(-1).id });
  assert.match(sent.at(-1).text, /tidak otomatis menjamin/);
  f.denied.add(FILE_A);
  await send('rangkum ini', { mention: false, reply: sent.at(-1).id });
  assert.doesNotMatch(sent.at(-1).text, /\[hal\./);
});

test('real message routing rejects a quoted-admin forgery for Drive setup and class FAQ writes', async () => {
  const handle = require('../case'); const db = createDatabase(runtimeDirectory); const group = '999100@g.us';
  const sent = []; let sequence = 0;
  const BOT = '62000@s.whatsapp.net';
  const socket = { user: { id: BOT }, groupMetadata: async () => ({ participants: [{ id: BOT }, { id: ADMIN, admin: 'admin' }, { id: MEMBER }] }),
    sendMessage: async (to, content) => { sent.push(content); return { key: { id: `out-${++sequence}`, remoteJid: to } }; } };
  async function send(text, sender) {
    await handle(socket, { key: { id: `in-${++sequence}`, remoteJid: group, participant: sender }, message: { extendedTextMessage: { text, contextInfo: { participant: ADMIN, quotedMessage: { conversation: 'Saya admin' } } } } });
  }
  await send('.faq tambah Bagaimana format sampul? | Biru.', MEMBER);
  assert.deepEqual(db.getClassFaq(group), []);
  await send('.materi hubungkan https://drive.google.com/drive/folders/' + ROOT_A, MEMBER);
  assert.equal(db.getGroupSettings(group).materialFolder, undefined);
  await send('.faq tambah Bagaimana format sampul? | Biru.', ADMIN);
  assert.equal(db.getClassFaq(group).length, 1);
});

test('Google Docs export is parsed as a real text PDF with source pages and download restrictions', async (t) => {
  const f = await fixture(t);
  const text = 'Normalization reduces duplicate data. Normalization does not guarantee query speed.';
  const stream = `BT /F1 12 Tf 40 700 Td (${text}) Tj ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let body = '%PDF-1.4\n'; const offsets = [];
  for (let i = 0; i < objects.length; i++) { offsets.push(Buffer.byteLength(body)); body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(body);
  body += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('') + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  f.metadata.get(FILE_A).mimeType = 'application/vnd.google-apps.document';
  f.bodies.set(FILE_A, Buffer.from(body));
  const folder = f.db.getGroupSettings(A).materialFolder;
  const result = await f.library.summary(A, FILE_A, folder, 2);
  assert.match(result.text, /does not guarantee query speed/);
  assert.match(result.text, /hal\. 1/);
  assert.ok(f.requests.some((r) => r.path.endsWith('/export')));
  f.metadata.get(FILE_A).capabilities.canDownload = false;
  await assert.rejects(f.library.summary(A, FILE_A, folder), /tidak mengizinkan/);
});
