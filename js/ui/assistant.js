import { html, useState, useRef, useEffect, go } from './lib.js';
import { askHelper } from '../store/assistant.js';
import { claudeKey } from '../store/billreader.js';

const STARTERS = [
  'How do I set up a monthly retainer invoice?',
  'How do I reconcile my bank statement?',
  'How do I record a bill paid in another currency?',
  'What does the lock date do?',
];
const SCREENS = { dashboard: 'Dashboard', sales: 'Invoices', bills: 'Bills', repeating: 'Repeating invoices', bank: 'Bank', contacts: 'Contacts',
  reports: 'Reports', accounts: 'Chart of accounts', journals: 'Manual journals', settings: 'Settings', companies: 'Companies' };

// Docked help panel. The conversation lives in the parent so it survives page changes.
export function HelpPanel({ route, chat, setChat, onClose }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  const box = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [chat]);
  useEffect(() => { box.current?.focus(); }, []);
  const hasKey = !!claudeKey();

  const ask = async (q) => {
    const question = q.trim();
    if (!question || busy) return;
    const history = [...chat.filter((m) => !m.error), { role: 'user', text: question }];
    setChat([...history, { role: 'assistant', text: '', pending: true }]);
    setText('');
    setBusy(true);
    try {
      const answer = await askHelper(history, SCREENS[route[0]], (soFar) => setChat([...history, { role: 'assistant', text: soFar, pending: true }]));
      setChat([...history, { role: 'assistant', text: answer }]);
    } catch (e) {
      setChat([...history, { role: 'assistant', text: e.message || 'Something went wrong.', error: true }]);
    } finally {
      setBusy(false);
    }
  };

  return html`<aside class="help no-print" aria-label="Help">
    <header><h2>Help</h2><div class="actions">
      ${chat.length > 0 && html`<button onClick=${() => setChat([])} disabled=${busy}>Clear</button>`}
      <button class="icon" onClick=${onClose} aria-label="Close help">×</button></div></header>
    <div class="help-log" aria-live="polite">
      ${!hasKey && html`<p>The helper answers questions about using this app. It needs an Anthropic API key, the same one used for reading bills.</p>
        <p><button class="primary" onClick=${() => go('settings')}>Add a key in Settings</button></p>`}
      ${hasKey && chat.length === 0 && html`<p class="muted">Ask how to do something in the app. Try one of these:</p>
        <div class="starters">${STARTERS.map((s) => html`<button key=${s} onClick=${() => ask(s)}>${s}</button>`)}</div>`}
      ${chat.map((m, i) => html`<div key=${i} class="msg ${m.role} ${m.error ? 'error' : ''}">
        <div class="who">${m.role === 'user' ? 'You' : 'Helper'}</div>
        <div class="said">${m.text || (m.pending ? 'Thinking…' : '')}</div></div>`)}
      <div ref=${end} />
    </div>
    ${hasKey && html`<form class="help-ask" onSubmit=${(e) => { e.preventDefault(); ask(text); }}>
      <textarea ref=${box} rows="2" value=${text} placeholder="Ask a question" aria-label="Your question" onInput=${(e) => setText(e.target.value)}
        onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(text); } }} />
      <button class="primary" type="submit" disabled=${busy || !text.trim()}>${busy ? 'Answering…' : 'Ask'}</button>
      <p class="hint">Only your question and the app's guide are sent to Anthropic. Your books are not. It cannot see or change your data.</p>
    </form>`}
  </aside>`;
}
