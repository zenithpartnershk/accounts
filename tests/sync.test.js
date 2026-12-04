import test from 'node:test';
import assert from 'node:assert/strict';
import { createSync } from '../js/store/sync.js';
import { buildRawEmail, invoiceEmail, invoiceHtml, emailQueue, fillEmail } from '../js/core/email.js';
import { makePdf } from '../js/core/pdf.js';
import { analyse } from '../js/core/posting.js';
import { daysBetween } from '../js/core/reports.js';
import { newCompany } from '../js/store/schema.js';

// In-memory stand-in for Google Drive.
function fakeDrive() {
  const files = new Map();
  let n = 0;
  const put = (f) => { f.headRevisionId = 'rev' + ++n; f.modifiedTime = '2026-12-01T00:00:00Z'; files.set(f.id, f); return { ...f }; };
  return {
    files,
    ensureFolder: async (name, parent = 'root') => {
      const hit = [...files.values()].find((f) => f.folder && f.name === name && f.parent === parent);
      return (hit || put({ id: 'd' + ++n, name, parent, folder: true })).id;
    },
    listCompanyFiles: async (folderId) => [...files.values()].filter((f) => !f.folder && f.parent === folderId).map((f) => ({ ...f })),
    createFile: async (parent, name, companyId, body) => put({ id: 'f' + ++n, name, parent, body, appProperties: { companyId } }),
    updateFile: async (id, name, body) => put({ ...files.get(id), name, body }),
    getFile: async (id) => (files.has(id) ? { ...files.get(id) } : null),
    download: async (id) => JSON.parse(files.get(id).body),
    copyFile: async (id, parent, name) => put({ ...files.get(id), id: 'c' + ++n, parent, name, appProperties: {} }),
  };
}
function device(drive, day = '2026-12-01') {
  const store = new Map();
  const clock = { day };
  const sync = createSync({ drive, meta: { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v); } }, today: () => clock.day });
  return { sync, clock };
}

test('sync: first save creates the file, clean saves do nothing', async () => {
  const drive = fakeDrive(), a = device(drive), c = newCompany({ name: 'Co' });
  assert.equal((await a.sync.push(c)).status, 'saved');
  const file = [...drive.files.values()].find((f) => f.appProperties?.companyId === c.id);
  assert.equal(file.name, 'Co.json');
  assert.equal(JSON.parse(file.body).id, c.id);
  assert.equal((await a.sync.push(c)).status, 'clean');
  assert.equal((await a.sync.pull(c)).status, 'same');
});

test('sync: changes travel between two devices', async () => {
  const drive = fakeDrive(), a = device(drive), b = device(drive), c = newCompany({ name: 'Co' });
  await a.sync.push(c);
  const [remote] = await b.sync.listRemote();
  assert.equal(remote.companyId, c.id);
  const onB = await b.sync.fetchRemote(remote.fileId);
  onB.contacts.push({ id: 'x', name: 'New' });
  await b.sync.markDirty(onB.id);
  assert.equal((await b.sync.push(onB)).status, 'saved');
  const pulled = await a.sync.pull(c);
  assert.equal(pulled.status, 'updated');
  assert.equal(pulled.company.contacts[0].name, 'New');
});

test('sync: edits on both sides are a conflict, never a silent overwrite', async () => {
  const drive = fakeDrive(), a = device(drive), b = device(drive), c = newCompany({ name: 'Co' });
  await a.sync.push(c);
  const onB = await b.sync.fetchRemote((await b.sync.listRemote())[0].fileId);
  onB.name = 'B edit';
  await b.sync.markDirty(onB.id);
  await b.sync.push(onB);

  const mine = { ...c, name: 'A edit' };
  await a.sync.markDirty(c.id);
  assert.equal((await a.sync.push(mine)).status, 'conflict');
  assert.equal((await a.sync.pull(mine)).status, 'conflict');
  const file = () => [...drive.files.values()].find((f) => f.appProperties?.companyId === c.id);
  assert.equal(JSON.parse(file().body).name, 'B edit');

  // keep mine
  assert.equal((await a.sync.push(mine, { force: true })).status, 'saved');
  assert.equal(JSON.parse(file().body).name, 'A edit');
  // or take theirs
  const taken = await b.sync.pull(onB, { force: true });
  assert.equal(taken.company.name, 'A edit');
});

test('sync: one backup copy per day, taken before overwriting', async () => {
  const drive = fakeDrive(), a = device(drive), c = newCompany({ name: 'Co' });
  await a.sync.push(c);
  const backups = () => [...drive.files.values()].filter((f) => f.id.startsWith('c'));
  for (const name of ['v2', 'v3']) { await a.sync.markDirty(c.id); await a.sync.push({ ...c, name }); }
  assert.equal(backups().length, 1);
  assert.equal(JSON.parse(backups()[0].body).name, 'Co'); // state before the day's first overwrite
  a.clock.day = '2026-12-02';
  await a.sync.markDirty(c.id);
  await a.sync.push({ ...c, name: 'v4' });
  assert.equal(backups().length, 2);
  assert.equal(backups()[1].name, 'v4 2026-12-02.json');
});

test('sync: a file deleted from Drive is created again', async () => {
  const drive = fakeDrive(), a = device(drive), c = newCompany({ name: 'Co' });
  await a.sync.push(c);
  for (const [id, f] of drive.files) if (!f.folder) drive.files.delete(id);
  assert.equal((await a.sync.pull(c)).status, 'absent');
  assert.equal((await a.sync.push(c)).status, 'saved');
  assert.equal([...drive.files.values()].filter((f) => !f.folder).length, 1);
});

function mailCompany() {
  const c = newCompany({ name: 'Zed & Co' });
  c.contacts.push({ id: 'k', name: 'Café <b>Olé</b>', email: 'ap@example.com', address: '1 Road' }, { id: 'n', name: 'No Mail' });
  const sales = c.accounts.find((a) => a.code === '4000').id;
  const inv = (o) => ({ kind: 'sale', credit: false, contactId: 'k', date: '2026-12-01', dueDate: '2026-12-15', currency: 'HKD', rate: '1', status: 'approved', taxMode: 'none',
    lines: [{ description: 'Retainer <script>x</script>', qty: '1', unitPrice: 2000000, accountId: sales }], ...o });
  c.invoices.push(inv({ id: 'a', number: 'INV-0001', emailPending: true }), inv({ id: 'b', number: 'INV-0002', emailPending: true, date: '2026-10-01' }),
    inv({ id: 'c', number: 'INV-0003', emailPending: true, contactId: 'n' }), inv({ id: 'd', number: 'INV-0004', emailPending: true, sentAt: 'x' }),
    inv({ id: 'e', number: 'INV-0005', emailPending: true, status: 'draft' }), inv({ id: 'f', number: 'INV-0006' }));
  return c;
}

test('email: content is escaped and filled in', () => {
  const c = mailCompany(), d = analyse(c).docs.get('a');
  const html = invoiceHtml(c, d);
  assert.ok(html.includes('Retainer &lt;script&gt;x&lt;/script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('Café &lt;b&gt;Olé&lt;/b&gt;'));
  assert.ok(html.includes('20,000.00'));
  const mail = invoiceEmail(c, d);
  assert.equal(mail.to, 'ap@example.com');
  assert.equal(mail.subject, 'Invoice INV-0001 from Zed & Co');
  assert.ok(mail.html.includes('for HKD 20,000.00'));
  assert.ok(mail.html.includes('due on 15 Dec 2026'));
  assert.equal(fillEmail('[Unknown] [number]', c, d), '[Unknown] INV-0001');
});

test('email: raw message decodes to a valid MIME mail', () => {
  const raw = buildRawEmail({ to: 'a@example.com', bcc: 'me@example.com', subject: 'Facture café\r\nBcc: evil@example.com', html: '<p>héllo</p>'.repeat(20) });
  assert.match(raw, /^[A-Za-z0-9_-]+$/);
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const [head, body] = text.split('\r\n\r\n');
  assert.ok(head.startsWith('To: a@example.com\r\nBcc: me@example.com\r\nSubject: =?UTF-8?B?'));
  assert.equal(head.match(/^Bcc:/gm).length, 1); // header injection through the subject is not possible
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), '<p>héllo</p>'.repeat(20));
});

test('email: only fresh, approved, unsent invoices with an address go out by themselves', () => {
  const c = mailCompany();
  const q = emailQueue(c, analyse(c), '2026-12-03', daysBetween);
  assert.deepEqual(q.auto.map((d) => d.inv.id), ['a']);
  assert.deepEqual(q.held.map((d) => d.inv.id).sort(), ['b', 'c']);
});

// ---- rates, logo, payment details ----
import { getRate } from '../js/store/rates.js';
import { runRecurring as runRec, pickPaymentProfile } from '../js/core/recurring.js';
import { migrate as migrateDoc } from '../js/store/schema.js';

function rateDeps(replies, today = '2026-12-01') {
  const calls = [], store = new Map();
  return {
    calls, store,
    fetchJson: async (url) => { calls.push(url); const hit = Object.entries(replies).find(([k]) => url.includes(k)); if (!hit) throw new Error('blocked'); return hit[1]; },
    cache: { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v); } },
    today: () => today,
  };
}

test('rates: dated rate, cached after the first fetch', async () => {
  const d = rateDeps({ 'frankfurter.dev/v1/2026-11-27?base=USD': { base: 'USD', date: '2026-11-27', rates: { HKD: 7.7812, EUR: 0.9 } } });
  const r = await getRate('USD', 'HKD', '2026-11-27', d);
  assert.equal(r.rate, '7.7812');
  assert.match(r.note, /European Central Bank rate for 2026-11-27/);
  await getRate('USD', 'EUR', '2026-11-27', d);
  assert.equal(d.calls.length, 1);
  assert.deepEqual(await getRate('HKD', 'HKD', '2026-11-27', d), { rate: '1', date: '2026-11-27', source: '', note: '' });
});

test('rates: second address, wider source for missing currencies, and total failure', async () => {
  const d = rateDeps({ 'frankfurter.app/latest?from=USD': { rates: { HKD: 7.8 }, date: '2026-11-30' } });
  assert.equal((await getRate('USD', 'HKD', '2026-12-01', d)).rate, '7.8');

  const e = rateDeps({
    'frankfurter.dev/v1/2026-11-20?base=USD': { date: '2026-11-20', rates: { HKD: 7.78 } },
    'open.er-api.com/v6/latest/USD': { result: 'success', time_last_update_unix: 1796083200, rates: { HKD: 7.79, AED: 3.6725 } },
  });
  const aed = await getRate('USD', 'AED', '2026-11-20', e);
  assert.equal(aed.rate, '3.6725');
  assert.match(aed.note, /latest rate .* none found for 2026-11-20/);
  assert.equal((await getRate('USD', 'HKD', '2026-11-20', e)).rate, '7.78'); // dated source still wins where it has the currency

  assert.equal(await getRate('USD', 'HKD', '2026-11-27', rateDeps({})), null);
  const future = rateDeps({ 'frankfurter.dev/v1/latest?base=USD': { date: '2026-12-01', rates: { HKD: 7.77 } } });
  assert.equal((await getRate('USD', 'HKD', '2027-03-01', future)).rate, '7.77');
});

test('repeating invoice: day rate, payment details by currency', () => {
  const c = newCompany({ name: 'Co', baseCurrency: 'HKD' });
  c.contacts.push({ id: 'k', name: 'Client' });
  c.settings.paymentProfiles = [{ id: 'any', name: 'HKD bank', currency: '', text: 'HSBC 123' }, { id: 'usd', name: 'USD bank', currency: 'USD', text: 'Citi 999' }];
  assert.equal(pickPaymentProfile(c, 'USD').id, 'usd');
  assert.equal(pickPaymentProfile(c, 'EUR').id, 'any');
  const sales = c.accounts.find((a) => a.code === '4000').id;
  const tpl = (o) => ({ kind: 'sale', contactId: 'k', currency: 'USD', rate: '7.8', taxMode: 'none', dueDays: 7, reference: '', lines: [{ description: 'R', qty: '1', unitPrice: 100000, accountId: sales }], ...o });
  c.recurring.push({ id: 'live', active: true, unit: 'month', every: 1, nextDate: '2026-11-01', anchorDay: 1, createAs: 'approved', template: tpl({}) });
  c.recurring.push({ id: 'fixed', active: true, unit: 'month', every: 1, nextDate: '2026-11-01', anchorDay: 1, createAs: 'approved', template: tpl({ rateMode: 'fixed', paymentProfileId: 'none' }) });
  c.recurring.push({ id: 'bill', active: true, unit: 'month', every: 1, nextDate: '2026-11-01', anchorDay: 1, createAs: 'draft', template: tpl({ kind: 'bill' }) });
  let n = 0;
  runRec(c, '2026-11-15', () => 'x' + ++n, (cur, date) => (cur === 'USD' && date === '2026-11-01' ? '7.7701' : undefined));
  const [live, fixed, bill] = c.invoices;
  assert.equal(live.rate, '7.7701');
  assert.equal(live.paymentDetails, 'Citi 999');
  assert.equal(fixed.rate, '7.8');
  assert.equal(fixed.paymentDetails, undefined);
  assert.equal(bill.paymentDetails, undefined);
});

test('invoice shows logo and payment details; email carries the logo inline', () => {
  const c = mailCompany();
  c.settings.email = { sendAs: 'body' };      // the in-the-email choice keeps the logo inline
  c.settings.logo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
  c.invoices[0].paymentDetails = 'Bank: HSBC\nAccount: 123-456 <b>';
  const d = analyse(c).docs.get('a');
  const page = invoiceHtml(c, d);
  assert.ok(page.includes('<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="'));
  assert.ok(page.includes('Payment details'));
  assert.ok(page.includes('Bank: HSBC<br>Account: 123-456 &lt;b&gt;'));
  const mail = invoiceEmail(c, d);
  assert.ok(mail.html.includes('src="cid:logo"') && !mail.html.includes('data:image'));
  const text = Buffer.from(buildRawEmail(mail), 'base64url').toString('utf8');
  const boundary = /boundary="([^"]+)"/.exec(text)[1];
  const parts = text.split('--' + boundary);
  assert.equal(parts.length, 4); // preamble, html, image, closing
  assert.match(parts[2], /Content-Type: image\/png[\s\S]*Content-ID: <logo>[\s\S]*iVBORw0KGgoAAAANSUhEUg==/);
  assert.ok(Buffer.from(parts[1].split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8').includes('cid:logo'));
  // credit notes carry no payment box
  c.invoices[0].credit = true;
  assert.ok(!invoiceHtml(c, analyse(c).docs.get('a')).includes('Payment details'));
});

test('schema: version 1 files gain the new settings', () => {
  const old = newCompany({ name: 'Old' });
  old.schemaVersion = 1; delete old.settings.paymentProfiles; delete old.settings.logo;
  const up = migrateDoc(old);
  assert.equal(up.schemaVersion, 2);
  assert.deepEqual(up.settings.paymentProfiles, []);
  assert.equal(up.settings.logo, null);
});

test('pdf: a valid file with one page per picture and a correct index', () => {
  const jpeg = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7) % 256);
  const bytes = makePdf([{ jpeg: jpeg(300), width: 1190, height: 1684 }, { jpeg: jpeg(41), width: 1190, height: 1684 }]);
  const text = Buffer.from(bytes).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4') && text.trimEnd().endsWith('%%EOF'));
  assert.match(text, /\/Type \/Pages \/Kids \[3 0 R 6 0 R\] \/Count 2/);
  // every index entry points at its own object
  const start = +/startxref\n(\d+)/.exec(text)[1];
  assert.ok(text.slice(start).startsWith('xref\n0 9\n'));
  const entries = [...text.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => +m[1]);
  assert.equal(entries.length, 8);
  entries.forEach((off, i) => assert.ok(text.slice(off).startsWith(`${i + 1} 0 obj`), `object ${i + 1}`));
  // the picture bytes are stored untouched, with the right length
  assert.ok(bytes.length > 341);
  assert.throws(() => makePdf([]));
});

test('email: a PDF travels as a named attachment, unchanged, and a hostile name cannot add headers', () => {
  const pdf = makePdf([{ jpeg: Uint8Array.from([255, 216, 255, 217]), width: 2, height: 2 }]);
  const b64 = Buffer.from(pdf).toString('base64');
  const raw = buildRawEmail({ to: 'a@x.com', subject: 'Invoice', html: '<p>See attached</p>', attachments: [{ name: 'Invoice INV-0001.pdf"\r\nBcc: evil@x.com', mime: 'application/pdf', base64: b64 }] });
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  assert.match(text, /Content-Type: multipart\/mixed; boundary="([^"]+)"/);
  assert.equal(text.match(/^Bcc:/gm), null);
  assert.match(text, /Content-Disposition: attachment; filename="Invoice INV-0001\.pdf_ Bcc_ evil_x\.com"/);
  const boundary = /multipart\/mixed; boundary="([^"]+)"/.exec(text)[1];
  const parts = text.split('--' + boundary);
  assert.equal(parts.length, 4);                       // preamble, message, attachment, closing
  const attached = Buffer.from(parts[2].split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64');
  assert.ok(attached.equals(Buffer.from(pdf)));
  // with a logo as well: related message inside mixed
  const both = Buffer.from(buildRawEmail({ to: 'a@x.com', subject: 's', html: '<img src="cid:logo">', inline: [{ cid: 'logo', mime: 'image/png', base64: 'iVBORw0=' }], attachments: [{ name: 'a.pdf', mime: 'application/pdf', base64: b64 }] }), 'base64url').toString('utf8');
  assert.match(both, /multipart\/mixed[\s\S]*multipart\/related[\s\S]*Content-ID: <logo>[\s\S]*application\/pdf/);
});
