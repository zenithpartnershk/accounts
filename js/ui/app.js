import { html, render, useState, useEffect, useStore, useRoute, go, fmt, fmtDate, base, contactName, bankAccounts, act, toast, Toasts, Modal, Page } from './lib.js';
import { init, state, closeCompany, resolveConflict, connectDrive, pushNow, sendInvoiceEmail, canSendMail, today } from '../store/store.js';
import { balances, profitAndLoss, aged, fyStart } from '../core/reports.js';
import { InvoiceList, InvoiceEditor, InvoicePrint, RepeatingList, RepeatingEditor, Badge } from './invoices.js';
import { BankList, BankAccount } from './bank.js';
import { Contacts, Accounts, Journals, JournalEditor } from './lists.js';
import { ReportIndex, Report } from './reports.js';
import { Companies, Settings } from './companies.js';
import { HelpPanel } from './assistant.js';
import { ChartFrame, Columns, Line, Bars, INK } from './charts.js';
import { periodFor, cashByMonth, profitByMonth, bankTrend, cashExpected, agedReceivables, topCosts, topCustomers, incomeByAccount } from '../core/charts.js';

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
  const [mode, setMode] = useState(() => { try { return localStorage.getItem('chartPeriod') === 'fy' ? 'fy' : 'year'; } catch { return 'year'; } });
  const pickMode = (m) => { setMode(m); try { localStorage.setItem('chartPeriod', m); } catch { /* private window */ } };
  const period = periodFor(mode, now, c.settings.fyStartMonth);
  const span = mode === 'fy' ? 'this financial year' : 'last 12 months';
  const cash = cashByMonth(c, s.journals, period), profit = profitByMonth(c, s.journals, period), trend = bankTrend(c, s.journals, period);
  const expected = cashExpected(c, s.analysis, now), ageing = agedReceivables(c, s.analysis, now);
  const costRows = topCosts(c, s.journals, period), customers = topCustomers(c, s.journals, period), incomeBy = incomeByAccount(c, s.journals, period);
  const month = (m) => `${m.label} ${m.year}`;
  const none = (list, ...keys) => list.every((r) => keys.every((k) => !r[k]));
  // Send every held invoice that can be sent; say which ones could not.
  const sendHeld = () => confirm(`Email ${s.mailHeld.length} invoice(s) now?`) && act(async () => {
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
  if (!s.ready) return html`<div class="loading">Loading…</div>`;
  if (!s.company) return html`<div class="solo"><header class="solo-head"><span class="brand">Zenith Accounts</span><${DriveStatus} /></header><${Companies} /><${Toasts} /></div>`;
  return html`<div class="shell ${helpOpen ? 'with-help' : ''}">
    <nav class="side no-print">
      <div class="brand">Zenith Accounts</div>
      <button class="company" onClick=${async () => { await closeCompany(); go('companies'); }} title="Switch company">${s.company.name}<small>Switch company</small></button>
      <div class="nav">${NAV.map(([k, label]) => html`<a href=${`#/${k}`} class=${route[0] === k ? 'on' : ''}>${label}</a>`)}</div>
      <button class="help-open ${helpOpen ? 'on' : ''}" onClick=${() => setHelpOpen(!helpOpen)} aria-expanded=${helpOpen}>Ask for help</button>
      <${DriveStatus} />
    </nav>
    <main><${Screen} route=${route} /></main>
    ${helpOpen && html`<${HelpPanel} key=${s.company.id} route=${route} chat=${chat} setChat=${setChat} busy=${helpBusy} setBusy=${setHelpBusy} onClose=${() => setHelpOpen(false)} />`}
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
