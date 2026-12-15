// Payment reminders: the step editor used in Settings, on a contact and on a repeating invoice,
// and the dashboard list of reminders that are due.
import { html, useState, useStore, go, fmt, fmtDate, contactName, act, ask, toast, Field, Modal, RowOpen } from './lib.js';
import { uid, today, sendReminder, skipReminder, canSendMail } from '../store/store.js';
import { MAX_REMINDER_STEPS, stepLabel, reminderEmail, reminderNotes } from '../core/reminders.js';

const TAGS = 'Words in [brackets] are filled in: the same ones as invoice emails, such as [First Name], plus [Days Overdue]. [Amount Due] is what is still unpaid.';

const whenOf = (s) => s.when ?? (s.offset < 0 ? 'before' : s.offset > 0 ? 'after' : 'on');
const daysOf = (s) => s.days ?? String(Math.abs(s.offset || 0));
const offsetOf = (when, days) => (when === 'on' ? 0 : String(days).trim() === '' ? '' : (when === 'before' ? -1 : 1) * Math.abs(Math.round(+days) || 0));

// steps: [{ id, offset, subject, body }]. `when` and `days` ride along while typing and are dropped on save.
export function StepsEditor({ steps, onChange }) {
  const patch = (i, p) => onChange(steps.map((s, k) => {
    if (k !== i) return s;
    const next = { ...s, ...p };
    if ('when' in p || 'days' in p) { next.when = whenOf(next); next.days = next.when === 'on' ? '0' : daysOf(next) === '0' && 'when' in p ? '7' : daysOf(next); next.offset = offsetOf(next.when, next.days); }
    return next;
  }));
  const add = () => {
    const last = Math.max(0, ...steps.map((s) => +s.offset || 0));
    onChange([...steps, { id: uid(), offset: last + 7, subject: 'Invoice [Number] is [Days Overdue] days overdue', body: 'Hi [First Name],\n\nInvoice [Number] was due on [Due Date] and [Currency] [Amount Due] is still unpaid. A copy is with this email.\n\nThanks,\n[Company]' }]);
  };
  return html`<div class="rem-steps">
    ${steps.map((s, i) => html`<fieldset class="rem-step" key=${s.id}>
      <legend>Reminder ${i + 1}</legend>
      <div class="form-grid">
        <div class="rem-when"><${Field} label="When" name=${`reminder-${i}-days`}><div class="pair">
          <input class="num" type="number" min="0" aria-label=${`Reminder ${i + 1} days`} value=${daysOf(s)} disabled=${whenOf(s) === 'on'} onInput=${(e) => patch(i, { days: e.target.value })} />
          <select aria-label=${`Reminder ${i + 1} timing`} value=${whenOf(s)} onChange=${(e) => patch(i, { when: e.target.value })}>
            <option value="before">days before the due date</option><option value="on">on the due date</option><option value="after">days after the due date</option></select></div><//>
          <button onClick=${() => onChange(steps.filter((_, k) => k !== i))} disabled=${steps.length < 2} aria-label=${`Remove reminder ${i + 1}`}>Remove</button></div>
        <${Field} label="Subject" class="wide" name=${`reminder-${i}-subject`}><input value=${s.subject} onInput=${(e) => patch(i, { subject: e.target.value })} /><//>
        <${Field} label="Message" class="wide" name=${`reminder-${i}-body`}><textarea rows="5" value=${s.body} onInput=${(e) => patch(i, { body: e.target.value })} /><//>
      </div>
    </fieldset>`)}
    <p class="actions left"><button onClick=${add} disabled=${steps.length >= MAX_REMINDER_STEPS}>Add a reminder</button>
      <span class="muted">${steps.length >= MAX_REMINDER_STEPS ? `${MAX_REMINDER_STEPS} is the most.` : TAGS}</span></p>
  </div>`;
}

// For a contact or a repeating invoice: follow the level above, keep its own steps, or never remind.
// value: undefined | { mode: 'own', steps } | { mode: 'never' }. inherit: { label, steps } is what applies when nothing is set here.
export function ReminderChoice({ value, onChange, inherit }) {
  const mode = value?.mode === 'own' || value?.mode === 'never' ? value.mode : '';
  const pick = (m) => onChange(m === 'own' ? { mode: 'own', steps: structuredClone(inherit.steps) } : m === 'never' ? { mode: 'never' } : undefined);
  return html`<div class="form-grid">
      <${Field} label="Payment reminders" name="reminders"><select value=${mode} onChange=${(e) => pick(e.target.value)}>
        <option value="">${inherit.label}</option><option value="own">Own reminders</option><option value="never">Never send reminders</option></select><//>
    </div>
    ${mode === '' && html`<ul class="rem-list">${inherit.steps.map((s) => html`<li key=${s.id}><strong>${stepLabel(s.offset)}</strong> ${s.subject}</li>`)}</ul>`}
    ${mode === 'own' && html`<${StepsEditor} steps=${value.steps} onChange=${(steps) => onChange({ mode: 'own', steps })} />`}`;
}

const lateText = (late) => (late > 0 ? `${late} day${late === 1 ? '' : 's'} overdue` : late === 0 ? 'Due today' : `Due in ${-late} day${late === -1 ? '' : 's'}`);

// One reminder email as it will go out, with anything worth checking listed first.
// sample: a made-up invoice (from a repeating invoice not yet run), so notes about the real one are left out.
export function ReminderMail({ company, d, step, on, sample }) {
  const mail = reminderEmail(company, d, step, on);
  const notes = reminderNotes(company, d, mail).filter((n) => !sample || !/never emailed/.test(n));
  return html`<div class="rem-mail-box">
    ${notes.length > 0 && html`<ul class="mail-notes" aria-label="Things to check">${notes.map((n) => html`<li key=${n}><strong>Check:</strong> ${n}</li>`)}</ul>`}
    <dl class="rem-head">
      <dt>To</dt><dd>${mail.to || html`<em>(no address)</em>`}</dd>
      ${mail.cc && html`<dt>Cc</dt><dd>${mail.cc}</dd>`}
      ${mail.bcc && html`<dt>Bcc</dt><dd>${mail.bcc}</dd>`}
      <dt>Subject</dt><dd>${mail.subject}</dd>
      ${mail.sendAs === 'pdf' && html`<dt>Attached</dt><dd>${mail.attachName}</dd>`}
    </dl>
    <div class="rem-mail">${mail.text}</div>
    ${mail.sendAs !== 'pdf' && html`<p class="muted">The invoice itself follows the message, inside the email.</p>`}
  </div>`;
}

// One due reminder, opened from the list: the email as it will go, with the subject and message open to change for this one send.
function ReminderSend({ x, canSend, onClose }) {
  const s = useStore();
  const first = reminderEmail(s.company, x.d, x.step, today());
  const [draft, setDraft] = useState({ subject: first.subject, body: first.text });
  const changed = draft.subject !== first.subject || draft.body !== first.text;
  const mail = reminderEmail(s.company, x.d, x.step, today(), draft);
  const notes = reminderNotes(s.company, x.d, mail);
  const send = async () => { if ((await act(() => sendReminder(x.d.inv.id, x.step.id, changed ? draft : undefined).then(() => true), 'Reminder sent'))) onClose(); };
  return html`<${Modal} title=${`Reminder for ${x.d.inv.number || contactName(x.d.inv.contactId)}`} wide onClose=${onClose} dirty=${changed}>
    <p class="muted">${stepLabel(x.step.offset)}. ${lateText(x.late)}. Wording from ${x.from === 'repeating' ? 'its repeating invoice' : x.from === 'contact' ? 'the contact' : 'Settings'}.</p>
    ${notes.length > 0 && html`<ul class="mail-notes" aria-label="Things to check">${notes.map((n) => html`<li key=${n}><strong>Check:</strong> ${n}</li>`)}</ul>`}
    <dl class="rem-head">
      <dt>To</dt><dd>${mail.to || html`<em>(no address)</em>`}</dd>
      ${mail.cc && html`<dt>Cc</dt><dd>${mail.cc}</dd>`}
      ${mail.bcc && html`<dt>Bcc</dt><dd>${mail.bcc}</dd>`}
      ${mail.sendAs === 'pdf' && html`<dt>Attached</dt><dd>${mail.attachName}</dd>`}
    </dl>
    <div class="form-grid">
      <${Field} label="Subject" class="wide" name="reminderSubject"><input value=${draft.subject} onInput=${(e) => setDraft({ ...draft, subject: e.target.value })} /><//>
      <${Field} label="Message" class="wide" name="reminderBody" hint="Changes here are for this one email. To change every reminder to this client, open them in Contacts and choose Own reminders."><textarea rows="9" value=${draft.body} onInput=${(e) => setDraft({ ...draft, body: e.target.value })} /><//>
    </div>
    ${mail.sendAs !== 'pdf' && html`<p class="muted">The invoice itself follows the message, inside the email.</p>`}
    <div class="modal-foot">${changed && html`<button onClick=${() => setDraft({ subject: first.subject, body: first.text })}>Put the wording back</button>`}<span class="grow" />
      <button class="primary" disabled=${!canSend || !x.to} onClick=${send}>Send</button></div>
  <//>`;
}

// Dashboard: every reminder due today. Nothing goes to a client without a press here.
export function RemindersDue() {
  const s = useStore();
  const [show, setShow] = useState(null); // invoice id being previewed
  const rows = s.reminders;
  if (!rows.length) return null;
  const canSend = canSendMail();
  const ready = rows.filter((x) => x.to);
  const send = (x) => act(() => sendReminder(x.d.inv.id, x.step.id), 'Reminder sent');
  const sendAll = async () => (await ask({ title: `Send ${ready.length} reminder${ready.length === 1 ? '' : 's'} now?`, yes: 'Send',
    body: 'Each goes from your Gmail to its contact. Payments you have not recorded yet are not known to the app, so check the bank first.' })) && act(async () => {
    const failed = [];
    let sent = 0;
    for (const x of ready) {
      try { await sendReminder(x.d.inv.id, x.step.id); sent++; } catch (e) { failed.push(`${x.d.inv.number || contactName(x.d.inv.contactId)}: ${e.message}`); }
    }
    if (failed.length) throw new Error(`${sent} sent. Not sent: ${failed.join(' ')}`);
    toast(`${sent} reminder${sent === 1 ? '' : 's'} sent`);
  });
  const open = show && rows.find((x) => x.d.inv.id === show);
  return html`<div class="card" id="reminders-due"><div class="card-head"><h3>Reminders due <small>${rows.length}</small></h3>
      <div class="actions">${canSend ? ready.length > 1 && html`<button class="primary" onClick=${sendAll}>Send all ${ready.length}</button>` : html`<button onClick=${() => go('settings')}>Email settings</button>`}</div></div>
    ${!canSend && html`<p class="muted">Google is not connected with email on, so reminders cannot be sent yet.</p>`}
    <div class="table-scroll"><table class="grid rem-table">
      <thead><tr><th>Invoice</th><th>To</th><th class="num">Unpaid</th><th>Due</th><th>Reminder</th><th></th></tr></thead>
      <tbody>${rows.map((x) => html`<tr key=${x.d.inv.id}>
        <td><${RowOpen} href=${`#/sales/${x.d.inv.id}`}>${x.d.inv.number || '(no number)'}<//></td>
        <td>${contactName(x.d.inv.contactId)}${!x.to && html` <span class="tag warn">no email address</span>`}${!x.emailed && html` <span class="tag">not emailed from the app</span>`}</td>
        <td class="num">${fmt(x.d.outstanding, x.d.inv.currency)} <small>${x.d.inv.currency}</small></td>
        <td>${fmtDate(x.d.inv.dueDate)}<br /><small>${lateText(x.late)}</small></td>
        <td>${stepLabel(x.step.offset)}</td>
        <td class="row-actions"><button onClick=${() => setShow(x.d.inv.id)}>Preview</button>
          <button class="primary" disabled=${!canSend || !x.to} onClick=${() => send(x)}>Send</button>
          <button onClick=${() => act(() => skipReminder(x.d.inv.id, x.step.id))}>Skip</button></td></tr>`)}</tbody>
    </table></div>
    ${open && html`<${ReminderSend} x=${open} canSend=${canSend} onClose=${() => setShow(null)} />`}
  </div>`;
}
