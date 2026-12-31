const { parseCorrection, parseWrite, resolveDeadline } = require('./naturalLanguage');
const { DAY_NAMES_ID } = require('./academicTime');

const FIELD_PATTERN = '(?:nama\\s+tugas|namanya|judul(?:nya)?(?:\\s+tugas)?|matkul(?:nya)?|mata\\s+kuliah(?:nya)?|deadline(?:nya)?|tenggat(?:nya)?|batas\\s+(?:akhir|pengumpulan)|tanggal(?:nya)?|jam(?:nya)?|link(?:nya)?(?:\\s+pengumpulan)?|tautan(?:\\s+pengumpulan)?|pengumpulan(?:nya)?|catatan(?:nya)?|keterangan(?:nya)?)';
const ANSWER_FIELD_PATTERN = FIELD_PATTERN.replace('(?:\\s+tugas)?', '');
const ID_PATTERN = /\bT\s*[-#]?\s*([1-9]\d*)\b/gi;
const UNSAFE = /[|\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
const SINGLE_FIELD = 'Sebut satu kolom saja: judul, matkul, deadline, link, atau catatan.';

function canonicalField(marker) {
  if (/^(?:nama|judul)/i.test(marker)) return 'judul';
  if (/^(?:matkul|mata)/i.test(marker)) return 'matkul';
  if (/^(?:deadline|tenggat|batas|tanggal|jam)/i.test(marker)) return 'deadline';
  if (/^(?:link|tautan|pengumpulan)/i.test(marker)) return 'link';
  return 'catatan';
}

function cleanValue(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim();
}

function valueErrors(field, value) {
  if (value.length > 2000) return ['Nilai baru maksimal 2000 karakter.'];
  if (UNSAFE.test(value)) return ['Jangan gunakan pemisah | atau karakter kontrol dalam nilai baru.'];
  if (!['judul', 'catatan'].includes(field) && value.includes('\n')) return ['Baris baru hanya boleh digunakan untuk judul atau catatan.'];
  return [];
}

function deadlineState(value, reference) {
  const { data, errors } = parseWrite('task-add', 'deadline ' + value, {}, reference);
  return { data, errors };
}

function deadlinePhrase(data) {
  const date = data.date || (data.weekday !== undefined && data.weekday !== null ? DAY_NAMES_ID[data.weekday] : '');
  return [date, data.time ? 'jam ' + data.time : ''].filter(Boolean).join(' ');
}

function combineDeadline(value, previous, reference) {
  const incoming = deadlineState(value, reference);
  if (incoming.errors.length || !previous) return value;
  const old = deadlineState(previous, reference);
  const data = old.errors.length ? {} : { ...old.data };
  for (const key of ['date', 'weekday', 'time', 'deadlineReference']) {
    if (Object.hasOwn(incoming.data, key)) data[key] = incoming.data[key];
  }
  return deadlinePhrase(data) || value;
}

// The replacement starts at the first separator. Everything after it is a
// literal value, not another instruction (including IDs and field names).
function separator(text) {
  return /\b(?:menjadi|jadi|ke)\b[ \t]*|[:=][ \t]*/i.exec(text);
}

function missingErrors(result) {
  if (!result.id) result.errors.push('Sebut ID tugas yang ingin diedit, misalnya T4.');
  if (!result.field) result.errors.push(SINGLE_FIELD);
  else if (!result.value) result.errors.push('Sebut nilai baru untuk ' + result.field + '.');
  return result;
}

function parseTaskEdit(text, previous = {}, reference = Date.now()) {
  const original = String(text ?? '').replace(/\r\n?/g, '\n');
  let body = original.trim().replace(/^@vclass(?:\s+bot)?\s+/i, '').replace(/^(?:@\S+[ \t]+)+/, '');
  const active = Boolean(previous.id || previous.field || previous.value || previous.source);
  body = body.replace(/^(?:eh|oh|maaf|ralat|koreksi)(?:\s*[,;:]\s*|\s+)/i, '');
  if (active && previous.field === 'deadline' && /^bukan\b/i.test(body)) {
    const correction = parseCorrection(body);
    if (correction) body = correction.text;
  }
  const command = /^(?:(?:tolong|mohon|bantu)\s+)*(?:edit|ubah|ganti)(?:\s+|$)/i.exec(body);
  const fieldAnswer = active && new RegExp('^(' + ANSWER_FIELD_PATTERN + ')(?=\\s|[:=]|$)', 'i').exec(body);
  const idAnswer = active && !previous.id && /^T\s*[-#]?\s*([1-9]\d*)$/i.exec(body);
  const deadlineAnswer = active && previous.field === 'deadline'
    && /^(?:hari\s+ini|besok|bsk|bsok|besuk|lusa|senin|selasa|rabu|kamis|jumat|sabtu|minggu|\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{4}|jam\b|pukul\b|\d{1,2}[.:]\d{2})/i.test(body);
  if (!command && !fieldAnswer && !idAnswer && !deadlineAnswer) return null;

  const result = { errors: [] };
  if (previous.id) result.id = previous.id;
  if (idAnswer) {
    result.id = 'T' + idAnswer[1];
    if (previous.field) result.field = previous.field;
    if (previous.value !== undefined) result.value = previous.value;
    return missingErrors(result);
  }

  const rest = command ? body.slice(command[0].length) : body;
  let split = separator(rest);
  if (fieldAnswer && !command) {
    const tail = rest.slice(fieldAnswer[0].length);
    const multipleFields = new RegExp('^\\s+(?:dan|serta)\\s+' + FIELD_PATTERN + '\\b', 'i').test(tail);
    if (!multipleFields && !/^\s*(?:T\s*[-#]?\s*[1-9]\d*\s+)?(?:menjadi\b|jadi\b|ke\b|[:=])/i.test(tail)) split = null;
  }
  let header = split ? rest.slice(0, split.index).trim() : rest.trim();
  let value = split ? cleanValue(rest.slice(split.index + split[0].length)) : undefined;

  if (deadlineAnswer && !fieldAnswer && !command) {
    result.field = 'deadline';
    value = cleanValue(rest);
    header = '';
  } else if (fieldAnswer && !command) {
    result.field = canonicalField(fieldAnswer[1]);
    if (!split) {
      value = cleanValue(rest.slice(fieldAnswer[0].length));
      header = fieldAnswer[1];
    }
  }
  // Only inspect the instruction header; title/note bodies remain opaque.
  if (/[?]/.test(header) || /\b(?:cara|bagaimana|gimana|format|panduan|jangan|jgn|tidak|bukan|gausah|gakusah|janganlah|atau)\b/i.test(header)) return null;

  const ids = [...header.matchAll(ID_PATTERN)];
  if (ids.length === 1) result.id = 'T' + ids[0][1];
  const markers = [...header.matchAll(new RegExp('\\b(' + FIELD_PATTERN + ')\\b', 'gi'))];
  if (markers.length === 1) result.field = canonicalField(markers[0][1]);
  if (ids.length > 1) result.errors.push('Edit hanya satu ID tugas per permintaan.');
  if (markers.length > 1) {
    delete result.field;
    result.errors.push(SINGLE_FIELD);
  }
  const unknown = header.replace(ID_PATTERN, '').replace(new RegExp('\\b' + FIELD_PATTERN + '\\b', 'gi'), '')
    .replace(/\b(?:tugas(?:nya)?|kolom|bagian|untuk|pada|yang|dan)\b/gi, '').replace(/[\s,;]+/g, '');
  if (unknown) {
    delete result.field;
    result.errors.push('Kolom belum dikenali. ' + SINGLE_FIELD);
  }
  if (command && !ids.length && !markers.length && !/\btugas(?:nya)?\b/i.test(header) && !active) return null;

  if (original.length > 2000) result.errors.push('Pesan edit maksimal 2000 karakter.');
  if (UNSAFE.test(original)) result.errors.push('Jangan gunakan pemisah | atau karakter kontrol dalam chat edit.');
  if (value !== undefined && result.field) {
    const errors = valueErrors(result.field, value);
    result.errors.push(...errors);
    if (!errors.length && !UNSAFE.test(original) && original.length <= 2000) {
      const marker = markers[0]?.[1] || fieldAnswer?.[1] || '';
      if (result.field === 'deadline' && /^jam/i.test(marker) && !/^(?:jam|pukul)\b/i.test(value)) value = 'jam ' + value;
      const sameTask = !ids.length || result.id === previous.id;
      result.value = result.field === 'deadline' && previous.field === 'deadline' && sameTask
        ? combineDeadline(value, previous.value, reference) : value;
    }
  }
  if (ids.length > 1) { delete result.id; delete result.value; }
  return missingErrors(result);
}

function normalizeTaskEditValue(field, value, source, reference = Date.now()) {
  const clean = cleanValue(value), errors = valueErrors(field, clean);
  if (errors.length) return { errors };
  if (!clean) return { errors: ['Sebut nilai baru untuk ' + field + '.'] };
  if (!['judul', 'matkul', 'deadline', 'link', 'catatan'].includes(field)) return { errors: [SINGLE_FIELD] };
  if (field === 'link') {
    if (/^[^\s@<>,:;/?#]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(clean)) return { value: 'mailto:' + clean, errors: [] };
    if (clean !== '-' && !/^(?:https?:\/\/|mailto:)/i.test(clean)) {
      return { errors: ['Link harus URL http/https atau email. Untuk pengumpulan fisik, gunakan panduan .tugas-edit dan pilih catatan secara eksplisit.'] };
    }
  }
  if (field !== 'deadline') return { value: clean, errors: [] };
  if (clean === '-') {
    return source?.type === 'harian' ? { value: '-', errors: [] }
      : { errors: ['Deadline reguler harus memiliki tanggal dan jam yang pasti.'] };
  }
  const parsed = deadlineState(clean, reference);
  if (parsed.errors.length) return { errors: parsed.errors };
  let resolved;
  try { resolved = resolveDeadline(parsed.data, reference); }
  catch { return { errors: ['Tanggal atau jam deadline tidak valid.'] }; }
  if (resolved) return { value: resolved + ' WIB', errors: [] };
  const missing = parsed.data.date || (parsed.data.weekday !== undefined && parsed.data.weekday !== null) ? 'time' : 'date';
  return { errors: [missing === 'time' ? 'Sebut jam deadline yang pasti dalam WIB.' : 'Sebut tanggal deadline yang pasti.'], missing };
}

module.exports = { parseTaskEdit, normalizeTaskEditValue };
