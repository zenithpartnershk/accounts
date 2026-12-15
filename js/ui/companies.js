import { html, useState, useEffect, useRef, useStore, go, fmtDate, base, act, ask, toast, download, Field, Page, Empty, CurrencySelect, CURRENCIES, shrinkImage, useDirty, saved } from './lib.js';
import { state, update, uid, openCompany, createCompany, importCompany, removeCompany, clientId, setClientId, connectDrive, disconnectDrive,
  listRemote, openRemote, mailEnabled, canSendMail } from '../store/store.js';
import { emailTemplate } from '../core/email.js';
import { companySteps, cleanSteps } from '../core/reminders.js';
import { StepsEditor } from './reminders.js';
import { claudeKey, setClaudeKey } from '../store/billreader.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const driveOn = (s) => ['idle', 'saving', 'saved', 'error', 'conflict'].includes(s.drive);

export const exportCompany = (c) => download(`${c.name} ${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(c, null, 1));

// ---- company picker ----

export function Companies() {
  const s = useStore();
  const [form, setForm] = useState({ name: '', baseCurrency: 'HKD', fyStartMonth: 1 });
  const [remote, setRemote] = useState(null);
  const [cid, setCid] = useState(clientId());
  useEffect(() => { if (driveOn(s)) listRemote().then(setRemote).catch(() => setRemote([])); }, [s.drive === 'off' || s.drive === 'signed-out']);

  const create = () => act(async () => {
    if (!form.name.trim()) { const e = new Error('Give the company a name.'); e.field = 'name'; throw e; }
    await createCompany({ ...form, name: form.name.trim(), fyStartMonth: +form.fyStartMonth });
    go('dashboard');
  });
  const open = (id) => act(async () => { await openCompany(id); go('dashboard'); });
  const fromFile = (file) => act(async () => {
    const doc = JSON.parse(await file.text());
    if (s.index.some((c) => c.id === doc.id) && !(await ask({ title: 'Replace the company on this device?', body: `"${doc.name}" is already here. Opening the file replaces it with the file's contents.`, yes: 'Replace', danger: true }))) return;
    await importCompany(doc);
    go('dashboard');
  });
  const remove = async (c) => {
    if (!(await ask({ title: `Remove "${c.name}" from this device?`, yes: 'Remove', danger: true,
      body: driveOn(s) ? 'The copy in Google Drive stays, and you can open it from there again.' : 'Google Drive is not connected, so this is the only copy. Export a backup first if you want to keep it.' }))) return;
    await act(() => removeCompany(c.id));
  };
  const local = new Set(s.index.map((c) => c.id));
  const onlyRemote = (remote || []).filter((r) => !local.has(r.companyId));

  return html`<${Page} title="Companies">
    ${s.index.length > 0 && html`<div class="card"><table class="grid">
      <thead><tr><th>Company</th><th>Currency</th><th>Last changed</th><th></th></tr></thead>
      <tbody>${s.index.map((c) => html`<tr key=${c.id}><td><strong>${c.name}</strong>${s.company?.id === c.id ? html` <span class="tag good">open</span>` : ''}</td><td>${c.baseCurrency}</td>
        <td>${fmtDate((c.updatedAt || '').slice(0, 10))}</td>
        <td class="row-actions"><button class="primary" onClick=${() => open(c.id)}>Open</button><button class="danger" onClick=${() => remove(c)}>Remove</button></td></tr>`)}</tbody>
    </table></div>`}
    <div class="card">
      <h3>New company</h3>
      <div class="form-grid">
        <${Field} label="Name" name="name"><input value=${form.name} onInput=${(e) => setForm({ ...form, name: e.target.value })} onKeyDown=${(e) => e.key === 'Enter' && create()} /><//>
        <${Field} label="Home currency" hint="Cannot be changed later"><${CurrencySelect} value=${form.baseCurrency} onChange=${(v) => setForm({ ...form, baseCurrency: v })} /><//>
        <${Field} label="Financial year starts"><select value=${form.fyStartMonth} onChange=${(e) => setForm({ ...form, fyStartMonth: e.target.value })}>
          ${MONTHS.map((m, i) => html`<option value=${i + 1}>${m}</option>`)}</select><//>
        <div class="form-end"><button class="primary" onClick=${create}>Create company</button></div>
      </div>
    </div>
    <div class="card">
      <h3>Google Drive</h3>
      ${s.drive === 'off' && html`<p class="muted">Not set up. Paste your Google client ID below (steps in docs/SETUP.md) to keep your books in Drive. Until then, data stays in this browser: use Export to back up.</p>`}
      <div class="form-grid">
        <${Field} label="Google client ID" class="wide" hint="Kept in this browser, for all companies. It is public, not a secret."><input value=${cid} placeholder="1234-abc.apps.googleusercontent.com" onInput=${(e) => setCid(e.target.value)} /><//>
        <div class="form-end"><button disabled=${cid.trim() === clientId()} onClick=${() => act(async () => { setClientId(cid); }, 'Client ID saved')}>Save client ID</button></div>
      </div>
      ${s.drive === 'signed-out' && html`<p>Not connected. <button class="primary" onClick=${() => act(() => connectDrive())}>Connect Google Drive</button></p>`}
      ${driveOn(s) && html`<p>Connected. Companies save to the <strong>Zenith Accounts</strong> folder in your Drive.</p>
        ${onlyRemote.length > 0 && html`<table class="grid"><thead><tr><th>In Drive, not on this device</th><th>Changed</th><th></th></tr></thead>
          <tbody>${onlyRemote.map((r) => html`<tr key=${r.fileId}><td>${r.name}</td><td>${fmtDate((r.modifiedTime || '').slice(0, 10))}</td>
            <td class="row-actions"><button class="primary" onClick=${() => act(async () => { await openRemote(r.fileId); go('dashboard'); })}>Open</button></td></tr>`)}</tbody></table>`}`}
    </div>
    <div class="card">
      <h3>Backup file</h3>
      <p class="muted">Open a company from a file exported by this app.</p>
      <input type="file" accept=".json,application/json" onChange=${(e) => e.target.files[0] && fromFile(e.target.files[0])} />
    </div>
  <//>`;
}

// ---- settings ----

export function Settings() {
  const s = useStore();
  const c = s.company;
  const seed = () => structuredClone({ name: c.name, logo: null, paymentProfiles: [], ...c.settings, email: { bccSelf: '', ...emailTemplate(c) },
    reminders: { on: !!c.settings.reminders?.on, steps: companySteps(c) } });
  const [f, setF] = useState(seed);
  // What the form started from. Only fields changed since then are written, so settings that moved
  // underneath an open form (an invoice number used, a newer copy from Drive) are never put back.
  const start = useRef(null);
  if (!start.current) start.current = seed();
  const [cid, setCid] = useState(clientId());
  const [akey, setAkey] = useState(claudeKey());
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const setProfile = (i, patch) => setF({ ...f, paymentProfiles: f.paymentProfiles.map((p, k) => (k === i ? { ...p, ...patch } : p)) });
  const setRate = (i, patch) => setF({ ...f, taxRates: f.taxRates.map((t, k) => (k === i ? { ...t, ...patch } : t)) });
  const rateUsed = (id) => c.invoices.some((i) => i.lines.some((l) => l.taxRateId === id)) || c.bankTxns.some((t) => t.lines.some((l) => l.taxRateId === id))
    || c.recurring.some((r) => r.template.lines.some((l) => l.taxRateId === id));

  const save = () => act(async () => {
    const { name, ...settings } = f;
    if (!name.trim()) { const e = new Error('Company name is missing.'); e.field = 'name'; throw e; }
    for (const t of settings.taxRates) if (!t.name.trim() || !/^\d+(\.\d+)?$/.test(String(t.rate).trim())) throw new Error('Each tax rate needs a name and a percent, e.g. 7.5');
    settings.taxRates = settings.taxRates.map((t) => ({ ...t, name: t.name.trim(), rate: String(t.rate).trim() }));
    for (const k of ['nextInvoiceNumber', 'nextCreditNumber']) settings[k] = Math.max(1, Math.round(+settings[k]) || 1);
    settings.paymentTermsDays = Math.max(0, Math.round(+settings.paymentTermsDays) || 0);
    settings.fyStartMonth = +settings.fyStartMonth;
    settings.lockDate = settings.lockDate || null;
    for (const p of settings.paymentProfiles) if (!p.name.trim() || !p.text.trim()) throw new Error('Each set of payment details needs a name and some text.');
    // Reminder steps are checked only when they are in use or were changed, so an untouched list never blocks a save.
    if (settings.reminders.on || JSON.stringify(settings.reminders.steps) !== JSON.stringify(start.current.reminders.steps)) settings.reminders = { on: settings.reminders.on, steps: cleanSteps(settings.reminders.steps, uid) };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const { name: name0, ...before } = start.current;
    await update((d) => {
      if (name.trim() !== name0) d.name = name.trim();
      for (const k of Object.keys(settings)) if (!same(settings[k], before[k])) d.settings[k] = settings[k];
    });
    const fresh = structuredClone({ name: state.company.name, logo: null, paymentProfiles: [], ...state.company.settings, email: { bccSelf: '', ...emailTemplate(state.company) },
      reminders: { on: !!state.company.settings.reminders?.on, steps: companySteps(state.company) } });
    start.current = fresh;
    setF(structuredClone(fresh));
    // The Google client ID and the Anthropic key belong to this browser, not the company; they save with the same button.
    if (cid.trim() !== clientId()) setClientId(cid);
    if (akey.trim() !== claudeKey()) setClaudeKey(akey);
    saved();
  }, 'Settings saved');
  const dirty = JSON.stringify(f) !== JSON.stringify(start.current) || cid.trim() !== clientId() || akey.trim() !== claudeKey();
  useDirty(dirty);

  const mailOn = mailEnabled() && canSendMail();
  return html`<${Page} title="Settings" actions=${html`${dirty && html`<span class="unsaved" role="status">Unsaved changes</span>`}<button class="primary" onClick=${save}>Save settings</button>`}>
    <div class="card"><h3>Company</h3><div class="form-grid">
      <${Field} label="Name" name="name"><input value=${f.name} onInput=${set('name')} /><//>
      <${Field} label="Tax number"><input value=${f.taxNumber} onInput=${set('taxNumber')} /><//>
      <${Field} label="Home currency"><input value=${f.baseCurrency} disabled /><//>
      <${Field} label="Address (shown on invoices)" class="wide"><textarea rows="3" value=${f.address} onInput=${set('address')} /><//>
      <${Field} label="Terms and footer (shown at the bottom of invoices)" class="wide"><textarea rows="3" value=${f.invoiceNotes} onInput=${set('invoiceNotes')} /><//>
      <div class="field wide"><span class="label">Logo (shown on invoices and invoice emails)</span>
        <div class="logo-row">
          ${f.logo && html`<img class="logo-preview" src=${f.logo} alt="Company logo" />`}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" aria-label="Choose logo"
            onChange=${(e) => e.target.files[0] && act(async () => { setF({ ...f, logo: await shrinkImage(e.target.files[0]) }); }, 'Logo ready. Save settings to keep it.')} />
          ${f.logo && html`<button onClick=${() => setF({ ...f, logo: null })}>Remove logo</button>`}
        </div>
        <span class="hint">PNG with a clear background works best. It is shrunk to fit and stored inside the company file.</span></div>
    </div></div>

    <div class="card"><div class="card-head"><h3>Payment details</h3>
        <button onClick=${() => setF({ ...f, paymentProfiles: [...f.paymentProfiles, { id: uid(), name: '', currency: '', text: '' }] })}>Add payment details</button></div>
      <p class="muted">Bank accounts and other ways to pay you. A new invoice picks the set for its currency; you can switch or edit it on each invoice.</p>
      ${f.paymentProfiles.map((p, i) => html`<div class="form-grid profile" key=${p.id}>
        <${Field} label="Name (for you)"><input value=${p.name} placeholder="e.g. HKD bank" onInput=${(e) => setProfile(i, { name: e.target.value })} /><//>
        <${Field} label="Use for currency"><select value=${p.currency} onChange=${(e) => setProfile(i, { currency: e.target.value })}>
          <option value="">Any currency</option>${CURRENCIES.map((cur) => html`<option value=${cur}>${cur}</option>`)}</select><//>
        <div class="form-end"><button class="danger" onClick=${() => setF({ ...f, paymentProfiles: f.paymentProfiles.filter((_, k) => k !== i) })}>Remove</button></div>
        <${Field} label="Shown on the invoice" class="wide"><textarea rows="4" value=${p.text} placeholder=${'Bank: \nAccount name: \nAccount number: \nSWIFT: '} onInput=${(e) => setProfile(i, { text: e.target.value })} /><//>
      </div>`)}
    </div>

    <div class="card"><h3>Books</h3><div class="form-grid">
      <${Field} label="Financial year starts"><select value=${f.fyStartMonth} onChange=${set('fyStartMonth')}>${MONTHS.map((m, i) => html`<option value=${i + 1}>${m}</option>`)}</select><//>
      <${Field} label="Lock date" hint="Nothing dated on or before this can be changed"><input type="date" value=${f.lockDate || ''} onInput=${set('lockDate')} /><//>
      <${Field} label="Payment terms (days)"><input class="num" type="number" min="0" value=${f.paymentTermsDays} onInput=${set('paymentTermsDays')} /><//>
      <${Field} label="Invoice prefix"><input value=${f.invoicePrefix} onInput=${set('invoicePrefix')} /><//>
      <${Field} label="Next invoice number"><input class="num" type="number" min="1" value=${f.nextInvoiceNumber} onInput=${set('nextInvoiceNumber')} /><//>
      <${Field} label="Credit note prefix"><input value=${f.creditPrefix} onInput=${set('creditPrefix')} /><//>
      <${Field} label="Next credit note number"><input class="num" type="number" min="1" value=${f.nextCreditNumber} onInput=${set('nextCreditNumber')} /><//>
    </div></div>

    <div class="card"><div class="card-head"><h3>Tax rates</h3><button onClick=${() => setF({ ...f, taxRates: [...f.taxRates, { id: uid(), name: '', rate: '' }] })}>Add tax rate</button></div>
      ${f.taxRates.length ? html`<table class="grid lines-table"><thead><tr><th>Name</th><th class="num w-amt">Percent</th><th class="w-x"></th></tr></thead>
        <tbody>${f.taxRates.map((t, i) => html`<tr key=${t.id}><td><input value=${t.name} placeholder="e.g. GST" onInput=${(e) => setRate(i, { name: e.target.value })} /></td>
          <td><input class="num" inputmode="decimal" value=${t.rate} disabled=${rateUsed(t.id)} title=${rateUsed(t.id) ? 'Used on documents. Add a new rate instead of changing this one.' : ''} onInput=${(e) => setRate(i, { rate: e.target.value })} /></td>
          <td>${!rateUsed(t.id) && html`<button class="icon" aria-label="Remove" onClick=${() => setF({ ...f, taxRates: f.taxRates.filter((_, k) => k !== i) })}>×</button>`}</td></tr>`)}</tbody></table>`
        : html`<p class="muted">No sales tax. Add a rate here if you charge GST or VAT.</p>`}
      ${f.taxRates.some((t) => rateUsed(t.id)) && html`<p class="muted">A rate that is used on documents cannot have its percent changed, because that would alter those documents. When a rate changes, add a new one.</p>`}
      ${f.taxRates.length > 0 && html`<div class="form-grid"><${Field} label="New invoices are"><select value=${f.defaultTaxMode} onChange=${set('defaultTaxMode')}>
        <option value="exclusive">Tax exclusive</option><option value="inclusive">Tax inclusive</option></select><//></div>`}
    </div>

    <div class="card"><h3>Invoice email</h3>
      <p class="muted">Words in [brackets] are filled in: [First Name] [Last Name] (the recipient's, from Contacts; with no first name on file the full name is used) [Contact] (the recipient's full name, or the contact name) [Contact Company] [Type] [Number] [Total] [Amount Due] [Currency] [Date] [Due Date] [Reference] [Company]. The invoice itself goes below your message.</p>
      <div class="form-grid">
        <${Field} label="Subject" class="wide"><input value=${f.email.subject} onInput=${(e) => setF({ ...f, email: { ...f.email, subject: e.target.value } })} /><//>
        <${Field} label="Message" class="wide"><textarea rows="6" value=${f.email.body} onInput=${(e) => setF({ ...f, email: { ...f.email, body: e.target.value } })} /><//>
        <${Field} label="The invoice goes" hint="A PDF attachment is the usual choice. If a PDF cannot be made in your browser, choose in the email."><select value=${f.email.sendAs} onChange=${(e) => setF({ ...f, email: { ...f.email, sendAs: e.target.value } })}>
          <option value="pdf">As a PDF attachment</option><option value="body">Below the message, in the email</option></select><//>
        <${Field} label="Send me a copy (Bcc)" hint="Optional"><input type="email" value=${f.email.bccSelf} onInput=${(e) => setF({ ...f, email: { ...f.email, bccSelf: e.target.value } })} /><//>
      </div>
    </div>

    <div class="card" id="reminder-settings"><h3>Payment reminders</h3>
      <p class="muted">Chase unpaid invoices on the days you set. When a reminder comes due it is listed on the dashboard and waits for you to press Send: nothing goes to a client by itself. Reminders stop once the invoice is paid.</p>
      <label class="check"><input type="checkbox" checked=${f.reminders.on} onChange=${(e) => setF({ ...f, reminders: { ...f.reminders, on: e.target.checked } })} />
        <span>Remind clients about unpaid invoices
          <span class="hint">A contact or a repeating invoice can have its own reminders, or none. Each invoice also has a switch to stop them.</span></span></label>
      ${f.reminders.on && html`<${StepsEditor} steps=${f.reminders.steps} onChange=${(steps) => setF({ ...f, reminders: { ...f.reminders, steps } })} />`}
    </div>

    <div class="card"><h3>Google Drive and Gmail</h3>
      <p class="muted">These apply to this browser, for all companies. Setup steps are in docs/SETUP.md.</p>
      <div class="form-grid">
        <${Field} label="Google client ID" class="wide"><input value=${cid} placeholder="1234-abc.apps.googleusercontent.com" onInput=${(e) => setCid(e.target.value)} /><//>
      </div>
      <p>Drive: <strong>${driveOn(s) ? 'connected' : s.drive === 'off' ? 'not set up' : 'not connected'}</strong> · Email: <strong>${mailOn ? 'on' : 'off'}</strong></p>
      <div class="actions left">
        ${cid.trim() !== clientId() && html`<span class="muted">Save settings to use this client ID.</span>`}
        ${s.drive !== 'off' && !driveOn(s) && html`<button class="primary" onClick=${() => act(() => connectDrive({ gmail: false }))}>Connect Drive</button>`}
        ${s.drive !== 'off' && !mailOn && html`<button onClick=${() => act(() => connectDrive({ gmail: true }), 'Connected')}>Connect Drive and allow sending email</button>`}
        ${mailOn && html`<button onClick=${() => act(() => connectDrive({ gmail: false }))}>Turn email off</button>`}
        ${driveOn(s) && html`<button onClick=${disconnectDrive}>Disconnect</button>`}
      </div>
    </div>

    <div class="card"><h3>Reading uploaded bills</h3>
      <p class="muted">Bills you upload are read on this device by default: free and private, but weak on photos and scans, and it only reads the total, not each line.
        With an Anthropic API key, Claude reads them instead: each bill file is sent to Anthropic together with your account names, tax rates and supplier names. Cost is about a cent or two per bill, charged to your Anthropic account.</p>
      <div class="form-grid">
        <${Field} label="Anthropic API key (this browser only)" class="wide" hint="Kept in this browser. Never saved to the company file, Google Drive or anywhere else. Clear the box to remove it.">
          <input type="password" autocomplete="off" value=${akey} placeholder="sk-ant-…" onInput=${(e) => setAkey(e.target.value)}
            /><//>
      </div>
      <p>Reader in use: <strong>${claudeKey() ? 'Claude' : 'on this device'}</strong></p>
    </div>

    <div class="card"><h3>Backup</h3>
      <p class="muted">Download the whole company as one file. It opens again from the Companies page.</p>
      <button onClick=${() => exportCompany(state.company)}>Export ${c.name}</button>
    </div>
  <//>`;
}
