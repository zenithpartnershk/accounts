import { docSign } from './posting.js';
import { docTotals } from './tax.js';
import { bankCurrency } from './accounts.js';
import { daysBetween } from './reports.js';
import { hasName, namesContact } from './names.js';

const WINDOW_DAYS = 10;

// Signed movement on one bank account for each recorded bank item.
export function bankItems(company, analysis, bankAccountId) {
  const items = [];
  for (const p of company.payments) {
    const d = analysis.docs.get(p.invoiceId);
    if (p.bankAccountId !== bankAccountId || !d || d.inv.status !== 'approved') continue;
    const contact = company.contacts.find((c) => c.id === d.inv.contactId)?.name || '';
    items.push({ type: 'payment', id: p.id, date: p.date, amount: docSign(d.inv) * p.bankAmount, label: `Payment: ${d.inv.number || ''} ${contact}`.trim() });
  }
  for (const t of company.bankTxns) {
    if (t.bankAccountId !== bankAccountId) continue;
    const total = docTotals(t, company.settings.taxRates).total;
    items.push({ type: 'txn', id: t.id, date: t.date, amount: (t.kind === 'receive' ? 1 : -1) * total, label: t.description || (t.kind === 'receive' ? 'Receive money' : 'Spend money') });
  }
  for (const t of company.transfers) {
    if (t.fromAccountId === bankAccountId) items.push({ type: 'transfer', id: t.id, date: t.date, amount: -t.fromAmount, label: t.description || 'Transfer out' });
    if (t.toAccountId === bankAccountId) items.push({ type: 'transfer', id: t.id, date: t.date, amount: t.toAmount, label: t.description || 'Transfer in' });
  }
  return items;
}

export function matchedKeys(company, bankAccountId) {
  const used = new Set();
  for (const l of company.bankLines) {
    if (l.bankAccountId !== bankAccountId) continue;
    for (const m of l.matches || []) used.add(m.type + ':' + m.id);
  }
  return used;
}

// Ranked ideas for one statement line:
//  kind 'item'    – an existing payment / spend / receive / transfer of the same amount
//  kind 'invoice' – an open invoice or bill this line could pay
export function suggest(company, analysis, line) {
  const cur = bankCurrency(company, line.bankAccountId);
  const text = `${line.description} ${line.reference || ''}`.toLowerCase();
  const used = matchedKeys(company, line.bankAccountId);
  const out = [];

  for (const it of bankItems(company, analysis, line.bankAccountId)) {
    if (used.has(it.type + ':' + it.id) || it.amount !== line.amount) continue;
    const gap = Math.abs(daysBetween(it.date, line.date));
    if (gap > WINDOW_DAYS) continue;
    out.push({ kind: 'item', ...it, exact: true, score: 100 - gap });
  }

  for (const d of analysis.docs.values()) {
    const inv = d.inv;
    if (inv.status !== 'approved' || d.outstanding <= 0 || inv.date > line.date && daysBetween(line.date, inv.date) > WINDOW_DAYS) continue;
    if (Math.sign(docSign(inv)) !== Math.sign(line.amount)) continue;
    const who = company.contacts.find((c) => c.id === inv.contactId);
    const contact = who?.name || '';
    const sameCur = inv.currency === cur;
    const exact = sameCur && d.outstanding === Math.abs(line.amount);
    let score = exact ? 60 : sameCur && d.outstanding > Math.abs(line.amount) ? 10 : 0;
    if (who && namesContact(text, who)) score += 25;
    if (hasName(text, inv.number)) score += 30;
    out.push({ kind: 'invoice', id: inv.id, inv, contact, outstanding: d.outstanding, exact, score });
  }
  return out.sort((a, b) => b.score - a.score);
}
