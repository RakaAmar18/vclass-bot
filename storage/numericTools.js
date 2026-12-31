const { calculate } = require('./calculator');
const UNITS = new Map();
function unit(names, dimension, factor, offset = 0) { for (const name of names.split(' ')) UNITS.set(name, { dimension, factor, offset }); }
unit('mm milimeter', 'length', .001); unit('cm sentimeter', 'length', .01); unit('m meter', 'length', 1); unit('km kilometer', 'length', 1000);
unit('mg miligram', 'mass', .000001); unit('g gram', 'mass', .001); unit('kg kilogram', 'mass', 1);
unit('s detik sekon', 'time', 1); unit('menit min', 'time', 60); unit('jam hour', 'time', 3600); unit('hari day', 'time', 86400);
unit('ml mililiter', 'volume', .001); unit('l liter', 'volume', 1);
unit('c °c celsius celcius', 'temperature', 1, 273.15); unit('f °f fahrenheit', 'temperature', 5 / 9, 255.3722222222222); unit('k kelvin', 'temperature', 1);
unit('byte b', 'data', 1); unit('kib', 'data', 1024); unit('mib', 'data', 1024 ** 2); unit('gib', 'data', 1024 ** 3);
unit('kilobyte', 'data', 1000); unit('megabyte', 'data', 1000 ** 2); unit('gigabyte', 'data', 1000 ** 3);
const NUMBER = '-?(?:\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?|\\d+(?:[.,]\\d+)?)';
const format = (value) => String(Number(value.toPrecision(12)));
function numeric(value) { const result = calculate(value).value; if (!Number.isFinite(result)) throw new Error('Angka tidak valid.'); return result; }

function parseNumeric(input) {
  if (typeof input !== 'string' || input.length > 1000) return null;
  const text = input.normalize('NFKC').toLowerCase().trim().replace(/[?!]+$/, '').replace(/^(?:(?:tolong|bantu|coba|mohon)\s+)+/, '');
  const conversion = new RegExp(`^(?:(?:ubah|konversi(?:kan)?|berapa)\\s+)?(${NUMBER})\\s*([a-z°]+)\\s+(?:ke|jadi|dalam|berapa|itu berapa)\\s+([a-z°]+)$`).exec(text);
  if (conversion) return { type: 'convert', value: conversion[1], from: conversion[2], to: conversion[3] };
  const mean = /^(?:hitung\s+)?rata[- ]rata(?:\s+dari)?\s+(.+)$/.exec(text);
  if (mean) return { type: 'mean', values: mean[1] };
  const weighted = /^(?:hitung\s+)?nilai\s+(?:berbobot|akhir\s+berbobot)\s*:?[ ]*(.+)$/.exec(text);
  if (weighted) return { type: 'weighted', values: weighted[1] };
  const change = new RegExp(`^(?:berapa\\s+)?(?:persen(?:tase)?(?:\\s+perubahan)?|perubahan\\s+persen)\\s+dari\\s+(${NUMBER})\\s+ke\\s+(${NUMBER})$`).exec(text)
    || new RegExp(`^(?:naik|turun|berubah)\\s+dari\\s+(${NUMBER})\\s+ke\\s+(${NUMBER})(?:\\s+berapa\\s+persen)?$`).exec(text);
  if (change) return { type: 'change', before: change[1], after: change[2] };
  const relative = new RegExp(`^(?:hitung\\s+)?(naik|turun|tambah(?:kan)?|kurangi)\\s+(${NUMBER})\\s*(?:%|persen)\\s+dari\\s+(${NUMBER})$`).exec(text);
  if (relative) return { type: 'relative', direction: relative[1], percent: relative[2], base: relative[3] };
  return null;
}

function answerNumeric(intent) {
  try {
    let value, detail;
    if (intent.type === 'convert') {
      const a = UNITS.get(intent.from), b = UNITS.get(intent.to), input = numeric(intent.value);
      if (!a || !b || a.dimension !== b.dimension) throw new Error('Satuan belum didukung atau berbeda dimensi. Contoh: 2,5 km ke meter; 30 celsius ke fahrenheit.');
      const base = input * a.factor + a.offset;
      if (a.dimension === 'temperature' && base < -1e-9) throw new Error('Suhu di bawah nol mutlak tidak valid.');
      value = (base - b.offset) / b.factor; detail = `${intent.value} ${intent.from} = ${format(value)} ${intent.to}`;
    } else if (intent.type === 'mean') {
      const inputs = intent.values.split(/[;\s]+/).filter(Boolean);
      if (inputs.length < 2 || inputs.length > 100) throw new Error('Pisahkan 2 sampai 100 angka dengan spasi atau titik koma. Koma adalah desimal. Contoh: rata-rata 80;90;100.');
      const values = inputs.map(numeric); value = values.reduce((a, b) => a + b, 0) / values.length;
      detail = `Rata-rata ${values.length} nilai = ${format(value)}`;
    } else if (intent.type === 'weighted') {
      const inputs = intent.values.split(';').map((s) => s.trim());
      if (inputs.length < 2 || inputs.length > 50) throw new Error('Gunakan nilai berbobot 80@30%;90@70%. Pisahkan komponen dengan titik koma.');
      const pairs = inputs.map((s) => {
        const match = new RegExp(`^(${NUMBER})\\s*(?:@|bobot)\\s*(${NUMBER})\\s*%?$`).exec(s);
        if (!match) throw new Error('Format nilai berbobot: 80@30%;90@70%.');
        const score = numeric(match[1]), weight = numeric(match[2]);
        if (weight < 0 || weight > 100) throw new Error('Bobot harus 0 sampai 100 persen.');
        return { score, weight };
      });
      const total = pairs.reduce((n, p) => n + p.weight, 0);
      if (Math.abs(total - 100) > 1e-8) throw new Error(`Total bobot ${format(total)}%, bukan 100%. Bobot tidak dinormalisasi otomatis.`);
      value = pairs.reduce((n, p) => n + p.score * p.weight / 100, 0); detail = `Nilai berbobot = ${format(value)} · total bobot 100%`;
    } else if (intent.type === 'change') {
      const before = numeric(intent.before), after = numeric(intent.after);
      if (before <= 0) throw new Error('Persentase perubahan membutuhkan nilai awal positif. Nilai awal nol/negatif perlu penjelasan lain.');
      value = (after - before) / before * 100; detail = `Perubahan dari ${intent.before} ke ${intent.after}: ${format(value)}%`;
    } else if (intent.type === 'relative') {
      const base = numeric(intent.base), percent = numeric(intent.percent), down = ['turun', 'kurangi'].includes(intent.direction);
      if (base < 0 || percent < 0 || down && percent > 100) throw new Error('Gunakan nilai dasar/persen nonnegatif; pengurangan maksimal 100%.');
      value = base * (1 + (down ? -1 : 1) * percent / 100); detail = `${intent.direction} ${intent.percent}% dari ${intent.base}: ${format(value)}`;
    } else throw new Error('Perhitungan belum didukung.');
    if (!Number.isFinite(value) || Math.abs(value) > 1e15) throw new Error('Hasil melebihi batas perhitungan.');
    // Percentages and quantities are not a dimensionless calculator result.
    return { text: detail, value, type: intent.type };
  } catch (error) { return { text: error.message, error: true }; }
}

module.exports = { parseNumeric, answerNumeric };
