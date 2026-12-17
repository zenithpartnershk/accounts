// Uploads: drop in any bill or transfer confirmation. A bill becomes a draft bill. A confirmation is read
// and listed here with the entry it most likely stands for. Nothing is entered until the user approves it.
import { html, useState, useStore, go, fmt, fmtDate, base, contactName, bankAccounts, act, toast, Field, Empty, Page, RowOpen } from './lib.js';
import { update, uid, today, importUpload, openAttachment } from '../store/store.js';
import { ACCEPT, claudeKey } from '../store/billreader.js';
import { getRate } from '../store/rates.js';
import { bankCurrency } from '../core/accounts.js';
import { validateBankTxn } from '../core/validate.js';
import { KIND_LABEL, ACTION_LABEL, proposeAction, readingAmounts, settleAmount, feeAccount } from '../core/confirm.js';
import { PaymentModal } from './invoices.js';
import { TxnModal, TransferModal, lastBankRate } from './bank.js';

const ACTIONS_FOR = { payment_out: ['pay_bill', 'spend', 'transfer'], payment_in: ['receive_invoice', 'receive', 'transfer'], own_transfer: ['transfer', 'spend', 'receive'] };
const ALL_ACTIONS = ['pay_bill', 'receive_invoice', 'transfer', 'spend', 'receive'];

export function Inbox() {
  const s = useStore();
  const c = s.company;
  const [busy, setBusy] = useState('');
  const [over, setOver] = useState(false);
  const hasKey = !!claudeKey();

  // Read each file. One bad file does not stop the rest.
  const upload = async (files) => {
    const bills = [];
    let waiting = 0;
    for (let i = 0; i < files.length; i++) {
      const tag = files.length > 1 ? `${i + 1} of ${files.length}: ` : '';
      setBusy(`${tag}Reading ${files[i].name}…`);
      const r = await act(() => importUpload(files[i], (stage) => setBusy(tag + stage)));
      if (r?.type === 'bill') bills.push(r.id);
      if (r?.type === 'inbox') waiting++;
    }
    setBusy('');
    if (bills.length === 1 && files.length === 1) { go(`bills/${bills[0]}`); return; }
    const said = [bills.length && `${bills.length} draft bill${bills.length === 1 ? '' : 's'} created`, waiting && `${waiting} confirmation${waiting === 1 ? '' : 's'} read`].filter(Boolean);
    if (said.length) toast(`${said.join(', ')}. Check each one below.`);
  };

  const drafts = [...s.analysis.docs.values()].filter((d) => d.inv.kind === 'bill' && d.inv.status === 'draft' && d.inv.readInfo);
  const items = [...(c.inbox || [])].reverse();
  return html`<${Page} title="Uploads" actions=${html`
      <label class="button primary ${busy ? 'disabled' : ''}">${busy || 'Upload documents'}<input type="file" hidden multiple accept=${ACCEPT} disabled=${!!busy}
        onChange=${(e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) upload(f); }} /></label>`}>
    <div class="dropzone ${over ? 'over' : ''}" onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)}
      onDrop=${(e) => { e.preventDefault(); setOver(false); if (!busy && e.dataTransfer.files.length) upload([...e.dataTransfer.files]); }}>
      <p><strong>Drop bills and transfer confirmations here</strong>, or press Upload documents. PDF, JPG, PNG or WebP.</p>
      <p class="muted">${hasKey
        ? 'Each file is read by Claude. A bill becomes a draft bill. A transfer or payment confirmation is listed below with the entry it stands for. Nothing is entered in your books until you approve it.'
        : html`Without an Anthropic key every upload is read as a bill, on this device. To have transfer and payment confirmations read too, <a href="#/settings">add a key in Settings</a>.`}</p>
    </div>

    <h3 class="section">Confirmations waiting for approval <small>${items.length}</small></h3>
    ${items.length ? items.map((item) => html`<${InboxCard} key=${item.id} item=${item} />`)
      : html`<${Empty}>Nothing waiting. Upload a transfer or payment confirmation and it will appear here.<//>`}

    ${drafts.length > 0 && html`<h3 class="section">Draft bills to check <small>${drafts.length}</small></h3>
      <table class="grid click"><thead><tr><th>From</th><th>Their number</th><th>Date</th><th class="num">Total</th><th>File</th></tr></thead>
        <tbody>${drafts.map((d) => html`<tr key=${d.inv.id} onClick=${() => go(`bills/${d.inv.id}`)}>
          <td><${RowOpen} href=${`#/bills/${d.inv.id}`}>${contactName(d.inv.contactId) || d.inv.readInfo.newContactName || '(no supplier yet)'}<//></td>
          <td>${d.inv.number}</td><td>${fmtDate(d.inv.date)}</td>
          <td class="num">${fmt(d.totals.total, d.inv.currency)} <small>${d.inv.currency}</small></td><td>${d.inv.readInfo.fileName}</td></tr>`)}</tbody></table>`}
  <//>`;
}

function InboxCard({ item }) {
  const s = useStore();
  const c = s.company, B = base(), ex = item.reading;
  const p = proposeAction(c, s.analysis, ex, { today: today() });
  const a = readingAmounts(ex, B);
  const [pick, setPick] = useState({});          // what the user changed from the proposal
  const [modal, setModal] = useState(null);
  const action = pick.action ?? p.action ?? '';
  const settle = action === 'pay_bill' || action === 'receive_invoice';
  const docKind = action === 'pay_bill' ? 'bill' : 'sale';
  const openDocs = settle ? [...s.analysis.docs.values()].filter((d) => d.inv.kind === docKind && !d.inv.credit && d.inv.status === 'approved' && d.outstanding > 0) : [];
  const ranked = settle ? p.candidates.filter((x) => openDocs.some((d) => d.inv.id === x.id)) : [];
  const invoiceId = pick.invoiceId ?? (ranked[0]?.id || '');
  const bankId = pick.bankAccountId ?? p.bankAccountId ?? '';
  const toId = pick.toAccountId ?? p.toAccountId ?? '';
  const banks = bankAccounts();
  const feeTo = feeAccount(c);
  const feeFits = p.fee > 0 && bankId && bankCurrency(c, bankId) === p.feeCurrency && ['pay_bill', 'spend', 'transfer'].includes(action);
  const withFee = feeFits && !!feeTo && (pick.fee ?? true);
  const ready = action && bankId && (!settle || invoiceId) && (action !== 'transfer' || (toId && toId !== bankId));
  const out = action === 'pay_bill' || action === 'spend' || action === 'transfer';
  const money = (v, cur) => (v ? `${fmt(v, cur)} ${cur}` : '');

  // What moved on the chosen bank account, where the document shows it in that account's currency.
  const onBank = (id, sideOut) => {
    const cur = id ? bankCurrency(c, id) : '';
    return cur === (sideOut ? a.sentCur : a.recvCur) ? (sideOut ? a.sent : a.received) : cur === (sideOut ? a.recvCur : a.sentCur) ? (sideOut ? a.received : a.sent) : 0;
  };

  const approve = () => act(async () => {
    let feeRate = '1';
    if (withFee && p.feeCurrency !== B) {
      feeRate = (await getRate(p.feeCurrency, B, p.date).catch(() => null))?.rate || lastBankRate(c, p.feeCurrency);
      if (!feeRate) throw new Error('No exchange rate could be found for the fee. Untick the fee and add it by hand.');
    }
    // Runs inside the same save as the entry itself: the upload leaves the list, and the fee is entered with it.
    const onSaved = (co, saved) => {
      saved.source = { fileName: item.fileName, attachments: item.attachments || [] };
      if (withFee) {
        const fee = { id: uid(), kind: 'spend', bankAccountId: bankId, date: saved.date, contactId: null, description: `Transfer fee: ${item.fileName}`, reference: ex.reference || '', rate: feeRate, taxMode: 'none',
          lines: [{ description: 'Transfer fee', qty: '1', unitPrice: p.fee, accountId: feeTo, taxRateId: null }], source: saved.source };
        validateBankTxn(co, fee);
        co.bankTxns.push(fee);
      }
      co.inbox = (co.inbox || []).filter((x) => x.id !== item.id);
    };
    setModal({ onSaved });
  });
  const discard = () => act(() => update((co) => { co.inbox = (co.inbox || []).filter((x) => x.id !== item.id); }, { undo: `Upload "${item.fileName}" discarded` }));
  const addContact = () => act(async () => {
    const id = uid();
    await update((co) => { co.contacts.push({ id, name: p.newContactName, email: '', address: '' }); });
  }, 'Contact added');
  const done = () => { setModal(null); };
  const d = settle && invoiceId ? s.analysis.docs.get(invoiceId) : null;
  const docLabel = (dd, why) => `${dd.inv.number || '(no number)'} · ${contactName(dd.inv.contactId)} · ${fmt(dd.outstanding, dd.inv.currency)} ${dd.inv.currency} owing${why ? ` (${why})` : ''}`;
  const actions = ACTIONS_FOR[ex.kind] || ALL_ACTIONS;

  return html`<div class="card inbox-card" data-upload=${item.fileName}>
    <div class="card-head"><h3>${item.attachments?.length ? html`<button class="link" onClick=${() => act(() => openAttachment(item.attachments[0]))}>${item.fileName}</button>` : item.fileName}</h3>
      <div class="actions"><button onClick=${discard}>Discard</button></div></div>
    <p class="muted">Read by Claude as: <strong>${KIND_LABEL[ex.kind] || KIND_LABEL.other}</strong>. Uploaded ${fmtDate(item.addedAt.slice(0, 10))}.${item.fileNote ? ` ${item.fileNote}` : ''}</p>
    <dl class="rem-head read-facts">
      <dt>Date</dt><dd>${ex.date ? fmtDate(ex.date) : html`<em>not read</em>`}</dd>
      ${ex.fromName && html`<dt>From</dt><dd>${ex.fromName}</dd>`}
      ${ex.toName && html`<dt>To</dt><dd>${ex.toName}</dd>`}
      ${a.sent > 0 && html`<dt>Sent</dt><dd>${money(a.sent, a.sentCur)}</dd>`}
      ${a.received > 0 && (a.received !== a.sent || a.recvCur !== a.sentCur) && html`<dt>Received</dt><dd>${money(a.received, a.recvCur)}</dd>`}
      ${readingAmounts(ex, B).fee > 0 && html`<dt>Fee</dt><dd>${money(readingAmounts(ex, B).fee, a.feeCur)}</dd>`}
      ${ex.reference && html`<dt>Reference</dt><dd>${ex.reference}</dd>`}
    </dl>
    ${p.warnings.length > 0 && html`<div class="mail-notes"><strong>Before you approve</strong><ul>${p.warnings.map((w) => html`<li key=${w}>${w}</li>`)}</ul></div>`}
    <h4>Proposed entry</h4>
    <div class="form-grid">
      <${Field} label="What to do"><select value=${action} onChange=${(e) => setPick({ ...pick, action: e.target.value, invoiceId: undefined })}>
        ${!action && html`<option value="">Choose…</option>`}${actions.map((k) => html`<option value=${k}>${ACTION_LABEL[k]}</option>`)}</select><//>
      ${settle && html`<${Field} label=${action === 'pay_bill' ? 'Which bill' : 'Which invoice'} class="wide"><select value=${invoiceId} onChange=${(e) => setPick({ ...pick, invoiceId: e.target.value })}>
        ${!invoiceId && html`<option value="">Choose…</option>`}
        ${ranked.map((x) => { const dd = openDocs.find((y) => y.inv.id === x.id); return html`<option value=${x.id}>${docLabel(dd, x.why.join(', '))}</option>`; })}
        ${openDocs.filter((dd) => !ranked.some((x) => x.id === dd.inv.id)).map((dd) => html`<option value=${dd.inv.id}>${docLabel(dd)}</option>`)}</select>
        ${!openDocs.length && html`<span class="hint">There is no unpaid ${action === 'pay_bill' ? 'bill' : 'invoice'}. Choose ${action === 'pay_bill' ? 'Spend money' : 'Receive money'} instead, or enter the ${action === 'pay_bill' ? 'bill' : 'invoice'} first.</span>`}<//>`}
      <${Field} label=${action === 'transfer' ? 'From account' : out ? 'Paid from' : 'Paid into'}><select value=${bankId} onChange=${(e) => setPick({ ...pick, bankAccountId: e.target.value })}>
        ${!bankId && html`<option value="">Choose…</option>`}${banks.map((b) => html`<option value=${b.id}>${b.name} (${b.currency || B})</option>`)}</select><//>
      ${action === 'transfer' && html`<${Field} label="To account"><select value=${toId} onChange=${(e) => setPick({ ...pick, toAccountId: e.target.value })}>
        ${!toId && html`<option value="">Choose…</option>`}${banks.filter((b) => b.id !== bankId).map((b) => html`<option value=${b.id}>${b.name} (${b.currency || B})</option>`)}</select><//>`}
      ${(action === 'spend' || action === 'receive') && p.newContactName && !p.contactId && html`<p class="muted wide">${p.newContactName} is not in your contacts. <button onClick=${addContact}>Add as a contact</button></p>`}
      ${feeFits && html`<label class="check wide"><input type="checkbox" checked=${withFee} disabled=${!feeTo} onChange=${(e) => setPick({ ...pick, fee: e.target.checked })} />
        <span>Also record the fee of ${money(p.fee, p.feeCurrency)} as ${feeTo ? c.accounts.find((x) => x.id === feeTo).name : 'a bank fee'}
          <span class="hint">${feeTo ? 'Entered as its own spend money line on the same account, so the payment itself matches the amount owed.' : 'No bank fees account was found in your chart, so add the fee by hand.'}</span></span></label>`}
    </div>
    <p class="actions left"><button class="primary" disabled=${!ready} onClick=${approve}>Review and approve</button>
      <span class="muted">${ready ? 'Opens the entry filled in. Nothing is saved until you press Save there.' : 'Choose what is missing above first.'}</span></p>

    ${modal && settle && d && html`<${PaymentModal} d=${d} onClose=${done} preset=${{ loose: true, date: p.date, bankAccountId: bankId, amount: settleAmount(c, s.analysis, ex, invoiceId),
      ...(bankCurrency(c, bankId) !== d.inv.currency && onBank(bankId, out) ? { bankAmount: onBank(bankId, out) } : {}), onSaved: modal.onSaved }} />`}
    ${modal && (action === 'spend' || action === 'receive') && html`<${TxnModal} bankAccountId=${bankId} kind=${action} onClose=${done}
      preset=${{ date: p.date, contactId: p.contactId, description: p.description, reference: ex.reference || '', amount: onBank(bankId, action === 'spend'), accountId: action === 'spend' ? p.accountId : null, onSaved: modal.onSaved }} />`}
    ${modal && action === 'transfer' && html`<${TransferModal} onClose=${done}
      preset=${{ date: p.date, fromAccountId: bankId, toAccountId: toId, fromAmount: onBank(bankId, true), toAmount: toId ? onBank(toId, false) : 0, description: p.description || 'Transfer between accounts', onSaved: modal.onSaved }} />`}
  </div>`;
}
