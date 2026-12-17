import { html, useState, useRef, useEffect, go } from './lib.js';
import { askHelper, booksAccess, setBooksAccess, helperImage } from '../store/assistant.js';
import { MAX_HELPER_IMAGES } from '../core/helpertools.js';
import { claudeKey } from '../store/billreader.js';
import { state, today } from '../store/store.js';

const HOW_TO = [
  'How do I set up a monthly retainer invoice?',
  'How do I reconcile my bank statement?',
  'How do I record a bill paid in another currency?',
  'What does the lock date do?',
];
const WITH_BOOKS = [
  'Check my books for mistakes.',
  'Who is late paying me, and what should I do about it?',
  'What should I tidy up before I close the year?',
  'How do I set up a monthly retainer invoice?',
];
const SCREENS = { dashboard: 'Dashboard', sales: 'Invoices', bills: 'Bills', repeating: 'Repeating invoices', bank: 'Bank', contacts: 'Contacts',
  reports: 'Reports', accounts: 'Chart of accounts', journals: 'Manual journals', settings: 'Settings', companies: 'Companies' };

// Docked help panel. The conversation lives in the parent so it survives page changes.
// `busy` is held by the parent with the chat, so closing and reopening the panel mid-answer cannot start a second question.
export function HelpPanel({ route, chat, setChat, busy, setBusy, onClose }) {
  const company = state.company;
  const [text, setText] = useState('');
  const [stage, setStage] = useState('');
  const [pics, setPics] = useState([]);       // pictures waiting to go with the next question
  const [picNote, setPicNote] = useState(''); // why a picture was not added
  const [over, setOver] = useState(false);    // a file is being dragged over the panel
  const [access, setAccess] = useState(() => booksAccess(company.id));
  const end = useRef(null);
  const box = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [chat, stage]);
  useEffect(() => { box.current?.focus(); }, []);
  const hasKey = !!claudeKey();
  const canRead = access === 'yes';
  const choose = (allow) => { setBooksAccess(company.id, allow); setAccess(allow ? 'yes' : 'no'); };

  // Add photos or screenshots: from the Attach button, pasted, or dropped on the panel.
  const addPics = async (files) => {
    const list = [...files];
    if (!list.length) return;
    setPicNote('');
    const room = MAX_HELPER_IMAGES - pics.length;
    const made = [], notes = [];
    if (list.length > room) notes.push(`Up to ${MAX_HELPER_IMAGES} pictures go with one question.`);
    for (const f of list.slice(0, Math.max(0, room))) {
      try { made.push(await helperImage(f)); } catch (e) { notes.push(e.message); }
    }
    if (made.length) setPics((p) => [...p, ...made].slice(0, MAX_HELPER_IMAGES));
    setPicNote(notes.join(' '));
    box.current?.focus();
  };
  const pasted = (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); addPics(files); }
  };

  const ask = async (q) => {
    const question = q.trim();
    if ((!question && !pics.length) || busy) return;
    const images = pics;
    const history = [...chat.filter((m) => !m.error && !m.pending && (m.text || m.images?.length)), { role: 'user', text: question, ...(images.length ? { images } : {}) }];
    setPics([]);
    setPicNote('');
    setChat([...history, { role: 'assistant', text: '', pending: true }]);
    setText('');
    setBusy(true);
    setStage('');
    try {
      const answer = await askHelper(history, {
        screen: SCREENS[route[0]],
        // Read the books fresh at each look, and only from the company this panel was opened on.
        books: canRead ? () => ({ company: state.company, analysis: state.analysis, journals: state.journals, today: today() }) : null,
        onText: (soFar) => { setStage(''); setChat([...history, { role: 'assistant', text: soFar, pending: true }]); },
        onStage: setStage,
      });
      setChat([...history, { role: 'assistant', text: answer }]);
    } catch (e) {
      setChat([...history, { role: 'assistant', text: e.message || 'Something went wrong.', error: true }]);
    } finally {
      setBusy(false);
      setStage('');
    }
  };

  return html`<aside class="help no-print ${over ? 'drop' : ''}" aria-label="Help"
      onDragOver=${(e) => { if (hasKey && [...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); setOver(true); } }}
      onDragLeave=${() => setOver(false)}
      onDrop=${(e) => { if (!hasKey) return; e.preventDefault(); setOver(false); addPics(e.dataTransfer.files); }}>
    <header><h2>Help</h2><div class="actions">
      ${chat.length > 0 && html`<button onClick=${() => setChat([])} disabled=${busy}>Clear</button>`}
      <button class="icon" onClick=${onClose} aria-label="Close help">×</button></div></header>
    <div class="help-log" aria-live="polite">
      ${!hasKey && html`<p>The helper answers questions about using this app and, if you let it, about your books. It needs an Anthropic API key, the same one used for reading bills.</p>
        <p><button class="primary" onClick=${() => go('settings')}>Add a key in Settings</button></p>`}
      ${hasKey && access === null && html`<div class="consent">
        <p><strong>Let the helper read ${company.name}'s books?</strong></p>
        <p>If yes, it can look at your settings, accounts, invoices, bills, bank lines and reports to tell you where something looks wrong and how to keep the books properly. Whatever it looks at is sent to Anthropic. It can only read; it cannot change anything.</p>
        <p>If no, it only answers how-to questions and nothing from your books is sent.</p>
        <div class="actions"><button class="primary" onClick=${() => choose(true)}>Yes, let it read</button><button onClick=${() => choose(false)}>No, how-to only</button></div>
      </div>`}
      ${hasKey && chat.length === 0 && html`<p class="muted">${canRead ? 'Ask about your books or how to do something. Try one of these:' : 'Ask how to do something in the app. Try one of these:'}</p>
        <div class="starters">${(canRead ? WITH_BOOKS : HOW_TO).map((s) => html`<button key=${s} onClick=${() => ask(s)}>${s}</button>`)}</div>`}
      ${chat.map((m, i) => html`<div key=${i} class="msg ${m.role} ${m.error ? 'error' : ''}">
        <div class="who">${m.role === 'user' ? 'You' : 'Helper'}</div>
        ${m.images?.length > 0 && html`<div class="pics">${m.images.map((p, k) => html`<img key=${k} src=${p.url} alt=${`Attached picture: ${p.name}`} />`)}</div>`}
        ${(m.text || m.pending || !m.images?.length) && html`<div class="said">${m.text || (m.pending ? stage || 'Thinking…' : '')}</div>`}
        ${m.pending && m.text && stage && html`<div class="stage">${stage}</div>`}</div>`)}
      <div ref=${end} />
    </div>
    ${hasKey && html`<form class="help-ask" onSubmit=${(e) => { e.preventDefault(); ask(text); }}>
      ${pics.length > 0 && html`<div class="pics waiting" aria-label="Pictures to send">${pics.map((p, k) => html`<span class="pic" key=${k}>
        <img src=${p.url} alt=${p.name} /><button type="button" class="icon" aria-label=${`Remove ${p.name}`} onClick=${() => setPics(pics.filter((_, j) => j !== k))}>×</button></span>`)}</div>`}
      ${picNote && html`<p class="hint alert-text" role="alert">${picNote}</p>`}
      <textarea ref=${box} rows="2" value=${text} placeholder="Ask a question, or paste a screenshot" aria-label="Your question" onInput=${(e) => setText(e.target.value)} onPaste=${pasted}
        onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(text); } }} />
      <div class="help-send">
        <button class="primary" type="submit" disabled=${busy || (!text.trim() && !pics.length)}>${busy ? 'Answering…' : 'Ask'}</button>
        <label class="button ${busy || pics.length >= MAX_HELPER_IMAGES ? 'disabled' : ''}">Attach picture<input type="file" hidden multiple accept="image/*" disabled=${busy || pics.length >= MAX_HELPER_IMAGES}
          onChange=${(e) => { const f = [...e.target.files]; e.target.value = ''; addPics(f); }} /></label>
      </div>
      ${pics.length > 0 && html`<p class="hint">Pictures you attach are sent to Anthropic with your question. Leave out anything you would not want to share.</p>`}
      ${access !== null && html`<p class="hint">${canRead
        ? html`Books access is on: what the helper looks at in ${company.name} is sent to Anthropic. It cannot change anything. <button type="button" class="link" disabled=${busy} onClick=${() => choose(false)}>Turn off</button>`
        : html`Books access is off: only your question and the app's guide are sent to Anthropic. <button type="button" class="link" disabled=${busy} onClick=${() => choose(true)}>Let it read my books</button>`}</p>`}
      <p class="hint">It can be wrong. Check anything important, and ask your accountant about tax.</p>
    </form>`}
  </aside>`;
}
