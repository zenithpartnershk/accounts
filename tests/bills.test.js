import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBillText, toDraftBill, suggestAccount, extractionPrompt, EXTRACTION_SCHEMA } from '../js/core/billparse.js';
import { docTotals } from '../js/core/tax.js';
import { newCompany } from '../js/store/schema.js';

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

  const { bill, warnings, newContactName } = toDraftBill(c, ex, opts);
  assert.equal(bill.status, 'draft');
  assert.equal(bill.kind, 'bill');
  assert.equal(bill.contactId, null);
  assert.equal(newContactName, 'ACME CLOUD LIMITED');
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

  const { bill, warnings } = toDraftBill(c, ex, opts);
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
  const empty = toDraftBill(c, parseBillText('', { contacts: [], baseCurrency: 'HKD' }), opts);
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
  const { bill, warnings } = toDraftBill(c, ex, { ...opts, reader: 'claude' });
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
  const again = toDraftBill(c, { ...ex, lines: [{ description: 'Toner', quantity: '1', unitPrice: '5.00', accountCode: '', taxRateName: '' }], total: '5.00', tax: '', taxMode: 'none', notes: '', unsure: [] }, opts);
  assert.ok(again.warnings.some((w) => /already have \(PS-1/.test(w)));
  assert.equal(again.bill.lines[0].accountId, acc(c, '6200'));
  assert.equal(suggestAccount(c, 'paper', '').why, 'same as this supplier\'s last bill');
});

test('tax on the bill but no matching rate is flagged, not invented', () => {
  const c = company();
  const base = { supplierName: 'X Co', billNumber: '1', date: '2026-11-20', dueDate: '', currency: 'HKD', taxMode: 'exclusive',
    lines: [{ description: 'Thing', quantity: '1', unitPrice: '100.00', accountCode: '', taxRateName: '' }], total: '107.00', tax: '7.00', unsure: [], notes: '' };
  const none = toDraftBill(c, base, opts);
  assert.equal(none.bill.taxMode, 'none');
  assert.ok(none.warnings.some((w) => /no tax rates set up/.test(w)));
  c.settings.taxRates = [{ id: 'vat', name: 'VAT', rate: '20' }];
  const wrong = toDraftBill(c, base, opts);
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
