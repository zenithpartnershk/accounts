import { parseAmount } from './money.js';

// RFC 4180 style parser: quoted fields, doubled quotes, CRLF or LF.
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  text = text.replace(/^﻿/, '');
  const delim = (text.split('\n', 1)[0].match(/;/g) || []).length > (text.split('\n', 1)[0].match(/,/g) || []).length ? ';'
    : text.split('\n', 1)[0].includes('\t') && !text.split('\n', 1)[0].includes(',') ? '\t' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

export function toCsv(rows) {
  return rows.map((r) => r.map((v) => {
    let s = String(v ?? '');
    // A cell that a spreadsheet would run as a formula is made plain text. Plain numbers are left alone.
    if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d.,]+$/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// format: 'DMY' | 'MDY' | 'YMD'. Month names are understood in any position.
export function parseDate(str, format = 'DMY') {
  const tok = String(str ?? '').match(/[A-Za-z]+|\d+/g);
  if (!tok || tok.length < 3) return null;
  let y, m, d;
  const mi = tok.slice(0, 3).findIndex((t) => /[A-Za-z]/.test(t));
  if (mi >= 0) {
    m = MONTHS.indexOf(tok[mi].slice(0, 3).toLowerCase()) + 1;
    const rest = tok.slice(0, 3).filter((_, i) => i !== mi).map(Number);
    [d, y] = tok[0].length === 4 ? [rest[1], rest[0]] : rest;
  } else {
    const n = tok.slice(0, 3).map(Number);
    if (format === 'YMD' || tok[0].length === 4) [y, m, d] = n;
    else if (format === 'MDY') [m, d, y] = n;
    else [d, m, y] = n;
  }
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (!m || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

// Best guess at which column is which, from header names.
export function guessMapping(rows) {
  const head = (rows[0] || []).map((h) => h.trim().toLowerCase());
  const hasHeader = head.some((h) => /date|amount|desc|debit|credit|narrat|detail/.test(h));
  const find = (re) => { const i = head.findIndex((h) => re.test(h)); return i >= 0 ? i : null; };
  const m = { hasHeader, dateFormat: 'DMY', date: 0, description: [], reference: null, amount: null, debit: null, credit: null, flip: false };
  if (!hasHeader) { m.description = [1]; m.amount = 2; return m; }
  m.date = find(/date/) ?? 0;
  m.amount = find(/^amount|amount$|^value$/);
  m.debit = find(/debit|withdraw|money out|paid out/);
  m.credit = find(/credit|deposit|money in|paid in/);
  if (m.debit !== null && m.credit !== null) m.amount = null;
  else { m.debit = null; m.credit = null; }
  m.reference = find(/^ref|reference|cheque|check no/);
  m.description = head.map((h, i) => (/desc|narrat|detail|payee|memo|particular/.test(h) ? i : -1)).filter((i) => i >= 0);
  const sample = rows.slice(1, 30).map((r) => r[m.date] || '');
  if (sample.some((s) => /^\d{4}\D/.test(s.trim()))) m.dateFormat = 'YMD';
  else if (sample.some((s) => { const t = s.match(/\d+/g); return t && +t[1] > 12; })) m.dateFormat = 'MDY';
  return m;
}

// -> { lines: [{ date, amount, description, reference }], errors: [rowNumber] }
// amount: money in is positive, money out negative.
export function rowsToLines(rows, mapping, currency) {
  const lines = [], errors = [];
  // One convention per file: if any amount is plainly comma-decimal ("1.234,56", "12,50"), read them all that way,
  // so "-1.000" beside them is a thousand and not one.
  const cols = [mapping.amount, mapping.debit, mapping.credit].filter((c) => c !== null && c !== undefined);
  const cells = rows.slice(mapping.hasHeader ? 1 : 0).flatMap((r) => cols.map((c) => String(r[c] ?? '').replace(/[^\d.,]/g, '')));
  const euro = cells.some((v) => /\d\.\d{3},\d/.test(v) || /^\d+,\d{1,2}$/.test(v)) && !cells.some((v) => /\d,\d{3}\.\d/.test(v) || /^\d+\.\d{1,2}$/.test(v));
  const opt = euro ? { decimalComma: true } : {};
  rows.slice(mapping.hasHeader ? 1 : 0).forEach((r, i) => {
    const date = parseDate(r[mapping.date], mapping.dateFormat);
    let amount = null;
    if (mapping.amount !== null) amount = parseAmount(r[mapping.amount], currency, opt);
    else {
      const out = parseAmount(r[mapping.debit], currency, opt), inn = parseAmount(r[mapping.credit], currency, opt);
      if (out !== null || inn !== null) amount = Math.abs(inn || 0) - Math.abs(out || 0);
    }
    if (!date || amount === null) { errors.push(i + (mapping.hasHeader ? 2 : 1)); return; }
    if (mapping.flip) amount = -amount;
    lines.push({
      date, amount,
      description: mapping.description.map((c) => (r[c] || '').trim()).filter(Boolean).join(' '),
      reference: mapping.reference !== null ? (r[mapping.reference] || '').trim() : '',
    });
  });
  return { lines, errors };
}

// ---- Wise statements ----
// Wise's balance statement CSV: one file per currency balance, newest row first, fees on their own rows
// (ID "FEE-..."), moves between your own balances as "BALANCE-..." rows.

const WISE_COLS = ['TransferWise ID', 'Date', 'Amount', 'Currency', 'Description', 'Total fees'];
const wiseHead = (rows) => (rows[0] || []).map((h) => String(h).trim());
export const detectWise = (rows) => { const h = wiseHead(rows); return WISE_COLS.every((c) => h.includes(c)); };

// -> { lines: [{ date, amount, description, reference, externalId }], errors, fees, other: { count, currencies }, closing: { date, amount } | null }
// Lines come back oldest first. Rows in a currency other than the account's are left out and counted in `other`.
export function wiseToLines(rows, currency) {
  const h = wiseHead(rows);
  const col = (name) => h.indexOf(name);
  const get = (r, name) => (col(name) >= 0 ? String(r[col(name)] ?? '').trim() : '');
  const out = [], errors = [], currencies = new Set();
  let fees = 0, otherCount = 0;
  rows.slice(1).forEach((r, i) => {
    if (r.every((c) => !String(c ?? '').trim())) return;
    const id = get(r, 'TransferWise ID');
    const date = parseDate(get(r, 'Date'), 'DMY');
    const cur = get(r, 'Currency').toUpperCase();
    const amount = parseAmount(get(r, 'Amount'), cur || currency);
    if (!id || !date || amount === null) { errors.push(i + 2); return; }
    if (cur !== currency) { otherCount++; currencies.add(cur); return; }
    const who = get(r, 'Payer Name') || get(r, 'Payee Name') || get(r, 'Merchant');
    const to = get(r, 'Exchange To'), toAmount = get(r, 'Exchange To Amount'), rate = get(r, 'Exchange Rate');
    let description;
    if (/^FEE-/i.test(id)) { description = `Wise fee for ${id.replace(/^FEE-/i, '')}`; fees++; }
    else if (/^BALANCE-/i.test(id) || !who) description = `Wise: ${get(r, 'Description') || id}`;
    else description = who + (to && to !== cur && toAmount ? ` (${toAmount} ${to} at ${rate})` : '');
    out.push({ when: get(r, 'Date Time') ? get(r, 'Date Time').replace(/^(\d\d)-(\d\d)-(\d{4})/, '$3-$2-$1') : date, order: i,
      balance: parseAmount(get(r, 'Running Balance'), cur),
      line: { date, amount, description, reference: get(r, 'Payment Reference'), externalId: id } });
  });
  // Oldest first; rows with the same time keep the file's order reversed (the file is newest first).
  out.sort((a, b) => (a.when < b.when ? -1 : a.when > b.when ? 1 : b.order - a.order));
  const last = out.at(-1);
  return { lines: out.map((x) => x.line), errors, fees, other: { count: otherCount, currencies: [...currencies] },
    closing: last && last.balance !== null ? { date: last.line.date, amount: last.balance } : null };
}

const key = (l) => `${l.date}|${l.amount}|${l.description}|${l.reference || ''}`;

// Drop lines already imported. Two real same-day twins in one file both survive:
// only as many copies are dropped as already exist.
export function dedupe(existing, incoming) {
  const seen = new Map();
  const ids = new Set(existing.map((l) => l.externalId).filter(Boolean));
  for (const l of existing) if (!l.externalId) seen.set(key(l), (seen.get(key(l)) || 0) + 1);
  const fresh = [];
  for (const l of incoming) {
    // A line with the bank's own ID is the same line only if that ID was imported before.
    if (l.externalId) { if (ids.has(l.externalId)) continue; ids.add(l.externalId); fresh.push(l); continue; }
    const n = seen.get(key(l)) || 0;
    if (n > 0) seen.set(key(l), n - 1); else fresh.push(l);
  }
  return { fresh, skipped: incoming.length - fresh.length };
}
