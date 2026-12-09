// Guesses that save typing: who a bank line or bill is from, and which account
// it belongs to. Every guess carries a reason, and anything shaky is marked
// unsure so the screen can flag it instead of acting on it.
import { suggestAccount } from './billparse.js';
import { namesContact } from './names.js';

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// Words banks add around the real name.
const NOISE = new Set(('fps faster payment payments transfer trf tfr tt pymt pay paid autopay direct debit dd standing order giro ach wire chats rtgs pos purchase card visa mastercard '
  + 'credit deposit withdrawal atm cheque chq ref reference inv invoice from to by via ebanking online internet banking mobile bill bills received sent incoming outgoing inward outward '
  + 'remittance remit hkd usd eur gbp sgd aud cny jpy txn transaction no number id acct account a/c the of for and').split(' '));
// Words that describe what was bought rather than who was paid.
const GENERIC = new Set(('rent rental office fee fees charge charges interest salary salaries payroll wages tax taxes insurance subscription subscriptions service services monthly annual '
  + 'refund rebate dividend loan repayment cash petty expenses expense utilities electricity water gas internet phone mobile postage courier stationery supplies bank commission '
  + 'balance opening closing brought carried forward thank you thanks conversion exchange fx payout settlement branch road street avenue central vat gst hmrc ird').split(' '));
// Legal-form endings only. Two names that differ just by these are the same business; "Group" or "Holdings" may be a different one.
const LEGAL_WORDS = new Set(['ltd', 'limited', 'inc', 'incorporated', 'llc', 'llp', 'plc', 'pte', 'pty', 'corp', 'corporation', 'gmbh', 'sdn', 'bhd']);
const legalKey = (name) => clean(name).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !LEGAL_WORDS.has(w)).join(' ');
// Wording that says a name follows: a payee or payer, not a description.
const PAYEE_MARK = /\b(fps|from|payee|beneficiary|favour of|favor of|b\/o|paid to|pay to)\b/i;
const SUFFIX = /\b(ltd|limited|inc|incorporated|llc|llp|plc|pte|pty|corp|corporation|co|company|gmbh|sa|bv|ag|sdn|bhd|lp|group|holdings|partners|associates)\b\.?/i;
const SUFFIX_WORDS = new Set(['ltd', 'limited', 'inc', 'incorporated', 'llc', 'llp', 'plc', 'pte', 'pty', 'corp', 'corporation', 'co', 'company', 'gmbh', 'sdn', 'bhd', 'group', 'holdings']);

// Bank text is usually all capitals; make it read like a name.
const titleCase = (s) => (s !== s.toUpperCase() && s !== s.toLowerCase() ? s
  : s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\b(Llc|Llp|Plc|Hk|Uk|Usa)\b/g, (w) => w.toUpperCase()));

// Pull a business or person name out of bank statement text.
// -> { name, sure }. name is '' when nothing name-like is left.
export function nameFromBankText(text) {
  const words = clean(text)
    .replace(/[A-Za-z]*\d[\w\-/.]*/g, ' ')          // references, dates, amounts
    .replace(/[^A-Za-z&'.\- ]/g, ' ')
    .split(/\s+/).map((w) => w.replace(/^[.\-']+|[.\-']+$/g, '')).filter((w) => w.length >= 2 || w === '&');
  const kept = words.filter((w) => !NOISE.has(w.toLowerCase()));
  const real = kept.filter((w) => !GENERIC.has(w.toLowerCase()) && w !== '&');
  if (!real.length) return { name: '', sure: false };
  const picked = kept.slice(0, 6);
  const name = titleCase(picked.join(' ')).slice(0, 80);
  const hasSuffix = SUFFIX.test(name);
  const allReal = picked.every((w) => !GENERIC.has(w.toLowerCase()));
  // Sure only when it reads as a proper name: it has a company ending, or the bank line marks a payer or payee
  // ("FPS", "from") and what follows is two to five words none of which is a generic word. Anything else is a guess.
  const marked = PAYEE_MARK.test(String(text || ''));
  const sure = (hasSuffix && real.length >= 1 && picked.length <= 6) || (marked && allReal && picked.length >= 2 && picked.length <= 5 && real.join('').length >= 6);
  return { name, sure };
}

const tokens = (name) => clean(name).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !SUFFIX_WORDS.has(w));

// A contact whose name is close to `name` but not the same: likely the same business spelled differently.
export function similarContact(company, name) {
  const want = tokens(name);
  if (!want.length) return null;
  let best = null;
  for (const c of company.contacts) {
    for (const label of [c.name, c.company]) {
      const have = tokens(label);
      if (!have.length) continue;
      const shared = want.filter((w) => have.includes(w)).length;
      const score = shared / Math.max(want.length, have.length);
      if (shared && score >= 0.5 && (!best || score > best.score)) best = { contact: c, score, label };
    }
  }
  return best?.contact || null;
}

const exactContact = (company, name) => {
  const n = clean(name).toLowerCase();
  return n ? company.contacts.find((c) => c.name.trim().toLowerCase() === n || (c.company || '').trim().toLowerCase() === n) || null : null;
};

// Who a bank statement line is with.
// -> { contactId, why } | { newName, sure, similarId? } | {}
export function contactForLine(company, line) {
  const text = `${line.description || ''} ${line.reference || ''}`;
  const lower = text.toLowerCase();
  const byName = [...company.contacts].sort((a, b) => b.name.length - a.name.length)
    .find((c) => namesContact(lower, c));
  if (byName) return { contactId: byName.id, why: 'their name is in the bank line' };

  const guess = nameFromBankText(text);
  if (!guess.name) return {};
  // Same wording as a line reconciled before: reuse who that was.
  for (const old of company.bankLines) {
    if (old.id === line.id || !old.matches?.length || nameFromBankText(`${old.description} ${old.reference || ''}`).name !== guess.name) continue;
    const txn = company.bankTxns.find((t) => old.matches.some((m) => m.type === 'txn' && m.id === t.id));
    if (txn?.contactId && company.contacts.some((c) => c.id === txn.contactId)) return { contactId: txn.contactId, why: 'same wording as a line you reconciled before' };
  }
  const exact = exactContact(company, guess.name);
  if (exact) return { contactId: exact.id, why: 'their name is in the bank line' };
  const similar = similarContact(company, guess.name);
  if (similar) return { newName: guess.name, sure: false, similarId: similar.id };
  return { newName: guess.name, sure: guess.sure };
}

// Which account a bank line most likely belongs to.
// -> { accountId, why } (accountId null when there is nothing to go on)
export function accountForLine(company, line, contactId) {
  const kind = line.amount > 0 ? 'receive' : 'spend';
  const ok = (id) => id && company.accounts.some((a) => a.id === id && a.type !== 'bank' && !a.archived);
  if (contactId) {
    const txn = [...company.bankTxns].reverse().find((t) => t.kind === kind && t.contactId === contactId && ok(t.lines[0]?.accountId));
    if (txn) return { accountId: txn.lines[0].accountId, why: `same as the last time you ${kind === 'spend' ? 'paid' : 'were paid by'} this contact` };
    const doc = [...company.invoices].reverse().find((i) => i.kind === (kind === 'spend' ? 'bill' : 'sale') && !i.credit && i.status !== 'void' && i.contactId === contactId && ok(i.lines[0]?.accountId));
    if (doc) return { accountId: doc.lines[0].accountId, why: `same as this contact's last ${kind === 'spend' ? 'bill' : 'invoice'}` };
  }
  if (/^Wise fee\b/.test(line.description || '')) {
    const fee = company.accounts.find((x) => x.code === '6050' && !x.archived) || company.accounts.find((x) => x.type === 'expense' && /bank (fees|charges)/i.test(x.name) && !x.archived);
    if (fee) return { accountId: fee.id, why: 'a Wise fee' };
  }
  const text = `${line.description || ''} ${line.reference || ''}`;
  const name = nameFromBankText(text).name;
  const key = clean(text).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const old of [...company.bankLines].reverse()) {
    if (old.id === line.id || !old.matches?.length || Math.sign(old.amount) !== Math.sign(line.amount)) continue;
    const oldText = `${old.description || ''} ${old.reference || ''}`;
    const same = (name && nameFromBankText(oldText).name === name) || clean(oldText).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim() === key;
    const txn = same && company.bankTxns.find((t) => old.matches.some((m) => m.type === 'txn' && m.id === t.id));
    if (txn && ok(txn.lines[0]?.accountId)) return { accountId: txn.lines[0].accountId, why: 'same as a similar line you reconciled before' };
  }
  if (kind === 'spend') {
    const g = suggestAccount(company, null, text);
    if (g.accountId) return { accountId: g.accountId, why: 'words in the bank line' };
  } else if (/\binterest\b/i.test(text)) {
    const a = company.accounts.find((x) => x.type === 'other_income' && /interest/i.test(x.name) && !x.archived);
    if (a) return { accountId: a.id, why: 'words in the bank line' };
  }
  return { accountId: null, why: '' };
}

// Who a read bill is from, and whether a new contact is safe to create.
// ex: an extraction (see billparse.js).
// -> { contactId } | { create: { name, email, address, taxNumber } } | { flag, name, similarId? }
export function resolveSupplier(company, ex) {
  const name = clean(ex.supplierName).slice(0, 120);
  if (!name) return { flag: 'The supplier could not be read from the bill. Pick or add the contact yourself.', name: '' };
  const exact = exactContact(company, name);
  if (exact) return { contactId: exact.id };
  const similar = similarContact(company, name);
  if (similar) {
    if ([similar.name, similar.company].some((x) => x && legalKey(x) === legalKey(name))) return { contactId: similar.id }; // differs only by Ltd / Limited, case or punctuation
    return { flag: `The bill says "${name}", which is close to your contact "${similar.name}" but not the same. Use that contact, or add this one as new.`, name, similarId: similar.id };
  }
  if ((ex.unsure || []).includes('supplier')) return { flag: `The supplier name was not read with confidence: "${name}". Check it before adding the contact.`, name };
  return { create: { name, email: clean(ex.supplierEmail).slice(0, 200), address: String(ex.supplierAddress || '').trim().slice(0, 500), taxNumber: clean(ex.supplierTaxNumber).slice(0, 60) } };
}
