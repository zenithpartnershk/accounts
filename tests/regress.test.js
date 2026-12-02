// One test per bug found in review or UAT, so none of them comes back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount } from '../js/core/money.js';
import { lineEntered, docTotals } from '../js/core/tax.js';
import { analyse, buildJournals } from '../js/core/posting.js';
import { balances, accountTransactions } from '../js/core/reports.js';
import { toCsv, parseCsv, rowsToLines, guessMapping } from '../js/core/csv.js';
import { parseBillText } from '../js/core/billparse.js';
import { contactForLine } from '../js/core/suggest.js';
import { suggest } from '../js/core/matching.js';
import { hasName } from '../js/core/names.js';
import { runChecks } from '../js/core/checks.js';
import { createSync } from '../js/store/sync.js';
import { newCompany } from '../js/store/schema.js';

const acc = (c, code) => c.accounts.find((a) => a.code === code).id;
function co() {
  const c = newCompany({ name: 'Co', baseCurrency: 'HKD' });
  c.accounts.push({ id: 'bank', code: '1000', name: 'HSBC', type: 'bank', currency: 'HKD' }, { id: 'usd', code: '1010', name: 'USD', type: 'bank', currency: 'USD' });
  return c;
}

test('amounts with a decimal comma', () => {
  assert.equal(parseAmount('12,50', 'EUR'), 1250);
  assert.equal(parseAmount('1.234,56', 'EUR'), 123456);
  assert.equal(parseAmount('-3,5', 'EUR'), -350);
  assert.equal(parseAmount('1,234.56', 'EUR'), 123456);   // unchanged
  assert.equal(parseAmount('1,250', 'EUR'), 125000);      // three digits after a lone comma: thousands
  assert.equal(parseAmount('1,234,567', 'EUR'), 123456700);
  const rows = parseCsv('Datum;Text;Betrag\n01.12.2026;Miete;-1.250,00\n02.12.2026;Kaffee;-3,50');
  assert.deepEqual(rowsToLines(rows, { ...guessMapping(rows), date: 0, description: [1], amount: 2 }, 'EUR').lines.map((l) => l.amount), [-125000, -350]);
});

test('a journal to a home-currency bank account moves the bank balance shown', () => {
  const c = co();
  c.journals.push({ id: 'j', date: '2026-01-01', narration: 'Opening', lines: [{ accountId: 'bank', debit: 5000000 }, { accountId: acc(c, '3200'), credit: 5000000 }] });
  c.journals.push({ id: 'k', date: '2026-01-02', narration: 'Revalue', lines: [{ accountId: 'usd', debit: 700 }, { accountId: acc(c, '6900'), credit: 700 }] });
  c.bankTxns.push({ id: 't', kind: 'spend', bankAccountId: 'bank', date: '2026-01-03', rate: '1', taxMode: 'none', lines: [{ amount: 1000000, accountId: acc(c, '6250') }] });
  const a = analyse(c), j = buildJournals(c, a), b = balances(j);
  assert.deepEqual(b.get('bank'), { amount: 4000000, f: 4000000 });
  assert.deepEqual(b.get('usd'), { amount: 700, f: 0 }); // foreign bank: home value only
  assert.equal(accountTransactions(j, 'bank', null, null).closingF, 4000000);
  assert.ok(!runChecks(c, a, j, '2026-02-01').some((f) => /negative balance/.test(f.title)));
});

test('half-typed quantities and blank rates do not break the books', () => {
  for (const qty of ['.', '-', '', 'abc', undefined]) assert.equal(lineEntered({ qty, unitPrice: 500 }), 0);
  assert.equal(lineEntered({ qty: '1,5', unitPrice: 1000 }), 1500);   // one and a half, as a comma-decimal keyboard types it
  assert.equal(lineEntered({ qty: '1,234.5', unitPrice: 100 }), 123450); // with a dot present, the comma is a thousands mark
  const c = co();
  c.contacts.push({ id: 'k', name: 'K' });
  c.invoices.push({ id: 'd', kind: 'bill', credit: false, contactId: 'k', date: '2026-01-01', currency: 'USD', rate: '', status: 'draft', taxMode: 'none', lines: [{ qty: '.', unitPrice: 100, accountId: acc(c, '6250') }] });
  const a = analyse(c);
  assert.equal(a.docs.get('d').baseTotal, 0);
  assert.equal(buildJournals(c, a).length, 0);
  assert.equal(docTotals(c.invoices[0], []).total, 0);
});

test('names match on whole words only', () => {
  assert.equal(hasName('POS BANANA REPUBLIC 4411', 'Ana'), false);
  assert.equal(hasName('fps ana lee ref1', 'Ana Lee'), true);
  assert.equal(hasName('PAYMENT ACME  LTD.', 'Acme Ltd'), true);
  assert.equal(hasName('x', 'ab'), false);
  assert.equal(hasName('pay a+b (hk) co', 'A+B (HK) Co'), true); // punctuation in names is safe
  const c = co();
  c.contacts.push({ id: 'ana', name: 'Ana' });
  assert.equal(contactForLine(c, { id: 'l', description: 'POS BANANA REPUBLIC 4411', amount: -100 }).contactId, undefined);
  assert.notEqual(parseBillText('Banana Republic\nTotal 10.00', { contacts: c.contacts, baseCurrency: 'HKD' }).supplierName, 'Ana');
  c.invoices.push({ id: 'i', kind: 'sale', credit: false, number: 'INV-1', contactId: 'ana', date: '2026-01-01', dueDate: '2026-01-31', currency: 'HKD', rate: '1', status: 'approved', taxMode: 'none', lines: [{ qty: '1', unitPrice: 5000, accountId: acc(c, '4000') }] });
  const idea = suggest(c, analyse(c), { id: 'l', bankAccountId: 'bank', date: '2026-01-05', amount: 9900, description: 'BANANA INV-12', reference: '' })[0];
  assert.equal(idea.score, 0); // neither the contact nor the number is really there
});

test('bill parser: tax line, issue date, decimal comma, spaces', () => {
  const ctx = { contacts: [], baseCurrency: 'SGD' };
  const a = parseBillText('Acme Pte Ltd\nSubtotal 1,000.00\nGST 9% 90.00\nTotal incl. GST SGD 1,090.00', ctx);
  assert.equal(a.tax, '90.00');
  assert.equal(a.total, '1090.00');
  const b = parseBillText('Acme\nDue Date: 30/04/2026\nInvoice Date: 31/03/2026\nTotal 5.00', ctx);
  assert.equal(b.date, '2026-03-31');
  assert.equal(b.dueDate, '2026-04-30');
  const d = parseBillText('Acme\nPayment due 30/04/2026\nDate 31/03/2026\nTotal 5.00', ctx);
  assert.equal(d.date, '2026-03-31');
  assert.equal(parseBillText('Acme GmbH\nTotal EUR 1.234,56', ctx).total, '1234.56');
  assert.equal(parseBillText('Acme\nTotal 2 150.00', ctx).total, '150.00'); // a space is not a thousands mark; the sum check will flag any gap
});

test('exported CSV cannot run formulas', () => {
  const out = toCsv([['=HYPERLINK("http://x","Acme")', '+852 1234', '-12.50', '@cmd', 'Normal']]);
  assert.equal(out, '"\'=HYPERLINK(""http://x"",""Acme"")",\'+852 1234,-12.50,\'@cmd,Normal');
});

test('sync: a change made while an upload is in flight is not lost', async () => {
  const files = new Map(); let n = 0, gate, release;
  const put = (f) => { f.headRevisionId = 'r' + ++n; files.set(f.id, f); return { ...f }; };
  const drive = {
    ensureFolder: async (name) => ([...files.values()].find((f) => f.folder && f.name === name) || put({ id: 'd' + ++n, name, folder: true })).id,
    listCompanyFiles: async () => [...files.values()].filter((f) => !f.folder).map((f) => ({ ...f })),
    createFile: async (parent, name, companyId, body) => put({ id: 'f' + ++n, name, body, appProperties: { companyId } }),
    updateFile: async (id, name, body) => { if (gate) await gate; return put({ ...files.get(id), name, body }); },
    getFile: async (id) => (files.has(id) ? { ...files.get(id) } : null), download: async (id) => JSON.parse(files.get(id).body), copyFile: async () => ({}),
  };
  const store = new Map();
  const sync = createSync({ drive, meta: { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v); } }, today: () => '2026-12-01' });
  const c = newCompany({ name: 'Co' });
  await sync.push(c);
  const body = () => JSON.parse([...files.values()].find((f) => !f.folder).body).name;

  await sync.markDirty(c.id);
  gate = new Promise((r) => { release = r; });
  const first = sync.push({ ...c, name: 'edit 1' });
  await new Promise((r) => setTimeout(r, 5));
  await sync.markDirty(c.id);             // the second edit lands mid-upload
  release(); gate = null;
  assert.equal((await first).status, 'saved');
  assert.equal((await sync.getState(c.id)).dirty, true);
  assert.equal((await sync.push({ ...c, name: 'edit 2' })).status, 'saved');
  assert.equal(body(), 'edit 2');
  assert.equal((await sync.getState(c.id)).dirty, false);
  assert.equal((await sync.push({ ...c, name: 'edit 2' })).status, 'clean');
});

// ---- several payment accounts on an invoice; company and recipient on contacts ----
import { pickPaymentProfiles, paymentText, profileIds, runRecurring } from '../js/core/recurring.js';
import { invoiceHtml, invoiceEmail } from '../js/core/email.js';
import { resolveSupplier } from '../js/core/suggest.js';

test('several payment accounts on one invoice', () => {
  const c = co();
  c.settings.paymentProfiles = [{ id: 'a', name: 'HSBC HKD', currency: 'HKD', text: 'HSBC 111' }, { id: 'b', name: 'FPS', currency: 'HKD', text: 'FPS id 222' },
    { id: 'u', name: 'Citi USD', currency: 'USD', text: 'Citi 333' }, { id: 'x', name: 'Wise', currency: '', text: 'Wise 444' }];
  assert.deepEqual(pickPaymentProfiles(c, 'HKD').map((p) => p.id), ['a', 'b']);
  assert.deepEqual(pickPaymentProfiles(c, 'EUR').map((p) => p.id), ['x']);
  assert.equal(paymentText(c, ['u']), 'Citi 333');                                   // one account: just its text
  assert.equal(paymentText(c, ['b', 'a']), 'HSBC HKD\nHSBC 111\n\nFPS\nFPS id 222');  // several: each under its name, in Settings order
  assert.equal(paymentText(c, ['gone']), '');
  assert.deepEqual(profileIds({ paymentProfileId: 'a' }), ['a']);                    // documents saved before this change
  assert.deepEqual(profileIds({ paymentProfileId: 'none' }), []);

  c.contacts.push({ id: 'k', name: 'K' });
  const tpl = (o) => ({ kind: 'sale', contactId: 'k', currency: 'HKD', rate: '1', taxMode: 'none', dueDays: 0, reference: '', lines: [{ description: 'R', qty: '1', unitPrice: 100, accountId: acc(c, '4000') }], ...o });
  const rule = (id, template) => ({ id, active: true, unit: 'year', every: 1, nextDate: '2026-01-01', anchorDay: 1, createAs: 'draft', template });
  c.recurring.push(rule('auto', tpl({})), rule('none', tpl({ paymentProfileIds: [] })), rule('pick', tpl({ paymentProfileIds: ['a', 'u'] })), rule('old', tpl({ paymentProfileId: 'b' })), rule('oldnone', tpl({ paymentProfileId: 'none' })));
  let n = 0;
  runRecurring(c, '2026-01-01', () => 'i' + ++n);
  assert.deepEqual(c.invoices.map((i) => i.paymentProfileIds), [['a', 'b'], undefined, ['a', 'u'], ['b'], undefined]);
  assert.equal(c.invoices[2].paymentDetails, 'HSBC HKD\nHSBC 111\n\nCiti USD\nCiti 333');
  assert.equal(c.invoices[1].paymentDetails, undefined);
});

test('contact company and recipient on invoices, emails and matching', () => {
  const c = co();
  c.contacts.push({ id: 'k', name: 'Acme (retainer)', company: 'Acme Holdings Ltd', recipient: 'Jo Tan', email: 'jo@acme.example', address: '1 Road' }, { id: 'p', name: 'Plain Co' });
  const inv = (id, contactId) => ({ id, kind: 'sale', credit: false, number: id, contactId, date: '2026-01-01', dueDate: '2026-01-31', currency: 'HKD', rate: '1', status: 'approved', taxMode: 'none', lines: [{ description: 'x', qty: '1', unitPrice: 5000, accountId: acc(c, '4000') }] });
  c.invoices.push(inv('INV-1', 'k'), inv('INV-2', 'p'));
  const a = analyse(c);
  const page = invoiceHtml(c, a.docs.get('INV-1'));
  assert.ok(page.includes('<div style="font-weight:bold">Acme Holdings Ltd</div><div>Attn: Jo Tan</div>'));
  assert.ok(!page.includes('Acme (retainer)'));
  const plain = invoiceHtml(c, a.docs.get('INV-2'));
  assert.ok(plain.includes('<div style="font-weight:bold">Plain Co</div><div style="color:#444">'));
  assert.ok(invoiceEmail(c, a.docs.get('INV-1')).html.includes('Hi Jo Tan,'));
  assert.ok(invoiceEmail(c, a.docs.get('INV-2')).html.includes('Hi Plain Co,'));
  // the company name is recognised in bank lines and on bills
  assert.equal(contactForLine(c, { id: 'l', description: 'FPS ACME HOLDINGS LTD 123', amount: 5000 }).contactId, 'k');
  assert.equal(suggest(c, a, { id: 'l', bankAccountId: 'bank', date: '2026-01-05', amount: 5000, description: 'ACME HOLDINGS LTD', reference: '' })[0].score, 85);
  assert.deepEqual(resolveSupplier(c, { supplierName: 'Acme Holdings Limited', unsure: [] }), { contactId: 'k' });
});

// ---- second review round ----
import { parseDec, mulDec } from '../js/core/money.js';
import { nameFromBankText } from '../js/core/suggest.js';
import { validateInvoice } from '../js/core/validate.js';
import { runTool } from '../js/core/helpertools.js';

test('decimal commas in quantities, rates and tax percents', () => {
  assert.deepEqual(parseDec('1,5'), { n: 15n, s: 1 });
  assert.deepEqual(parseDec('7,8'), { n: 78n, s: 1 });
  assert.deepEqual(parseDec('1,234.5'), { n: 12345n, s: 1 });
  assert.deepEqual(parseDec('1,234,567'), { n: 1234567n, s: 0 }); // several commas: thousands marks
  assert.equal(mulDec(10000, '0,5'), 5000);
  const c = co(); c.contacts.push({ id: 'k', name: 'K' });
  const inv = { id: 'i', kind: 'sale', credit: false, contactId: 'k', date: '2026-01-01', currency: 'USD', rate: '7,8', status: 'approved', taxMode: 'none', lines: [{ qty: '2,5', unitPrice: 10000, accountId: acc(c, '4000') }] };
  validateInvoice(c, inv);
  c.invoices.push(inv);
  assert.equal(analyse(c).docs.get('i').baseTotal, 195000); // 2.5 x 100.00 USD x 7.8
});

test('amounts: currency-aware decimal marks', () => {
  assert.equal(parseAmount('0,125', 'KWD'), 125);        // 0.125 dinar
  assert.equal(parseAmount('12,500', 'KWD'), 12500);     // 12.500 dinar: three decimals
  assert.equal(parseAmount('12,500', 'USD'), 1250000);   // twelve thousand five hundred dollars
  assert.equal(parseAmount('0,125', 'USD'), 13);         // a leading "0," is always a decimal: 0.125 rounds to 0.13
  assert.equal(parseAmount('1.500', 'JPY'), 1500);
  assert.equal(parseAmount('1500', 'JPY'), 1500);
  assert.equal(parseAmount('1.5', 'USD'), 150);
  assert.equal(parseAmount('1.2.3', 'USD'), null);
  for (const [text, want] of [['1,5', 150], ['0,5', 50], ['1,00', 100], ['12,345', 1234500], ['1,234.56', 123456], ['1.234,56', 123456], ['(12,50)', -1250], ['-3,5', -350]]) assert.equal(parseAmount(text, 'EUR'), want, text);
  // one convention per CSV file
  const euro = parseCsv('Datum;Text;Betrag\n01.12.2026;A;1.234,56\n02.12.2026;B;-1.000\n03.12.2026;C;12');
  assert.deepEqual(rowsToLines(euro, { ...guessMapping(euro), date: 0, description: [1], amount: 2 }, 'EUR').lines.map((l) => l.amount), [123456, -100000, 1200]);
  const us = parseCsv('Date,Text,Amount\n01/12/2026,A,"1,234.56"\n02/12/2026,B,-1.000\n03/12/2026,C,12');
  assert.deepEqual(rowsToLines(us, { ...guessMapping(us), date: 0, description: [1], amount: 2 }, 'USD').lines.map((l) => l.amount), [123456, -100, 1200]);
});

test('bank-line names: junk is never "sure"', () => {
  for (const text of ['PAYMENT THANK YOU', 'ATM WITHDRAWAL CENTRAL HK', 'CHEQUE DEPOSIT QUEENS ROAD', 'OPENING BALANCE', 'BALANCE BROUGHT FORWARD', 'FX CONVERSION USD HKD', 'STRIPE PAYOUT', 'DIRECT DEBIT HMRC VAT', 'POS 4421 STARBUCKS']) {
    assert.equal(nameFromBankText(text).sure, false, text);
  }
  assert.equal(nameFromBankText('PAYMENT THANK YOU').name, '');
  assert.equal(nameFromBankText('OPENING BALANCE').name, '');
  assert.deepEqual(nameFromBankText('FPS TRANSFER BRIGHT SIGNS LTD 20261201 REF77'), { name: 'Bright Signs Ltd', sure: true }); // company ending
  assert.deepEqual(nameFromBankText('Payment from John Smith'), { name: 'John Smith', sure: true });                              // payer marked
  assert.equal(nameFromBankText('JOHN SMITH 1234').sure, false);                                                                 // no ending, no marker: a guess
});

test('supplier: Group or Company is not the same business; names under "Bill to" are not the supplier', () => {
  const c = co();
  c.contacts.push({ id: 'g', name: 'ABC Group' }, { id: 'j', name: 'John Tan' }, { id: 'l', name: 'Lee Trading Ltd' });
  for (const name of ['ABC Company Limited', 'ABC Co', 'ABC Holdings']) {
    const r = resolveSupplier(c, { supplierName: name, unsure: [] });
    assert.equal(r.contactId, undefined, name);
    assert.equal(r.similarId, 'g', name);
  }
  assert.deepEqual(resolveSupplier(c, { supplierName: 'LEE TRADING LIMITED', unsure: [] }), { contactId: 'l' });
  const ctx = { contacts: c.contacts, baseCurrency: 'HKD' };
  const a = parseBillText('Bright Print Co\nInvoice No: 5\nBill to: John Tan\nTotal 10.00', ctx);
  assert.equal(a.supplierName, 'Bright Print Co');
  const b = parseBillText('Bright Print Co\nBill to:\nJohn Tan\nTotal 10.00', ctx);
  assert.equal(b.supplierName, 'Bright Print Co');
  const far = parseBillText(['Some Header', '1', '2', '3', '4', '5', '6', '7', '8', 'Agent: Lee Trading Ltd', 'Total 10.00'].join('\n'), ctx);
  assert.equal(far.supplierName, 'Lee Trading Ltd');
  assert.ok(far.unsure.includes('supplier')); // named, but far down the page: flagged
  const top = parseBillText('Lee Trading Ltd\nTotal 10.00', ctx);
  assert.ok(!top.unsure.includes('supplier'));
});

test('sync: an edit saved during a download is a conflict, not a loss; meta writes do not interleave', async () => {
  const files = new Map(); let n = 0, gate, release;
  const put = (f) => { f.headRevisionId = 'r' + ++n; files.set(f.id, f); return { ...f }; };
  const drive = {
    ensureFolder: async (name) => ([...files.values()].find((f) => f.folder && f.name === name) || put({ id: 'd' + ++n, name, folder: true })).id,
    listCompanyFiles: async () => [...files.values()].filter((f) => !f.folder).map((f) => ({ ...f })),
    createFile: async (parent, name, companyId, body) => put({ id: 'f' + ++n, name, body, appProperties: { companyId } }),
    updateFile: async (id, name, body) => put({ ...files.get(id), name, body }),
    getFile: async (id) => (files.has(id) ? { ...files.get(id) } : null),
    download: async (id) => { if (gate) await gate; return JSON.parse(files.get(id).body); }, copyFile: async () => ({}),
  };
  const store = new Map();
  const slow = { get: async (k) => { await new Promise((r) => setTimeout(r, 1)); return store.get(k); }, set: async (k, v) => { await new Promise((r) => setTimeout(r, 1)); store.set(k, v); } };
  const sync = createSync({ drive, meta: slow, today: () => '2026-12-01' });
  const c = newCompany({ name: 'Co' });
  await sync.push(c);
  const file = [...files.values()].find((f) => !f.folder);
  put({ ...file, body: JSON.stringify({ ...c, name: 'changed elsewhere' }) });

  gate = new Promise((r) => { release = r; });
  const pulling = sync.pull(c);
  await new Promise((r) => setTimeout(r, 10));
  await sync.markDirty(c.id);         // an edit is saved here while the download is still running
  release(); gate = null;
  assert.equal((await pulling).status, 'conflict');
  assert.equal((await sync.getState(c.id)).dirty, true);

  // many markDirty calls racing an upload never lose the new revision
  await sync.push({ ...c, name: 'mine' }, { force: true });
  const racing = [sync.markDirty(c.id), sync.push({ ...c, name: 'mine 2' }), sync.markDirty(c.id), sync.markDirty(c.id)];
  await Promise.all(racing);
  const head = [...files.values()].find((f) => !f.folder).headRevisionId;
  assert.equal((await sync.getState(c.id)).revision, head);
  assert.notEqual((await sync.push({ ...c, name: 'mine 3' })).status, 'conflict');
});

test('checks and helper: credit notes are not late invoices; foreign bank wording; documents without a number', () => {
  const c = co();
  c.contacts.push({ id: 'k', name: 'Acme Ltd' });
  const inv = (o) => ({ kind: 'sale', credit: false, contactId: 'k', date: '2026-10-01', dueDate: '2026-10-15', currency: 'HKD', rate: '1', status: 'approved', taxMode: 'none', lines: [{ description: 'x', qty: '1', unitPrice: 10000, accountId: acc(c, '4000') }], ...o });
  c.invoices.push(inv({ id: 'i', number: 'INV-1' }), inv({ id: 'cn', number: 'CN-1', credit: true, lines: [{ description: 'c', qty: '1', unitPrice: 5000, accountId: acc(c, '4000') }] }),
    inv({ id: 'nb', kind: 'bill', number: '', date: '2026-11-05', dueDate: '2026-12-31' }));
  c.journals.push({ id: 'j', date: '2026-10-01', narration: 'USD opening', lines: [{ accountId: 'usd', debit: 780000 }, { accountId: acc(c, '3200'), credit: 780000 }] });
  const a = analyse(c), j = buildJournals(c, a);
  const found = runChecks(c, a, j, '2026-12-01');
  const late = found.find((f) => /Customers are late/.test(f.title));
  assert.ok(late.examples.length === 1 && late.examples[0].includes('INV-1'));
  const fxNote = found.find((f) => /shows no USD/.test(f.title));
  assert.match(fxNote.detail, /manual journal, which records only the HKD value/);
  const x = { company: c, analysis: a, journals: j, today: '2026-12-01' };
  assert.deepEqual(runTool('get_overview', {}, x).invoices_by_state, { overdue: 1, 'credit not yet used': 1 });
  assert.equal(runTool('get_document', { contact: 'acme', on: '2026-11-05' }, x).documents[0].type, 'bill');
  assert.equal(runTool('list_documents', { kind: 'invoice', state: 'owing' }, x).rows.length, 2);
});

// A failed check names the input it is about, so the screen can focus and mark it.
test('validation errors name the field at fault', async () => {
  const { validateInvoice, validateBankTxn, validateJournal, validateTransfer } = await import('../js/core/validate.js');
  const { newCompany } = await import('../js/store/schema.js');
  const c = newCompany({ name: 'F', baseCurrency: 'HKD' });
  const acc = c.accounts[0].id;
  const field = (fn) => { try { fn(); } catch (e) { return e.field; } return 'no error'; };
  const inv = { status: 'approved', date: '2026-12-01', contactId: 'x', rate: '1', lines: [{ accountId: acc, qty: '1', price: '1' }] };
  assert.equal(field(() => validateInvoice(c, { ...inv, date: '' })), 'date');
  assert.equal(field(() => validateInvoice(c, { ...inv, contactId: '' })), 'contact');
  assert.equal(field(() => validateInvoice(c, { ...inv, rate: '0' })), 'rate');
  assert.equal(field(() => validateInvoice(c, { ...inv, lines: [] })), 'lines');
  assert.equal(field(() => validateInvoice(c, { ...inv, lines: [{ accountId: 'gone' }] })), 'lines');
  assert.equal(field(() => validateBankTxn(c, { date: '2026-12-01', rate: '1', lines: inv.lines })), 'bank');
  assert.equal(field(() => validateJournal(c, { date: '2026-12-01', lines: [{ accountId: acc, debit: 5 }, { accountId: acc, credit: 4 }] })), 'lines');
  assert.equal(field(() => validateTransfer(c, { date: '2026-12-01', fromAccountId: 'a', toAccountId: 'a' })), 'toAccount');
  assert.equal(field(() => validateTransfer(c, { date: '2026-12-01', fromAccountId: 'a', toAccountId: 'b', fromAmount: 0 })), 'amount');
});
