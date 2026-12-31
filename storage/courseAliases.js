const UNSAFE_NAMES = new Set(['__proto__', 'prototype', 'constructor']);
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f|]/;

function courseKey(value) {
  return String(value).trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID');
}

function aliasText(value, label, maximum) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum) {
    throw new Error(`${label} wajib berupa teks sepanjang 1–${maximum} karakter.`);
  }
  if (UNSAFE_TEXT.test(value) || UNSAFE_NAMES.has(courseKey(value))) {
    throw new Error(`${label} berisi teks yang tidak aman.`);
  }
}

function validateCourseAliases(value) {
  if (!Array.isArray(value) || value.length > 200) {
    throw new Error('Daftar alias mata kuliah harus berupa array dengan maksimal 200 alias.');
  }
  const aliases = new Set();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(entry))
      || Object.keys(entry).some((key) => key !== 'alias' && key !== 'matkul')
      || !Object.prototype.hasOwnProperty.call(entry, 'alias')
      || !Object.prototype.hasOwnProperty.call(entry, 'matkul')) {
      throw new Error('Alias mata kuliah harus berupa objek data yang aman.');
    }
    aliasText(entry.alias, 'Alias mata kuliah', 80);
    aliasText(entry.matkul, 'Mata kuliah tujuan alias', 160);
    const alias = courseKey(entry.alias);
    if (alias === courseKey(entry.matkul)) {
      throw new Error('Alias mata kuliah tidak boleh sama dengan mata kuliah tujuannya.');
    }
    if (aliases.has(alias)) throw new Error('Alias mata kuliah duplikat.');
    aliases.add(alias);
  }
  for (const entry of value) {
    if (aliases.has(courseKey(entry.matkul))) {
      throw new Error('Tujuan alias harus berupa nama mata kuliah, bukan alias lain (rantai atau siklus).');
    }
  }
  return value;
}

function resolveCourse(value, aliases = []) {
  const original = String(value).trim();
  const key = courseKey(original);
  const match = aliases.find((entry) => courseKey(entry.alias) === key);
  return match ? match.matkul.trim() : original;
}

module.exports = { resolveCourse, validateCourseAliases };
