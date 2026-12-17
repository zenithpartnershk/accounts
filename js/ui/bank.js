import { html, useState, useRef, useStore, go, fmt, fmtDate, base, contactName, bankAccounts, act, toast, Money, Field, Modal, Empty, Page,
  AccountSelect, ContactSelect, TaxSelect, unlinkBankItem, useLiveRate, RowOpen, ask } from './lib.js';
import { update, uid, today } from '../store/store.js';
import { convert } from '../core/money.js';
import { bankCurrency } from '../core/accounts.js';
import { balances, accountTransactions } from '../core/reports.js';
import { parseCsv, guessMapping, rowsToLines, dedupe, detectWise, wiseToLines } from '../core/csv.js';
import { suggest, matchedKeys } from '../core/matching.js';
import { contactForLine, accountForLine } from '../core/suggest.js';
import { validateBankTxn, validateTransfer, validatePayment, checkLock } from '../core/validate.js';
import { LinesEditor, PaymentModal } from './invoices.js';
import { AccountModal } from './lists.js';

const isDone = (l) => l.matches?.length > 0;
export const lastBankRate = (c, cur) => (cur === c.settings.baseCurrency ? '1'
  : [...c.bankTxns].reverse().find((t) => bankCurrency(c, t.bankAccountId) === cur)?.rate
    || [...c.invoices].reverse().find((i) => i.currency === cur)?.rate || '');

// ---- accounts overview ----

export function BankList() {
  const s = useStore();
  const [modal, setModal] = useState(null);
  const bal = balances(s.journals);
  const banks = bankAccounts();
  return html`<${Page} title="Bank accounts" actions=${html`
      ${banks.length > 1 && html`<button onClick=${() => setModal('transfer')}>Transfer money</button>`}
      <button class="primary" onClick=${() => setModal('add')}>Add bank account</button>`}>
    ${banks.length ? html`<div class="tiles">${banks.map((b) => {
      const cur = b.currency || base(), x = bal.get(b.id) || { amount: 0, f: 0 };
      const todo = s.company.bankLines.filter((l) => l.bankAccountId === b.id && !isDone(l)).length;
      return html`<a class="tile" href=${`#/bank/${b.id}`} key=${b.id}>
        <div class="tile-name">${b.name}</div>
        <div class="tile-figure">${fmt(x.f, cur)} <small>${cur}</small></div>
        ${cur !== base() && html`<div class="muted">${fmt(x.amount, base())} ${base()} in the books</div>`}
        <div class=${todo ? 'tile-todo' : 'muted'}>${todo ? `${todo} to reconcile` : 'Nothing to reconcile'}</div>
      </a>`;
    })}</div>` : html`<${Empty}><p>No bank accounts yet. Add one, then import a statement (a CSV file from your bank) and match each line to your invoices and bills.</p>
      <button class="primary" onClick=${() => setModal('add')}>Add bank account</button><//>`}
    ${modal === 'add' && html`<${AccountModal} preset=${{ type: 'bank', currency: base() }} onClose=${() => setModal(null)} />`}
    ${modal === 'transfer' && html`<${TransferModal} onClose=${() => setModal(null)} />`}
  <//>`;
}

// ---- one account ----

export function BankAccount({ id, tab = 'reconcile' }) {
  const s = useStore();
  const [modal, setModal] = useState(null);
  const acct = s.company.accounts.find((a) => a.id === id);
  if (!acct) return html`<${Page} title="Not found"><${Empty}>No such bank account.<//><//>`;
  const cur = acct.currency || base();
  const lines = s.company.bankLines.filter((l) => l.bankAccountId === id).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const todo = lines.filter((l) => !isDone(l));
  const tabs = [['reconcile', `Reconcile (${todo.length})`], ['lines', 'Statement lines'], ['txns', 'Account transactions']];

  return html`<${Page} title=${html`${acct.name} <small>${cur}</small>`} actions=${html`
      <button onClick=${() => go('bank')}>Back</button>
      <button onClick=${() => setModal({ txn: { kind: 'spend' } })}>Spend money</button>
      <button onClick=${() => setModal({ txn: { kind: 'receive' } })}>Receive money</button>
      <button onClick=${() => setModal({ transfer: true })}>Transfer</button>
      <button class="primary" onClick=${() => setModal({ import: true })}>Import statement</button>`}>
    <div class="toolbar"><div class="tabs">${tabs.map(([k, label]) => html`<button class=${tab === k ? 'on' : ''} onClick=${() => go(`bank/${id}/${k}`)}>${label}</button>`)}</div></div>
    ${tab === 'reconcile' && (todo.length
      ? todo.slice(0, 50).map((l) => html`<${ReconcileCard} key=${l.id} line=${l} cur=${cur} />`)
      : html`<${Empty}>All statement lines are reconciled. Import a statement to add more.<//>`)}
    ${tab === 'reconcile' && todo.length > 50 && html`<p class="muted">Showing the first 50 of ${todo.length}.</p>`}
    ${tab === 'lines' && html`<${StatementLines} lines=${lines} cur=${cur} />`}
    ${tab === 'txns' && html`<${Transactions} id=${id} cur=${cur} open=${setModal} />`}
    ${modal?.import && html`<${ImportModal} acct=${acct} onClose=${() => setModal(null)} />`}
    ${modal?.txn && html`<${TxnModal} bankAccountId=${id} ...${modal.txn} onClose=${() => setModal(null)} />`}
    ${modal?.transfer && html`<${TransferModal} fromId=${id} onClose=${() => setModal(null)} />`}
  <//>`;
}

function StatementLines({ lines, cur }) {
  const unlink = (l) => act(() => update((c) => { c.bankLines.find((x) => x.id === l.id).matches = []; }), 'Unreconciled. The matched entry is still in your books.');
  const remove = (l) => act(() => update((c) => { c.bankLines = c.bankLines.filter((x) => x.id !== l.id); }, { undo: 'Statement line deleted' }));
  if (!lines.length) return html`<${Empty}>No statement lines yet.<//>`;
  return html`<table class="grid">
    <thead><tr><th>Date</th><th>Description</th><th>Reference</th><th class="num">Amount</th><th>Status</th><th></th></tr></thead>
    <tbody>${[...lines].reverse().map((l) => html`<tr key=${l.id}><td>${fmtDate(l.date)}</td><td>${l.description}</td><td>${l.reference}</td>
      <td class="num">${fmt(l.amount, cur)}</td><td><span class="badge ${isDone(l) ? 'paid' : 'open'}">${isDone(l) ? 'Reconciled' : 'To do'}</span></td>
      <td class="row-actions">${isDone(l) ? html`<button onClick=${() => unlink(l)}>Unreconcile</button>` : html`<button class="danger" onClick=${() => remove(l)}>Delete</button>`}</td></tr>`)}</tbody>
  </table>`;
}

function Transactions({ id, cur, open }) {
  const s = useStore();
  const c = s.company;
  const t = accountTransactions(s.journals, id, null, null);
  const used = matchedKeys(c, id);
  const keyOf = (j) => ({ payment: 'payment', spend: 'txn', receive: 'txn', transfer: 'transfer' }[j.type] + ':' + j.sourceId);
  const click = (j) => {
    if (j.type === 'payment') {
      const inv = c.invoices.find((i) => i.id === c.payments.find((p) => p.id === j.sourceId)?.invoiceId);
      if (inv) go(`${inv.kind === 'sale' ? 'sales' : 'bills'}/${inv.id}`);
    } else if (j.type === 'spend' || j.type === 'receive') open({ txn: { id: j.sourceId } });
    else if (j.type === 'journal') go(`journals/${j.sourceId}`);
    else if (j.type === 'transfer') {
      // A transfer has no form of its own: opening it offers to delete it, and the delete can be undone.
      ask({ title: 'Delete this transfer?', body: `${fmtDate(j.date)}: ${j.narration}. Both bank accounts are put back.`, yes: 'Delete', danger: true }).then((ok) => ok && act(() => update((co) => {
        checkLock(co, j.date);
        co.transfers = co.transfers.filter((x) => x.id !== j.sourceId);
        unlinkBankItem(co, 'transfer', j.sourceId);
      }, { undo: 'Transfer deleted' })));
    }
  };
  if (!t.rows.length) return html`<${Empty}>No transactions in this account yet.<//>`;
  return html`<table class="grid click">
    <thead><tr><th>Date</th><th>Description</th><th>Contact</th><th class="num">In</th><th class="num">Out</th><th class="num">Balance</th><th>Reconciled</th></tr></thead>
    <tbody>${[...t.rows].reverse().map((r, i) => html`<tr key=${i} onClick=${() => click(r.journal)}>
      <td>${fmtDate(r.date)}</td><td><${RowOpen} onOpen=${() => click(r.journal)}>${r.narration}<//></td><td>${contactName(r.journal.contactId)}</td>
      <td class="num">${r.f > 0 ? fmt(r.f, cur) : ''}</td><td class="num">${r.f < 0 ? fmt(-r.f, cur) : ''}</td>
      <td class="num">${fmt(r.balanceF, cur)}</td><td>${used.has(keyOf(r.journal)) ? 'Yes' : ''}</td></tr>`)}</tbody>
  </table>`;
}

// ---- reconcile ----

function ReconcileCard({ line, cur }) {
  const s = useStore();
  const c = s.company, S = base();
  const abs = Math.abs(line.amount), incoming = line.amount > 0;
  const ideas = suggest(c, s.analysis, line).slice(0, 8);
  // Open on Match only when something really fits (same amount, or the name or number is in the line).
  const [mode, setMode] = useState(ideas.some((x) => x.exact || x.score >= 25) ? 'match' : 'create');
  const [picked, setPicked] = useState([]);
  const [payFor, setPayFor] = useState(null);
  // Start from the best guesses: who the line is with, and which account it belongs to.
  const [f, setF] = useState(() => {
    const who = contactForLine(c, line);
    const acct = accountForLine(c, line, who.contactId || null);
    return { contactId: who.contactId || null, whoWhy: who.why || '', newName: who.newName || '', makeNew: !!(who.newName && who.sure), similarId: who.similarId || null,
      accountId: acct.accountId, acctWhy: acct.why, acctTouched: false,
      taxRateId: null, description: line.description, rate: lastBankRate(c, cur), otherId: '', otherAmount: 0 };
  });
  // Picking a contact by hand refreshes the account guess, unless the account was chosen by hand too.
  const pickContact = (v) => {
    const acct = !f.acctTouched && v ? accountForLine(c, line, v) : null;
    setF({ ...f, contactId: v, whoWhy: '', makeNew: false, ...(acct?.accountId ? { accountId: acct.accountId, acctWhy: acct.why } : {}) });
  };
  const link = (co, type, id) => { co.bankLines.find((x) => x.id === line.id).matches = [{ type, id }]; };
  const live = useLiveRate({ from: cur, to: S, date: line.date }, (rate) => setF((ff) => ({ ...ff, rate })));

  const matchItem = (it) => act(() => update((co) => link(co, it.type, it.id)), 'Reconciled');

  const toggle = (id) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const chosen = ideas.filter((x) => x.kind === 'invoice' && picked.includes(x.id));
  const chosenTotal = chosen.reduce((t, x) => t + x.outstanding, 0);

  // Same-currency, base-currency bank: pay one or several documents straight from the line.
  const payPicked = () => act(async () => {
    if (chosen.length === 1 && (chosen[0].inv.currency !== cur || cur !== S)) return setPayFor(chosen[0]);
    if (chosen.some((x) => x.inv.currency !== cur) || cur !== S) throw new Error('For foreign currency, tick one document at a time.');
    if (chosen.length > 1 && chosenTotal !== abs) throw new Error('The ticked documents must add up to the statement amount.');
    if (chosen.length === 1 && abs > chosen[0].outstanding) throw new Error('The statement amount is more than is owing. Tick more documents, or use Create for the extra.');
    await update((co) => {
      const made = chosen.map((x) => {
        const amount = chosen.length === 1 ? abs : x.outstanding;
        const p = { id: uid(), invoiceId: x.id, date: line.date, bankAccountId: line.bankAccountId, amount, bankAmount: amount, baseAmount: amount };
        validatePayment(co, s.analysis, p);
        co.payments.push(p);
        return { type: 'payment', id: p.id };
      });
      co.bankLines.find((x) => x.id === line.id).matches = made;
    });
    toast('Reconciled');
  });

  const create = () => act(async () => {
    const newName = !f.contactId && f.makeNew ? f.newName.trim() : '';
    const already = newName && c.contacts.find((x) => x.name.trim().toLowerCase() === newName.toLowerCase());
    const newContact = newName && !already ? { id: uid(), name: newName, email: '', address: '' } : null;
    const t = {
      id: uid(), kind: incoming ? 'receive' : 'spend', bankAccountId: line.bankAccountId, date: line.date, contactId: f.contactId || already?.id || newContact?.id || null,
      description: f.description, reference: line.reference || '', rate: cur === S ? '1' : f.rate, taxMode: f.taxRateId ? 'inclusive' : 'none',
      lines: [{ description: f.description, qty: '1', unitPrice: abs, accountId: f.accountId, taxRateId: f.taxRateId }],
    };
    await update((co) => { validateBankTxn(co, t); if (newContact) co.contacts.push(newContact); co.bankTxns.push(t); link(co, 'txn', t.id); });
    toast(newContact ? `Reconciled. Contact "${newContact.name}" created.` : 'Reconciled');
  });

  const others = bankAccounts().filter((b) => b.id !== line.bankAccountId);
  const otherCur = f.otherId ? bankCurrency(c, f.otherId) : cur;
  const transfer = () => act(async () => {
    const otherAmount = otherCur === cur ? abs : f.otherAmount;
    const baseAmount = cur === S ? abs : otherCur === S ? otherAmount : convert(abs, cur, S, f.rate || '0');
    const t = { id: uid(), date: line.date, description: line.description,
      fromAccountId: incoming ? f.otherId : line.bankAccountId, toAccountId: incoming ? line.bankAccountId : f.otherId,
      fromAmount: incoming ? otherAmount : abs, toAmount: incoming ? abs : otherAmount, baseAmount };
    await update((co) => { validateTransfer(co, t); co.transfers.push(t); link(co, 'transfer', t.id); });
    toast('Reconciled');
  });

  return html`<div class="recon">
    <div class="recon-line">
      <div class="recon-date">${fmtDate(line.date)}</div>
      <div class="recon-desc">${line.description || '(no description)'}${line.reference && html`<div class="muted">${line.reference}</div>`}</div>
      <div class="recon-amt ${incoming ? 'in' : 'out'}">${incoming ? 'Received' : 'Spent'}<strong>${fmt(abs, cur)}</strong></div>
    </div>
    <div class="recon-work">
      <div class="tabs small">${[['match', `Match${ideas.length ? ` (${ideas.length})` : ''}`], ['create', 'Create'], ['transfer', 'Transfer']].map(([k, label]) => html`
        <button class=${mode === k ? 'on' : ''} onClick=${() => setMode(k)}>${label}</button>`)}</div>
      ${mode === 'match' && (ideas.length ? html`<div class="ideas">
        ${ideas.map((x) => (x.kind === 'item' ? html`<div class="idea" key=${x.type + x.id}>
            <span>${fmtDate(x.date)} · ${x.label} <span class="tag">already in books</span></span>
            <button class="primary" onClick=${() => matchItem(x)}>Match</button></div>`
          : html`<label class="idea" key=${x.id}>
            <span><input type="checkbox" checked=${picked.includes(x.id)} onChange=${() => toggle(x.id)} />
              ${x.inv.number || '(no number)'} · ${x.contact} · ${fmtDate(x.inv.date)}${x.exact ? html` <span class="tag good">same amount</span>` : ''}</span>
            <span class="num">${fmt(x.outstanding, x.inv.currency)} ${x.inv.currency}</span></label>`))}
        ${chosen.length > 0 && html`<div class="idea-foot"><span class="muted">${chosen.length} ticked${chosen.every((x) => x.inv.currency === cur) ? `: ${fmt(chosenTotal, cur)}` : ''}</span>
          <button class="primary" onClick=${payPicked}>${incoming ? 'Record payment received' : 'Record payment made'}</button></div>`}
      </div>` : html`<p class="muted">No open ${incoming ? 'invoices' : 'bills'} or entries fit this line. Use Create or Transfer.</p>`)}
      ${mode === 'create' && html`<div class="form-grid tight">
        <${Field} label="Who" hint=${f.contactId && f.whoWhy ? `Picked because ${f.whoWhy}` : ''}><${ContactSelect} value=${f.contactId} onChange=${pickContact} /><//>
        <${Field} label="Account" hint=${f.accountId && f.acctWhy ? `Suggested: ${f.acctWhy}` : ''}>
          <${AccountSelect} value=${f.accountId} filter=${(a) => a.type !== 'bank'} onChange=${(v) => setF({ ...f, accountId: v, acctTouched: true, acctWhy: '' })} /><//>
        ${!f.contactId && html`<div class="wide who-new">
          ${f.newName && f.makeNew && html`<label class="field"><span class="label">New contact, created when you save</span>
            <span class="pair-wide"><input value=${f.newName} aria-label="New contact name" onInput=${(e) => setF({ ...f, newName: e.target.value })} />
              <button onClick=${() => setF({ ...f, makeNew: false })}>Do not create</button></span></label>`}
          ${f.newName && !f.makeNew && html`<p class="flag">Not sure who this is. Best guess from the bank line: <strong>${f.newName}</strong>.
            ${f.similarId && c.contacts.some((x) => x.id === f.similarId) && html`<button onClick=${() => pickContact(f.similarId)}>Use ${contactName(f.similarId)}</button>`}
            <button onClick=${() => setF({ ...f, makeNew: true })}>Create this contact</button></p>`}
          ${!f.newName && html`<p class="flag quiet">No name found in this bank line. Pick a contact, or leave it blank.</p>`}
        </div>`}
        ${!f.accountId && html`<p class="flag wide">No account could be suggested for this line. Pick one.</p>`}
        ${c.settings.taxRates.length > 0 && html`<${Field} label="Tax (included)"><${TaxSelect} value=${f.taxRateId} onChange=${(v) => setF({ ...f, taxRateId: v })} /><//>`}
        ${cur !== S && html`<${Field} label=${`Rate: 1 ${cur} = ? ${S}`} hint=${live.note}><input class="num" value=${f.rate} onInput=${(e) => { live.typed(); setF({ ...f, rate: e.target.value }); }} /><//>`}
        <${Field} label="Description" class="wide"><input value=${f.description} onInput=${(e) => setF({ ...f, description: e.target.value })} /><//>
        <div class="form-end"><button class="primary" onClick=${create}>Save and reconcile</button></div>
      </div>`}
      ${mode === 'transfer' && (others.length ? html`<div class="form-grid tight">
        <${Field} label=${incoming ? 'From account' : 'To account'}><select value=${f.otherId} onChange=${(e) => setF({ ...f, otherId: e.target.value })}>
          <option value="">Choose</option>${others.map((b) => html`<option value=${b.id}>${b.name} (${b.currency || S})</option>`)}</select><//>
        ${f.otherId && otherCur !== cur && html`<${Field} label=${`Amount in ${otherCur}`}><${Money} value=${f.otherAmount} currency=${otherCur} blankZero onChange=${(v) => setF({ ...f, otherAmount: v })} /><//>`}
        ${f.otherId && cur !== S && otherCur !== S && html`<${Field} label=${`Rate: 1 ${cur} = ? ${S}`}><input class="num" value=${f.rate} onInput=${(e) => setF({ ...f, rate: e.target.value })} /><//>`}
        <div class="form-end"><button class="primary" onClick=${transfer}>Save and reconcile</button></div>
      </div>` : html`<p class="muted">You need a second bank account to record a transfer.</p>`)}
    </div>
    ${payFor && html`<${PaymentModal} d=${s.analysis.docs.get(payFor.id)} onClose=${() => setPayFor(null)} preset=${{
      date: line.date, bankAccountId: line.bankAccountId,
      amount: payFor.inv.currency === cur ? Math.min(abs, payFor.outstanding) : undefined,
      bankAmount: payFor.inv.currency === cur ? undefined : abs,
      onSaved: (co, pay) => {
        if (pay.bankAmount !== abs) throw new Error(`The payment must equal the statement amount (${fmt(abs, cur)} ${cur}).`);
        link(co, 'payment', pay.id);
      },
    }} />`}
  </div>`;
}

// ---- spend / receive money ----

// preset: { date, contactId, description, reference, amount, accountId, onSaved(co, txn) } fills a new entry, e.g. from an uploaded confirmation.
export function TxnModal({ bankAccountId, kind, id, onClose, preset }) {
  const s = useStore();
  const c = s.company, S = base();
  const cur = bankCurrency(c, bankAccountId);
  const [t, setT] = useState(() => structuredClone(c.bankTxns.find((x) => x.id === id)) || {
    id: uid(), kind, bankAccountId, date: preset?.date || today(), contactId: preset?.contactId || null, description: preset?.description || '', reference: preset?.reference || '', rate: lastBankRate(c, cur),
    taxMode: c.settings.taxRates.length && !preset ? 'inclusive' : 'none', lines: [{ description: preset?.description || '', qty: '1', unitPrice: preset?.amount || 0, accountId: preset?.accountId || null, taxRateId: null }],
  });
  const exists = c.bankTxns.some((x) => x.id === t.id);
  const first = useRef(null);
  if (first.current === null) first.current = JSON.stringify(t);
  const live = useLiveRate({ from: cur, to: S, date: t.date, skipFirst: exists }, (rate) => setT((tt) => ({ ...tt, rate })));
  const save = () => act(async () => {
    const next = { ...t, rate: cur === S ? '1' : t.rate, description: t.description || t.lines[0]?.description || '' };
    await update((co) => {
      const i = co.bankTxns.findIndex((x) => x.id === next.id);
      if (i >= 0) checkLock(co, co.bankTxns[i].date);
      validateBankTxn(co, next);
      if (i >= 0) co.bankTxns[i] = next; else co.bankTxns.push(next);
      preset?.onSaved?.(co, next);
    });
    onClose();
  }, 'Saved');
  const remove = () => act(async () => {
    await update((co) => { checkLock(co, co.bankTxns.find((x) => x.id === t.id)?.date); co.bankTxns = co.bankTxns.filter((x) => x.id !== t.id); unlinkBankItem(co, 'txn', t.id); }, { undo: 'Transaction deleted' }); // the saved date, not one typed into the form
    onClose();
  });
  return html`<${Modal} wide title=${t.kind === 'spend' ? 'Spend money' : 'Receive money'} onClose=${onClose} dirty=${JSON.stringify(t) !== first.current}>
    <div class="form-grid">
      <${Field} label="Date" name="date"><input type="date" value=${t.date} onInput=${(e) => setT({ ...t, date: e.target.value })} /><//>
      <${Field} label=${t.kind === 'spend' ? 'Paid to' : 'Received from'}><${ContactSelect} value=${t.contactId} onChange=${(v) => setT({ ...t, contactId: v })} /><//>
      <${Field} label="Reference"><input value=${t.reference} onInput=${(e) => setT({ ...t, reference: e.target.value })} /><//>
      <${Field} label="Amounts are"><select value=${t.taxMode} onChange=${(e) => setT({ ...t, taxMode: e.target.value })}>
        <option value="inclusive">Tax inclusive</option><option value="exclusive">Tax exclusive</option><option value="none">No tax</option></select><//>
      ${cur !== S && html`<${Field} label=${`Rate: 1 ${cur} = ? ${S}`} hint=${live.note}><input class="num" value=${t.rate} onInput=${(e) => { live.typed(); setT({ ...t, rate: e.target.value }); }} /><//>`}
    </div>
    <${LinesEditor} doc=${t} set=${setT} currency=${cur} />
    <div class="modal-foot">${exists && html`<button class="danger" onClick=${remove}>Delete</button>`}<span class="grow" />
      <button onClick=${onClose}>Cancel</button><button class="primary" onClick=${save}>Save</button></div>
  <//>`;
}

// preset: { date, fromAccountId, toAccountId, fromAmount, toAmount, description, onSaved(co, transfer) }.
export function TransferModal({ fromId, onClose, preset }) {
  const s = useStore();
  const c = s.company, S = base();
  const banks = bankAccounts();
  const [t, setT] = useState(() => {
    const from = preset?.fromAccountId || fromId || banks[0]?.id;
    return { date: preset?.date || today(), fromAccountId: from, toAccountId: preset?.toAccountId || banks.find((b) => b.id !== from)?.id, fromAmount: preset?.fromAmount || 0, toAmount: preset?.toAmount || 0, rate: '', description: preset?.description || '' };
  });
  const A = bankCurrency(c, t.fromAccountId), B = bankCurrency(c, t.toAccountId);
  const live = useLiveRate({ from: A, to: S, date: t.date, enabled: A !== S && B !== S }, (rate) => setT((tt) => ({ ...tt, rate })));
  const save = () => act(async () => {
    const toAmount = A === B ? t.fromAmount : t.toAmount;
    const baseAmount = A === S ? t.fromAmount : B === S ? toAmount : convert(t.fromAmount, A, S, t.rate || '0');
    const next = { id: uid(), date: t.date, description: t.description, fromAccountId: t.fromAccountId, toAccountId: t.toAccountId, fromAmount: t.fromAmount, toAmount, baseAmount };
    await update((co) => { validateTransfer(co, next); co.transfers.push(next); preset?.onSaved?.(co, next); });
    onClose();
  }, 'Transfer saved');
  const opt = (b) => html`<option value=${b.id}>${b.name} (${b.currency || S})</option>`;
  return html`<${Modal} title="Transfer money" onClose=${onClose}>
    <div class="form-grid two">
      <${Field} label="From"><select value=${t.fromAccountId} onChange=${(e) => setT({ ...t, fromAccountId: e.target.value })}>${banks.map(opt)}</select><//>
      <${Field} label="To" name="toAccount"><select value=${t.toAccountId} onChange=${(e) => setT({ ...t, toAccountId: e.target.value })}>${banks.map(opt)}</select><//>
      <${Field} label="Date"><input type="date" value=${t.date} onInput=${(e) => setT({ ...t, date: e.target.value })} /><//>
      <${Field} label=${`Amount sent (${A})`} name="amount"><${Money} value=${t.fromAmount} currency=${A} blankZero onChange=${(v) => setT({ ...t, fromAmount: v })} /><//>
      ${A !== B && html`<${Field} label=${`Amount received (${B})`}><${Money} value=${t.toAmount} currency=${B} blankZero onChange=${(v) => setT({ ...t, toAmount: v })} /><//>`}
      ${A !== S && B !== S && html`<${Field} label=${`Rate: 1 ${A} = ? ${S}`} hint=${live.note}><input class="num" value=${t.rate} onInput=${(e) => { live.typed(); setT({ ...t, rate: e.target.value }); }} /><//>`}
      <${Field} label="Description" class="wide"><input value=${t.description} onInput=${(e) => setT({ ...t, description: e.target.value })} /><//>
    </div>
    <div class="modal-foot"><button onClick=${onClose}>Cancel</button><button class="primary" onClick=${save}>Save</button></div>
  <//>`;
}

// ---- CSV import ----

function ImportModal({ acct, onClose }) {
  const s = useStore();
  const cur = acct.currency || base();
  const [rows, setRows] = useState(null);
  const [m, setM] = useState(null);
  const [wise, setWise] = useState(false);

  const load = (file) => act(async () => {
    const parsed = parseCsv(await file.text());
    if (parsed.length < 1) throw new Error('That file has no rows.');
    setRows(parsed);
    setWise(detectWise(parsed));
    const width = Math.max(...parsed.map((r) => r.length));
    const saved = acct.csvMapping;
    setM(saved && [saved.date, saved.amount, saved.debit, saved.credit].every((i) => i === null || i < width) ? saved : guessMapping(parsed));
  });

  const cols = rows ? Array.from({ length: Math.max(...rows.map((r) => r.length)) }, (_, i) => i) : [];
  const colName = (i) => (m?.hasHeader && rows[0][i] ? rows[0][i] : `Column ${i + 1}`);
  const colSelect = (key, allowNone) => html`<select value=${m[key] ?? ''} onChange=${(e) => setM({ ...m, [key]: e.target.value === '' ? null : +e.target.value })}>
    ${allowNone && html`<option value="">(none)</option>`}${cols.map((i) => html`<option value=${i}>${colName(i)}</option>`)}</select>`;
  const split = m && m.amount === null;
  const result = rows && m ? (wise ? wiseToLines(rows, cur) : rowsToLines(rows, m, cur)) : null;
  const existing = s.company.bankLines.filter((l) => l.bankAccountId === acct.id);
  const dd = result ? dedupe(existing, result.lines) : null;

  const run = () => act(async () => {
    if (!dd.fresh.length) throw new Error('Nothing new to import.');
    await update((c) => {
      for (const l of dd.fresh) c.bankLines.push({ id: uid(), bankAccountId: acct.id, ...l, matches: [] });
      if (!wise) c.accounts.find((a) => a.id === acct.id).csvMapping = m;
    });
    toast(`Imported ${dd.fresh.length} line${dd.fresh.length === 1 ? '' : 's'}`);
    onClose();
  });

  return html`<${Modal} wide title=${`Import statement: ${acct.name}`} onClose=${onClose}>
    <${Field} label="CSV file from your bank"><input type="file" accept=".csv,text/csv,text/plain" onChange=${(e) => e.target.files[0] && load(e.target.files[0])} /><//>
    ${rows && m && wise && html`
      <p class="mail-ok"><strong>Wise statement recognised.</strong> Columns are set for you. ${result.fees ? `${result.fees} Wise fee${result.fees === 1 ? ' is' : 's are'} on ${result.fees === 1 ? 'its' : 'their'} own line${result.fees === 1 ? '' : 's'}, so each payment keeps its full amount. ` : ''}${
        result.closing ? `Wise shows a balance of ${fmt(result.closing.amount, cur)} ${cur} after the last line (${fmtDate(result.closing.date)}).` : ''}
        ${' '}<button class="link" onClick=${() => setWise(false)}>Set columns by hand</button></p>
      ${result.other.count > 0 && html`<p class="warn">${result.other.count} row${result.other.count === 1 ? ' is' : 's are'} in ${result.other.currencies.join(', ')}, not ${cur}, and will not be imported. Import that file into the bank account for that currency.</p>`}`}
    ${rows && m && !wise && html`
      <div class="form-grid">
        <label class="check"><input type="checkbox" checked=${m.hasHeader} onChange=${(e) => setM({ ...m, hasHeader: e.target.checked })} /><span>First row is a heading</span></label>
        <${Field} label="Date column">${colSelect('date')}<//>
        <${Field} label="Date format"><select value=${m.dateFormat} onChange=${(e) => setM({ ...m, dateFormat: e.target.value })}>
          <option value="DMY">Day / Month / Year</option><option value="MDY">Month / Day / Year</option><option value="YMD">Year / Month / Day</option></select><//>
        <${Field} label="Amounts"><select value=${split ? 'split' : 'one'} onChange=${(e) => setM(e.target.value === 'split'
          ? { ...m, amount: null, debit: m.debit ?? 0, credit: m.credit ?? 0 } : { ...m, amount: m.amount ?? 0, debit: null, credit: null })}>
          <option value="one">One column (minus = money out)</option><option value="split">Separate money out / money in</option></select><//>
        ${split ? html`<${Field} label="Money out column">${colSelect('debit')}<//><${Field} label="Money in column">${colSelect('credit')}<//>`
          : html`<${Field} label="Amount column">${colSelect('amount')}<//>`}
        <${Field} label="Reference column">${colSelect('reference', true)}<//>
        <${Field} label="Description columns" class="wide"><div class="checks">${cols.map((i) => html`<label class="check"><input type="checkbox" checked=${m.description.includes(i)}
          onChange=${(e) => setM({ ...m, description: e.target.checked ? [...m.description, i].sort((a, b) => a - b) : m.description.filter((x) => x !== i) })} /><span>${colName(i)}</span></label>`)}</div><//>
        <label class="check"><input type="checkbox" checked=${m.flip} onChange=${(e) => setM({ ...m, flip: e.target.checked })} /><span>Flip signs (my bank shows money out as plus)</span></label>
      </div>
      `}
    ${rows && m && html`
      <h3>Preview</h3>
      ${result.lines.length ? html`<table class="grid"><thead><tr><th>Date</th><th>Description</th><th>Reference</th><th class="num">Money in</th><th class="num">Money out</th></tr></thead>
        <tbody>${result.lines.slice(0, 6).map((l, i) => html`<tr key=${i}><td>${fmtDate(l.date)}</td><td>${l.description}</td><td>${l.reference}</td>
          <td class="num">${l.amount > 0 ? fmt(l.amount, cur) : ''}</td><td class="num">${l.amount < 0 ? fmt(-l.amount, cur) : ''}</td></tr>`)}</tbody></table>`
        : html`<p class="muted">No rows could be read with these settings.</p>`}
      <p>${dd.fresh.length} new line${dd.fresh.length === 1 ? '' : 's'}${dd.skipped ? `, ${dd.skipped} already imported` : ''}${
        result.errors.length ? html`, <span class="warn">${result.errors.length} row${result.errors.length === 1 ? '' : 's'} skipped (no date or amount: row ${result.errors.slice(0, 5).join(', ')}${result.errors.length > 5 ? '…' : ''})</span>` : ''}.</p>`}
    <div class="modal-foot"><button onClick=${onClose}>Cancel</button><button class="primary" disabled=${!dd?.fresh.length} onClick=${run}>Import</button></div>
  <//>`;
}
