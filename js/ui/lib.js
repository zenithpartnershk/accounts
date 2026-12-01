import { html, render, useState, useEffect, useMemo, useRef } from '../../vendor/preact-htm.js';
import { state, subscribe, update } from '../store/store.js';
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
export function useRoute() {
  const [r, set] = useState(parseHash());
  useEffect(() => {
    const on = () => { set(parseHash()); window.scrollTo(0, 0); };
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

// ---- toasts and safe actions ----

let pushToast = () => {};
export const toast = (message, kind = 'ok') => pushToast({ id: uid(), message, kind });

export function Toasts() {
  const [list, set] = useState([]);
  useEffect(() => {
    pushToast = (t) => {
      set((l) => [...l, t]);
      setTimeout(() => set((l) => l.filter((x) => x.id !== t.id)), t.kind === 'error' ? 7000 : 3000);
    };
  }, []);
  return html`<div class="toasts" role="status">${list.map((t) => html`<div key=${t.id} class="toast ${t.kind}">${t.message}</div>`)}</div>`;
}

// Run something that may throw; show the reason instead of breaking the page.
export async function act(fn, done) {
  try {
    const r = await fn();
    if (done) toast(done);
    return r;
  } catch (e) {
    console.warn(e); // shown to the user below; not a crash
    toast(e.message || String(e), 'error');
    return undefined;
  }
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

export const Field = ({ label, hint, children, class: cls }) => html`
  <label class="field ${cls || ''}"><span class="label">${label}</span>${children}${hint && html`<span class="hint">${hint}</span>`}</label>`;

export function AccountSelect({ value, onChange, filter, placeholder = 'Account', ...rest }) {
  const groups = Object.entries(TYPES).map(([type, t]) => [t.label, state.company.accounts
    .filter((a) => a.type === type && (!a.archived || a.id === value) && (!filter || filter(a)))
    .sort((a, b) => a.code.localeCompare(b.code))]).filter(([, list]) => list.length);
  return html`<select ...${rest} value=${value || ''} onChange=${(e) => onChange(e.target.value || null)}>
    <option value="">${placeholder}</option>
    ${groups.map(([label, list]) => html`<optgroup label=${label}>${list.map((a) => html`<option value=${a.id}>${a.code} ${a.name}</option>`)}</optgroup>`)}
  </select>`;
}

export function ContactSelect({ value, onChange, ...rest }) {
  const list = [...state.company.contacts].sort((a, b) => a.name.localeCompare(b.name));
  const pick = async (v, el) => {
    if (v !== '+') return onChange(v || null);
    const name = prompt('New contact name');
    if (!name?.trim()) { el.value = value || ''; return; } // cancelled: show the contact that is still chosen
    const id = uid();
    await update((c) => { c.contacts.push({ id, name: name.trim(), email: '', address: '' }); });
    onChange(id);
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

export function Modal({ title, onClose, wide, children }) {
  useEffect(() => {
    const on = (e) => e.key === 'Escape' && onClose();
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, []);
  return html`<div class="overlay" onMouseDown=${(e) => e.target === e.currentTarget && onClose()}>
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-label=${title}>
      <header><h2>${title}</h2><button class="icon" onClick=${onClose} aria-label="Close">×</button></header>
      <div class="modal-body">${children}</div>
    </div>
  </div>`;
}

export const Empty = ({ children }) => html`<div class="empty">${children}</div>`;

export const Page = ({ title, actions, children }) => html`
  <div class="page"><div class="page-head"><h1>${title}</h1><div class="actions">${actions}</div></div>${children}</div>`;

// Remove links from statement lines to a bank item that is being deleted.
export function unlinkBankItem(c, type, id) {
  for (const l of c.bankLines) if (l.matches) l.matches = l.matches.filter((m) => !(m.type === type && m.id === id));
}
