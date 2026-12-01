import { convert } from './money.js';
import { docTotals, safeDec } from './tax.js';
import { sysAccount, bankCurrency } from './accounts.js';

// Journals are never stored for documents. They are rebuilt from the documents
// here, so the ledger cannot drift from the invoices, payments and bank items.
// Journal line `amount` is base currency, debit positive, credit negative.
// `f` on a bank line is the same movement in the bank account's own currency.

export const byDate = (a, b) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

// +1 where the document raises the control account as a debit-side asset (sale),
// -1 for a bill; credit notes flip it.
export const docSign = (inv) => (inv.kind === 'sale' ? 1 : -1) * (inv.credit ? -1 : 1);

// Per-document figures: totals, settlements and what is still owed.
export function analyse(company) {
  const base = company.settings.baseCurrency;
  const rates = company.settings.taxRates;
  const docs = new Map();

  for (const inv of company.invoices) {
    const totals = docTotals(inv, rates);
    const baseLines = totals.lines.map((l) => ({
      net: convert(l.net, inv.currency, base, safeDec(inv.rate)),
      tax: convert(l.tax, inv.currency, base, safeDec(inv.rate)),
    }));
    const baseTotal = baseLines.reduce((s, l) => s + l.net + l.tax, 0);
    docs.set(inv.id, { inv, totals, baseLines, baseTotal, settlements: [], paid: 0, outstanding: totals.total, state: inv.status });
  }

  const add = (docId, key, date, amount) => {
    const d = docs.get(docId);
    if (d && d.inv.status === 'approved') d.settlements.push({ id: key, date, amount });
  };
  for (const p of company.payments) add(p.invoiceId, 'p:' + p.id, p.date, p.amount);
  for (const a of company.allocations) {
    add(a.invoiceId, 'a:' + a.id, a.date, a.amount);
    add(a.creditId, 'a:' + a.id, a.date, a.amount);
  }

  for (const d of docs.values()) {
    d.settlements.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)); // same-day entries keep the order they were made in
    let paid = 0, cleared = 0;
    for (const s of d.settlements) {
      paid += s.amount;
      // The settlement that finishes the document clears whatever base value is
      // left, so the control account lands on exactly zero.
      s.base = paid >= d.totals.total
        ? d.baseTotal - cleared
        : convert(s.amount, d.inv.currency, base, safeDec(d.inv.rate));
      cleared += s.base;
    }
    d.paid = paid;
    d.outstanding = d.totals.total - paid;
    if (d.inv.status === 'approved') d.state = d.outstanding <= 0 ? 'paid' : paid > 0 ? 'part' : 'open';
  }
  return { docs };
}

const clearedFor = (d, key) => d.settlements.find((s) => s.id === key)?.base ?? 0;

export function buildJournals(company, analysis = analyse(company)) {
  const base = company.settings.baseCurrency;
  const rates = company.settings.taxRates;
  const ar = sysAccount(company, 'ar'), ap = sysAccount(company, 'ap');
  const tax = sysAccount(company, 'tax'), fx = sysAccount(company, 'fx');
  const control = (inv) => (inv.kind === 'sale' ? ar : ap);
  const out = [];
  const push = (j) => {
    j.lines = j.lines.filter((l) => l.amount || l.f);
    if (j.lines.length) out.push(j);
  };

  // s: +1 money-in side (sale, receive), -1 money-out side (bill, spend).
  const docLines = (doc, baseLines, s) => {
    const lines = [];
    const taxed = (doc.taxMode || 'exclusive') !== 'none';
    doc.lines.forEach((l, i) => {
      const b = baseLines[i];
      const rateId = (taxed && l.taxRateId) || null;
      lines.push({ accountId: l.accountId, amount: -s * b.net, taxRateId: rateId, taxKind: rateId ? 'net' : undefined, note: l.description });
      if (b.tax) lines.push({ accountId: tax, amount: -s * b.tax, taxRateId: rateId, taxKind: 'tax' });
    });
    return lines;
  };

  for (const inv of company.invoices) {
    if (inv.status !== 'approved') continue;
    const d = analysis.docs.get(inv.id);
    const s = docSign(inv);
    push({
      id: 'inv:' + inv.id, type: inv.credit ? 'credit' : inv.kind, sourceId: inv.id, date: inv.date,
      contactId: inv.contactId, ref: inv.number, taxSide: inv.kind === 'sale' ? 'sales' : 'purchases',
      narration: `${inv.kind === 'sale' ? (inv.credit ? 'Credit note' : 'Invoice') : inv.credit ? 'Supplier credit' : 'Bill'} ${inv.number || ''}`.trim(),
      lines: [...docLines(inv, d.baseLines, s), { accountId: control(inv), amount: s * d.baseTotal }],
    });
  }

  for (const p of company.payments) {
    const d = analysis.docs.get(p.invoiceId);
    if (!d || d.inv.status !== 'approved') continue;
    const s = docSign(d.inv);
    const cleared = clearedFor(d, 'p:' + p.id);
    push({
      id: 'pay:' + p.id, type: 'payment', sourceId: p.id, date: p.date, contactId: d.inv.contactId, ref: d.inv.number,
      narration: `Payment: ${d.inv.number || ''}`.trim(),
      lines: [
        { accountId: p.bankAccountId, amount: s * p.baseAmount, f: s * p.bankAmount },
        { accountId: control(d.inv), amount: -s * cleared },
        { accountId: fx, amount: s * (cleared - p.baseAmount) },
      ],
    });
  }

  for (const a of company.allocations) {
    const di = analysis.docs.get(a.invoiceId), dc = analysis.docs.get(a.creditId);
    if (!di || !dc || di.inv.status !== 'approved' || dc.inv.status !== 'approved') continue;
    const s = docSign(di.inv);
    const ci = clearedFor(di, 'a:' + a.id), cc = clearedFor(dc, 'a:' + a.id);
    push({
      id: 'alloc:' + a.id, type: 'allocation', sourceId: a.id, date: a.date, contactId: di.inv.contactId, ref: di.inv.number,
      narration: `Credit ${dc.inv.number || ''} applied to ${di.inv.number || ''}`,
      lines: [
        { accountId: control(di.inv), amount: -s * ci },
        { accountId: control(dc.inv), amount: s * cc },
        { accountId: fx, amount: s * (ci - cc) },
      ],
    });
  }

  for (const t of company.bankTxns) {
    const cur = bankCurrency(company, t.bankAccountId);
    const totals = docTotals(t, rates);
    const baseLines = totals.lines.map((l) => ({
      net: convert(l.net, cur, base, safeDec(t.rate)), tax: convert(l.tax, cur, base, safeDec(t.rate)),
    }));
    const baseTotal = baseLines.reduce((x, l) => x + l.net + l.tax, 0);
    const s = t.kind === 'receive' ? 1 : -1;
    push({
      id: 'txn:' + t.id, type: t.kind, sourceId: t.id, date: t.date, contactId: t.contactId, ref: t.reference,
      taxSide: t.kind === 'receive' ? 'sales' : 'purchases',
      narration: t.description || (t.kind === 'receive' ? 'Receive money' : 'Spend money'),
      lines: [...docLines(t, baseLines, s), { accountId: t.bankAccountId, amount: s * baseTotal, f: s * totals.total }],
    });
  }

  for (const t of company.transfers) {
    push({
      id: 'xfer:' + t.id, type: 'transfer', sourceId: t.id, date: t.date, narration: t.description || 'Bank transfer',
      lines: [
        { accountId: t.fromAccountId, amount: -t.baseAmount, f: -t.fromAmount },
        { accountId: t.toAccountId, amount: t.baseAmount, f: t.toAmount },
      ],
    });
  }

  for (const j of company.journals) {
    push({
      id: 'jnl:' + j.id, type: 'journal', sourceId: j.id, date: j.date, narration: j.narration || 'Manual journal',
      // A journal to a home-currency bank account moves its bank balance too. For a foreign
      // bank account it changes only the home-currency value, which is how it is revalued.
      lines: j.lines.map((l) => {
        const amount = (l.debit || 0) - (l.credit || 0);
        const a = company.accounts.find((x) => x.id === l.accountId);
        const homeBank = a?.type === 'bank' && (a.currency || base) === base;
        return { accountId: l.accountId, amount, note: l.description, ...(homeBank ? { f: amount } : {}) };
      }),
    });
  }

  // Stable sort by date only: same-day entries stay in the order they were entered.
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
