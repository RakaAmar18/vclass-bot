const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPersonalStore } = require('../storage/personalStore');
const { createPersonalReminders } = require('../storage/personalReminders');

test('per-tick private reminder budget does not let failed early recipients starve later users', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-personal-fairness-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const now = Date.parse('2026-10-27T02:00:00Z');
  const store = createPersonalStore({ directory, clock: () => now });
  const actors = Array.from({ length: 6 }, (_value, i) => `62810000000${i}@s.whatsapp.net`);
  for (const actor of actors) store.add(actor, actor, { category: 'agenda', title: 'Konsultasi', text: '', dueAt: '2026-10-27 08:00 WIB' });
  const sent = [];
  const socket = { async sendMessage(to, content) {
    if (to !== actors[5]) throw new Error('recipient unavailable');
    sent.push({ to, content }); return { key: { id: 'ack-sixth-user' } };
  } };
  const reminders = createPersonalReminders({ store });
  const first = await reminders.deliver(socket, now);
  assert.equal(first.attempted, 5);
  assert.equal(first.delivered, 0);
  const next = await reminders.deliver(socket, now + 60000);
  assert.equal(next.delivered, 1);
  assert.equal(sent[0].to, actors[5]);
  assert.equal(store.due(now + 60000).some((row) => row.actor === actors[5]), false);
  assert.equal(store.get(actors[5], 1).done, false);
});
