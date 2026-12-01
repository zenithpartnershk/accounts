import { TYPES, isPnl, sysAccount } from './accounts.js';

// Sum of journal lines per account for from <= date <= to (either may be null).
export function balances(journals, { from = null, to = null } = {}) {
  const m = new Map();
  for (const j of journals) {
    if ((from && j.date < from) || (to && j.date > to)) continue;
    for (const l of j.lines) {
      const b = m.get(l.accountId) || { amount: 0, f: 0 };
      b.amount += l.amount;
      b.f += l.f || 0;
      m.set(l.accountId, b);
    }
  }
  return m;
}

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

// First day of the financial year that holds `date`.
export function fyStart(date, startMonth = 1) {
  const y = +date.slice(0, 4), m = +date.slice(5, 7);
  return `${m >= startMonth ? y : y - 1}-${String(startMonth).padStart(2, '0')}-01`;
}

const byCode = (a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
const sum = (rows) => rows.reduce((s, r) => s + r.amount, 0);

// Amounts are shown positive in their natural direction (income as credit, costs as debit).
export function profitAndLoss(company, journals, from, to) {
  const bal = balances(journals, { from, to });
  const section = (type) => {
    const sign = TYPES[type].cls === 'income' ? -1 : 1;
    const rows = company.accounts.filter((a) => a.type === type && bal.get(a.id)?.amount)
      .sort(byCode).map((a) => ({ account: a, amount: sign * bal.get(a.id).amount }));
    return { type, label: TYPES[type].label, rows, total: sum(rows) };
  };
  const revenue = section('revenue'), direct = section('direct_cost');
  const expense = section('expense'), other = section('other_income');
  const grossProfit = revenue.total - direct.total;
  return { from, to, revenue, direct, expense, other, grossProfit, netProfit: grossProfit - expense.total + other.total };
}

function pnlTotal(company, journals, from, to) {
  const bal = balances(journals, { from, to });
  let t = 0;
  for (const a of company.accounts) if (isPnl(a.type)) t += bal.get(a.id)?.amount || 0;
  return -t; // profit positive
}

export function balanceSheet(company, journals, asAt) {
  const start = fyStart(asAt, company.settings.fyStartMonth);
  const bal = balances(journals, { to: asAt });
  const section = (type) => {
    const sign = TYPES[type].cls === 'asset' ? 1 : -1;
    const rows = company.accounts.filter((a) => a.type === type && bal.get(a.id)?.amount)
      .sort(byCode).map((a) => ({ account: a, amount: sign * bal.get(a.id).amount, f: bal.get(a.id).f }));
    return { type, label: TYPES[type].label, rows, total: sum(rows) };
  };
  const assets = ['bank', 'current_asset', 'fixed_asset'].map(section);
  const liabilities = ['current_liability', 'noncurrent_liability'].map(section);
  const equity = section('equity');

  // No year-end journals: past years' profit is rolled into retained earnings here.
  const prior = pnlTotal(company, journals, null, addDays(start, -1));
  const current = pnlTotal(company, journals, start, asAt);
  const retainedId = sysAccount(company, 'retained');
  const row = equity.rows.find((r) => r.account.id === retainedId);
  if (row) row.amount += prior;
  else if (prior) equity.rows.push({ account: company.accounts.find((a) => a.id === retainedId) || { name: 'Retained Earnings', code: '' }, amount: prior });
  if (current) equity.rows.push({ account: { name: 'Current Year Earnings', code: '' }, amount: current });
  equity.total = sum(equity.rows);

  const totalAssets = assets.reduce((s, x) => s + x.total, 0);
  const totalLiabilities = liabilities.reduce((s, x) => s + x.total, 0);
  return { asAt, assets, liabilities, equity, totalAssets, totalLiabilities, netAssets: totalAssets - totalLiabilities };
}

// Balance sheet accounts to date; P&L accounts for the year to date, with
// earlier years' profit shown against retained earnings.
export function trialBalance(company, journals, asAt) {
  const start = fyStart(asAt, company.settings.fyStartMonth);
  const all = balances(journals, { to: asAt });
  const ytd = balances(journals, { from: start, to: asAt });
  const retainedId = sysAccount(company, 'retained');
  const prior = -pnlTotal(company, journals, null, addDays(start, -1));
  const rows = [];
  for (const a of [...company.accounts].sort(byCode)) {
    let amount = (isPnl(a.type) ? ytd : all).get(a.id)?.amount || 0;
    if (a.id === retainedId) amount += prior;
    if (amount) rows.push({ account: a, debit: amount > 0 ? amount : 0, credit: amount < 0 ? -amount : 0 });
  }
  return { asAt, rows, debit: rows.reduce((s, r) => s + r.debit, 0), credit: rows.reduce((s, r) => s + r.credit, 0) };
}

export const AGE_BUCKETS = ['Current', '1-30 days', '31-60 days', '61-90 days', 'Over 90 days'];

// kind: 'sale' (receivables) or 'bill' (payables). Amounts are base currency
// and tie to the control account.
export function aged(company, analysis, kind, asAt) {
  const byContact = new Map();
  for (const d of analysis.docs.values()) {
    const inv = d.inv;
    if (inv.kind !== kind || inv.status !== 'approved' || inv.date > asAt) continue;
    const settled = d.settlements.filter((s) => s.date <= asAt);
    const sign = inv.credit ? -1 : 1;
    const amount = sign * (d.baseTotal - settled.reduce((s, x) => s + x.base, 0));
    const foreign = sign * (d.totals.total - settled.reduce((s, x) => s + x.amount, 0));
    if (!amount && !foreign) continue;
    const late = daysBetween(inv.dueDate || inv.date, asAt);
    const bucket = late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
    const c = byContact.get(inv.contactId) || { contactId: inv.contactId, buckets: [0, 0, 0, 0, 0], total: 0, docs: [] };
    c.buckets[bucket] += amount;
    c.total += amount;
    c.docs.push({ inv, amount, foreign, bucket, late });
    byContact.set(inv.contactId, c);
  }
  const name = (id) => company.contacts.find((c) => c.id === id)?.name || '(no contact)';
  const rows = [...byContact.values()].map((r) => ({ ...r, name: name(r.contactId) })).sort((a, b) => a.name.localeCompare(b.name));
  const buckets = [0, 1, 2, 3, 4].map((i) => rows.reduce((s, r) => s + r.buckets[i], 0));
  return { asAt, rows, buckets, total: rows.reduce((s, r) => s + r.total, 0) };
}

export function accountTransactions(journals, accountId, from, to) {
  let opening = 0, openingF = 0;
  const rows = [];
  for (const j of journals) {
    if (to && j.date > to) continue;
    for (const l of j.lines) {
      if (l.accountId !== accountId) continue;
      if (from && j.date < from) { opening += l.amount; openingF += l.f || 0; continue; }
      rows.push({ journal: j, date: j.date, narration: j.narration, ref: j.ref, note: l.note, amount: l.amount, f: l.f || 0 });
    }
  }
  let balance = opening, balanceF = openingF;
  for (const r of rows) { balance += r.amount; balanceF += r.f; r.balance = balance; r.balanceF = balanceF; }
  return { opening, openingF, rows, closing: balance, closingF: balanceF };
}

export function taxSummary(company, journals, from, to) {
  const blank = () => ({ sales: { net: 0, tax: 0 }, purchases: { net: 0, tax: 0 } });
  const by = new Map();
  for (const j of journals) {
    if (!j.taxSide || (from && j.date < from) || (to && j.date > to)) continue;
    const sign = j.taxSide === 'sales' ? -1 : 1;
    for (const l of j.lines) {
      if (!l.taxKind || !l.taxRateId) continue;
      if (!by.has(l.taxRateId)) by.set(l.taxRateId, blank());
      by.get(l.taxRateId)[j.taxSide][l.taxKind] += sign * l.amount;
    }
  }
  const rows = company.settings.taxRates.filter((t) => by.has(t.id)).map((t) => ({ rate: t, ...by.get(t.id) }));
  const collected = rows.reduce((s, r) => s + r.sales.tax, 0);
  const paid = rows.reduce((s, r) => s + r.purchases.tax, 0);
  return { from, to, rows, collected, paid, payable: collected - paid };
}
