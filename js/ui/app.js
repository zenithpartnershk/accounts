import { html, render, useState, useEffect, useStore, useRoute, go, fmt, fmtDate, base, contactName, bankAccounts, act, ask, toast, Toasts, AskHost, Modal, Page, RowOpen } from './lib.js';
import { init, state, update, closeCompany, resolveConflict, connectDrive, pushNow, sendInvoiceEmail, canSendMail, today } from '../store/store.js';
import { balances, profitAndLoss, aged, fyStart } from '../core/reports.js';
import { InvoiceList, InvoiceEditor, InvoicePrint, RepeatingList, RepeatingEditor, Badge } from './invoices.js';
import { BankList, BankAccount } from './bank.js';
import { Contacts, Accounts, Journals, JournalEditor, ContactFormHost } from './lists.js';
import { ReportIndex, Report } from './reports.js';
import { Companies, Settings } from './companies.js';
import { HelpPanel } from './assistant.js';
import { RemindersDue } from './reminders.js';
import { Inbox } from './inbox.js';
import { ChartFrame, Columns, Line, Bars, INK } from './charts.js';
import { periodFor, cashByMonth, profitByMonth, bankTrend, cashExpected, agedReceivables, topCosts, topCustomers, incomeByAccount } from '../core/charts.js';

// Navigation in groups. A null heading means the items stand on their own.
const NAV_GROUPS = [
  [null, [['dashboard', 'Dashboard'], ['inbox', 'Uploads']]],
  ['Sales', [['sales', 'Invoices'], ['repeating', 'Repeating']]],
  ['Purchases', [['bills', 'Bills']]],
  ['Banking', [['bank', 'Bank']]],
  [null, [['contacts', 'Contacts'], ['reports', 'Reports']]],
  ['Accounting', [['accounts', 'Accounts'], ['journals', 'Journals']]],
  [null, [['settings', 'Settings']]],
];
const NAV = NAV_GROUPS.flatMap(([, items]) => items);
const PAGE_NAME = { ...Object.fromEntries(NAV), companies: 'Companies', menu: 'Menu' };
// The four places used most, for the bar along the bottom of a phone.
const PHONE_BAR = [['dashboard', 'Home'], ['sales', 'Invoices'], ['bills', 'Bills'], ['bank', 'Bank']];
const LIST_PAGES = ['sales', 'bills', 'repeating', 'contacts', 'accounts', 'journals'];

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
  const [mode, setMode] = useState(() => { try { return localStorage.getItem('chartPeriod') === 'fy' ? 'fy' : 'year'; } catch { return 'year'; } });
  const pickMode = (m) => { setMode(m); try { localStorage.setItem('chartPeriod', m); } catch { /* private window */ } };
  const period = periodFor(mode, now, c.settings.fyStartMonth);
  const span = mode === 'fy' ? 'this financial year' : 'last 12 months';
  const cash = cashByMonth(c, s.journals, period), profit = profitByMonth(c, s.journals, period), trend = bankTrend(c, s.journals, period);
  const expected = cashExpected(c, s.analysis, now), ageing = agedReceivables(c, s.analysis, now);
  const costRows = topCosts(c, s.journals, period), customers = topCustomers(c, s.journals, period), incomeBy = incomeByAccount(c, s.journals, period);
  const month = (m) => `${m.label} ${m.year}`;
  const hasData = s.journals.length > 0;
  // First steps for a new company. Each ticks itself off from the books; tax is optional.
  const steps = [
    [bankAccounts().length > 0, 'Add a bank account', '#/bank', 'So payments have somewhere to land'],
    [!!(c.settings.address || c.settings.logo), 'Add your address and logo', '#/settings', 'They print on every invoice'],
    [c.settings.taxRates.length > 0, 'Set tax rates', '#/settings', 'Only if you charge GST or VAT. Skip it otherwise'],
    [c.invoices.some((i) => i.kind === 'sale'), 'Raise your first invoice', '#/sales/new', 'Or upload a bill under Bills'],
    [!['off', 'signed-out'].includes(s.drive), 'Connect Google Drive', '#/settings', 'Keeps a copy of your books outside this browser'],
  ];
  const showStart = !c.settings.startHidden && steps.some(([done], i) => !done && i !== 2);
  const none = (list, ...keys) => list.every((r) => keys.every((k) => !r[k]));
  // Send every held invoice that can be sent; say which ones could not.
  const sendHeld = async () => (await ask({ title: `Email ${s.mailHeld.length} invoice${s.mailHeld.length === 1 ? '' : 's'} now?`, body: 'Each goes from your Gmail to its contact.', yes: 'Send' })) && act(async () => {
    const failed = [];
    let sent = 0;
    for (const d of [...s.mailHeld]) {
      try { await sendInvoiceEmail(d.inv.id); sent++; } catch (e) { failed.push(`${d.inv.number || contactName(d.inv.contactId)}: ${e.message}`); }
    }
    if (failed.length) throw new Error(`${sent} sent. Not sent: ${failed.join(' ')}`);
    toast(`${sent} sent`);
  });

  return html`<${Page} title=${c.name}>
    ${s.mailHeld.length > 0 && html`<div class="banner">
      <span>${s.mailHeld.length} invoice${s.mailHeld.length === 1 ? ' is' : 's are'} waiting to be emailed
        (${s.mailHeld.slice(0, 4).map((d) => d.inv.number).join(', ')}${s.mailHeld.length > 4 ? '…' : ''}). Held because ${canSendMail() ? 'they are over a week old or the contact has no email address' : 'email is not connected'}.</span>
      ${canSendMail() ? html`<button class="primary" onClick=${sendHeld}>Send now</button>` : html`<button onClick=${() => go('settings')}>Email settings</button>`}</div>`}
    <${RemindersDue} />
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
    ${showStart && html`<section class="start" aria-label="Getting started">
      <div class="card-head"><h3>Getting started</h3><button onClick=${() => act(() => update((co) => { co.settings.startHidden = true; }))}>Hide this list</button></div>
      <ol>${steps.map(([done, label, href, note]) => html`<li class=${done ? 'done' : ''} key=${label}>
        <span class="tick" aria-hidden="true">${done ? '■' : '□'}</span><a href=${href}>${label}</a>
        <span class="muted">${done ? 'Done' : note}</span></li>`)}</ol>
    </section>`}
    <div class="card"><div class="card-head"><h3>Bank accounts</h3><a href="#/bank">Open bank</a></div>
      ${bankAccounts().length ? html`<table class="grid click"><tbody>${bankAccounts().map((b) => {
        const cur = b.currency || B, todo = c.bankLines.filter((l) => l.bankAccountId === b.id && !l.matches?.length).length;
        return html`<tr key=${b.id} onClick=${() => go(`bank/${b.id}`)}><td><${RowOpen} href=${`#/bank/${b.id}`}>${b.name}<//></td><td>${todo ? html`<span class="badge open">${todo} to reconcile</span>` : ''}</td>
          <td class="num">${fmt(bal.get(b.id)?.f || 0, cur)} <small>${cur}</small></td></tr>`;
      })}</tbody></table>` : html`<p class="muted">No bank accounts yet. <a href="#/bank">Add one</a>.</p>`}
    </div>
    ${overdue.length > 0 && html`<div class="card"><div class="card-head"><h3>Overdue invoices</h3></div>
      <table class="grid click"><tbody>${overdue.slice(0, 8).map((d) => html`<tr key=${d.inv.id} onClick=${() => go(`sales/${d.inv.id}`)}>
        <td><${RowOpen} href=${`#/sales/${d.inv.id}`}>${d.inv.number || '(no number)'}<//></td><td>${contactName(d.inv.contactId)}</td><td>Due ${fmtDate(d.inv.dueDate)}</td>
        <td class="num">${fmt(d.outstanding, d.inv.currency)} <small>${d.inv.currency}</small></td><td><${Badge} d=${d} /></td></tr>`)}</tbody></table></div>`}
    ${hasData && html`
    <div class="toolbar"><div class="tabs" role="group" aria-label="Chart period">
      <button class=${mode === 'year' ? 'on' : ''} aria-pressed=${mode === 'year'} onClick=${() => pickMode('year')}>Last 12 months</button>
      <button class=${mode === 'fy' ? 'on' : ''} aria-pressed=${mode === 'fy'} onClick=${() => pickMode('fy')}>This financial year</button></div>
      <span class="muted">Amounts in ${B}</span></div>
    <div class="charts">
      <${ChartFrame} title="Money in and out" href="#/bank" note=${`By month, ${span}. Transfers between your accounts left out.`} empty=${none(cash, 'in', 'out')}
        legend=${[{ name: 'Money in', color: INK.in }, { name: 'Money out', color: INK.out }]}
        table=${{ head: ['Month', 'Money in', 'Money out'], rows: cash.map((m) => [month(m), m.in, m.out]) }}>
        <${Columns} groups=${cash} series=${[{ key: 'in', name: 'Money in', color: INK.in }, { key: 'out', name: 'Money out', color: INK.out }]} unitNote="Money in and out by month" /><//>
      <${ChartFrame} title="Profit by month" href="#/reports/pnl" note=${`Income less costs, ${span}.`} empty=${none(profit, 'value')}
        legend=${profit.some((m) => m.value < 0) ? [{ name: 'Profit', color: INK.in }, { name: 'Loss', color: INK.loss }] : null}
        table=${{ head: ['Month', 'Profit'], rows: profit.map((m) => [month(m), m.value]) }}>
        <${Columns} groups=${profit} series=${[{ key: 'value', name: 'Profit', color: INK.in }]} negColor=${INK.loss} unitNote="Profit by month" /><//>
      <${ChartFrame} title="Bank balance" href="#/reports/balance" note=${`All bank accounts at each month end, ${span}.`} empty=${none(trend, 'value')}
        table=${{ head: ['Month end', 'Balance'], rows: trend.map((m) => [month(m), m.value]) }}>
        <${Line} points=${trend} name="Bank balance" /><//>
      <${ChartFrame} title="Cash expected" href="#/reports/receivables" note="Due in and out by week, from today, by due date." empty=${none(expected.buckets, 'in', 'out')}
        legend=${[{ name: 'Due in', color: INK.in }, { name: 'Due out', color: INK.out }]}
        table=${{ head: ['Week starting', 'Due in', 'Due out'], rows: [...expected.buckets.map((b) => [b.label, b.in, b.out]), ['Later', expected.later.in, expected.later.out]] }}>
        <${Columns} groups=${expected.buckets} series=${[{ key: 'in', name: 'Due in', color: INK.in }, { key: 'out', name: 'Due out', color: INK.out }]} unitNote="Cash expected by week" labelWidth=${52} /><//>
      <${ChartFrame} title="Who owes you, by age" href="#/reports/receivables" note="As at today." empty=${none(ageing.rows, 'value')}
        table=${{ head: ['Age', 'Owed'], rows: ageing.rows.map((r) => [r.label, r.value]) }}><${Bars} rows=${ageing.rows} /><//>
      <${ChartFrame} title="Top costs" href="#/reports/pnl" note=${`Largest expense accounts, ${span}.`} empty=${!costRows.rows.length}
        table=${{ head: ['Account', 'Cost'], rows: costRows.rows.map((r) => [r.label, r.value]) }}><${Bars} rows=${costRows.rows} /><//>
      <${ChartFrame} title="Top customers" href="#/sales" note=${`Income by customer, credit notes taken off, ${span}.`} empty=${!customers.rows.length}
        table=${{ head: ['Customer', 'Income'], rows: customers.rows.map((r) => [r.label, r.value]) }}><${Bars} rows=${customers.rows} /><//>
      <${ChartFrame} title="Income by account" href="#/reports/pnl" note=${`Where income came from, ${span}.`} empty=${!incomeBy.rows.length}
        table=${{ head: ['Account', 'Income'], rows: incomeBy.rows.map((r) => [r.label, r.value]) }}><${Bars} rows=${incomeBy.rows} /><//>
    </div>`}
  <//>`;
}

function Screen({ route }) {
  const [a, b, c] = route;
  switch (a) {
    case 'dashboard': return html`<${Dashboard} />`;
    case 'inbox': return html`<${Inbox} />`;
    case 'sales': case 'bills': {
      const kind = a === 'sales' ? 'sale' : 'bill';
      if (!b) return html`<${InvoiceList} key=${kind} kind=${kind} />`;
      if (c === 'print') return html`<${InvoicePrint} kind=${kind} id=${b} />`;
      return html`<${InvoiceEditor} key=${kind + ':' + b} kind=${kind} id=${b} />`; // keyed by kind too: New invoice and New bill must never share a form
    }
    case 'repeating': return b ? html`<${RepeatingEditor} key=${b} id=${b} />` : html`<${RepeatingList} />`;
    case 'bank': return b ? html`<${BankAccount} key=${b} id=${b} tab=${c} />` : html`<${BankList} />`;
    case 'contacts': return html`<${Contacts} />`;
    case 'accounts': return html`<${Accounts} />`;
    case 'journals': return b ? html`<${JournalEditor} key=${b} id=${b} />` : html`<${Journals} />`;
    case 'reports': return b ? html`<${Report} key=${b} name=${b} />` : html`<${ReportIndex} />`;
    case 'settings': return html`<${Settings} key=${state.company.id} />`;
    case 'companies': return html`<${Companies} />`;
    case 'menu': return html`<${Page} title="Menu"><div class="menu-page">${NAV_GROUPS.map(([head, items]) => html`<div key=${head || items[0][0]}>
      ${head && html`<h3>${head}</h3>`}${items.map(([k, label]) => html`<a href=${`#/${k}`} key=${k}>${label}</a>`)}</div>`)}</div><//>`;
    default: return html`<${Page} title="Not found"><p><a href="#/dashboard">Go to the dashboard</a></p><//>`;
  }
}

function App() {
  const s = useStore();
  const route = useRoute();
  const [helpOpen, setHelpOpen] = useState(false);
  const [chat, setChat] = useState([]);
  const [helpBusy, setHelpBusy] = useState(false);
  // A conversation belongs to one company: never carry it, or its answers, into another.
  useEffect(() => { setChat([]); }, [s.company?.id]);
  // The browser tab says where you are.
  useEffect(() => { document.title = [PAGE_NAME[route[0]], s.company?.name, 'Zenith Accounts'].filter(Boolean).join(' · '); }, [route[0], s.company?.name]);
  // Shortcuts: Ctrl or Cmd+S saves the open form; "/" jumps to search; "n" starts a new item on a list page.
  useEffect(() => {
    const on = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      const dialog = [...document.querySelectorAll('.overlay')].pop();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        const btn = dialog ? dialog.querySelector('.modal-foot button.primary') : document.querySelector('.page-head [data-save]') || document.querySelector('.page-head button.primary');
        if (btn) { e.preventDefault(); document.activeElement?.blur?.(); btn.click(); }
        return;
      }
      if (typing || dialog || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') { const box = document.querySelector('main input[type=search]'); if (box) { e.preventDefault(); box.focus(); } }
      if (e.key === 'n' && LIST_PAGES.includes(route[0]) && !route[1]) { const btn = document.querySelector('.page-head button.primary'); if (btn) { e.preventDefault(); btn.click(); } }
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, [route[0], route[1]]);
  if (!s.ready) return html`<div class="loading">Loading…</div>`;
  if (!s.company) return html`<div class="solo"><header class="solo-head"><span class="brand">Zenith Accounts</span><${DriveStatus} /></header><${Companies} /><${AskHost} /><${Toasts} /></div>`;
  return html`<div class="shell ${helpOpen ? 'with-help' : ''}">
    <nav class="side no-print">
      <div class="brand">Zenith Accounts</div>
      <button class="company" onClick=${async () => { await closeCompany(); go('companies'); }} title="Switch company">${s.company.name}<small>Switch company</small></button>
      <div class="nav" aria-label="Sections">${NAV_GROUPS.map(([head, items]) => html`<div class="nav-group" key=${head || items[0][0]}>
        ${head && html`<span class="nav-head">${head}</span>`}
        ${items.map(([k, label]) => html`<a href=${`#/${k}`} class=${route[0] === k ? 'on' : ''} aria-current=${route[0] === k ? 'page' : undefined} key=${k}>${label}${k === 'dashboard' && s.reminders.length > 0 && html`<span class="nav-count" title="Reminders due">${s.reminders.length}</span>`}${k === 'inbox' && s.company.inbox?.length > 0 && html`<span class="nav-count" title="Uploads waiting for approval">${s.company.inbox.length}</span>`}</a>`)}</div>`)}</div>
      <button class="help-open ${helpOpen ? 'on' : ''}" onClick=${() => setHelpOpen(!helpOpen)} aria-expanded=${helpOpen}>Ask for help</button>
      <${DriveStatus} />
    </nav>
    <main><${Screen} route=${route} /></main>
    <nav class="phone-bar no-print" aria-label="Main">
      ${PHONE_BAR.map(([k, label]) => html`<a href=${`#/${k}`} class=${route[0] === k ? 'on' : ''} aria-current=${route[0] === k ? 'page' : undefined} key=${k}>${label}</a>`)}
      <a href="#/menu" class=${!PHONE_BAR.some(([k]) => k === route[0]) ? 'on' : ''}>More</a>
    </nav>
    ${helpOpen && html`<${HelpPanel} key=${s.company.id} route=${route} chat=${chat} setChat=${setChat} busy=${helpBusy} setBusy=${setHelpBusy} onClose=${() => setHelpOpen(false)} />`}
    ${s.conflict && html`<${Modal} title="Two different copies" onClose=${() => {}}>
      <p>The copy in Google Drive was changed somewhere else (last saved ${fmtDate((s.conflict.remote.modifiedTime || '').slice(0, 10))}), and this device also has changes that were not uploaded.</p>
      <p>Pick the one to keep. The other is replaced. Drive keeps older versions of the file for a while, and a daily copy sits in Zenith Accounts/backups.</p>
      <div class="modal-foot"><button onClick=${() => resolveConflict('remote')}>Use the Drive copy</button><button class="primary" onClick=${() => resolveConflict('local')}>Keep this device's copy</button></div>
    <//>`}
    <${ContactFormHost} />
    <${AskHost} />
    <${Toasts} />
  </div>`;
}

render(html`<${App} />`, document.getElementById('app'));
init().catch((e) => { document.getElementById('app').textContent = `Could not start: ${e.message}`; });
