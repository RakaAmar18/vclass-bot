const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDatabase } = require('../database/dbManager');
const { createScheduler } = require('../cron');
const { buildDigestQuote } = require('../storage/announcementQuote');
const { version } = require('../package.json');

const BOT = '62000@s.whatsapp.net', GROUP = '100@g.us', HUB = '200@g.us';
const quiet = { error() {}, warn() {}, log() {} };

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-synth-digest-quote-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const db = createDatabase(directory);
  db.addTask(GROUP, { matkul: 'Basis Data', judul: 'ERD', deadline: '2026-11-01 23:59' });
  const calls = [];
  const socket = {
    user: { id: BOT },
    async sendMessage(to, content, options) {
      calls.push({ to, content, options });
      return { key: { id: `msg-${calls.length}`, remoteJid: to, fromMe: true } };
    }
  };
  const service = createScheduler({ database: db, logger: quiet, getParticipatingGroups: () => new Set([GROUP, HUB]) });
  return { directory, db, calls, socket, service };
}

test('07:00 digest sends only one message per destination and quotes a synthetic branded VClass stub without any prior opener', async (t) => {
  const f = fixture(t);
  const result = await f.service.runDueReminders(f.socket, new Date('2026-10-19T07:00:00+07:00'));
  assert.equal(result.sent, 1);
  assert.equal(f.calls.length, 1);
  const [digest] = f.calls;
  assert.equal(digest.to, GROUP);
  assert.ok(digest.options?.quoted, 'digest must have a quoted stub');
  const quote = digest.options.quoted;
  assert.equal(quote.key.remoteJid, 'status@broadcast');
  assert.equal(quote.key.fromMe, false);
  assert.equal(quote.message.extendedTextMessage.text, `VClass Bot · vclass.co.id\nv${version}`);
  assert.match(quote.key.id, /^VCLASS_DIGEST_[a-f0-9]{24}$/);
});

test('routed digests quote the same synthetic branding while deadline reminders remain completely unquoted', async (t) => {
  const f = fixture(t);
  f.db.setGroupSettings(GROUP, { announcementGroup: HUB });
  const first = await f.service.runDueReminders(f.socket, new Date('2026-10-19T07:00:00+07:00'));
  assert.equal(first.sent, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].to, HUB);
  assert.equal(f.calls[0].options.quoted.message.extendedTextMessage.text, `VClass Bot · vclass.co.id\nv${version}`);

  f.db.addTask(GROUP, { matkul: 'Fisika', judul: 'Latihan', deadline: '2026-10-19 08:15' });
  await f.service.runDueReminders(f.socket, new Date('2026-10-19T07:15:00+07:00'));
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].options, undefined);
});

test('synthetic quote produces valid Baileys wire context without referencing any physical message ID on disk', async () => {
  const quoted = buildDigestQuote();
  const { generateWAMessage, proto } = await import('@whiskeysockets/baileys');
  const outgoing = await generateWAMessage(GROUP, { text: 'Rekap pagi kelas' }, { userJid: BOT, quoted });
  const message = proto.Message.decode(proto.Message.encode(outgoing.message).finish());
  const context = message.extendedTextMessage.contextInfo;
  assert.equal(context.stanzaId, quoted.key.id);
  assert.equal(context.remoteJid, 'status@broadcast');
  assert.equal(context.quotedMessage.extendedTextMessage.text, `VClass Bot · vclass.co.id\nv${version}`);
});
