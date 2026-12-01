// Figures behind the dashboard charts. Everything here is built from the same
// journals and report functions as the Reports pages, so a chart cannot
// disagree with its report. Amounts are base-currency minor units.
import { TYPES } from './accounts.js';
import { balances, profitAndLoss, aged, fyStart, addDays, AGE_BUCKETS } from './reports.js';
import { stepDate } from './recurring.js';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthStart = (date) => date.slice(0, 8) + '01';

// mode: 'year' = the 12 months ending this month; 'fy' = this financial year so far.
export function periodFor(mode, today, fyStartMonth = 1) {
  const last = monthStart(today);
  let first = mode === 'fy' ? fyStart(today, fyStartMonth) : stepDate(last, -11, 'month', 1);
  const months = [];
  for (let m = first; m <= last; m = stepDate(m, 1, 'month', 1)) {
    months.push({ key: m.slice(0, 7), from: m, to: addDays(stepDate(m, 1, 'month', 1), -1), label: MON[+m.slice(5, 7) - 1], year: m.slice(0, 4) });
  }
  return { mode, from: first, to: months[months.length - 1].to, months };
}

const bankIds = (company) => new Set(company.accounts.filter((a) => a.type === 'bank').map((a) => a.id));

// Cash received and paid through bank accounts. Moves between the company's own accounts are left out.
export function cashByMonth(company, journals, period) {
  const banks = bankIds(company);
  const by = new Map(period.months.map((m) => [m.key, { ...m, in: 0, out: 0 }]));
  for (const j of journals) {
    if (j.type === 'transfer') continue;
    const row = by.get(j.date.slice(0, 7));
    if (!row) continue;
    for (const l of j.lines) {
      if (!banks.has(l.accountId)) continue;
      if (l.amount > 0) row.in += l.amount; else row.out -= l.amount;
    }
  }
  return [...by.values()];
}

export const profitByMonth = (company, journals, period) =>
  period.months.map((m) => ({ ...m, value: profitAndLoss(company, journals, m.from, m.to).netProfit }));

// Total of all bank accounts at each month end.
export function bankTrend(company, journals, period) {
  const banks = bankIds(company);
  return period.months.map((m) => {
    const bal = balances(journals, { to: m.to });
    let value = 0;
    for (const id of banks) value += bal.get(id)?.amount || 0;
    return { ...m, value };
  });
}

// What is due in and out: one bar for everything already overdue, then eight
// weeks from today. `later` holds what falls after that, so the lot ties to
// total receivables and payables.
export function cashExpected(company, analysis, today, weeks = 8) {
  const buckets = [{ label: 'Overdue', in: 0, out: 0 }];
  for (let i = 0; i < weeks; i++) {
    const from = addDays(today, 7 * i);
    buckets.push({ label: `${+from.slice(8, 10)} ${MON[+from.slice(5, 7) - 1]}`, from, to: addDays(from, 6), in: 0, out: 0 });
  }
  const later = { in: 0, out: 0 };
  for (const d of analysis.docs.values()) {
    const inv = d.inv;
    if (inv.status !== 'approved') continue;
    const owed = (inv.credit ? -1 : 1) * (d.baseTotal - d.settlements.reduce((s, x) => s + x.base, 0));
    if (!owed) continue;
    const due = inv.credit ? inv.date : inv.dueDate || inv.date;
    const side = inv.kind === 'sale' ? 'in' : 'out';
    const hit = due < today ? buckets[0] : buckets.find((b) => b.from && due >= b.from && due <= b.to) || later;
    hit[side] += owed;
  }
  return { buckets, later };
}

export function agedReceivables(company, analysis, today) {
  const r = aged(company, analysis, 'sale', today);
  return { rows: AGE_BUCKETS.map((label, i) => ({ label, value: r.buckets[i] })), total: r.total };
}

// Largest `keep` rows, with the rest folded into "Other" so the bars still sum to the total.
function topN(rows, keep) {
  const sorted = rows.filter((r) => r.value).sort((a, b) => b.value - a.value);
  const top = sorted.slice(0, keep);
  const rest = sorted.slice(keep).reduce((s, r) => s + r.value, 0);
  if (rest) top.push({ label: 'Other', value: rest, other: true });
  return { rows: top, total: sorted.reduce((s, r) => s + r.value, 0) };
}

export function topCosts(company, journals, period, keep = 6) {
  const pl = profitAndLoss(company, journals, period.from, period.to);
  return topN([...pl.direct.rows, ...pl.expense.rows].map((r) => ({ label: r.account.name, value: r.amount })), keep);
}

export function incomeByAccount(company, journals, period, keep = 6) {
  const pl = profitAndLoss(company, journals, period.from, period.to);
  return topN([...pl.revenue.rows, ...pl.other.rows].map((r) => ({ label: r.account.name, value: r.amount })), keep);
}

// Income by who it came from: every entry on an income account, grouped by contact.
export function topCustomers(company, journals, period, keep = 6) {
  const income = new Set(company.accounts.filter((a) => TYPES[a.type].cls === 'income').map((a) => a.id));
  const by = new Map();
  for (const j of journals) {
    if (j.date < period.from || j.date > period.to) continue;
    for (const l of j.lines) {
      if (!income.has(l.accountId)) continue;
      const k = j.contactId || '';
      by.set(k, (by.get(k) || 0) - l.amount);
    }
  }
  const name = (id) => company.contacts.find((c) => c.id === id)?.name || 'No contact';
  return topN([...by].map(([id, value]) => ({ label: name(id), value })), keep);
}
