// Read-only tools the in-app helper may call to look at the open company.
// Nothing here can change the books. Results are compact JSON with money as
// plain decimals in the stated currency, capped so one call stays small.
import { TYPES, bankCurrency } from './accounts.js';
import { toPlain } from './money.js';
import { docTotals, lineEntered } from './tax.js';
import { balances, profitAndLoss, balanceSheet, trialBalance, aged, accountTransactions, taxSummary, fyStart, AGE_BUCKETS } from './reports.js';
import { runChecks } from './checks.js';

const CAP = 60;
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const tool = (name, description, properties = {}, required = []) => ({
  name, description, eager_input_streaming: true,
  input_schema: { type: 'object', properties, required, additionalProperties: false },
});

export const TOOLS = [
  tool('get_overview', 'Company settings and a summary of the books: home currency, financial year, lock date, tax rates, bank balances, counts of invoices and bills by state, totals owed. Call this first when a question is about the user\'s own books.'),
  tool('run_checks', 'Run the app\'s automatic bookkeeping checks and return the findings (likely mistakes, things to review, housekeeping). Use this when asked what might be wrong, for a review, or before giving advice on the state of the books.'),
  tool('get_report', 'A standard report. pnl and tax need a period; balance, trial, receivables and payables are as at the "to" date. Dates default to this financial year to date.',
    { report: str('Which report.', { enum: ['pnl', 'balance', 'trial', 'receivables', 'payables', 'tax'] }), from: str('Start date YYYY-MM-DD (period reports only).'), to: str('End or as-at date YYYY-MM-DD.') }, ['report']),
  tool('list_documents', 'List invoices or bills, newest first, as one-line summaries.',
    { kind: str('invoice = sales invoices and credit notes; bill = supplier bills and credits.', { enum: ['invoice', 'bill'] }),
      state: str('Filter. owing = approved and not fully paid; overdue = owing and past due.', { enum: ['all', 'draft', 'owing', 'overdue', 'paid', 'void'] }),
      contact: str('Only documents whose contact name contains this text.') }, ['kind']),
  tool('get_document', 'One invoice or bill in full: lines with accounts and tax, payments and credits applied. Give its number; for a document with no number, give the contact and the date instead.',
    { number: str('The document number as shown in the app, e.g. INV-0003, or a supplier\'s bill number.'), contact: str('Part of the contact name (for documents with no number).'), on: str('The document date YYYY-MM-DD (for documents with no number).') }),
  tool('list_accounts', 'The chart of accounts with each account\'s type and current balance.'),
  tool('account_transactions', 'Entries in one account for a period, newest last, with running balance.',
    { account: str('Account code (e.g. 6250) or part of its name.'), from: str('Start date YYYY-MM-DD.'), to: str('End date YYYY-MM-DD.') }, ['account']),
  tool('list_bank_lines', 'Imported bank statement lines for one bank account.',
    { bank: str('Bank account name or code. Omit when there is only one.'), state: str('Which lines.', { enum: ['unreconciled', 'all'] }) }),
  tool('list_contacts', 'Contacts with what each owes or is owed.'),
  tool('list_repeating', 'Repeating invoice rules: who, how often, next date, whether they email.'),
];

// Check an input against a tool's schema: the API does not validate streamed tool inputs.
export function validateInput(def, input) {
  const sch = def.input_schema;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input must be an object';
  for (const k of sch.required) if (!(k in input)) return `missing "${k}"`;
  for (const [k, v] of Object.entries(input)) {
    const p = sch.properties[k];
    if (!p) return `unknown field "${k}"`;
    if (typeof v !== 'string') return `"${k}" must be text`;
    if (p.enum && !p.enum.includes(v)) return `"${k}" must be one of: ${p.enum.join(', ')}`;
    if (/date/i.test(p.description) && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return `"${k}" must be a date like 2026-03-31`;
  }
  return null;
}

// -> a JSON-serialisable result, or { error } the model can read and recover from.
export function runTool(name, input, { company, analysis, journals, today }) {
  const def = TOOLS.find((t) => t.name === name);
  if (!def) return { error: `No such tool: ${name}` };
  const bad = validateInput(def, input);
  if (bad) return { error: `Invalid input: ${bad}` };

  const s = company.settings, B = s.baseCurrency;
  const m = (v, cur = B) => toPlain(v || 0, cur);
  const contact = (id) => company.contacts.find((c) => c.id === id)?.name || '';
  const acctName = (id) => { const a = company.accounts.find((x) => x.id === id); return a ? `${a.code} ${a.name}` : '(missing account)'; };
  const cap = (rows) => (rows.length > CAP ? { rows: rows.slice(0, CAP), truncated: true, total_rows: rows.length } : { rows });
  const from = input.from || fyStart(today, s.fyStartMonth), to = input.to || today;
  // An unused credit note is not an invoice awaiting payment: it gets its own state.
  const stateOf = (d) => (d.inv.credit && (d.state === 'open' || d.state === 'part') ? 'credit not yet used' : (d.state === 'open' || d.state === 'part') && !d.inv.credit && d.inv.dueDate && d.inv.dueDate < today ? 'overdue' : d.state === 'open' || d.state === 'part' ? 'owing' : d.state);
  const summary = (d) => ({ number: d.inv.number || '(none)', type: d.inv.credit ? 'credit' : d.inv.kind === 'sale' ? 'invoice' : 'bill', contact: contact(d.inv.contactId), date: d.inv.date,
    due: d.inv.credit ? undefined : d.inv.dueDate, currency: d.inv.currency, total: m(d.totals.total, d.inv.currency), owing: d.inv.status === 'approved' ? m(d.outstanding, d.inv.currency) : undefined,
    state: stateOf(d), part_paid: d.state === 'part' || undefined, repeating: d.inv.recurringId ? true : undefined });
  const docs = [...analysis.docs.values()];

  switch (name) {
    case 'get_overview': {
      const bal = balances(journals, { to: today });
      const count = (kind) => { const o = {}; for (const d of docs.filter((x) => x.inv.kind === kind)) o[stateOf(d)] = (o[stateOf(d)] || 0) + 1; return o; };
      const ar = aged(company, analysis, 'sale', today), ap = aged(company, analysis, 'bill', today);
      const pl = profitAndLoss(company, journals, fyStart(today, s.fyStartMonth), today);
      const checks = runChecks(company, analysis, journals, today);
      return {
        company: company.name, today, home_currency: B, financial_year_starts_month: s.fyStartMonth, lock_date: s.lockDate || 'not set',
        tax_rates: s.taxRates.map((t) => `${t.name} ${t.rate}%`), payment_terms_days: s.paymentTermsDays,
        bank_accounts: company.accounts.filter((a) => a.type === 'bank' && !a.archived).map((a) => { const cur = bankCurrency(company, a.id), x = bal.get(a.id) || { amount: 0, f: 0 };
          return { name: a.name, currency: cur, balance: m(x.f, cur), balance_in_home_currency: cur === B ? undefined : m(x.amount), unreconciled_lines: company.bankLines.filter((l) => l.bankAccountId === a.id && !l.matches?.length).length }; }),
        invoices_by_state: count('sale'), bills_by_state: count('bill'),
        owed_to_you: m(ar.total), of_which_overdue: m(ar.total - ar.buckets[0]), you_owe: m(ap.total), of_which_overdue_to_suppliers: m(ap.total - ap.buckets[0]),
        this_financial_year: { income: m(pl.revenue.total + pl.other.total), costs: m(pl.direct.total + pl.expense.total), profit: m(pl.netProfit) },
        contacts: company.contacts.length, repeating_rules: company.recurring.length, manual_journals: company.journals.length,
        check_findings: { problem: checks.filter((c) => c.severity === 'problem').length, check: checks.filter((c) => c.severity === 'check').length, info: checks.filter((c) => c.severity === 'info').length },
      };
    }
    case 'run_checks': {
      const findings = runChecks(company, analysis, journals, today);
      return { today, findings, note: findings.length ? undefined : 'No issues found by the automatic checks. They cover common mistakes only, not everything an accountant would review.' };
    }
    case 'get_report': {
      const line = (r) => ({ account: `${r.account.code || ''} ${r.account.name}`.trim(), amount: m(r.amount) });
      if (input.report === 'pnl') {
        const r = profitAndLoss(company, journals, from, to);
        return { report: 'Profit and loss', from, to, currency: B, revenue: r.revenue.rows.map(line), cost_of_sales: r.direct.rows.map(line), gross_profit: m(r.grossProfit),
          operating_expenses: r.expense.rows.map(line), other_income: r.other.rows.map(line), net_profit: m(r.netProfit) };
      }
      if (input.report === 'balance') {
        const r = balanceSheet(company, journals, to);
        const sec = (x) => ({ section: x.label, rows: x.rows.map(line), total: m(x.total) });
        return { report: 'Balance sheet', as_at: to, currency: B, assets: r.assets.map(sec), liabilities: r.liabilities.map(sec), net_assets: m(r.netAssets), equity: sec(r.equity) };
      }
      if (input.report === 'trial') {
        const r = trialBalance(company, journals, to);
        return { report: 'Trial balance', as_at: to, currency: B, rows: r.rows.map((x) => ({ account: `${x.account.code} ${x.account.name}`, debit: x.debit ? m(x.debit) : undefined, credit: x.credit ? m(x.credit) : undefined })), total_debit: m(r.debit), total_credit: m(r.credit) };
      }
      if (input.report === 'receivables' || input.report === 'payables') {
        const r = aged(company, analysis, input.report === 'receivables' ? 'sale' : 'bill', to);
        return { report: input.report === 'receivables' ? 'Aged receivables' : 'Aged payables', as_at: to, currency: B, buckets: AGE_BUCKETS,
          ...cap(r.rows.map((x) => ({ contact: x.name, by_bucket: x.buckets.map((b) => m(b)), total: m(x.total), documents: x.docs.map((d) => `${d.inv.number || '(none)'} ${m(d.amount)}${d.late > 0 ? ` ${d.late}d late` : ''}`) }))), total: m(r.total) };
      }
      const r = taxSummary(company, journals, from, to);
      return { report: 'Tax summary', from, to, currency: B, rows: r.rows.map((x) => ({ rate: `${x.rate.name} ${x.rate.rate}%`, sales_net: m(x.sales.net), tax_on_sales: m(x.sales.tax), purchases_net: m(x.purchases.net), tax_on_purchases: m(x.purchases.tax) })),
        tax_collected: m(r.collected), tax_paid: m(r.paid), net_tax_to_pay: m(r.payable), note: s.taxRates.length ? undefined : 'This company has no tax rates set up.' };
    }
    case 'list_documents': {
      const kind = input.kind === 'invoice' ? 'sale' : 'bill', want = input.state || 'all', needle = (input.contact || '').toLowerCase();
      const rows = docs.filter((d) => d.inv.kind === kind && (want === 'all' || stateOf(d) === want || (want === 'owing' && ['overdue', 'credit not yet used'].includes(stateOf(d)))) && (!needle || contact(d.inv.contactId).toLowerCase().includes(needle)))
        .sort((a, b) => (a.inv.date < b.inv.date ? 1 : -1)).map(summary);
      return cap(rows);
    }
    case 'get_document': {
      const n = (input.number || '').trim().toLowerCase(), who = (input.contact || '').trim().toLowerCase();
      if (!n && !(who && input.on)) return { error: 'Give a number, or a contact and a date.' };
      const hits = docs.filter((d) => (n ? (d.inv.number || '').toLowerCase() === n : contact(d.inv.contactId).toLowerCase().includes(who) && d.inv.date === input.on));
      if (!hits.length) return { error: `No such document. Use list_documents to find it.` };
      return { documents: hits.slice(0, 5).map((d) => ({
        ...summary(d), reference: d.inv.reference || undefined, exchange_rate_to_home: d.inv.currency === B ? undefined : d.inv.rate, amounts_are: d.inv.taxMode || 'exclusive',
        lines: d.inv.lines.map((l, i) => ({ description: l.description, quantity: l.qty, unit_price: m(l.unitPrice, d.inv.currency), amount: m(lineEntered(l), d.inv.currency), account: acctName(l.accountId),
          tax_rate: s.taxRates.find((t) => t.id === l.taxRateId)?.name, tax: d.totals.lines[i].tax ? m(d.totals.lines[i].tax, d.inv.currency) : undefined })),
        net: m(d.totals.net, d.inv.currency), tax: m(d.totals.tax, d.inv.currency), value_in_home_currency: m(d.baseTotal),
        payments_and_credits: d.settlements.map((x) => ({ date: x.date, amount: m(x.amount, d.inv.currency), type: x.id[0] === 'p' ? 'payment' : 'credit applied' })),
        emailed: d.inv.sentAt ? d.inv.sentAt.slice(0, 10) : undefined, read_from_file: d.inv.readInfo ? d.inv.readInfo.fileName : undefined,
      })) };
    }
    case 'list_accounts': {
      const bal = balances(journals, { to: today });
      return { currency: B, as_at: today, rows: [...company.accounts].sort((a, b) => a.code.localeCompare(b.code)).map((a) => {
        const v = bal.get(a.id)?.amount || 0, debitSide = ['asset', 'expense'].includes(TYPES[a.type].cls);
        return { code: a.code, name: a.name, type: TYPES[a.type].label, balance: m(debitSide ? v : -v), normal_side: debitSide ? 'debit' : 'credit', system: a.system || undefined, archived: a.archived || undefined, currency: a.currency && a.currency !== B ? a.currency : undefined };
      }), note: 'Balances are all-time to date; income and cost accounts are not reset at year end in this list.' };
    }
    case 'account_transactions': {
      const q = input.account.trim().toLowerCase();
      const a = company.accounts.find((x) => x.code === input.account.trim()) || company.accounts.find((x) => x.name.toLowerCase() === q) || company.accounts.find((x) => x.name.toLowerCase().includes(q));
      if (!a) return { error: `No account matches "${input.account}". Use list_accounts.` };
      const t = accountTransactions(journals, a.id, input.from || null, to);
      const rows = t.rows.map((r) => ({ date: r.date, entry: r.narration, contact: contact(r.journal.contactId) || undefined, note: r.note || undefined, debit: r.amount > 0 ? m(r.amount) : undefined, credit: r.amount < 0 ? m(-r.amount) : undefined, balance: m(r.balance) }));
      return { account: `${a.code} ${a.name}`, currency: B, from: input.from || 'start', to, opening: m(t.opening), closing: m(t.closing), ...(rows.length > CAP ? { rows: rows.slice(-CAP), truncated: true, total_rows: rows.length, showing: 'latest' } : { rows }) };
    }
    case 'list_bank_lines': {
      const banks = company.accounts.filter((x) => x.type === 'bank');
      const q = (input.bank || '').trim().toLowerCase();
      const b = q ? banks.find((x) => x.code === q || x.name.toLowerCase().includes(q)) : banks.length === 1 ? banks[0] : null;
      if (!b) return { error: banks.length ? `Say which bank account: ${banks.map((x) => x.name).join(', ')}.` : 'This company has no bank accounts.' };
      const cur = bankCurrency(company, b.id);
      const rows = company.bankLines.filter((l) => l.bankAccountId === b.id && ((input.state || 'unreconciled') === 'all' || !l.matches?.length))
        .sort((x, y) => (x.date < y.date ? 1 : -1)).map((l) => ({ date: l.date, description: l.description, reference: l.reference || undefined, amount: m(l.amount, cur), reconciled: !!l.matches?.length }));
      return { bank: b.name, currency: cur, ...cap(rows) };
    }
    case 'list_contacts': {
      const owed = new Map();
      for (const d of docs) { if (d.inv.status !== 'approved') continue; const k = d.inv.contactId + d.inv.kind; owed.set(k, (owed.get(k) || 0) + (d.inv.credit ? -1 : 1) * (d.baseTotal - d.settlements.reduce((t, x) => t + x.base, 0))); }
      return { currency: B, ...cap(company.contacts.map((c) => ({ name: c.name, company: c.company || undefined, recipient: c.recipient || undefined, has_email: !!c.email, owes_you: owed.get(c.id + 'sale') ? m(owed.get(c.id + 'sale')) : undefined, you_owe: owed.get(c.id + 'bill') ? m(owed.get(c.id + 'bill')) : undefined }))) };
    }
    case 'list_repeating':
      return { rows: company.recurring.map((r) => ({ contact: contact(r.template.contactId), type: r.template.kind === 'sale' ? 'invoice' : 'bill', every: `${r.every} ${r.unit}${r.every > 1 ? 's' : ''}`, next_date: r.nextDate, end_date: r.endDate || undefined,
        active: r.active, creates_as: r.createAs, emails_automatically: !!r.autoEmail, currency: r.template.currency, amount: m(docTotals(r.template, s.taxRates).total, r.template.currency) })) };
    default:
      return { error: `No such tool: ${name}` };
  }
}

// ---- the conversation as the API wants it ----

export const MAX_HELPER_IMAGES = 4;   // per question
const IMAGE_TURNS_KEPT = 2;           // older pictures are dropped from what is sent, to keep each question small

// history: [{ role, text, images?: [{ mime, base64 }] }], ending with the new question.
// Pictures go first, then the words. Only the newest picture-bearing questions still carry their pictures;
// earlier ones say that a picture was there, so the thread still reads right.
export function helperMessages(history, screen) {
  const first = history.findIndex((t) => t.role === 'user'); // the API needs a user turn first
  const turns = first < 0 ? [] : history.slice(first);
  const withPics = turns.map((t, i) => (t.role === 'user' && t.images?.length ? i : -1)).filter((i) => i >= 0);
  const keep = new Set(withPics.slice(-IMAGE_TURNS_KEPT));
  return turns.map((t, i) => {
    const last = i === turns.length - 1;
    const n = t.role === 'user' ? t.images?.length || 0 : 0;
    let text = t.text || (n ? 'Please look at the attached picture.' : '');
    if (n && !keep.has(i)) text += `\n\n(${n} picture${n === 1 ? ' was' : 's were'} attached here earlier and ${n === 1 ? 'is' : 'are'} no longer included.)`;
    if (last && screen) text += `\n\n(I am on the ${screen} page.)`;
    if (!n || !keep.has(i)) return { role: t.role, content: text };
    return { role: t.role, content: [
      ...t.images.slice(0, MAX_HELPER_IMAGES).map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.base64 } })),
      { type: 'text', text },
    ] };
  });
}
