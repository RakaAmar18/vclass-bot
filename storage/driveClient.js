const fs = require('node:fs');
const { JWT } = require('google-auth-library');
const { DRIVE_ID: ID } = require('./materialPolicy');
const FOLDER = 'application/vnd.google-apps.folder';
const DOC = 'application/vnd.google-apps.document';
const FILE_FIELDS = 'id,name,mimeType,parents,modifiedTime,version,size,md5Checksum,resourceKey,trashed,capabilities';

function folderId(input) {
  const value = String(input || '').trim();
  if (ID.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'drive.google.com' || url.username || url.password || url.port) throw new Error();
    const match = /^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{10,200})\/?$/.exec(url.pathname);
    if (match) return match[1];
  } catch { /* Only a real Drive folder link or opaque ID is accepted. */ }
  throw new Error('Gunakan tautan folder https://drive.google.com/drive/folders/<ID>, bukan tautan file atau seluruh My Drive.');
}

function createDriveClient({ credentialPath = process.env.VCLASS_DRIVE_CREDENTIALS || process.env.GOOGLE_APPLICATION_CREDENTIALS,
  fetchImpl = globalThis.fetch, tokenProvider } = {}) {
  let client, email;
  function credentials() {
    if (client) return;
    if (!credentialPath) throw new Error('Akses Drive belum disiapkan owner bot. Kredensial baca-saja harus dipasang di server, bukan dikirim melalui chat.');
    try {
      const stat = fs.lstatSync(credentialPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536 || process.platform !== 'win32' && (stat.mode & 0o077) !== 0) throw new Error();
      const key = JSON.parse(fs.readFileSync(credentialPath, 'utf8'));
      if (key.type !== 'service_account' || typeof key.client_email !== 'string' || !key.client_email.endsWith('.gserviceaccount.com') || typeof key.private_key !== 'string') throw new Error();
      email = key.client_email;
      client = new JWT({ email, key: key.private_key, scopes: ['https://www.googleapis.com/auth/drive.readonly'], transporterOptions: { timeout: 10000, retry: false } });
    } catch { throw new Error('Kredensial Drive tidak dapat dibaca dengan aman. Owner perlu memeriksa file service account di server.'); }
  }
  function status() {
    if (tokenProvider) return { configured: true, serviceEmail: null };
    try { credentials(); return { configured: true, serviceEmail: email }; }
    catch (error) { return { configured: false, reason: error.message }; }
  }
  async function request(path, params, { signal, binary = false, resource } = {}) {
    let token;
    try {
      if (tokenProvider) token = await tokenProvider();
      else { credentials(); token = (await client.getAccessToken()).token; }
    } catch (error) {
      if (!credentialPath && !tokenProvider) throw error;
      throw new Error('Autentikasi Drive gagal. Owner perlu memeriksa service account; tidak ada akses anonim sebagai pengganti.');
    }
    if (!token || typeof token !== 'string') throw new Error('Token akses Drive belum tersedia.');
    const url = new URL('https://www.googleapis.com/drive/v3/' + path);
    url.search = new URLSearchParams(params);
    const headers = { Authorization: `Bearer ${token}` };
    if (resource?.resourceKey) headers['X-Goog-Drive-Resource-Keys'] = `${resource.id}/${resource.resourceKey}`;
    const response = await fetchImpl(url, { headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(response.status === 403 || response.status === 404 ? 'Akses Drive ditolak atau materi sudah tidak tersedia. Minta admin memeriksa izin folder/file.'
        : response.status === 429 ? 'Kuota Drive sedang terbatas. Coba lagi nanti.' : 'Layanan Drive belum dapat diakses. Coba lagi nanti.');
    }
    const max = binary ? 8 * 1024 * 1024 : 1024 * 1024;
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > max) throw new Error(binary ? 'Materi melebihi batas unduhan 8 MiB.' : 'Daftar Drive terlalu besar untuk diproses.');
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    return binary ? bytes : JSON.parse(bytes.toString('utf8'));
  }
  function validate(file) {
    if (!file || !ID.test(file.id) || typeof file.name !== 'string' || file.name.length > 500 || typeof file.mimeType !== 'string'
      || !Array.isArray(file.parents || []) || (file.parents || []).some((id) => !ID.test(id) && id !== 'root')) throw new Error('Metadata Drive tidak valid.');
    if (file.version !== undefined && typeof file.version !== 'string'
      || file.size !== undefined && !/^\d+$/.test(file.size)
      || file.resourceKey !== undefined && (typeof file.resourceKey !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(file.resourceKey))) throw new Error('Metadata Drive tidak valid.');
    return file;
  }
  async function get(id, signal) {
    if (!ID.test(id)) throw new Error('ID materi Drive tidak valid.');
    const file = validate(await request('files/' + id, { fields: FILE_FIELDS, supportsAllDrives: 'true' }, { signal }));
    if (file.id !== id) throw new Error('ID hasil Drive berbeda dari materi yang diminta.');
    return file;
  }
  async function list(parent, { token, terms = [], parents, signal } = {}) {
    const ids = parents || [parent];
    if (!ids.length || ids.length > 20 || ids.some((id) => !ID.test(id))) throw new Error('Cakupan folder Drive tidak valid.');
    const q = '(' + ids.map((id) => `'${id}' in parents`).join(' or ') + ') and trashed = false'
      + terms.map((term) => ` and fullText contains '${term.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join('');
    const params = { q, fields: `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`, pageSize: '100', spaces: 'drive', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' };
    if (token) params.pageToken = token;
    const data = await request('files', params, { signal });
    if (!data || data.error || data.incompleteSearch || data.files !== undefined && !Array.isArray(data.files)
      || data.nextPageToken !== undefined && (typeof data.nextPageToken !== 'string' || data.nextPageToken.length > 4096)) throw new Error('Pencarian Drive belum lengkap. Coba lagi atau kecilkan folder materi.');
    return { files: (data.files || []).map(validate), next: data.nextPageToken };
  }
  async function content(file, signal) {
    validate(file);
    if (file.capabilities?.canDownload !== true) throw new Error('Pemilik Drive tidak mengizinkan unduhan/ekstraksi materi ini.');
    if (file.mimeType === DOC) return request(`files/${file.id}/export`, { mimeType: 'application/pdf' }, { signal, binary: true, resource: file });
    if (!['application/pdf', 'text/plain', 'text/markdown'].includes(file.mimeType)) throw new Error('Isi yang dapat dibaca saat ini: PDF bertulisan, TXT/Markdown UTF-8, dan Google Docs. File lain hanya ditampilkan tautannya.');
    if (Number(file.size) > 8 * 1024 * 1024) throw new Error('Materi melebihi batas unduhan 8 MiB.');
    return request(`files/${file.id}`, { alt: 'media', supportsAllDrives: 'true' }, { signal, binary: true, resource: file });
  }
  return { status, get, list, content };
}

module.exports = { createDriveClient, folderId, FOLDER, DOC, ID };
