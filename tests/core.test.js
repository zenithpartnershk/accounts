import test from 'node:test';
import assert from 'node:assert/strict';
import { mulDec, convert, parseAmount, formatAmount, toPlain, impliedRate, decimals } from '../js/core/money.js';
import { lineAmounts, docTotals } from '../js/core/tax.js';
import { analyse, buildJournals } from '../js/core/posting.js';
import { balances, profitAndLoss, balanceSheet, trialBalance, aged, accountTransactions, taxSummary, fyStart } from '../js/core/reports.js';
import { parseCsv, parseDate, guessMapping, rowsToLines, dedupe, toCsv } from '../js/core/csv.js';
import { suggest } from '../js/core/matching.js';
import { validateJournal, validateInvoice, validatePayment } from '../js/core/validate.js';
import { sysAccount } from '../js/core/accounts.js';
import { newCompany, migrate } from '../js/store/schema.js';
import { stepDate, runRecurring, takeNumber, fillPlaceholders, previewRecurring } from '../js/core/recurring.js';
import { invoiceEmail, parseEmails, buildRawEmail } from '../js/core/email.js';
import { detectWise, wiseToLines } from '../js/core/csv.js';
import { accountForLine } from '../js/core/suggest.js';

const acc = (c, code) => c.accounts.find((a) => a.code === code).id;

function fixture() {
  const c = newCompany({ name: 'Test Co', baseCurrency: 'HKD', fyStartMonth: 4 });
  c.settings.taxRates = [{ id: 'gst', name: 'GST', rate: '10' }];
  c.accounts.push({ id: 'bank-hkd', code: '1000', name: 'HKD Bank', type: 'bank', currency: 'HKD' });
  c.accounts.push({ id: 'bank-usd', code: '1010', name: 'USD Bank', type: 'bank', currency: 'USD' });
  c.contacts.push({ id: 'cust', name: 'Acme Ltd' }, { id: 'supp', name: 'Paper Supplies' });
  return c;
}

const invoice = (c, o) => ({
  id: o.id, kind: 'sale', credit: false, number: o.id.toUpperCase(), contactId: 'cust', date: '2026-05-01', dueDate: '2026-05-31',
  currency: 'HKD', rate: '1', status: 'approved', taxMode: 'exclusive',
  lines: [{ description: 'Work', qty: '1', unitPrice: 10000, accountId: acc(c, '4000'), taxRateId: null }], ...o,
});

const bal = (c, id) => balances(buildJournals(c)).get(id)?.amount || 0;

function assertBalanced(c) {
  const journals = buildJournals(c);
  for (const j of journals) assert.equal(j.lines.reduce((s, l) => s + l.amount, 0), 0, `journal ${j.id} out of balance`);
  return journals;
}

test('money: rounding, parsing, formatting', () => {
  assert.equal(mulDec(1005, '0.5'), 503);        // half away from zero
  assert.equal(mulDec(-1005, '0.5'), -503);
  assert.equal(mulDec(333, '3'), 999);
  assert.equal(convert(100000, 'USD', 'HKD', '7.8'), 780000);
  assert.equal(decimals('JPY'), 0);
  assert.equal(convert(10000, 'USD', 'JPY', '150.25'), 15025); // 100.00 USD -> 15025 JPY
  assert.equal(convert(15025, 'JPY', 'USD', '0.0066'), 9917);
  assert.equal(parseAmount('1,234.56', 'HKD'), 123456);
  assert.equal(parseAmount('(12.5)', 'HKD'), -1250);
  assert.equal(parseAmount('-0.07', 'HKD'), -7);
  assert.equal(parseAmount('HK$ 99', 'HKD'), 9900);
  assert.equal(parseAmount('abc', 'HKD'), null);
  assert.equal(parseAmount('1500', 'JPY'), 1500);
  assert.equal(formatAmount(123456789, 'HKD'), '1,234,567.89');
  assert.equal(formatAmount(-5, 'HKD', { parens: true }), '(0.05)');
  assert.equal(toPlain(-1250, 'HKD'), '-12.50');
  assert.equal(impliedRate(100000, 'USD', 775000, 'HKD'), '7.750000');
});

test('tax: exclusive, inclusive, none', () => {
  const rates = [{ id: 'gst', name: 'GST', rate: '10' }, { id: 'odd', name: 'Odd', rate: '7.5' }];
  assert.deepEqual(lineAmounts({ qty: '2', unitPrice: 10000, taxRateId: 'gst' }, 'exclusive', rates), { net: 20000, tax: 2000 });
  assert.deepEqual(lineAmounts({ qty: '1', unitPrice: 11000, taxRateId: 'gst' }, 'inclusive', rates), { net: 10000, tax: 1000 });
  assert.deepEqual(lineAmounts({ qty: '1', unitPrice: 11000, taxRateId: 'gst' }, 'none', rates), { net: 11000, tax: 0 });
  assert.deepEqual(lineAmounts({ qty: '1', unitPrice: 9999, taxRateId: 'odd' }, 'exclusive', rates), { net: 9999, tax: 750 });
  assert.deepEqual(lineAmounts({ qty: '1.5', unitPrice: 333, taxRateId: null }, 'exclusive', rates), { net: 500, tax: 0 });
  const t = docTotals({ taxMode: 'inclusive', lines: [{ amount: 10750, taxRateId: 'odd' }] }, rates);
  assert.equal(t.net + t.tax, 10750);
  assert.equal(t.tax, 750);
});

test('sale invoice with tax posts to AR, sales and tax', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'i1', lines: [{ qty: '2', unitPrice: 10000, accountId: acc(c, '4000'), taxRateId: 'gst' }] }));
  assertBalanced(c);
  assert.equal(bal(c, sysAccount(c, 'ar')), 22000);
  assert.equal(bal(c, acc(c, '4000')), -20000);
  assert.equal(bal(c, sysAccount(c, 'tax')), -2000);
});

test('drafts and voids do not post', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'i1', status: 'draft' }), invoice(c, { id: 'i2', status: 'void' }));
  assert.equal(buildJournals(c).length, 0);
});

test('part payments clear the invoice', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'i1' }));
  c.payments.push({ id: 'p1', invoiceId: 'i1', date: '2026-05-10', bankAccountId: 'bank-hkd', amount: 4000, bankAmount: 4000, baseAmount: 4000 });
  let a = analyse(c);
  assert.equal(a.docs.get('i1').state, 'part');
  assert.equal(a.docs.get('i1').outstanding, 6000);
  c.payments.push({ id: 'p2', invoiceId: 'i1', date: '2026-05-20', bankAccountId: 'bank-hkd', amount: 6000, bankAmount: 6000, baseAmount: 6000 });
  a = analyse(c);
  assert.equal(a.docs.get('i1').state, 'paid');
  assertBalanced(c);
  assert.equal(bal(c, sysAccount(c, 'ar')), 0);
  assert.equal(bal(c, 'bank-hkd'), 10000);
  assert.equal(bal(c, sysAccount(c, 'fx')), 0);
});

test('bill and bill payment', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'b1', kind: 'bill', contactId: 'supp', lines: [{ qty: '1', unitPrice: 5000, accountId: acc(c, '6200'), taxRateId: 'gst' }] }));
  assert.equal(bal(c, sysAccount(c, 'ap')), -5500);
  assert.equal(bal(c, acc(c, '6200')), 5000);
  assert.equal(bal(c, sysAccount(c, 'tax')), 500);
  c.payments.push({ id: 'p1', invoiceId: 'b1', date: '2026-05-10', bankAccountId: 'bank-hkd', amount: 5500, bankAmount: 5500, baseAmount: 5500 });
  assertBalanced(c);
  assert.equal(bal(c, sysAccount(c, 'ap')), 0);
  assert.equal(bal(c, 'bank-hkd'), -5500);
});

test('foreign invoice paid at another rate posts realised FX', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'i1', currency: 'USD', rate: '7.8', lines: [{ qty: '1', unitPrice: 100000, accountId: acc(c, '4000') }] }));
  assert.equal(bal(c, sysAccount(c, 'ar')), 780000);
  // USD 1,000 lands in the HKD account as HKD 7,750: a loss of HKD 50.
  c.payments.push({ id: 'p1', invoiceId: 'i1', date: '2026-05-15', bankAccountId: 'bank-hkd', amount: 100000, bankAmount: 775000, baseAmount: 775000 });
  assertBalanced(c);
  assert.equal(bal(c, sysAccount(c, 'ar')), 0);
  assert.equal(bal(c, 'bank-hkd'), 775000);
  assert.equal(bal(c, sysAccount(c, 'fx')), 5000);
});

test('foreign bill paid from a foreign bank tracks foreign balance and FX gain', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'b1', kind: 'bill', contactId: 'supp', currency: 'USD', rate: '7.8', lines: [{ qty: '1', unitPrice: 20000, accountId: acc(c, '6200') }] }));
  // Paid USD 200 when the rate was 7.75: cost HKD 1,550 against HKD 1,560 owed.
  c.payments.push({ id: 'p1', invoiceId: 'b1', date: '2026-05-15', bankAccountId: 'bank-usd', amount: 20000, bankAmount: 20000, baseAmount: 155000 });
  assertBalanced(c);
  const b = balances(buildJournals(c));
  assert.equal(b.get(sysAccount(c, 'ap'))?.amount || 0, 0);
  assert.deepEqual(b.get('bank-usd'), { amount: -155000, f: -20000 });
  assert.equal(b.get(sysAccount(c, 'fx')).amount, -1000); // credit = gain
});

test('foreign part payments leave no rounding dust in AR', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'i1', currency: 'USD', rate: '7.7777', lines: [{ qty: '1', unitPrice: 10000, accountId: acc(c, '4000') }] }));
  for (const [id, amount, date] of [['p1', 3333, '2026-05-02'], ['p2', 3333, '2026-05-03'], ['p3', 3334, '2026-05-04']]) {
    const base = convert(amount, 'USD', 'HKD', '7.7777');
    c.payments.push({ id, invoiceId: 'i1', date, bankAccountId: 'bank-hkd', amount, bankAmount: base, baseAmount: base });
  }
  assertBalanced(c);
  assert.equal(bal(c, sysAccount(c, 'ar')), 0);
  assert.ok(Math.abs(bal(c, sysAccount(c, 'fx'))) <= 2);
});

test('credit note applied to an invoice', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'i1' }), invoice(c, { id: 'cn1', credit: true, lines: [{ qty: '1', unitPrice: 3000, accountId: acc(c, '4000') }] }));
  assert.equal(bal(c, sysAccount(c, 'ar')), 7000);
  assert.equal(bal(c, acc(c, '4000')), -7000);
  c.allocations.push({ id: 'a1', invoiceId: 'i1', creditId: 'cn1', date: '2026-05-05', amount: 3000 });
  const a = analyse(c);
  assert.equal(a.docs.get('cn1').state, 'paid');
  assert.equal(a.docs.get('i1').outstanding, 7000);
  assertBalanced(c);
  assert.equal(bal(c, sysAccount(c, 'ar')), 7000);
});

test('credit note refunded from the bank', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'cn1', credit: true }));
  c.payments.push({ id: 'p1', invoiceId: 'cn1', date: '2026-05-06', bankAccountId: 'bank-hkd', amount: 10000, bankAmount: 10000, baseAmount: 10000 });
  assertBalanced(c);
  assert.equal(bal(c, sysAccount(c, 'ar')), 0);
  assert.equal(bal(c, 'bank-hkd'), -10000);
});

test('spend money, receive money, transfer and manual journal', () => {
  const c = fixture();
  c.bankTxns.push({ id: 't1', kind: 'spend', bankAccountId: 'bank-hkd', date: '2026-05-02', rate: '1', taxMode: 'inclusive', lines: [{ amount: 1100, accountId: acc(c, '6050'), taxRateId: 'gst' }] });
  c.bankTxns.push({ id: 't2', kind: 'receive', bankAccountId: 'bank-usd', date: '2026-05-03', rate: '7.8', taxMode: 'none', lines: [{ amount: 50000, accountId: acc(c, '3000') }] });
  c.transfers.push({ id: 'x1', date: '2026-05-04', fromAccountId: 'bank-usd', toAccountId: 'bank-hkd', fromAmount: 10000, toAmount: 77900, baseAmount: 77900 });
  c.journals.push({ id: 'j1', date: '2026-05-05', narration: 'Accrual', lines: [{ accountId: acc(c, '6100'), debit: 2500 }, { accountId: acc(c, '2300'), credit: 2500 }] });
  assertBalanced(c);
  const b = balances(buildJournals(c));
  assert.equal(b.get(acc(c, '6050')).amount, 1000);
  assert.equal(b.get(sysAccount(c, 'tax')).amount, 100);
  assert.deepEqual(b.get('bank-usd'), { amount: 390000 - 77900, f: 40000 });
  assert.equal(b.get('bank-hkd').amount, -1100 + 77900);
  assert.equal(b.get(acc(c, '2300')).amount, -2500);
});

function busyCompany() {
  const c = fixture();
  c.invoices.push(
    invoice(c, { id: 'old', date: '2026-02-01', dueDate: '2026-02-15', lines: [{ qty: '1', unitPrice: 50000, accountId: acc(c, '4000'), taxRateId: 'gst' }] }),
    invoice(c, { id: 'i1', date: '2026-05-01', dueDate: '2026-05-31', lines: [{ qty: '3', unitPrice: 10000, accountId: acc(c, '4000'), taxRateId: 'gst' }] }),
    invoice(c, { id: 'i2', date: '2026-06-01', dueDate: '2026-06-10', currency: 'USD', rate: '7.8', lines: [{ qty: '1', unitPrice: 100000, accountId: acc(c, '4000') }] }),
    invoice(c, { id: 'b1', kind: 'bill', contactId: 'supp', date: '2026-05-03', dueDate: '2026-05-20', lines: [{ qty: '1', unitPrice: 8000, accountId: acc(c, '5000'), taxRateId: 'gst' }] }),
  );
  c.payments.push(
    { id: 'p0', invoiceId: 'old', date: '2026-03-01', bankAccountId: 'bank-hkd', amount: 55000, bankAmount: 55000, baseAmount: 55000 },
    { id: 'p1', invoiceId: 'i1', date: '2026-05-20', bankAccountId: 'bank-hkd', amount: 13000, bankAmount: 13000, baseAmount: 13000 },
    { id: 'p2', invoiceId: 'i2', date: '2026-06-20', bankAccountId: 'bank-usd', amount: 40000, bankAmount: 40000, baseAmount: 311000 },
  );
  c.bankTxns.push({ id: 't1', kind: 'spend', bankAccountId: 'bank-hkd', date: '2026-05-08', rate: '1', taxMode: 'exclusive', lines: [{ amount: 2000, accountId: acc(c, '6250'), taxRateId: null }] });
  c.bankTxns.push({ id: 't2', kind: 'receive', bankAccountId: 'bank-hkd', date: '2026-04-02', rate: '1', taxMode: 'none', lines: [{ amount: 9000, accountId: acc(c, '4900') }] });
  return c;
}

test('reports tie out', () => {
  const c = busyCompany();
  const journals = assertBalanced(c);
  const asAt = '2026-06-30';

  const tb = trialBalance(c, journals, asAt);
  assert.equal(tb.debit, tb.credit);

  const pl = profitAndLoss(c, journals, fyStart(asAt, 4), asAt);
  assert.equal(pl.revenue.total, 30000 + 780000);
  assert.equal(pl.direct.total, 8000);
  assert.equal(pl.grossProfit, 802000);
  assert.equal(pl.other.total, 9000);
  // expenses: rent 2000, FX loss on part payment 40000c USD: 312000 carried vs 311000 received = 1000
  assert.equal(pl.expense.total, 3000);
  assert.equal(pl.netProfit, 802000 - 3000 + 9000);

  const bs = balanceSheet(c, journals, asAt);
  assert.equal(bs.netAssets, bs.equity.total);
  const retained = bs.equity.rows.find((r) => r.account.system === 'retained');
  assert.equal(retained.amount, 50000); // prior-year sale, before 1 April
  assert.equal(bs.equity.rows.find((r) => r.account.name === 'Current Year Earnings').amount, pl.netProfit);

  // Balance sheet still balances at a date inside the prior year.
  const early = balanceSheet(c, journals, '2026-03-15');
  assert.equal(early.netAssets, early.equity.total);
});

test('aged receivables tie to the control account at any date', () => {
  const c = busyCompany();
  const journals = buildJournals(c), a = analyse(c);
  for (const asAt of ['2026-02-20', '2026-05-10', '2026-06-15', '2026-06-30', '2026-12-31']) {
    const ar = aged(c, a, 'sale', asAt);
    assert.equal(ar.total, balances(journals, { to: asAt }).get(sysAccount(c, 'ar'))?.amount || 0, `AR at ${asAt}`);
    const ap = aged(c, a, 'bill', asAt);
    assert.equal(ap.total + (balances(journals, { to: asAt }).get(sysAccount(c, 'ap'))?.amount || 0), 0, `AP at ${asAt}`);
  }
  const r = aged(c, a, 'sale', '2026-06-30');
  assert.deepEqual(r.buckets, [0, 20000 + 468000, 0, 0, 0]); // i1 30 days late, i2 20 days late
  assert.equal(aged(c, a, 'sale', '2026-02-20').buckets[1], 55000);
});

test('account transactions and tax summary', () => {
  const c = busyCompany();
  const journals = buildJournals(c);
  const t = accountTransactions(journals, 'bank-hkd', '2026-05-01', '2026-05-31');
  assert.equal(t.opening, 55000 + 9000);
  assert.equal(t.rows.length, 2);
  assert.equal(t.closing, 64000 - 2000 + 13000);
  const usd = accountTransactions(journals, 'bank-usd', null, null);
  assert.equal(usd.closingF, 40000);

  const tax = taxSummary(c, journals, '2026-04-01', '2026-06-30');
  assert.equal(tax.rows.length, 1);
  assert.deepEqual(tax.rows[0].sales, { net: 30000, tax: 3000 });
  assert.deepEqual(tax.rows[0].purchases, { net: 8000, tax: 800 });
  assert.equal(tax.payable, 2200);
});

test('csv: parse, dates, mapping, dedupe', () => {
  const text = 'Date,Description,Debit,Credit,Balance\r\n01/05/2026,"ACME LTD, INV-1",,"1,300.00",5000\r\n02/05/2026,"Rent ""May""",2000.00,,3000\r\n\r\n';
  const rows = parseCsv(text);
  assert.equal(rows.length, 3);
  assert.equal(rows[1][1], 'ACME LTD, INV-1');
  assert.equal(rows[2][1], 'Rent "May"');
  const m = guessMapping(rows);
  assert.equal(m.hasHeader, true);
  assert.equal(m.debit, 2);
  assert.equal(m.credit, 3);
  const { lines, errors } = rowsToLines(rows, m, 'HKD');
  assert.deepEqual(errors, []);
  assert.deepEqual(lines.map((l) => [l.date, l.amount]), [['2026-05-01', 130000], ['2026-05-02', -200000]]);

  assert.equal(parseDate('31/12/2026', 'DMY'), '2026-12-31');
  assert.equal(parseDate('12/31/26', 'MDY'), '2026-12-31');
  assert.equal(parseDate('2026-12-31', 'DMY'), '2026-12-31');
  assert.equal(parseDate('1 Dec 2026'), '2026-12-01');
  assert.equal(parseDate('Dec 1, 2026'), '2026-12-01');
  assert.equal(parseDate('31/02/2026', 'DMY'), null);
  assert.equal(parseDate('rubbish'), null);

  const twin = { date: '2026-05-03', amount: -500, description: 'Coffee', reference: '' };
  const d = dedupe([lines[0], twin], [lines[0], lines[1], twin, twin]);
  assert.equal(d.skipped, 2);
  assert.equal(d.fresh.length, 2);

  assert.deepEqual(parseCsv(toCsv([['a,b', 'c"d'], ['1', '2']])), [['a,b', 'c"d'], ['1', '2']]);
  assert.deepEqual(parseCsv('a;b\n1;2'), [['a', 'b'], ['1', '2']]);
});

test('matching suggests open invoices and existing bank items', () => {
  const c = busyCompany();
  const a = analyse(c);
  const line = { id: 'l1', bankAccountId: 'bank-hkd', date: '2026-06-02', amount: 20000, description: 'TRANSFER ACME LTD I1', reference: '' };
  const s = suggest(c, a, line);
  assert.equal(s[0].kind, 'invoice');
  assert.equal(s[0].id, 'i1');
  assert.equal(s[0].exact, true);

  const paid = { id: 'l2', bankAccountId: 'bank-hkd', date: '2026-05-21', amount: 13000, description: 'ACME', reference: '' };
  const s2 = suggest(c, a, paid);
  assert.equal(s2[0].kind, 'item');
  assert.equal(s2[0].id, 'p1');
  c.bankLines.push({ ...paid, matches: [{ type: 'payment', id: 'p1' }] });
  assert.ok(!suggest(c, a, { ...paid, id: 'l3' }).some((x) => x.kind === 'item'));

  const out = suggest(c, a, { id: 'l4', bankAccountId: 'bank-hkd', date: '2026-05-25', amount: -8800, description: 'PAPER SUPPLIES', reference: '' });
  assert.equal(out[0].id, 'b1');
  assert.ok(!out.some((x) => x.kind === 'invoice' && x.inv.kind === 'sale'));
});

test('validation', () => {
  const c = fixture();
  assert.throws(() => validateJournal(c, { date: '2026-05-01', lines: [{ accountId: acc(c, '6100'), debit: 100 }, { accountId: acc(c, '2300'), credit: 90 }] }), /equal/);
  c.settings.lockDate = '2026-03-31';
  assert.throws(() => validateInvoice(c, invoice(c, { id: 'x', date: '2026-03-31' })), /locked/);
  validateInvoice(c, invoice(c, { id: 'x', date: '2026-04-01' }));
  assert.throws(() => validateInvoice(c, invoice(c, { id: 'x', contactId: null })), /contact/);
  c.invoices.push(invoice(c, { id: 'i1' }));
  const a = analyse(c);
  assert.throws(() => validatePayment(c, a, { id: 'p', invoiceId: 'i1', date: '2026-05-02', bankAccountId: 'bank-hkd', amount: 10001, bankAmount: 10001, baseAmount: 10001 }), /more than/);
  validatePayment(c, a, { id: 'p', invoiceId: 'i1', date: '2026-05-02', bankAccountId: 'bank-hkd', amount: 10000, bankAmount: 10000, baseAmount: 10000 });
});

test('schema: new company and migrate', () => {
  const c = newCompany({ name: 'X' });
  for (const k of ['ar', 'ap', 'tax', 'fx', 'retained']) assert.ok(sysAccount(c, k), k);
  const copy = JSON.parse(JSON.stringify(c));
  delete copy.transfers;
  assert.deepEqual(migrate(copy).transfers, []);
  assert.throws(() => migrate({ foo: 1 }), /Not a company file/);
  assert.throws(() => migrate({ ...c, schemaVersion: 99 }), /newer/);
});

test('recurring invoices', () => {
  assert.equal(stepDate('2026-01-31', 1, 'month', 31), '2026-02-28');
  assert.equal(stepDate('2026-02-28', 1, 'month', 31), '2026-03-31');
  assert.equal(stepDate('2026-11-15', 3, 'month', 15), '2027-02-15');
  assert.equal(stepDate('2026-05-01', 2, 'week'), '2026-05-15');
  assert.equal(stepDate('2024-02-29', 1, 'year', 29), '2025-02-28');
  assert.equal(fillPlaceholders('Retainer [Month] [Year]', '2026-03-01'), 'Retainer March 2026');

  const c = fixture();
  assert.equal(takeNumber(c, false), 'INV-0001');
  c.recurring.push({
    id: 'r1', active: true, unit: 'month', every: 1, nextDate: '2026-01-31', anchorDay: 31, endDate: null, createAs: 'approved',
    template: { kind: 'sale', contactId: 'cust', currency: 'HKD', rate: '1', taxMode: 'exclusive', dueDays: 14, reference: '',
      lines: [{ description: 'Retainer [Month]', qty: '1', unitPrice: 2000000, accountId: acc(c, '4000'), taxRateId: null }] },
  });
  let n = 0;
  const made = runRecurring(c, '2026-03-31', () => 'id' + ++n);
  assert.equal(made, 3);
  assert.deepEqual(c.invoices.map((i) => [i.number, i.date, i.dueDate, i.lines[0].description]), [
    ['INV-0002', '2026-01-31', '2026-02-14', 'Retainer January'],
    ['INV-0003', '2026-02-28', '2026-03-14', 'Retainer February'],
    ['INV-0004', '2026-03-31', '2026-04-14', 'Retainer March'],
  ]);
  assert.equal(c.recurring[0].nextDate, '2026-04-30');
  assert.equal(runRecurring(c, '2026-03-31', () => 'id' + ++n), 0); // running twice makes nothing new
  assert.equal(bal(c, sysAccount(c, 'ar')), 6000000);

  // End date stops the rule; locked periods produce drafts.
  c.recurring[0].endDate = '2026-05-15';
  c.settings.lockDate = '2026-04-30';
  assert.equal(runRecurring(c, '2026-12-31', () => 'id' + ++n), 1);
  assert.equal(c.invoices.at(-1).status, 'draft');
  assert.equal(c.recurring[0].active, false);
});

// ---- dashboard chart figures tie to the reports ----
import { addDays } from '../js/core/reports.js';
import { periodFor, cashByMonth, profitByMonth, bankTrend, cashExpected, agedReceivables, topCosts, topCustomers, incomeByAccount } from '../js/core/charts.js';

test('chart periods', () => {
  const y = periodFor('year', '2026-06-30', 4);
  assert.equal(y.months.length, 12);
  assert.deepEqual([y.from, y.to, y.months[0].label, y.months[11].label], ['2025-07-01', '2026-06-30', 'Jul', 'Jun']);
  const fy = periodFor('fy', '2026-06-30', 4);
  assert.deepEqual(fy.months.map((m) => m.key), ['2026-04', '2026-05', '2026-06']);
  assert.equal(periodFor('fy', '2026-02-10', 4).months.length, 11); // April 2025 to February 2026
  assert.equal(periodFor('fy', '2026-04-01', 4).months.length, 1);
  assert.deepEqual(periodFor('year', '2026-01-15', 1).months.map((m) => m.year).filter((v, i, a) => a.indexOf(v) === i), ['2025', '2026']);
});

test('charts tie to the books', () => {
  const c = busyCompany();
  c.transfers.push({ id: 'x1', date: '2026-06-05', fromAccountId: 'bank-hkd', toAccountId: 'bank-usd', fromAmount: 7800, toAmount: 1000, baseAmount: 7800 });
  c.invoices.push(invoice(c, { id: 'cn', credit: true, date: '2026-06-12', lines: [{ qty: '1', unitPrice: 5000, accountId: acc(c, '4100') }] }));
  c.invoices.push(invoice(c, { id: 'far', date: '2026-06-20', dueDate: '2026-12-31' }));
  const a = analyse(c), journals = buildJournals(c, a), today = '2026-06-30';
  const bankTotal = (to) => { const b = balances(journals, { to }); return (b.get('bank-hkd')?.amount || 0) + (b.get('bank-usd')?.amount || 0); };

  for (const mode of ['year', 'fy']) {
    const p = periodFor(mode, today, 4);
    const pl = profitAndLoss(c, journals, p.from, p.to);

    assert.equal(profitByMonth(c, journals, p).reduce((s, m) => s + m.value, 0), pl.netProfit, `${mode} profit`);

    const trend = bankTrend(c, journals, p);
    assert.equal(trend.at(-1).value, bankTotal(p.to), `${mode} bank end`);

    const cash = cashByMonth(c, journals, p);
    const net = cash.reduce((s, m) => s + m.in - m.out, 0);
    assert.equal(net, bankTotal(p.to) - bankTotal(addDays(p.from, -1)), `${mode} cash movement`); // transfers net to nothing in home currency

    assert.equal(topCosts(c, journals, p).total, pl.direct.total + pl.expense.total, `${mode} costs`);
    assert.equal(incomeByAccount(c, journals, p).total, pl.revenue.total + pl.other.total, `${mode} income`);
    assert.equal(topCustomers(c, journals, p).total, pl.revenue.total + pl.other.total, `${mode} customers`);
  }

  const p = periodFor('fy', today, 4);
  const june = cashByMonth(c, journals, p).find((m) => m.key === '2026-06');
  assert.deepEqual([june.in, june.out], [311000, 0]); // the 7,800 transfer is not counted as money in or out
  const cust = topCustomers(c, journals, p);
  assert.deepEqual(cust.rows.map((r) => [r.label, r.value]), [['Acme Ltd', 30000 + 780000 - 5000 + 10000], ['No contact', 9000]]);

  const ar = agedReceivables(c, a, today);
  assert.equal(ar.total, balances(journals, { to: today }).get(sysAccount(c, 'ar')).amount);
  assert.equal(ar.rows.reduce((s, r) => s + r.value, 0), ar.total);

  const exp = cashExpected(c, a, today);
  assert.equal(exp.buckets.length, 9);
  const sumIn = exp.buckets.reduce((s, b) => s + b.in, 0) + exp.later.in, sumOut = exp.buckets.reduce((s, b) => s + b.out, 0) + exp.later.out;
  assert.equal(sumIn, ar.total);
  assert.equal(-sumOut, balances(journals, { to: '2099-12-31' }).get(sysAccount(c, 'ap')).amount);
  assert.equal(exp.later.in, 10000);          // due 31 December: beyond eight weeks
  assert.equal(exp.buckets[0].out, 8800);     // bill due 20 May is overdue
  assert.ok(exp.buckets[0].in > 0);
});

test('top lists fold the tail into Other and keep the total', () => {
  const c = fixture();
  const codes = ['6000', '6050', '6100', '6150', '6200', '6250', '6300', '6350'];
  codes.forEach((code, i) => c.bankTxns.push({ id: 't' + i, kind: 'spend', bankAccountId: 'bank-hkd', date: '2026-05-02', rate: '1', taxMode: 'none', lines: [{ amount: (i + 1) * 1000, accountId: acc(c, code) }] }));
  const t = topCosts(c, buildJournals(c), periodFor('fy', '2026-05-31', 4));
  assert.equal(t.rows.length, 7);
  assert.deepEqual(t.rows.at(-1), { label: 'Other', value: 3000, other: true });
  assert.equal(t.rows[0].value, 8000);
  assert.equal(t.total, 36000);
});

test('repeating invoice sample email matches the real one and flags problems', () => {
  const c = fixture();
  c.contacts[0].email = 'billing@acme.test';
  c.settings.paymentProfiles = [{ id: 'pp', name: 'HSBC', currency: '', text: 'HSBC 111-222' }];
  const rule = {
    id: 'r1', active: true, unit: 'month', every: 1, nextDate: '2026-03-01', anchorDay: 1, endDate: null, createAs: 'draft', autoEmail: false,
    template: { kind: 'sale', contactId: 'cust', currency: 'HKD', rate: '1', taxMode: 'exclusive', dueDays: 14, reference: 'Ref [Month]',
      lines: [{ description: 'Retainer [Month]', qty: '1', unitPrice: 2000000, accountId: acc(c, '4000'), taxRateId: null }] },
  };
  c.recurring.push(rule);
  const before = JSON.stringify(c);
  const p = previewRecurring(c, rule);
  assert.equal(JSON.stringify(c), before, 'the sample changes nothing');
  assert.deepEqual(p.notes, []);
  assert.equal(p.email.to, 'billing@acme.test');
  assert.match(p.email.subject, /^Invoice INV-0001 from Test Co$/);
  assert.ok(!p.email.html.includes('Retainer'), 'the invoice is not in the email body');
  assert.match(p.email.pdfHtml, /Retainer March/);
  assert.equal(p.email.attachName, 'Invoice INV-0001.pdf');
  // The same email as the one made when the invoice is really created.
  runRecurring(c, '2026-03-01', () => 'real');
  const real = invoiceEmail(c, analyse(c).docs.get('real'));
  assert.equal(p.email.subject, real.subject);
  assert.equal(p.email.html, real.html);
  assert.equal(p.email.pdfHtml, real.pdfHtml);
  // Problems are named.
  c.contacts[0].email = '';
  const bad = previewRecurring(c, { ...rule, nextDate: '2026-04-01', template: { ...rule.template, reference: 'Ref [Months]' } });
  assert.ok(bad.notes.some((n) => /no email address/.test(n)));
  assert.ok(bad.notes.some((n) => /\[Months\]/.test(n)));
  assert.equal(previewRecurring(c, { ...rule, template: { ...rule.template, kind: 'bill' } }), null);
  assert.equal(previewRecurring(c, { ...rule, nextDate: '' }), null);
});

test('repeating invoice Cc: parsed, checked, copied onto each invoice and into the message', () => {
  assert.deepEqual(parseEmails('a@x.com, B@y.org;a@X.com\n c@z.net ,nope, d@e'), { list: ['a@x.com', 'B@y.org', 'c@z.net'], bad: ['nope', 'd@e'] });
  assert.deepEqual(parseEmails(''), { list: [], bad: [] });
  const c = fixture();
  c.contacts[0].email = 'billing@acme.test';
  c.recurring.push({
    id: 'r1', active: true, unit: 'month', every: 1, nextDate: '2026-03-01', anchorDay: 1, endDate: null, createAs: 'approved', autoEmail: true,
    cc: 'boss@acme.test, BILLING@acme.test, finance@acme.test, oops',
    template: { kind: 'sale', contactId: 'cust', currency: 'HKD', rate: '1', taxMode: 'exclusive', dueDays: 14, reference: '',
      lines: [{ description: 'Retainer', qty: '1', unitPrice: 100000, accountId: acc(c, '4000'), taxRateId: null }] },
  });
  const p = previewRecurring(c, c.recurring[0]);
  assert.equal(p.email.cc, 'boss@acme.test, finance@acme.test');      // the main recipient is not repeated on Cc
  assert.ok(p.notes.some((n) => /oops/.test(n)));                      // the bad one is named
  runRecurring(c, '2026-03-01', () => 'real');
  const inv = c.invoices[0];
  assert.deepEqual(inv.emailCc, ['boss@acme.test', 'BILLING@acme.test', 'finance@acme.test']);
  const mail = invoiceEmail(c, analyse(c).docs.get('real'));
  assert.equal(mail.cc, 'boss@acme.test, finance@acme.test');
  const text = Buffer.from(buildRawEmail({ ...mail, attachments: [{ name: mail.attachName, mime: 'application/pdf', base64: 'JVBERi0=' }] }), 'base64url').toString('utf8');
  assert.match(text, /^To: billing@acme\.test\r\nCc: boss@acme\.test, finance@acme\.test\r\n/);
  // Cc and the rule's own wording travel with the invoice even without auto email, so a send by hand uses them.
  c.recurring[0].autoEmail = false; c.recurring[0].nextDate = '2026-04-01';
  c.recurring[0].email = { subject: '', body: 'Dear [Contact], [Month] is not an email word. Total [Total].' };
  const own = previewRecurring(c, c.recurring[0]);
  assert.equal(own.email.subject, 'Invoice INV-0002 from Test Co');            // empty subject follows Settings
  assert.match(own.email.html, /Dear Acme Ltd, \[Month\] is not an email word\. Total 1,000\.00\./);
  assert.ok(own.notes.some((n) => /\[Month\]/.test(n)));                        // unfilled brackets in the rule's own wording are caught
  runRecurring(c, '2026-04-01', () => 'later');
  const later = c.invoices.find((i) => i.id === 'later');
  assert.deepEqual(later.emailCc, ['boss@acme.test', 'BILLING@acme.test', 'finance@acme.test']);
  assert.match(invoiceEmail(c, analyse(c).docs.get('later')).html, /Dear Acme Ltd/);
  assert.equal(c.invoices.find((i) => i.id === 'real').emailText, undefined);   // a rule with no wording of its own stores none
  // A bill never carries either.
  c.recurring[0].template.kind = 'bill'; c.recurring[0].nextDate = '2026-05-01';
  runRecurring(c, '2026-05-01', () => 'bill');
  assert.equal(c.invoices.find((i) => i.id === 'bill').emailCc, undefined);
  assert.equal(c.invoices.find((i) => i.id === 'bill').emailText, undefined);
});

// Made-up rows in the layout of a real Wise balance statement (newest first, fees on their own rows).
const WISE = `"TransferWise ID",Date,"Date Time",Amount,Currency,Description,"Payment Reference","Running Balance","Exchange From","Exchange To","Exchange Rate","Payer Name","Payee Name","Payee Account Number",Merchant,"Card Last Four Digits","Card Holder Full Name",Attachment,Note,"Total fees","Exchange To Amount","Transaction Type","Transaction Details Type"
TRANSFER-900,05-03-2026,"05-03-2026 06:01:09.587",1500.00,USD,"Received money from ACME LTD with reference INV-7","INV-7",3381.07,,,,ACME LTD,,,,,,,,0.00,,CREDIT,DEPOSIT
TRANSFER-800,04-03-2026,"04-03-2026 00:10:15.648",-398.68,USD,"Sent money to Paper Supplies (fee: 1.31 USD)",PS-22,1881.07,USD,SGD,1.29135,,"Paper Supplies","(7171) 1234",,,,,,1.31,514.84,DEBIT,TRANSFER
FEE-TRANSFER-800,04-03-2026,"04-03-2026 00:10:15.647",-1.31,USD,"Wise Charges for: TRANSFER-800",PS-22,2279.75,,,,,Wise,,,,,,,0,,DEBIT,TRANSFER
BALANCE-700,03-03-2026,"03-03-2026 13:26:44.466",-1000.00,USD,"Moved 1,000.00 USD to Rainy day",,2281.06,,,,,,,,,,,,0.00,,DEBIT,CONVERSION
TRANSFER-601,02-03-2026,"02-03-2026 10:00:01.000",-50.00,USD,"Sent money to Twin Co",,3281.06,,,,,"Twin Co",99,,,,,,0.00,,DEBIT,TRANSFER
TRANSFER-600,02-03-2026,"02-03-2026 10:00:00.000",-50.00,USD,"Sent money to Twin Co",,3331.06,,,,,"Twin Co",99,,,,,,0.00,,DEBIT,TRANSFER
TRANSFER-500,01-03-2026,"01-03-2026 09:00:00.000",20.00,EUR,"Received money from Euro Client",,20.00,,,,Euro Client,,,,,,,,0.00,,CREDIT,DEPOSIT
bad,not a date,,1,USD,x,,,,,,,,,,,,,,0,,DEBIT,TRANSFER
`;

test('Wise statement: recognised, read oldest first, fees separate, other currencies left out, no repeats', () => {
  const rows = parseCsv(WISE);
  assert.equal(detectWise(rows), true);
  assert.equal(detectWise(parseCsv('Date,Details,Amount\n01/03/2026,x,5\n')), false);
  const r = wiseToLines(rows, 'USD');
  assert.deepEqual(r.lines.map((l) => [l.date, l.amount, l.description, l.reference, l.externalId]), [
    ['2026-03-02', -5000, 'Twin Co', '', 'TRANSFER-600'],
    ['2026-03-02', -5000, 'Twin Co', '', 'TRANSFER-601'],
    ['2026-03-03', -100000, 'Wise: Moved 1,000.00 USD to Rainy day', '', 'BALANCE-700'],
    ['2026-03-04', -131, 'Wise fee for TRANSFER-800', 'PS-22', 'FEE-TRANSFER-800'],
    ['2026-03-04', -39868, 'Paper Supplies (514.84 SGD at 1.29135)', 'PS-22', 'TRANSFER-800'],
    ['2026-03-05', 150000, 'ACME LTD', 'INV-7', 'TRANSFER-900'],
  ]);
  assert.equal(r.fees, 1);
  assert.deepEqual(r.other, { count: 1, currencies: ['EUR'] });
  assert.deepEqual(r.errors, [9]);
  assert.deepEqual(r.closing, { date: '2026-03-05', amount: 338107 });
  // The lines add up to Wise's own running balance: opening 3,381.06 before the first row.
  assert.equal(r.lines.reduce((t, l) => t + l.amount, 0), 338107 - 338106);
  // Importing an overlapping file adds nothing, and the two same-day twins are both kept the first time.
  const first = dedupe([], r.lines);
  assert.equal(first.fresh.length, 6);
  assert.deepEqual(dedupe(first.fresh, r.lines), { fresh: [], skipped: 6 });
  // A line imported by hand before (no Wise ID) does not block the Wise line, and other banks keep the old rule.
  const plain = rowsToLines(parseCsv('Date,Details,Amount\n01/03/2026,x,5\n01/03/2026,x,5\n'), guessMapping(parseCsv('Date,Details,Amount\n01/03/2026,x,5\n')), 'USD').lines;
  assert.equal(dedupe([plain[0]], plain).fresh.length, 1);
  // The fee line is coded to Bank Fees.
  const c = fixture();
  assert.deepEqual(accountForLine(c, { id: 'x', ...r.lines[3] }, null), { accountId: acc(c, '6050'), why: 'a Wise fee' });
});

test('email wording and Cc per contact: contact beats Settings, a repeating invoice beats the contact, Cc lists add up', () => {
  const c = fixture();
  c.settings.email = { subject: 'Company subject [Number]', body: 'Company body for [Contact].' };
  Object.assign(c.contacts[0], { email: 'billing@acme.test', emailCc: 'cfo@acme.test, billing@acme.test', emailSubject: 'Acme: [Type] [Number]', emailBody: 'Dear Acme team, [Total] is due [Due Date].' });
  c.contacts.push({ id: 'plain', name: 'Plain Co', email: 'p@plain.test', emailBody: 'Plain body only.' });
  c.invoices.push(invoice(c, { id: 'a' }), invoice(c, { id: 'b', contactId: 'plain' }),
    invoice(c, { id: 'r', emailCc: ['pm@acme.test', 'CFO@acme.test'], emailText: { subject: '', body: 'Rule body.' } }));
  const mail = (id) => invoiceEmail(c, analyse(c).docs.get(id));
  assert.equal(mail('a').subject, 'Acme: invoice A');
  assert.match(mail('a').html, /Dear Acme team, 100\.00 is due 31 May 2026\./);
  assert.equal(mail('a').cc, 'cfo@acme.test');                         // the main address is not repeated on Cc
  assert.equal(mail('b').subject, 'Company subject B');               // empty box on the contact follows Settings
  assert.match(mail('b').html, /Plain body only\./);
  assert.equal(mail('b').cc, '');
  assert.equal(mail('r').subject, 'Acme: invoice R');                 // rule left the subject alone: the contact's is used
  assert.match(mail('r').html, /Rule body\./);
  assert.equal(mail('r').cc, 'cfo@acme.test, pm@acme.test');          // both lists, no repeats
  // The sample for a repeating invoice shows the same, and names a bad address saved on the contact.
  c.contacts[0].emailCc = 'cfo@acme.test, broken';
  const p = previewRecurring(c, { id: 'x', active: true, unit: 'month', every: 1, nextDate: '2026-06-01', createAs: 'draft', cc: 'pm@acme.test',
    template: { kind: 'sale', contactId: 'cust', currency: 'HKD', rate: '1', taxMode: 'none', dueDays: 7, reference: '', lines: [{ description: 'R', qty: '1', unitPrice: 5000, accountId: acc(c, '4000'), taxRateId: null }] } });
  assert.match(p.email.subject, /^Acme: invoice INV-/);
  assert.equal(p.email.cc, 'cfo@acme.test, pm@acme.test');
  assert.ok(p.notes.some((n) => /broken/.test(n)));
});
