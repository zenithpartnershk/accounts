import { html, render, useState, useEffect, useLayoutEffect, useMemo, useRef } from '../../vendor/preact-htm.js';
import { state, subscribe, update, undoLast } from '../store/store.js';
import { formatAmount, toPlain, parseAmount } from '../core/money.js';
import { TYPES } from '../core/accounts.js';
import { uid } from '../store/schema.js';
import { getRate } from '../store/rates.js';

export { html, render, useState, useEffect, useMemo, useRef };

// ---- state and routing ----

export function useStore() {
  const [, tick] = useState(0);
  useEffect(() => {
    const stop = subscribe(() => tick((n) => n + 1));
    tick((n) => n + 1); // catch any change made before this effect ran
    return stop;
  }, []);
  return state;
}

const parseHash = () => (location.hash.replace(/^#\/?/, '') || 'dashboard').split('/').map(decodeURIComponent);

// Unsaved work. A form calls useDirty(true) while it holds changes; leaving the page then asks first.
// The answer is read at the moment of leaving from the form's latest render, so even a change made an instant ago counts.
const guard = { probe: null, at: location.hash, reverting: false, get dirty() { return !!this.probe?.(); }, set dirty(v) { if (!v) this.cleared?.(); } };
export function useDirty(isDirty) {
  const now = useRef(false);
  now.current = !!isDirty;
  useLayoutEffect(() => {
    const probe = () => now.current;
    guard.probe = probe;
    guard.cleared = () => { now.current = false; };
    return () => { if (guard.probe === probe) { guard.probe = null; guard.cleared = null; } };
  }, []);
}
// Call straight after a successful save, before moving on, so the move is not questioned.
// The move that follows a save is let through even if the form redraws in between.
export const saved = () => { guard.dirty = false; guard.passUntil = Date.now() + 1500; };
addEventListener('beforeunload', (e) => { if (guard.dirty) { e.preventDefault(); e.returnValue = ''; } });

export function useRoute() {
  const [r, set] = useState(parseHash());
  useEffect(() => {
    const on = async () => {
      if (guard.reverting) { guard.reverting = false; return; }
      if (guard.dirty && location.hash !== guard.at && !(Date.now() < (guard.passUntil || 0))) {
        const target = location.hash;
        guard.reverting = true;
        location.hash = guard.at;                 // stay put while the question is open
        if (!(await ask({ title: 'Leave without saving?', body: 'Your changes on this page have not been saved.', yes: 'Leave', no: 'Stay', danger: true }))) return;
        guard.dirty = false;
        location.hash = target;
        return;
      }
      guard.at = location.hash;
      document.body.dataset.route = location.hash;   // lets tests and tools see that the move has been applied
      set(parseHash());
      window.scrollTo(0, 0);
    };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return r;
}
export const go = (path) => { location.hash = '#/' + path; };

// Fetch the day's reference rate whenever currency or date changes, and hand it
// to onRate. Returns { note, typed }: note says where the rate came from; call
// typed() when the user types a rate, so a slow reply cannot overwrite it.
// skipFirst: leave a saved document's own rate alone until the user changes something.
export function useLiveRate({ from, to, date, skipFirst = false, enabled = true }, onRate) {
  const first = useRef(true);
  const typedFor = useRef(null);
  const key = `${from}|${to}|${date}`;
  const [note, setNote] = useState('');
  useEffect(() => {
    const isFirst = first.current;
    first.current = false;
    if (!enabled || !from || !to || from === to || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) { setNote(''); return undefined; }
    if (isFirst && skipFirst) return undefined;
    let live = true;
    getRate(from, to, date).then((r) => {
      if (!live) return;
      if (!r) { setNote('No live rate found. Type the rate in.'); return; }
      if (typedFor.current === key) { setNote(`${r.note} is ${r.rate}. Your typed rate was kept.`); return; }
      setNote(r.note);
      onRate(r.rate);
    }).catch(() => {});
    return () => { live = false; };
  }, [from, to, date, enabled]);
  return { note, typed: () => { typedFor.current = key; } };
}

// Shrink an uploaded picture in the browser and return it as a data URI small
// enough to live inside the company file.
export async function shrinkImage(file, { maxW = 600, maxH = 300, maxBytes = 150000 } = {}) {
  const src = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Could not read that file.'));
    r.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('That file is not a picture the browser can open.'));
    i.src = src;
  });
  let scale = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
  for (let tries = 0; tries < 6; tries++) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const out = canvas.toDataURL('image/png');
    if (out.length * 0.75 <= maxBytes) return out;
    scale *= 0.75;
  }
  throw new Error('That picture is too detailed to shrink. Try a simpler or smaller file.');
}

// ---- formatting ----

export const fmt = (minor, cur) => formatAmount(minor || 0, cur, { parens: true });
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDate = (iso) => (iso ? `${+iso.slice(8, 10)} ${MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : '');
export const CURRENCIES = (() => { try { return Intl.supportedValuesOf('currency'); } catch { return ['HKD', 'USD', 'EUR', 'GBP', 'SGD', 'AUD', 'CNY', 'JPY']; } })();
export const base = () => state.company.settings.baseCurrency;
export const contactName = (id) => state.company.contacts.find((c) => c.id === id)?.name || '';
export const accountName = (id) => { const a = state.company.accounts.find((x) => x.id === id); return a ? `${a.code} ${a.name}` : ''; };
export const bankAccounts = () => state.company.accounts.filter((a) => a.type === 'bank' && !a.archived);

// ---- messages, undo, questions ----

let pushToast = () => {};
export const toast = (message, kind = 'ok') => pushToast({ id: uid(), message, kind });

// Confirmations show one at a time and fade. Errors stay until dismissed and are
// announced at once. An Undo bar follows any change that can be taken back.
export function Toasts() {
  const s = useStore();
  const [ok, setOk] = useState(null);
  const [errors, setErrors] = useState([]);
  const timer = useRef(null);
  useEffect(() => {
    pushToast = (t) => {
      if (t.kind === 'error') { setErrors([t]); return; }   // the newest problem replaces the last one
      if (t.kind === 'clear') { setErrors([]); return; }
      setErrors([]);
      setOk(t);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setOk(null), 3500);
    };
    const onNav = () => setErrors([]);
    addEventListener('hashchange', onNav);
    return () => removeEventListener('hashchange', onNav);
  }, []);
  return html`<div class="toasts no-print">
    <div role="status" aria-live="polite">
      ${s.undo && html`<div class="toast undo"><span>${s.undo.label}</span><button onClick=${() => act(() => undoLast(), 'Put back')}>Undo</button></div>`}
      ${ok && html`<div class="toast ok" key=${ok.id}>${ok.message}</div>`}
    </div>
    <div role="alert">
      ${errors.map((t) => html`<div class="toast error" key=${t.id}><span>${t.message}</span>
        <button class="icon" aria-label="Dismiss message" onClick=${() => setErrors((l) => l.filter((x) => x.id !== t.id))}>×</button></div>`)}
    </div>
  </div>`;
}

// The button that started an action shows it is busy and ignores further presses until the action ends.
let pressed = null;
addEventListener('click', (e) => {
  const b = e.target.closest?.('button, label.button');
  if (b?.getAttribute('aria-busy') === 'true') { e.preventDefault(); e.stopPropagation(); return; }
  pressed = b || null;
}, true);

// Point at the field an error is about: focus it and mark it until it is next changed.
function markField(name) {
  const box = document.querySelector(`.overlay:last-of-type [data-field="${name}"]`) || document.querySelector(`[data-field="${name}"]`);
  if (!box) return;
  const controls = [...box.querySelectorAll('input:not([disabled]), select:not([disabled]), textarea:not([disabled])')];
  const el = controls.find((c) => c.tagName === 'SELECT' && !c.value && name === 'lines') || controls[0];
  if (!el) return;
  el.setAttribute('aria-invalid', 'true');
  el.focus();
  const clear = () => { el.removeAttribute('aria-invalid'); el.removeEventListener('input', clear); el.removeEventListener('change', clear); };
  el.addEventListener('input', clear);
  el.addEventListener('change', clear);
}

// Run something that may throw; show the reason instead of breaking the page.
export async function act(fn, done) {
  const btn = pressed?.isConnected ? pressed : null;
  pressed = null;
  btn?.setAttribute('aria-busy', 'true');
  try {
    const r = await fn();
    if (done) toast(done); else pushToast({ kind: 'clear' });
    return r;
  } catch (e) {
    console.warn(e); // shown to the user below; not a crash
    toast(e.message || String(e), 'error');
    if (e.field) markField(e.field);
    return undefined;
  } finally {
    btn?.removeAttribute('aria-busy');
  }
}

// An in-app question in place of the browser's own pop-up. Resolves true or false.
let openAsk = () => Promise.resolve(false);
export const ask = (opts) => openAsk(opts);
export function AskHost() {
  const [q, setQ] = useState(null);
  useEffect(() => { openAsk = (opts) => new Promise((resolve) => setQ({ ...opts, resolve })); }, []);
  if (!q) return null;
  const answer = (v) => { setQ(null); q.resolve(v); };
  return html`<${Modal} title=${q.title} onClose=${() => answer(false)} question>
    ${q.body && html`<p>${q.body}</p>`}
    <div class="modal-foot"><button onClick=${() => answer(false)}>${q.no || 'Cancel'}</button>
      <button class="primary ${q.danger ? 'danger-fill' : ''}" data-autofocus onClick=${() => answer(true)}>${q.yes || 'Continue'}</button></div>
  <//>`;
}

export function download(name, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---- inputs ----

export function Money({ value, currency, onChange, blankZero, ...rest }) {
  const [text, setText] = useState(null);
  const shown = text ?? (value || (value === 0 && !blankZero) ? toPlain(value, currency) : '');
  return html`<input class="num" inputmode="decimal" autocomplete="off" ...${rest} value=${shown}
    onFocus=${(e) => e.target.select()}
    onInput=${(e) => setText(e.target.value)}
    onBlur=${() => { if (text !== null) { onChange(parseAmount(text, currency) ?? 0); setText(null); } }} />`;
}

// name: lets an error point at this field. check: a note that the value needs checking (e.g. read from a bill).
export const Field = ({ label, hint, children, class: cls, name, check }) => html`
  <label class="field ${cls || ''} ${check ? 'to-check' : ''}" data-field=${name}><span class="label">${label}${check && html` <span class="check-tag">Check</span>`}</span>${children}
    ${check && html`<span class="hint check-note">${check}</span>`}${hint && html`<span class="hint">${hint}</span>`}</label>`;

export function AccountSelect({ value, onChange, filter, placeholder = 'Account', ...rest }) {
  const groups = Object.entries(TYPES).map(([type, t]) => [t.label, state.company.accounts
    .filter((a) => a.type === type && (!a.archived || a.id === value) && (!filter || filter(a)))
    .sort((a, b) => a.code.localeCompare(b.code))]).filter(([, list]) => list.length);
  return html`<select ...${rest} value=${value || ''} onChange=${(e) => onChange(e.target.value || null)}>
    <option value="">${placeholder}</option>
    ${groups.map(([label, list]) => html`<optgroup label=${label}>${list.map((a) => html`<option value=${a.id}>${a.code} ${a.name}</option>`)}</optgroup>`)}
  </select>`;
}

// The contact form lives in lists.js; it registers itself here so any contact box can open it.
export const contactForm = { open: () => {} };

export function ContactSelect({ value, onChange, ...rest }) {
  const list = [...state.company.contacts].sort((a, b) => a.name.localeCompare(b.name));
  const pick = (v, el) => {
    if (v !== '+') return onChange(v || null);
    el.value = value || '';                       // the box keeps showing the current contact while the form is open
    contactForm.open((id) => onChange(id));
  };
  return html`<select ...${rest} value=${value || ''} onChange=${(e) => pick(e.target.value, e.target)}>
    <option value="">Contact</option>
    ${list.map((c) => html`<option value=${c.id}>${c.name}</option>`)}
    <option value="+">+ New contact…</option>
  </select>`;
}

export const TaxSelect = ({ value, onChange, ...rest }) => html`
  <select ...${rest} value=${value || ''} onChange=${(e) => onChange(e.target.value || null)}>
    <option value="">No tax</option>
    ${state.company.settings.taxRates.map((t) => html`<option value=${t.id}>${t.name} ${t.rate}%</option>`)}
  </select>`;

export const CurrencySelect = ({ value, onChange, ...rest }) => html`
  <select ...${rest} value=${value} onChange=${(e) => onChange(e.target.value)}>
    ${CURRENCIES.map((c) => html`<option value=${c}>${c}</option>`)}
  </select>`;

const openModals = [];
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// dirty: the dialog holds unsaved input; a click outside is then ignored and closing asks first.
export function Modal({ title, onClose, wide, children, dirty, question }) {
  const box = useRef(null);
  const live = useRef({ dirty, onClose });
  live.current = { dirty, onClose };
  // Layout effect: focus moves into the dialog before the first paint, never after the user has started typing.
  useLayoutEffect(() => {
    const me = {};
    openModals.push(me);
    const before = document.activeElement;
    const first = box.current.querySelector('[data-autofocus]') || box.current.querySelector('.modal-body ' + FOCUSABLE.split(', ').join(', .modal-body ')) || box.current;
    first.focus();
    const tryClose = async () => {
      if (live.current.dirty && !(await ask({ title: 'Discard what you entered?', yes: 'Discard', no: 'Keep editing', danger: true }))) return;
      live.current.onClose();
    };
    box.current.tryClose = tryClose;
    const on = (e) => {
      if (openModals[openModals.length - 1] !== me) return;      // only the dialog on top answers the keyboard
      if (e.key === 'Escape') { e.preventDefault(); tryClose(); return; }
      if (e.key !== 'Tab') return;
      const items = [...box.current.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) { e.preventDefault(); return; }
      const firstEl = items[0], lastEl = items[items.length - 1];
      if (!box.current.contains(document.activeElement)) { e.preventDefault(); firstEl.focus(); }
      else if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
    };
    addEventListener('keydown', on);
    return () => {
      removeEventListener('keydown', on);
      openModals.splice(openModals.indexOf(me), 1);
      if (before?.isConnected) before.focus();
    };
  }, []);
  return html`<div class="overlay ${question ? 'over-all' : ''}" onMouseDown=${(e) => e.target === e.currentTarget && !dirty && onClose()}>
    <div class="modal ${wide ? 'wide' : ''}" role=${question ? 'alertdialog' : 'dialog'} aria-modal="true" aria-label=${title} tabindex="-1" ref=${box}>
      <header><h2>${title}</h2><button class="icon" onClick=${() => box.current.tryClose()} aria-label="Close">×</button></header>
      <div class="modal-body">${children}</div>
    </div>
  </div>`;
}

// A small menu of secondary actions. Closes when one is chosen, on Escape, or on a click elsewhere.
export function Menu({ label, children }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('button')?.focus(); } };
    addEventListener('mousedown', away);
    addEventListener('keydown', key);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', key); };
  }, [open]);
  return html`<div class="menu" ref=${box}>
    <button aria-haspopup="true" aria-expanded=${open} onClick=${() => setOpen(!open)}>${label}<span class="caret" aria-hidden="true">▾</span></button>
    ${open && html`<div class="menu-list" onClick=${() => setOpen(false)}>${children}</div>`}
  </div>`;
}

// The cell that opens a row: a real link or button, so lists work from the keyboard. The row itself still takes a mouse click.
export const RowOpen = ({ href, onOpen, children }) => (href
  ? html`<a class="row-open" href=${href} onClick=${(e) => e.stopPropagation()}>${children}</a>`
  : html`<button type="button" class="row-open" onClick=${(e) => { e.stopPropagation(); onOpen(); }}>${children}</button>`);

export const Empty = ({ children }) => html`<div class="empty">${children}</div>`;

export const Page = ({ title, actions, children }) => html`
  <div class="page"><div class="page-head"><h1>${title}</h1><div class="actions">${actions}</div></div>${children}</div>`;

// Remove links from statement lines to a bank item that is being deleted.
export function unlinkBankItem(c, type, id) {
  for (const l of c.bankLines) if (l.matches) l.matches = l.matches.filter((m) => !(m.type === type && m.id === id));
}
