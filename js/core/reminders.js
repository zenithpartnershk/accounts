// Payment reminders: who is due a nudge today, and the email for it.
// Nothing here sends anything. The app lists what is due and the user presses Send.
import { addDays, daysBetween } from './reports.js';
import { invoiceEmail, parseEmails } from './email.js';

export const MAX_REMINDER_STEPS = 6;

// offset: days from the due date. Negative is before it, 0 is the day itself.
export const DEFAULT_REMINDER_STEPS = [
  { id: 'before3', offset: -3, subject: 'Invoice [Number] is due on [Due Date]',
    body: 'Hi [First Name],\n\nA quick note that invoice [Number] for [Currency] [Amount Due] is due on [Due Date]. A copy is with this email.\n\nThanks,\n[Company]' },
  { id: 'due', offset: 0, subject: 'Invoice [Number] is due today',
    body: 'Hi [First Name],\n\nInvoice [Number] for [Currency] [Amount Due] is due today. A copy is with this email. If you have already paid, please ignore this.\n\nThanks,\n[Company]' },
  { id: 'after7', offset: 7, subject: 'Invoice [Number] is [Days Overdue] days overdue',
    body: 'Hi [First Name],\n\nInvoice [Number] was due on [Due Date] and [Currency] [Amount Due] is still unpaid. A copy is with this email. If you have already paid, please ignore this.\n\nThanks,\n[Company]' },
  { id: 'after14', offset: 14, subject: 'Second notice: invoice [Number] is overdue',
    body: 'Hi [First Name],\n\nInvoice [Number] is now [Days Overdue] days overdue and [Currency] [Amount Due] is still unpaid. Please pay it, or tell me when to expect payment. A copy is with this email.\n\nThanks,\n[Company]' },
];

export const stepLabel = (offset) => (offset === 0 ? 'On the due date' : `${Math.abs(offset)} day${Math.abs(offset) === 1 ? '' : 's'} ${offset < 0 ? 'before' : 'after'} the due date`);

const sorted = (steps) => [...steps].sort((a, b) => a.offset - b.offset);

// The company's own steps: the saved list, or the starting set until one is saved.
// A saved step still holding an earlier starting wording (greeting by [Contact]) follows the current one.
export const companySteps = (company) => sorted((company.settings.reminders?.steps || DEFAULT_REMINDER_STEPS).map((s) => {
  const now = DEFAULT_REMINDER_STEPS.find((x) => x.id === s.id);
  return now && s.body === now.body.replace('Hi [First Name],', 'Hi [Contact],') ? { ...s, body: now.body } : s;
}));

// Check a list of steps before saving. Returns a tidy, sorted copy; throws with a plain reason.
export function cleanSteps(steps, uid) {
  const fail = (msg, i, part) => { const e = new Error(msg); e.field = `reminder-${i}-${part}`; throw e; };
  if (!Array.isArray(steps) || !steps.length) throw new Error('Add at least one reminder, or choose not to send reminders.');
  if (steps.length > MAX_REMINDER_STEPS) throw new Error(`No more than ${MAX_REMINDER_STEPS} reminders.`);
  const out = steps.map((s, i) => {
    const offset = Math.round(Number(s.offset));
    if (!Number.isFinite(offset) || String(s.offset).trim() === '' || offset < -90 || offset > 365) fail(`Reminder ${i + 1}: the number of days must be between 0 and ${s.offset < 0 ? 90 : 365}.`, i, 'days');
    if (!String(s.subject || '').trim()) fail(`Reminder ${i + 1} needs a subject.`, i, 'subject');
    if (!String(s.body || '').trim()) fail(`Reminder ${i + 1} needs a message.`, i, 'body');
    return { id: s.id || uid(), offset, subject: s.subject.trim(), body: s.body.trim() };
  });
  out.forEach((s, i) => { if (out.findIndex((x) => x.offset === s.offset) !== i) fail(`Two reminders are set for the same day (${stepLabel(s.offset).toLowerCase()}).`, i, 'days'); });
  return sorted(out);
}

// A choice saved on a contact or a repeating invoice: nothing (use the level above), its own steps, or never.
export function cleanChoice(choice, uid) {
  if (!choice || !['own', 'never'].includes(choice.mode)) return undefined;
  return choice.mode === 'never' ? { mode: 'never' } : { mode: 'own', steps: cleanSteps(choice.steps, uid) };
}

// Which steps apply to one invoice. The most specific level wins whole: the invoice's own
// (carried from its repeating invoice), then the contact's, then the company's.
// off: why no reminder will ever be due, or null.
export function reminderSchedule(company, inv) {
  if (!company.settings.reminders?.on) return { steps: [], from: 'company', off: 'Reminders are switched off in Settings.' };
  if (inv.remindersOff) return { steps: [], from: 'invoice', off: 'Reminders are stopped for this invoice.' };
  const contact = company.contacts.find((c) => c.id === inv.contactId);
  const own = inv.reminders || contact?.reminders;
  const from = inv.reminders ? 'repeating' : contact?.reminders ? 'contact' : 'company';
  if (own?.mode === 'never') return { steps: [], from, off: from === 'contact' ? 'This contact is set to never be reminded.' : 'The repeating invoice that made this is set to send no reminders.' };
  return { steps: sorted(own?.mode === 'own' && own.steps?.length ? own.steps : companySteps(company)), from, off: null };
}

const chased = (inv, d) => inv.kind === 'sale' && !inv.credit && inv.status === 'approved' && d && d.outstanding > 0 && /^\d{4}-\d{2}-\d{2}$/.test(inv.dueDate || '');
// A step counts only if its day falls after the invoice date: an invoice due on the day it is raised gets no "due today" note.
const applies = (inv, step) => addDays(inv.dueDate, step.offset) > inv.date;
const handled = (inv, step) => (inv.reminderLog || []).some((l) => l.stepId === step.id || l.offset >= step.offset);

// Every reminder to offer today. One per invoice at most: where several steps have passed
// (the app was closed, or reminders were only just switched on) only the latest is offered,
// so a client never gets a burst. A step that was sent or skipped is never offered again.
export function dueReminders(company, analysis, todayStr) {
  const out = [];
  for (const inv of company.invoices) {
    const d = analysis.docs.get(inv.id);
    if (!chased(inv, d)) continue;
    const sched = reminderSchedule(company, inv);
    if (sched.off) continue;
    const late = daysBetween(inv.dueDate, todayStr);
    const step = sched.steps.filter((s) => s.offset <= late && applies(inv, s)).pop();
    if (!step || handled(inv, step)) continue;
    if ((inv.reminderLog || []).some((l) => l.on === todayStr && !l.skipped)) continue; // never two in one day
    out.push({ d, step, late, from: sched.from, to: company.contacts.find((c) => c.id === inv.contactId)?.email || '', emailed: !!inv.sentAt });
  }
  return out.sort((a, b) => b.late - a.late || (a.d.inv.number < b.d.inv.number ? -1 : 1));
}

// The next reminder still to come for one invoice, for display: { step, date } or null.
export function nextReminder(company, d, todayStr) {
  if (!chased(d.inv, d)) return null;
  const sched = reminderSchedule(company, d.inv);
  if (sched.off) return null;
  const step = sched.steps.find((s) => applies(d.inv, s) && !handled(d.inv, s) && addDays(d.inv.dueDate, s.offset) > todayStr);
  return step ? { step, date: addDays(d.inv.dueDate, step.offset) } : null;
}

// The email for one step. Same recipient, Cc, Bcc and attachment as the invoice email; only the wording differs.
// wording: { subject, body } typed for this one send, in place of the step's own.
export function reminderEmail(company, d, step, todayStr, wording) {
  return invoiceEmail(company, d, { subject: wording?.subject ?? step.subject, body: wording?.body ?? step.body, vars: { 'days overdue': String(Math.max(0, daysBetween(d.inv.dueDate, todayStr))) } });
}

// Things to look at before a reminder goes. Empty when all is well.
export function reminderNotes(company, d, mail) {
  const notes = [];
  const contact = company.contacts.find((c) => c.id === d.inv.contactId);
  if (!mail.to) notes.push('This contact has no email address. Add one in Contacts.');
  const left = [...new Set(`${mail.subject}\n${mail.text}`.match(/\[[a-z ]+\]/gi) || [])];
  if (left.length) notes.push(`Text in brackets was not filled in: ${left.join(' ')}. Check the spelling in the reminder wording.`);
  const bad = parseEmails([contact?.emailCc || '', ...(d.inv.emailCc || [])].join(',')).bad;
  if (bad.length) notes.push(`These Cc addresses do not look right and will be skipped: ${bad.join(', ')}.`);
  if (!d.inv.sentAt) notes.push('This invoice was never emailed from the app. Make sure the client has it.');
  return notes;
}
