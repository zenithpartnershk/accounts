import test from 'node:test';
import assert from 'node:assert/strict';
import { createSync } from '../js/store/sync.js';
import { buildRawEmail, invoiceEmail, invoiceHtml, emailQueue, fillEmail } from '../js/core/email.js';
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
