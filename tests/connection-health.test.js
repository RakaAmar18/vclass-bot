const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConnectionHealth, formatDowntime, duration } = require('../storage/connectionHealth');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-health-'));
  const sessionDirectory = path.join(root, 'session');
  let now = Date.parse('2026-11-07T08:00:00Z');
  const health = createConnectionHealth({ directory: path.join(root, 'database'), sessionDirectory, clock: () => now });
  return { root, sessionDirectory, health, advance(ms) { now += ms; }, cleanup() { fs.rmSync(root, { recursive: true, force: true }); } };
}

test('short restarts are not reported, long outages are reported once with their cause', (t) => {
  const f = fixture(); t.after(f.cleanup);
  assert.equal(f.health.takeDowntime(), null);
  f.health.heartbeat();
  f.advance(3 * 60000);
  assert.equal(f.health.takeDowntime(), null, 'a deploy restart is silent');
  f.advance(30000);
  f.health.markDown('logout');
  f.advance(60000);
  f.health.markDown('network');
  f.advance(6 * 3600000);
  const outage = f.health.takeDowntime();
  assert.equal(outage.reason, 'logout', 'later network failures do not hide the logout');
  assert.equal(outage.to - outage.from, 6 * 3600000 + 60000);
  assert.equal(f.health.takeDowntime(), null, 'reported only once');
});

test('outage starts at the first failure, not at a later reconnect attempt', (t) => {
  const f = fixture(); t.after(f.cleanup);
  f.health.heartbeat();
  f.advance(20000);
  f.health.markDown('network');
  const start = Date.parse('2026-11-07T08:00:20Z');
  f.advance(20 * 60000);
  f.health.markDown('network');
  f.advance(5 * 60000);
  const outage = f.health.takeDowntime();
  assert.equal(outage.from, start);
  assert.equal(outage.reason, 'network');
});

test('logged-out session is archived, never-paired session is discarded, registered session is protected', (t) => {
  const f = fixture(); t.after(f.cleanup);
  assert.equal(f.health.archiveSession(), null);
  fs.mkdirSync(f.sessionDirectory);
  fs.writeFileSync(path.join(f.sessionDirectory, 'creds.json'), '{}');
  const archived = f.health.archiveSession();
  assert.match(path.basename(archived), /^session\.loggedout-20261107-150000$/);
  assert.ok(fs.existsSync(path.join(archived, 'creds.json')));
  assert.ok(!fs.existsSync(f.sessionDirectory));
  fs.mkdirSync(f.sessionDirectory);
  assert.throws(() => f.health.discardUnregistered({ registered: true }));
  assert.ok(fs.existsSync(f.sessionDirectory));
  f.health.discardUnregistered({ registered: false });
  assert.ok(!fs.existsSync(f.sessionDirectory));
});

test('pairing retries are quick at first, then slow down, and reset after success', () => {
  const f = fixture();
  try {
    const delays = Array.from({ length: 7 }, () => f.health.nextPairingDelay());
    assert.deepEqual(delays, [0, 5000, 5000, 600000, 1800000, 1800000, 1800000]);
    f.health.pairingCompleted();
    assert.equal(f.health.nextPairingDelay(), 0);
  } finally { f.cleanup(); }
});

test('a fresh install without history never reports an outage', (t) => {
  const f = fixture(); t.after(f.cleanup);
  f.health.markDown('network');
  f.advance(3600000);
  assert.equal(f.health.takeDowntime(), null);
});

test('corrupt health file is treated as no history', (t) => {
  const f = fixture(); t.after(f.cleanup);
  fs.mkdirSync(path.join(f.root, 'database'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'database', 'connection-health.json'), '{oops');
  assert.equal(f.health.takeDowntime(), null);
});

test('downtime notice is short Indonesian text in WIB', () => {
  assert.equal(duration(90 * 60000), '1 jam 30 menit');
  assert.equal(duration(26 * 3600000), '1 hari 2 jam');
  const text = formatDowntime({ from: Date.parse('2026-11-07T08:20:52Z'), to: Date.parse('2026-11-07T15:00:20Z'), reason: 'logout' });
  assert.match(text, /^\*VClass Bot aktif lagi\*/);
  assert.match(text, /offline 6 jam 39 menit \(07\/11 15:20–22:00 WIB\)/);
  assert.match(text, /401/);
  const overnight = formatDowntime({ from: Date.parse('2026-11-06T16:00:00Z'), to: Date.parse('2026-11-07T01:00:00Z'), reason: 'unknown' });
  assert.match(overnight, /06\/11 23:00 – 07\/11 08:00 WIB/);
  assert.match(overnight, /dihentikan/);
});
