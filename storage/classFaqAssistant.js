const database = require('../database/dbManager');
const { answerFaq } = require('./botFaq');
const { questionKey, requireFaqQuestion } = require('./classFaqPolicy');
const { plainText } = require('./chatPresentation');
const clean = (text) => plainText(text).replace(/[*_~`]/g, ' ').replace(/\s+/g, ' ').trim();
const HELP = '*FAQ kelas*\n\n.faq daftar [halaman]\n.faq lihat F1\n.faq tanya <pertanyaan>\n\nAdmin/owner:\n.faq tambah <pertanyaan> | <jawaban>\n.faq ubah F1 | <pertanyaan> | <jawaban>\n.faq alias F1 | <variasi pertanyaan>\n.faq hapus F1\n\nJawaban berasal dari pengurus grup ini. FAQ tidak mengganti identitas bot, izin, atau data tugas/jadwal/PJ aktual.';

function createClassFaqAssistant({ db = database } = {}) {
  function lookup(group, text) {
    let key;
    try { key = requireFaqQuestion(text); } catch { return null; }
    if (answerFaq(text)) return null;
    const entry = db.getClassFaq(group).find((row) => [row.question, ...row.aliases].some((q) => questionKey(q) === key));
    return entry ? { text: `*FAQ kelas · ${entry.id}*\n${clean(entry.question)}\n\n${entry.answer}\n\nDisusun pengurus grup ini.`, context: { topic: 'class-faq', id: entry.id } } : null;
  }
  async function command(ctx, payload) {
    if (!/^\d+(?:-\d+)?@g\.us$/.test(ctx.from)) return { text: 'FAQ dikelola/dibaca di grup kelas yang dimaksud, bukan memakai grup lain sebagai pilihan diam-diam.' };
    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(String(payload || '').trim());
    const action = (match?.[1] || 'bantuan').toLowerCase(), value = (match?.[2] || '').trim();
    try {
      if (['tambah', 'ubah', 'alias', 'hapus'].includes(action)) {
        if (!ctx.isOwner && (!ctx.isGroupAdmin || !await ctx.isGroupAdmin(ctx.from, ctx.senderAliases || [ctx.sender]))) return { text: 'Hanya admin grup/owner yang boleh mengubah FAQ kelas.' };
        const parts = value.split('|').map((s) => s.trim());
        if (action === 'hapus') {
          if (!/^F[1-9]\d*$/i.test(value)) throw new Error('Gunakan .faq hapus F1.');
          return { text: db.deleteClassFaq(ctx.from, value.toUpperCase()) ? 'FAQ dihapus dari grup ini.' : 'FAQ tidak ditemukan di grup ini.' };
        }
        let entry;
        if (action === 'alias') {
          if (parts.length !== 2 || !/^F[1-9]\d*$/i.test(parts[0])) throw new Error('Format: .faq alias F1 | variasi pertanyaan');
          if (answerFaq(parts[1])) throw new Error('Pertanyaan sistem tidak boleh diganti FAQ kelas.');
          entry = db.saveClassFaq(ctx.from, { id: parts[0].toUpperCase(), alias: parts[1] });
        } else {
          const expected = action === 'tambah' ? 2 : 3;
          if (parts.length !== expected || parts.some((s) => !s)) throw new Error(action === 'tambah' ? 'Format: .faq tambah pertanyaan | jawaban' : 'Format: .faq ubah F1 | pertanyaan | jawaban');
          const [id, question, answer] = action === 'tambah' ? [undefined, ...parts] : parts;
          if (id && !/^F[1-9]\d*$/i.test(id)) throw new Error('ID FAQ berformat F1.');
          if (answerFaq(question)) throw new Error('Pertanyaan sistem tidak boleh diganti FAQ kelas.');
          entry = db.saveClassFaq(ctx.from, { id: id?.toUpperCase(), question, answer });
        }
        return { text: `FAQ ${entry.id} disimpan untuk grup ini. Anggota dapat bertanya dengan pertanyaan tersebut atau alias yang terdaftar.` };
      }
      if (action === 'daftar' || action === 'list') {
        const entries = db.getClassFaq(ctx.from); const page = value ? Number(value) : 1;
        if (!Number.isInteger(page) || page < 1 || page > Math.max(1, Math.ceil(entries.length / 10))) throw new Error('Halaman FAQ tidak tersedia. Mulai dengan .faq daftar.');
        return { text: '*FAQ kelas*\n\n' + (entries.slice((page - 1) * 10, page * 10).map((entry) => `${entry.id} · ${clean(entry.question)}`).join('\n') || 'Belum ada FAQ yang ditambahkan pengurus.')
          + `\n\nHalaman ${page}/${Math.max(1, Math.ceil(entries.length / 10))} · rincian: .faq lihat F1` };
      }
      if (action === 'lihat' || /^f[1-9]\d*$/.test(action)) {
        const id = (action === 'lihat' ? value : action).toUpperCase();
        const entry = db.getClassFaq(ctx.from).find((row) => row.id === id);
        return { text: entry ? `*FAQ kelas · ${entry.id}*\n${clean(entry.question)}\n\n${entry.answer}\n\nDisusun pengurus grup ini.` : 'FAQ tidak ditemukan di grup ini.' };
      }
      if (action === 'tanya') return lookup(ctx.from, value) || { text: 'Belum ada FAQ yang cocok di grup ini. Coba .faq daftar; aku tidak mengambil jawaban terdekat secara asal.' };
      return { text: HELP };
    } catch (error) {
      const message = String(error.message || '');
      return { text: /^(?:FAQ|Pertanyaan|Jawaban FAQ|Penyimpanan FAQ|Format|Gunakan|ID FAQ|Halaman)/.test(message) ? message : 'FAQ belum dapat diproses. Data lama tidak direset; minta owner memeriksa penyimpanan.' };
    }
  }
  return { lookup, command };
}

module.exports = { createClassFaqAssistant };
