const { plainText } = require('./chatPresentation');

const REVIEW_LABELS = new Set([
  'read', 'search', 'task-add', 'task-edit', 'pj-add', 'pj-del', 'menu',
  'cancel', 'clarify', 'out-of-scope'
]);
const NOTICE = [
  '*Evaluasi pesan aktif untuk grup ini*',
  'Interaksi yang diarahkan ke bot dapat disampel untuk evaluasi pemahaman asisten kelas.',
  'Data pribadi disamarkan dan sampel otomatis dihapus setelah 7 hari. Tinjauan hanya melalui DM owner bot; tidak ada pembelajaran otomatis.'
].join('\n\n');

async function handleEvaluationCommand(options) {
  const {
    command, group, from, msg, socket, db, isOwner = false, sender,
    senderAliases = [], isAdmin = async () => false, reply
  } = options;
  if (command !== 'evaluasi' && command !== 'salah') return false;
  const payload = String(options.payload || '').trim();
  try {
    if (command === 'salah') {
      if (!payload) {
        await reply('Ketikkan maksud yang benar secara eksplisit, contoh:\n.salah ingin mencari tugas, bukan menambah tugas');
        return true;
      }
      const evaluation = options.evaluation || require('./conversationEvaluation').evaluation;
      const targetGroup = (group && group.endsWith('@g.us')) ? group : (from && from.endsWith('@g.us')) ? from : null;
      if (!targetGroup) {
        await reply('Laporan salah paham hanya berlaku untuk interaksi di dalam grup kelas.');
        return true;
      }
      const result = await evaluation.report(socket, { group: targetGroup, from, sender, senderAliases, msg }, payload);
      if (result?.id) {
        await reply(result.duplicate
          ? `Laporan sudah pernah dicatat sebelumnya (ID: ${plainText(result.id)}).`
          : `Terima kasih! Laporan dicatat (ID: ${plainText(result.id)}) untuk perbaikan respons bot.`);
      } else if (result?.reason && /belum aktif|nonaktif/i.test(result.reason)) {
        await reply('Evaluasi grup ini nonaktif.');
      } else {
        await reply('Laporan belum disimpan. Pastikan kamu membalas pesan bot dari interaksimu dalam 10 menit terakhir.');
      }
      return true;
    }

    const action = (payload.split(/\s+/, 1)[0] || 'status').toLowerCase();
    if (['on', 'off', 'hapus'].includes(action)) {
      if (payload.toLowerCase() !== action) {
        await reply('Gunakan .evaluasi on, .evaluasi off, atau .evaluasi hapus tanpa argumen tambahan.');
        return true;
      }
      // This is the actual admin check, not the academic PJ/access-mode policy.
      if (!isOwner && !await isAdmin()) {
        await reply('Akses ditolak. Hanya admin grup sebenarnya atau owner bot dapat mengatur evaluasi; hak PJ saja tidak cukup.');
        return true;
      }
      if (action === 'on') {
        if (db.getGroupSettings(group).evaluationEnabled === true) {
          await reply('Evaluasi grup ini sudah aktif. Retensi template 7 hari; tidak ada pembelajaran otomatis.');
          return true;
        }
        // Do not quote a private DM or enable anything before the source group receives notice.
        await socket.sendMessage(group, { text: NOTICE }, from === group && msg ? { quoted: msg } : undefined);
        db.setGroupSettings(group, { evaluationEnabled: true });
        await reply('Evaluasi aktif setelah pemberitahuan publik terkirim ke grup sumber. Hanya template interaksi terarah, retensi 7 hari; bukan pembelajaran otomatis.');
      } else {
        if (action === 'off') db.setGroupSettings(group, { evaluationEnabled: false });
        const evaluation = options.evaluation || require('./conversationEvaluation').evaluation;
        await evaluation.clearGroup(group);
        await reply(action === 'off'
          ? 'Evaluasi nonaktif. Sampel grup dan ingatan interaksi sementara telah dihapus.'
          : 'Sampel grup dan ingatan interaksi sementara telah dihapus. Status evaluasi tidak diubah.');
      }
      return true;
    }

    if (action === 'status' && (!payload || payload.toLowerCase() === 'status')) {
      const isDirect = !group || !group.endsWith('@g.us');
      if (isDirect) {
        await reply([
          '*Evaluasi Asisten Kelas*',
          'Evaluasi aktif otomatis di semua grup untuk meningkatkan akurasi respons asisten.',
          'Menu khusus owner:\n• .evaluasi daftar | <ID grup>\n• .evaluasi ekspor | <ID grup>',
          'Jika ada respons yang salah, gunakan:\n.salah <maksud yang benar>'
        ].join('\n\n'));
        return true;
      }
      const enabled = db.getGroupSettings(group).evaluationEnabled !== false;
      await reply([
        '*Evaluasi Asisten Kelas*',
        `Status: ${enabled ? 'aktif' : 'nonaktif'}.`,
        'Fitur evaluasi membantu bot memahami bahasa sehari-hari dengan lebih baik.',
        'Jika bot salah memahami pesanmu, cukup balas dengan:\n.salah <maksud yang benar>'
      ].join('\n\n'));
      return true;
    }

    if (['daftar', 'ekspor', 'label'].includes(action)) {
      if (!isOwner || /@g\.us$/.test(from || '') || from === group) {
        await reply('Akses ditolak. Daftar, ekspor, dan label sampel hanya boleh melalui DM owner bot dengan | <groupId> sebagai kolom terakhir. Sampel tidak ditampilkan di grup.');
        return true;
      }
      const labelMatch = action === 'label' && /^label\s+(\S{1,100})\s*\|\s*([a-z-]+)$/i.exec(payload);
      if (action === 'label' && (!labelMatch || !REVIEW_LABELS.has(labelMatch[2].toLowerCase()))) {
        await reply(`Format: .evaluasi label <id> | <intent> | <groupId>\nIntent tinjauan manusia: ${[...REVIEW_LABELS].join(', ')}. Label tidak mengubah parser.`);
        return true;
      }
      if (action !== 'label' && payload.toLowerCase() !== action) {
        await reply('Gunakan .evaluasi daftar | <groupId> atau .evaluasi ekspor | <groupId> di DM owner.');
        return true;
      }
      const evaluation = options.evaluation || require('./conversationEvaluation').evaluation;
      if (action === 'label') {
        const reviewed = await evaluation.store.review(group, labelMatch[1], labelMatch[2].toLowerCase());
        await reply(reviewed
          ? 'Label tinjauan manusia disimpan. Ini bukan ground truth otomatis dan tidak mengubah parser/regex.'
          : 'Sampel tidak ditemukan atau sudah kedaluwarsa di grup ini.');
      } else {
        const rows = await evaluation.store.exportRows(group);
        const document = {
          description: 'Template evaluasi tersamarkan; label adalah tinjauan manusia, bukan ground truth otomatis. Tidak mengubah parser/regex.',
          retentionDays: 7,
          samples: rows.map((row) => ({ ...row, reviewed: Boolean(row.review) }))
        };
        if (action === 'ekspor') {
          await socket.sendMessage(from, {
            document: Buffer.from(JSON.stringify(document, null, 2), 'utf8'),
            mimetype: 'application/json', fileName: 'evaluasi.json',
            caption: 'Template evaluasi tersamarkan. Status reviewed menandai tinjauan manusia, bukan ground truth otomatis; tidak ada pembelajaran otomatis.'
          }, msg ? { quoted: msg } : undefined);
          await reply('Ekspor template evaluasi dikirim ke DM ini. Label tinjauan manusia tidak mengubah parser.');
        } else {
          const latest = [...rows].sort((a, b) => b.createdAt - a.createdAt).slice(0, 5);
          await reply(rows.length
            ? `*Sampel evaluasi · DM owner*\nMenampilkan ${latest.length} dari ${rows.length} sampel. Label adalah tinjauan manusia; parser tidak berubah.\n\n`
              + latest.map((row) => `ID: ${row.id}\nSinyal: ${row.kind}\nTemplate: ${row.input}\nMaksud pelapor: ${row.expected || '-'}\nLabel tinjauan: ${row.review?.label || 'belum ditinjau'}`).join('\n\n')
              + '\n\nUntuk seluruh template: .evaluasi ekspor | <groupId>'
            : 'Belum ada sampel evaluasi yang belum kedaluwarsa di grup ini.');
        }
      }
      return true;
    }

    await reply('Gunakan .evaluasi untuk melihat info evaluasi, atau .salah <maksud> untuk melaporkan respons yang kurang tepat.');
  } catch {
    // Never forward filesystem errors, record contents, or untrusted service reasons to chat.
    await reply('Perintah evaluasi belum berhasil diproses. Status dapat diperiksa dengan .evaluasi status; hubungi owner untuk pemeriksaan tanpa mengirim isi chat pribadi.');
  }
  return true;
}

module.exports = { handleEvaluationCommand };
