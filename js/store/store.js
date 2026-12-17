// App state: the open company, figures derived from it, and sync status.
import * as idb from './idb.js';
import * as drive from './drive.js';
import { createSync } from './sync.js';
import { migrate, uid, today, newCompany } from './schema.js';
import { analyse, buildJournals } from '../core/posting.js';
import { runRecurring } from '../core/recurring.js';
import { daysBetween } from '../core/reports.js';
import { invoiceEmail, buildRawEmail, emailQueue } from '../core/email.js';
import { dueReminders, reminderEmail } from '../core/reminders.js';
import { invoicePdf } from './pdf.js';
import { getRate } from './rates.js';
import { readBill, askClaudeAboutFile, checkFile, claudeKey } from './billreader.js';
import { READING_SCHEMA, readingPrompt } from '../core/confirm.js';
import { toDraftBill } from '../core/billparse.js';
import { resolveSupplier } from '../core/suggest.js';
import { GOOGLE_CLIENT_ID } from '../config.js';

export const state = {
  ready: false,
  index: [],          // [{ id, name, updatedAt, baseCurrency }]
  company: null,
  analysis: null,
  journals: null,
  drive: 'off',       // off | signed-out | idle | saving | saved | error | conflict
  driveMessage: '',
  conflict: null,     // { remote } while the user decides
  mailHeld: [],       // approved invoices waiting for a manual send
  reminders: [],      // payment reminders due today, each waiting for a click
  undo: null,         // { label, before } for a few seconds after a change that can be taken back
};

const listeners = new Set();
export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((fn) => fn());

const sync = createSync({ drive, meta: { get: idb.getMeta, set: idb.setMeta }, today });

// Everything derived is worked out first, so a document that cannot be
// processed is refused whole instead of leaving the app half-updated.
function setCompany(doc) {
  const analysis = doc ? analyse(doc) : null;
  const journals = doc ? buildJournals(doc, analysis) : null;
  // Waiting to be emailed and needing the user: old ones and ones with no address always; all of them while Gmail is not connected.
  const queue = doc ? emailQueue(doc, analysis, today(), daysBetween) : { auto: [], held: [] };
  const held = drive.canSendMail() ? queue.held : [...queue.auto, ...queue.held];
  state.company = doc;
  state.analysis = analysis;
  state.journals = journals;
  state.mailHeld = held;
  state.reminders = doc ? dueReminders(doc, analysis, today()) : [];
}

async function refreshIndex() { state.index = await idb.listCompanies(); }

export async function init() {
  await refreshIndex();
  const last = localStorage.getItem('lastCompany');
  const reopen = last && state.index.some((c) => c.id === last);
  if (reopen) await openCompany(last, { housekeep: false });
  state.ready = true;
  if (clientId()) state.drive = 'signed-out';
  emit();
  // Check Drive before creating repeating invoices, so two devices do not each make the same one.
  if (clientId() && localStorage.getItem('driveConnected')) await connectDrive({ interactive: false }).catch(() => {});
  if (reopen && state.drive !== 'conflict') await housekeeping();
}

export async function openCompany(id, { housekeep = true } = {}) {
  await flushPush(); // anything still waiting to upload for the company being left
  state.undo = null;
  setCompany(migrate(await idb.getCompany(id)));
  localStorage.setItem('lastCompany', id);
  emit();
  if (drive.isSignedIn()) { await pullCurrent(); if (state.drive !== 'conflict') await pushNow(); }
  if (housekeep && state.drive !== 'conflict') await housekeeping();
}

export async function closeCompany() {
  await flushPush();
  state.undo = null;
  setCompany(null);
  localStorage.removeItem('lastCompany');
  emit();
}

// Work that falls due when the books are opened: repeating invoices, then email.
export async function housekeeping() {
  if (!state.company) return;
  const probe = structuredClone(state.company);
  // Dry run first, noting which day rates the due invoices want; fetch those, then run for real.
  const wanted = new Map();
  if (runRecurring(probe, today(), uid, (cur, date) => { wanted.set(`${cur}|${date}`, [cur, date]); }) > 0) {
    const rates = new Map();
    await Promise.all([...wanted].map(async ([key, [cur, date]]) => {
      const r = await getRate(cur, state.company.settings.baseCurrency, date).catch(() => null);
      if (r) rates.set(key, r.rate);
    }));
    await update((c) => { runRecurring(c, today(), uid, (cur, date) => rates.get(`${cur}|${date}`)); });
  }
  await sendQueuedMail();
}

// Apply a change. `fn` edits a copy; if it throws, nothing is saved.
// opts.undo: a short label ("Contact deleted"). The change can then be taken back for a few seconds.
let undoTimer;
export async function update(fn, { undo } = {}) {
  const before = state.company;
  const draft = structuredClone(before);
  const result = fn(draft);
  draft.updatedAt = new Date().toISOString();
  setCompany(draft);
  clearTimeout(undoTimer);
  state.undo = undo ? { label: undo, before } : null;   // any later change makes an older undo unsafe, so it is dropped
  if (undo) undoTimer = setTimeout(() => { state.undo = null; emit(); }, 8000);
  emit();
  await idb.putCompany(draft);
  await sync.markDirty(draft.id);
  await refreshIndex();
  schedulePush();
  return result;
}

// Put the books back exactly as they were before the last undoable change.
export async function undoLast() {
  const u = state.undo;
  if (!u || u.before.id !== state.company?.id) return;
  clearTimeout(undoTimer);
  state.undo = null;
  const doc = { ...u.before, updatedAt: new Date().toISOString() };
  setCompany(doc);
  emit();
  await idb.putCompany(doc);
  await sync.markDirty(doc.id);
  await refreshIndex();
  schedulePush();
}

export async function createCompany(opts) {
  const doc = newCompany(opts);
  await idb.putCompany(doc);
  await refreshIndex();
  await openCompany(doc.id);
  schedulePush();
}

// From a backup file. A file for a company already here replaces it.
export async function importCompany(doc) {
  migrate(doc);
  await idb.putCompany(doc);
  await sync.markDirty(doc.id);
  await refreshIndex();
  await openCompany(doc.id);
}

export async function removeCompany(id) {
  await idb.deleteCompany(id);
  await idb.deleteMeta('sync:' + id);
  if (state.company?.id === id) closeCompany();
  await refreshIndex();
  emit();
}

// ---- Google Drive ----

export const clientId = () => localStorage.getItem('googleClientId') || GOOGLE_CLIENT_ID || '';
export const setClientId = (v) => { localStorage.setItem('googleClientId', v.trim()); state.drive = v.trim() ? 'signed-out' : 'off'; emit(); };
export const mailEnabled = () => localStorage.getItem('gmailEnabled') === '1';

function setDrive(status, message = '') { state.drive = status; state.driveMessage = message; emit(); }

export async function connectDrive({ interactive = true, gmail = mailEnabled() } = {}) {
  try {
    await drive.signIn(clientId(), { interactive, gmail });
  } catch (e) {
    setDrive('signed-out', interactive ? e.message : '');
    if (interactive) throw e;
    return;
  }
  localStorage.setItem('driveConnected', '1');
  localStorage.setItem('gmailEnabled', gmail && drive.canSendMail() ? '1' : '0');
  setDrive('idle');
  if (state.company) {
    await pullCurrent();
    // While two copies disagree, nothing is uploaded and no email goes out.
    if (state.drive !== 'conflict') { await pushNow(); await sendQueuedMail(); }
  }
}

export function disconnectDrive() {
  drive.signOut();
  localStorage.removeItem('driveConnected');
  setDrive('signed-out');
}

async function pullCurrent() {
  try {
    const r = await sync.pull(state.company);
    if (r.status === 'updated') {
      const doc = migrate(r.company);
      await idb.putCompany(doc);
      setCompany(doc);
      await refreshIndex();
      setDrive('saved');
    } else if (r.status === 'conflict') {
      state.conflict = { remote: r.remote };
      setDrive('conflict');
    }
  } catch (e) { setDrive('error', e.message); }
}

let timer;
// Upload now if an upload is waiting on the timer (used before leaving a company).
async function flushPush() {
  if (!timer) return;
  clearTimeout(timer);
  timer = null;
  await pushNow().catch(() => {});
}
function schedulePush() {
  if (state.drive === 'off' || state.drive === 'signed-out') return;
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; pushNow(); }, 2500);
}

let pushing = false, again = false;
export async function pushNow(opts) {
  if (!state.company || state.drive === 'off' || state.drive === 'signed-out' || (state.drive === 'conflict' && !opts?.force)) return;
  if (pushing) { again = true; return; }
  pushing = true;
  setDrive('saving');
  try {
    const r = await sync.push(state.company, opts);
    if (r.status === 'conflict') { state.conflict = { remote: r.remote }; setDrive('conflict'); }
    else setDrive('saved');
  } catch (e) {
    setDrive(drive.isSignedIn() ? 'error' : 'signed-out', e.message);
  } finally {
    pushing = false;
    if (again) { again = false; schedulePush(); }
  }
}

// keep: 'local' overwrites Drive; 'remote' replaces this device's copy.
export async function resolveConflict(keep) {
  state.conflict = null;
  if (keep === 'local') { await pushNow({ force: true }); return housekeeping(); }
  try {
    const r = await sync.pull(state.company, { force: true });
    const doc = migrate(r.company);
    await idb.putCompany(doc);
    setCompany(doc);
    await refreshIndex();
    setDrive('saved');
    await housekeeping();
  } catch (e) { setDrive('error', e.message); }
}

export const listRemote = () => sync.listRemote();

export async function openRemote(fileId) {
  const doc = migrate(await sync.fetchRemote(fileId));
  await idb.putCompany(doc);
  await refreshIndex();
  await openCompany(doc.id);
}

// ---- Email ----

export const canSendMail = () => drive.canSendMail();

// Send one built email from Gmail, with the invoice PDF attached where the company sends PDFs.
async function deliver(mail) {
  if (!mail.to) throw new Error('This contact has no email address.');
  if (!drive.canSendMail()) throw new Error('Connect Google with email turned on (Settings) to send.');
  const attachments = [];
  if (mail.sendAs === 'pdf') {
    // Never send an empty email: if the PDF cannot be made, nothing goes out.
    try { attachments.push({ name: mail.attachName, mime: 'application/pdf', base64: (await invoicePdf(mail.pdfHtml)).base64 }); }
    catch (e) { throw new Error(`The invoice PDF could not be made (${e.message}). Nothing was sent. In Settings, Invoice email, you can choose to put the invoice in the email instead.`); }
  }
  await drive.sendMail(buildRawEmail({ ...mail, attachments }));
}

export async function sendInvoiceEmail(id) {
  await deliver(invoiceEmail(state.company, state.analysis.docs.get(id)));
  await update((c) => {
    const inv = c.invoices.find((i) => i.id === id);
    inv.sentAt = new Date().toISOString();
    delete inv.emailPending;
  });
}

// ---- Payment reminders ----

const logReminder = (id, entry, opts) => update((c) => {
  const inv = c.invoices.find((i) => i.id === id);
  inv.reminderLog = [...(inv.reminderLog || []), entry];
}, opts);
const dueItem = (id, stepId) => {
  const item = state.reminders.find((x) => x.d.inv.id === id && x.step.id === stepId);
  if (!item) throw new Error('This reminder is no longer due. The invoice may have been paid or the reminder already sent.');
  return item;
};

// Send one reminder from the due list and note it on the invoice. A second press while the first is on its way does nothing.
const inFlight = new Set();
// wording: { subject, body } when the text was changed in the preview, for this one email only.
export async function sendReminder(id, stepId, wording) {
  if (inFlight.has(id)) return;
  const item = dueItem(id, stepId);
  inFlight.add(id);
  try {
    if (wording && (!wording.subject.trim() || !wording.body.trim())) throw new Error('The reminder needs a subject and a message.');
    const mail = reminderEmail(state.company, item.d, item.step, today(), wording);
    await deliver(mail);
    await logReminder(id, { stepId, offset: item.step.offset, on: today(), to: mail.to, subject: mail.subject, ...(wording ? { edited: true } : {}) });
  } finally { inFlight.delete(id); }
}

// Pass over one reminder without sending it. The next step is still offered when its day comes.
export async function skipReminder(id, stepId) {
  const item = dueItem(id, stepId);
  await logReminder(id, { stepId, offset: item.step.offset, on: today(), skipped: true }, { undo: 'Reminder skipped' });
}

// Send repeating invoices flagged for auto email. Returns how many went out.
async function sendQueuedMail() {
  if (!state.company || !drive.canSendMail()) return 0;
  const { auto } = emailQueue(state.company, state.analysis, today(), daysBetween);
  let sent = 0;
  for (const d of auto) {
    try { await sendInvoiceEmail(d.inv.id); sent++; } catch (e) { setDrive(state.drive, `Email failed: ${e.message}`); break; }
  }
  return sent;
}

// ---- Bills from files ----

// Read one uploaded bill and save it as a draft. Returns the new bill's id.
export async function importBill(file, onStage) {
  const company = state.company;
  const { extraction, reader, note } = await readBill(file, company, onStage);
  const { bill, createContact } = toDraftBill(company, extraction, { uid, today: today(), fileName: file.name, reader, who: resolveSupplier(company, extraction) });
  const warn = bill.readInfo.warnings;
  if (note) warn.unshift(note);

  const baseCur = company.settings.baseCurrency;
  if (bill.currency !== baseCur) {
    const r = await getRate(bill.currency, baseCur, bill.date).catch(() => null);
    bill.rate = r?.rate || [...company.invoices].reverse().find((i) => i.currency === bill.currency)?.rate || '';
    warn.push(r ? `Exchange rate filled in: ${r.note}.` : 'No exchange rate could be fetched. Type one in before approving.');
  }

  if (drive.isSignedIn()) {
    try {
      onStage?.('Saving the file to Google Drive…');
      const f = await drive.uploadBinary(await sync.attachmentsFolder(), `${bill.date} ${file.name}`, file.type, file);
      bill.attachments = [{ fileId: f.id, name: file.name, mime: file.type }];
    } catch (e) {
      warn.push(`The original file could not be saved to Google Drive (${e.message}). Keep your own copy.`);
    }
  } else {
    warn.push('The original file was not kept, because Google Drive is not connected. Keep your own copy.');
  }
  await update((c) => {
    if (createContact) c.contacts.push(createContact); // only when the reader was sure and nothing similar exists
    c.invoices.push(bill);
  });
  return bill.id;
}

// Keep an uploaded file in Drive, where it is connected. -> { attachments, note }
async function keepFile(file, date, onStage) {
  if (!drive.isSignedIn()) return { attachments: [], note: 'The original file was not kept, because Google Drive is not connected. Keep your own copy.' };
  try {
    onStage?.('Saving the file to Google Drive…');
    const f = await drive.uploadBinary(await sync.attachmentsFolder(), `${date} ${file.name}`, file.type, file);
    return { attachments: [{ fileId: f.id, name: file.name, mime: file.type }], note: '' };
  } catch (e) {
    return { attachments: [], note: `The original file could not be saved to Google Drive (${e.message}). Keep your own copy.` };
  }
}

// Read any uploaded document. A bill becomes a draft bill; a transfer or payment confirmation
// is kept in the inbox with what was read, for the user to approve as an entry.
// -> { type: 'bill', id } | { type: 'inbox', id }
export async function importUpload(file, onStage) {
  checkFile(file);
  // Telling documents apart needs Claude. Without a key every upload is read as a bill, on this device.
  if (!claudeKey()) return { type: 'bill', id: await importBill(file, onStage), noKey: true };
  onStage?.('Sending to Claude…');
  const reading = await askClaudeAboutFile(file, READING_SCHEMA, readingPrompt(state.company));
  if (reading.kind === 'bill') return { type: 'bill', id: await importBill(file, onStage) };
  const kept = await keepFile(file, /^\d{4}-\d{2}-\d{2}$/.test(reading.date || '') ? reading.date : today(), onStage);
  const item = { id: uid(), addedAt: new Date().toISOString(), fileName: file.name, attachments: kept.attachments, reading, ...(kept.note ? { fileNote: kept.note } : {}) };
  await update((c) => { c.inbox.push(item); });
  return { type: 'inbox', id: item.id };
}

// Open a bill's original file from Drive in a new tab.
export async function openAttachment(att) {
  const tab = window.open('', '_blank'); // opened now, while the click still counts
  try {
    const blob = await drive.downloadBlob(att.fileId);
    const url = URL.createObjectURL(new Blob([blob], { type: att.mime }));
    if (tab) tab.location = url; else location.assign(url);
  } catch (e) {
    tab?.close();
    throw new Error(drive.isSignedIn() ? `Could not open the file (${e.message}).` : 'Connect Google Drive to open the file.');
  }
}

export { uid, today };
