// Automatic bookkeeping checks over one company's books. Each finding says what
// was found and where, in plain words; none of them changes anything.
// severity: 'problem' (very likely wrong), 'check' (worth a look), 'info'.
import { TYPES, sysAccount, bankCurrency } from './accounts.js';
import { balances, trialBalance, balanceSheet, aged, fyStart, addDays, daysBetween } from './reports.js';
import { docTotals } from './tax.js';
import { formatAmount } from './money.js';

const MAX_EXAMPLES = 6;

export function runChecks(company, analysis, journals, today) {
  const out = [];
  const s = company.settings, B = s.baseCurrency;
  const money = (v, cur = B) => `${cur} ${formatAmount(v, cur)}`;
  const acct = (id) => company.accounts.find((a) => a.id === id);
  const contact = (id) => company.contacts.find((c) => c.id === id)?.name || '(no contact)';
  const docName = (inv) => `${inv.kind === 'sale' ? (inv.credit ? 'credit note' : 'invoice') : inv.credit ? 'supplier credit' : 'bill'} ${inv.number || '(no number)'} (${contact(inv.contactId)}, ${inv.date})`;
  const add = (severity, title, detail, examples = []) => out.push({ severity, title, detail, examples: examples.slice(0, MAX_EXAMPLES), count: examples.length || undefined });
  const approved = company.invoices.filter((i) => i.status === 'approved');
  const bal = balances(journals, { to: today });

  // the books must balance
  const tb = trialBalance(company, journals, today), bs = balanceSheet(company, journals, today);
  if (tb.debit !== tb.credit || bs.netAssets !== bs.equity.total) add('problem', 'The books do not balance', 'Trial balance debits and credits differ. This should never happen; export a backup and report it.');

  // bank
  for (const b of company.accounts.filter((a) => a.type === 'bank' && !a.archived)) {
    const open = company.bankLines.filter((l) => l.bankAccountId === b.id && !l.matches?.length);
    if (open.length) {
      const oldest = open.reduce((m, l) => (l.date < m ? l.date : m), open[0].date);
      add(daysBetween(oldest, today) > 45 ? 'check' : 'info', `${open.length} bank line${open.length === 1 ? '' : 's'} not reconciled in ${b.name}`,
        `The oldest is dated ${oldest}. Until bank lines are reconciled, payments may be missing from the books and invoices may wrongly show as unpaid.`,
        open.slice(0, MAX_EXAMPLES).map((l) => `${l.date} ${l.description} ${money(l.amount, b.currency || B)}`));
    }
    const x = bal.get(b.id) || { amount: 0, f: 0 };
    const cur = bankCurrency(company, b.id);
    if (x.f < 0) add('check', `${b.name} shows a negative balance`, `The books say ${money(x.f, cur)}. Unless this is an overdraft, a receipt is probably missing or a payment was entered twice.`);
    if (cur !== B && x.f === 0 && Math.abs(x.amount) > 0) add('check', `${b.name} shows no ${cur} but carries ${money(x.amount)} in the books`, `Either exchange differences have built up, or money was put into this account with a manual journal, which records only the ${B} value. For money actually held, use Receive money on the bank account so the ${cur} amount is recorded; for leftover differences, post a manual journal against Foreign Exchange Gain or Loss.`);
    if (!company.bankLines.some((l) => l.bankAccountId === b.id) && journals.some((j) => j.lines.some((l) => l.accountId === b.id))) {
      add('info', `No bank statement has been imported for ${b.name}`, 'Payments are recorded but nothing has been checked against the bank. Import a statement and reconcile.');
    }
  }

  // documents
  const drafts = company.invoices.filter((i) => i.status === 'draft' && daysBetween(i.date, today) > 30);
  if (drafts.length) add('check', `${drafts.length} draft${drafts.length === 1 ? '' : 's'} over 30 days old`, 'Drafts are not in the books. Approve the real ones and delete the rest.', drafts.map(docName));

  const ar = aged(company, analysis, 'sale', today), ap = aged(company, analysis, 'bill', today);
  const lateIn = ar.total - ar.buckets[0], lateOut = ap.total - ap.buckets[0];
  if (lateIn > 0) add('check', `Customers are late paying ${money(lateIn)}`, `Of this, ${money(ar.buckets[3] + ar.buckets[4])} is more than 60 days late. If some of these were in fact paid, the payment has not been recorded or reconciled.`,
    ar.rows.flatMap((r) => r.docs.filter((d) => d.bucket > 0 && !d.inv.credit).map((d) => `${docName(d.inv)}: ${money(d.amount)}, ${d.late} days late`)));
  if (lateOut > 0) add('check', `You are late paying suppliers ${money(lateOut)}`, 'If these were paid, record the payments or reconcile the bank lines.',
    ap.rows.flatMap((r) => r.docs.filter((d) => d.bucket > 0 && !d.inv.credit).map((d) => `${docName(d.inv)}: ${money(d.amount)}, ${d.late} days late`)));

  const wrongSide = [], control = [];
  const controlIds = new Set(['ar', 'ap', 'retained'].map((k) => sysAccount(company, k)));
  for (const inv of approved) {
    for (const l of inv.lines) {
      const a = acct(l.accountId);
      if (!a) continue;
      const cls = TYPES[a.type].cls;
      if (inv.kind === 'sale' && cls === 'expense') wrongSide.push(`${docName(inv)}: sales line "${l.description}" is coded to cost account ${a.code} ${a.name}`);
      if (inv.kind === 'bill' && cls === 'income') wrongSide.push(`${docName(inv)}: bill line "${l.description}" is coded to income account ${a.code} ${a.name}`);
      if (controlIds.has(a.id) || a.type === 'bank') control.push(`${docName(inv)}: line "${l.description}" is coded to ${a.code} ${a.name}`);
    }
  }
  if (wrongSide.length) add('problem', 'Lines coded to the wrong kind of account', 'A sale normally goes to an income account and a bill to a cost or asset account. These look reversed, which misstates both income and costs.', wrongSide);
  if (control.length) add('problem', 'Document lines coded straight to a bank or control account', 'Invoice and bill lines should not point at a bank account, Accounts Receivable, Accounts Payable or Retained Earnings. Record a payment instead of coding a line to the bank.', control);

  const jControl = company.journals.filter((j) => j.lines.some((l) => [sysAccount(company, 'ar'), sysAccount(company, 'ap')].includes(l.accountId)));
  if (jControl.length) add('check', 'Manual journals posted to Accounts Receivable or Payable', 'These amounts are not tied to any invoice or bill, so the aged reports will not agree with the balance sheet. Use invoices, bills or credit notes instead where possible.',
    jControl.map((j) => `${j.date} ${j.narration || 'Manual journal'}`));

  const rateOne = approved.filter((i) => i.currency !== B && Number(i.rate) === 1);
  if (rateOne.length) add('problem', 'Foreign currency documents with an exchange rate of 1', `These are in another currency but valued as if 1 unit equals 1 ${B}.`, rateOne.map(docName));

  const seen = new Map(), dups = [];
  for (const i of approved.filter((x) => x.kind === 'bill' && !x.credit)) {
    const total = docTotals(i, s.taxRates).total;
    for (const k of [i.number && `n|${i.contactId}|${i.number.toLowerCase()}`, `t|${i.contactId}|${i.date}|${total}`].filter(Boolean)) {
      if (seen.has(k) && seen.get(k) !== i.id) dups.push(`${docName(i)} matches ${docName(approved.find((x) => x.id === seen.get(k)))}`);
      else seen.set(k, i.id);
    }
  }
  if (dups.length) add('check', 'Bills that look entered twice', 'Same supplier with the same bill number, or the same date and total.', [...new Set(dups)]);

  const early = company.payments.map((p) => ({ p, inv: analysis.docs.get(p.invoiceId)?.inv })).filter((x) => x.inv && x.inv.status === 'approved' && x.p.date < x.inv.date);
  if (early.length) add('check', 'Payments dated before their invoice or bill', 'Usually a wrong date on one of the two. Deposits paid in advance are the exception.', early.map((x) => `${docName(x.inv)} paid ${x.p.date}`));

  const creditBal = [['ar', 'Accounts Receivable', 1], ['ap', 'Accounts Payable', -1]].filter(([k, , sign]) => sign * (bal.get(sysAccount(company, k))?.amount || 0) < 0);
  for (const [, name] of creditBal) add('check', `${name} has a balance on the wrong side`, 'This happens when credit notes or overpayments exceed what is owed. Check for a credit note that should have been applied or refunded.');

  // tax
  if (s.taxRates.length) {
    const untaxed = approved.filter((i) => (i.taxMode || 'exclusive') !== 'none' && i.lines.some((l) => !l.taxRateId)).length;
    const noTax = approved.filter((i) => (i.taxMode || 'exclusive') === 'none').length;
    if (untaxed + noTax > 0) add('info', `${untaxed + noTax} approved document${untaxed + noTax === 1 ? ' has' : 's have'} lines with no tax rate`, 'Fine if those items are outside the tax. Worth a look if everything you sell is taxable.');
  }

  // housekeeping
  const start = fyStart(today, s.fyStartMonth), lastYearEnd = addDays(start, -1);
  const hasPrior = journals.some((j) => j.date <= lastYearEnd);
  if (hasPrior && daysBetween(lastYearEnd, today) > 90 && (!s.lockDate || s.lockDate < lastYearEnd)) {
    add('info', 'Last financial year is not locked', `The year to ${lastYearEnd} can still be changed. Once its accounts are final, set the lock date in Settings so past figures cannot move.`);
  }
  const costs = company.accounts.filter((a) => TYPES[a.type].cls === 'expense');
  const ytd = balances(journals, { from: start, to: today });
  const totalCost = costs.reduce((t, a) => t + (ytd.get(a.id)?.amount || 0), 0);
  const general = costs.filter((a) => /general|sundry|miscellaneous|other expense/i.test(a.name)).reduce((t, a) => t + (ytd.get(a.id)?.amount || 0), 0);
  if (totalCost > 0 && general / totalCost > 0.25) add('info', `${Math.round((general / totalCost) * 100)}% of this year's costs sit in a general expenses account`, 'Costs lumped together are hard to read and to defend. Recode the larger items to specific accounts.');

  const stale = company.recurring.filter((r) => r.active && r.nextDate < addDays(today, -1));
  if (stale.length) add('check', 'Repeating invoices that are behind schedule', 'Their next date has passed. They run when the company is opened; reopen the company, or check the rule.', stale.map((r) => `${contact(r.template.contactId)}, next date ${r.nextDate}`));
  const noEmail = company.recurring.filter((r) => r.active && r.autoEmail && !company.contacts.find((c) => c.id === r.template.contactId)?.email);
  if (noEmail.length) add('problem', 'Repeating invoices set to email a contact with no email address', 'These will be created but cannot be sent.', noEmail.map((r) => contact(r.template.contactId)));
  const waiting = company.invoices.filter((i) => i.emailPending && !i.sentAt && i.status === 'approved');
  if (waiting.length) add('check', `${waiting.length} invoice${waiting.length === 1 ? ' is' : 's are'} waiting to be emailed`, 'Open the Dashboard and press Send now, or connect Google with email on.', waiting.map(docName));

  const order = { problem: 0, check: 1, info: 2 };
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}
