const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDatabase } = require('../database/dbManager');
const { createEvaluationStore } = require('../storage/evaluationStore');
const { createConversationEvaluation } = require('../storage/conversationEvaluation');
const { handleAcademicCommand } = require('../academic');
const { classify } = require('../storage/naturalLanguage');

const GROUP = '120363000000001@g.us';
const OTHER = '120363000000002@g.us';
const OWNER = '628111111111@s.whatsapp.net';
const ADMIN = '628222222222@s.whatsapp.net';
const PJ = '628333333333@s.whatsapp.net';
const MEMBER = '628444444444@s.whatsapp.net';
const BOT = '628555555555@s.whatsapp.net';
const SECRET = 'ZXQPrivateNonce827';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-eval-commands-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const clock = () => Date.parse('2026-10-22T02:00:00Z');
  const db = createDatabase(path.join(directory, 'db'), { now: () => new Date(clock()) });
  const storeDirectory = path.join(directory, 'evaluation');
  const store = createEvaluationStore({ directory: storeDirectory, clock });
  const evaluation = createConversationEvaluation({ db, store, clock });
  const sent = [];
  let sequence = 0;
  let beforeSend;
  const socket = {
    user: { id: BOT },
    groupFetchAllParticipating: async () => ({
      [GROUP]: { id: GROUP, subject: 'Kelas', participants: [{ id: BOT }, { id: OWNER }] },
      [OTHER]: { id: OTHER, subject: 'Lain', participants: [{ id: BOT }, { id: OWNER }] }
    }),
    sendMessage: async (to, content, options) => {
      if (beforeSend) await beforeSend(to, content);
      const key = { id: `sent-${++sequence}`, remoteJid: to, fromMe: true };
      sent.push({ to, content, options, enabledAtSend: db.getGroupSettings(GROUP).evaluationEnabled === true });
      return { key };
    }
  };
  async function run(text, overrides = {}) {
    const match = /^\.([^\s]+)(?:\s+([\s\S]*))?$/.exec(text);
    assert.ok(match);
    const from = overrides.from || GROUP;
    const sender = overrides.sender || MEMBER;
    const msg = overrides.msg || {
      key: { id: `input-${++sequence}`, remoteJid: from, participant: sender },
      message: { conversation: text }
    };
    const before = sent.length;
    const handled = await handleAcademicCommand({
      socket, msg, from, sender, isGroup: from.endsWith('@g.us'), isOwner: false,
      canManage: false, command: match[1], payload: match[2] || '', db, evaluation,
      now: () => new Date(clock()), ...overrides
    });
    const messages = sent.slice(before);
    return { handled, messages, text: messages.map(({ content }) => content.text || content.caption || '').join('\n') };
  }
  function add(group = GROUP) {
    return store.add({
      group, actor: MEMBER, kind: 'unknown',
      input: `tolong edit tugas T12 jadi ${SECRET} https://private.example/path private@example.com ${MEMBER}`,
      parsed: { kind: 'task-edit', action: 'task-edit', field: 'judul', value: SECRET, raw: SECRET },
      expected: `cari tugas ${SECRET}`
    });
  }
  function remember(sender = MEMBER) {
    const ctx = {
      group: GROUP, from: GROUP, sender, senderAliases: [sender],
      msg: { key: { id: `direct-${++sequence}`, remoteJid: GROUP, participant: sender } }
    };
    evaluation.remember(socket, ctx, `cari tugas ${SECRET}`, { kind: 'read', command: 'tugas' });
    return ctx;
  }
  return {
    directory, storeDirectory, db, store, evaluation, socket, sent, run, add, remember, clock,
    beforeSend: (fn) => { beforeSend = fn; }
  };
}

const admin = { sender: ADMIN, canManage: true };
const ownerDM = { sender: OWNER, isOwner: true, from: OWNER };

test('disabled status and reports create no evaluation files and ask for explicit meaning', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { evaluationEnabled: false });
  assert.equal(f.db.getGroupSettings(GROUP).evaluationEnabled, false);
  assert.match((await f.run('.salah')).text, /maksud.*eksplisit/);
  assert.match((await f.run('.salah mencari tugas')).text, /nonaktif/);
  assert.equal(fs.existsSync(f.storeDirectory), false);
});

test('enable awaits public source-group notice before writing the opt-in setting', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { evaluationEnabled: false });
  let observedNotice = false;
  f.beforeSend(async (to, content) => {
    if (content.text?.includes('Evaluasi pesan aktif')) {
      observedNotice = true;
      assert.equal(to, GROUP);
      assert.notEqual(f.db.getGroupSettings(GROUP).evaluationEnabled, true);
      assert.match(content.text, /diarahkan ke bot/);
      assert.match(content.text, /7 hari/);
      assert.match(content.text, /DM/);
      assert.match(content.text, /tidak ada pembelajaran otomatis/i);
      await Promise.resolve();
      assert.notEqual(f.db.getGroupSettings(GROUP).evaluationEnabled, true);
    }
  });
  const result = await f.run(`.evaluasi on | ${GROUP}`, ownerDM);
  assert.equal(result.handled, true);
  assert.equal(observedNotice, true);
  assert.equal(result.messages[0].to, GROUP);
  assert.equal(result.messages[0].enabledAtSend, false);
  assert.equal(result.messages.at(-1).to, OWNER);
  assert.equal(f.db.getGroupSettings(GROUP).evaluationEnabled, true);
  assert.equal(fs.existsSync(f.storeDirectory), false);
});

test('failed public notice leaves evaluation disabled and never exposes transport errors', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { evaluationEnabled: false });
  f.beforeSend((to, content) => {
    if (to === GROUP && content.text?.includes('Evaluasi pesan aktif')) {
      throw new Error(`D:/private/${SECRET}.json token=hidden`);
    }
  });
  const result = await f.run(`.evaluasi on | ${GROUP}`, ownerDM);
  assert.notEqual(f.db.getGroupSettings(GROUP).evaluationEnabled, true);
  assert.match(result.text, /belum berhasil/);
  assert.doesNotMatch(result.text, /private|token=|ZXQPrivate/i);
});

test('PJ/member cannot change evaluation; actual admin can even under onlypj', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { academicAccess: 'onlypj', pj: [{ matkul: 'Basis Data', jids: [PJ] }] });
  f.db.setGroupSettings(GROUP, { evaluationEnabled: false });
  for (const sender of [PJ, MEMBER]) {
    for (const action of ['on', 'off', 'hapus']) {
      const result = await f.run(`.evaluasi ${action}`, { sender });
      assert.match(result.text, /Akses ditolak/);
      assert.notEqual(f.db.getGroupSettings(GROUP).evaluationEnabled, true);
    }
  }
  await f.run('.evaluasi on', admin);
  assert.equal(f.db.getGroupSettings(GROUP).evaluationEnabled, true);
  assert.equal(f.db.getGroupSettings(GROUP).academicAccess, 'onlypj');
  assert.match((await f.run('.evaluasi status')).text, /aktif/);
});

test('samples never appear publicly, including for owner/admin; nonowner DM is denied', async (t) => {
  const f = fixture(t);
  await f.run('.evaluasi on', admin);
  const sample = f.add();
  for (const role of [{}, admin, { sender: OWNER, isOwner: true }]) {
    for (const action of ['daftar', 'ekspor', `label ${sample.id} | read`]) {
      const result = await f.run(`.evaluasi ${action}`, role);
      assert.match(result.text, /Akses ditolak/);
      assert.doesNotMatch(result.text, new RegExp(sample.id));
      assert.equal(result.messages.some(({ content }) => content.document), false);
    }
  }
  const denied = await f.run(`.evaluasi daftar | ${GROUP}`, { sender: ADMIN, from: ADMIN, canManage: true });
  assert.match(denied.text, /hanya untuk owner/);
  assert.equal(f.store.get(GROUP, sample.id).review, undefined);
});

test('existing scope blocks cross-group selection and owner DM must select participating group', async (t) => {
  const f = fixture(t);
  const result = await f.run(`.evaluasi on | ${OTHER}`, { sender: OWNER, isOwner: true });
  assert.match(result.text, /tidak dapat memilih grup lain/);
  assert.notEqual(f.db.getGroupSettings(OTHER).evaluationEnabled, true);
  assert.match((await f.run('.evaluasi daftar', ownerDM)).text, /wajib memilih grup/);
  const missing = await f.run('.evaluasi daftar | 120363000000099@g.us', ownerDM);
  assert.doesNotMatch(missing.text, /Sampel evaluasi · DM owner/);
  assert.equal(missing.messages.some(({ content }) => content.document), false);
});

test('owner DM export sends actual sanitized serialized rows through socket without temp files', async (t) => {
  const f = fixture(t);
  await f.run('.evaluasi on', admin);
  const sample = f.add();
  const other = f.add(OTHER);
  const result = await f.run(`.evaluasi ekspor | ${GROUP}`, ownerDM);
  const message = result.messages[0];
  assert.equal(message.to, OWNER);
  assert.equal(message.content.mimetype, 'application/json');
  assert.equal(message.content.fileName, 'evaluasi.json');
  assert.equal(Buffer.isBuffer(message.content.document), true);
  const serialized = message.content.document.toString('utf8');
  const exported = JSON.parse(serialized);
  assert.equal(exported.retentionDays, 7);
  assert.equal(exported.samples.length, 1);
  assert.equal(exported.samples[0].id, sample.id);
  assert.equal(exported.samples[0].reviewed, false);
  assert.doesNotMatch(serialized, /ZXQPrivateNonce827|private\.example|private@example|628444444444|12036300000000/i);
  assert.doesNotMatch(serialized, /"actor"|"group"|"actorHash"|"groupHash"/);
  assert.equal(serialized.includes(other.id), false);
  assert.match(exported.description, /bukan ground truth otomatis/);
  assert.equal(fs.existsSync(path.join(f.directory, 'evaluasi.json')), false);
  const listed = await f.run(`.evaluasi daftar | ${GROUP}`, ownerDM);
  assert.match(listed.text, new RegExp(sample.id));
  assert.doesNotMatch(listed.text, /ZXQPrivateNonce827|private@example/i);
});

test('label internal delimiter survives scope extraction and review persists without parser changes', async (t) => {
  const f = fixture(t);
  await f.run('.evaluasi on', admin);
  const sample = f.add();
  const parserBefore = classify('cari tugas besok');
  const parsedBefore = f.store.get(GROUP, sample.id).parsed;
  const result = await f.run(`.evaluasi label ${sample.id} | search | ${GROUP}`, ownerDM);
  assert.match(result.text, /Label tinjauan manusia disimpan/);
  const reopened = createEvaluationStore({ directory: f.storeDirectory, clock: f.clock });
  const reviewed = reopened.get(GROUP, sample.id);
  assert.ok(reviewed.review);
  assert.match(JSON.stringify(reviewed.review), /search/);
  assert.deepEqual(reviewed.parsed, parsedBefore);
  assert.deepEqual(classify('cari tugas besok'), parserBefore);
  const exportResult = await f.run(`.evaluasi ekspor | ${GROUP}`, ownerDM);
  const data = JSON.parse(exportResult.messages[0].content.document.toString('utf8'));
  assert.equal(data.samples[0].reviewed, true);
  const previousReview = reviewed.review;
  for (const invalid of ['learn', 'task-delete', `search | ${SECRET}`]) {
    await f.run(`.evaluasi label ${sample.id} | ${invalid} | ${GROUP}`, ownerDM);
    assert.deepEqual(f.store.get(GROUP, sample.id).review, previousReview);
  }
});

test('manual reports use real remembered own interaction and return only opaque report id', async (t) => {
  const f = fixture(t);
  await f.run('.evaluasi on', admin);
  f.remember();
  const noOther = await f.run(`.salah mencari ${SECRET}`, { sender: PJ });
  assert.match(noOther.text, /belum disimpan/);
  assert.equal(f.store.list(GROUP).length, 0);
  const result = await f.run(`.salah mencari tugas ${SECRET}`);
  const samples = f.store.list(GROUP);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].kind, 'report');
  assert.ok(samples[0].expected);
  assert.equal(result.text.includes(samples[0].id), true);
  assert.equal(result.text.includes(samples[0].input), false);
  assert.doesNotMatch(result.text, /ZXQPrivateNonce827|<teks>/i);
  assert.doesNotMatch(JSON.stringify(samples), /ZXQPrivateNonce827/i);
});

test('off purges samples and transient interactions while leaving other groups untouched', async (t) => {
  const f = fixture(t);
  await f.run('.evaluasi on', admin);
  f.add();
  const other = f.add(OTHER);
  f.remember();
  const result = await f.run('.evaluasi off', admin);
  assert.match(result.text, /nonaktif/);
  assert.equal(f.db.getGroupSettings(GROUP).evaluationEnabled, false);
  assert.deepEqual(f.store.list(GROUP), []);
  assert.ok(f.store.get(OTHER, other.id));
  await f.run('.evaluasi on', admin);
  assert.match((await f.run('.salah ingin mencari tugas')).text, /belum disimpan/);
  assert.deepEqual(f.store.list(GROUP), []);
});

test('hapus clears stored and remembered samples without switching opt-in state', async (t) => {
  const f = fixture(t);
  await f.run('.evaluasi on', admin);
  f.add();
  f.remember();
  assert.match((await f.run('.evaluasi hapus', admin)).text, /Status evaluasi tidak diubah/);
  assert.equal(f.db.getGroupSettings(GROUP).evaluationEnabled, true);
  assert.deepEqual(f.store.list(GROUP), []);
  assert.match((await f.run('.salah mencari tugas')).text, /belum disimpan/);
});


test('optional evaluation failure cannot bypass access denial or leak callback errors', async (t) => {
  const f = fixture(t);
  const settings = f.db.getGroupSettings(GROUP);
  const denied = await f.run('.onlypj', {
    onEvaluationIssue: () => { throw new Error(SECRET); }
  });
  assert.match(denied.text, /Akses ditolak/);
  assert.doesNotMatch(denied.text, /ZXQPrivateNonce827/i);
  assert.deepEqual(f.db.getGroupSettings(GROUP), settings);
});
