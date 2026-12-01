import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBillText, toDraftBill, suggestAccount, extractionPrompt, EXTRACTION_SCHEMA } from '../js/core/billparse.js';
import { docTotals } from '../js/core/tax.js';
import { newCompany } from '../js/store/schema.js';
import { resolveSupplier, nameFromBankText, contactForLine, accountForLine, similarContact } from '../js/core/suggest.js';
const draft = (c, ex, o) => toDraftBill(c, ex, { ...o, who: resolveSupplier(c, ex) });

const acc = (c, code) => c.accounts.find((a) => a.code === code).id;
function company() {
  const c = newCompany({ name: 'Test Co', baseCurrency: 'HKD' });
  c.contacts.push({ id: 'paper', name: 'Paper Supplies Ltd' });
  return c;
}
let n = 0;
const opts = { uid: () => 'id' + ++n, today: '2026-12-01', fileName: 'bill.pdf', reader: 'device' };

const HOSTING = `ACME CLOUD LIMITED
Tax Invoice
Invoice No: AC-20417
Invoice Date: 14/11/2026
Due Date: 14/12/2026
Bill to: Test Co
Hosting subscription November        HKD 1,200.00
Subtotal        HKD 1,200.00
Total Due       HKD 1,200.00`;

test('parser reads a plain bill', () => {
  const c = company();
  const ex = parseBillText(HOSTING, { contacts: c.contacts, baseCurrency: 'HKD' });
  assert.equal(ex.supplierName, 'ACME CLOUD LIMITED');
  assert.equal(ex.billNumber, 'AC-20417');
  assert.equal(ex.date, '2026-11-14');
  assert.equal(ex.dueDate, '2026-12-14');
  assert.equal(ex.currency, 'HKD');
  assert.equal(ex.total, '1200.00');
  assert.equal(ex.taxMode, 'none');
  assert.ok(ex.unsure.includes('supplier')); // not a known contact

  const { bill, warnings, newContactName } = draft(c, ex, opts);
  assert.equal(bill.status, 'draft');
  assert.equal(bill.kind, 'bill');
  assert.equal(bill.contactId, null);            // the rules reader is never sure of a new supplier, so nothing is created
  assert.equal(newContactName, 'ACME CLOUD LIMITED');
  assert.ok(warnings.some((w) => /not read with confidence: "ACME CLOUD LIMITED"/.test(w)));
  assert.equal(bill.lines[0].accountId, acc(c, '6350')); // "hosting", "subscription" -> Software and Subscriptions
  assert.equal(docTotals(bill, []).total, 120000);
  assert.ok(warnings.some((w) => /not sure about: supplier/.test(w)));
  assert.ok(!warnings.some((w) => /add up/.test(w)));
});

test('parser: US style dates, bare dollar, tax, known supplier', () => {
  const c = company();
  c.settings.taxRates = [{ id: 'gst', name: 'GST', rate: '10' }];
  const text = `INVOICE #88213
Paper Supplies Ltd
Date: Nov 3, 2026
A4 paper x 20 boxes            $1,000.00
Subtotal                       $1,000.00
GST (10%)                      $100.00
Amount Due:                    $1,100.00
Payment due by 3 December 2026`;
  const ex = parseBillText(text, { contacts: c.contacts, baseCurrency: 'HKD' });
  assert.equal(ex.supplierName, 'Paper Supplies Ltd');
  assert.ok(!ex.unsure.includes('supplier'));
  assert.equal(ex.billNumber, '88213');
  assert.equal(ex.date, '2026-11-03');
  assert.equal(ex.dueDate, '2026-12-03');
  assert.equal(ex.currency, 'HKD');
  assert.equal(ex.total, '1100.00');
  assert.equal(ex.tax, '100.00');

  const { bill, warnings } = draft(c, ex, opts);
  assert.equal(bill.contactId, 'paper');
  assert.equal(bill.taxMode, 'inclusive');
  assert.equal(bill.lines[0].taxRateId, 'gst');
  const t = docTotals(bill, c.settings.taxRates);
  assert.deepEqual([t.net, t.tax, t.total], [100000, 10000, 110000]);
  assert.equal(bill.lines[0].accountId, acc(c, '6200')); // "paper" -> Office Expenses
  assert.ok(!warnings.some((w) => /add up/.test(w)));
});

test('parser copes with rubbish and ambiguous dates', () => {
  const c = company();
  const ex = parseBillText('@@## ~~\n03/04/2026\n12.50', { contacts: c.contacts, baseCurrency: 'HKD' });
  assert.ok(ex.unsure.includes('date')); // 3 April or 4 March
  assert.ok(ex.unsure.includes('total'));
  const blank = parseBillText('', { contacts: [], baseCurrency: 'HKD' });
  const empty = draft(c, blank, opts);
  assert.equal(empty.bill.status, 'draft');
  assert.ok(empty.warnings.some((w) => /No amounts could be read/.test(w)));
  assert.ok(empty.warnings.some((w) => /date could not be read/.test(w)));
});

test('draft from a structured reading: accounts by code, sum check, duplicate, foreign currency', () => {
  const c = company();
  c.settings.taxRates = [{ id: 'vat', name: 'VAT', rate: '20' }];
  const ex = {
    supplierName: 'paper supplies ltd', billNumber: 'PS-1', date: '2026-11-20', dueDate: '', currency: 'usd', taxMode: 'exclusive',
    lines: [
      { description: 'Toner', quantity: '2', unitPrice: '50.00', accountCode: '6200', taxRateName: 'VAT' },
      { description: 'Delivery', quantity: '1', unitPrice: '10.00', accountCode: '9999', taxRateName: 'VAT' },
    ],
    total: '140.00', tax: '22.00', unsure: ['dueDate'], notes: 'Printed total looks wrong.',
  };
  const { bill, warnings } = draft(c, ex, { ...opts, reader: 'claude' });
  assert.equal(bill.contactId, 'paper');           // case-insensitive match
  assert.equal(bill.currency, 'USD');
  assert.equal(bill.rate, '');                      // caller fills the day rate
  assert.equal(bill.dueDate, '2026-12-20');         // payment terms
  assert.equal(bill.lines[0].accountId, acc(c, '6200'));
  assert.equal(bill.lines[1].accountId, acc(c, '6200')); // unknown code: falls back to the bill-wide guess ("toner")
  assert.equal(bill.lines[0].taxRateId, 'vat');
  assert.equal(docTotals(bill, c.settings.taxRates).total, 13200);
  assert.ok(warnings.some((w) => /add up to USD 132\.00 but the bill total reads USD 140\.00/.test(w)));
  assert.ok(warnings.some((w) => /not sure about: due date/.test(w)));
  assert.ok(warnings.some((w) => /Printed total looks wrong/.test(w)));
  assert.deepEqual(bill.readInfo.warnings, warnings);

  // same supplier and number again -> duplicate warning; history now drives the account
  c.invoices.push({ ...bill, status: 'approved', rate: '7.8' });
  const again = draft(c, { ...ex, lines: [{ description: 'Toner', quantity: '1', unitPrice: '5.00', accountCode: '', taxRateName: '' }], total: '5.00', tax: '', taxMode: 'none', notes: '', unsure: [] }, opts);
  assert.ok(again.warnings.some((w) => /already have \(PS-1/.test(w)));
  assert.equal(again.bill.lines[0].accountId, acc(c, '6200'));
  assert.equal(suggestAccount(c, 'paper', '').why, 'same as this supplier\'s last bill');
});

test('tax on the bill but no matching rate is flagged, not invented', () => {
  const c = company();
  const base = { supplierName: 'X Co', billNumber: '1', date: '2026-11-20', dueDate: '', currency: 'HKD', taxMode: 'exclusive',
    lines: [{ description: 'Thing', quantity: '1', unitPrice: '100.00', accountCode: '', taxRateName: '' }], total: '107.00', tax: '7.00', unsure: [], notes: '' };
  const none = draft(c, base, opts);
  assert.equal(none.bill.taxMode, 'none');
  assert.ok(none.warnings.some((w) => /no tax rates set up/.test(w)));
  c.settings.taxRates = [{ id: 'vat', name: 'VAT', rate: '20' }];
  const wrong = draft(c, base, opts);
  assert.equal(wrong.bill.taxMode, 'none');
  assert.ok(wrong.warnings.some((w) => /matches none of your tax rates/.test(w)));
});

test('prompt lists the chart, tax rates and suppliers; schema is strict', () => {
  const c = company();
  c.settings.taxRates = [{ id: 'g', name: 'GST', rate: '7' }];
  const p = extractionPrompt(c);
  assert.ok(p.includes('6350 Software and Subscriptions'));
  assert.ok(p.includes('GST (7%)'));
  assert.ok(p.includes('Paper Supplies Ltd'));
  assert.ok(!p.includes('Accounts Payable')); // system accounts are not offered
  assert.equal(EXTRACTION_SCHEMA.additionalProperties, false);
  assert.deepEqual(EXTRACTION_SCHEMA.required.sort(), Object.keys(EXTRACTION_SCHEMA.properties).sort());
});

test('supplier on a bill: matched, created when sure, flagged when not', () => {
  const c = company();
  const ex = (o) => ({ supplierName: 'Bright Signs Ltd', supplierEmail: 'ar@brightsigns.example', supplierAddress: '1 Sign St\nKowloon', supplierTaxNumber: 'BR123', billNumber: 'B1', date: '2026-11-20', dueDate: '',
    currency: 'HKD', taxMode: 'none', lines: [{ description: 'Sign', quantity: '1', unitPrice: '100.00', accountCode: '6000', taxRateName: '' }], total: '100.00', tax: '', unsure: [], notes: '', ...o });

  // sure and new: contact is created with what the bill shows
  const made = draft(c, ex({}), opts);
  assert.deepEqual({ ...made.createContact, id: 0 }, { id: 0, name: 'Bright Signs Ltd', email: 'ar@brightsigns.example', address: '1 Sign St\nKowloon', taxNumber: 'BR123' });
  assert.equal(made.bill.contactId, made.createContact.id);
  assert.ok(made.warnings[0].includes('New contact created from the bill: "Bright Signs Ltd"'));
  assert.equal(made.bill.readInfo.newContactName, '');

  // reader unsure: flagged, nothing created
  const shaky = draft(c, ex({ unsure: ['supplier'] }), opts);
  assert.equal(shaky.createContact, null);
  assert.equal(shaky.bill.contactId, null);
  assert.ok(shaky.warnings.some((w) => /not read with confidence/.test(w)));

  // Ltd vs Limited is the same business; a near miss is flagged with the lookalike offered
  assert.equal(draft(c, ex({ supplierName: 'PAPER SUPPLIES LIMITED' }), opts).bill.contactId, 'paper');
  const near = draft(c, ex({ supplierName: 'Paper Supplies Asia Ltd' }), opts);
  assert.equal(near.createContact, null);
  assert.equal(near.bill.readInfo.similarContactId, 'paper');
  assert.ok(near.warnings.some((w) => /close to your contact "Paper Supplies Ltd"/.test(w)));

  // no name at all
  assert.ok(draft(c, ex({ supplierName: '  ' }), opts).warnings.some((w) => /could not be read from the bill/.test(w)));
  assert.equal(similarContact(c, 'Totally Different Co'), null);
});

test('names out of bank statement text', () => {
  assert.deepEqual(nameFromBankText('FPS TRANSFER ACME CLOUD LTD 20261114 REF88213'), { name: 'Acme Cloud Ltd', sure: true });
  assert.deepEqual(nameFromBankText('Payment from John Smith'), { name: 'John Smith', sure: true });
  assert.deepEqual(nameFromBankText('Office rent'), { name: '', sure: false });        // what, not who
  assert.deepEqual(nameFromBankText('BANK CHARGES 123'), { name: '', sure: false });
  assert.deepEqual(nameFromBankText('POS 4421 STARBUCKS'), { name: 'Starbucks', sure: false }); // one bare word: a guess, flagged
  assert.equal(nameFromBankText('Greenfield rent Nov').sure, false);                    // mixed with a generic word
  assert.deepEqual(nameFromBankText('12345 20261201'), { name: '', sure: false });
});

test('reconcile: who the line is with', () => {
  const c = company();
  const line = (o) => ({ id: 'L' + Math.random(), bankAccountId: 'b', date: '2026-11-20', amount: -5000, description: '', reference: '', matches: [], ...o });
  assert.deepEqual(contactForLine(c, line({ description: 'AUTOPAY PAPER SUPPLIES LTD 0091' })), { contactId: 'paper', why: 'their name is in the bank line' });
  assert.deepEqual(contactForLine(c, line({ description: 'FPS ACME CLOUD LTD' })), { newName: 'Acme Cloud Ltd', sure: true });
  assert.deepEqual(contactForLine(c, line({ description: 'TRF PAPER SUPPLIES ASIA' })), { newName: 'Paper Supplies Asia', sure: false, similarId: 'paper' });
  assert.deepEqual(contactForLine(c, line({ description: 'Office rent' })), {});

  // once a line with this wording has been reconciled to a contact, the next one follows it
  c.contacts.push({ id: 'sb', name: 'Coffee Shop Central' });
  c.bankTxns.push({ id: 't1', kind: 'spend', bankAccountId: 'b', date: '2026-11-01', contactId: 'sb', rate: '1', taxMode: 'none', lines: [{ amount: 400, accountId: 'acct-ent' }] });
  c.accounts.push({ id: 'acct-ent', code: '6420', name: 'Entertainment', type: 'expense' });
  c.bankLines.push(line({ id: 'old', description: 'POS 4421 STARBUCKS', amount: -400, matches: [{ type: 'txn', id: 't1' }] }));
  assert.deepEqual(contactForLine(c, line({ description: 'POS 9987 STARBUCKS' })), { contactId: 'sb', why: 'same wording as a line you reconciled before' });
});

test('reconcile: which account', () => {
  const c = company();
  c.accounts.push({ id: 'b', code: '1000', name: 'Bank', type: 'bank', currency: 'HKD' });
  const line = (o) => ({ id: 'L' + Math.random(), bankAccountId: 'b', date: '2026-11-20', amount: -5000, description: '', reference: '', matches: [], ...o });
  // words
  assert.deepEqual(accountForLine(c, line({ description: 'Office rent Nov' }), null), { accountId: acc(c, '6250'), why: 'words in the bank line' });
  assert.equal(accountForLine(c, line({ description: 'INTEREST PAID', amount: 120 }), null).accountId, acc(c, '4900'));
  assert.deepEqual(accountForLine(c, line({ description: 'ZZZ QQQ' }), null), { accountId: null, why: '' });
  assert.equal(accountForLine(c, line({ description: 'Office rent', amount: 500 }), null).accountId, null); // money in: expense words do not apply

  // this contact's last bill
  c.invoices.push({ id: 'b1', kind: 'bill', credit: false, status: 'approved', contactId: 'paper', date: '2026-10-01', currency: 'HKD', rate: '1', taxMode: 'none', lines: [{ qty: '1', unitPrice: 100, accountId: acc(c, '6200') }] });
  assert.deepEqual(accountForLine(c, line({ description: 'whatever' }), 'paper'), { accountId: acc(c, '6200'), why: "same as this contact's last bill" });
  // a direct payment to them beats the bill
  c.bankTxns.push({ id: 't1', kind: 'spend', bankAccountId: 'b', date: '2026-11-01', contactId: 'paper', rate: '1', taxMode: 'none', lines: [{ amount: 400, accountId: acc(c, '6400') }] });
  assert.equal(accountForLine(c, line({ description: 'whatever' }), 'paper').why, 'same as the last time you paid this contact');
  // a similar line reconciled before, with no contact
  c.bankTxns.push({ id: 't2', kind: 'spend', bankAccountId: 'b', date: '2026-11-02', contactId: null, rate: '1', taxMode: 'none', lines: [{ amount: 90, accountId: acc(c, '6050') }] });
  c.bankLines.push(line({ id: 'old', description: 'MTHLY SVC 0042', amount: -90, matches: [{ type: 'txn', id: 't2' }] }));
  assert.deepEqual(accountForLine(c, line({ description: 'MTHLY SVC 0043', amount: -90 }), null), { accountId: acc(c, '6050'), why: 'same as a similar line you reconciled before' });
});
