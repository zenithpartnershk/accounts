import { html, useState, useEffect, useRef, useStore, go, fmt, fmtDate, base, contactName, bankAccounts, act, ask, toast, Money, Field, Modal, Empty, Page, RowOpen, Menu, useDirty, saved,
  AccountSelect, ContactSelect, TaxSelect, CurrencySelect, unlinkBankItem, useLiveRate, download } from './lib.js';
import { update, uid, today, sendInvoiceEmail, canSendMail, importBill, openAttachment, housekeeping } from '../store/store.js';
import { getRate } from '../store/rates.js';
import { ACCEPT, claudeKey } from '../store/billreader.js';
import { docTotals, lineEntered } from '../core/tax.js';
import { convert, impliedRate } from '../core/money.js';
import { bankCurrency } from '../core/accounts.js';
import { addDays } from '../core/reports.js';
import { validateInvoice, validatePayment, checkLock } from '../core/validate.js';
import { takeNumber, stepDate, pickPaymentProfiles, profileIds, paymentText, previewRecurring } from '../core/recurring.js';
import { invoiceHtml, docTitle, parseEmails, emailTemplate, invoiceEmail } from '../core/email.js';
import { invoicePdf } from '../store/pdf.js';
import { companySteps, cleanChoice, reminderSchedule, nextReminder, stepLabel } from '../core/reminders.js';
import { ReminderChoice, ReminderMail } from './reminders.js';

const WORDS = { sale: { one: 'Invoice', many: 'Invoices', path: 'sales', credit: 'Credit note' }, bill: { one: 'Bill', many: 'Bills', path: 'bills', credit: 'Supplier credit' } };
const blankLine = () => ({ description: '', qty: '1', unitPrice: 0, accountId: null, taxRateId: null });
const STATE_LABEL = { draft: 'Draft', open: 'Awaiting payment', part: 'Part paid', paid: 'Paid', void: 'Void' };

export const Badge = ({ d }) => {
  const overdue = (d.state === 'open' || d.state === 'part') && !d.inv.credit && d.inv.dueDate && d.inv.dueDate < today();
  return html`<span class="badge ${overdue ? 'overdue' : d.state}">${overdue ? 'Overdue' : STATE_LABEL[d.state]}</span>`;
};

// ---- list ----

export function InvoiceList({ kind }) {
  const s = useStore();
  const w = WORDS[kind];
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const now = today();
  // Read each chosen file into a draft bill. One bad file does not stop the rest.
  const upload = async (files) => {
    const made = [];
    for (let i = 0; i < files.length; i++) {
      const tag = files.length > 1 ? `${i + 1} of ${files.length}: ` : '';
      setBusy(`${tag}Reading ${files[i].name}…`);
      const id = await act(() => importBill(files[i], (stage) => setBusy(tag + stage)));
      if (id) made.push(id);
    }
    setBusy('');
    if (made.length === 1 && files.length === 1) go(`bills/${made[0]}`);
    else if (made.length) toast(`${made.length} draft bill${made.length === 1 ? '' : 's'} created. Open each one to check it.`);
  };
  const all = [...s.analysis.docs.values()].filter((d) => d.inv.kind === kind);
  const tests = {
    all: () => true,
    draft: (d) => d.state === 'draft',
    owing: (d) => d.state === 'open' || d.state === 'part',
    overdue: (d) => (d.state === 'open' || d.state === 'part') && !d.inv.credit && d.inv.dueDate < now,
    paid: (d) => d.state === 'paid',
  };
  const needle = q.trim().toLowerCase();
  const rows = all.filter(tests[tab])
    .filter((d) => !needle || `${d.inv.number} ${d.inv.reference || ''} ${contactName(d.inv.contactId)}`.toLowerCase().includes(needle))
    .sort((a, b) => (a.inv.date < b.inv.date ? 1 : a.inv.date > b.inv.date ? -1 : (b.inv.number || '').localeCompare(a.inv.number || '')));

  return html`<${Page} title=${w.many} actions=${html`
      ${kind === 'bill' && html`<label class="button ${busy ? 'disabled' : ''}" title=${claudeKey() ? 'Read by Claude' : 'Read on this device. Add an Anthropic key in Settings for better results.'}>
        ${busy || 'Upload bill'}<input type="file" hidden multiple accept=${ACCEPT} disabled=${!!busy}
          onChange=${(e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) upload(f); }} /></label>`}
      <button onClick=${() => go(`${w.path}/newcredit`)}>New ${w.credit.toLowerCase()}</button>
      <button class="primary" onClick=${() => go(`${w.path}/new`)}>New ${w.one.toLowerCase()}</button>`}>
    <div class="toolbar">
      <div class="tabs">${[['all', 'All'], ['draft', 'Draft'], ['owing', 'Awaiting payment'], ['overdue', 'Overdue'], ['paid', 'Paid']].map(([k, label]) => html`
        <button class=${tab === k ? 'on' : ''} onClick=${() => setTab(k)}>${label} <small>${all.filter(tests[k]).length}</small></button>`)}</div>
      <input type="search" placeholder="Search" value=${q} onInput=${(e) => setQ(e.target.value)} />
    </div>
    ${rows.length ? html`<table class="grid click">
      <thead><tr><th>Number</th><th>${kind === 'sale' ? 'To' : 'From'}</th><th>Date</th><th>Due</th><th class="num">Total</th><th class="num">Owing</th><th>Status</th></tr></thead>
      <tbody>${rows.map((d) => html`<tr key=${d.inv.id} onClick=${() => go(`${w.path}/${d.inv.id}`)}>
        <td><${RowOpen} href=${`#/${w.path}/${d.inv.id}`}>${d.inv.number || '(no number)'}<//>${d.inv.credit ? html` <span class="tag">credit</span>` : ''}${d.inv.recurringId ? html` <span class="tag">repeat</span>` : ''}</td>
        <td>${contactName(d.inv.contactId)}</td><td>${fmtDate(d.inv.date)}</td><td>${d.inv.credit ? '' : fmtDate(d.inv.dueDate)}</td>
        <td class="num">${fmt(d.totals.total, d.inv.currency)} <small>${d.inv.currency}</small></td>
        <td class="num">${d.inv.status === 'approved' ? fmt(d.outstanding, d.inv.currency) : ''}</td>
        <td><${Badge} d=${d} /></td></tr>`)}</tbody>
    </table>` : html`<${Empty}>${all.length ? 'Nothing matches this filter or search.' : kind === 'sale'
      ? html`<p>No invoices yet. An invoice records what a customer owes you.</p><button class="primary" onClick=${() => go('sales/new')}>New invoice</button>`
      : html`<p>No bills yet. A bill records what you owe a supplier. Upload one to have it read for you, or type it in.</p><button class="primary" onClick=${() => go('bills/new')}>New bill</button>`}<//>`}
  <//>`;
}

// ---- line editor, shared with spend / receive money and repeating invoices ----

export function LinesEditor({ doc, set, currency, readOnly }) {
  const s = useStore();
  const totals = docTotals(doc, s.company.settings.taxRates);
  const setLine = (i, patch) => set({ ...doc, lines: doc.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const taxed = (doc.taxMode || 'exclusive') !== 'none';
  return html`<div class="lines" data-field="lines">
    <table class="grid lines-table">
      <thead><tr><th>Description</th><th class="num w-qty">Qty</th><th class="num w-price">Unit price</th><th class="w-acct">Account</th>${taxed && html`<th class="w-tax">Tax</th>`}<th class="num w-amt">Amount</th><th class="w-x"></th></tr></thead>
      <tbody>${doc.lines.map((l, i) => html`<tr key=${i}>
        <td><input value=${l.description} disabled=${readOnly} aria-label=${`Line ${i + 1} description`} onInput=${(e) => setLine(i, { description: e.target.value })} placeholder="Description" /></td>
        <td><input class="num" inputmode="decimal" value=${l.qty} disabled=${readOnly} aria-label=${`Line ${i + 1} quantity`} onInput=${(e) => setLine(i, { qty: e.target.value })} /></td>
        <td><${Money} value=${l.unitPrice} currency=${currency} disabled=${readOnly} blankZero aria-label=${`Line ${i + 1} unit price`} onChange=${(v) => setLine(i, { unitPrice: v })} /></td>
        <td><${AccountSelect} value=${l.accountId} disabled=${readOnly} aria-label=${`Line ${i + 1} account`} onChange=${(v) => setLine(i, { accountId: v })} /></td>
        ${taxed && html`<td><${TaxSelect} value=${l.taxRateId} disabled=${readOnly} aria-label=${`Line ${i + 1} tax rate`} onChange=${(v) => setLine(i, { taxRateId: v })} /></td>`}
        <td class="num">${safe(() => fmt(lineEntered(l), currency))}</td>
        <td>${!readOnly && html`<button class="icon" aria-label=${`Remove line ${i + 1}`} onClick=${() => set({ ...doc, lines: doc.lines.filter((_, j) => j !== i) })}>×</button>`}</td>
      </tr>`)}</tbody>
    </table>
    <div class="lines-foot">
      ${!readOnly ? html`<button onClick=${() => set({ ...doc, lines: [...doc.lines, blankLine()] })}>Add line</button>` : html`<span />`}
      <table class="totals">
        ${taxed && html`<tr><td>Subtotal</td><td class="num">${fmt(totals.net, currency)}</td></tr>
          <tr><td>Tax${doc.taxMode === 'inclusive' ? ' (included)' : ''}</td><td class="num">${fmt(totals.tax, currency)}</td></tr>`}
        <tr class="grand"><td>Total ${currency}</td><td class="num">${fmt(totals.total, currency)}</td></tr>
      </table>
    </div>
  </div>`;
}
const safe = (fn) => { try { return fn(); } catch { return '—'; } };

const TaxModeSelect = ({ value, onChange, disabled }) => html`
  <select value=${value} disabled=${disabled} onChange=${(e) => onChange(e.target.value)}>
    <option value="exclusive">Tax exclusive</option><option value="inclusive">Tax inclusive</option><option value="none">No tax</option>
  </select>`;

const RateField = ({ doc, set, disabled, note, onTyped }) => doc.currency !== base() && html`
  <${Field} label=${`Rate: 1 ${doc.currency} = ? ${base()}`} hint=${note} name="rate">
    <input class="num" inputmode="decimal" value=${doc.rate} disabled=${disabled} onInput=${(e) => { onTyped?.(); set({ ...doc, rate: e.target.value }); }} />
  <//>`;

// Change a document's date. The due date follows it when it was still the standard terms after the old date.
function moveDate(doc, date, terms) {
  const followed = !doc.credit && /^\d{4}-\d{2}-\d{2}$/.test(doc.date || '') && doc.dueDate === addDays(doc.date, terms);
  return { ...doc, date, ...(followed && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { dueDate: addDays(date, terms) } : {}) };
}

// Keep the last rate used per currency, to save typing.
const lastRate = (company, cur) => (cur === company.settings.baseCurrency ? '1'
  : [...company.invoices].reverse().find((i) => i.currency === cur)?.rate || '');

// ---- editor ----

export function InvoiceEditor({ kind, id }) {
  const s = useStore();
  const c = s.company, w = WORDS[kind];
  const isNew = id === 'new' || id === 'newcredit';
  const [doc, setDoc] = useState(() => {
    const found = c.invoices.find((i) => i.id === id);
    if (found) return structuredClone(found);
    const payIds = kind === 'sale' && id !== 'newcredit' ? pickPaymentProfiles(c, c.settings.baseCurrency).map((p) => p.id) : [];
    return {
      id: uid(), kind, credit: id === 'newcredit', number: '', reference: '', contactId: null, date: today(),
      dueDate: addDays(today(), c.settings.paymentTermsDays || 0), currency: c.settings.baseCurrency, rate: '1',
      status: 'draft', taxMode: c.settings.taxRates.length ? c.settings.defaultTaxMode : 'none', lines: [blankLine()],
      ...(payIds.length ? { paymentProfileIds: payIds, paymentDetails: paymentText(c, payIds) } : {}),
    };
  });
  const [modal, setModal] = useState(null);
  const profiles = c.settings.paymentProfiles || [];
  const showPay = kind === 'sale' && !doc.credit;
  const live = useLiveRate({ from: doc.currency, to: c.settings.baseCurrency, date: doc.date, skipFirst: !isNew, enabled: doc.status !== 'void' },
    (rate) => setDoc((dd) => ({ ...dd, rate })));
  const togglePay = (pid, on) => setDoc((dd) => {
    const ids = profiles.map((p) => p.id).filter((x) => (x === pid ? on : profileIds(dd).includes(x)));
    const { paymentProfileId, ...rest } = dd;
    return { ...rest, paymentProfileIds: ids, paymentDetails: paymentText(c, ids) };
  });
  // Changing currency also swaps the payment details, unless they were hand-edited.
  const setCurrency = (v) => setDoc((dd) => {
    const next = { ...dd, currency: v, rate: lastRate(c, v) };
    if (showPay && (!dd.paymentDetails || dd.paymentDetails === paymentText(c, profileIds(dd)))) {
      const ids = pickPaymentProfiles(c, v).map((p) => p.id);
      delete next.paymentProfileId;
      next.paymentProfileIds = ids;
      next.paymentDetails = paymentText(c, ids);
    }
    return next;
  });
  const d = s.analysis.docs.get(doc.id);
  // What the form held when it was opened or last saved. Anything different is unsaved work.
  const kept = useRef(null);
  if (kept.current === null) kept.current = JSON.stringify(doc);
  useDirty(JSON.stringify(doc) !== kept.current && doc.status !== 'void');
  const unsure = (doc.status === 'draft' && doc.readInfo?.unsure) || [];
  const checkNote = (f) => (unsure.includes(f) ? 'The reader was not sure of this. Compare it with the bill.' : '');
  if (!isNew && !d) return html`<${Page} title="Not found"><${Empty}>This document no longer exists.<//><//>`;
  const readOnly = doc.status === 'void' || d?.inv.status === 'void'; // the saved state counts, even before the form catches up
  const title = `${isNew ? 'New ' : ''}${doc.credit ? w.credit : w.one}${doc.number ? ' ' + doc.number : ''}`;

  const save = (status, then) => act(async () => {
    const next = { ...doc, status, lines: doc.lines.filter((l) => l.description || l.unitPrice || l.accountId) };
    if (!next.lines.length) next.lines = doc.lines;
    if (status === 'approved') delete next.readInfo; // the check is done once it is approved
    await update((co) => {
      const i = co.invoices.findIndex((x) => x.id === next.id);
      if (i >= 0) checkLock(co, co.invoices[i].date);
      validateInvoice(co, next);
      if (d && d.paid > docTotals(next, co.settings.taxRates).total) throw new Error('Total is less than what has already been paid.');
      if (status === 'approved' && !next.number && kind === 'sale') next.number = takeNumber(co, next.credit);
      // Email status is kept from the saved copy, never from a form that may be older.
      if (i >= 0) { delete next.sentAt; delete next.emailPending; const was = co.invoices[i]; if (was.sentAt) next.sentAt = was.sentAt; if (was.emailPending) next.emailPending = true;
        // The same goes for reminders: what was sent, and whether they are stopped.
        delete next.reminderLog; delete next.remindersOff; if (was.reminderLog) next.reminderLog = was.reminderLog; if (was.remindersOff) next.remindersOff = true; }
      if (i >= 0) co.invoices[i] = next; else co.invoices.push(next);
    });
    kept.current = JSON.stringify(next);
    saved();
    setDoc(next);
    toast(status === 'approved' ? 'Approved' : 'Saved');
    if (then) then(next); else if (isNew) go(`${w.path}/${next.id}`);
  });

  const addReadContact = () => act(async () => {
    const id = uid();
    await update((co) => { co.contacts.push({ id, name: doc.readInfo.newContactName, email: '', address: '' }); });
    setDoc((dd) => ({ ...dd, contactId: id }));
  }, 'Contact added');

  // Deleting a draft is done at once and can be undone from the bar that follows.
  const remove = () => act(async () => {
    await update((co) => { co.invoices = co.invoices.filter((x) => x.id !== doc.id); }, { undo: 'Draft deleted' });
    saved();
    go(w.path);
  });

  const voidIt = async () => {
    if (!(await ask({ title: `Void this ${doc.credit ? w.credit.toLowerCase() : w.one.toLowerCase()}?`, body: 'It stays on record but no longer counts in your books. This cannot be reversed.', yes: 'Void it', danger: true }))) return;
    await act(async () => {
      if (d.settlements.length) throw new Error('Remove payments and credits first.');
      await update((co) => { const x = co.invoices.find((y) => y.id === doc.id); checkLock(co, x.date); x.status = 'void'; });
      kept.current = JSON.stringify({ ...doc, status: 'void' });
      saved();
      setDoc({ ...doc, status: 'void' });
    });
  };

  const copy = () => {
    const n = { ...structuredClone(doc), id: uid(), number: '', status: 'draft', date: today(), dueDate: addDays(today(), c.settings.paymentTermsDays || 0) };
    delete n.sentAt; delete n.emailPending; delete n.recurringId; delete n.readInfo; delete n.attachments; delete n.reminders; delete n.reminderLog; delete n.remindersOff;
    act(async () => {
      // A copy is dated today, so it takes today's rate, not the old document's. No rate found: left blank to be typed in.
      if (n.currency !== c.settings.baseCurrency) n.rate = (await getRate(n.currency, c.settings.baseCurrency, n.date).catch(() => null))?.rate || '';
      await update((co) => { co.invoices.push(n); });
      saved();
      go(`${w.path}/${n.id}`);
    }, 'Copied as a new draft');
  };

  const removeSettlement = (st) => act(() => update((co) => {
    checkLock(co, st.date);
    const [t, sid] = [st.id[0], st.id.slice(2)];
    if (t === 'p') { co.payments = co.payments.filter((p) => p.id !== sid); unlinkBankItem(co, 'payment', sid); }
    else co.allocations = co.allocations.filter((a) => a.id !== sid);
  }, { undo: st.id[0] === 'p' ? 'Payment removed' : 'Credit removed' }));

  const email = async () => {
    const to = c.contacts.find((x) => x.id === doc.contactId)?.email;
    const mailCc = d ? invoiceEmail(c, d).cc : '';
    if (!(await ask({ title: 'Email this invoice?', body: to ? `It will be sent from your Gmail to ${to}${mailCc ? `, with a copy to ${mailCc}` : ''}. The invoice goes as ${emailTemplate(c).sendAs === 'pdf' ? 'a PDF attachment' : 'part of the email'}.` : 'This contact has no email address yet.', yes: 'Send' }))) return;
    await act(async () => {
      await sendInvoiceEmail(doc.id);
      // Take the sent mark into the form, so a later Save cannot wipe it and cause a second send.
      const mark = (dd) => { const { emailPending, ...rest } = dd; return { ...rest, sentAt: new Date().toISOString() }; };
      kept.current = JSON.stringify(mark(JSON.parse(kept.current)));
      setDoc(mark);
    }, 'Email sent');
  };

  // Stop or restart reminders for this invoice. Saved at once, and taken into the form so a later Save keeps it.
  const setRemind = (on) => act(async () => {
    await update((co) => { const x = co.invoices.find((y) => y.id === doc.id); if (on) delete x.remindersOff; else x.remindersOff = true; });
    const mark = (dd) => { const { remindersOff, ...rest } = dd; return on ? rest : { ...rest, remindersOff: true }; };
    kept.current = JSON.stringify(mark(JSON.parse(kept.current)));
    setDoc(mark);
  }, on ? 'Reminders on for this invoice' : 'Reminders stopped for this invoice');
  const saved0 = d?.inv; // the saved copy: reminder history lives there, not in the form
  const sched = saved0 && kind === 'sale' && !doc.credit ? reminderSchedule(c, saved0) : null;
  const upNext = sched && !sched.off ? nextReminder(c, d, today()) : null;
  const dueNow = s.reminders.find((x) => x.d.inv.id === doc.id);

  const openCredits = d && !doc.credit ? [...s.analysis.docs.values()].filter((x) => x.inv.credit && x.inv.kind === kind
    && x.inv.contactId === doc.contactId && x.inv.currency === doc.currency && x.inv.status === 'approved' && x.outstanding > 0) : [];
  const approved = d?.inv.status === 'approved';

  return html`<${Page} title=${html`${title} ${d && html`<${Badge} d=${d} />`}`} actions=${html`
      ${approved && html`<button class="danger apart" onClick=${voidIt}>Void</button>`}
      ${!isNew && doc.status === 'draft' && html`<button class="danger apart" onClick=${remove}>Delete</button>`}
      <button onClick=${() => go(w.path)}>Back</button>
      ${!isNew && html`<${Menu} label="More">
        ${approved && html`<button onClick=${() => go(`${w.path}/${doc.id}/print`)}>Print / PDF</button>`}
        ${approved && kind === 'sale' && html`<button onClick=${email} title=${canSendMail() ? '' : 'Connect Google with email on in Settings'}>Email${doc.sentAt ? ' again' : ''}</button>`}
        <button onClick=${copy}>Copy</button>
      <//>`}
      ${!readOnly && doc.status === 'draft' && html`<button data-save onClick=${() => save('draft')}>Save draft</button>`}
      ${!readOnly && html`<button class="primary" onClick=${() => save('approved')}>${doc.status === 'approved' ? 'Save' : 'Approve'}</button>`}`}>
    ${doc.readInfo && doc.status === 'draft' && html`<div class="banner read">
      <div><strong>Read from ${doc.readInfo.fileName || 'a file'} ${doc.readInfo.reader === 'claude' ? 'by Claude' : 'on this device'}. Check every field against the bill before approving.</strong>
        ${doc.readInfo.warnings.length > 0 && html`<ul>${doc.readInfo.warnings.map((x, i) => html`<li key=${i}>${x}</li>`)}</ul>`}
        ${doc.readInfo.newContactName && !doc.contactId && html`<p>Supplier on the bill: <strong>${doc.readInfo.newContactName}</strong>. No contact was created because the match was not certain.
          ${doc.readInfo.similarContactId && c.contacts.some((x) => x.id === doc.readInfo.similarContactId) && html`<button onClick=${() => setDoc((dd) => ({ ...dd, contactId: doc.readInfo.similarContactId }))}>Use ${contactName(doc.readInfo.similarContactId)}</button>`}
          <button onClick=${addReadContact}>Add as a new contact</button></p>`}</div>
    </div>`}
    ${doc.attachments?.length > 0 && html`<p class="attached">Original file: ${doc.attachments.map((a) => html`<button key=${a.fileId} onClick=${() => act(() => openAttachment(a))}>${a.name}</button>`)}</p>`}
    <div class="card form-grid">
      <${Field} label=${kind === 'sale' ? 'To' : 'From'} name="contact" check=${checkNote('supplier')}><${ContactSelect} value=${doc.contactId} disabled=${readOnly} onChange=${(v) => setDoc({ ...doc, contactId: v })} /><//>
      <${Field} label="Date" name="date" check=${checkNote('date')}><input type="date" value=${doc.date} disabled=${readOnly} onInput=${(e) => setDoc(moveDate(doc, e.target.value, c.settings.paymentTermsDays || 0))} /><//>
      ${!doc.credit && html`<${Field} label="Due date" check=${checkNote('dueDate')}><input type="date" value=${doc.dueDate} disabled=${readOnly} onInput=${(e) => setDoc({ ...doc, dueDate: e.target.value })} /><//>`}
      <${Field} label=${kind === 'sale' ? 'Number' : 'Their invoice number'} hint=${kind === 'sale' && !doc.number ? 'Set when approved' : ''} check=${checkNote('billNumber')}>
        <input value=${doc.number} disabled=${readOnly} onInput=${(e) => setDoc({ ...doc, number: e.target.value })} /><//>
      <${Field} label="Reference"><input value=${doc.reference || ''} disabled=${readOnly} onInput=${(e) => setDoc({ ...doc, reference: e.target.value })} /><//>
      <${Field} label="Currency" check=${checkNote('currency')}><${CurrencySelect} value=${doc.currency} disabled=${readOnly || d?.settlements.length > 0}
        onChange=${setCurrency} /><//>
      <${RateField} doc=${doc} set=${setDoc} disabled=${readOnly} note=${live.note} onTyped=${live.typed} />
      <${Field} label="Amounts are"><${TaxModeSelect} value=${doc.taxMode} disabled=${readOnly} onChange=${(v) => setDoc({ ...doc, taxMode: v })} /><//>
    </div>
    <div class="card">
      ${['lines', 'total', 'tax', 'account'].some((f) => unsure.includes(f)) && html`<p class="flag">Check the lines, amounts and accounts against the bill: the reader was not sure of ${['lines', 'total', 'tax', 'account'].filter((f) => unsure.includes(f)).join(', ')}.</p>`}
      <${LinesEditor} doc=${doc} set=${setDoc} currency=${doc.currency} readOnly=${readOnly} /></div>

    ${showPay && html`<div class="card"><h3>Payment details</h3>
      <div class="form-grid">
        <div class="field wide"><span class="label">Accounts the client can pay into</span>
          ${profiles.length ? html`<div class="checks">${profiles.map((p) => html`<label class="check" key=${p.id}>
            <input type="checkbox" checked=${profileIds(doc).includes(p.id)} disabled=${readOnly} onChange=${(e) => togglePay(p.id, e.target.checked)} />
            <span>${p.name}${p.currency ? ` (${p.currency})` : ''}</span></label>`)}</div>`
            : html`<span class="hint">None saved yet. Add them in Settings, under Payment details.</span>`}
          ${profiles.length > 0 && html`<span class="hint">Tick one or several. Ticking rewrites the text below.</span>`}</div>
        <${Field} label="Shown on this invoice" class="wide" hint="Edits here change this invoice only">
          <textarea rows=${Math.min(14, Math.max(4, (doc.paymentDetails || '').split('\n').length + 1))} value=${doc.paymentDetails || ''} disabled=${readOnly} onInput=${(e) => setDoc({ ...doc, paymentDetails: e.target.value })} /><//>
      </div>
    </div>`}

    ${approved && html`<div class="card">
      <div class="card-head"><h3>${doc.credit ? 'Refunds and credits applied' : 'Payments'}</h3>
        <div class="actions">
          ${openCredits.length > 0 && d.outstanding > 0 && html`<button onClick=${() => setModal('credit')}>Apply credit</button>`}
          ${d.outstanding > 0 && html`<button class="primary" onClick=${() => setModal('pay')}>${doc.credit ? 'Record refund' : 'Record payment'}</button>`}
        </div></div>
      ${d.settlements.length ? html`<table class="grid"><tbody>${d.settlements.map((st) => {
        const pay = st.id[0] === 'p' ? c.payments.find((p) => p.id === st.id.slice(2)) : null;
        const al = !pay ? c.allocations.find((a) => a.id === st.id.slice(2)) : null;
        const other = al ? s.analysis.docs.get(al.invoiceId === doc.id ? al.creditId : al.invoiceId)?.inv : null;
        return html`<tr key=${st.id}><td>${fmtDate(st.date)}</td>
          <td>${pay ? c.accounts.find((a) => a.id === pay.bankAccountId)?.name : `${other?.credit ? 'Credit' : 'Applied to'} ${other?.number || ''}`}</td>
          <td class="num">${fmt(st.amount, doc.currency)}</td>
          <td class="w-x"><button class="icon" aria-label="Remove" onClick=${() => removeSettlement(st)}>×</button></td></tr>`;
      })}</tbody></table>` : html`<p class="muted">None yet.</p>`}
      <p class="owing">${doc.credit ? 'Credit left' : 'Amount owing'}: <strong>${fmt(d.outstanding, doc.currency)} ${doc.currency}</strong></p>
      ${doc.sentAt && html`<p class="muted">Emailed ${fmtDate(doc.sentAt.slice(0, 10))}</p>`}
      ${doc.emailPending && !doc.sentAt && html`<p class="muted">Waiting to be emailed.</p>`}
      ${sched && c.settings.reminders?.on && html`<div class="rem-invoice">
        <label class="check"><input type="checkbox" checked=${!saved0.remindersOff} disabled=${sched.off && !saved0.remindersOff} onChange=${(e) => setRemind(e.target.checked)} />
          <span>Send payment reminders for this invoice
            <span class="hint">${sched.off && !saved0.remindersOff ? sched.off
              : saved0.remindersOff ? 'Stopped. No reminder will be offered for this invoice.'
              : d.outstanding <= 0 ? 'Paid in full, so no more reminders.'
              : dueNow ? html`A reminder is due now (${stepLabel(dueNow.step.offset).toLowerCase()}). <a href="#/dashboard">Send it from the dashboard</a>.`
              : upNext ? `Next: ${stepLabel(upNext.step.offset).toLowerCase()}, ${fmtDate(upNext.date)}. Wording from ${sched.from === 'repeating' ? 'its repeating invoice' : sched.from === 'contact' ? 'the contact' : 'Settings'}.`
              : 'No more reminders are scheduled.'}</span></span></label>
        ${saved0.reminderLog?.length > 0 && html`<ul class="rem-log" aria-label="Reminder history">${saved0.reminderLog.map((l, i) => html`<li key=${i}>
          ${fmtDate(l.on)}: ${l.skipped ? 'skipped' : 'reminder sent'} (${stepLabel(l.offset).toLowerCase()})${l.to ? ` to ${l.to}` : ''}</li>`)}</ul>`}
      </div>`}
    </div>`}
    ${modal === 'pay' && html`<${PaymentModal} d=${d} onClose=${() => setModal(null)} />`}
    ${modal === 'credit' && html`<${CreditModal} d=${d} credits=${openCredits} onClose=${() => setModal(null)} />`}
  <//>`;
}

// Base-currency value of a payment, from whichever side is already in base.
export function paymentBaseAmount({ amount, bankAmount, rate }, invCur, bankCur, baseCur) {
  if (bankCur === baseCur) return bankAmount;
  if (invCur === baseCur) return amount;
  return convert(bankAmount, bankCur, baseCur, rate);
}

export function PaymentModal({ d, onClose, preset }) {
  const s = useStore();
  const c = s.company, inv = d.inv, S = base();
  const banks = bankAccounts();
  const [p, setP] = useState(() => ({
    date: preset?.date || today(), bankAccountId: preset?.bankAccountId || banks[0]?.id || null,
    amount: preset?.amount ?? d.outstanding, bankAmount: preset?.bankAmount ?? null, rate: inv.rate,
  }));
  const B = p.bankAccountId ? bankCurrency(c, p.bankAccountId) : inv.currency;
  const sameCur = B === inv.currency;
  // Day's rate from invoice currency to bank currency, to suggest what landed in the bank.
  useLiveRate({ from: inv.currency, to: B, date: p.date, enabled: preset?.bankAmount == null }, (rate) => setP((pp) => ({ ...pp, cross: rate })));
  const live = useLiveRate({ from: B, to: S, date: p.date }, (rate) => setP((pp) => ({ ...pp, rate })));
  const guessBank = () => (sameCur ? p.amount : p.cross ? safe(() => convert(p.amount, inv.currency, B, p.cross)) : B === S ? convert(p.amount, inv.currency, S, inv.rate) : 0);
  const bankAmount = sameCur ? p.amount : p.bankAmount ?? guessBank();
  const needRate = B !== S && inv.currency !== S;

  const save = () => act(async () => {
    const pay = { id: uid(), invoiceId: inv.id, date: p.date, bankAccountId: p.bankAccountId, amount: p.amount, bankAmount };
    if (!pay.bankAccountId) throw new Error('Add a bank account first (Bank page).');
    pay.baseAmount = paymentBaseAmount({ ...pay, rate: p.rate }, inv.currency, B, S);
    await update((co) => { validatePayment(co, s.analysis, pay); co.payments.push(pay); if (preset?.onSaved) preset.onSaved(co, pay); });
    onClose();
  }, 'Recorded');

  return html`<${Modal} title=${`${inv.credit ? 'Refund' : 'Payment'}: ${inv.number || contactName(inv.contactId)}`} onClose=${onClose}>
    <div class="form-grid two">
      <${Field} label="Date"><input type="date" value=${p.date} onInput=${(e) => setP({ ...p, date: e.target.value })} /><//>
      <${Field} label="Bank account" name="bank"><select value=${p.bankAccountId || ''} disabled=${!!preset?.bankAccountId && !preset.loose} onChange=${(e) => setP({ ...p, bankAccountId: e.target.value, bankAmount: null })}>
        ${banks.map((b) => html`<option value=${b.id}>${b.name} (${b.currency || S})</option>`)}</select><//>
      <${Field} label=${`Amount (${inv.currency})`} hint=${`Owing ${fmt(d.outstanding, inv.currency)}`} name="amount">
        <${Money} value=${p.amount} currency=${inv.currency} onChange=${(v) => setP({ ...p, amount: v })} /><//>
      ${!sameCur && html`<${Field} label=${`Amount in bank (${B})`} name="bankAmount" hint=${p.amount && bankAmount ? `Rate ${impliedRate(p.amount, inv.currency, bankAmount, B)}` : ''}>
        <${Money} value=${bankAmount} currency=${B} disabled=${preset?.bankAmount != null && !preset.loose} onChange=${(v) => setP({ ...p, bankAmount: v })} /><//>`}
      ${needRate && html`<${Field} label=${`Rate today: 1 ${B} = ? ${S}`} hint=${live.note}><input class="num" value=${p.rate} onInput=${(e) => { live.typed(); setP({ ...p, rate: e.target.value }); }} /><//>`}
    </div>
    <div class="modal-foot"><button onClick=${onClose}>Cancel</button><button class="primary" onClick=${save}>Save</button></div>
  <//>`;
}

function CreditModal({ d, credits, onClose }) {
  const [creditId, setCreditId] = useState(credits[0]?.inv.id);
  const credit = credits.find((x) => x.inv.id === creditId);
  const [amount, setAmount] = useState(Math.min(d.outstanding, credit?.outstanding || 0));
  const [date, setDate] = useState(today());
  // Once the last credit is used up the list is empty; there is nothing left to show.
  useEffect(() => { if (!credit) onClose(); }, [!credit]);
  if (!credit) return null;
  const save = () => act(async () => {
    if (!(amount > 0) || amount > d.outstanding || amount > credit.outstanding) throw new Error('Amount is more than the credit or the amount owing.');
    await update((co) => { checkLock(co, date); co.allocations.push({ id: uid(), invoiceId: d.inv.id, creditId, date, amount }); });
    onClose();
  }, 'Credit applied');
  return html`<${Modal} title="Apply credit" onClose=${onClose}>
    <div class="form-grid two">
      <${Field} label="Credit note"><select value=${creditId} onChange=${(e) => setCreditId(e.target.value)}>
        ${credits.map((x) => html`<option value=${x.inv.id}>${x.inv.number || '(no number)'}: ${fmt(x.outstanding, x.inv.currency)} left</option>`)}</select><//>
      <${Field} label="Date"><input type="date" value=${date} onInput=${(e) => setDate(e.target.value)} /><//>
      <${Field} label=${`Amount (${d.inv.currency})`}><${Money} value=${amount} currency=${d.inv.currency} onChange=${setAmount} /><//>
    </div>
    <div class="modal-foot"><button onClick=${onClose}>Cancel</button><button class="primary" onClick=${save}>Apply</button></div>
  <//>`;
}

// ---- print ----

export function InvoicePrint({ kind, id }) {
  const s = useStore();
  const d = s.analysis.docs.get(id);
  if (!d) return html`<${Empty}>Not found.<//>`;
  return html`<div class="page">
    <div class="page-head no-print"><h1>${docTitle(d.inv)} ${d.inv.number}</h1><div class="actions">
      <button onClick=${() => go(`${WORDS[kind].path}/${id}`)}>Back</button>
      <button class="primary" onClick=${() => print()}>Print or save as PDF</button></div></div>
    <div class="sheet" dangerouslySetInnerHTML=${{ __html: invoiceHtml(s.company, d) }} />
  </div>`;
}

// ---- repeating invoices ----

const withoutLegacyPay = ({ paymentProfileId, ...rest }) => rest;
const UNIT = { week: 'week', month: 'month', year: 'year' };
const everyText = (r) => (r.every === 1 ? `Every ${r.unit}` : `Every ${r.every} ${r.unit}s`);

// The email a repeating invoice would send next. Built by the same code as the real one.
function EmailSample({ r }) {
  const s = useStore();
  const c = s.company;
  let sample = null, failed = '';
  try { sample = previewRecurring(c, r); } catch (e) { failed = e.message; }
  const willSend = r.createAs === 'approved' && r.autoEmail && r.template.kind === 'sale';
  const status = r.template.kind !== 'sale' ? 'Bills are not emailed.'
    : !willSend ? 'Email is off for this repeating invoice. To send it, set Create as to Approved and tick Email each invoice. This is what would be sent.'
    : !canSendMail() ? 'Google is not connected with email on, so these will wait until you connect it in Settings.'
    : `Will be emailed when the invoice for ${fmtDate(r.nextDate)} is created, the next time the app is open.`;
  return html`<div class="email-sample-box">
    <p class="muted">${status}</p>
    ${failed && html`<p class="alert-text">The sample could not be built: ${failed}</p>`}
    ${!sample && !failed && r.template.kind === 'sale' && html`<p class="muted">Set a valid next invoice date to see the sample.</p>`}
    ${sample && html`
      ${sample.notes.length > 0 && html`<ul class="mail-notes" aria-label="Things to check">${sample.notes.map((n) => html`<li key=${n}><strong>Check:</strong> ${n}</li>`)}</ul>`}
      ${sample.notes.length === 0 && html`<p class="mail-ok"><strong>No problems found.</strong> Recipient, wording and totals look complete.</p>`}
      <dl class="mail-head">
        <dt>To</dt><dd>${sample.email.to || html`<em>(no address)</em>`}</dd>
        ${sample.email.cc && html`<dt>Cc</dt><dd>${sample.email.cc}</dd>`}
        ${sample.email.bcc && html`<dt>Bcc</dt><dd>${sample.email.bcc}</dd>`}
        <dt>Subject</dt><dd>${sample.email.subject}</dd>
        ${sample.email.sendAs === 'pdf' && html`<dt>Attached</dt><dd>${sample.email.attachName}</dd>`}
      </dl>
      <div class="email-sample" dangerouslySetInnerHTML=${{ __html: sample.logo ? sample.email.html.split('cid:logo').join(sample.logo) : sample.email.html }} />
      ${sample.email.sendAs === 'pdf' && html`<h4>${sample.email.attachName}</h4>
        <div class="email-sample" aria-label="Contents of the PDF attachment" dangerouslySetInnerHTML=${{ __html: sample.email.pdfHtml }} />
        <p class="actions left"><button onClick=${() => act(async () => {
          const pdf = await invoicePdf(sample.email.pdfHtml);
          download(`Sample ${sample.email.attachName}`, pdf.bytes, 'application/pdf');
        })}>Download sample PDF</button></p>`}
      <p class="muted">Invoice number ${sample.inv.number} and the day's exchange rate are filled in when the real invoice is created, so they can differ slightly.</p>`}
  </div>`;
}

// Each reminder a repeating invoice's next invoice would get, filled in as it would be sent on its day.
function ReminderSamples({ r }) {
  const s = useStore();
  let sample = null;
  try { sample = previewRecurring(s.company, r); } catch { /* the form is not complete yet */ }
  if (!sample) return null;
  let steps = [];
  try { steps = reminderSchedule({ ...sample.company, settings: { ...sample.company.settings, reminders: { ...sample.company.settings.reminders, on: true } } }, sample.inv).steps; } catch { /* half-typed steps */ }
  steps = steps.filter((st) => Number.isFinite(st.offset) && st.offset !== '');
  if (!steps.length) return null;
  return html`<h4>Samples</h4>
    ${steps.map((st) => html`<details class="rem-sample" key=${st.id}><summary><strong>${stepLabel(st.offset)}</strong> (${fmtDate(addDays(sample.inv.dueDate, st.offset))} for the next invoice)</summary>
      <${ReminderMail} company=${sample.company} d=${sample.d} step=${st} on=${addDays(sample.inv.dueDate, st.offset)} sample />
    </details>`)}`;
}

export function RepeatingList() {
  const s = useStore();
  const [sampleFor, setSampleFor] = useState(null);
  const rows = s.company.recurring;
  return html`<${Page} title="Repeating invoices" actions=${html`<button class="primary" onClick=${() => go('repeating/new')}>New repeating invoice</button>`}>
    <p class="note">Invoices are created when you open this company on or after the due date. The app has no server, so nothing happens while it is closed.</p>
    ${rows.length ? html`<table class="grid click">
      <thead><tr><th>Contact</th><th>Type</th><th>Schedule</th><th>Next</th><th>Ends</th><th class="num">Amount</th><th>Creates</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map((r) => html`<tr key=${r.id} onClick=${() => go(`repeating/${r.id}`)}>
        <td><${RowOpen} href=${`#/repeating/${r.id}`}>${contactName(r.template.contactId) || '(no contact)'}<//></td><td>${WORDS[r.template.kind].one}</td><td>${everyText(r)}</td>
        <td>${r.active ? fmtDate(r.nextDate) : ''}</td><td>${fmtDate(r.endDate)}</td>
        <td class="num">${safe(() => fmt(docTotals(r.template, s.company.settings.taxRates).total, r.template.currency))} <small>${r.template.currency}</small></td>
        <td>${r.createAs === 'approved' ? (r.autoEmail ? 'Approved + emailed' : 'Approved') : 'Draft'}</td>
        <td><span class="badge ${r.active ? 'paid' : 'void'}">${r.active ? 'Active' : 'Stopped'}</span></td>
        <td>${r.template.kind === 'sale' && html`<button onClick=${(e) => { e.stopPropagation(); setSampleFor(r.id); }}>Sample email</button>`}</td></tr>`)}</tbody>
    </table>` : html`<${Empty}>No repeating invoices. Use these for retainers and other regular charges.<//>`}
    ${sampleFor && s.company.recurring.some((x) => x.id === sampleFor) && html`<${Modal} title="Sample email" wide onClose=${() => setSampleFor(null)}>
      <${EmailSample} r=${s.company.recurring.find((x) => x.id === sampleFor)} />
      <div class="modal-foot"><button class="primary" onClick=${() => { const id = sampleFor; setSampleFor(null); go(`repeating/${id}`); }}>Edit this repeating invoice</button></div>
    <//>`}
  <//>`;
}

export function RepeatingEditor({ id }) {
  const s = useStore();
  const c = s.company;
  const [r, setR] = useState(() => structuredClone(c.recurring.find((x) => x.id === id)) || {
    id: uid(), active: true, unit: 'month', every: 1, nextDate: today(), endDate: null, createAs: 'draft', autoEmail: false, cc: '',
    template: { kind: 'sale', contactId: null, currency: c.settings.baseCurrency, rate: '1', reference: '', dueDays: c.settings.paymentTermsDays || 0,
      taxMode: c.settings.taxRates.length ? c.settings.defaultTaxMode : 'none', lines: [blankLine()] },
  });
  const t = r.template;
  const setT = (nt) => setR({ ...r, template: nt });
  const isNew = !c.recurring.some((x) => x.id === r.id);
  const foreign = t.currency !== c.settings.baseCurrency;
  // auto = no list stored; none = an empty list; pick = the ticked sets.
  const payMode = t.paymentProfileId === 'none' || (t.paymentProfileIds && !t.paymentProfileIds.length && !t.payPick) ? 'none' : t.paymentProfileIds || (t.paymentProfileId && t.paymentProfileId !== 'none') ? 'pick' : 'auto';
  const setPayMode = (m) => {
    const { paymentProfileIds, paymentProfileId, payPick, ...rest } = t;
    setT(m === 'auto' ? rest : m === 'none' ? { ...rest, paymentProfileIds: [] } : { ...rest, paymentProfileIds: profileIds(t), payPick: true });
  };
  const live = useLiveRate({ from: t.currency, to: c.settings.baseCurrency, date: today(), skipFirst: !isNew },
    (rate) => setR((rr) => ({ ...rr, template: { ...rr.template, rate } })));
  const contact = c.contacts.find((x) => x.id === t.contactId);
  const tplMail = emailTemplate(c, contact);        // this contact's wording if they have their own, else the company's
  const [typed, setTyped] = useState({});           // what is being typed, so a box can be emptied on the way to new text
  const mailDraft = { subject: typed.subject ?? (r.email?.subject || tplMail.subject), body: typed.body ?? (r.email?.body || tplMail.body) };
  const setMail = (k, v) => { setTyped({ ...typed, [k]: v }); setR({ ...r, email: { subject: r.email?.subject || '', body: r.email?.body || '', [k]: v === tplMail[k] ? '' : v } }); };
  const ownWording = !!(r.email?.subject || r.email?.body);
  const fromContact = !!(contact?.emailSubject || contact?.emailBody);

  const save = () => act(async () => {
    const { payPick, ...tpl } = r.template; // payPick only tells the form that "Choose accounts" is open
    const next = { ...r, template: tpl, every: Math.max(1, Math.round(+r.every) || 1), anchorDay: +r.nextDate.slice(8, 10), endDate: r.endDate || null };
    next.autoEmail = next.autoEmail && next.createAs === 'approved' && t.kind === 'sale';
    validateInvoice({ ...c, settings: { ...c.settings, lockDate: null } }, { ...t, date: next.nextDate, status: 'approved' });
    if (next.autoEmail && !contact?.email) throw new Error('This contact has no email address. Add one in Contacts.');
    const cc = parseEmails(next.cc);
    if (cc.bad.length) { const e = new Error(`These Cc addresses do not look right: ${cc.bad.join(', ')}. Separate addresses with commas.`); e.field = 'cc'; throw e; }
    next.cc = cc.list.join(', ');
    // Wording equal to the company's own is not stored, so later changes in Settings still reach this invoice.
    const own = { subject: mailDraft.subject.trim(), body: mailDraft.body.trim() };
    if (!own.subject) { const e = new Error('The email needs a subject.'); e.field = 'emailSubject'; throw e; }
    if (!own.body) { const e = new Error('The email needs a message.'); e.field = 'emailBody'; throw e; }
    if (own.subject === tplMail.subject && own.body === tplMail.body) delete next.email;
    else next.email = { subject: own.subject === tplMail.subject ? '' : own.subject, body: own.body === tplMail.body ? '' : own.body };
    next.reminders = t.kind === 'sale' ? cleanChoice(r.reminders, uid) : undefined;
    if (!next.reminders) delete next.reminders;
    if (next.active && next.nextDate <= today() && !(await ask({ title: 'Create invoices now?', yes: 'Create them',
      body: `The next date is today or earlier, so invoices up to today will be created now${next.autoEmail ? (canSendMail() ? ' and emailed' : '. They will be emailed once Google is connected with email on') : ''}.` }))) return;
    await update((co) => {
      const i = co.recurring.findIndex((x) => x.id === next.id);
      if (i >= 0) co.recurring[i] = next; else co.recurring.push(next);
    });
    kept.current = JSON.stringify(r);
    await housekeeping(); // anything already due is created now, at the day's rate, and emailed if set to
    saved();
    go('repeating');
  }, 'Saved');

  const remove = () => act(async () => {
    await update((co) => { co.recurring = co.recurring.filter((x) => x.id !== r.id); }, { undo: 'Repeating invoice deleted. Invoices already created stay.' });
    saved();
    go('repeating');
  });
  const kept = useRef(null);
  if (kept.current === null) kept.current = JSON.stringify(r);
  useDirty(JSON.stringify(r) !== kept.current);

  return html`<${Page} title=${isNew ? 'New repeating invoice' : 'Repeating invoice'} actions=${html`
      ${!isNew && html`<button class="danger apart" onClick=${remove}>Delete</button>`}
      <button onClick=${() => go('repeating')}>Back</button>
      <button class="primary" onClick=${save}>Save</button>`}>
    <div class="card form-grid">
      <${Field} label="Repeat every"><div class="pair"><input class="num" type="number" min="1" value=${r.every} onInput=${(e) => setR({ ...r, every: e.target.value })} />
        <select value=${r.unit} onChange=${(e) => setR({ ...r, unit: e.target.value })}>${Object.keys(UNIT).map((u) => html`<option value=${u}>${u}(s)</option>`)}</select></div><//>
      <${Field} label="Next invoice date" hint=${safe(() => `Then ${fmtDate(stepDate(r.nextDate, Math.max(1, +r.every || 1), r.unit, +r.nextDate.slice(8, 10)))}`)}>
        <input type="date" value=${r.nextDate} onInput=${(e) => setR({ ...r, nextDate: e.target.value })} /><//>
      <${Field} label="End date (optional)"><input type="date" value=${r.endDate || ''} onInput=${(e) => setR({ ...r, endDate: e.target.value })} /><//>
      <${Field} label="Create as"><select value=${r.createAs} onChange=${(e) => setR({ ...r, createAs: e.target.value })}>
        <option value="draft">Draft (I approve each one)</option><option value="approved">Approved</option></select><//>
      <${Field} label="Status"><select value=${r.active ? '1' : ''} onChange=${(e) => setR({ ...r, active: !!e.target.value })}>
        <option value="1">Active</option><option value="">Stopped</option></select><//>
      ${r.createAs === 'approved' && t.kind === 'sale' && html`<label class="check wide"><input type="checkbox" checked=${r.autoEmail} onChange=${(e) => setR({ ...r, autoEmail: e.target.checked })} />
        <span>Email each invoice to ${contact?.email || 'the contact'} when it is created
          <span class="hint">Sends from your Gmail the next time the app is open and connected to Google. Invoices more than a week late wait for you to send them by hand.</span></span></label>`}
    </div>
    <div class="card form-grid">
      <${Field} label="Type"><select value=${t.kind} onChange=${(e) => setT({ ...t, kind: e.target.value })}><option value="sale">Invoice</option><option value="bill">Bill</option></select><//>
      <${Field} label=${t.kind === 'sale' ? 'To' : 'From'} name="contact"><${ContactSelect} value=${t.contactId} onChange=${(v) => setT({ ...t, contactId: v })} /><//>
      <${Field} label="Due after (days)"><input class="num" type="number" min="0" value=${t.dueDays} onInput=${(e) => setT({ ...t, dueDays: Math.max(0, Math.round(+e.target.value) || 0) })} /><//>
      <${Field} label="Reference"><input value=${t.reference} onInput=${(e) => setT({ ...t, reference: e.target.value })} /><//>
      <${Field} label="Currency"><${CurrencySelect} value=${t.currency} onChange=${(v) => setT({ ...t, currency: v, rate: lastRate(c, v) })} /><//>
      ${foreign && html`<${Field} label="Exchange rate"><select value=${t.rateMode || 'live'} onChange=${(e) => setT({ ...t, rateMode: e.target.value })}>
        <option value="live">Rate on the day it is created</option><option value="fixed">Always the rate below</option></select><//>`}
      <${RateField} doc=${t} set=${setT} note=${(t.rateMode || 'live') === 'live' ? 'Used only if no day rate can be fetched' : live.note} onTyped=${live.typed} />
      <${Field} label="Amounts are"><${TaxModeSelect} value=${t.taxMode} onChange=${(v) => setT({ ...t, taxMode: v })} /><//>
      ${t.kind === 'sale' && html`<${Field} label="Payment details"><select value=${payMode} onChange=${(e) => setPayMode(e.target.value)}>
        <option value="auto">Match the currency</option><option value="none">None</option><option value="pick">Choose accounts</option></select><//>`}
      ${t.kind === 'sale' && payMode === 'pick' && html`<div class="field wide"><span class="label">Accounts the client can pay into</span>
        <div class="checks">${(c.settings.paymentProfiles || []).map((p) => html`<label class="check" key=${p.id}>
          <input type="checkbox" checked=${profileIds(t).includes(p.id)} onChange=${(e) => setT({ ...withoutLegacyPay(t), paymentProfileIds: (c.settings.paymentProfiles || []).map((x) => x.id).filter((x) => (x === p.id ? e.target.checked : profileIds(t).includes(x))) })} />
          <span>${p.name}${p.currency ? ` (${p.currency})` : ''}</span></label>`)}</div>
        ${!(c.settings.paymentProfiles || []).length && html`<span class="hint">None saved yet. Add them in Settings, under Payment details.</span>`}</div>`}
    </div>
    <div class="card"><${LinesEditor} doc=${t} set=${setT} currency=${t.currency} />
      <p class="muted">Write [Month] or [Year] in a description or reference and it becomes the invoice month and year, e.g. "Retainer [Month] [Year]".</p></div>
    ${t.kind === 'sale' && html`<div class="card"><div class="card-head"><h3>Email for this repeating invoice</h3>
        ${ownWording && html`<button onClick=${() => { setTyped({}); const { email, ...rest } = r; setR(rest); }}>${fromContact ? "Use this contact's wording" : 'Use the company wording'}</button>`}</div>
      <p class="muted">${ownWording ? 'This repeating invoice has its own wording.' : fromContact ? `This is the wording saved on ${contact.name}, in Contacts. Change it here and only this repeating invoice is affected.` : 'This is the company wording from Settings. Change it here and only this repeating invoice is affected.'}
        ${' '}Words in [brackets] are filled in: [First Name] [Last Name] [Contact] [Contact Company] [Type] [Number] [Total] [Amount Due] [Currency] [Date] [Due Date] [Reference] [Company].</p>
      <div class="form-grid">
        <${Field} label="Cc (optional)" name="cc" class="wide" hint="Everyone listed gets a copy of each invoice email. Separate addresses with commas.">
          <input type="text" inputmode="email" autocomplete="off" value=${r.cc || ''} placeholder="finance@client.com, manager@client.com" onInput=${(e) => setR({ ...r, cc: e.target.value })} /><//>
        ${contact?.emailCc && html`<p class="muted wide">Also copied, from this contact: ${contact.emailCc}</p>`}
        <${Field} label="Subject" name="emailSubject" class="wide"><input value=${mailDraft.subject} onInput=${(e) => setMail('subject', e.target.value)} /><//>
        <${Field} label="Message" name="emailBody" class="wide"><textarea rows="7" value=${mailDraft.body} onInput=${(e) => setMail('body', e.target.value)} /><//>
      </div>
      <p class="muted">The Cc list and this wording are used when the invoice is emailed automatically, and also when you press Email on an invoice this made.</p>
    </div>
    <div class="card"><h3>Sample email</h3><${EmailSample} r=${r} /></div>
    <div class="card" id="repeat-reminders"><h3>Reminders for this repeating invoice</h3>
      <p class="muted">${c.settings.reminders?.on ? 'For each invoice this creates, until it is paid. Reminders that come due are listed on the dashboard and wait for you to press Send.' : 'Reminders are switched off in Settings, so nothing is offered until you switch them on there. You can still set them up here.'}
        ${' '}Changes here apply to invoices created from now on.</p>
      <${ReminderChoice} value=${r.reminders} onChange=${(v) => { const { reminders, ...rest } = r; setR(v ? { ...rest, reminders: v } : rest); }}
        inherit=${contact?.reminders?.mode === 'never' ? { label: "Use this contact's setting (never remind)", steps: [] }
          : contact?.reminders?.mode === 'own' ? { label: "Use this contact's reminders", steps: contact.reminders.steps }
          : { label: 'Use the company reminders', steps: companySteps(c) }} />
      <${ReminderSamples} r=${r} />
    </div>`}
  <//>`;
}
