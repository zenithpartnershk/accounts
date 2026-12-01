// Money is integer minor units (cents). Rates and quantities are decimal strings.
// All rounding is half away from zero, done in BigInt so no float error.

const decCache = new Map();

export function decimals(currency) {
  if (!decCache.has(currency)) {
    let d = 2;
    try {
      d = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
    } catch { /* unknown code: assume 2 */ }
    decCache.set(currency, d);
  }
  return decCache.get(currency);
}

// "12.5" -> { n: 125n, s: 1 }  (value = n / 10^s). Returns null if not a number.
export function parseDec(str) {
  const t = String(str ?? '').trim().replace(/,/g, '');
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) return null;
  const frac = m[3] ?? '';
  const n = BigInt((m[2] || '0') + frac);
  return { n: m[1] === '-' ? -n : n, s: frac.length };
}

export function divRound(num, den) {
  if (den < 0n) { num = -num; den = -den; }
  const neg = num < 0n;
  if (neg) num = -num;
  const q = (num + den / 2n) / den;
  return neg ? -q : q;
}

// amount * dec * 10^shift, rounded to an integer.
export function mulDec(amount, dec, shift = 0) {
  const p = parseDec(dec);
  if (!p) throw new Error(`Not a number: ${dec}`);
  const num = BigInt(amount) * p.n;
  const exp = shift - p.s;
  if (exp >= 0) return Number(num * 10n ** BigInt(exp));
  return Number(divRound(num, 10n ** BigInt(-exp)));
}

// rate = units of `to` per 1 unit of `from`.
export function convert(amount, from, to, rate) {
  if (from === to) return amount;
  return mulDec(amount, rate, decimals(to) - decimals(from));
}

// Implied rate (units of `to` per 1 `from`) as a decimal string.
export function impliedRate(fromAmount, from, toAmount, to, dp = 6) {
  if (!fromAmount) return '1';
  const shift = dp + decimals(from) - decimals(to);
  let num = BigInt(toAmount), den = BigInt(fromAmount);
  if (shift >= 0) num *= 10n ** BigInt(shift); else den *= 10n ** BigInt(-shift);
  return scaled(divRound(num, den), dp);
}

function scaled(n, dp) {
  const neg = n < 0n;
  let s = (neg ? -n : n).toString().padStart(dp + 1, '0');
  if (dp) s = s.slice(0, -dp) + '.' + s.slice(-dp);
  return (neg ? '-' : '') + s;
}

// "1,234.56" or "(1,234.56)" -> 123456. Returns null if not a number.
export function parseAmount(str, currency) {
  let t = String(str ?? '').trim();
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  t = t.replace(/[^\d.,+-]/g, '');
  // Decimal comma ("1.234,56", "12,50"): the last separator is the decimal point when
  // both kinds are present, or when a lone comma is followed by one or two digits.
  const lastDot = t.lastIndexOf('.'), lastComma = t.lastIndexOf(',');
  if (lastComma > lastDot && (lastDot >= 0 || (/^[+-]?\d+,\d{1,2}$/.test(t)))) t = t.replace(/\./g, '').replace(',', '.');
  const p = parseDec(t);
  if (!p) return null;
  const d = decimals(currency);
  const v = p.s <= d ? p.n * 10n ** BigInt(d - p.s) : divRound(p.n, 10n ** BigInt(p.s - d));
  return Number(neg ? -v : v);
}

// 123456 -> "1234.56" (plain, for inputs)
export function toPlain(minor, currency) {
  return scaled(BigInt(minor), decimals(currency));
}

// 123456 -> "1,234.56"; negatives as "(1,234.56)" when parens is set.
export function formatAmount(minor, currency, { parens = false } = {}) {
  const neg = minor < 0;
  const [int, frac] = toPlain(Math.abs(minor), currency).split('.');
  const body = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? '.' + frac : '');
  if (!neg) return body;
  return parens ? `(${body})` : `-${body}`;
}
