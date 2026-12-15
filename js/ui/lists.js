import { html, useState, useEffect, useRef, useStore, go, fmt, fmtDate, base, act, Money, Field, Modal, Empty, Page, AccountSelect, CurrencySelect, RowOpen, useDirty, saved, contactForm } from './lib.js';
import { update, uid, today } from '../store/store.js';
import { emailTemplate, parseEmails } from '../core/email.js';
import { companySteps, cleanChoice } from '../core/reminders.js';
import { ReminderChoice } from './reminders.js';
import { TYPES } from '../core/accounts.js';
import { balances } from '../core/reports.js';
import { validateJournal, checkLock } from '../core/validate.js';

// ---- contacts ----

export function Contacts() {
  const s = useStore();
  const [edit, setEdit] = useState(null);
  const [q, setQ] = useState('');
  const owing = new Map();
  for (const d of s.analysis.docs.values()) {
    if (d.inv.status !== 'approved' || !d.outstanding) continue;
    const k = d.inv.contactId + d.inv.kind;
    owing.set(k, (owing.get(k) || 0) + (d.inv.credit ? -1 : 1) * (d.baseTotal - d.settlements.reduce((t, x) => t + x.base, 0)));
  }
  const rows = s.company.contacts.filter((c) => `${c.name} ${c.company || ''} ${c.firstName || ''} ${c.lastName || ''} ${c.recipient || ''} ${c.email || ''}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
  return html`<${Page} title="Contacts" actions=${html`<button class="primary" onClick=${() => setEdit({ id: uid(), name: '', company: '', firstName: '', lastName: '', recipient: '', email: '', address: '', taxNumber: '' })}>New contact</button>`}>
    <div class="toolbar"><span /><input type="search" placeholder="Search" value=${q} onInput=${(e) => setQ(e.target.value)} /></div>
    ${rows.length ? html`<table class="grid click">
      <thead><tr><th>Name</th><th>Company</th><th>Recipient</th><th>Email</th><th class="num">They owe you (${base()})</th><th class="num">You owe them (${base()})</th></tr></thead>
      <tbody>${rows.map((c) => html`<tr key=${c.id} onClick=${() => setEdit(structuredClone(c))}><td><${RowOpen} onOpen=${() => setEdit(structuredClone(c))}>${c.name}<//></td><td>${c.company}</td><td>${c.recipient}</td><td>${c.email}</td>
        <td class="num">${owing.get(c.id + 'sale') ? fmt(owing.get(c.id + 'sale'), base()) : ''}</td>
        <td class="num">${owing.get(c.id + 'bill') ? fmt(owing.get(c.id + 'bill'), base()) : ''}</td></tr>`)}</tbody>
    </table>` : html`<${Empty}>${s.company.contacts.length ? 'No contact matches that search.'
      : html`<p>No contacts yet. Customers and suppliers both live here. They are also added for you when a bill or a bank line names someone new.</p>
        <button class="primary" onClick=${() => setEdit({ id: uid(), name: '', company: '', firstName: '', lastName: '', recipient: '', email: '', address: '', taxNumber: '' })}>New contact</button>`}<//>`}
    ${edit && html`<${ContactModal} contact=${edit} onClose=${() => setEdit(null)} />`}
  <//>`;
}

// Lets any contact pick box open this form: lib.js holds the hook, this component answers it.
export function ContactFormHost() {
  const [job, setJob] = useState(null);
  useEffect(() => { contactForm.open = (onSaved) => setJob({ onSaved, contact: { id: uid(), name: '', company: '', firstName: '', lastName: '', recipient: '', email: '', address: '', taxNumber: '' } }); }, []);
  if (!job) return null;
  return html`<${ContactModal} contact=${job.contact} onClose=${() => setJob(null)} onSaved=${job.onSaved} />`;
}

function ContactModal({ contact, onClose, onSaved }) {
  const s = useStore();
  const [c, setC] = useState(contact);
  const first = useRef(JSON.stringify(contact));
  const exists = s.company.contacts.some((x) => x.id === c.id);
  const set = (k) => (e) => setC({ ...c, [k]: e.target.value });
  const company = emailTemplate(s.company);
  const save = () => act(async () => {
    if (!c.name.trim()) { const e = new Error('Name is missing.'); e.field = 'name'; throw e; }
    const cc = parseEmails(c.emailCc);
    if (cc.bad.length) { const e = new Error(`These Cc addresses do not look right: ${cc.bad.join(', ')}. Separate addresses with commas.`); e.field = 'emailCc'; throw e; }
    const [firstName, lastName] = [(c.firstName || '').trim(), (c.lastName || '').trim()];
    const next = { ...c, name: c.name.trim(), firstName, lastName, recipient: `${firstName} ${lastName}`.trim(), emailCc: cc.list.join(', '), emailSubject: (c.emailSubject || '').trim(), emailBody: (c.emailBody || '').trim() };
    for (const k of ['emailCc', 'emailSubject', 'emailBody']) if (!next[k]) delete next[k];
    next.reminders = cleanChoice(c.reminders, uid);
    if (!next.reminders) delete next.reminders;
    await update((co) => { const i = co.contacts.findIndex((x) => x.id === next.id); if (i >= 0) co.contacts[i] = next; else co.contacts.push(next); });
    onClose();
    onSaved?.(next.id);
  }, 'Saved');
  const remove = () => act(async () => {
    const co = s.company;
    if (co.invoices.some((i) => i.contactId === c.id) || co.bankTxns.some((t) => t.contactId === c.id) || co.recurring.some((r) => r.template.contactId === c.id)) {
      throw new Error('This contact is used on documents and cannot be deleted.');
    }
    await update((d) => { d.contacts = d.contacts.filter((x) => x.id !== c.id); }, { undo: `Contact "${c.name}" deleted` });
    onClose();
  });
  return html`<${Modal} title=${exists ? 'Edit contact' : 'New contact'} onClose=${onClose} dirty=${JSON.stringify(c) !== first.current}>
    <div class="form-grid two">
      <${Field} label="Name" class="wide" name="name" hint="How this contact appears in lists and pick boxes"><input data-autofocus value=${c.name} onInput=${set('name')} /><//>
      <${Field} label="Company name" hint="Printed on invoices. Left blank, the name above is used"><input value=${c.company || ''} onInput=${set('company')} /><//>
      <${Field} label="Recipient first name" hint="Greets them in emails: Hi [First Name]"><input value=${c.firstName || ''} autocomplete="off" onInput=${set('firstName')} /><//>
      <${Field} label="Recipient last name" hint="First and last name print as Attn: on invoices"><input value=${c.lastName || ''} autocomplete="off" onInput=${set('lastName')} /><//>
      <${Field} label="Email" hint="Used when emailing invoices"><input type="email" value=${c.email || ''} onInput=${set('email')} /><//>
      <${Field} label="Tax number"><input value=${c.taxNumber || ''} onInput=${set('taxNumber')} /><//>
      <${Field} label="Address" class="wide"><textarea rows="3" value=${c.address || ''} onInput=${set('address')} /><//>
    </div>
    <h3>Invoice emails to this contact</h3>
    <p class="muted">Leave a box empty to use the company wording from Settings. Words in [brackets] are filled in, as in Settings.</p>
    <div class="form-grid two">
      <${Field} label="Always Cc (optional)" class="wide" name="emailCc" hint="Copied on every invoice email to this contact. Separate addresses with commas."><input type="text" inputmode="email" autocomplete="off" value=${c.emailCc || ''} placeholder="finance@client.com, manager@client.com" onInput=${set('emailCc')} /><//>
      <${Field} label="Subject (optional)" class="wide"><input value=${c.emailSubject || ''} placeholder=${company.subject} onInput=${set('emailSubject')} /><//>
      <${Field} label="Message (optional)" class="wide"><textarea rows="6" value=${c.emailBody || ''} placeholder=${company.body} onInput=${set('emailBody')} /><//>
    </div>
    ${(c.emailSubject || c.emailBody) && html`<p class="actions left"><button onClick=${() => setC({ ...c, emailSubject: '', emailBody: '' })}>Use the company wording</button></p>`}
    <h3>Payment reminders to this contact</h3>
    <p class="muted">${s.company.settings.reminders?.on ? 'For unpaid invoices to this contact. A repeating invoice with its own reminders uses those instead.' : 'Reminders are switched off in Settings, so nothing is sent until you switch them on there.'}</p>
    <${ReminderChoice} value=${c.reminders} onChange=${(v) => { const { reminders, ...rest } = c; setC(v ? { ...rest, reminders: v } : rest); }}
      inherit=${{ label: 'Use the company reminders', steps: companySteps(s.company) }} />
    <div class="modal-foot">${exists && html`<button class="danger" onClick=${remove}>Delete</button>`}<span class="grow" />
      <button onClick=${onClose}>Cancel</button><button class="primary" onClick=${save}>Save</button></div>
  <//>`;
}

// ---- chart of accounts ----

const SYSTEM_NOTE = { ar: 'Customer invoices post here', ap: 'Supplier bills post here', tax: 'Tax on sales and purchases', fx: 'Exchange gains and losses', retained: 'Past years\' profit' };

export function Accounts() {
  const s = useStore();
  const [edit, setEdit] = useState(null);
  const bal = balances(s.journals);
  return html`<${Page} title="Chart of accounts" actions=${html`<button class="primary" onClick=${() => setEdit({ type: 'expense' })}>New account</button>`}>
    <table class="grid click">
      <thead><tr><th>Code</th><th>Name</th><th>Type</th><th class="num">Balance (${base()})</th></tr></thead>
      <tbody>${Object.entries(TYPES).map(([type, t]) => s.company.accounts.filter((a) => a.type === type).sort((a, b) => a.code.localeCompare(b.code)).map((a) => {
        const v = bal.get(a.id)?.amount || 0;
        return html`<tr key=${a.id} class=${a.archived ? 'faded' : ''} onClick=${() => setEdit(structuredClone(a))}><td><${RowOpen} onOpen=${() => setEdit(structuredClone(a))}>${a.code}<//></td>
          <td>${a.name}${a.currency && a.currency !== base() ? html` <span class="tag">${a.currency}</span>` : ''}${a.system ? html` <span class="tag" title=${SYSTEM_NOTE[a.system]}>system</span>` : ''}${a.archived ? html` <span class="tag">archived</span>` : ''}</td>
          <td>${t.label}</td><td class="num">${v ? fmt(['asset', 'expense'].includes(t.cls) ? v : -v, base()) : ''}</td></tr>`;
      }))}</tbody>
    </table>
    ${edit && html`<${AccountModal} preset=${edit} onClose=${() => setEdit(null)} />`}
  <//>`;
}

export function AccountModal({ preset, onClose }) {
  const s = useStore();
  const co = s.company;
  const exists = !!preset.id && co.accounts.some((x) => x.id === preset.id);
  const nextCode = () => {
    const first = { bank: 1000, current_asset: 1100, fixed_asset: 1500, current_liability: 2100, noncurrent_liability: 2500, equity: 3000, revenue: 4000, direct_cost: 5000, expense: 6000, other_income: 4900 }[preset.type] || 6000;
    const used = new Set(co.accounts.map((a) => a.code));
    let n = first;
    while (used.has(String(n))) n += 10;
    return String(n);
  };
  const [a, setA] = useState(() => ({ id: uid(), code: preset.code || nextCode(), name: '', type: 'expense', ...preset }));
  const first = useRef(null);
  if (first.current === null) first.current = JSON.stringify(a);
  const used = exists && s.journals.some((j) => j.lines.some((l) => l.accountId === a.id));
  const save = () => act(async () => {
    if (!a.code.trim() || !a.name.trim()) throw new Error('Code and name are both needed.');
    if (co.accounts.some((x) => x.code === a.code.trim() && x.id !== a.id)) throw new Error('That code is already used.');
    const next = { ...a, code: a.code.trim(), name: a.name.trim() };
    if (next.type === 'bank') next.currency ||= co.settings.baseCurrency; else delete next.currency;
    await update((d) => { const i = d.accounts.findIndex((x) => x.id === next.id); if (i >= 0) d.accounts[i] = next; else d.accounts.push(next); });
    onClose();
  }, 'Saved');
  const remove = () => act(async () => {
    if (a.system) throw new Error('System accounts cannot be deleted.');
    const inUse = used || co.invoices.some((i) => i.lines.some((l) => l.accountId === a.id)) || co.recurring.some((r) => r.template.lines.some((l) => l.accountId === a.id))
      || co.bankLines.some((l) => l.bankAccountId === a.id);
    if (inUse) throw new Error('This account is in use. Archive it instead.');
    await update((d) => { d.accounts = d.accounts.filter((x) => x.id !== a.id); }, { undo: `Account ${a.code} ${a.name} deleted` });
    onClose();
  }, 'Deleted');
  return html`<${Modal} title=${exists ? 'Edit account' : a.type === 'bank' ? 'New bank account' : 'New account'} onClose=${onClose} dirty=${JSON.stringify(a) !== first.current}>
    <div class="form-grid two">
      <${Field} label="Code"><input value=${a.code} onInput=${(e) => setA({ ...a, code: e.target.value })} /><//>
      <${Field} label="Name"><input value=${a.name} onInput=${(e) => setA({ ...a, name: e.target.value })} /><//>
      <${Field} label="Type" hint=${used || a.system ? 'Fixed once the account is used' : ''}><select value=${a.type} disabled=${used || !!a.system} onChange=${(e) => setA({ ...a, type: e.target.value })}>
        ${Object.entries(TYPES).map(([k, t]) => html`<option value=${k}>${t.label}</option>`)}</select><//>
      ${a.type === 'bank' && html`<${Field} label="Currency" hint=${used ? 'Fixed once the account is used' : ''}><${CurrencySelect} value=${a.currency || co.settings.baseCurrency} disabled=${used} onChange=${(v) => setA({ ...a, currency: v })} /><//>`}
      ${exists && !a.system && html`<label class="check wide"><input type="checkbox" checked=${!!a.archived} onChange=${(e) => setA({ ...a, archived: e.target.checked })} /><span>Archived (hidden from pick lists)</span></label>`}
    </div>
    <div class="modal-foot">${exists && !a.system && html`<button class="danger" onClick=${remove}>Delete</button>`}<span class="grow" />
      <button onClick=${onClose}>Cancel</button><button class="primary" onClick=${save}>Save</button></div>
  <//>`;
}

// ---- manual journals ----

export function Journals() {
  const s = useStore();
  const rows = [...s.company.journals].sort((a, b) => (a.date < b.date ? 1 : -1));
  return html`<${Page} title="Manual journals" actions=${html`<button class="primary" onClick=${() => go('journals/new')}>New journal</button>`}>
    ${rows.length ? html`<table class="grid click"><thead><tr><th>Date</th><th>Narration</th><th class="num">Amount (${base()})</th></tr></thead>
      <tbody>${rows.map((j) => html`<tr key=${j.id} onClick=${() => go(`journals/${j.id}`)}><td><${RowOpen} href=${`#/journals/${j.id}`}>${fmtDate(j.date)}<//></td><td>${j.narration}</td>
        <td class="num">${fmt(j.lines.reduce((t, l) => t + (l.debit || 0), 0), base())}</td></tr>`)}</tbody></table>`
      : html`<${Empty}><p>No manual journals. Use them for accruals, corrections and opening balances of anything but bank accounts (for a bank account, use Receive money so the bank balance is right).</p>
        <button class="primary" onClick=${() => go('journals/new')}>New journal</button><//>`}
  <//>`;
}

export function JournalEditor({ id }) {
  const s = useStore();
  const blank = () => ({ description: '', accountId: null, debit: 0, credit: 0 });
  const [j, setJ] = useState(() => structuredClone(s.company.journals.find((x) => x.id === id)) || { id: uid(), date: today(), narration: '', lines: [blank(), blank()] });
  const exists = s.company.journals.some((x) => x.id === j.id);
  const setLine = (i, patch) => setJ({ ...j, lines: j.lines.map((l, k) => (k === i ? { ...l, ...patch } : l)) });
  const dr = j.lines.reduce((t, l) => t + (l.debit || 0), 0), cr = j.lines.reduce((t, l) => t + (l.credit || 0), 0);
  const save = () => act(async () => {
    const next = { ...j, lines: j.lines.filter((l) => l.accountId || l.debit || l.credit) };
    await update((c) => {
      const i = c.journals.findIndex((x) => x.id === next.id);
      if (i >= 0) checkLock(c, c.journals[i].date);
      validateJournal(c, next);
      if (i >= 0) c.journals[i] = next; else c.journals.push(next);
    });
    saved();
    go('journals');
  }, 'Saved');
  const remove = () => act(async () => {
    await update((c) => { checkLock(c, c.journals.find((x) => x.id === j.id)?.date); c.journals = c.journals.filter((x) => x.id !== j.id); }, { undo: 'Journal deleted' }); // the saved date, not one typed into the form
    saved();
    go('journals');
  });
  const kept = useRef(null);
  if (kept.current === null) kept.current = JSON.stringify(j);
  useDirty(JSON.stringify(j) !== kept.current);
  return html`<${Page} title=${exists ? 'Manual journal' : 'New manual journal'} actions=${html`
      ${exists && html`<button class="danger apart" onClick=${remove}>Delete</button>`}
      <button onClick=${() => go('journals')}>Back</button>
      <button class="primary" onClick=${save}>Save</button>`}>
    <div class="card form-grid">
      <${Field} label="Date" name="date"><input type="date" value=${j.date} onInput=${(e) => setJ({ ...j, date: e.target.value })} /><//>
      <${Field} label="Narration" class="wide"><input value=${j.narration} onInput=${(e) => setJ({ ...j, narration: e.target.value })} /><//>
    </div>
    <div class="card" data-field="lines">
      <table class="grid lines-table">
        <thead><tr><th>Description</th><th class="w-acct">Account</th><th class="num w-amt">Debit</th><th class="num w-amt">Credit</th><th class="w-x"></th></tr></thead>
        <tbody>${j.lines.map((l, i) => html`<tr key=${i}>
          <td><input value=${l.description || ''} aria-label=${`Line ${i + 1} description`} onInput=${(e) => setLine(i, { description: e.target.value })} /></td>
          <td><${AccountSelect} value=${l.accountId} aria-label=${`Line ${i + 1} account`} onChange=${(v) => setLine(i, { accountId: v })} /></td>
          <td><${Money} value=${l.debit} currency=${base()} blankZero aria-label=${`Line ${i + 1} debit`} onChange=${(v) => setLine(i, { debit: Math.abs(v), credit: v ? 0 : l.credit })} /></td>
          <td><${Money} value=${l.credit} currency=${base()} blankZero aria-label=${`Line ${i + 1} credit`} onChange=${(v) => setLine(i, { credit: Math.abs(v), debit: v ? 0 : l.debit })} /></td>
          <td><button class="icon" aria-label=${`Remove line ${i + 1}`} onClick=${() => setJ({ ...j, lines: j.lines.filter((_, k) => k !== i) })}>×</button></td></tr>`)}</tbody>
        <tfoot><tr><td><button onClick=${() => setJ({ ...j, lines: [...j.lines, blank()] })}>Add line</button></td><td class="num">Total ${base()}</td>
          <td class="num">${fmt(dr, base())}</td><td class="num">${fmt(cr, base())}</td><td></td></tr>
          ${dr !== cr && html`<tr><td></td><td class="num warn">Out by</td><td class="num warn" colspan="2">${fmt(Math.abs(dr - cr), base())}</td><td></td></tr>`}</tfoot>
      </table>
      <p class="muted">Amounts are in ${base()}. A journal to a foreign-currency bank account changes its ${base()} value only, which is how you revalue it.</p>
    </div>
  <//>`;
}
