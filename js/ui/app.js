import { html, render, useState, useStore, useRoute, go, fmt, fmtDate, base, contactName, bankAccounts, act, Toasts, Modal, Page } from './lib.js';
import { init, state, closeCompany, resolveConflict, connectDrive, pushNow, sendInvoiceEmail, canSendMail, today } from '../store/store.js';
import { balances, profitAndLoss, aged, fyStart } from '../core/reports.js';
import { InvoiceList, InvoiceEditor, InvoicePrint, RepeatingList, RepeatingEditor, Badge } from './invoices.js';
import { BankList, BankAccount } from './bank.js';
import { Contacts, Accounts, Journals, JournalEditor } from './lists.js';
import { ReportIndex, Report } from './reports.js';
import { Companies, Settings } from './companies.js';
import { HelpPanel } from './assistant.js';

const NAV = [
  ['dashboard', 'Dashboard'], ['sales', 'Invoices'], ['bills', 'Bills'], ['repeating', 'Repeating'], ['bank', 'Bank'],
  ['contacts', 'Contacts'], ['reports', 'Reports'], ['accounts', 'Accounts'], ['journals', 'Journals'], ['settings', 'Settings'],
];

const DRIVE_TEXT = { off: 'Saved on this device only', 'signed-out': 'Drive not connected', idle: 'Drive connected', saving: 'Saving to Drive…', saved: 'Saved to Drive', error: 'Drive error', conflict: 'Drive copy differs' };

function DriveStatus() {
  const s = useStore();
  const click = () => {
    if (s.drive === 'signed-out') act(() => connectDrive());
    else if (s.drive === 'error') pushNow();
    else if (s.drive === 'off') go('settings');
  };
  return html`<button class="drive ${s.drive}" onClick=${click} title=${s.driveMessage || ''}>
    <span class="dot" />${DRIVE_TEXT[s.drive]}${s.drive === 'signed-out' ? ': connect' : s.drive === 'error' ? ': retry' : ''}</button>`;
}

function Dashboard() {
  const s = useStore();
  const c = s.company, B = base(), now = today();
  const bal = balances(s.journals);
  const ar = aged(c, s.analysis, 'sale', now), ap = aged(c, s.analysis, 'bill', now);
  const pl = profitAndLoss(c, s.journals, fyStart(now, c.settings.fyStartMonth), now);
  const overdue = [...s.analysis.docs.values()].filter((d) => d.inv.kind === 'sale' && !d.inv.credit && (d.state === 'open' || d.state === 'part') && d.inv.dueDate < now)
    .sort((a, b) => (a.inv.dueDate < b.inv.dueDate ? -1 : 1));
  const income = pl.revenue.total + pl.other.total, costs = pl.direct.total + pl.expense.total;
  const toReconcile = c.bankLines.filter((l) => !l.matches?.length).length;
  const sendHeld = () => confirm(`Email ${s.mailHeld.length} invoice(s) now?`) && act(async () => { for (const d of [...s.mailHeld]) await sendInvoiceEmail(d.inv.id); }, 'Sent');

  return html`<${Page} title=${c.name}>
    ${s.mailHeld.length > 0 && html`<div class="banner">
      <span>${s.mailHeld.length} invoice${s.mailHeld.length === 1 ? ' is' : 's are'} waiting to be emailed
        (${s.mailHeld.slice(0, 4).map((d) => d.inv.number).join(', ')}${s.mailHeld.length > 4 ? '…' : ''}). Held because ${canSendMail() ? 'they are over a week old or the contact has no email address' : 'email is not connected'}.</span>
      ${canSendMail() ? html`<button class="primary" onClick=${sendHeld}>Send now</button>` : html`<button onClick=${() => go('settings')}>Email settings</button>`}</div>`}
    <div class="tiles">
      <a class="tile" href="#/sales"><div class="tile-name">Owed to you</div><div class="tile-figure">${fmt(ar.total, B)} <small>${B}</small></div>
        <div class=${ar.total - ar.buckets[0] > 0 ? 'tile-todo' : 'muted'}>${fmt(ar.total - ar.buckets[0], B)} overdue</div></a>
      <a class="tile" href="#/bills"><div class="tile-name">You owe</div><div class="tile-figure">${fmt(ap.total, B)} <small>${B}</small></div>
        <div class=${ap.total - ap.buckets[0] > 0 ? 'tile-todo' : 'muted'}>${fmt(ap.total - ap.buckets[0], B)} overdue</div></a>
      <a class="tile" href="#/reports/pnl"><div class="tile-name">Profit this financial year</div><div class="tile-figure">${fmt(pl.netProfit, B)} <small>${B}</small></div>
        <div class="muted">Income ${fmt(income, B)} · Costs ${fmt(costs, B)}</div></a>
      <a class="tile" href="#/bank"><div class="tile-name">Bank lines to reconcile</div><div class="tile-figure">${toReconcile}</div>
        <div class="muted">${toReconcile ? 'Match them to keep the books right' : 'All matched'}</div></a>
    </div>
    <div class="card"><div class="card-head"><h3>Bank accounts</h3><a href="#/bank">Open bank</a></div>
      ${bankAccounts().length ? html`<table class="grid click"><tbody>${bankAccounts().map((b) => {
        const cur = b.currency || B, todo = c.bankLines.filter((l) => l.bankAccountId === b.id && !l.matches?.length).length;
        return html`<tr key=${b.id} onClick=${() => go(`bank/${b.id}`)}><td>${b.name}</td><td>${todo ? html`<span class="badge open">${todo} to reconcile</span>` : ''}</td>
          <td class="num">${fmt(bal.get(b.id)?.f || 0, cur)} <small>${cur}</small></td></tr>`;
      })}</tbody></table>` : html`<p class="muted">No bank accounts yet. <a href="#/bank">Add one</a>.</p>`}
    </div>
    ${overdue.length > 0 && html`<div class="card"><div class="card-head"><h3>Overdue invoices</h3></div>
      <table class="grid click"><tbody>${overdue.slice(0, 8).map((d) => html`<tr key=${d.inv.id} onClick=${() => go(`sales/${d.inv.id}`)}>
        <td>${d.inv.number}</td><td>${contactName(d.inv.contactId)}</td><td>Due ${fmtDate(d.inv.dueDate)}</td>
        <td class="num">${fmt(d.outstanding, d.inv.currency)} <small>${d.inv.currency}</small></td><td><${Badge} d=${d} /></td></tr>`)}</tbody></table></div>`}
  <//>`;
}

function Screen({ route }) {
  const [a, b, c] = route;
  switch (a) {
    case 'dashboard': return html`<${Dashboard} />`;
    case 'sales': case 'bills': {
      const kind = a === 'sales' ? 'sale' : 'bill';
      if (!b) return html`<${InvoiceList} key=${kind} kind=${kind} />`;
      if (c === 'print') return html`<${InvoicePrint} kind=${kind} id=${b} />`;
      return html`<${InvoiceEditor} key=${b} kind=${kind} id=${b} />`;
    }
    case 'repeating': return b ? html`<${RepeatingEditor} key=${b} id=${b} />` : html`<${RepeatingList} />`;
    case 'bank': return b ? html`<${BankAccount} key=${b} id=${b} tab=${c} />` : html`<${BankList} />`;
    case 'contacts': return html`<${Contacts} />`;
    case 'accounts': return html`<${Accounts} />`;
    case 'journals': return b ? html`<${JournalEditor} key=${b} id=${b} />` : html`<${Journals} />`;
    case 'reports': return b ? html`<${Report} key=${b} name=${b} />` : html`<${ReportIndex} />`;
    case 'settings': return html`<${Settings} key=${state.company.id} />`;
    case 'companies': return html`<${Companies} />`;
    default: return html`<${Page} title="Not found"><p><a href="#/dashboard">Go to the dashboard</a></p><//>`;
  }
}

function App() {
  const s = useStore();
  const route = useRoute();
  const [helpOpen, setHelpOpen] = useState(false);
  const [chat, setChat] = useState([]);
  if (!s.ready) return html`<div class="loading">Loading…</div>`;
  if (!s.company) return html`<div class="solo"><header class="solo-head"><span class="brand">Zenith Accounts</span><${DriveStatus} /></header><${Companies} /><${Toasts} /></div>`;
  return html`<div class="shell ${helpOpen ? 'with-help' : ''}">
    <nav class="side no-print">
      <div class="brand">Zenith Accounts</div>
      <button class="company" onClick=${() => { closeCompany(); go('companies'); }} title="Switch company">${s.company.name}<small>Switch company</small></button>
      <div class="nav">${NAV.map(([k, label]) => html`<a href=${`#/${k}`} class=${route[0] === k ? 'on' : ''}>${label}</a>`)}</div>
      <button class="help-open ${helpOpen ? 'on' : ''}" onClick=${() => setHelpOpen(!helpOpen)} aria-expanded=${helpOpen}>Ask for help</button>
      <${DriveStatus} />
    </nav>
    <main><${Screen} route=${route} /></main>
    ${helpOpen && html`<${HelpPanel} route=${route} chat=${chat} setChat=${setChat} onClose=${() => setHelpOpen(false)} />`}
    ${s.conflict && html`<${Modal} title="Two different copies" onClose=${() => {}}>
      <p>The copy in Google Drive was changed somewhere else (last saved ${fmtDate((s.conflict.remote.modifiedTime || '').slice(0, 10))}), and this device also has changes that were not uploaded.</p>
      <p>Pick the one to keep. The other is replaced. Drive keeps older versions of the file for a while, and a daily copy sits in Zenith Accounts/backups.</p>
      <div class="modal-foot"><button onClick=${() => resolveConflict('remote')}>Use the Drive copy</button><button class="primary" onClick=${() => resolveConflict('local')}>Keep this device's copy</button></div>
    <//>`}
    <${Toasts} />
  </div>`;
}

render(html`<${App} />`, document.getElementById('app'));
init().catch((e) => { document.getElementById('app').textContent = `Could not start: ${e.message}`; });
