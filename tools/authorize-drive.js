#!/usr/bin/env node
const fs = require('node:fs');
const http = require('node:http');
const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const { spawn } = require('node:child_process');
const { OAuth2Client } = require('google-auth-library');
const { SCOPE, outsideProject, exactScope } = require('../storage/driveUploadClient');
const CALLBACK_PATH = '/oauth2/drive-upload/callback';

function desktopClient(filename) {
  try {
    const resolved = outsideProject(filename), stat = fs.lstatSync(resolved);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error();
    const installed = JSON.parse(fs.readFileSync(resolved, 'utf8'))?.installed;
    if (!installed || typeof installed.client_id !== 'string' || !/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(installed.client_id)
      || typeof installed.client_secret !== 'string' || !installed.client_secret || installed.client_secret.length > 4096
      || installed.token_uri !== undefined && installed.token_uri !== 'https://oauth2.googleapis.com/token'
      || installed.auth_uri !== undefined && installed.auth_uri !== 'https://accounts.google.com/o/oauth2/auth') throw new Error();
    // Do not forward JSON redirect/auth/token URLs to the OAuth library.
    return { client_id: installed.client_id, client_secret: installed.client_secret };
  } catch { throw new Error('Desktop OAuth JSON tidak valid. Gunakan unduhan Desktop client resmi di luar proyek, bukan service account atau Web client.'); }
}
function openBrowser(url) {
  const command = process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  const child = spawn(command, args, { shell: false, stdio: 'ignore', detached: true, windowsHide: true });
  child.once('error', () => {}); child.unref();
}
function authorizeDrive({ clientPath, outPath, timeoutMs = 5 * 60 * 1000, onConsent, oauthFactory = (key, redirectUri) => new OAuth2Client({ clientId: key.client_id, clientSecret: key.client_secret, redirectUri, transporterOptions: { timeout: 10000, retry: false } }) } = {}) {
  let key, output;
  try {
    key = desktopClient(clientPath); output = outsideProject(outPath);
    if (fs.existsSync(output)) throw new Error('File output sudah ada. Pilih path baru; kredensial tidak ditimpa.');
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 10 * 60 * 1000) throw new Error('Batas waktu OAuth harus maksimal 10 menit.');
  } catch (error) { return Promise.reject(error); }
  return new Promise((resolve, reject) => {
    const state = randomBytes(32).toString('hex');
    const verifier = randomBytes(48).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    let finished = false, processing = false, oauth, redirectUri;
    const server = http.createServer();
    server.requestTimeout = 10000; server.headersTimeout = 10000; server.maxHeadersCount = 32;
    const timer = setTimeout(() => finish(new Error('Persetujuan OAuth kedaluwarsa. Jalankan lagi; tidak ada token yang ditampilkan.')), timeoutMs);
    function finish(error, result) {
      if (finished) return;
      finished = true; clearTimeout(timer);
      const shutdown = setTimeout(() => server.closeAllConnections(), 1000);
      shutdown.unref();
      server.close(() => { clearTimeout(shutdown); if (error) reject(error); else resolve(result); });
      server.closeIdleConnections();
    }
    server.once('error', () => finish(new Error('Listener OAuth loopback gagal dijalankan. Periksa port lokal lalu coba lagi.')));
    server.on('request', async (request, response) => {
      let url;
      try { url = new URL(request.url, redirectUri); } catch { response.writeHead(400).end('Invalid request'); return; }
      if (url.pathname !== CALLBACK_PATH) { response.writeHead(404).end('Not found'); return; }
      if (request.method !== 'GET' || request.headers.host !== new URL(redirectUri).host || url.origin !== new URL(redirectUri).origin) {
        response.writeHead(400).end('Invalid callback'); finish(new Error('Callback OAuth tidak valid; persetujuan dibatalkan.')); return;
      }
      if (processing || finished) { response.writeHead(409).end('Already handled'); return; }
      processing = true;
      const receivedState = url.searchParams.get('state');
      const stateOk = typeof receivedState === 'string' && /^[a-f0-9]{64}$/.test(receivedState) && url.searchParams.getAll('state').length === 1
        && timingSafeEqual(Buffer.from(receivedState, 'utf8'), Buffer.from(state, 'utf8'));
      if (!stateOk) { response.writeHead(400).end('Authorization state mismatch'); finish(new Error('State OAuth tidak sesuai. Tidak ada kredensial disimpan.')); return; }
      if (url.searchParams.has('error')) { response.writeHead(400).end('Authorization declined'); finish(new Error('Persetujuan Google ditolak/dibatalkan. Tidak ada kredensial disimpan.')); return; }
      const code = url.searchParams.get('code');
      if (!code || code.length > 8192 || url.searchParams.getAll('code').length !== 1) { response.writeHead(400).end('Missing authorization code'); finish(new Error('Callback tidak memiliki kode OAuth yang valid.')); return; }
      let tokens;
      try { tokens = (await oauth.getToken({ code, codeVerifier: verifier, redirect_uri: redirectUri })).tokens; }
      catch { response.writeHead(400).end('Token exchange failed'); finish(new Error('Penukaran OAuth gagal. Periksa Desktop client/consent; detail rahasia tidak ditampilkan.')); return; }
      if (finished) { response.destroy(); return; }
      if (!tokens || typeof tokens.refresh_token !== 'string' || !tokens.refresh_token || !exactScope(tokens.scope)) {
        response.writeHead(400).end('Only drive.file with an offline refresh token is accepted');
        finish(new Error('Google tidak memberikan refresh token dengan scope drive.file saja. Hapus persetujuan aplikasi yang lebih luas di akun Google lalu ulangi consent.')); return;
      }
      let fd;
      try {
        // Revalidate the resolved parent after consent; never overwrite an existing credential.
        if (outsideProject(output) !== output) throw new Error();
        fd = fs.openSync(output, 'wx', 0o600);
        fs.fchmodSync(fd, 0o600);
        fs.writeFileSync(fd, JSON.stringify({ client_id: key.client_id, client_secret: key.client_secret, refresh_token: tokens.refresh_token, scope: SCOPE }) + '\n', 'utf8');
        fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      } catch {
        if (fd !== undefined) fs.closeSync(fd);
        response.writeHead(500).end('Could not save private credentials');
        finish(new Error('Kredensial tidak dapat disimpan secara eksklusif/privat. Periksa path/izin; tidak ada token ditampilkan. Jika file parsial muncul, owner harus menanganinya sendiri.')); return;
      }
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end('Persetujuan Drive selesai. Anda dapat menutup tab ini.');
      finish(null, { path: output, scope: SCOPE });
    });
    server.listen(0, '127.0.0.1', async () => {
      if (finished) return;
      redirectUri = `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;
      try {
        oauth = oauthFactory(key, redirectUri);
        const url = oauth.generateAuthUrl({ response_type: 'code', access_type: 'offline', prompt: 'consent', scope: [SCOPE], state, code_challenge: challenge, code_challenge_method: 'S256', include_granted_scopes: false });
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:' || parsed.hostname !== 'accounts.google.com' || parsed.port || parsed.username || parsed.password) throw new Error();
        if (onConsent) await onConsent(url);
      } catch { finish(new Error('Persetujuan OAuth tidak dapat dimulai; detail kredensial tidak ditampilkan.')); }
    });
  });
}
async function main(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--open') options.open = true;
    else if (['--client', '--out'].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith('--')) options[args[i++].slice(2)] = args[i];
    else throw new Error('Usage: node tools/authorize-drive.js --client <absolute Desktop OAuth JSON outside repo> --out <new absolute private JSON outside repo> [--open]');
  }
  if (!options.client || !options.out) throw new Error('Usage: node tools/authorize-drive.js --client <absolute Desktop OAuth JSON outside repo> --out <new absolute private JSON outside repo> [--open]');
  await authorizeDrive({ clientPath: options.client, outPath: options.out, onConsent: (url) => {
    process.stdout.write('Buka tautan consent Google ini di browser lokal (jangan bagikan tautannya):\n' + url + '\n');
    if (options.open) openBrowser(url);
  } });
  process.stdout.write('Kredensial privat drive.file tersimpan. Jangan kirim file ke WhatsApp atau commit ke Git. Atur ACL privat juga bila memakai Windows; transfer ke server sebagai file 0600 di luar repo.\n');
}
if (require.main === module) main().catch((error) => { process.stderr.write(String(error.message) + '\n'); process.exitCode = 1; });
module.exports = { authorizeDrive, desktopClient, main };
