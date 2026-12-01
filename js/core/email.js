import { formatAmount, toPlain } from './money.js';
import { lineEntered } from './tax.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = (s) => esc(s).replace(/\r?\n/g, '<br>');

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = (iso) => (iso ? `${+iso.slice(8, 10)} ${MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : '');

export function docTitle(inv) {
  if (inv.kind === 'sale') return inv.credit ? 'Credit Note' : 'Invoice';
  return inv.credit ? 'Supplier Credit' : 'Bill';
}

// One invoice as stand-alone HTML with inline styles. Used for the print view
// and as the email body, so both always look the same.
// logoSrc: where the logo image comes from. Print uses the stored data URI;
// email passes 'cid:logo' because mail clients drop embedded data images.
export function invoiceHtml(company, d, { logoSrc = company.settings.logo } = {}) {
  const { inv, totals } = d;
  const cur = inv.currency;
  const m = (v) => formatAmount(v, cur);
  const contact = company.contacts.find((c) => c.id === inv.contactId) || {};
  const rates = company.settings.taxRates;
  const taxed = (inv.taxMode || 'exclusive') !== 'none' && totals.tax !== 0;
  const td = 'padding:8px 6px;border-bottom:1px solid #e5e5e5;vertical-align:top';
  const num = td + ';text-align:right;white-space:nowrap';
  const th = 'padding:8px 6px;border-bottom:2px solid #222;text-align:left;font-size:12px;text-transform:uppercase;letter-spacing:.04em';

  const rows = inv.lines.map((l, i) => {
    const rate = rates.find((t) => t.id === l.taxRateId);
    return `<tr><td style="${td}">${nl(l.description)}</td><td style="${num}">${esc(l.qty)}</td><td style="${num}">${m(l.unitPrice || 0)}</td>${
      taxed ? `<td style="${num}">${rate ? esc(rate.rate) + '%' : ''}</td>` : ''}<td style="${num}">${m(lineEntered(l))}</td></tr>`;
  }).join('');

  const taxByRate = new Map();
  inv.lines.forEach((l, i) => { if (totals.lines[i].tax) taxByRate.set(l.taxRateId, (taxByRate.get(l.taxRateId) || 0) + totals.lines[i].tax); });
  const sumRow = (label, value, bold) =>
    `<tr><td style="padding:4px 6px;text-align:right${bold ? ';font-weight:bold;border-top:2px solid #222' : ''}">${label}</td><td style="padding:4px 6px;text-align:right;white-space:nowrap${bold ? ';font-weight:bold;border-top:2px solid #222' : ''}">${value}</td></tr>`;
  const sums = [
    taxed ? sumRow('Subtotal', m(totals.net)) : '',
    ...[...taxByRate].map(([id, v]) => { const r = rates.find((t) => t.id === id); return sumRow(`${esc(r?.name || 'Tax')} ${r ? esc(r.rate) + '%' : ''}${inv.taxMode === 'inclusive' ? ' (included)' : ''}`, m(v)); }),
    sumRow(`Total ${esc(cur)}`, m(totals.total), true),
    d.paid ? sumRow('Paid', m(d.paid)) : '',
    d.paid ? sumRow(`Amount due ${esc(cur)}`, m(d.outstanding), true) : '',
  ].join('');

  const s = company.settings;
  const meta = [
    ['Number', inv.number], ['Date', longDate(inv.date)], [inv.credit ? '' : 'Due', inv.credit ? '' : longDate(inv.dueDate)], ['Reference', inv.reference],
  ].filter(([k, v]) => k && v).map(([k, v]) => `<tr><td style="padding:2px 12px 2px 0;color:#666">${k}</td><td style="padding:2px 0">${esc(v)}</td></tr>`).join('');

  return `<div style="font-family:Inter,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.45;color:#222;max-width:760px">
<table style="width:100%;border-collapse:collapse"><tr>
<td style="vertical-align:top"><div style="font-size:26px;font-weight:bold;letter-spacing:.02em">${esc(docTitle(inv)).toUpperCase()}</div><table style="border-collapse:collapse;margin-top:10px">${meta}</table></td>
<td style="vertical-align:top;text-align:right">${logoSrc ? `<img src="${esc(logoSrc)}" alt="${esc(company.name)}" style="display:block;margin:0 0 10px auto;max-height:80px;max-width:260px;height:auto;width:auto">` : ''}<div style="font-size:16px;font-weight:bold">${esc(company.name)}</div><div style="color:#444">${nl(s.address)}</div>${s.taxNumber ? `<div style="color:#444">Tax no. ${esc(s.taxNumber)}</div>` : ''}</td>
</tr></table>
<div style="margin:22px 0 18px"><div style="color:#666;font-size:12px;text-transform:uppercase;letter-spacing:.04em">${inv.kind === 'sale' ? 'To' : 'From'}</div><div style="font-weight:bold">${esc(contact.company || contact.name)}</div>${contact.recipient ? `<div>Attn: ${esc(contact.recipient)}</div>` : ''}<div style="color:#444">${nl(contact.address)}</div></div>
<table style="width:100%;border-collapse:collapse"><thead><tr><th style="${th}">Description</th><th style="${th};text-align:right">Qty</th><th style="${th};text-align:right">Unit price</th>${taxed ? `<th style="${th};text-align:right">Tax</th>` : ''}<th style="${th};text-align:right">Amount</th></tr></thead><tbody>${rows}</tbody></table>
<table style="border-collapse:collapse;margin:12px 0 0 auto">${sums}</table>
${inv.paymentDetails && inv.kind === 'sale' && !inv.credit ? `<div style="margin-top:26px;padding:12px 14px;background:#f2f5f6;border-top:2px solid #222"><div style="color:#666;font-size:12px;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Payment details</div><div>${nl(inv.paymentDetails)}</div></div>` : ''}
${s.invoiceNotes && inv.kind === 'sale' ? `<div style="margin-top:26px;padding-top:12px;border-top:1px solid #e5e5e5;color:#444">${nl(s.invoiceNotes)}</div>` : ''}
</div>`;
}

export const DEFAULT_EMAIL = {
  subject: '[Type] [Number] from [Company]',
  body: 'Hi [Contact],\n\nPlease find [Type] [Number] for [Currency] [Total] below. It is due on [Due Date].\n\nThanks,\n[Company]',
};

export function fillEmail(text, company, d) {
  const inv = d.inv;
  const contact = company.contacts.find((c) => c.id === inv.contactId) || {};
  const v = {
    type: docTitle(inv).toLowerCase(), number: inv.number || '', company: company.name, contact: contact.recipient || contact.name || '', recipient: contact.recipient || '', 'contact company': contact.company || contact.name || '',
    currency: inv.currency, total: formatAmount(d.totals.total, inv.currency), 'due date': longDate(inv.dueDate), date: longDate(inv.date), reference: inv.reference || '',
    'amount due': formatAmount(d.outstanding, inv.currency),
  };
  return String(text || '').replace(/\[([a-z ]+)\]/gi, (all, k) => (k.toLowerCase() in v ? v[k.toLowerCase()] : all));
}

const b64 = (str) => {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const header = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const noBreaks = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();

// RFC 5322 message, base64url encoded the way the Gmail API wants it.
// inline: [{ cid, mime, base64 }] images the HTML refers to as src="cid:<cid>".
export function buildRawEmail({ to, cc, bcc, subject, html, inline = [] }) {
  const wrap = (s) => s.replace(/(.{76})/g, '$1\r\n');
  const htmlPart = ['Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(html))];
  const boundary = 'ledger-rel-' + inline.length + '-' + html.length.toString(36);
  const body = !inline.length ? htmlPart : [
    `Content-Type: multipart/related; boundary="${boundary}"`, '',
    `--${boundary}`, ...htmlPart,
    ...inline.flatMap((p) => [`--${boundary}`, `Content-Type: ${noBreaks(p.mime)}`, 'Content-Transfer-Encoding: base64',
      `Content-ID: <${noBreaks(p.cid)}>`, 'Content-Disposition: inline', '', wrap(p.base64.replace(/\s+/g, ''))]),
    `--${boundary}--`,
  ];
  const lines = [
    `To: ${noBreaks(to)}`,
    cc ? `Cc: ${noBreaks(cc)}` : null,
    bcc ? `Bcc: ${noBreaks(bcc)}` : null,
    `Subject: ${header(noBreaks(subject))}`,
    'MIME-Version: 1.0',
    ...body,
  ].filter((l) => l !== null);
  return b64(lines.join('\r\n')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function invoiceEmail(company, d) {
  const contact = company.contacts.find((c) => c.id === d.inv.contactId) || {};
  const tpl = { ...DEFAULT_EMAIL, ...(company.settings.email || {}) };
  const message = `<div style="font-family:Inter,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#222;margin-bottom:28px">${nl(fillEmail(tpl.body, company, d))}</div>`;
  const logo = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(company.settings.logo || '');
  return {
    to: contact.email || '', bcc: tpl.bccSelf || '',
    subject: fillEmail(tpl.subject, company, d).replace(/^./, (c) => c.toUpperCase()),
    html: message + invoiceHtml(company, d, { logoSrc: logo ? 'cid:logo' : null }),
    inline: logo ? [{ cid: 'logo', mime: logo[1], base64: logo[2] }] : [],
  };
}

// Which invoices should go out now. Old catch-up invoices wait for a click
// rather than landing in a client's inbox in a burst.
export const AUTO_SEND_MAX_AGE_DAYS = 7;
export function emailQueue(company, analysis, todayStr, daysBetween) {
  const auto = [], held = [];
  for (const inv of company.invoices) {
    if (!inv.emailPending || inv.sentAt || inv.status !== 'approved') continue;
    const d = analysis.docs.get(inv.id);
    const hasEmail = !!company.contacts.find((c) => c.id === inv.contactId)?.email;
    (hasEmail && daysBetween(inv.date, todayStr) <= AUTO_SEND_MAX_AGE_DAYS ? auto : held).push(d);
  }
  return { auto, held };
}
