const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { OAuth2Client } = require('google-auth-library');
const { DRIVE_ID } = require('./materialPolicy');
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'application/vnd.google-apps.folder';
const MAX_BYTES = 8 * 1024 * 1024;
const PROJECT = path.resolve(__dirname, '..');

function outsideProject(filename) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw new Error('Path kredensial harus absolut dan di luar proyek.');
  const relative = path.relative(fs.realpathSync(PROJECT), path.resolve(filename));
  if (!relative || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) throw new Error('Path kredensial harus di luar proyek.');
  // Resolve the parent too: a symlinked directory must not lead back into the project.
  const parent = fs.realpathSync(path.dirname(filename));
  const resolved = path.join(parent, path.basename(filename));
  const actual = path.relative(fs.realpathSync(PROJECT), resolved);
  if (!actual || actual !== '..' && !actual.startsWith('..' + path.sep) && !path.isAbsolute(actual)) throw new Error('Path kredensial harus di luar proyek.');
  return resolved;
}
function privateJson(filename) {
  const resolved = outsideProject(filename);
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536 || process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600) throw new Error('File kredensial harus file biasa privat 0600.');
  return JSON.parse(fs.readFileSync(resolved, 'utf8'));
}
function exactScope(scope) { return typeof scope === 'string' && scope.trim() === SCOPE; }
function oauthClient(key) {
  return new OAuth2Client({ clientId: key.client_id, clientSecret: key.client_secret, transporterOptions: { timeout: 10000, retry: false } });
}
function createDriveUploadClient({ credentialPath = process.env.VCLASS_DRIVE_UPLOAD_CREDENTIALS, fetchImpl = globalThis.fetch, oauthFactory = oauthClient } = {}) {
  let oauth;
  function credentials() {
    if (oauth) return oauth;
    if (!credentialPath) throw new Error('Unggah Drive belum disiapkan owner. Pasang OAuth drive.file privat melalui VCLASS_DRIVE_UPLOAD_CREDENTIALS; akun baca tidak bisa mengunggah.');
    try {
      const key = privateJson(credentialPath);
      if (!key || !exactScope(key.scope) || typeof key.client_id !== 'string' || !key.client_id.endsWith('.apps.googleusercontent.com')
        || typeof key.client_secret !== 'string' || !key.client_secret || typeof key.refresh_token !== 'string' || !key.refresh_token
        || key.token_uri !== undefined || key.type !== undefined && key.type !== 'authorized_user') throw new Error();
      oauth = oauthFactory(key);
      oauth.setCredentials({ refresh_token: key.refresh_token });
      return oauth;
    } catch { throw new Error('Kredensial unggah OAuth tidak aman/tidak valid. Owner perlu file privat di luar proyek dengan scope drive.file saja.'); }
  }
  function status() { try { credentials(); return { configured: true }; } catch (error) { return { configured: false, reason: error.message }; } }
  async function request(endpoint, { method = 'GET', metadata, body, contentType, signal } = {}) {
    const auth = credentials();
    let token;
    try { token = (await auth.getAccessToken()).token; }
    catch { throw new Error('Autentikasi unggah Drive gagal. Owner perlu memperbarui persetujuan OAuth drive.file.'); }
    if (typeof token !== 'string' || !token) throw new Error('Token unggah Drive tidak tersedia. Owner perlu memperbarui OAuth.');
    const headers = { Authorization: `Bearer ${token}` };
    if (metadata) { body = JSON.stringify(metadata); contentType = 'application/json; charset=UTF-8'; }
    if (contentType) headers['Content-Type'] = contentType;
    let response;
    try {
      response = await fetchImpl(endpoint, { method, headers, body, ...(body && typeof body !== 'string' ? { duplex: 'half' } : {}), redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(); }
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 65536) throw new Error();
        chunks.push(Buffer.from(chunk));
      }
      return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    } catch { throw new Error('Drive tidak mengakui operasi dengan aman. Jika operasi tulis sudah dikirim, hasilnya mungkin sudah tersimpan; owner perlu memeriksa My Drive sebelum mencoba lagi.'); }
  }
  const fields = 'id,name,mimeType,parents,trashed,appProperties';
  function validateFolder(file, group, expectedId) {
    if (!file || !DRIVE_ID.test(file.id) || expectedId && file.id !== expectedId || file.mimeType !== FOLDER || file.trashed
      || file.appProperties?.vclassManaged !== 'true' || file.appProperties?.vclassGroup !== group
      || typeof file.name !== 'string' || !Array.isArray(file.parents || []) || (file.parents || []).some((id) => !DRIVE_ID.test(id))) throw new Error('Folder unggah bukan folder yang dibuat aplikasi untuk kelas ini. Buat melalui .folder-materi buat.');
    return file;
  }
  async function getFolder(id, group, signal) {
    if (!DRIVE_ID.test(id) || !/^\d+(?:-\d+)?@g\.us$/.test(group)) throw new Error('Cakupan folder unggah tidak valid.');
    return validateFolder(await request(`https://www.googleapis.com/drive/v3/files/${id}?fields=${encodeURIComponent(fields)}`, { signal }), group, id);
  }
  async function createFolder(name, group, signal) {
    if (!/^\d+(?:-\d+)?@g\.us$/.test(group) || typeof name !== 'string' || !name || name.length > 180) throw new Error('Nama/grup folder tidak valid.');
    return validateFolder(await request(`https://www.googleapis.com/drive/v3/files?fields=${encodeURIComponent(fields)}`, { method: 'POST', metadata: { name, mimeType: FOLDER, appProperties: { vclassManaged: 'true', vclassGroup: group } }, signal }), group);
  }
  async function shareReader(id, group, email, signal) {
    if (typeof email !== 'string' || !/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.gserviceaccount\.com$/.test(email)) throw new Error('Akun baca service account belum dikonfigurasi. Tidak membagikan folder ke publik.');
    await getFolder(id, group, signal);
    const permission = await request(`https://www.googleapis.com/drive/v3/files/${id}/permissions?sendNotificationEmail=false&fields=id,type,role,emailAddress`, { method: 'POST', metadata: { type: 'user', role: 'reader', emailAddress: email }, signal });
    if (!permission?.id || permission.type !== 'user' || permission.role !== 'reader' || permission.emailAddress !== email) throw new Error('Drive belum mengakui izin Viewer akun baca. Folder mungkin sudah dibagikan; owner perlu memeriksa izin sebelum mencoba lagi.');
  }
  async function upload({ folderId, group, name, mimeType, bytes, signal }) {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES || typeof name !== 'string' || !name || name.length > 180 || /[\\/\u0000-\u001f\u007f]/.test(name)
      || !['application/pdf', 'text/plain', 'text/markdown', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(mimeType)) throw new Error('Dokumen unggah tidak valid.');
    await getFolder(folderId, group, signal);
    const boundary = 'vclass_' + randomBytes(24).toString('hex');
    const prefix = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folderId], appProperties: { vclassManaged: 'true', vclassGroup: group } })}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`);
    async function* multipart() { yield prefix; for (let offset = 0; offset < bytes.length; offset += 65536) yield bytes.subarray(offset, offset + 65536); yield Buffer.from(`\r\n--${boundary}--\r\n`); }
    const file = await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,parents', { method: 'POST', body: multipart(), contentType: `multipart/related; boundary=${boundary}`, signal });
    if (!file || !DRIVE_ID.test(file.id) || file.name !== name || !Array.isArray(file.parents) || file.parents.length !== 1 || file.parents[0] !== folderId) throw new Error('Drive mungkin telah menyimpan dokumen tetapi tanda terima tidak sesuai folder. Owner perlu merekonsiliasi My Drive; jangan mengunggah ulang otomatis.');
    return file;
  }
  return { status, getFolder, createFolder, shareReader, upload };
}
module.exports = { createDriveUploadClient, SCOPE, MAX_BYTES, outsideProject, privateJson, exactScope, oauthClient };
