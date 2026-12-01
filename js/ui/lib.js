import { html, render, useState, useEffect, useMemo, useRef } from '../../vendor/preact-htm.js';
import { state, subscribe, update } from '../store/store.js';
import { formatAmount, toPlain, parseAmount } from '../core/money.js';
import { TYPES } from '../core/accounts.js';
import { uid } from '../store/schema.js';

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
    console.error(e);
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
  const pick = async (v) => {
    if (v !== '+') return onChange(v || null);
    const name = prompt('New contact name');
    if (!name?.trim()) return;
    const id = uid();
    await update((c) => { c.contacts.push({ id, name: name.trim(), email: '', address: '' }); });
    onChange(id);
  };
  return html`<select ...${rest} value=${value || ''} onChange=${(e) => pick(e.target.value)}>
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
