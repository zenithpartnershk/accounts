import { addDays } from './reports.js';
import { analyse } from './posting.js';
import { invoiceEmail, fillEmail, emailTemplate, parseEmails } from './email.js';

const pad = (n, w = 2) => String(n).padStart(w, '0');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Next invoice or credit note number, and bump the counter.
export function takeNumber(company, credit) {
  const s = company.settings;
  if (credit) return s.creditPrefix + pad(s.nextCreditNumber++, 4);
  return s.invoicePrefix + pad(s.nextInvoiceNumber++, 4);
}

// unit: 'week' | 'month' | 'year'. anchorDay keeps "31st" rules on month end
// after passing through a short month.
export function stepDate(date, every, unit, anchorDay) {
  if (unit === 'week') return addDays(date, 7 * every);
  const y = +date.slice(0, 4), m = +date.slice(5, 7) - 1;
  const total = y * 12 + m + every * (unit === 'year' ? 12 : 1);
  const ny = Math.floor(total / 12), nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${pad(nm + 1)}-${pad(Math.min(anchorDay || +date.slice(8, 10), last))}`;
}

// "[Month]" and "[Year]" in text become the invoice date's month and year.
export function fillPlaceholders(text, date) {
  return String(text || '').replace(/\[month\]/gi, MONTHS[+date.slice(5, 7) - 1]).replace(/\[year\]/gi, date.slice(0, 4));
}

// The saved payment details that fit a currency: an exact currency match first,
// then a set marked for any currency.
export function pickPaymentProfile(company, currency) {
  return pickPaymentProfiles(company, currency)[0] || null;
}

// Every saved set that fits a currency: all sets for exactly that currency, or,
// when there are none, all sets marked for any currency.
export function pickPaymentProfiles(company, currency) {
  const list = company.settings.paymentProfiles || [];
  const exact = list.filter((p) => p.currency === currency);
  return exact.length ? exact : list.filter((p) => !p.currency);
}

// The sets chosen on a document, as ids. Older documents stored a single id.
export const profileIds = (doc) => doc.paymentProfileIds || (doc.paymentProfileId && doc.paymentProfileId !== 'none' ? [doc.paymentProfileId] : []);

// The text printed on the invoice for the chosen sets, in the order they are
// saved in Settings. One set prints as it is; several are each headed by their name.
export function paymentText(company, ids) {
  const chosen = (company.settings.paymentProfiles || []).filter((p) => ids.includes(p.id));
  if (chosen.length <= 1) return chosen[0]?.text || '';
  return chosen.map((p) => `${p.name}\n${p.text}`).join('\n\n');
}

const MAX_PER_RUN = 60;

// Create every invoice that has fallen due up to `today`. There is no server,
// so this runs when the company is opened. Safe to run again: each rule's
// nextDate moves on as invoices are made. Returns how many were created.
// rateFor(currency, date) may return that day's rate for rules set to use it;
// when it returns nothing the rule's own rate is used.
export function runRecurring(company, today, uid, rateFor = () => undefined) {
  let made = 0;
  for (const r of company.recurring) {
    let guard = 0;
    while (r.active && r.nextDate <= today && guard++ < MAX_PER_RUN) {
      if (r.endDate && r.nextDate > r.endDate) { r.active = false; break; }
      const t = r.template, date = r.nextDate;
      const locked = company.settings.lockDate && date <= company.settings.lockDate;
      const foreign = t.currency !== company.settings.baseCurrency;
      const rate = (foreign && t.rateMode !== 'fixed' && rateFor(t.currency, date)) || t.rate;
      // Template: paymentProfileIds missing = match the currency; [] = none; else the chosen sets.
      const known = new Set((company.settings.paymentProfiles || []).map((p) => p.id));
      const chosen = profileIds(t).filter((id) => known.has(id));
      const payIds = t.kind !== 'sale' || t.paymentProfileId === 'none' || (t.paymentProfileIds && !t.paymentProfileIds.length) ? []
        : chosen.length ? chosen : pickPaymentProfiles(company, t.currency).map((p) => p.id);
      company.invoices.push({
        id: uid(), kind: t.kind, credit: false, recurringId: r.id,
        number: t.kind === 'sale' ? takeNumber(company, false) : '',
        contactId: t.contactId, date, dueDate: addDays(date, t.dueDays ?? 0),
        currency: t.currency, rate, taxMode: t.taxMode, reference: fillPlaceholders(t.reference, date),
        status: locked ? 'draft' : r.createAs,
        ...(r.autoEmail && t.kind === 'sale' ? { emailPending: true } : {}),
        // Cc and wording travel with the invoice, so a send by hand uses them too.
        ...(t.kind === 'sale' && parseEmails(r.cc).list.length ? { emailCc: parseEmails(r.cc).list } : {}),
        ...(t.kind === 'sale' && (r.email?.subject?.trim() || r.email?.body?.trim()) ? { emailText: { subject: (r.email.subject || '').trim(), body: (r.email.body || '').trim() } } : {}),
        // So do its own reminders. Later changes to the repeating invoice reach invoices made from then on.
        ...(t.kind === 'sale' && r.reminders ? { reminders: structuredClone(r.reminders) } : {}),
        ...(payIds.length ? { paymentProfileIds: payIds, paymentDetails: paymentText(company, payIds) } : {}),
        lines: t.lines.map((l) => ({ ...l, description: fillPlaceholders(l.description, date) })),
      });
      made++;
      r.nextDate = stepDate(date, r.every, r.unit, r.anchorDay);
      if (r.endDate && r.nextDate > r.endDate) r.active = false;
    }
  }
  return made;
}

// The email a repeating invoice would send next, built by the same code that builds the real one, so
// what you see is what goes out. Nothing is saved: it works on a throwaway copy. The invoice number and
// the day's exchange rate are filled in at the moment the real invoice is created.
// Returns null when there is nothing to send (a bill, or no valid next date).
export function previewRecurring(company, r) {
  if (r.template.kind !== 'sale' || !/^\d{4}-\d{2}-\d{2}$/.test(r.nextDate || '')) return null;
  const rule = { ...structuredClone(r), active: true, createAs: 'approved', autoEmail: true, endDate: r.nextDate };
  const sandbox = { ...company, settings: { ...company.settings, lockDate: null }, invoices: [], recurring: [rule] };
  if (runRecurring(sandbox, rule.nextDate, () => 'preview') < 1) return null;
  const inv = sandbox.invoices[0];
  const d = analyse(sandbox).docs.get(inv.id);
  const email = invoiceEmail(sandbox, d);
  const tpl = emailTemplate(company, company.contacts.find((x) => x.id === inv.contactId));
  // Text in [brackets] that was not filled in is almost always a typo such as [Contacts].
  const left = [...new Set([email.subject, fillEmail(inv.emailText?.body || tpl.body, sandbox, d), inv.reference, ...inv.lines.map((l) => l.description)]
    .flatMap((t) => String(t || '').match(/\[[a-z ]+\]/gi) || []))];
  const notes = [];
  if (!email.to) notes.push('This contact has no email address. Add one in Contacts.');
  if (left.length) notes.push(`Text in brackets was not filled in: ${left.join(' ')}. Check the spelling in this invoice or in Settings, Invoice email.`);
  if (d.totals.total <= 0) notes.push('The total is zero or less.');
  if (!inv.paymentDetails) notes.push('No payment details will show on the invoice.');
  const cc = parseEmails([r.cc || '', company.contacts.find((x) => x.id === inv.contactId)?.emailCc || ''].join(','));
  if (cc.bad.length) notes.push(`These Cc addresses do not look right and will be skipped: ${cc.bad.join(', ')}.`);
  if (email.sendAs === 'body' && !email.html.includes('cid:logo') && company.settings.logo) notes.push('The logo could not be attached.');
  return { inv, d, email, notes, logo: company.settings.logo || '', company: sandbox };
}
