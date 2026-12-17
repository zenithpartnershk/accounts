import test from 'node:test';
import assert from 'node:assert/strict';
import { runChecks } from '../js/core/checks.js';
import { TOOLS, runTool, validateInput, helperMessages, MAX_HELPER_IMAGES } from '../js/core/helpertools.js';
import { analyse, buildJournals } from '../js/core/posting.js';
import { newCompany } from '../js/store/schema.js';

const acc = (c, code) => c.accounts.find((a) => a.code === code).id;
const TODAY = '2026-12-01';
function books() {
  const c = newCompany({ name: 'Test Co', baseCurrency: 'HKD', fyStartMonth: 4 });
  c.accounts.push({ id: 'bank', code: '1000', name: 'HKD Bank', type: 'bank', currency: 'HKD' });
  c.contacts.push({ id: 'cust', name: 'Acme Ltd', email: 'a@acme.example' }, { id: 'supp', name: 'Paper Supplies' });
  const inv = (o) => ({ kind: 'sale', credit: false, contactId: 'cust', date: '2026-11-01', dueDate: '2026-11-15', currency: 'HKD', rate: '1', status: 'approved', taxMode: 'none',
    lines: [{ description: 'Work', qty: '1', unitPrice: 100000, accountId: acc(c, '4000') }], ...o });
  c.invoices.push(inv({ id: 'i1', number: 'INV-0001' }));
  return { c, inv };
}
const ctx = (c) => { const analysis = analyse(c); return { company: c, analysis, journals: buildJournals(c, analysis), today: TODAY }; };
const titles = (c) => { const x = ctx(c); return runChecks(x.company, x.analysis, x.journals, TODAY).map((f) => `${f.severity}: ${f.title}`); };

test('checks: clean books raise only what is true', () => {
  const { c } = books();
  assert.deepEqual(titles(c), ['check: Customers are late paying HKD 1,000.00']);
  c.payments.push({ id: 'p', invoiceId: 'i1', date: '2026-11-10', bankAccountId: 'bank', amount: 100000, bankAmount: 100000, baseAmount: 100000 });
  assert.deepEqual(titles(c), ['info: No bank statement has been imported for HKD Bank']);
});

test('checks: common mistakes are found', () => {
  const { c, inv } = books();
  // sale coded to a cost account; bill coded to income; bill line straight to the bank
  c.invoices.push(inv({ id: 'i2', number: 'INV-0002', lines: [{ description: 'Oops', qty: '1', unitPrice: 5000, accountId: acc(c, '6250') }] }));
  c.invoices.push(inv({ id: 'b1', kind: 'bill', contactId: 'supp', number: 'B-1', lines: [{ description: 'Paper', qty: '1', unitPrice: 2000, accountId: acc(c, '4000') }] }));
  c.invoices.push(inv({ id: 'b2', kind: 'bill', contactId: 'supp', number: 'B-2', date: '2026-11-02', lines: [{ description: 'Paid already', qty: '1', unitPrice: 3000, accountId: 'bank' }] }));
  // foreign at rate 1, a duplicate bill, an old draft, a payment before its invoice
  c.invoices.push(inv({ id: 'i3', number: 'INV-0003', currency: 'USD', rate: '1' }));
  c.invoices.push(inv({ id: 'b3', kind: 'bill', contactId: 'supp', number: 'b-1', date: '2026-11-05', lines: [{ description: 'Paper', qty: '1', unitPrice: 2000, accountId: acc(c, '6200') }] }));
  c.invoices.push(inv({ id: 'd1', number: '', status: 'draft', date: '2026-09-01' }));
  c.payments.push({ id: 'p', invoiceId: 'i1', date: '2026-10-01', bankAccountId: 'bank', amount: 1000, bankAmount: 1000, baseAmount: 1000 });
  // unreconciled bank line, journal to AR, repeating rule emailing a contact with no email
  c.bankLines.push({ id: 'l1', bankAccountId: 'bank', date: '2026-09-15', amount: -4500, description: 'POS 1 CAFE', matches: [] });
  c.journals.push({ id: 'j1', date: '2026-11-20', narration: 'Fix', lines: [{ accountId: acc(c, '1100'), debit: 500 }, { accountId: acc(c, '4000'), credit: 500 }] });
  c.recurring.push({ id: 'r', active: true, autoEmail: true, unit: 'month', every: 1, nextDate: '2026-12-15', createAs: 'approved', template: { kind: 'sale', contactId: 'supp', currency: 'HKD', rate: '1', taxMode: 'none', lines: [] } });

  const x = ctx(c);
  const found = runChecks(x.company, x.analysis, x.journals, TODAY);
  const has = (re) => found.find((f) => re.test(f.title));
  assert.ok(has(/wrong kind of account/).examples.some((e) => /INV-0002.*6250 Rent/.test(e)));
  assert.ok(has(/wrong kind of account/).examples.some((e) => /B-1.*4000 Sales/.test(e)));
  assert.ok(has(/straight to a bank or control account/).examples[0].includes('B-2'));
  assert.ok(has(/exchange rate of 1/).examples[0].includes('INV-0003'));
  assert.ok(has(/entered twice/));
  assert.ok(has(/draft.*over 30 days/));
  assert.ok(has(/Payments dated before/));
  assert.equal(has(/not reconciled in HKD Bank/).severity, 'check'); // over 45 days old
  assert.ok(has(/Manual journals posted to Accounts Receivable/));
  assert.ok(has(/email a contact with no email address/));
  assert.equal(found[0].severity, 'problem'); // worst first
  assert.ok(found.every((f) => f.examples.length <= 6));
});

test('tools: schemas are closed and inputs are validated', () => {
  for (const t of TOOLS) {
    assert.equal(t.input_schema.additionalProperties, false);
    assert.equal(t.eager_input_streaming, true);
  }
  const report = TOOLS.find((t) => t.name === 'get_report');
  assert.equal(validateInput(report, { report: 'pnl' }), null);
  assert.match(validateInput(report, {}), /missing "report"/);
  assert.match(validateInput(report, { report: 'everything' }), /must be one of/);
  assert.match(validateInput(report, { report: 'pnl', from: 'last year' }), /must be a date/);
  assert.match(validateInput(report, { report: 'pnl', evil: 'x' }), /unknown field/);
  assert.match(validateInput(report, { report: 5 }), /must be text/);
  const { c } = books();
  assert.match(runTool('delete_everything', {}, ctx(c)).error, /No such tool/);
  assert.match(runTool('get_report', { report: 'nope' }, ctx(c)).error, /Invalid input/);
});

test('tools: figures match the books and nothing is changed', () => {
  const { c, inv } = books();
  c.invoices.push(inv({ id: 'b1', kind: 'bill', contactId: 'supp', number: 'B-1', date: '2026-11-03', dueDate: '2026-12-20', lines: [{ description: 'Paper', qty: '2', unitPrice: 2500, accountId: acc(c, '6200') }] }));
  c.payments.push({ id: 'p', invoiceId: 'i1', date: '2026-11-10', bankAccountId: 'bank', amount: 40000, bankAmount: 40000, baseAmount: 40000 });
  c.bankLines.push({ id: 'l1', bankAccountId: 'bank', date: '2026-11-10', amount: 40000, description: 'ACME', matches: [] });
  const before = JSON.stringify(c);
  const x = ctx(c);

  const o = runTool('get_overview', {}, x);
  assert.equal(o.home_currency, 'HKD');
  assert.equal(o.owed_to_you, '600.00');
  assert.equal(o.you_owe, '50.00');
  assert.deepEqual(o.invoices_by_state, { overdue: 1 });
  assert.deepEqual(o.bank_accounts, [{ name: 'HKD Bank', currency: 'HKD', balance: '400.00', balance_in_home_currency: undefined, unreconciled_lines: 1 }]);
  assert.equal(o.this_financial_year.profit, '950.00');

  const pnl = runTool('get_report', { report: 'pnl' }, x);
  assert.equal(pnl.net_profit, '950.00');
  assert.deepEqual(pnl.operating_expenses, [{ account: '6200 Office Expenses', amount: '50.00' }]);
  const tb = runTool('get_report', { report: 'trial' }, x);
  assert.equal(tb.total_debit, tb.total_credit);
  assert.equal(runTool('get_report', { report: 'receivables' }, x).total, '600.00');

  assert.deepEqual(runTool('list_documents', { kind: 'invoice', state: 'owing' }, x).rows.map((r) => [r.number, r.owing, r.state]), [['INV-0001', '600.00', 'overdue']]);
  assert.equal(runTool('list_documents', { kind: 'bill', contact: 'paper' }, x).rows.length, 1);
  const doc = runTool('get_document', { number: 'inv-0001' }, x).documents[0];
  assert.equal(doc.lines[0].account, '4000 Sales');
  assert.deepEqual(doc.payments_and_credits, [{ date: '2026-11-10', amount: '400.00', type: 'payment' }]);
  assert.match(runTool('get_document', { number: 'NOPE' }, x).error, /No such document/);
  assert.match(runTool('get_document', {}, x).error, /Give a number, or a contact and a date/);
  assert.equal(runTool('get_document', { contact: 'paper', on: '2026-11-03' }, x).documents[0].number, 'B-1'); // found without a number

  const tx = runTool('account_transactions', { account: 'office' }, x);
  assert.equal(tx.account, '6200 Office Expenses');
  assert.equal(tx.closing, '50.00');
  assert.equal(runTool('list_bank_lines', {}, x).rows[0].reconciled, false);
  assert.equal(runTool('list_accounts', {}, x).rows.find((r) => r.code === '4000').balance, '1000.00');
  assert.deepEqual(runTool('list_contacts', {}, x).rows.find((r) => r.name === 'Acme Ltd'), { name: 'Acme Ltd', company: undefined, recipient: undefined, has_email: true, owes_you: '600.00', you_owe: undefined });
  assert.ok(runTool('run_checks', {}, x).findings.length > 0);

  assert.equal(JSON.stringify(c), before); // read-only
  // long lists are capped
  for (let i = 0; i < 80; i++) c.invoices.push(inv({ id: 'x' + i, number: 'X-' + i }));
  const many = runTool('list_documents', { kind: 'invoice' }, ctx(c));
  assert.equal(many.rows.length, 60);
  assert.equal(many.truncated, true);
});

test('helper conversation: pictures go before the words, and only recent ones are sent again', () => {
  const pic = (n) => ({ name: `p${n}.png`, mime: 'image/jpeg', base64: `DATA${n}`, url: 'data:image/jpeg;base64,x' });
  // Plain text stays a plain string, with the page named on the last question only.
  assert.deepEqual(helperMessages([{ role: 'assistant', text: 'stray' }, { role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Yes?' }, { role: 'user', text: 'How?' }], 'Bills'),
    [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Yes?' }, { role: 'user', content: 'How?\n\n(I am on the Bills page.)' }]);
  assert.deepEqual(helperMessages([], 'Bills'), []);
  const one = helperMessages([{ role: 'user', text: 'What is this?', images: [pic(1), pic(2)] }], 'Bank');
  assert.deepEqual(one[0].content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'DATA1' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'DATA2' } },
    { type: 'text', text: 'What is this?\n\n(I am on the Bank page.)' }]);
  assert.ok(!JSON.stringify(one).includes('"url"'), 'the preview copy is not sent');
  // A picture with no words still asks something.
  assert.equal(helperMessages([{ role: 'user', text: '', images: [pic(1)] }])[0].content.at(-1).text, 'Please look at the attached picture.');
  // Never more than the limit in one question.
  assert.equal(helperMessages([{ role: 'user', text: 'x', images: Array.from({ length: 9 }, (_, i) => pic(i)) }])[0].content.filter((b) => b.type === 'image').length, MAX_HELPER_IMAGES);
  // Three questions with pictures: the oldest keeps its words and a note, the newest two keep their pictures.
  const long = helperMessages([
    { role: 'user', text: 'first', images: [pic(1)] }, { role: 'assistant', text: 'a' },
    { role: 'user', text: 'second', images: [pic(2), pic(3)] }, { role: 'assistant', text: 'b' },
    { role: 'user', text: 'no picture' }, { role: 'assistant', text: 'c' },
    { role: 'user', text: 'third', images: [pic(4)] }]);
  assert.equal(long[0].content, 'first\n\n(1 picture was attached here earlier and is no longer included.)');
  assert.equal(long[2].content[0].source.data, 'DATA2');
  assert.equal(long[4].content, 'no picture');
  assert.equal(long[6].content[0].source.data, 'DATA4');
  assert.ok(!JSON.stringify(long).includes('DATA1'));
});
