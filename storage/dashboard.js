const { randomBytes } = require('node:crypto');
const { sendButtons } = require('./buttons');
const { sendText, splitText } = require('./textMessages');
const { jakartaNow } = require('./academicTime');
const { normalizeIdentity } = require('../identity');
const { logger } = require('../logger');
const { commandGuide } = require('../academic');
const { memberGroups } = require('./groupChoices');
const { codeBlock } = require('./chatPresentation');
const { evaluation } = require('./conversationEvaluation');

const PREFIX = 'vcl:';
const TTL = 15 * 60 * 1000;

const GUIDE_BACK = {
  tugasadd: 'task-form', tugasharian: 'task-form', praktikumadd: 'practicum',
  'tugas-edit': 'task-manage', 'tugas-done': 'task-manage', 'tugas-del': 'task-manage',
  'praktikum-edit': 'practicum-manage', 'praktikum-skip': 'practicum-manage',
  'praktikum-on': 'practicum-manage', 'praktikum-off': 'practicum-manage', 'praktikum-del': 'practicum-manage',
  'pj-add': 'pj', 'pj-del': 'pj', pengumuman: 'announcements',
  'alias-add': 'aliases', 'alias-del': 'aliases',
  evaluasi: 'evaluation', salah: 'evaluation',
  ping: 'utilities', calc: 'utilities', owner: 'utilities', id: 'utilities',
  tagall: 'moderation', hidetag: 'moderation', kick: 'moderation', promote: 'moderation',
  demote: 'moderation', antilink: 'moderation', antipromosi: 'moderation',
  bc: 'owner', join: 'owner', leave: 'owner', autoread: 'owner', listgc: 'owner'
};
const FORM_COMMANDS = {
  'task-regular': 'tugasadd', 'task-daily': 'tugasharian', 'practicum-form': 'praktikumadd'
};

function readButtonReply(message) {
  const native = message?.interactiveResponseMessage;
  if (native) {
    const json = native.nativeFlowResponseMessage?.paramsJson;
    if (typeof json !== 'string' || json.length > 4096) return { invalid: true };
    try {
      const data = JSON.parse(json);
      const id = data?.id || data?.selected_row_id;
      return typeof id === 'string' && id.length <= 150
        ? { id, sourceId: native.contextInfo?.stanzaId } : { invalid: true };
    } catch { return { invalid: true }; }
  }
  const legacy = message?.buttonsResponseMessage || message?.templateButtonReplyMessage;
  if (legacy) return { id: legacy.selectedButtonId || legacy.selectedId, sourceId: legacy.contextInfo?.stanzaId };
  const list = message?.listResponseMessage;
  if (list) return { id: list.singleSelectReply?.selectedRowId, sourceId: list.contextInfo?.stanzaId };
  return null;
}

function createDashboard({ transport = sendButtons, clock = () => new Date(), limit = 1000 } = {}) {
  const now = () => jakartaNow(clock()).valueOf();
  const sockets = new WeakMap();
  function state(socket) {
    if (!sockets.has(socket)) sockets.set(socket, { panels: new Map(), latest: new Map() });
    return sockets.get(socket);
  }
  function remove(store, panel) {
    store.panels.delete(panel.key.id);
    if (store.latest.get(panel.owner) === panel) store.latest.delete(panel.owner);
  }
  function prune(store) {
    for (const panel of store.panels.values()) if (panel.expires <= now()) remove(store, panel);
    while (store.panels.size > limit) remove(store, store.panels.values().next().value);
  }
  function ownerKey(ctx) { return `${ctx.from}:${ctx.sender}`; }
  const sectionAction = (section) => ({ kind: 'section', section });
  const commandAction = (command, back, refreshCommand = command) => ({ kind: 'command', command, back, refreshCommand });
  const replyButton = (text, action) => ({ type: 'quick_reply', text, action });
  const back = (section = 'home') => replyButton('Kembali', sectionAction(section));

  // Bottom-sheet picker: one native single_select plus Back. Long lists page
  // inside the sheet (9 rows + "Halaman berikutnya").
  function popupLayout(view, choicePage, identify) {
    const select = view.buttons.find((button) => button.type === 'select');
    const rest = view.buttons.filter((button) => button.type !== 'select').slice(0, 1);
    const rows = select.sections.flatMap((section) => section.rows);
    const size = rows.length > 10 ? 9 : 10;
    const pageCount = Math.ceil(rows.length / size);
    const page = Math.min(Math.max(0, choicePage), pageCount - 1);
    const shown = rows.slice(page * size, page * size + size);
    const sheet = shown.map((entry, index) => {
      const long = entry.title.length > 24;
      const title = long ? `${page * size + index + 1}. ${entry.title}`.slice(0, 23).replace(/[\uD800-\uDBFF]$/, '') + '…' : entry.title;
      return { id: identify(entry.action), title, ...(entry.description ? { description: entry.description } : {}) };
    });
    if (pageCount > 1) sheet.push({ id: identify({ kind: 'choice-page', view, page: (page + 1) % pageCount }), title: 'Halaman berikutnya' });
    const buttons = [
      { type: 'select', text: select.text, sections: [{ title: 'Pilihan', rows: sheet }] },
      ...rest.map(({ action, ...button }) => ({ ...button, id: identify(action) }))
    ];
    const choiceDetails = shown.map((entry, index) => ({ entry, number: page * size + index + 1 }))
      .filter(({ entry }) => entry.title.length > 24)
      .map(({ entry, number }) => `${number}. ${entry.title}`);
    return { buttons, pageCount, page, choiceDetails };
  }

  async function publish(socket, ctx, view, previous, choicePage = 0) {
    const store = state(socket);
    prune(store);
    const actions = new Map();
    const identify = (action) => {
      const id = PREFIX + randomBytes(12).toString('hex');
      actions.set(id, action);
      return id;
    };
    let buttons, pageCount, page, choiceDetails;
    if (view.popup) {
      ({ buttons, pageCount, page, choiceDetails } = popupLayout(view, choicePage, identify));
    } else {
      const choices = view.buttons.flatMap((button) => button.type === 'select'
        ? button.sections.flatMap((section) => section.rows.map((entry) => ({
          ...replyButton(entry.title, entry.action), description: entry.description
        })))
        : [button]);
      pageCount = choices.length > 3 ? Math.ceil(choices.length / 2) : 1;
      page = Math.min(Math.max(0, choicePage), pageCount - 1);
      const shown = pageCount > 1 ? choices.slice(page * 2, page * 2 + 2) : choices;
      const pageButtons = pageCount > 1
        ? [...shown, replyButton('Lainnya', { kind: 'choice-page', view, page: (page + 1) % pageCount })]
        : shown;
      buttons = pageButtons.map(({ action, description, ...button }, index) => {
        if (button.text.length > 20) {
          const numbered = `${page * 2 + index + 1}. ${button.text}`;
          button.text = numbered.slice(0, 19).replace(/[\uD800-\uDBFF]$/, '') + '…';
        }
        if (button.type === 'quick_reply') button.id = identify(action);
        return button;
      });
      choiceDetails = shown.map((button, index) => ({
        ...button, number: page * 2 + index + 1
      })).filter((button) => button.description || button.text.length > 20)
        .map((button) => `${button.text.length > 20 ? `${button.number}. ` : ''}${button.text}${button.description ? `\n${button.description}` : ''}`);
    }
    const destination = previous ? previous.from : ctx.from;
    const sent = await transport(socket, destination, {
      title: '',
      body: ['VCLASS BOT', view.body, ...(pageCount > 1 ? [`Pilihan ${page + 1}/${pageCount}`] : []), ...choiceDetails].join('\n\n'),
      footer: 'vclass.co.id · WIB',
      buttons,
      quoted: ctx.msg
    });
    if (!sent?.key?.id || sent.key.remoteJid !== destination) throw new Error('WhatsApp tidak mengembalikan identitas paket dashboard.');
    evaluation.linkReply(socket, ctx, sent.key);
    const owner = ownerKey(ctx);
    const panel = {
      key: sent.key,
      from: destination,
      owner,
      actions,
      group: ctx.group,
      isOwner: Boolean(ctx.isOwner),
      aliases: ctx.senderAliases.map(normalizeIdentity).filter(Boolean),
      createdAt: now(),
      expires: now() + TTL
    };

    store.panels.set(panel.key.id, panel);
    store.latest.set(owner, panel);

    if (previous && previous.key.id !== panel.key.id) {
      remove(store, previous);
      try {
        await socket.sendMessage(previous.from, { delete: previous.key });
      } catch (err) {
        logger.warn('[DASHBOARD] Panel lama tidak dapat dihapus:', err);
      }
    }

    prune(store);
    logger.info('[DASHBOARD] Panel tombol terkirim; menunggu respons pengguna.');
    return panel;
  }

  function row(title, action, description) { return { title, action, ...(description ? { description } : {}) }; }
  function selector(text, rows) { return { type: 'select', text, sections: [{ title: 'Pilihan', rows }] }; }

  async function show(socket, ctx, section = 'home', previous) {
    const guide = FORM_COMMANDS[section] || (section.startsWith('guide:') ? section.slice(6) : null);
    const guideBack = guide && GUIDE_BACK[guide];
    if (guide && !guideBack) throw new Error('Panduan dashboard tidak dikenal.');
    if ((section === 'owner' || guideBack === 'owner') && !ctx.isOwner) throw new Error('Pengaturan ini hanya untuk owner bot.');
    const unscoped = ['home', 'groups', 'help', 'more', 'owner', 'utilities', 'moderation'];
    const genericGuide = ['utilities', 'moderation', 'owner'].includes(guideBack);
    if (!unscoped.includes(section) && !genericGuide && !ctx.group) return show(socket, ctx, 'groups', previous);
    const groupNote = ctx.group ? (ctx.from.endsWith('@g.us') ? 'Untuk grup ini.' : `Grup tujuan: ${ctx.group}`) : 'Pilih grup tujuan untuk setup lewat DM.';
    let view;
    if (guide) {
      view = {
        body: commandGuide(guide, { group: ctx.from.endsWith('@g.us') ? undefined : ctx.group }),
        buttons: [back(guideBack), replyButton('Menu utama', sectionAction('home'))]
      };
      return publish(socket, ctx, view, previous);
    }
    switch (section) {
      case 'home':
        view = { body: `*Dashboard kelas*\n${groupNote}\n\nPilih tindakan. Menu tambah menjelaskan format dan kolom yang perlu kamu isi.`, buttons: ctx.group ? [
          replyButton('Tugas', sectionAction('tasks')), replyButton('Praktikum', sectionAction('practicum')), replyButton('Lainnya', sectionAction('more'))
        ] : [replyButton('Pilih grup', sectionAction('groups')), replyButton('Bantuan', sectionAction('help')), replyButton('Lainnya', sectionAction('more'))] };
        break;
      case 'tasks':
        view = { body: `*Tugas kelas*\n${groupNote}\n\nBuka daftar, filter tanggal, atau panduan menambah dan mengelola tugas.`, buttons: [
          replyButton('Daftar tugas', commandAction('.tugas', 'tasks')),
          replyButton('Tambah tugas', sectionAction('task-form')),
          replyButton('Pilihan tugas', sectionAction('task-options'))
        ] };
        break;
      case 'task-options':
        view = { body: '*Pilihan tugas*\nPilih filter daftar atau buka panduan pengelolaan.', buttons: [selector('Pilih tindakan', [
          row('Kelola tugas', sectionAction('task-manage')),
          row('Cari nama tugas', sectionAction('task-search')),
          row('Tugas hari ini', commandAction('.tugas hariini', 'task-options')),
          row('Tugas besok', commandAction('.tugas besok', 'task-options')),
          row('Deadline dekat', commandAction('.tugas dekat', 'task-options')),
          row('Deadline hari ini', commandAction('.tugas deadline-hariini', 'task-options')),
          row('Tugas minggu ini', commandAction('.tugas mingguini', 'task-options')),
          row('Semua belum selesai', commandAction('.tugas semua', 'task-options')),
          row('Terlambat', commandAction('.tugas terlambat', 'task-options')),
          row('Arsip selesai', commandAction('.tugas arsip', 'task-options')),
          row('Panduan tugas', commandAction('.help tugas', 'task-options'))
        ]), back('tasks'), replyButton('Menu utama', sectionAction('home'))] };
        break;
      case 'task-search':
        view = { body: '*Cari nama tugas*\n\nKetik nama atau potongan judul. Bot membaca tugas belum selesai, termasuk yang terlambat; bukan menebak matkul.\n\n'
          + codeBlock(`.tugas cari <nama tugas>${ctx.from.endsWith('@g.us') ? '' : ` | ${ctx.group}`}`, { multiline: true })
          + '\n\nContoh pencarian: .tugas cari ERD\nLewat mention: @vclass deadline tugas ERD kapan?\nJika ada beberapa hasil, bot meminta kamu memilih.', buttons: [back('task-options')] };
        break;
      case 'task-manage':
        view = { body: '*Kelola tugas*\nPilih tindakan untuk melihat format dan kolom wajib. Membuka panduan tidak mengubah tugas.', buttons: [
          replyButton('Ubah tugas', sectionAction('guide:tugas-edit')),
          replyButton('Selesaikan tugas', sectionAction('guide:tugas-done')),
          replyButton('Hapus tugas', sectionAction('guide:tugas-del')),
          replyButton('Daftar tugas', commandAction('.tugas semua', 'task-manage')),
          back('task-options'), replyButton('Menu utama', sectionAction('home'))
        ] };
        break;
      case 'task-form':
        view = { body: '*Tambah tugas*\nPilih jenis tugas untuk melihat format perintah dan penjelasan setiap kolom.', buttons: [
          replyButton('Tugas reguler', sectionAction('task-regular')),
          replyButton('Tugas harian', sectionAction('task-daily')), back('tasks')
        ] };
        break;
      case 'practicum':
        view = { body: `*Praktikum*\n${groupNote}\n\nJadwal berulang setiap minggu sampai dinonaktifkan.`, buttons: [
          replyButton('Jadwal mingguan', commandAction('.praktikum', 'practicum')),
          replyButton('Tambah praktikum', sectionAction('practicum-form')),
          replyButton('Pilihan praktikum', sectionAction('practicum-options'))
        ] };
        break;
      case 'practicum-options':
        view = { body: '*Pilihan praktikum*\nLihat pertemuan terdekat atau buka panduan pengelolaan jadwal.', buttons: [
          replyButton('Kelola praktikum', sectionAction('practicum-manage')),
          replyButton('Praktikum hari ini', commandAction('.jadwal hariini', 'practicum-options')),
          replyButton('Praktikum besok', commandAction('.jadwal besok', 'practicum-options')),
          replyButton('Panduan praktikum', commandAction('.help praktikum', 'practicum-options')),
          back('practicum'), replyButton('Menu utama', sectionAction('home'))
        ] };
        break;
      case 'practicum-manage':
        view = { body: '*Kelola praktikum*\nPilih tindakan untuk melihat format dan kolom wajib. Membuka panduan tidak mengubah jadwal.', buttons: [
          replyButton('Ubah praktikum', sectionAction('guide:praktikum-edit')),
          replyButton('Liburkan pertemuan', sectionAction('guide:praktikum-skip')),
          replyButton('Aktifkan praktikum', sectionAction('guide:praktikum-on')),
          replyButton('Matikan praktikum', sectionAction('guide:praktikum-off')),
          replyButton('Hapus praktikum', sectionAction('guide:praktikum-del')),
          replyButton('Jadwal mingguan', commandAction('.praktikum', 'practicum-manage')),
          back('practicum-options'), replyButton('Menu utama', sectionAction('home'))
        ] };
        break;
      case 'more': {
        const rows = ctx.group ? [row('Jadwal hari ini', commandAction('.jadwal', 'more')),
          row('Rekap kelas', commandAction('.rekap', 'more')),
          row('Kelola PJ', sectionAction('pj')),
          row('Alias matkul', sectionAction('aliases')),
          row('Akses akademik', sectionAction('access')),
          row('Pengumuman', sectionAction('announcements')),
          row('Evaluasi percakapan', sectionAction('evaluation')),
          row('Panduan admin dan PJ', commandAction('.help admin', 'more')),
          row('Panduan lengkap', commandAction('.help semua', 'more'))] : [
          row('Pilih grup tujuan', sectionAction('groups'))
        ];
        rows.push(row('Utilitas dasar', sectionAction('utilities')), row('Moderasi grup', sectionAction('moderation')));
        if (ctx.isOwner) rows.push(row('Pengaturan owner', sectionAction('owner')));
        view = { body: '*Menu lainnya*\nPilih informasi atau panduan yang dibutuhkan.', buttons: [selector('Pilih tindakan', rows), back()] };
        break;
      }
      case 'pj':
        view = { body: `*Kelola PJ*\n${groupNote}\n\nLihat penanggung jawab mata kuliah atau buka panduan penetapan dan pencabutan. Hanya admin grup sebenarnya atau owner yang dapat mengubah PJ.`, buttons: [
          replyButton('Daftar PJ', commandAction('.pj list', 'pj')),
          replyButton('Tetapkan PJ', sectionAction('guide:pj-add')),
          replyButton('Cabut PJ', sectionAction('guide:pj-del')),
          back('more'), replyButton('Menu utama', sectionAction('home'))
        ] };
        break;
      case 'aliases':
        view = { body: `*Alias mata kuliah*\n${groupNote}\n\nSingkatan ditetapkan pengelola, bukan ditebak. Izin pengaturan mengikuti mode .akses dan matkul yang dirujuk.`, buttons: [
          replyButton('Daftar alias', commandAction('.alias', 'aliases')),
          replyButton('Tambah alias', sectionAction('guide:alias-add')),
          replyButton('Hapus alias', sectionAction('guide:alias-del')),
          back('more'), replyButton('Menu utama', sectionAction('home'))
        ] };
        break;
      case 'utilities':
        view = { body: '*Utilitas dasar*\nPilih panduan, lalu ketik perintahnya di chat. Tombol berikut tidak menjalankan perintah.', buttons: [
          replyButton('Status bot', sectionAction('guide:ping')),
          replyButton('Kalkulator', sectionAction('guide:calc')),
          replyButton('Kontak owner', sectionAction('guide:owner')),
          replyButton('ID grup', sectionAction('guide:id')),
          back('more'), replyButton('Menu utama', sectionAction('home'))
        ] };
        break;
      case 'moderation':
        view = { body: '*Moderasi grup*\nPanduan untuk admin grup atau owner. Ketik perintah di grup yang ingin dikelola; pilihan grup di DM tidak menjalankan moderasi dari jauh.', buttons: [
          replyButton('Mention semua', sectionAction('guide:tagall')),
          replyButton('Mention tersembunyi', sectionAction('guide:hidetag')),
          replyButton('Keluarkan anggota', sectionAction('guide:kick')),
          replyButton('Jadikan admin', sectionAction('guide:promote')),
          replyButton('Turunkan admin', sectionAction('guide:demote')),
          replyButton('Antilink', sectionAction('guide:antilink')),
          replyButton('Antipromosi', sectionAction('guide:antipromosi')),
          back('more'), replyButton('Menu utama', sectionAction('home'))
        ] };
        break;
      case 'access': {
        const status = await ctx.execute('.akses', ctx.group);
        view = { body: status.join('\n\n'), buttons: [
          replyButton('Only PJ', commandAction('.onlypj', 'access', '.akses')),
          replyButton('Only Admin', commandAction('.onlyadmin', 'access', '.akses')),
          replyButton('Mode standar', commandAction('.akses standar', 'access', '.akses')),
          replyButton('Perbarui mode', sectionAction('access')), back('more')
        ] };
        break;
      }
      case 'evaluation': {
        const status = await ctx.execute('.evaluasi', ctx.group);
        view = { body: status.join('\n\n'), buttons: [
          replyButton('Lapor salah', sectionAction('guide:salah')),
          ...(ctx.isOwner && !ctx.from.endsWith('@g.us') ? [
            replyButton('Tinjau sampel', commandAction('.evaluasi daftar', 'evaluation')),
            replyButton('Ekspor template', commandAction('.evaluasi ekspor', 'evaluation', '.evaluasi'))
          ] : []),
          back('more')
        ] };
        break;
      }
      case 'announcements': {
        const status = await ctx.execute('.pengumuman', ctx.group);
        view = { body: status.join('\n\n'), buttons: [
          replyButton('Pilih tujuan', sectionAction('announcement-pick')),
          replyButton('Kirim ke grup asal', commandAction('.pengumuman reset', 'announcements', '.pengumuman')),
          back('more')
        ] };
        break;
      }
      case 'announcement-pick': {
        const all = await socket.groupFetchAllParticipating();
        const aliases = [ctx.sender, ...(ctx.senderAliases || [])];
        const source = all[ctx.group];
        // Same rule as the command: owner, or an admin of the source group.
        const sourceAdmin = memberGroups(source ? { [ctx.group]: source } : {}, aliases, { admin: true }).length > 0;
        if (!ctx.isOwner && !sourceAdmin) {
          view = { body: '*Pilih tujuan pengumuman*\nHanya admin grup asal atau owner bot yang dapat mengatur tujuan pengumuman.', buttons: [back('announcements')] };
          break;
        }
        // Only groups this person is actually in (admin there too, unless owner).
        const targets = memberGroups(all, aliases, { admin: !ctx.isOwner, exclude: ctx.group });
        if (!targets.length) {
          view = { body: '*Pilih tujuan pengumuman*\nTidak ada grup lain yang dapat kamu atur. Kamu harus menjadi anggota' + (ctx.isOwner ? '' : ' dan admin') + ' di grup tujuan, dan bot harus ada di sana.', buttons: [back('announcements')] };
          break;
        }
        const choices = targets.map(([id, metadata]) => row(
          metadata.subject || 'Tanpa nama', commandAction(`.pengumuman set ${id}`, 'announcements', '.pengumuman'),
          `${metadata.participants?.length ?? '-'} anggota`));
        view = { popup: true, body: '*Pilih grup tujuan pengumuman*\nBuka Pilih grup lalu pilih satu. Rekap pagi, deadline, dan pengingat praktikum akan dikirim ke sana. Hanya grup yang kamu ikuti ditampilkan.', buttons: [selector('Pilih grup', choices), back('announcements')] };
        break;
      }
      case 'owner':
        view = { body: '*Pengaturan owner*\nSetup akademik lewat DM memakai grup yang dipilih. Broadcast mencakup semua grup bot; perintah keluar wajib diketik di grup terkait. Tombol panduan tidak menjalankan tindakan.', buttons: [
          ...(!ctx.from.endsWith('@g.us') ? [replyButton('Ganti grup', sectionAction('groups'))] : []),
          replyButton('Broadcast', sectionAction('guide:bc')),
          replyButton('Gabung grup', sectionAction('guide:join')),
          replyButton('Keluar grup', sectionAction('guide:leave')),
          replyButton('Auto-read', sectionAction('guide:autoread')),
          replyButton('Daftar grup bot', sectionAction('guide:listgc')),
          replyButton('Panduan owner', commandAction('.help owner', 'owner')),
          back('more'), replyButton('Menu utama', sectionAction('home'))
        ] };
        break;
      case 'help':
        view = { body: '*Cara memakai dashboard*\nKlik tombol untuk berpindah panel. Menu Tambah menjelaskan format perintah, urutan kolom, dan kolom wajib/opsional; tidak menyalin data contoh ke clipboard.\n\nMenu di grup bukan pesan privat. Gunakan DM owner untuk setup privat.\n\nUntuk panduan teks: .help semua', buttons: [back()] };
        break;
      case 'groups': {
        if (!ctx.isOwner || ctx.from.endsWith('@g.us')) throw new Error('Pemilihan grup lewat DM hanya tersedia untuk owner.');
        const all = await socket.groupFetchAllParticipating();
        const groups = memberGroups(all, [ctx.sender, ...(ctx.senderAliases || [])]);
        if (!groups.length) {
          view = { body: '*Belum ada grup*\nNomormu tidak terdeteksi sebagai anggota grup yang diikuti bot.', buttons: [back()] };
          break;
        }
        const choices = groups.map(([id, metadata]) => row(
          metadata.subject || 'Tanpa nama', { kind: 'group', group: id }, `${metadata.participants?.length ?? '-'} anggota`));
        view = { popup: true, body: '*Pilih grup tujuan*\nBuka Pilih grup lalu pilih satu. Hanya grup yang kamu ikuti dan masih diikuti bot yang tampil.', buttons: [selector('Pilih grup', choices), back()] };
        break;
      }
      default: throw new Error('Panel dashboard tidak dikenal.');
    }
    return publish(socket, ctx, view, previous);
  }

  async function result(socket, ctx, action, previous) {
    const texts = await ctx.execute(action.command, ctx.group);
    const pages = texts.flatMap((text) => splitText(text, 2800));
    if (!pages.length) throw new Error('Perintah tidak menghasilkan balasan.');
    return showResult(socket, ctx, { ...action, pages, page: 0 }, previous);
  }
  function showResult(socket, ctx, action, previous) {
    const buttons = [];
    if (action.page > 0) buttons.push(replyButton('Sebelumnya', { ...action, kind: 'result-page', page: action.page - 1 }));
    if (action.page + 1 < action.pages.length) buttons.push(replyButton('Berikutnya', { ...action, kind: 'result-page', page: action.page + 1 }));
    if (action.pages.length === 1) buttons.push(replyButton('Perbarui', { kind: 'command', command: action.refreshCommand || action.command, back: action.back }));
    buttons.push(back(action.back));
    return publish(socket, ctx, { body: `${action.pages.length > 1 ? `Halaman ${action.page + 1}/${action.pages.length}\n\n` : ''}${action.pages[action.page]}`, buttons }, previous);
  }

  async function open(socket, ctx, section = 'home') {
    const store = state(socket);
    prune(store);
    const group = ctx.from.endsWith('@g.us') ? ctx.from : ctx.group;
    return show(socket, { ...ctx, group }, section, null);
  }
  async function dispatch(socket, ctx, response) {
    if (typeof response?.id !== 'string' || !response.id.startsWith(PREFIX)) return false;
    const store = state(socket);
    prune(store);
    const panel = [...store.panels.values()].find((item) => item.actions.has(response.id));
    const aliases = (ctx.senderAliases || [ctx.sender]).map(normalizeIdentity).filter(Boolean);
    const samePrivateChat = panel && !panel.from.endsWith('@g.us') && !ctx.from.endsWith('@g.us')
      && (aliases.includes(normalizeIdentity(panel.from)) || ctx.isOwner);
    const chatMismatch = panel && panel.from !== ctx.from && !samePrivateChat;
    const ownerMatch = Boolean((panel?.isOwner && ctx.isOwner) || (panel && aliases.some((id) => panel.aliases.includes(id))));
    const senderMismatch = panel && !ownerMatch;
    const validSource = !response.sourceId || !panel || response.sourceId === panel.key.id || (panel.editKey && response.sourceId === panel.editKey.id);
    const sourceMismatch = panel && !validSource;
    const reason = !panel ? 'token panel tidak ditemukan atau kedaluwarsa'
      : chatMismatch ? 'chat tidak cocok'
      : senderMismatch ? 'pengirim tidak cocok'
      : sourceMismatch ? 'pesan asal tidak cocok' : '';
    if (reason) {
      logger.warn(`[DASHBOARD] Klik ditolak: ${reason}.`);
      await sendText(socket, ctx.from, 'Menu ini sudah kedaluwarsa. Ketik .start untuk membuka menu baru.', { msg: ctx.msg });
      return true;
    }
    logger.info('[DASHBOARD] Respons tombol terverifikasi; menjalankan tindakan panel.');
    const action = panel.actions.get(response.id);
    const next = { ...ctx, group: panel.group };
    if (action.kind === 'section') await show(socket, next, action.section, panel);
    else if (action.kind === 'command') await result(socket, next, action, panel);
    else if (action.kind === 'result-page') await showResult(socket, next, action, panel);
    else if (action.kind === 'choice-page') await publish(socket, next, action.view, panel, action.page);
    else if (action.kind === 'group') {
      if (!ctx.isOwner || ctx.from.endsWith('@g.us')) throw new Error('Pemilihan grup ditolak.');
      const all = await socket.groupFetchAllParticipating();
      const allowed = memberGroups(all, [ctx.sender, ...(ctx.senderAliases || [])]);
      if (!allowed.some(([id]) => id === action.group)) throw new Error('Kamu bukan anggota grup itu atau bot sudah tidak mengikutinya. Ketik .start untuk memilih ulang.');
      await show(socket, { ...next, group: action.group }, 'home', panel);
    }
    return true;
  }
  return { open, dispatch };
}

module.exports = { createDashboard, dashboard: createDashboard(), readButtonReply };
