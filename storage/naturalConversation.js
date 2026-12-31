const { randomBytes } = require('node:crypto');
const { normalizeIdentity, findParticipant, participantIdentities } = require('../identity');
const { sendButtons } = require('./buttons');
const { sendText } = require('./textMessages');
const { plainText } = require('./chatPresentation');
const { jakartaNow, parseDeadline } = require('./academicTime');
const language = require('./naturalLanguage');
const { resolveRead } = require('./naturalRead');
const { acknowledge } = require('./chatAcknowledge');
const { suggestCourses } = require('./courseSuggestions');
const { parseTaskEdit, normalizeTaskEditValue } = require('./taskEditLanguage');
const { evaluation } = require('./conversationEvaluation');
const { parseUtility, createUtilityTools } = require('./naturalUtilities');
const { answerFaq } = require('./botFaq');
const { createMaterialAssistant } = require('./materialAssistant');
const { createClassFaqAssistant } = require('./classFaqAssistant');
const student = require('./studentLanguage');

const PREFIX = 'vcn:';
const TTL = 10 * 60 * 1000;
const MAX_SESSIONS = 1000;
const FALLBACK = [
  'Maaf, aku belum paham maksudnya. Coba tanya seperti ini:',
  '• tugas besok apa?\n• deadline terdekat\n• praktikum hari ini\n• catat tugas ERD matkul Basis Data deadline jumat jam 21:00',
  'Aku juga bisa cari jurnal/web, menghitung, cek cuaca, dan merangkum materi atau foto. Menu lengkap: .menu'
].join('\n\n');

function createNaturalAssistant({ clock = Date.now, tools = createUtilityTools({ clock }), materials = createMaterialAssistant({ clock }), classFaq = createClassFaqAssistant() } = {}) {
  const sockets = new WeakMap();
  const readSockets = new WeakMap();
  function readings(socket) {
    if (!readSockets.has(socket)) readSockets.set(socket, new Map());
    const map = readSockets.get(socket);
    for (const [id, value] of map) if (value.expires <= clock()) map.delete(id);
    return map;
  }
  function previousRead(socket, ctx) {
    return [...readings(socket).values()].find((value) => belongs(value, ctx));
  }
  async function answerRead(socket, ctx, intent) {
    const records = [];
    const courses = [];
    let resolvedCourse;
    let replies = intent.kind === 'clarify' ? [intent.message]
      : await ctx.execute(intent.line, undefined, {
        course: intent.context?.course,
        search: intent.context?.search,
        range: intent.context?.range,
        onCourses: (names, canonical) => { courses.push(...names); resolvedCourse = canonical; },
        onRecords: (selected) => records.push(...selected)
      });
    let readContext = intent.context;
    if (intent.kind === 'read' && !readContext?.id && !records.length && readContext?.course) {
      const explicitAlias = resolvedCourse && resolvedCourse !== readContext.course;
      const candidates = explicitAlias ? [] : suggestCourses(readContext.course, courses);
      if (candidates.length) {
        evaluation.signal(socket, ctx, 'ambiguous', ctx.body, intent);
        readContext = { ...readContext, chooseCourse: true, courseChoices: candidates, chooseItem: false };
        replies = ['*Nama matkul belum cocok*\n\nAku tidak menyamakan nama secara otomatis. Apakah maksudmu:\n\n'
          + candidates.map((course, index) => `${index + 1}. ${plainText(course).replace(/\s+/g, ' ')}`).join('\n')
          + '\n\nBalas nomor pilihan dengan mention bot atau balas pesan ini. Filter waktu dan pencarian tetap dipakai; tidak ada data yang diubah.'];
      }
    }
    if (intent.searchDetail && records.length === 1) {
      readContext = { topic: 'task', id: records[0].id, ...(readContext?.course ? { course: readContext.course } : {}) };
      replies = await ctx.execute(`.tugas ${records[0].id}`, undefined, { course: readContext.course });
    } else if (intent.searchDetail && records.length > 1) {
      readContext = { ...readContext, chooseItem: true };
      evaluation.signal(socket, ctx, 'ambiguous', ctx.body, intent);
      replies = [`Ada ${records.length} tugas yang cocok dengan nama itu. Pilih satu agar detailnya tidak salah.`];
    }
    if (intent.kind === 'read' && readContext && !readContext.id && !readContext.chooseCourse && readContext.topic !== 'summary') {
      const uniqueRecords = [...new Map(records.map((record) => [record.id, record])).values()];
      readContext = { ...readContext, choices: uniqueRecords.slice(0, 10).map((record) => ({
        id: record.id,
        label: plainText(record.judul ? `${record.matkul} · ${record.judul}`
          : `${record.matkul} · ${record.day} ${record.startTime}`)
          .replace(/[\s*_~`]+/g, ' ').trim().slice(0, 100)
      })) };
    }
    if (readContext?.chooseItem && readContext.choices?.length) {
      replies.push('*Pilih item yang dimaksud*\n\n' + readContext.choices.map((item, index) =>
        `${index + 1}. [${item.id}] ${item.label}`).join('\n')
        + '\n\nBalas nomor pilihan atau ID. Maksimal 10 pilihan ditampilkan; ID lain dari daftar tugas/jadwal juga dapat disebut. Data dibaca ulang saat dipilih; belum ada perubahan.');
    }
    const topic = intent.kind === 'read' ? (/^\.tugas\b/.test(intent.line) ? 'task'
      : /^\.(?:praktikum|jadwal)\b/.test(intent.line) ? 'practical' : /^\.rekap\b/.test(intent.line) ? 'summary' : null) : readContext?.topic;
    const item = intent.line && /\b([TP]\d+)\b/i.exec(intent.line);
    await sendTracked(socket, ctx, replies, readContext || (topic ? { topic, ...(item ? { id: item[1].toUpperCase() } : {}) } : null));
  }

  async function sendTracked(socket, ctx, replies, context) {
    const messageIds = [];
    const transport = Object.create(socket);
    transport.sendMessage = async (...args) => {
      const sent = await socket.sendMessage(...args);
      evaluation.linkReply(socket, ctx, sent?.key);
      if (sent?.key?.id) messageIds.push(sent.key.id);
      return sent;
    };
    for (const text of replies) await sendText(transport, ctx.from, text, { msg: ctx.msg });
    const map = readings(socket);
    // Network/document replies can complete after a newer request. Keep only
    // the context of the latest delivered response for this actor and group.
    for (const [key, value] of map) if (belongs(value, ctx)) map.delete(key);
    if ((!context?.topic && !context?.pendingTopic) || !messageIds.length) return;
    const id = randomBytes(12).toString('hex');
    while (map.size >= MAX_SESSIONS) map.delete(map.keys().next().value);
    map.set(id, {
      id, from: ctx.from, aliases: aliases(ctx), expires: clock() + TTL,
      messageIds: messageIds.slice(-16), context
    });
  }

  async function prepareEdit(socket, ctx, parsed, active) {
    const editing = active?.action === 'task-edit';
    const draft = editing ? active : {
      id: randomBytes(12).toString('hex'), from: ctx.from, aliases: aliases(ctx),
      action: 'task-edit', data: {}, reference: clock(), expires: clock() + TTL
    };
    if (active) sessions(socket).delete(active.id);
    draft.plan = null;
    draft.editMissing = [];
    draft.data = { id: parsed.id, field: parsed.field, value: parsed.value };
    const errors = [...(parsed.errors || [])];
    if (draft.data.id && draft.data.field && draft.data.value !== undefined && !errors.length) {
      let source;
      const readReplies = await ctx.execute(`.tugas ${draft.data.id}`, undefined, {
        onRecords: (records) => { source = records[0]; }
      });
      if (!source) {
        draft.data.id = undefined;
        errors.push(...readReplies);
      } else {
        draft.source = source;
        const normalized = normalizeTaskEditValue(draft.data.field, draft.data.value, source, clock());
        errors.push(...(normalized.errors || []));
        if (normalized.missing) draft.editMissing.push(normalized.missing);
        if (normalized.value !== undefined && !errors.length && !draft.editMissing.length) {
          const value = normalized.value || '-';
          const previewReplies = await ctx.execute(`.tugas-edit ${source.id} | ${draft.data.field} | ${value}`, undefined, {
            expectedTask: source,
            previewEdit: (plan) => { draft.plan = plan; }
          });
          if (!draft.plan) errors.push(...previewReplies, 'Perubahan belum dapat disiapkan. Tidak ada data yang disimpan.');
          else draft.data = { id: source.id, field: draft.plan.field, value: draft.plan.value };
        }
      }
    }
    await render(socket, ctx, draft, errors);
  }
  function sessions(socket) {
    if (!sockets.has(socket)) sockets.set(socket, new Map());
    const map = sockets.get(socket);
    for (const [id, value] of map) if (value.expires <= clock()) map.delete(id);
    return map;
  }
  function aliases(ctx) {
    return [ctx.sender, ...(ctx.senderAliases || [])].map(normalizeIdentity).filter(Boolean);
  }
  function belongs(session, ctx) {
    return session.from === ctx.from && aliases(ctx).some((jid) => session.aliases.includes(jid));
  }
  function existing(socket, ctx) {
    return [...sessions(socket).values()].find((session) => belongs(session, ctx));
  }
  const tell = (socket, ctx, text) => sendText(socket, ctx.from, text, { msg: ctx.msg, onSent: (sent) => evaluation.linkReply(socket, ctx, sent?.key) });

  async function targetOf(socket, ctx, request, metadata) {
    const self = language.botIdentities(socket);
    const mentioned = language.directMentions(ctx.message).filter((jid) => !self.includes(jid));
    let candidates = mentioned;
    if (!candidates.length) {
      const phones = [...request.matchAll(/(?:^|\s)@?(0\d{8,14}|62\d{8,14})\b/g)].map((match) => match[1].replace(/^0/, '62') + '@s.whatsapp.net');
      candidates = [...new Set(phones)];
    }
    const actors = candidates.map((jid) => findParticipant(metadata.participants, [jid])).filter(Boolean);
    const unique = [];
    for (const actor of actors) if (!unique.some((entry) => participantIdentities(entry).some((jid) => participantIdentities(actor).includes(jid)))) unique.push(actor);
    if (unique.length !== 1 || actors.length !== candidates.length) return null;
    const jids = participantIdentities(unique[0]);
    const jid = jids.find((value) => value.endsWith('@s.whatsapp.net')) || jids[0];
    if (!jid || self.includes(jid)) return null;
    return { jid, label: plainText(unique[0].notify || unique[0].name || '@' + jid.split('@')[0]) };
  }

  function build(session) {
    const { data, action } = session;
    const missing = [];
    if (action === 'task-edit') {
      if (!data.id) missing.push('taskId');
      if (!data.field) missing.push('editField');
      if (data.value === undefined) missing.push('editValue');
      missing.push(...(session.editMissing || []));
      return {
        missing: [...new Set(missing)],
        line: !missing.length && session.plan ? `.tugas-edit ${data.id} | ${data.field} | ${data.value || '-'}` : null
      };
    }
    if (action.startsWith('pj-')) {
      if (!data.target) missing.push('target');
      if (!data.course) missing.push('course');
      return { missing, line: missing.length ? null : `.${action} ${data.course} | @${data.target.jid.split('@')[0]}` };
    }
    if (!data.title) missing.push('title');
    if (!data.course) missing.push('course');
    let deadline;
    try { deadline = language.resolveDeadline(data, session.reference); }
    catch { deadline = null; missing.push('date'); }
    if (deadline === null) {
      if (!data.date && data.weekday === undefined) missing.push('date');
      if (!data.date && data.weekday === null) missing.push('date');
      if (!data.time) missing.push('time');
    }
    // An explicit relative weekday has a date but may still need its time.
    if (deadline === null && !missing.includes('date') && !missing.includes('time')) missing.push('date');
    let link = '', notes = data.notes || '';
    if (data.submission) {
      if (/^(?:https?:\/\/|mailto:)/i.test(data.submission)) link = data.submission;
      else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.submission)) link = 'mailto:' + data.submission;
      else notes = [notes, 'Pengumpulan: ' + data.submission].filter(Boolean).join('; ');
    }
    const values = [data.title, data.course, link, notes];
    if (values.some((value) => value && /[|\u0000-\u001f]/.test(value))) return { missing, error: 'Kolom tidak boleh berisi | atau karakter kontrol. Perbaiki kolom itu sebelum menyimpan.' };
    const line = missing.length ? null : data.daily
      ? `.tugasharian ${data.title} | ${data.course} | ${deadline || '-'} | ${link || '-'} | ${notes || '-'}`
      : `.tugasadd ${data.title} | ${deadline} | ${data.course} | ${link || '-'} | ${notes || '-'}`;
    return { missing: [...new Set(missing)], line, deadline, link, notes };
  }

  async function render(socket, ctx, session, errors = []) {
    const state = build(session);
    session.missing = state.missing;
    session.line = state.line;
    session.phase = state.line && !state.error && !errors.length ? 'confirm' : 'collect';
    if (session.phase === 'collect') evaluation.signal(socket, ctx, 'ambiguous', ctx.body, { kind: 'write', action: session.action, field: session.data.field });
    const labels = {
      target: 'Tag tepat satu anggota grup yang akan dijadikan/dicabut sebagai PJ.',
      taskId: 'Sebut tepat satu ID tugas di grup ini, misalnya T4.',
      editField: 'Kolom apa yang diubah: judul, matkul, deadline, link pengumpulan, atau catatan?',
      editValue: 'Apa nilai barunya? Balas dengan label, misalnya judul <nama baru>, atau deadline <tanggal dan jam>.',
      title: 'Apa nama tugasnya?', course: 'Untuk mata kuliah apa? Sebut nama matkulnya.',
      date: session.data.daily ? 'Batas akhirnya tanggal berapa? Boleh jawab "tanpa batas".' : 'Deadline tanggal berapa? Bisa YYYY-MM-DD, hari ini, besok, lusa, atau nama hari.',
      time: 'Jam berapa deadline-nya dalam WIB? Contoh: jam 23:59.'
    };
    let body;
    if (session.phase === 'collect') {
      const prompts = session.action === 'task-edit' && errors.length
        ? errors : [...errors, state.error, ...state.missing.map((key) => labels[key])];
      body = (session.action === 'task-edit' ? '*Lengkapi perubahan tugas*' : '*Lengkapi pencatatan*') + '\n\n'
        + [...new Set(prompts.filter(Boolean))].join('\n')
        + '\n\nTag bot lagi atau balas pesan ini untuk melengkapi. Belum ada data yang disimpan.';
    } else if (session.action === 'task-edit') {
      const fields = { judul: 'Nama tugas', matkul: 'Mata kuliah', deadline: 'Deadline', link: 'Pengumpulan', catatan: 'Catatan' };
      const { before, after, field } = session.plan;
      body = `*Periksa perubahan tugas [${before.id}]*\n\nMatkul: ${before.matkul}\nKolom: ${fields[field]}\n\n*Sebelum*\n${before[field] || '(kosong)'}\n\n*Sesudah*\n${after[field] || '(kosong)'}\n\nBelum disimpan. Konfirmasi hanya jika benar; izin dan data terbaru diperiksa ulang. Perubahan berlaku untuk tugas kelas, bukan hanya pribadi.`;
    } else if (session.action.startsWith('pj-')) {
      body = `*Periksa perubahan PJ*\n\nTindakan: ${session.action === 'pj-add' ? 'Tetapkan PJ' : 'Cabut PJ'}\nAnggota: ${session.data.target.label}\nNomor/ID: @${session.data.target.jid.split('@')[0]}\nMatkul: ${session.data.course}\n\nHanya admin grup/owner bot boleh menyimpan. Belum ada perubahan sebelum konfirmasi.`;
    } else {
      const deadline = state.deadline ? parseDeadline(state.deadline).format('DD MMM YYYY HH:mm [WIB]') : 'Tanpa batas akhir';
      body = `*Periksa tugas sebelum disimpan*\n\nJenis: ${session.data.daily ? 'Harian' : 'Reguler'}\nNama: ${session.data.title}\nMatkul: ${session.data.course}\nDeadline/batas akhir: ${deadline}`
        + (state.link ? `\nPengumpulan: ${state.link}` : '') + (state.notes ? `\nCatatan: ${state.notes}` : '')
        + (state.deadline && !parseDeadline(state.deadline).isAfter(jakartaNow(clock())) ? '\nPerhatian: deadline ini sudah lewat.' : '')
        + '\n\nSimpan hanya jika benar. Hak admin/PJ dan mode grup (.akses) diperiksa saat konfirmasi.';
    }
    if (body.length > 3500) {
      session.phase = 'collect'; session.line = null;
      body = '*Ringkasan terlalu panjang*\n\nRingkas judul/catatan lewat balasan berlabel "judul ..." atau "catatan ...", atau gunakan perintah berformat dari .menu. Belum ada data disimpan.';
    }
    const oldId = session.id;
    const map = sessions(socket);
    map.delete(oldId);
    session.id = randomBytes(12).toString('hex');
    session.expires = clock() + TTL;
    const buttons = [];
    if (session.phase === 'confirm') buttons.push({ type: 'quick_reply', text: 'Konfirmasi', id: PREFIX + session.id + ':save' });
    buttons.push({ type: 'quick_reply', text: 'Batal', id: PREFIX + session.id + ':cancel' });
    const sent = await sendButtons(socket, ctx.from, {
      title: '', body, footer: 'VCLASS · Grup ini · Berlaku 10 menit', buttons,
      quoted: ctx.msg
    });
    session.messageId = sent.key.id;
    evaluation.linkReply(socket, ctx, sent.key);
    while (map.size >= MAX_SESSIONS) map.delete(map.keys().next().value);
    map.set(session.id, session);
  }

  async function handleMessage(socket, ctx) {
    if (!ctx.from.endsWith('@g.us')) return false;
    const mentioned = language.mentionRequest(socket, ctx.message, ctx.body);
    const replyId = language.contextOf(ctx.message).stanzaId;
    if (mentioned === null && !replyId) return false;
    const session = existing(socket, ctx);
    const previous = previousRead(socket, ctx);
    const replying = session && replyId === session.messageId;
    const replyingRead = previous && previous.messageIds.includes(replyId);
    if (mentioned === null && !replying && !replyingRead) return false;
    await acknowledge(socket, ctx.from, ctx.msg);
    const request = mentioned === null ? ctx.body : mentioned;
    // Slang, vocatives and year-less dates normalized for intent only.
    const intentText = student.canonicalIntent(request, clock());
    const numericChoice = previous && ['task', 'practical'].includes(previous.context?.topic) && /^\d+[.!?]?$/.test(request.trim());
    const faq = !session ? answerFaq(request) : null;
    if (faq) {
      evaluation.remember(socket, ctx, `FAQ ${faq.id}`, { kind: 'read' });
      await sendTracked(socket, ctx, [faq.text], faq.preserveContext && previous?.context ? previous.context : { topic: 'faq', id: faq.id });
      return true;
    }
    const chat = !session ? student.smallTalk(request) : null;
    if (chat) {
      await sendTracked(socket, ctx, [chat.text], previous?.context || { topic: 'assistant' });
      return true;
    }
    const source = language.contextOf(ctx.message).quotedMessage || ctx.message.documentMessage || ctx.message.imageMessage;
    const hasSource = Boolean(source) && !replyingRead;
    const utilityPrevious = !replyId || replyingRead ? previous?.context : undefined;
    const utility = !session && !numericChoice && !student.isAcademic(intentText) ? parseUtility(request, utilityPrevious, { hasSource }) : null;
    const preferSource = hasSource && ['source', 'summarize'].includes(utility?.action);
    const materialIntent = !session && !preferSource ? materials.parse(request, previous?.context, { hasSource }) : null;
    if (materialIntent) {
      evaluation.remember(socket, ctx, `permintaan materi ${materialIntent.action}`, { kind: 'read' });
      const result = await materials.answer(socket, ctx, materialIntent, previous?.context);
      await sendTracked(socket, ctx, [result.text], result.context || { topic: 'assistant' });
      return true;
    }
    if (utility) {
      // Documents, city queries and arithmetic operands are not feedback/training data.
      evaluation.remember(socket, ctx, `permintaan utilitas ${utility.action}`, { kind: 'read' });
      const result = await tools.answer(utility, { ...ctx, socket }, utilityPrevious);
      await sendTracked(socket, ctx, [result.text], result.context || { topic: 'assistant' });
      return true;
    }
    const storedFaq = !session ? classFaq.lookup(ctx.from, request) : null;
    if (storedFaq) {
      evaluation.remember(socket, ctx, 'FAQ kelas', { kind: 'read' });
      await sendTracked(socket, ctx, [storedFaq.text], storedFaq.context);
      return true;
    }
    evaluation.remember(socket, ctx, request);
    if (/^(?:aku|saya|gue|gua|gw)\s+(?:(?:sudah|udah|telah|sdh)\s+)?(?:selesai|beres|done|submit|mengumpulkan|ngumpulin|kumpulin)\b/i.test(request.trim())) {
      await tell(socket, ctx, '*Status pribadi dan tugas kelas berbeda*\n\nTidak ada tugas yang diarsipkan. Bot belum mencatat status pengumpulan per mahasiswa.\n\nJika tugas memang selesai untuk SELURUH GRUP, pengelola dapat memakai .tugas-done <ID>. Perintah itu menghentikan pengingat tugas untuk semua anggota, bukan hanya kamu. Lihat detail dahulu dengan .tugas <ID>.');
      return true;
    }
    const editing = session?.action === 'task-edit';
    const fieldQuestion = /^(?:deadline|tenggat|judul|nama(?:\s+tugas)?|matkul|mata\s+kuliah|catatan|link(?:\s+pengumpulan)?|pengumpulan)(?:nya)?\s+(?:apa|kapan|berapa|di\s+mana|ke\s+mana)(?:\s+(?:ya|sih|dong))?[?!.]*$/i.test(request.trim());
    if (editing && session.data.id && fieldQuestion) {
      await answerRead(socket, ctx, { kind: 'read', line: `.tugas ${session.data.id}`, context: { topic: 'task', id: session.data.id } });
      return true;
    }
    let parsedEdit = parseTaskEdit(request, editing ? { ...session.data, source: session.source } : {}, clock());
    if (parsedEdit && !editing && previous?.context?.topic === 'task' && previous.context.id) {
      parsedEdit = parseTaskEdit(request, { id: previous.context.id }, clock());
    }
    if (parsedEdit) {
      evaluation.remember(socket, ctx, request, { kind: 'write', action: 'task-edit', field: parsedEdit.field });
      if (editing) evaluation.signal(socket, ctx, 'correction', request, { kind: 'write', action: 'task-edit', field: parsedEdit.field });
      await prepareEdit(socket, ctx, parsedEdit, session);
      return true;
    }
    const correction = session && !editing ? language.parseCorrection(request) : null;
    const classified = correction ? { kind: 'draft-correction' } : language.classify(intentText);
    // Draft replies belong to the draft, not to an earlier read conversation.
    const draftAnswer = session && /^(?:matkul|mata\s+kuliah|judul|nama\s+tugas|catatan|pengumpulan|link|deadline|tenggat)\b/i.test(request.trim());
    const resolved = !replying && !draftAnswer && !correction && !['write', 'cancel'].includes(classified.kind)
      ? resolveRead(intentText, previous?.context, clock()) : null;
    const intent = resolved || classified;
    evaluation.remember(socket, ctx, request, intent);
    if (correction) evaluation.signal(socket, ctx, 'correction', request, intent);
    if (intent.kind === 'cancel') {
      if (session) sessions(socket).delete(session.id);
      if (previous) readings(socket).delete(previous.id);
      await tell(socket, ctx, 'Dibatalkan. Tidak ada data yang disimpan.'); return true;
    }
    const isQuestion = /\b(apa|apakah|kapan|berapa|lihat|tampilkan|cek|siapa|ada)\b/i.test(request);
    const labeledAnswer = /^(?:matkul|mata\s+kuliah|judul|nama\s+tugas|catatan|pengumpulan|link)\b/i.test(request.trim());
    const continuing = session && !editing && (correction || (intent.kind !== 'write' && (intent.kind !== 'menu' || labeledAnswer)
      && !resolved
      && (!isQuestion || labeledAnswer) && (session.phase === 'collect' || /\b(matkul|mata\s+kuliah|judul|deadline|tenggat|catatan|pengumpulan|link)\b/i.test(request))));
    if (intent.kind === 'write' || continuing) {
      if (request.length > 2000) { await tell(socket, ctx, 'Ringkas pesannya menjadi maksimal 2000 karakter, atau gunakan perintah berformat.'); return true; }
      let draft = continuing ? session : {
        id: randomBytes(12).toString('hex'), from: ctx.from, aliases: aliases(ctx), action: intent.action,
        data: {}, reference: clock(), expires: clock() + TTL
      };
      evaluation.remember(socket, ctx, request, { kind: 'write', action: draft.action });
      if (continuing && session.phase === 'confirm') evaluation.signal(socket, ctx, 'correction', request, { kind: 'write', action: draft.action });
      const metadata = await socket.groupMetadata(ctx.from);
      if (!Array.isArray(metadata?.participants)) throw new Error('Anggota grup belum dapat diverifikasi. Coba lagi nanti.');
      const actor = findParticipant(metadata.participants, aliases(ctx));
      if (actor) draft.aliases = [...new Set([...draft.aliases, ...participantIdentities(actor)])];
      if (!continuing && session) sessions(socket).delete(session.id);
      const draftText = correction?.text || (continuing ? request : student.stripVocatives(request));
      const parsed = language.parseWrite(draft.action,
        draft.action.startsWith('pj-') ? draftText.replace(/(^|\s)@\S+/g, '$1') : draftText,
        draft.data, clock(), continuing ? draft.missing?.[0] : undefined);
      draft.data = parsed.data;
      if (draft.action.startsWith('pj-')) {
        const targets = language.directMentions(ctx.message).filter((jid) => !language.botIdentities(socket).includes(jid));
        if (targets.length || /(?:^|\s)@?(?:0\d{8,14}|62\d{8,14})\b/.test(request)) draft.data.target = await targetOf(socket, ctx, request, metadata);
      }
      await render(socket, ctx, draft, parsed.errors);
      return true;
    }
    if (intent.kind === 'read') {
      await answerRead(socket, ctx, intent);
      return true;
    }
    if (intent.kind === 'clarify') evaluation.signal(socket, ctx, 'ambiguous', request, intent);
    if (intent.kind === 'clarify' && intent.context) {
      await answerRead(socket, ctx, intent);
      return true;
    }
    if (intent.kind === 'greeting') {
      const greeting = [
        'Halo! Aku *VClass Bot* dari vclass.co.id.',
        'Mau cek tugas/jadwal, menghitung, melihat cuaca, atau merangkum materi?',
        'Contoh: "tugas hari ini apa?", "cuaca Bandung besok", atau balas materi dengan "rangkum ini". Menu lengkap: .start.'
      ].join('\n\n');
      await sendTracked(socket, ctx, [greeting], { topic: 'assistant' });
      return true;
    }
    if (intent.kind === 'menu') { await ctx.openMenu(intent.section); return true; }
    if (intent.kind === 'unknown') evaluation.signal(socket, ctx, 'unknown', request, intent);
    await sendTracked(socket, ctx, [intent.message || (session ? 'Ada pencatatan yang belum selesai. Lengkapi kolom yang ditanyakan, tekan Konfirmasi jika sudah benar, atau Batal.' : FALLBACK)], { topic: 'assistant' });
    return true;
  }

  async function handleMaterialCommand(socket, ctx, payload) {
    const intent = materials.command(payload);
    evaluation.remember(socket, ctx, `perintah materi ${intent.action}`, { kind: 'read' });
    const result = await materials.answer(socket, ctx, intent, previousRead(socket, ctx)?.context);
    await sendTracked(socket, ctx, [result.text], result.context || { topic: 'assistant' });
    return true;
  }

  async function handleClassFaqCommand(socket, ctx, payload) {
    evaluation.remember(socket, ctx, 'perintah FAQ kelas', { kind: 'command' });
    const result = await classFaq.command(ctx, payload);
    await sendTracked(socket, ctx, [result.text], result.context || { topic: 'assistant' });
    return true;
  }

  async function handleUtilityCommand(socket, ctx, request) {
    const prior = previousRead(socket, ctx);
    const replyId = language.contextOf(ctx.message).stanzaId;
    const hasSource = Boolean(language.contextOf(ctx.message).quotedMessage || ctx.message.imageMessage || ctx.message.documentMessage)
      && !prior?.messageIds.includes(replyId);
    const priorContext = !replyId || prior?.messageIds.includes(replyId) ? prior?.context : undefined;
    const intent = parseUtility(request, priorContext, { hasSource });
    if (!intent) { await tell(socket, ctx, 'Sebut topik jurnal/web atau balas sumber dengan .baca / .ocr.'); return true; }
    evaluation.remember(socket, ctx, `permintaan utilitas ${intent.action}`, { kind: 'read' });
    const result = await tools.answer(intent, { ...ctx, socket }, priorContext);
    await sendTracked(socket, ctx, [result.text], result.context || { topic: 'assistant' });
    return true;
  }

  async function handleReply(socket, ctx, response) {
    if (typeof response?.id !== 'string' || !response.id.startsWith(PREFIX)) return false;
    const match = /^vcn:([a-f0-9]{24}):(save|cancel)$/.exec(response.id);
    const map = sessions(socket), session = match && map.get(match[1]);
    if (!session || !belongs(session, ctx) || response.sourceId !== session.messageId) {
      await tell(socket, ctx, 'Konfirmasi ini bukan milikmu, berbeda grup/pesan, atau sudah kedaluwarsa. Tag bot lagi untuk memulai.'); return true;
    }
    await acknowledge(socket, ctx.from, ctx.msg, 350);
    if (match[2] === 'cancel') { map.delete(session.id); await tell(socket, ctx, 'Dibatalkan. Tidak ada data yang disimpan.'); return true; }
    if (session.phase !== 'confirm' || !session.line) { await tell(socket, ctx, 'Data belum lengkap. Balas pertanyaan bot dahulu.'); return true; }
    // Consume before awaiting execution: duplicate clicks cannot write twice.
    // ctx.execute invokes the real academic parser and fresh permission checks.
    map.delete(session.id);
    let editedTask;
    const replies = await ctx.execute(session.line, undefined, session.action === 'task-edit' ? {
      expectedTask: session.plan.before, onEdited: (task) => { editedTask = task; }
    } : {});
    if (editedTask) await sendTracked(socket, ctx, replies, { topic: 'task', id: editedTask.id });
    else for (const text of replies) await tell(socket, ctx, text);
    return true;
  }

  return { handleMessage, handleReply, handleMaterialCommand, handleClassFaqCommand, handleUtilityCommand };
}

module.exports = { createNaturalAssistant, naturalAssistant: createNaturalAssistant() };
