const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEvaluationStore, redactTemplate, summarizeParsed } = require('../storage/evaluationStore');
const { createDatabase } = require('../database/dbManager');

const GROUP = '120363000111@g.us';
const OTHER = '120363000222@g.us';
const ACTOR = '628123456789@s.whatsapp.net';
const START = 1790000000000;
const WEEK = 7 * 86400000;

function fixture(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-evaluation-'));
  const directory = path.join(parent, 'private');
  let time = START;
  const clock = () => time;
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return { parent, directory, clock, store: createEvaluationStore({ directory, clock }),
    setTime(value) { time = value; }, advance(value = 1) { time += value; } };
}
function add(store, options = {}) {
  return store.add({ group: GROUP, actor: ACTOR, kind: 'unknown', input: 'tolong cek tugas rahasiaNonce',
    parsed: { kind: 'unknown' }, ...options });
}
function bytes(directory) {
  return fs.readFileSync(path.join(directory, 'evaluation.json'), 'utf8');
}

// Public seams: structural redaction, parsed summaries, the store factory and
// optional settings validation. Disk reads assert the promised privacy boundary.
test('structural redaction drops unknown names, credentials, identifiers and contact data', () => {
  const raw = 'Tolong cari tugas Budi Santoso Akuntansi noncedb93e6\n' +
    'T123 P987 2026-10-22 22/10/2026 18:30 44 @628123456789\n' +
    'https://private.example/path?key=s3cr3t nama@example.org www.hidden.dev/path ' +
    '628123456789 120363000111@g.us 628123456789@s.whatsapp.net\n' +
    '--option=valuenonce --api-key=credentialABC';
  const template = redactTemplate(raw);
  for (const secret of ['budi', 'santoso', 'akuntansi', 'noncedb93e6', 't123', 'p987', '2026', '18:30',
    '628123456789', 'example', 'hidden', 'private', 'valuenonce', 'credentialabc', 's3cr3t']) {
    assert.equal(template.includes(secret), false, secret);
  }
  assert.match(template, /tolong cari tugas/);
  for (const marker of ['<teks>', '<id_tugas>', '<id_praktikum>', '<tanggal>', '<waktu>', '<angka>',
    '<mention>', '<url>', '<email>', '<telepon>', '<identitas>', '<rahasia>']) assert.ok(template.includes(marker), marker);
  assert.equal(redactTemplate(template), template);
});

test('replacement and field payloads remain opaque even when composed of allowlisted intent words', () => {
  const cases = [
    ['ubah T4 jadi tugas besok', ['tugas besok']],
    ['ganti P3 menjadi menu bantuan', ['menu bantuan']],
    ['label tugas besok', ['tugas besok']],
    ['password=besok', ['besok']],
    ['token: tugas menu bantuan', ['tugas menu bantuan']],
    ['api_key=deadline', ['deadline']],
    ['password:\nbesok', ['besok']],
    ['API KEY = tugas', ['tugas']],
    ['nama saya Senin', ['senin']],
    ['saya bernama Tugas', ['tugas']],
    ['alamat: jadwal besok', ['jadwal besok']],
    ['judul: tugas besok', ['tugas besok']],
    ['catatan: hapus semua tugas', ['hapus semua tugas']],
    ['matkul: praktikum minggu ini', ['praktikum minggu ini']],
    ['link https://private.example/secret', ['private.example']],
    ['.tugas-edit T12 judul menjadi tugas besok', ['tugas besok']],
    ['tambah tugas menu bantuan besok', ['menu bantuan besok']],
    ['tugas-edit T4 | judul | tugas besok', ['tugas besok']],
    ['judul "menu bantuan"\ncatatan: daftar semua', ['menu bantuan', 'daftar semua']],
    ['judul NamaBebas\nlihat tugas besok', ['NamaBebas', 'lihat tugas besok']]
  ];
  for (const [raw, privateValues] of cases) {
    const template = redactTemplate(raw);
    for (const value of privateValues) assert.equal(template.includes(value.toLowerCase()), false, raw);
    assert.equal(redactTemplate(template), template);
  }
  const long = redactTemplate(('tolong tugas sesuatu '.repeat(100) + '\n').repeat(30));
  assert.ok(long.length <= 500);
  assert.ok(long.split('\n').length <= 8);
  assert.equal(redactTemplate(long), long);
  assert.equal(redactTemplate('AbCdEfGh1234ZX p4ssw0rd Ωνομα 漢字 nonce_777'), '<teks>');
});

test('parsed summaries keep only known enum fields and booleans, never values or execution context', () => {
  const summary = summarizeParsed({
    kind: 'write', action: 'task-edit', field: 'catatan', type: 'reguler', missing: 'time',
    requiresConfirmation: true, searchDetail: false, ambiguous: true,
    line: '.tugas T324 Budi', value: 'private title', values: { catatan: 'password' },
    context: { course: 'private course', id: 'T324', sender: ACTOR },
    error: 'private failure', errors: ['tokenABC'], title: 'Budi', confidence: 0.9
  });
  assert.equal(summary.kind, 'write');
  assert.equal(summary.field, 'catatan');
  const serialized = JSON.stringify(summary);
  for (const privateValue of ['private title', 'private course', 'T324', ACTOR, 'tokenABC', 'Budi']) {
    assert.equal(serialized.includes(privateValue), false, privateValue);
  }
  assert.deepEqual(summarizeParsed({ kind: 'credentialABC', action: 'eval', field: 'secret', section: 'private',
    searchDetail: 'true', requiresConfirmation: 1 }), {});
  assert.deepEqual(summarizeParsed(null), {});
  assert.deepEqual(summarizeParsed(undefined), {});
  assert.throws(() => summarizeParsed(JSON.parse('{"kind":"read","__proto__":{"polluted":true}}')));
  assert.equal({}.polluted, undefined);
});

test('construction and empty read operations do not create any storage files', (t) => {
  const { directory, store } = fixture(t);
  assert.equal(fs.existsSync(directory), false);
  assert.deepEqual(store.list(GROUP), []);
  assert.deepEqual(store.exportRows(GROUP), []);
  assert.equal(store.prune(), 0);
  assert.equal(store.purgeGroup(GROUP), 0);
  assert.equal(store.get(GROUP, '12345678-1234-4123-8123-123456789abc'), null);
  assert.equal(fs.existsSync(directory), false);
  assert.throws(() => add(store, { kind: 'invalid' }));
  assert.throws(() => add(store, { actor: '' }));
  assert.equal(fs.existsSync(directory), false);
});

test('persisted rows contain only templates and stable keyed pseudonyms, while exports strip both pseudonyms', (t) => {
  const { directory, clock, store } = fixture(t);
  const sample = add(store, { input: 'tolong cari tugas Budi Santoso https://private.example/path credentialNonce',
    parsed: { kind: 'read', line: '.tugas T999', context: { title: 'privateTitle', jid: ACTOR },
      value: 'privateValue', error: 'privateFailure' },
    expected: 'ubah judul jadi privateExpected' });
  const disk = bytes(directory);
  for (const secret of [GROUP, ACTOR, 'Budi', 'Santoso', 'private.example', 'credentialNonce', 'T999',
    'privateTitle', 'privateValue', 'privateFailure', 'privateExpected']) assert.equal(disk.includes(secret), false, secret);
  const stored = JSON.parse(disk).records[0];
  assert.match(stored.group, /^[a-f0-9]{64}$/);
  assert.match(stored.actor, /^[a-f0-9]{64}$/);
  assert.notEqual(stored.group, stored.actor);
  assert.equal(sample.createdAt, START);
  assert.deepEqual(sample.parsed, { kind: 'read' });
  const restarted = createEvaluationStore({ directory, clock });
  assert.deepEqual(restarted.get(GROUP, sample.id), sample);
  const second = add(restarted);
  const rows = JSON.parse(bytes(directory)).records;
  assert.equal(rows[1].group, stored.group);
  assert.equal(rows[1].actor, stored.actor);
  assert.notEqual(second.id, sample.id);
  const exported = restarted.exportRows(GROUP);
  assert.deepEqual(exported, restarted.list(GROUP));
  for (const row of exported) {
    assert.equal(Object.hasOwn(row, 'group'), false);
    assert.equal(Object.hasOwn(row, 'actor'), false);
    assert.equal(JSON.stringify(row).includes(stored.group), false);
    assert.equal(JSON.stringify(row).includes(stored.actor), false);
  }
  const names = fs.readdirSync(directory).sort();
  assert.deepEqual(names, ['evaluation.json', 'evaluation.key']);
  assert.match(fs.readFileSync(path.join(directory, 'evaluation.key'), 'utf8'), /^[a-f0-9]{64}$/);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
    for (const name of names) assert.equal(fs.statSync(path.join(directory, name)).mode & 0o777, 0o600);
  }
  exported[0].input = 'caller mutation';
  exported[0].parsed.kind = 'menu';
  assert.deepEqual(restarted.get(GROUP, sample.id), sample);
});

test('get, review, purge and export are group-scoped; review is human metadata only', (t) => {
  const { directory, clock, store, advance } = fixture(t);
  const first = add(store), other = add(store, { group: OTHER });
  const initial = store.get(GROUP, first.id);
  const labels = ['read', 'search', 'task-add', 'task-edit', 'pj-add', 'pj-del', 'menu', 'cancel', 'clarify', 'out-of-scope'];
  assert.equal(store.get(OTHER, first.id), null);
  assert.equal(store.review(OTHER, first.id, 'read'), null);
  for (const label of labels) {
    advance();
    const updated = store.review(GROUP, first.id, label);
    assert.deepEqual(updated.parsed, initial.parsed);
    assert.equal(updated.input, initial.input);
    assert.equal(updated.review.label, label);
    assert.equal(updated.review.reviewedAt, clock());
  }
  const restarted = createEvaluationStore({ directory, clock });
  assert.equal(restarted.get(GROUP, first.id).review.label, 'out-of-scope');
  assert.equal(restarted.exportRows(GROUP)[0].review.label, 'out-of-scope');
  assert.equal(store.purgeGroup(GROUP), 1);
  assert.deepEqual(restarted.list(GROUP), []);
  assert.deepEqual(restarted.list(OTHER), [other]);
  const persisted = JSON.parse(bytes(directory)).records;
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].id, other.id);
});

test('expiry is enforced at the exact seven-day boundary on reads, writes and explicit maintenance', (t) => {
  const f = fixture(t), old = add(f.store);
  f.advance();
  const fresh = add(f.store);
  f.setTime(START + WEEK - 1);
  assert.equal(f.store.list(GROUP).length, 2);
  f.setTime(START + WEEK);
  assert.equal(f.store.get(GROUP, old.id), null);
  assert.deepEqual(f.store.list(GROUP), [fresh]);
  assert.equal(bytes(f.directory).includes(old.id), false);
  f.advance();
  assert.equal(f.store.prune(), 1);
  assert.equal(f.store.prune(), 0);
  const next = add(f.store);
  f.advance(WEEK);
  const newest = add(f.store);
  assert.deepEqual(f.store.list(GROUP), [newest]);
  assert.equal(bytes(f.directory).includes(next.id), false);
  const restarted = createEvaluationStore({ directory: f.directory, clock: f.clock });
  assert.deepEqual(restarted.list(GROUP), [newest]);
});

test('newest 200 per group and newest 2000 globally survive insertion and restart', (t) => {
  const f = fixture(t);
  const first = add(f.store);
  let last;
  // Equal clock timestamps still discard the earliest insertions first.
  for (let i = 1; i < 205; i++) last = add(f.store);
  assert.equal(f.store.list(GROUP).length, 200);
  assert.equal(f.store.get(GROUP, first.id), null);
  assert.ok(f.store.get(GROUP, last.id));
  const groups = [GROUP];
  for (let group = 1; group <= 11; group++) {
    const id = `${900000 + group}@g.us`;
    groups.push(id);
    for (let index = 0; index < 185; index++) {
      f.advance();
      add(f.store, { group: id });
    }
  }
  const restarted = createEvaluationStore({ directory: f.directory, clock: f.clock });
  assert.equal(groups.reduce((sum, group) => sum + restarted.list(group).length, 0), 2000);
  assert.equal(JSON.parse(bytes(f.directory)).records.length, 2000);
  assert.equal(restarted.get(GROUP, last.id), null);
  assert.equal(restarted.list(groups[groups.length - 1]).length, 185);
});

test('invalid updates reject transactionally and never disclose rejected payloads in errors', (t) => {
  const f = fixture(t), row = add(f.store);
  const original = bytes(f.directory);
  const unsafe = JSON.parse('{"kind":"read","constructor":{"polluted":true}}');
  const getter = { kind: 'read' };
  Object.defineProperty(getter, 'value', { enumerable: true, get() { throw new Error('privateGetterSecret'); } });
  const cyclic = {}; cyclic.self = cyclic;
  for (const changes of [
    { group: '../privateGroupSecret' }, { actor: null }, { kind: 'privateKindSecret' },
    { input: { raw: 'privateInputSecret' } }, { expected: 123 }, { parsed: [] },
    { parsed: unsafe }, { parsed: getter }, { parsed: cyclic },
    { parsed: Object.assign(Object.create({ value: 'privateInheritedSecret' }), { kind: 'read' }) }
  ]) {
    assert.throws(() => add(f.store, changes), (error) => {
      assert.doesNotMatch(error.message, /private|\.json|[A-Z]:\\/i);
      return true;
    });
    assert.equal(bytes(f.directory), original);
  }
  for (const label of ['', 'write', 'task-del', '__proto__', 'privateLabelSecret', null, {}, true]) {
    assert.throws(() => f.store.review(GROUP, row.id, label));
    assert.equal(bytes(f.directory), original);
  }
  assert.throws(() => f.store.get(GROUP, '../privateIdSecret'));
  assert.throws(() => f.store.purgeGroup('__proto__'));
  assert.deepEqual(f.store.get(GROUP, row.id), row);
  assert.equal({}.polluted, undefined);
});

test('failed atomic replacements preserve existing samples and remove temporary files', (t) => {
  const f = fixture(t), row = add(f.store);
  const original = bytes(f.directory);
  const rename = fs.renameSync;
  fs.renameSync = () => { throw new Error('privateFilesystemSecret'); };
  try {
    for (const action of [() => add(f.store), () => f.store.review(GROUP, row.id, 'read'),
      () => f.store.purgeGroup(GROUP)]) {
      assert.throws(action, (error) => {
        assert.doesNotMatch(error.message, /privateFilesystemSecret|evaluation\.json|[A-Z]:\\/);
        return true;
      });
      assert.equal(bytes(f.directory), original);
      assert.deepEqual(fs.readdirSync(f.directory).sort(), ['evaluation.json', 'evaluation.key']);
    }
  } finally {
    fs.renameSync = rename;
  }
  assert.deepEqual(f.store.get(GROUP, row.id), row);
});

test('corrupt, unsafe, or raw-value storage fails closed without rewriting or resetting files', (t) => {
  const f = fixture(t), row = add(f.store);
  const good = bytes(f.directory);
  const corruptions = [
    '{"secret":"privateCorruptionSecret"',
    '{"version":1,"records":[],"__proto__":{"polluted":true}}',
    good.replace('"version":1', '"version":999'),
    JSON.stringify({ version: 1, records: [{ ...JSON.parse(good).records[0], input: 'privateRawName' }] }),
    JSON.stringify({ version: 1, records: [{ ...JSON.parse(good).records[0], parsed: { kind: 'read', line: 'privateLine' } }] }),
    JSON.stringify({ version: 1, records: [{ ...JSON.parse(good).records[0], group: GROUP }] })
  ];
  for (const corrupt of corruptions) {
    fs.writeFileSync(path.join(f.directory, 'evaluation.json'), corrupt);
    const restarted = createEvaluationStore({ directory: f.directory, clock: f.clock });
    for (const action of [() => restarted.list(GROUP), () => add(restarted), () => restarted.prune(),
      () => restarted.purgeGroup(GROUP), () => restarted.review(GROUP, row.id, 'read')]) {
      assert.throws(action, (error) => {
        assert.doesNotMatch(error.message, /privateCorruptionSecret|privateRawName|privateLine|evaluation\.json|[A-Z]:\\/);
        return true;
      });
      assert.equal(bytes(f.directory), corrupt);
    }
  }
  fs.writeFileSync(path.join(f.directory, 'evaluation.json'), good);
  const keyPath = path.join(f.directory, 'evaluation.key');
  const key = fs.readFileSync(keyPath, 'utf8');
  fs.writeFileSync(keyPath, 'privateCorruptKey');
  assert.throws(() => add(f.store));
  assert.equal(fs.readFileSync(keyPath, 'utf8'), 'privateCorruptKey');
  assert.equal(bytes(f.directory), good);
  fs.unlinkSync(keyPath);
  assert.throws(() => f.store.list(GROUP));
  assert.throws(() => add(f.store));
  assert.equal(fs.existsSync(keyPath), false);
  assert.equal(bytes(f.directory), good);
  fs.writeFileSync(keyPath, key);
  assert.deepEqual(f.store.get(GROUP, row.id), row);
});

test('settings accept only optional boolean opt-in without changing legacy defaults', (t) => {
  const { parent } = fixture(t);
  const directory = path.join(parent, 'database');
  const db = createDatabase(directory);
  const defaults = { pj: [], academicAccess: 'standar', announcementGroup: null };
  assert.deepEqual(db.getGroupSettings(GROUP), defaults);
  assert.equal(fs.existsSync(directory), false);
  db.setGroupSettings(GROUP, { evaluationEnabled: true });
  assert.equal(createDatabase(directory).getGroupSettings(GROUP).evaluationEnabled, true);
  db.setGroupSettings(GROUP, { evaluationEnabled: false });
  assert.equal(createDatabase(directory).getGroupSettings(GROUP).evaluationEnabled, false);
  assert.deepEqual(db.getGroupSettings(OTHER), defaults);
  const file = path.join(directory, 'group-settings.json');
  const original = fs.readFileSync(file, 'utf8');
  for (const evaluationEnabled of [null, 1, 0, 'true', {}, []]) {
    assert.throws(() => db.setGroupSettings(GROUP, { evaluationEnabled }));
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  }
});
