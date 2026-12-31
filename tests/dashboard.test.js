const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-dashboard-'));
process.env.VCLASS_DATA_DIR = directory;
process.env.VCLASS_OWNER_NUMBER = '628111111111';
process.env.VCLASS_BOT_NUMBER = '628555555555';
const handle = require('../case');
const database = require('../database/dbManager');
const { createDashboard, readButtonReply } = require('../storage/dashboard');
const OWNER = '628111111111@s.whatsapp.net';
const OWNER_LID = '987654321012345@lid';
const MEMBER = '6281000000002@s.whatsapp.net';
const BOT = '628555555555@s.whatsapp.net';
const GROUP = '123456@g.us';
let sequence = 0;
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));

function contentOf(panel) {
  const content = panel.message.protocolMessage?.editedMessage || panel.message;
  return content.viewOnceMessage?.message || content;
}
function options(panel) {
  return contentOf(panel).interactiveMessage.nativeFlowMessage.buttons.flatMap((button) => {
    const params = JSON.parse(button.buttonParamsJson);
    // A bottom-sheet select is expanded into its rows for callers.
    return button.name === 'single_select'
      ? params.sections.flatMap((section) => section.rows.map((row) => ({ id: row.id, display_text: row.title, sheet: true })))
      : [{ name: button.name, ...params }];
  });
}
async function fixture() {
  const { proto } = await import('@whiskeysockets/baileys');
  const relays = [];
  const sent = [];
  const metadata = { subject: 'Kelas Uji', participants: [{ id: BOT, admin: 'admin' }, { id: OWNER }, { id: MEMBER }] };
  const socket = {
    user: { id: BOT },
    onWhatsApp: async () => [{ jid: OWNER, exists: true, lid: OWNER_LID }],
    groupMetadata: async () => metadata,
    groupFetchAllParticipating: async () => ({ [GROUP]: metadata }),
    relayMessage: async (to, message, params) => {
      const decoded = proto.Message.decode(proto.Message.encode(message).finish());
      relays.push({ to, id: params.messageId, displayId: decoded.protocolMessage?.key?.id || params.messageId, message: decoded, params });
    },
    sendMessage: async (to, content) => { sent.push({ to, content }); return { key: { remoteJid: to, id: 'text' } }; }
  };
  async function send(text, { sender = OWNER, from = GROUP } = {}) {
    await handle(socket, { key: { remoteJid: from, participant: from.endsWith('@g.us') ? sender : undefined, id: `input-${++sequence}`, fromMe: false }, message: { conversation: text } });
  }
  async function click(panel, button, { sender = OWNER, from = panel.to, sourceId = panel.displayId, id = button.id } = {}) {
    await handle(socket, {
      key: { remoteJid: from, participant: from.endsWith('@g.us') ? sender : undefined, id: `click-${++sequence}`, fromMe: false },
      message: contentOf(panel).listMessage ? { listResponseMessage: {
        contextInfo: { stanzaId: sourceId }, singleSelectReply: { selectedRowId: id }
      } } : { interactiveResponseMessage: {
        contextInfo: { stanzaId: sourceId }, body: { text: button.display_text || button.title || 'Pilihan' },
        nativeFlowResponseMessage: { name: button.sections ? 'single_select' : 'quick_reply', paramsJson: JSON.stringify({ id }) }
      } }
    });
  }
  return { socket, relays, sent, send, click, latest: () => relays.at(-1) };
}

function button(panel, text) {
  const found = options(panel).find((item) => item.display_text === text || item.title === text);
  assert.ok(found, `required dashboard action: ${text}`);
  return found;
}

async function choose(f, text, actor = {}) {
  for (let page = 0; page < 20; page++) {
    const found = options(f.latest()).find((item) => item.display_text === text);
    if (found) return f.click(f.latest(), found, actor);
    await f.click(f.latest(), button(f.latest(), 'Lainnya'), actor);
  }
  assert.fail(`action not reachable through pagination: ${text}`);
}

test('start -> tasks -> real task list sends the next panel and deletes the previous panel', async () => {
  const f = await fixture();
  const task = database.addTask(GROUP, { matkul: 'Basis Data', judul: 'ERD kelas dashboard', deadline: '2035-01-25 23:59' });
  await f.send('.start');
  const home = f.latest();
  assert.equal(home.params.additionalNodes[0].tag, 'biz');
  await f.click(home, button(home, 'Tugas'));
  const tasks = f.latest();
  assert.ok(f.sent.some((item) => item.content.delete?.id === home.id));
  await f.click(tasks, button(tasks, 'Daftar tugas'));
  assert.match(contentOf(f.latest()).interactiveMessage.body.text, /ERD kelas dashboard/);
  assert.match(contentOf(f.latest()).interactiveMessage.body.text, new RegExp(task.id));
  assert.ok(f.sent.some((item) => item.content.delete?.id === tasks.id));
  assert.ok(f.sent.every((item) => !item.content.poll));
});

test('owner DM add guidance explains columns and keeps the selected group out of the stored task fields', async () => {
  const f = await fixture();
  await f.send('.start', { from: OWNER });
  const home = f.latest();
  await f.click(home, button(home, 'Pilih grup'));
  const chooser = f.latest();
  const group = button(chooser, 'Kelas Uji');
  await f.click(chooser, group);
  await f.click(f.latest(), button(f.latest(), 'Tugas'));
  await f.click(f.latest(), button(f.latest(), 'Tambah tugas'));
  await f.click(f.latest(), button(f.latest(), 'Tugas reguler'));
  const instructions = contentOf(f.latest()).interactiveMessage.body.text;
  assert.match(instructions, /\.tugasadd <nama tugas>/);
  assert.ok(instructions.includes(GROUP)); // Group context survives wrapping of the command format.
  assert.ok(options(f.latest()).every((item) => item.name !== 'cta_copy'));
  const before = database.getTasks(GROUP).length;
  await f.send(`.tugasadd ERD kampus | 2035-01-26 23:59 | Basis Data | - | Format PDF | ${GROUP}`, { from: OWNER });
  const records = database.getTasks(GROUP);
  assert.equal(records.length, before + 1);
  assert.equal(records.at(-1).judul, 'ERD kampus');
  assert.equal(records.at(-1).matkul, 'Basis Data');
  assert.equal(records.at(-1).catatan, 'Format PDF');
  // records persisted
});

test('forged, cross-chat and other-user callbacks cannot execute actions or delete any panel', async () => {
  const f = await fixture();
  await f.send('.start');
  const home = f.latest();
  const tasks = button(home, 'Tugas');
  const original = f.relays.length;
  for (const override of [{ sender: MEMBER }, { from: OWNER }, { sourceId: 'arbitrary-victim' }, { id: '.tugas-del T1' }]) {
    await f.click(home, tasks, override);
    assert.equal(f.relays.length, original);
    assert.equal(f.sent.filter((item) => item.content.delete).length, 0);
  }
  await f.click(home, tasks);
  assert.equal(f.relays.length, original + 1);
});

test('a failed edit preserves the old menu and its callback without deleting or sending a new dashboard', async () => {
  const f = await fixture();
  await f.send('.start');
  const home = f.latest();
  const relay = f.socket.relayMessage;
  f.socket.relayMessage = async () => { throw new Error('relay unavailable'); };
  await f.click(home, button(home, 'Tugas'));
  assert.equal(f.sent.some((item) => item.content.delete), false);
  assert.match(f.sent.at(-1).content.text, /relay unavailable/);
  f.socket.relayMessage = relay;
  await f.click(home, button(home, 'Tugas'));
  assert.equal(f.relays.length, 2);
  assert.ok(f.sent.some((item) => item.content.delete?.id === home.id));
});

test('native callback JSON is bounded and malformed selections never become typed commands', () => {
  for (const value of ['{invalid', '[]', JSON.stringify({ id: 123 }), 'x'.repeat(5000)]) {
    assert.equal(readButtonReply({ interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: value } } }).invalid, true);
  }
  assert.equal(readButtonReply({ conversation: '.start' }), null);
});

test('menu expiry rejects old callbacks without deleting old messages or executing them', async () => {
  let clock = new Date('2030-01-01T00:00:00Z');
  const app = createDashboard({ clock: () => clock });
  const f = await fixture();
  let executions = 0;
  const ctx = { from: GROUP, sender: OWNER, senderAliases: [OWNER], isOwner: true, execute: async () => { executions++; return ['Data']; } };
  await app.open(f.socket, ctx);
  const home = f.latest();
  clock = new Date('2030-01-01T00:16:00Z');
  assert.equal(await app.dispatch(f.socket, ctx, { id: button(home, 'Tugas').id, sourceId: home.id }), true);
  assert.equal(executions, 0);
  assert.equal(f.relays.length, 1);
  assert.equal(f.sent.some((item) => item.content.delete), false);
});

test('private panel accepts verified phone-to-LID replies without accepting a different private identity', async () => {
  const f = await fixture();
  await f.send('.start', { from: OWNER });
  const home = f.latest();
  await f.click(home, button(home, 'Pilih grup'), { from: OWNER_LID });
  assert.equal(f.relays.length, 2);
  assert.equal(f.latest().to, OWNER);
  assert.ok(f.sent.some((item) => item.content.delete?.id === home.id));
});

test('owner can select a group beyond the first button page without changing its target', async () => {
  const f = await fixture();
  const groups = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [
    `12036300000000${i}@g.us`, { subject: `Kelas ${i + 1}`, participants: [{ id: OWNER }] }
  ]));
  f.socket.groupFetchAllParticipating = async () => groups;
  await f.send('.start', { from: OWNER });
  await f.click(f.latest(), button(f.latest(), 'Pilih grup'));
  await choose(f, 'Kelas 9');
  await f.click(f.latest(), button(f.latest(), 'Tugas'));
  await f.click(f.latest(), button(f.latest(), 'Tambah tugas'));
  await f.click(f.latest(), button(f.latest(), 'Tugas reguler'));
  assert.ok(contentOf(f.latest()).interactiveMessage.body.text.includes(Object.keys(groups)[8]));
});

test('paginated callbacks keep menu ownership checks and Back navigation', async () => {
  const f = await fixture();
  await f.send('.start');
  await f.click(f.latest(), button(f.latest(), 'Lainnya'));
  const list = f.latest();
  const count = f.relays.length;
  await f.click(list, button(list, 'Rekap kelas'), { sender: MEMBER });
  assert.equal(f.relays.length, count);
  assert.equal(f.sent.some((item) => item.content.delete?.id === list.id), false);
  await choose(f, 'Kembali');
  assert.ok(button(f.latest(), 'Tugas'));
  assert.ok(f.sent.some((item) => item.content.delete?.id === list.id));
});

test('groups sharing a long name prefix remain distinguishable and select the intended group', async () => {
  const f = await fixture();
  const ids = ['120363900000001@g.us', '120363900000002@g.us'];
  const names = ['Praktikum Sistem Terdistribusi Kelas A', 'Praktikum Sistem Terdistribusi Kelas B'];
  f.socket.groupFetchAllParticipating = async () => Object.fromEntries(ids.map((id, i) => [id, { subject: names[i], participants: [{ id: OWNER }] }]));
  await f.send('.start', { from: OWNER });
  await f.click(f.latest(), button(f.latest(), 'Pilih grup'));
  const panel = f.latest();
  const choices = options(panel);
  assert.notEqual(choices[0].display_text, choices[1].display_text);
  const text = contentOf(panel).interactiveMessage.body.text;
  for (const name of names) assert.ok(text.includes(name));
  await f.click(panel, choices[1]);
  await f.click(f.latest(), button(f.latest(), 'Tugas'));
  await f.click(f.latest(), button(f.latest(), 'Tambah tugas'));
  await f.click(f.latest(), button(f.latest(), 'Tugas reguler'));
  const guide = contentOf(f.latest()).interactiveMessage.body.text;
  assert.ok(guide.includes(ids[1]));
  assert.equal(guide.includes(ids[0]), false);
});

test('a real group admin can change academic mode through the paginated dashboard even in onlypj', async () => {
  const f = await fixture();
  const group = '120363777000001@g.us';
  const actor = { sender: MEMBER, from: group };
  f.socket.groupMetadata = async () => ({ participants: [{ id: MEMBER, admin: 'admin' }, { id: BOT }] });
  await f.send('.start', actor);
  await choose(f, 'Lainnya', actor);
  await choose(f, 'Akses akademik', actor);
  await choose(f, 'Only PJ', actor);
  assert.equal(database.getGroupSettings(group).academicAccess, 'onlypj');
  const before = database.getTasks(group, { includeDone: true });
  await f.send('.tugasadd Tak berizin | 2035-01-26 23:59 | Belum ada PJ', actor);
  assert.deepEqual(database.getTasks(group, { includeDone: true }), before);
  await choose(f, 'Kembali', actor);
  await choose(f, 'Only Admin', actor);
  assert.equal(database.getGroupSettings(group).academicAccess, 'onlyadmin');
});

test('a member can view academic access but cannot grant themselves edit rights through its buttons', async () => {
  const f = await fixture();
  const group = '120363777000002@g.us';
  const actor = { sender: MEMBER, from: group };
  database.setGroupSettings(group, { academicAccess: 'onlyadmin' });
  await f.send('.start', actor);
  await choose(f, 'Lainnya', actor);
  await choose(f, 'Akses akademik', actor);
  assert.ok(contentOf(f.latest()).interactiveMessage.body.text.includes('onlyadmin'));
  await choose(f, 'Only PJ', actor);
  assert.equal(database.getGroupSettings(group).academicAccess, 'onlyadmin');
  assert.match(contentOf(f.latest()).interactiveMessage.body.text, /Akses ditolak/);
});

test('refreshing an access change result reads the latest mode rather than reapplying an older mode', async () => {
  const f = await fixture();
  const group = '120363777000003@g.us';
  const actor = { sender: OWNER, from: group };
  await f.send('.start', actor);
  await choose(f, 'Lainnya', actor);
  await choose(f, 'Akses akademik', actor);
  await choose(f, 'Only PJ', actor);
  assert.equal(database.getGroupSettings(group).academicAccess, 'onlypj');
  await f.send('.onlyadmin', actor);
  assert.equal(database.getGroupSettings(group).academicAccess, 'onlyadmin');
  await choose(f, 'Perbarui', actor);
  assert.equal(database.getGroupSettings(group).academicAccess, 'onlyadmin');
  assert.ok(contentOf(f.latest()).interactiveMessage.body.text.includes('onlyadmin'));
});

test('announcement dashboard shows the active target and resets only the selected source group', async () => {
  const f = await fixture();
  const source = '120363888000001@g.us';
  const target = '120363888000002@g.us';
  const unrelated = '120363888000003@g.us';
  database.setGroupSettings(source, { announcementGroup: target });
  database.setGroupSettings(unrelated, { announcementGroup: target });
  const actor = { sender: OWNER, from: source };
  await f.send('.start', actor);
  await choose(f, 'Lainnya', actor);
  await choose(f, 'Pengumuman', actor);
  assert.ok(contentOf(f.latest()).interactiveMessage.body.text.includes(target));
  await choose(f, 'Kirim ke grup asal', actor);
  assert.equal(database.getGroupSettings(source).announcementGroup, null);
  assert.equal(database.getGroupSettings(unrelated).announcementGroup, target);
});

test('ordinary members cannot reset announcement routing through dashboard actions', async () => {
  const f = await fixture();
  const source = '120363888000004@g.us';
  const target = '120363888000005@g.us';
  const actor = { sender: MEMBER, from: source };
  database.setGroupSettings(source, { announcementGroup: target });
  await f.send('.start', actor);
  await choose(f, 'Lainnya', actor);
  await choose(f, 'Pengumuman', actor);
  await choose(f, 'Kirim ke grup asal', actor);
  assert.equal(database.getGroupSettings(source).announcementGroup, target);
  assert.match(contentOf(f.latest()).interactiveMessage.body.text, /Akses ditolak/);
});

test('owner DM PJ menu lists assignments and opens add/remove guides without changing settings', async () => {
  const f = await fixture();
  const settings = database.getGroupSettings(GROUP);
  await f.send('.start', { from: OWNER });
  await choose(f, 'Pilih grup');
  await choose(f, 'Kelas Uji');
  await choose(f, 'Lainnya');
  await choose(f, 'Kelola PJ');
  await choose(f, 'Daftar PJ');
  assert.match(contentOf(f.latest()).interactiveMessage.body.text, /PJ|penanggung jawab/i);
  await choose(f, 'Kembali');
  for (const label of ['Tetapkan PJ', 'Cabut PJ']) {
    await choose(f, label);
    const text = contentOf(f.latest()).interactiveMessage.body.text;
    assert.ok(text.includes(GROUP));
    assert.deepEqual(database.getGroupSettings(GROUP), settings);
    await choose(f, 'Kembali');
  }
  await choose(f, 'Menu utama');
  assert.ok(contentOf(f.latest()).interactiveMessage.body.text.includes(GROUP));
});

test('task and practicum management guides preserve selected DM group and never mutate stored records', async () => {
  const f = await fixture();
  database.addSchedule(GROUP, { day: 'Senin', startTime: '08:00', endTime: '10:00', matkul: 'Jaringan', room: 'Lab Uji' });
  const before = {
    tasks: database.getTasks(GROUP, { includeDone: true }),
    schedules: database.getSchedules(GROUP, { onlyActive: false }),
    settings: database.getGroupSettings(GROUP)
  };
  await f.send('.start', { from: OWNER });
  await choose(f, 'Pilih grup');
  await choose(f, 'Kelas Uji');
  for (const [category, optionsLabel, manageLabel, guides] of [
    ['Tugas', 'Pilihan tugas', 'Kelola tugas', [
      ['Ubah tugas', 'tugas-edit', /kolom|deadline/i],
      ['Selesaikan tugas', 'tugas-done', /seluruh grup|seluruh kelas|arsip/i],
      ['Hapus tugas', 'tugas-del', /permanen/i]
    ]],
    ['Praktikum', 'Pilihan praktikum', 'Kelola praktikum', [
      ['Ubah praktikum', 'praktikum-edit', /hari|jam|kolom/i],
      ['Liburkan pertemuan', 'praktikum-skip', /satu pertemuan/i],
      ['Aktifkan praktikum', 'praktikum-on', /aktif|mingguan/i],
      ['Matikan praktikum', 'praktikum-off', /nonaktif|mingguan/i],
      ['Hapus praktikum', 'praktikum-del', /permanen/i]
    ]]
  ]) {
    await choose(f, category);
    await choose(f, optionsLabel);
    await choose(f, manageLabel);
    for (const [label, command, explanation] of guides) {
      await choose(f, label);
      const text = contentOf(f.latest()).interactiveMessage.body.text;
      assert.ok(text.includes(`.${command} <ID>`));
      assert.ok(text.includes(GROUP));
      assert.match(text, explanation);
      assert.match(text, /ketik/i);
      assert.ok(options(f.latest()).every((item) => item.name === 'quick_reply'));
      assert.deepEqual(database.getTasks(GROUP, { includeDone: true }), before.tasks);
      assert.deepEqual(database.getSchedules(GROUP, { onlyActive: false }), before.schedules);
      assert.deepEqual(database.getGroupSettings(GROUP), before.settings);
      await choose(f, 'Kembali');
    }
    await choose(f, 'Menu utama');
  }
});

async function dashboardWithExecutor({ from = OWNER, isOwner = true, group } = {}) {
  const f = await fixture();
  const app = createDashboard();
  const executions = [];
  const ctx = {
    from, sender: isOwner ? OWNER : MEMBER, senderAliases: [isOwner ? OWNER : MEMBER], isOwner, group,
    execute: async (command, selectedGroup) => {
      executions.push({ command, group: selectedGroup });
      return [`Hasil ${command}`];
    }
  };
  f.click = async (panel, selected) => app.dispatch(f.socket, ctx, { id: selected.id, sourceId: panel.id });
  await app.open(f.socket, ctx);
  return { ...f, executions, app, ctx };
}

test('date filters and existing task archives execute academic reads for the selected owner DM group', async () => {
  const f = await dashboardWithExecutor();
  await choose(f, 'Pilih grup');
  await choose(f, 'Kelas Uji');
  await choose(f, 'Tugas');
  await choose(f, 'Pilihan tugas');
  for (const [label, command] of [
    ['Tugas hari ini', '.tugas hariini'], ['Tugas besok', '.tugas besok'],
    ['Deadline dekat', '.tugas dekat'], ['Deadline hari ini', '.tugas deadline-hariini'],
    ['Tugas minggu ini', '.tugas mingguini'], ['Semua belum selesai', '.tugas semua'],
    ['Terlambat', '.tugas terlambat'], ['Arsip selesai', '.tugas arsip']
  ]) {
    await choose(f, label);
    assert.deepEqual(f.executions.at(-1), { command, group: GROUP });
    assert.ok(contentOf(f.latest()).interactiveMessage.body.text.includes(`Hasil ${command}`));
    await choose(f, 'Kembali');
  }
  await choose(f, 'Menu utama');
  await choose(f, 'Praktikum');
  await choose(f, 'Jadwal mingguan');
  assert.deepEqual(f.executions.at(-1), { command: '.praktikum', group: GROUP });
  await choose(f, 'Kembali');
  await choose(f, 'Pilihan praktikum');
  for (const [label, command] of [['Praktikum hari ini', '.jadwal hariini'], ['Praktikum besok', '.jadwal besok']]) {
    await choose(f, label);
    assert.deepEqual(f.executions.at(-1), { command, group: GROUP });
    await choose(f, 'Kembali');
  }
});

test('utilities and moderation are discoverable type-command guides, not academic executor actions', async () => {
  const f = await dashboardWithExecutor({ group: GROUP });
  await choose(f, 'Lainnya');
  for (const [category, guides] of [
    ['Utilitas dasar', [['Status bot', 'ping'], ['Kalkulator', 'calc'], ['Kontak owner', 'owner'], ['ID grup', 'id']]],
    ['Moderasi grup', [
      ['Mention semua', 'tagall'], ['Mention tersembunyi', 'hidetag'], ['Keluarkan anggota', 'kick'],
      ['Jadikan admin', 'promote'], ['Turunkan admin', 'demote'], ['Antilink', 'antilink'], ['Antipromosi', 'antipromosi']
    ]]
  ]) {
    await choose(f, category);
    for (const [label, command] of guides) {
      await choose(f, label);
      const text = contentOf(f.latest()).interactiveMessage.body.text;
      assert.ok(text.includes(`.${command}`));
      assert.match(text, /ketik/i);
      assert.equal(text.includes(`| ${GROUP}`), false);
      assert.ok(options(f.latest()).every((item) => item.name === 'quick_reply'));
      await choose(f, 'Kembali');
    }
    await choose(f, 'Kembali');
  }
  assert.deepEqual(f.executions, []);
});

test('owner management guides never execute actions and owner-only sections reject members', async () => {
  const f = await dashboardWithExecutor({ group: GROUP });
  await choose(f, 'Lainnya');
  await choose(f, 'Pengaturan owner');
  for (const [label, command] of [
    ['Broadcast', 'bc'], ['Gabung grup', 'join'], ['Keluar grup', 'leave'],
    ['Auto-read', 'autoread'], ['Daftar grup bot', 'listgc']
  ]) {
    await choose(f, label);
    const text = contentOf(f.latest()).interactiveMessage.body.text;
    assert.ok(text.includes(`.${command}`));
    assert.match(text, /ketik/i);
    assert.equal(text.includes(`| ${GROUP}`), false);
    assert.ok(options(f.latest()).every((item) => item.name === 'quick_reply'));
    await choose(f, 'Kembali');
  }
  assert.deepEqual(f.executions, []);
  await choose(f, 'Ganti grup');
  await choose(f, 'Kelas Uji');
  assert.ok(contentOf(f.latest()).interactiveMessage.body.text.includes(GROUP));
  const member = await dashboardWithExecutor({ from: GROUP, isOwner: false });
  for (const section of ['owner', 'guide:bc', 'guide:join', 'guide:leave', 'guide:autoread', 'guide:listgc']) {
    await assert.rejects(member.app.open(member.socket, member.ctx, section), /hanya untuk owner/i);
  }
  assert.deepEqual(member.executions, []);
});
