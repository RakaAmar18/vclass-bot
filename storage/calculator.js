const MAX_LENGTH = 240;

function calculate(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > MAX_LENGTH) throw new Error('Ekspresi tidak valid atau terlalu panjang (maksimal 240 karakter).');
  let expression = input.normalize('NFKC').toLowerCase().trim()
    .replace(/\b(\d+(?:[.,]\d+)?)\s*(ribu|rb|juta|jt)\b/g, (_, n, unit) => `(${n}*${/^(ribu|rb)$/.test(unit) ? 1000 : 1000000})`)
    .replace(/\b(?:dikali|kali)\b|[×x]/g, '*').replace(/\b(?:dibagi|bagi)\b|÷/g, '/')
    .replace(/\b(?:ditambah|tambah|plus)\b/g, '+').replace(/\b(?:dikurangi|kurang|minus)\b/g, '-')
    .replace(/\b(?:pangkat)\b/g, '^').replace(/\*\*/g, '^')
    .replace(/\bpersen\b/g, '%').replace(/\bdari\b/g, '*')
    .replace(/\b\d{1,3}(?:\.\d{3})+\b/g, (n) => n.replace(/\./g, '')).replace(/,/g, '.');
  if (/[^\de.\s+*/^%()\-]/.test(expression)) throw new Error('Gunakan angka dan operator + - * / ^ %, atau kata tambah, kurang, kali, bagi, persen dari.');
  const tokens = expression.match(/(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?|[+*/^%()\-]/g) || [];
  if (tokens.length > 96 || tokens.join('') !== expression.replace(/\s/g, '')) throw new Error('Angka atau susunan operator tidak valid.');
  let index = 0;
  function finite(value) {
    if (!Number.isFinite(value) || Math.abs(value) > 1e15) throw new Error('Hasil tidak valid atau melebihi batas 10^15. Pembagian nol tidak diizinkan.');
    return value;
  }
  function parse(min = 0, depth = 0) {
    if (depth > 32) throw new Error('Susunan kurung atau pangkat terlalu dalam.');
    const token = tokens[index++];
    let value;
    if (token === '+' || token === '-') value = (token === '-' ? -1 : 1) * parse(30, depth + 1);
    else if (token === '(') {
      value = parse(0, depth + 1);
      if (tokens[index++] !== ')') throw new Error('Kurung belum berpasangan.');
    } else if (token && /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/.test(token)) value = finite(Number(token));
    else throw new Error('Angka atau kurung pembuka diperlukan.');
    while (index < tokens.length) {
      const op = tokens[index];
      const power = op === '%' ? 40 : op === '^' ? 30 : ['*', '/'].includes(op) ? 20 : ['+', '-'].includes(op) ? 10 : -1;
      if (power < min) break;
      index++;
      if (op === '%') { value /= 100; continue; }
      const right = parse(op === '^' ? power : power + 1, depth + 1);
      if (op === '/' && right === 0) throw new Error('Pembagian nol tidak valid.');
      if (op === '^' && Math.abs(right) > 1000) throw new Error('Pangkat terlalu besar.');
      value = finite(op === '+' ? value + right : op === '-' ? value - right : op === '*' ? value * right : op === '/' ? value / right : value ** right);
    }
    return finite(value);
  }
  const value = parse();
  if (index !== tokens.length) throw new Error('Susunan angka atau kurung tidak valid; tulis operator secara eksplisit.');
  return { expression: expression.replace(/\s+/g, ' ').trim(), value, text: String(Number(value.toPrecision(12))) };
}

module.exports = { calculate };
