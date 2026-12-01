import { html, useState, useStore, go, fmt, fmtDate, base, download, Field, Page, AccountSelect } from './lib.js';
import { today } from '../store/store.js';
import { toPlain } from '../core/money.js';
import { toCsv } from '../core/csv.js';
import { profitAndLoss, balanceSheet, trialBalance, aged, accountTransactions, taxSummary, fyStart, addDays, AGE_BUCKETS } from '../core/reports.js';
import { stepDate } from '../core/recurring.js';

const REPORTS = {
  pnl: ['Profit and loss', 'Income less costs for a period', 'period'],
  balance: ['Balance sheet', 'What you own and owe at a date', 'date'],
  trial: ['Trial balance', 'Every account balance at a date', 'date'],
  receivables: ['Aged receivables', 'Who owes you, and how late', 'date'],
  payables: ['Aged payables', 'Who you owe, and how late', 'date'],
  account: ['Account transactions', 'Every entry in one account', 'period'],
  tax: ['Tax summary', 'Tax collected and paid by rate', 'period'],
};

export const ReportIndex = () => html`<${Page} title="Reports">
  <div class="tiles">${Object.entries(REPORTS).map(([k, [name, what]]) => html`
    <a class="tile" href=${`#/reports/${k}`} key=${k}><div class="tile-name">${name}</div><div class="muted">${what}</div></a>`)}</div>
<//>`;

// A report is { head: [..], rows: [{ kind, cells }] }. Numbers are base-currency minor units.
const row = (kind, ...cells) => ({ kind, cells });

function build(name, s, p) {
  const c = s.company, j = s.journals;
  if (name === 'pnl') {
    const r = profitAndLoss(c, j, p.from, p.to);
    const sec = (x) => (x.rows.length ? [row('head', x.label, ''), ...x.rows.map((y) => row('row', `${y.account.code} ${y.account.name}`, y.amount)), row('total', `Total ${x.label.toLowerCase()}`, x.total)] : []);
    return { head: ['', base()], rows: [...sec(r.revenue), ...sec(r.direct), row('sub', 'Gross profit', r.grossProfit), ...sec(r.expense), ...sec(r.other), row('grand', 'Net profit', r.netProfit)] };
  }
  if (name === 'balance') {
    const r = balanceSheet(c, j, p.to);
    const sec = (x) => (x.rows.length ? [row('head', x.label, ''), ...x.rows.map((y) => row('row', `${y.account.code || ''} ${y.account.name}`.trim(), y.amount)), row('total', `Total ${x.label.toLowerCase()}`, x.total)] : []);
    return { head: ['', base()], rows: [...r.assets.flatMap(sec), row('sub', 'Total assets', r.totalAssets), ...r.liabilities.flatMap(sec), row('sub', 'Total liabilities', r.totalLiabilities),
      row('grand', 'Net assets', r.netAssets), ...sec(r.equity)] };
  }
  if (name === 'trial') {
    const r = trialBalance(c, j, p.to);
    return { head: ['Account', 'Debit', 'Credit'], rows: [...r.rows.map((y) => row('row', `${y.account.code} ${y.account.name}`, y.debit || '', y.credit || '')), row('grand', 'Total', r.debit, r.credit)] };
  }
  if (name === 'receivables' || name === 'payables') {
    const r = aged(c, s.analysis, name === 'receivables' ? 'sale' : 'bill', p.to);
    return { head: ['Contact', ...AGE_BUCKETS, 'Total'], rows: [...r.rows.map((y) => row('row', y.name, ...y.buckets.map((b) => b || ''), y.total)), row('grand', 'Total', ...r.buckets, r.total)] };
  }
  if (name === 'account') {
    if (!p.accountId) return { head: [], rows: [] };
    const r = accountTransactions(j, p.accountId, p.from, p.to);
    return { head: ['Date', 'Description', 'Reference', 'Debit', 'Credit', 'Balance'], rows: [row('sub', '', 'Opening balance', '', '', '', r.opening),
      ...r.rows.map((y) => row('row', fmtDate(y.date), [y.narration, y.note].filter(Boolean).join(': '), y.ref || '', y.amount > 0 ? y.amount : '', y.amount < 0 ? -y.amount : '', y.balance)),
      row('grand', '', 'Closing balance', '', '', '', r.closing)] };
  }
  const r = taxSummary(c, j, p.from, p.to);
  return { head: ['Rate', 'Sales (net)', 'Tax on sales', 'Purchases (net)', 'Tax on purchases'],
    rows: [...r.rows.map((y) => row('row', `${y.rate.name} ${y.rate.rate}%`, y.sales.net, y.sales.tax, y.purchases.net, y.purchases.tax)),
      row('total', 'Tax collected', '', r.collected, '', ''), row('total', 'Tax paid', '', '', '', r.paid), row('grand', 'Net tax to pay', '', r.payable, '', '')] };
}

function presets(fyMonth) {
  const t = today(), fy = fyStart(t, fyMonth), m = t.slice(0, 8) + '01';
  const lastFy = stepDate(fy, -1, 'year', 1), lastM = stepDate(m, -1, 'month', 1);
  return {
    'This financial year': [fy, addDays(stepDate(fy, 1, 'year', 1), -1)],
    'Last financial year': [lastFy, addDays(fy, -1)],
    'This month': [m, addDays(stepDate(m, 1, 'month', 1), -1)],
    'Last month': [lastM, addDays(m, -1)],
    'Year to date': [fy, t],
  };
}

export function Report({ name }) {
  const s = useStore();
  const [title, , mode] = REPORTS[name] || [];
  const ps = presets(s.company.settings.fyStartMonth);
  const [p, setP] = useState({ from: ps['Year to date'][0], to: today(), accountId: null });
  if (!title) return html`<${ReportIndex} />`;
  const rep = build(name, s, p);
  const cell = (v) => (typeof v === 'number' ? fmt(v, base()) : v);
  const acct = s.company.accounts.find((a) => a.id === p.accountId);
  const period = mode === 'period' ? `${fmtDate(p.from)} to ${fmtDate(p.to)}` : `As at ${fmtDate(p.to)}`;
  const csv = () => download(`${title} ${p.to}.csv`, toCsv([[s.company.name], [title + (acct ? `: ${acct.code} ${acct.name}` : '')], [period], [],
    rep.head, ...rep.rows.map((r) => r.cells.map((v) => (typeof v === 'number' ? toPlain(v, base()) : v)))]), 'text/csv');

  return html`<${Page} title=${title} actions=${html`
      <button onClick=${() => go('reports')}>All reports</button><button onClick=${csv}>Export CSV</button><button class="primary" onClick=${() => print()}>Print / PDF</button>`}>
    <div class="card form-grid no-print">
      ${mode === 'period' && html`<${Field} label="Period"><select value=${Object.keys(ps).find((k) => ps[k][0] === p.from && ps[k][1] === p.to) || ''}
          onChange=${(e) => ps[e.target.value] && setP({ ...p, from: ps[e.target.value][0], to: ps[e.target.value][1] })}>
        <option value="">Custom</option>${Object.keys(ps).map((k) => html`<option value=${k}>${k}</option>`)}</select><//>
        <${Field} label="From"><input type="date" value=${p.from} onInput=${(e) => setP({ ...p, from: e.target.value })} /><//>`}
      <${Field} label=${mode === 'period' ? 'To' : 'As at'}><input type="date" value=${p.to} onInput=${(e) => setP({ ...p, to: e.target.value })} /><//>
      ${name === 'account' && html`<${Field} label="Account"><${AccountSelect} value=${p.accountId} onChange=${(v) => setP({ ...p, accountId: v })} /><//>`}
    </div>
    <div class="card report">
      <div class="report-title"><strong>${s.company.name}</strong><div>${title}${acct ? `: ${acct.code} ${acct.name}` : ''}</div><div class="muted">${period} · ${base()}</div></div>
      ${rep.rows.length ? html`<table class="grid report-table">
        <thead><tr>${rep.head.map((h, i) => html`<th class=${i >= firstNum(name) ? 'num' : ''}>${h}</th>`)}</tr></thead>
        <tbody>${rep.rows.map((r, i) => html`<tr key=${i} class=${'r-' + r.kind}>${r.cells.map((v, k) => html`<td class=${k >= firstNum(name) ? 'num' : ''}>${cell(v)}</td>`)}</tr>`)}</tbody>
      </table>` : html`<p class="muted">${name === 'account' ? 'Pick an account.' : 'Nothing to show for these dates.'}</p>`}
    </div>
  <//>`;
}
const firstNum = (name) => (name === 'account' ? 3 : 1);
