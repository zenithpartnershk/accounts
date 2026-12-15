// Payment reminders: which are due, which wording applies, and what the email says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse } from '../js/core/posting.js';
import { runRecurring, previewRecurring } from '../js/core/recurring.js';
import { newCompany, migrate } from '../js/store/schema.js';
import { invoiceEmail, emailTemplate, DEFAULT_EMAIL } from '../js/core/email.js';
import { DEFAULT_REMINDER_STEPS, cleanSteps, cleanChoice, reminderSchedule, dueReminders, nextReminder, reminderEmail, reminderNotes, stepLabel, companySteps } from '../js/core/reminders.js';

const acc = (c, code) => c.accounts.find((a) => a.code === code).id;
function fixture() {
  const c = newCompany({ name: 'Test Co', baseCurrency: 'HKD', fyStartMonth: 4 });
  c.settings.reminders = { on: true };
  c.accounts.push({ id: 'bank-hkd', code: '1000', name: 'HKD Bank', type: 'bank', currency: 'HKD' });
  c.contacts.push({ id: 'cust', name: 'Acme Ltd', recipient: 'Sam', email: 'billing@acme.test' }, { id: 'other', name: 'Beta Ltd', email: 'ap@beta.test' });
  return c;
}
const invoice = (c, o) => ({
  id: o.id, kind: 'sale', credit: false, number: o.id.toUpperCase(), contactId: 'cust', date: '2026-05-01', dueDate: '2026-05-31',
  currency: 'HKD', rate: '1', status: 'approved', taxMode: 'none', sentAt: '2026-05-01T00:00:00Z',
  lines: [{ description: 'Work', qty: '1', unitPrice: 10000, accountId: acc(c, '4000'), taxRateId: null }], ...o,
});
const pay = (c, invoiceId, amount, id = 'p' + c.payments.length) => c.payments.push({ id, invoiceId, date: '2026-05-20', bankAccountId: 'bank-hkd', amount, bankAmount: amount, baseAmount: amount });
const due = (c, on) => dueReminders(c, analyse(c), on);
const ids = (list) => list.map((x) => `${x.d.inv.id}:${x.step.id}`);

test('nothing is due while reminders are off, and the starting steps apply once on', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'a' }));
  c.settings.reminders = { on: false };
  assert.deepEqual(due(c, '2026-06-30'), []);
  delete c.settings.reminders;
  assert.deepEqual(due(c, '2026-06-30'), []);
  c.settings.reminders = { on: true };
  assert.deepEqual(ids(due(c, '2026-05-28')), ['a:before3']);
  assert.deepEqual(ids(due(c, '2026-05-31')), ['a:due']);
  assert.deepEqual(ids(due(c, '2026-06-07')), ['a:after7']);
  assert.equal(due(c, '2026-05-27').length, 0, 'the first step is three days before');
});

test('after a long gap only the latest step is offered, and a handled step never comes back', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'a' }));
  const list = due(c, '2026-07-30');
  assert.deepEqual(ids(list), ['a:after14']);
  assert.equal(list[0].late, 60);
  c.invoices[0].reminderLog = [{ stepId: 'after14', offset: 14, on: '2026-07-30', to: 'billing@acme.test' }];
  assert.deepEqual(due(c, '2026-07-30'), []);
  assert.deepEqual(due(c, '2026-08-30'), [], 'earlier missed steps are dropped, not sent late');
  // A skipped step is handled too; the next one still comes.
  c.invoices[0].reminderLog = [{ stepId: 'due', offset: 0, on: '2026-05-31', skipped: true }];
  assert.deepEqual(due(c, '2026-06-01'), []);
  assert.deepEqual(ids(due(c, '2026-06-07')), ['a:after7']);
  // Never two sends on one day, even if the steps were edited in between.
  c.invoices[0].reminderLog = [{ stepId: 'x', offset: 0, on: '2026-06-07', to: 'billing@acme.test' }];
  assert.deepEqual(due(c, '2026-06-07'), []);
  assert.deepEqual(ids(due(c, '2026-06-08')), ['a:after7']);
});

test('paid, void, draft, credit notes, bills and stopped invoices are never chased; part paid still is', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'paid' }), invoice(c, { id: 'part' }), invoice(c, { id: 'void', status: 'void' }), invoice(c, { id: 'draft', status: 'draft' }),
    invoice(c, { id: 'cn', credit: true }), invoice(c, { id: 'bill', kind: 'bill' }), invoice(c, { id: 'stop', remindersOff: true }));
  pay(c, 'paid', 10000);
  pay(c, 'part', 4000);
  const list = due(c, '2026-06-10');
  assert.deepEqual(ids(list), ['part:after7']);
  assert.equal(list[0].d.outstanding, 6000);
  const mail = reminderEmail(c, list[0].d, list[0].step, '2026-06-10');
  assert.match(mail.text, /HKD 60\.00 is still unpaid/, 'the amount is what is left, not the invoice total');
  assert.match(mail.subject, /^Invoice PART is 10 days overdue$/);
});

test('an invoice due the day it is raised gets no before or due-today note', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'a', date: '2026-05-31', dueDate: '2026-05-31' }));
  assert.deepEqual(due(c, '2026-05-31'), []);
  assert.deepEqual(due(c, '2026-06-06'), []);
  assert.deepEqual(ids(due(c, '2026-06-07')), ['a:after7']);
});

test('the most specific level wins whole: repeating invoice, then contact, then company', () => {
  const c = fixture();
  const own = (id, offset) => ({ mode: 'own', steps: [{ id, offset, subject: `${id} [Number]`, body: 'Pay [Amount Due]' }] });
  c.contacts[0].reminders = own('contact5', 5);
  c.contacts[1].reminders = { mode: 'never' };
  c.invoices.push(invoice(c, { id: 'a' }), invoice(c, { id: 'b', contactId: 'other' }), invoice(c, { id: 'r', reminders: own('rule2', 2) }),
    invoice(c, { id: 'rn', reminders: { mode: 'never' } }), invoice(c, { id: 'ro', contactId: 'other', reminders: own('rule2', 2) }));
  assert.deepEqual(ids(due(c, '2026-06-20')).sort(), ['a:contact5', 'r:rule2', 'ro:rule2']);
  assert.equal(reminderSchedule(c, c.invoices[0]).from, 'contact');
  assert.equal(reminderSchedule(c, c.invoices[2]).from, 'repeating');
  assert.match(reminderSchedule(c, c.invoices[1]).off, /never be reminded/);
  assert.equal(due(c, '2026-06-07').some((x) => x.step.id === 'after7'), false, 'company steps are not mixed in');
});

test('a repeating invoice passes its reminders to each invoice it makes, and the sample shows them', () => {
  const c = fixture();
  const rule = { id: 'r1', active: true, unit: 'month', every: 1, nextDate: '2026-03-01', anchorDay: 1, endDate: null, createAs: 'approved', autoEmail: false,
    reminders: { mode: 'own', steps: [{ id: 's1', offset: 3, subject: 'Late: [Number]', body: 'Hi [Contact], [Days Overdue] days late.' }] },
    template: { kind: 'sale', contactId: 'cust', currency: 'HKD', rate: '1', taxMode: 'none', dueDays: 14, reference: '', lines: [{ description: 'Retainer', qty: '1', unitPrice: 500000, accountId: acc(c, '4000'), taxRateId: null }] } };
  c.recurring.push(rule);
  const p = previewRecurring(c, rule);
  assert.deepEqual(p.inv.reminders, rule.reminders);
  assert.equal(reminderEmail(p.company, p.d, rule.reminders.steps[0], '2026-03-18').text, 'Hi Sam, 3 days late.');
  runRecurring(c, '2026-03-01', () => 'made');
  assert.deepEqual(c.invoices[0].reminders, rule.reminders);
  rule.reminders.steps[0].subject = 'changed';
  assert.equal(c.invoices[0].reminders.steps[0].subject, 'Late: [Number]', 'the invoice keeps its own copy');
  assert.deepEqual(ids(due(c, '2026-03-18')), ['made:s1']);
  // A bill never carries reminders.
  const billRule = { ...structuredClone(rule), id: 'r2', nextDate: '2026-03-01', template: { ...rule.template, kind: 'bill' } };
  c.recurring = [billRule];
  runRecurring(c, '2026-03-01', () => 'bill1');
  assert.equal(c.invoices.at(-1).reminders, undefined);
});

test('the reminder email keeps the invoice recipients and attachment, and notes flag problems', () => {
  const c = fixture();
  c.contacts[0].emailCc = 'cfo@acme.test';
  c.invoices.push(invoice(c, { id: 'a', emailCc: ['pm@acme.test', 'billing@acme.test'], emailText: { subject: 'Own invoice subject', body: 'Own invoice body' } }));
  const d = analyse(c).docs.get('a');
  const mail = reminderEmail(c, d, DEFAULT_REMINDER_STEPS[2], '2026-06-07');
  assert.equal(mail.to, 'billing@acme.test');
  assert.equal(mail.cc, 'cfo@acme.test, pm@acme.test');
  assert.equal(mail.subject, 'Invoice A is 7 days overdue', "the invoice's own wording does not replace the reminder's");
  assert.equal(mail.sendAs, 'pdf');
  assert.equal(mail.attachName, 'Invoice A.pdf');
  assert.match(mail.pdfHtml, /INVOICE/);
  assert.deepEqual(reminderNotes(c, d, mail), []);
  // Before the due date the overdue count is 0, never negative.
  assert.equal(reminderEmail(c, d, { subject: '[Days Overdue]', body: 'x' }, '2026-05-01').subject, '0');
  c.contacts[0].email = '';
  c.contacts[0].emailCc = 'nope';
  delete c.invoices[0].sentAt;
  const d2 = analyse(c).docs.get('a');
  const notes = reminderNotes(c, d2, reminderEmail(c, d2, { subject: 'Hi [Contacts]', body: 'x [Nmber]' }, '2026-06-07'));
  assert.equal(notes.length, 4);
  assert.match(notes[1], /\[Contacts\] \[Nmber\]/);
  assert.equal(due(c, '2026-06-07')[0].to, '', 'still listed, so it can be seen and fixed');
  assert.equal(due(c, '2026-06-07')[0].emailed, false);
});

test('steps are checked before saving', () => {
  let n = 0;
  const uid = () => 'new' + n++;
  const ok = cleanSteps([{ offset: 7, subject: ' b ', body: 'x', when: 'after', days: '7' }, { id: 'keep', offset: -2, subject: 'a', body: 'y' }], uid);
  assert.deepEqual(ok, [{ id: 'keep', offset: -2, subject: 'a', body: 'y' }, { id: 'new0', offset: 7, subject: 'b', body: 'x' }]);
  assert.throws(() => cleanSteps([], uid), /at least one/);
  assert.throws(() => cleanSteps([{ offset: '', subject: 'a', body: 'b' }], uid), /days/);
  assert.throws(() => cleanSteps([{ offset: 400, subject: 'a', body: 'b' }], uid), /days/);
  assert.throws(() => cleanSteps([{ offset: 1, subject: ' ', body: 'b' }], uid), /subject/);
  assert.throws(() => cleanSteps([{ offset: 1, subject: 'a', body: '' }], uid), /message/);
  assert.throws(() => cleanSteps([{ offset: 1, subject: 'a', body: 'b' }, { offset: 1, subject: 'c', body: 'd' }], uid), /same day/);
  assert.throws(() => cleanSteps(Array.from({ length: 7 }, (_, i) => ({ offset: i, subject: 'a', body: 'b' })), uid), /No more than 6/);
  try { cleanSteps([{ offset: 1, subject: 'a', body: 'b' }, { offset: 2, subject: '', body: 'b' }], uid); } catch (e) { assert.equal(e.field, 'reminder-1-subject'); }
  assert.equal(cleanChoice(undefined, uid), undefined);
  assert.equal(cleanChoice({ mode: 'inherit' }, uid), undefined);
  assert.deepEqual(cleanChoice({ mode: 'never', steps: [1] }, uid), { mode: 'never' });
  assert.equal(stepLabel(-1), '1 day before the due date');
  assert.equal(stepLabel(0), 'On the due date');
});

test('the invoice page can say what comes next', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'a' }));
  const d = () => analyse(c).docs.get('a');
  assert.deepEqual(nextReminder(c, d(), '2026-05-01'), { step: DEFAULT_REMINDER_STEPS[0], date: '2026-05-28' });
  assert.equal(nextReminder(c, d(), '2026-06-01').date, '2026-06-07');
  assert.equal(nextReminder(c, d(), '2026-06-14'), null);
  pay(c, 'a', 10000);
  assert.equal(nextReminder(c, d(), '2026-05-01'), null);
});

test('first and last names: split from the old single box, used in greetings, with a safe fallback', () => {
  const c = fixture();
  c.contacts.push({ id: 'old', name: 'Gamma (retainer)', recipient: ' Mei  Ling Wong ', email: 'mei@gamma.test' }, { id: 'set', name: 'Delta', recipient: 'Jo Tan', firstName: 'Joanna', lastName: 'Tan' });
  migrate(c);
  const old = c.contacts.find((x) => x.id === 'old');
  assert.deepEqual([old.firstName, old.lastName], ['Mei', 'Ling Wong']);
  assert.equal(c.contacts.find((x) => x.id === 'set').firstName, 'Joanna', 'names already split are left alone');
  assert.equal(c.contacts[0].firstName, 'Sam');
  assert.equal(c.contacts[1].firstName, undefined);
  c.invoices.push(invoice(c, { id: 'a', contactId: 'old' }), invoice(c, { id: 'b', contactId: 'other' }));
  const docs = analyse(c).docs;
  assert.match(invoiceEmail(c, docs.get('a')).text, /^Hi Mei,/);
  assert.match(invoiceEmail(c, docs.get('b')).text, /^Hi Beta Ltd,/, 'no first name on file: the full name, never a blank');
  assert.equal(reminderEmail(c, docs.get('a'), { subject: '[Last Name]', body: 'Dear [First Name] [Last Name] / [Contact]' }, '2026-06-07').text, 'Dear Mei Ling Wong /  Mei  Ling Wong ');
  // Saved copies of the earlier default wording follow the new greeting; changed wording is left alone.
  const was = DEFAULT_EMAIL.body.replace('[First Name]', '[Contact]');
  c.settings.email = { subject: 'x', body: was };
  assert.equal(emailTemplate(c).body, DEFAULT_EMAIL.body);
  c.settings.email.body = was.replace('attached', 'below');
  assert.match(emailTemplate(c).body, /^Hi \[First Name\],[\s\S]*attached/);
  c.settings.email = { subject: 'x', body: was.replace('attached', 'below'), sendAs: 'body' };
  assert.match(emailTemplate(c).body, /^Hi \[First Name\],[\s\S]*below/);
  c.settings.email.body = 'Hi [Contact], mine';
  assert.equal(emailTemplate(c).body, 'Hi [Contact], mine');
  c.settings.reminders = { on: true, steps: DEFAULT_REMINDER_STEPS.map((s, i) => ({ ...s, body: i ? s.body.replace('[First Name]', '[Contact]') : 'Mine [Contact]' })) };
  assert.equal(companySteps(c)[0].body, 'Mine [Contact]');
  assert.equal(companySteps(c)[1].body, DEFAULT_REMINDER_STEPS[1].body);
});

test('wording typed in the preview is used for that one send only', () => {
  const c = fixture();
  c.invoices.push(invoice(c, { id: 'a' }));
  const d = analyse(c).docs.get('a');
  const step = DEFAULT_REMINDER_STEPS[2];
  const mail = reminderEmail(c, d, step, '2026-06-07', { subject: 'Sam, a quick one', body: 'Hi Sam,\n\nAny news on [Number]?' });
  assert.equal(mail.subject, 'Sam, a quick one');
  assert.equal(mail.text, 'Hi Sam,\n\nAny news on A?');
  assert.equal(mail.to, 'billing@acme.test');
  assert.equal(reminderEmail(c, d, step, '2026-06-07').subject, 'Invoice A is 7 days overdue', 'the step itself is unchanged');
});
