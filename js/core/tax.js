import { mulDec, parseDec, divRound } from './money.js';

// A quantity or rate that is blank or half-typed (".", "-") counts as zero rather than breaking the screen.
export const safeDec = (v) => (parseDec(v) ? String(v).trim() : '0'); // parseDec itself understands "1,5" and "1,234.5"

// Tax rates hold `rate` as a percent string, e.g. "7.5".
// taxMode: 'exclusive' (tax added on top), 'inclusive' (tax inside price), 'none'.

export function lineEntered(line) {
  return line.amount ?? mulDec(line.unitPrice || 0, safeDec(line.qty));
}

export function lineAmounts(line, taxMode, taxRates) {
  const entered = lineEntered(line);
  const tr = taxMode === 'none' ? null : taxRates.find((t) => t.id === line.taxRateId);
  const p = tr && parseDec(tr.rate);
  if (!p || p.n === 0n) return { net: entered, tax: 0 };
  if (taxMode === 'inclusive') {
    const hundred = 100n * 10n ** BigInt(p.s);
    const tax = Number(divRound(BigInt(entered) * p.n, hundred + p.n));
    return { net: entered - tax, tax };
  }
  return { net: entered, tax: mulDec(entered, tr.rate, -2) };
}

export function docTotals(doc, taxRates) {
  const lines = (doc.lines || []).map((l) => lineAmounts(l, doc.taxMode || 'exclusive', taxRates));
  const net = lines.reduce((s, l) => s + l.net, 0);
  const tax = lines.reduce((s, l) => s + l.tax, 0);
  return { lines, net, tax, total: net + tax };
}
