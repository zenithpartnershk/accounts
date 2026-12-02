import { parseDec } from './money.js';
import { docTotals } from './tax.js';

// field: which input the message is about, so the screen can point at it.
const fail = (msg, field) => { const e = new Error(msg); if (field) e.field = field; throw e; };
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
const goodRate = (r) => { const p = parseDec(r); return p && p.n > 0n; };

export function checkLock(company, date) {
  const lock = company.settings.lockDate;
  if (lock && date && date <= lock) fail(`Period is locked up to ${lock}. Change the lock date in Settings to edit.`);
}

function checkLines(company, lines) {
  if (!lines?.length) fail('Add at least one line.', 'lines');
  for (const l of lines) {
    if (!company.accounts.some((a) => a.id === l.accountId)) fail('Every line needs an account.', 'lines');
  }
}

export function validateInvoice(company, inv) {
  if (!isDate(inv.date)) fail('Date is missing.', 'date');
  checkLock(company, inv.date);
  if (inv.status === 'draft') return;
  if (!inv.contactId) fail('Pick a contact.', 'contact');
  if (!goodRate(inv.rate)) fail('Exchange rate must be above zero.', 'rate');
  checkLines(company, inv.lines);
  if (docTotals(inv, company.settings.taxRates).total < 0) fail('Total cannot be negative. Use a credit note.', 'lines');
}

export function validateBankTxn(company, t) {
  if (!isDate(t.date)) fail('Date is missing.', 'date');
  checkLock(company, t.date);
  if (!t.bankAccountId) fail('Pick a bank account.', 'bank');
  if (!goodRate(t.rate)) fail('Exchange rate must be above zero.', 'rate');
  checkLines(company, t.lines);
}

export function validateJournal(company, j) {
  if (!isDate(j.date)) fail('Date is missing.', 'date');
  checkLock(company, j.date);
  checkLines(company, j.lines);
  const dr = j.lines.reduce((s, l) => s + (l.debit || 0), 0);
  const cr = j.lines.reduce((s, l) => s + (l.credit || 0), 0);
  if (dr !== cr) fail('Debits and credits must be equal.', 'lines');
  if (!dr) fail('Journal is empty.', 'lines');
}

export function validatePayment(company, analysis, p) {
  if (!isDate(p.date)) fail('Date is missing.', 'date');
  checkLock(company, p.date);
  const d = analysis.docs.get(p.invoiceId);
  if (!d || d.inv.status !== 'approved') fail('Only approved documents can be paid.');
  if (!p.bankAccountId) fail('Pick a bank account.', 'bank');
  if (!(p.amount > 0)) fail('Amount must be above zero.', 'amount');
  const already = company.payments.some((x) => x.id === p.id) ? company.payments.find((x) => x.id === p.id).amount : 0;
  if (p.amount > d.outstanding + already) fail('Payment is more than the amount owing.', 'amount');
  if (!(p.bankAmount > 0) || !(p.baseAmount > 0)) fail('Bank amount is missing.', 'bankAmount');
}

export function validateTransfer(company, t) {
  if (!isDate(t.date)) fail('Date is missing.', 'date');
  checkLock(company, t.date);
  if (!t.fromAccountId || !t.toAccountId || t.fromAccountId === t.toAccountId) fail('Pick two different bank accounts.', 'toAccount');
  if (!(t.fromAmount > 0) || !(t.toAmount > 0) || !(t.baseAmount > 0)) fail('Amounts must be above zero.', 'amount');
}
