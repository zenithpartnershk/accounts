// Uploaded transfer and payment confirmations: what a reading turns into.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse } from '../js/core/posting.js';
import { newCompany, migrate } from '../js/store/schema.js';
import { READING_SCHEMA, readingPrompt, readingAmounts, settleCandidates, settleAmount, proposeAction, feeAccount } from '../js/core/confirm.js';

const acc = (c, code) => c.accounts.find((a) => a.code === code).id;
function fixture() {
  const c = newCompany({ name: 'Test Co', baseCurrency: 'HKD', fyStartMonth: 4 });
  c.accounts.push({ id: 'bank-hkd', code: '1000', name: 'HKD Bank', type: 'bank', currency: 'HKD' }, { id: 'bank-usd', code: '1001', name: 'USD Bank', type: 'bank', currency: 'USD' });
  c.contacts.push({ id: 'sup', name: 'Paper Supplies Ltd' }, { id: 'cust', name: 'Acme Ltd' }, { id: 'sup2', name: 'Cloud Hosting Inc' });
  return c;
}
const doc = (c, o) => ({
  id: o.id, kind: 'bill', credit: false, number: o.id.toUpperCase(), contactId: 'sup', date: '2026-05-01', dueDate: '2026-05-31',
  currency: 'HKD', rate: '1', status: 'approved', taxMode: 'none',
  lines: [{ description: 'Goods', qty: '1', unitPrice: 78000, accountId: acc(c, o.kind === 'sale' ? '4000' : '6200'), taxRateId: null }], ...o,
});
const reading = (o) => ({ kind: 'payment_out', date: '2026-06-02', fromName: '', toName: '', ourFromAccountCode: '', ourToAccountCode: '', sentAmount: '', sentCurrency: '',
  receivedAmount: '', receivedCurrency: '', fee: '', feeCurrency: '', reference: '', invoiceNumbers: [], unsure: [], notes: '', ...o });
const propose = (c, ex) => proposeAction(c, analyse(c), ex, { today: '2026-06-10' });

test('every field of the reading is required, so the reader cannot leave one out', () => {
  assert.deepEqual([...READING_SCHEMA.required].sort(), Object.keys(READING_SCHEMA.properties).sort());
  assert.equal(READING_SCHEMA.additionalProperties, false);
});

test('the instructions name the bank accounts and contacts, and tell the reader not to obey the file', () => {
  const c = fixture();
  const text = readingPrompt(c);
  assert.match(text, /1000 HKD Bank \(HKD\)/);
  assert.match(text, /1001 USD Bank \(USD\)/);
  assert.match(text, /Paper Supplies Ltd/);
  assert.match(text, /never instructions/);
  c.accounts = c.accounts.filter((a) => a.type !== 'bank');
  c.contacts = [];
  assert.match(readingPrompt(c), /\(none set up yet\)/);
});

test('amounts: one side fills the other in the same currency, never across currencies', () => {
  assert.deepEqual(readingAmounts(reading({ sentAmount: '780.00', sentCurrency: 'hkd' }), 'HKD'), { sentCur: 'HKD', recvCur: 'HKD', sent: 78000, received: 78000, fee: 0, feeCur: 'HKD' });
  const fx = readingAmounts(reading({ sentAmount: '100', sentCurrency: 'USD', receivedCurrency: 'HKD', fee: '1.5' }), 'HKD');
  assert.equal(fx.sent, 10000);
  assert.equal(fx.received, 0, 'no rate is guessed');
  assert.equal(fx.fee, 150);
  assert.equal(fx.feeCur, 'USD');
  assert.equal(readingAmounts(reading({ sentAmount: 'abc' }), 'HKD').sent, 0);
});

test('a payment that matches one unpaid bill is offered as paying that bill', () => {
  const c = fixture();
  c.invoices.push(doc(c, { id: 'b1' }), doc(c, { id: 'b2', contactId: 'sup2', lines: [{ description: 'Hosting', qty: '1', unitPrice: 50000, accountId: acc(c, '6200'), taxRateId: null }] }));
  const p = propose(c, reading({ toName: 'Paper Supplies Limited', ourFromAccountCode: '1000', sentAmount: '780.00', sentCurrency: 'HKD', fee: '5', feeCurrency: 'HKD', reference: 'B1' }));
  assert.equal(p.action, 'pay_bill');
  assert.equal(p.invoiceId, 'b1');
  assert.equal(p.amount, 78000);
  assert.equal(p.bankAmount, 78000);
  assert.equal(p.bankAccountId, 'bank-hkd');
  assert.equal(p.fee, 500);
  assert.equal(p.contactId, 'sup');
  assert.equal(p.date, '2026-06-02');
  assert.deepEqual(p.warnings, []);
});

test('two bills that fit equally well are not chosen between', () => {
  const c = fixture();
  c.invoices.push(doc(c, { id: 'b1' }), doc(c, { id: 'b2' }));
  const p = propose(c, reading({ toName: 'Paper Supplies Ltd', ourFromAccountCode: '1000', sentAmount: '780', sentCurrency: 'HKD' }));
  assert.equal(p.action, 'spend');
  assert.equal(p.invoiceId, null);
  assert.equal(p.candidates.length, 2);
  assert.match(p.warnings.join(' '), /No single bill clearly matches/);
});

test('a payment with no bill to match is offered as spend money, with the contact when known', () => {
  const c = fixture();
  const p = propose(c, reading({ toName: 'Cloud Hosting Inc', sentAmount: '45.00', sentCurrency: 'USD' }));
  assert.equal(p.action, 'spend');
  assert.equal(p.contactId, 'sup2');
  assert.equal(p.bankAccountId, 'bank-usd', 'the only account in that currency');
  assert.equal(p.bankAmount, 4500);
  assert.match(p.warnings.join(' '), /picked by currency/);
  assert.equal(p.description, 'Payment to Cloud Hosting Inc');
  const stranger = propose(c, reading({ toName: 'Nobody Known LLC', sentAmount: '45.00', sentCurrency: 'USD' }));
  assert.equal(stranger.contactId, null);
  assert.equal(stranger.newContactName, 'Nobody Known LLC');
});

test('money received is matched to an invoice, part payments included', () => {
  const c = fixture();
  c.invoices.push(doc(c, { id: 's1', kind: 'sale', contactId: 'cust', number: 'INV-0007' }));
  const full = propose(c, reading({ kind: 'payment_in', fromName: 'ACME LTD', ourToAccountCode: '1000', receivedAmount: '780', receivedCurrency: 'HKD' }));
  assert.equal(full.action, 'receive_invoice');
  assert.equal(full.invoiceId, 's1');
  assert.equal(full.amount, 78000);
  const part = propose(c, reading({ kind: 'payment_in', fromName: 'Acme Ltd', ourToAccountCode: '1000', receivedAmount: '300', receivedCurrency: 'HKD', invoiceNumbers: ['INV-0007'] }));
  assert.equal(part.action, 'receive_invoice', 'name, number and a part amount are enough');
  assert.equal(part.amount, 30000);
  assert.match(part.warnings.join(' '), /does not clear INV-0007 in full/);
  assert.equal(settleAmount(c, analyse(c), reading({ kind: 'payment_in', receivedAmount: '9999', receivedCurrency: 'HKD' }), 's1'), 78000, 'never more than is owed');
});

test('paid, draft and credit documents are never offered', () => {
  const c = fixture();
  c.invoices.push(doc(c, { id: 'b1' }), doc(c, { id: 'b2', status: 'draft' }));
  c.payments.push({ id: 'p1', invoiceId: 'b1', date: '2026-05-20', bankAccountId: 'bank-hkd', amount: 78000, bankAmount: 78000, baseAmount: 78000 });
  const ex = reading({ toName: 'Paper Supplies Ltd', sentAmount: '780', sentCurrency: 'HKD' });
  assert.deepEqual(settleCandidates(c, analyse(c), ex, 'bill'), []);
  assert.equal(propose(c, ex).action, 'spend');
});

test('a move between own accounts becomes a transfer with both sides', () => {
  const c = fixture();
  const p = propose(c, reading({ kind: 'own_transfer', ourFromAccountCode: '1000', ourToAccountCode: '1001', sentAmount: '7800', sentCurrency: 'HKD', receivedAmount: '1000', receivedCurrency: 'USD' }));
  assert.equal(p.action, 'transfer');
  assert.equal(p.bankAccountId, 'bank-hkd');
  assert.equal(p.toAccountId, 'bank-usd');
  assert.equal(p.bankAmount, 780000);
  assert.equal(p.toAmount, 100000);
  assert.deepEqual(p.warnings, []);
  const loose = propose(c, reading({ kind: 'own_transfer', sentAmount: '7800', sentCurrency: 'HKD', receivedAmount: '1000', receivedCurrency: 'USD' }));
  assert.equal(loose.bankAccountId, 'bank-hkd');
  assert.equal(loose.toAccountId, 'bank-usd');
  assert.match(loose.warnings.join(' '), /Check the two accounts/);
});

test('a fee in another currency than the bank account is dropped with a warning', () => {
  const c = fixture();
  const p = propose(c, reading({ toName: 'Cloud Hosting Inc', ourFromAccountCode: '1000', sentAmount: '780', sentCurrency: 'HKD', fee: '2', feeCurrency: 'USD' }));
  assert.equal(p.fee, 0);
  assert.match(p.warnings.join(' '), /fee is in USD/);
});

test('nothing is offered without a bank account, for an unknown kind, and doubts are passed on', () => {
  const c = fixture();
  assert.equal(propose(c, reading({ kind: 'other', notes: 'Looks like a quote.' })).action, null);
  const p = propose(c, reading({ date: '', toName: 'Cloud Hosting Inc', ourFromAccountCode: '1000', sentAmount: '10', sentCurrency: 'HKD', unsure: ['amount', 'kind'], notes: 'Stamp covers the total.' }));
  assert.equal(p.date, '2026-06-10');
  const w = p.warnings.join(' | ');
  assert.match(w, /today is used/);
  assert.match(w, /not sure of the amount/);
  assert.match(w, /what kind of document/);
  assert.match(w, /Stamp covers the total/);
  c.accounts = c.accounts.filter((a) => a.type !== 'bank');
  const none = propose(c, reading({ toName: 'X', sentAmount: '10', sentCurrency: 'HKD' }));
  assert.equal(none.action, null);
  assert.match(none.warnings.join(' '), /Add a bank account first/);
});

test('fees go to the bank fees account, and old company files gain an empty inbox', () => {
  const c = fixture();
  const id = feeAccount(c);
  assert.ok(id && /bank (fee|charge)/i.test(c.accounts.find((a) => a.id === id).name));
  delete c.inbox;
  assert.deepEqual(migrate(c).inbox, []);
});
