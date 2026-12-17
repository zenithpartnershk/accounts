// User acceptance run: drives every feature area in a real browser, one named
// step at a time. A failed step is recorded and the run carries on, so one run
// shows everything that is broken. Google and the rate service are stand-ins.
// Usage: node tests/e2e/uat.mjs   (SHOTS=dir saves a screenshot per failure)
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('../../', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    const path = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
    const file = join(root, path === '/' ? 'index.html' : path);
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}/`;
const shots = process.env.SHOTS;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
let promptText = '', lastDialog = '';
page.on('dialog', (d) => { lastDialog = d.message(); d.accept(promptText); });

// ---- stand-ins for outside services ----
await page.route(/frankfurter\.(dev|app)|open\.er-api\.com/, (route) =>
  route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ base: 'USD', date: '2026-11-30', rates: { HKD: 7.8, EUR: 0.9 } }) }));

// Google sign-in script: hands out a token straight away.
await page.route('https://accounts.google.com/gsi/client', (route) => route.fulfill({ contentType: 'text/javascript', body: `
  window.google = { accounts: { oauth2: {
    initTokenClient(cfg) { return { callback: cfg.callback, requestAccessToken() { setTimeout(() => this.callback({ access_token: 'tok', expires_in: 3600, scope: cfg.scope }), 0); } }; },
    hasGrantedAllScopes: (r, s) => r.scope.includes(s), revoke() {},
  } } };` }));

// A tiny Google Drive.
const drive = { files: new Map(), n: 0, mail: [], fetched: [] };
const put = (f) => { f.headRevisionId = 'rev' + ++drive.n; f.modifiedTime = new Date().toISOString(); drive.files.set(f.id, f); return f; };
const pub = (f) => ({ id: f.id, name: f.name, headRevisionId: f.headRevisionId, modifiedTime: f.modifiedTime, trashed: false, appProperties: f.appProperties || {} });
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
function parts(req) {
  const buf = req.postDataBuffer();
  const b = /boundary=(.+)$/.exec(req.headers()['content-type'])[1];
  const text = buf.toString('latin1');
  const segs = text.split('--' + b).slice(1, -1).map((s) => s.replace(/^\r\n/, '').replace(/\r\n$/, ''));
  const body = (s) => s.slice(s.indexOf('\r\n\r\n') + 4);
  return { meta: JSON.parse(Buffer.from(body(segs[0]), 'latin1').toString('utf8')), data: Buffer.from(body(segs[1]), 'latin1') };
}
await page.route(/https:\/\/www\.googleapis\.com\/.*/, async (route) => {
  const req = route.request(), u = new URL(req.url()), method = req.method();
  const json = (o, status = 200) => route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(o) });
  if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
  if (req.headers().authorization !== 'Bearer tok') return json({ error: 'auth' }, 401);
  const id = /\/files\/([^/?]+)/.exec(u.pathname)?.[1];
  if (u.pathname === '/drive/v3/files' && method === 'GET') {
    const q = u.searchParams.get('q');
    const name = /name='((?:[^'\\]|\\.)*)'/.exec(q)?.[1], parent = /'([^']+)' in parents/.exec(q)?.[1], folder = /mimeType='application\/vnd.google-apps.folder'/.test(q);
    return json({ files: [...drive.files.values()].filter((f) => (!name || f.name === name) && (!parent || f.parent === parent) && !!f.folder === folder).map(pub) });
  }
  if (u.pathname === '/drive/v3/files' && method === 'POST') { const m = req.postDataJSON(); return json(pub(put({ id: 'd' + ++drive.n, name: m.name, parent: m.parents[0], folder: true }))); }
  if (u.pathname === '/upload/drive/v3/files' && method === 'POST') { const { meta, data } = parts(req); return json(pub(put({ id: 'f' + ++drive.n, name: meta.name, parent: meta.parents[0], mime: meta.mimeType, appProperties: meta.appProperties, data }))); }
  if (u.pathname.startsWith('/upload/drive/v3/files/') && method === 'PATCH') { const { meta, data } = parts(req); return json(pub(put({ ...drive.files.get(id), name: meta.name, data }))); }
  if (u.pathname.endsWith('/copy')) { const m = req.postDataJSON(); return json(pub(put({ ...drive.files.get(id), id: 'c' + ++drive.n, name: m.name, parent: m.parents[0], appProperties: {} }))); }
  if (id && method === 'GET') {
    const f = drive.files.get(id);
    if (!f) return json({ error: 'gone' }, 404);
    if (u.searchParams.get('alt') === 'media') drive.fetched.push(id);
    if (u.searchParams.get('alt') === 'media') return route.fulfill({ headers: CORS, contentType: f.mime || 'application/json', body: f.data });
    return json(pub(f));
  }
  return json({ error: 'unhandled ' + method + ' ' + u.pathname }, 500);
});
await page.route('https://gmail.googleapis.com/**', (route) => {
  if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
  drive.mail.push(Buffer.from(route.request().postDataJSON().raw, 'base64url').toString('utf8'));
  return route.fulfill({ headers: CORS, contentType: 'application/json', body: '{"id":"m1"}' });
});

// ---- helpers ----
const results = [];
async function step(name, fn) {
  const before = errors.length;
  try {
    await fn();
    if (errors.length > before) throw new Error('console error: ' + errors.slice(before).join(' | '));
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, why: String(e.message || e).split('\n').slice(0, 30).join(' ') });
    if (shots) await page.screenshot({ path: `${shots}/uat-${results.length}.png`, fullPage: true }).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {}); // close any open dialog so the next step starts clean
  }
}
// Go to a page. If the page being left holds unsaved work the app asks first; the run always chooses to leave.
const go = async (hash) => {
  const target = '#/' + hash;
  if (await page.evaluate((h) => location.hash === h, target)) { await page.locator('.page h1').first().waitFor(); return; }
  await page.goto(url + target);
  // Either the app applies the move, or it asks about unsaved work on the page being left: then say Leave.
  await page.waitForFunction((h) => document.body.dataset.route === h || !!document.querySelector('[role=alertdialog]'), target);
  const leave = page.getByRole('alertdialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Leave' });
  if (await leave.isVisible()) {
    await leave.click();
    await page.waitForFunction((h) => document.body.dataset.route === h, target);
  }
  await page.locator('.page h1').first().waitFor();
};
// A sent message (what the fake Gmail captured), split into headers, message text and the PDF attachment.
const decodeMail = (text) => {                     // the fake Gmail has already undone the outer encoding
  const boundary = /multipart\/mixed; boundary="([^"]+)"/.exec(text)?.[1];
  const parts = boundary ? text.split('--' + boundary) : [];
  const body = (part) => part.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n/g, '');
  return {
    text, head: text.split('\r\n\r\n')[0],
    message: parts[1] ? Buffer.from(body(parts[1]), 'base64').toString('utf8') : '',
    pdf: parts[2] ? Buffer.from(body(parts[2]), 'base64') : null,
    pdfHead: parts[2] ? parts[2].split('\r\n\r\n')[0] : '',
  };
};
// Open PDF bytes with the app's own copy of pdf.js and report pages, text-free ink on page 1 and its size.
const inspectPdf = (bytes, images = false) => page.evaluate(async ([b64, images]) => {
  const pdfjs = await import('/vendor/pdfjs/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
  const doc = await pdfjs.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false }).promise;
  const inkOf = async (n, scale) => {
    const pg = await doc.getPage(n);
    const vp = pg.getViewport({ scale });
    const canvas = document.createElement('canvas'); canvas.width = vp.width; canvas.height = vp.height;
    await pg.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    const px = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0; for (let i = 0; i < px.length; i += 4) if (px[i] < 128) ink++;
    return { ink, w: Math.round(vp.width), h: Math.round(vp.height), png: images ? canvas.toDataURL('image/png') : '' };
  };
  const first = await inkOf(1, 1);
  const all = images ? await Promise.all(Array.from({ length: doc.numPages }, (_, i) => inkOf(i + 1, 1.2))) : [];
  return { pages: doc.numPages, ink: first.ink, w: first.w, h: first.h, images: all.map((x) => x.png) };
}, [bytes.toString('base64'), images]);
// Answer an in-app question, returning its text.
const answer = async (button, pg = page) => {
  const q = pg.getByRole('alertdialog');
  await q.waitFor();
  const text = await q.innerText();
  await q.getByRole('button', { name: button, exact: true }).click();
  await q.waitFor({ state: 'detached' });
  return text;
};
const more = async (item, pg = page) => { await pg.getByRole('button', { name: 'More' }).click(); await pg.getByRole('button', { name: item, exact: true }).click(); };
const field = (label, scope = page) => scope.locator('label.field', { has: page.locator('.label', { hasText: new RegExp(`^${label}`) }) }).locator('input, select, textarea').first();
const dialog = () => page.getByRole('dialog');
const toast = (text) => page.locator('.toast', { hasText: text }).last().waitFor();
const errorToast = (text) => page.locator('.toast.error', { hasText: text }).last().waitFor();
const line = (i) => page.locator('.lines-table tbody tr').nth(i);
async function fillLine(i, { desc, qty, price, account, tax }) {
  if (desc !== undefined) await line(i).locator('input').nth(0).fill(desc);
  if (qty !== undefined) await line(i).locator('input').nth(1).fill(qty);
  if (price !== undefined) { await line(i).locator('input').nth(2).fill(price); await line(i).locator('input').nth(2).blur(); }
  if (account) await line(i).locator('select').nth(0).selectOption({ label: account });
  if (tax) await line(i).locator('select').nth(1).selectOption({ label: tax });
}
const totalText = () => page.locator('.totals').innerText();
const reportText = async (name) => { await go('reports/' + name); return page.locator('.report-table').innerText(); };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const TODAY = iso(new Date());
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d); };
async function newDoc(path, { contact, date, lines, currency, taxMode }) {
  await go(path);
  if (contact) {
    const sel = field(path.startsWith('sales') ? 'To' : 'From');
    if (await sel.locator('option', { hasText: new RegExp(`^${contact}$`) }).count()) await sel.selectOption({ label: contact });
    else {
      await sel.selectOption('+');
      const form = page.getByRole('dialog', { name: 'New contact' });
      await form.locator('label.field', { hasText: 'Name' }).first().locator('input').fill(contact);
      await form.getByRole('button', { name: 'Save' }).click();
      await page.waitForFunction((c) => [...document.querySelectorAll('label.field select')].some((s) => s.selectedOptions[0]?.textContent === c), contact);
    }
  }
  if (date) await field('Date').fill(date);
  if (currency) await field('Currency').selectOption(currency);
  if (taxMode) await field('Amounts are').selectOption(taxMode);
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) await page.getByRole('button', { name: 'Add line' }).click();
    await fillLine(i, lines[i]);
  }
}
const approve = async () => { await page.getByRole('button', { name: 'Approve' }).click(); await toast('Approved'); };
const docNumber = async () => { await page.locator('.page h1', { hasText: /[A-Z]+-\d+/ }).waitFor(); return (await page.locator('.page h1').innerText()).match(/([A-Z]+-\d+)/)?.[1]; };

try {
  await page.goto(url);

  // ============ setup ============
  await step('Create company with April year start', async () => {
    await field('Name').fill('UAT Co');
    await field('Financial year starts').selectOption('4');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.getByRole('heading', { name: 'UAT Co' }).waitFor();
    assert.equal(await page.locator('.chart').count(), 0);       // no charts until there is something to chart
    assert.equal(await page.locator('.start li').count(), 5);    // a getting-started list instead
    assert.equal(await page.locator('.start li.done').count(), 0);
  });

  await step('Settings: tax rate, company details, numbering', async () => {
    await go('settings');
    await page.getByRole('button', { name: 'Add tax rate' }).click();
    const row = page.locator('.card', { hasText: 'Tax rates' }).locator('tbody tr').first();
    await row.locator('input').nth(0).fill('GST');
    await row.locator('input').nth(1).fill('10');
    await field('Address').fill('1 Test Road\nHong Kong');
    await field('Invoice prefix').fill('UAT-');
    await field('Next invoice number').fill('100');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await toast('Settings saved');
  });

  await step('Settings: bad tax rate is refused', async () => {
    await page.getByRole('button', { name: 'Add tax rate' }).click();
    await page.getByRole('button', { name: 'Save settings' }).click();
    await errorToast('Each tax rate needs a name');
    await go('dashboard'); await go('settings'); // discard the unsaved row
    assert.equal(await page.locator('.card', { hasText: 'Tax rates' }).locator('tbody tr').count(), 1);
  });

  await step('Bank accounts in two currencies', async () => {
    for (const [name, cur] of [['HKD Main', 'HKD'], ['USD Account', 'USD']]) {
      await go('bank');
      await page.locator('.page-head').getByRole('button', { name: 'Add bank account' }).click();
      await field('Name', dialog()).fill(name);
      await field('Currency', dialog()).selectOption(cur);
      await dialog().getByRole('button', { name: 'Save' }).click();
      await page.locator('.tile', { hasText: name }).waitFor();
    }
  });

  // ============ invoices ============
  let inv1;
  await step('Tax-exclusive invoice: totals, number from settings', async () => {
    await newDoc('sales/new', { contact: 'Client One', date: daysAgo(40), lines: [
      { desc: 'Design', qty: '2', price: '400', account: '4000 Sales', tax: 'GST 10%' },
      { desc: 'Hosting', qty: '1', price: '200', account: '4100 Other Revenue', tax: 'GST 10%' }] });
    assert.match(await totalText(), /Subtotal\s+1,000\.00[\s\S]*Tax\s+100\.00[\s\S]*Total HKD\s+1,100\.00/);
    await approve();
    inv1 = await docNumber();
    assert.equal(inv1, 'UAT-0100');
  });

  await step('Print view shows tax line and address', async () => {
    await more('Print / PDF');
    const sheet = await page.locator('.sheet').innerText();
    assert.match(sheet, /UAT Co[\s\S]*1 Test Road/);
    assert.match(sheet, /GST 10%\s+100\.00/);
    assert.match(sheet, /Total HKD\s+1,100\.00/);
  });

  await step('Part payments, then removing one', async () => {
    await go('sales');
    await page.locator('tr', { hasText: inv1 }).click();
    for (const amt of ['400', '700']) {
      await page.getByRole('button', { name: 'Record payment' }).click();
      await field('Amount \\(HKD\\)', dialog()).fill(amt);
      await field('Amount \\(HKD\\)', dialog()).blur();
      await dialog().getByRole('button', { name: 'Save' }).click();
      await toast('Recorded');
      await dialog().waitFor({ state: 'detached' });
    }
    await page.locator('.page-head .badge', { hasText: 'Paid' }).waitFor();
    await page.locator('.card', { hasText: 'Payments' }).locator('button.icon').last().click();
    await page.locator('.page-head .badge', { hasText: 'Overdue' }).waitFor(); // part paid and past due
    assert.match(await page.locator('.owing').innerText(), /700\.00/);
  });

  await step('Overpayment is refused', async () => {
    await page.getByRole('button', { name: 'Record payment' }).click();
    await field('Amount \\(HKD\\)', dialog()).fill('701');
    await field('Amount \\(HKD\\)', dialog()).blur();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await errorToast('more than the amount owing');
    await dialog().getByRole('button', { name: 'Cancel' }).click();
  });

  await step('Credit note applied to the invoice', async () => {
    await newDoc('sales/newcredit', { contact: 'Client One', date: daysAgo(30), lines: [{ desc: 'Goodwill', qty: '1', price: '200', account: '4000 Sales' }], taxMode: 'none' });
    await approve();
    assert.match(await docNumber(), /^CN-/);
    await go('sales');
    await page.locator('tr', { hasText: inv1 }).click();
    await page.getByRole('button', { name: 'Apply credit' }).click();
    await dialog().getByRole('button', { name: 'Apply' }).click();
    await toast('Credit applied');
    await page.waitForFunction(() => /500\.00/.test(document.querySelector('.owing')?.textContent || ''));
    await go('sales');
    await page.locator('tr', { hasText: 'CN-0001' }).getByText('Paid').waitFor();
  });

  await step('Void is blocked while payments exist; an editable approved invoice cannot drop below what is paid', async () => {
    await go('sales');
    await page.locator('tr', { hasText: inv1 }).click();
    await page.getByRole('button', { name: 'Void' }).click();
    await answer('Void it');
    await errorToast('Remove payments and credits first');
    await fillLine(0, { price: '10' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await errorToast('less than what has already been paid');
  });

  await step('Tax-inclusive invoice, copy, void, delete draft', async () => {
    await newDoc('sales/new', { contact: 'Client Two', date: daysAgo(5), taxMode: 'inclusive', lines: [{ desc: 'Workshop', qty: '1', price: '110', account: '4000 Sales', tax: 'GST 10%' }] });
    assert.match(await totalText(), /Subtotal\s+100\.00[\s\S]*Tax \(included\)\s+10\.00[\s\S]*Total HKD\s+110\.00/);
    await approve();
    const n = await docNumber();
    await more('Copy');
    await toast('Copied as a new draft');
    await page.getByRole('heading', { name: /^Invoice\s*Draft/ }).waitFor();
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('heading', { name: 'Invoices', exact: true }).waitFor();
    await page.locator('tr', { hasText: n }).click();
    await page.getByRole('button', { name: 'Void' }).click();
    await answer('Void it');
    await page.locator('.page-head .badge', { hasText: 'Void' }).waitFor();
    assert.ok(await field('Date').isDisabled());
  });

  await step('Approve needs a contact, a line account and a valid rate', async () => {
    await go('sales/new');
    await page.getByRole('button', { name: 'Approve' }).click();
    await errorToast('Pick a contact');
    await field('To').selectOption({ label: 'Client One' });
    await fillLine(0, { desc: 'x', price: '5' });
    await page.getByRole('button', { name: 'Approve' }).click();
    await errorToast('Every line needs an account');
    await field('Currency').selectOption('USD');
    await page.waitForFunction(() => [...document.querySelectorAll('label.field')].some((l) => /^Rate/.test(l.textContent) && l.querySelector('input').value === '7.8'));
    await field('Rate').fill('0');
    await fillLine(0, { account: '4000 Sales' });
    await page.getByRole('button', { name: 'Approve' }).click();
    await errorToast('Exchange rate must be above zero');
  });

  await step('Two bank accounts offered on one invoice; company and recipient printed', async () => {
    await go('settings');
    for (const [name, text] of [['HSBC HKD', 'HSBC 111-222'], ['FPS', 'FPS id 9988']]) {
      await page.getByRole('button', { name: 'Add payment details' }).click();
      const p = page.locator('.profile').last();
      await p.locator('input').first().fill(name);
      await p.locator('textarea').fill(text);
    }
    await page.getByRole('button', { name: 'Save settings' }).click();
    await toast('Settings saved');
    await go('contacts');
    await page.locator('tr', { hasText: 'Client Two' }).click();
    await field('Company name', dialog()).fill('Client Two Holdings Ltd');
    await field('Recipient first name', dialog()).fill('Mei');
    await field('Recipient last name', dialog()).fill('Wong');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.locator('tr', { hasText: 'Client Two Holdings Ltd' }).getByText('Mei Wong').waitFor();
    await newDoc('sales/new', { contact: 'Client Two', date: TODAY, lines: [{ desc: 'Advice', price: '50', account: '4000 Sales' }], taxMode: 'none' });
    const boxes = page.locator('.card', { hasText: 'Payment details' }).locator('input[type=checkbox]');
    assert.deepEqual([await boxes.nth(0).isChecked(), await boxes.nth(1).isChecked()], [true, true]); // both are for any currency
    assert.equal(await field('Shown on this invoice').inputValue(), 'HSBC HKD\nHSBC 111-222\n\nFPS\nFPS id 9988');
    await boxes.nth(1).uncheck();
    assert.equal(await field('Shown on this invoice').inputValue(), 'HSBC 111-222');
    await boxes.nth(1).check();
    await approve();
    await more('Print / PDF');
    const sheet = await page.locator('.sheet').innerText();
    assert.match(sheet, /Client Two Holdings Ltd\s+Attn: Mei Wong/);
    assert.match(sheet, /PAYMENT DETAILS\s+HSBC HKD\s+HSBC 111-222\s+FPS\s+FPS id 9988/i);
    await go('sales');
    await page.locator('tr', { hasText: 'Client Two' }).first().click();   // reopen: ticks and text are kept
    assert.deepEqual([await boxes.nth(0).isChecked(), await boxes.nth(1).isChecked()], [true, true]);
    await page.getByRole('button', { name: 'Void' }).click();              // keep later figures unchanged
    await answer('Void it');
    await page.locator('.page-head .badge', { hasText: 'Void' }).waitFor();
  });

  await step('Going from New invoice straight to New bill gives a bill', async () => {
    await go('sales/new');
    await fillLine(0, { desc: 'left over', price: '9' });
    await go('bills/new');
    assert.equal(await line(0).locator('input').nth(0).inputValue(), '');
    await page.locator('label.field .label', { hasText: /^From/ }).waitFor();
    assert.equal(await page.locator('.card', { hasText: 'Payment details' }).count(), 0);
  });

  // ============ bills and foreign currency ============
  await step('USD bill paid from the USD account at a different rate books an exchange gain', async () => {
    await newDoc('bills/new', { contact: 'US Vendor', date: daysAgo(20), currency: 'USD', lines: [{ desc: 'Licence', qty: '1', price: '100', account: '6350 Software and Subscriptions' }], taxMode: 'none' });
    await page.waitForFunction(() => [...document.querySelectorAll('label.field')].some((l) => /^Rate/.test(l.textContent) && l.querySelector('input').value === '7.8'));
    await approve();
    await page.getByRole('button', { name: 'Record payment' }).click();
    await field('Bank account', dialog()).selectOption({ label: 'USD Account (USD)' });
    await field('Rate today', dialog()).fill('7.7');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await toast('Recorded');
    await page.locator('.page-head .badge', { hasText: 'Paid' }).waitFor();
    const pnl = await reportText('pnl');
    assert.match(pnl, /Software and Subscriptions\s+780\.00/);
    assert.match(pnl, /Foreign Exchange Gain or Loss\s+\(10\.00\)/); // paid 770 for a 780 debt
  });

  await step('HKD bill paid from the USD account asks for the bank amount', async () => {
    await newDoc('bills/new', { contact: 'Local Vendor', date: daysAgo(10), lines: [{ desc: 'Printing', qty: '1', price: '780', account: '6200 Office Expenses', tax: 'GST 10%' }] });
    await approve();
    await page.getByRole('button', { name: 'Record payment' }).click();
    await field('Bank account', dialog()).selectOption({ label: 'USD Account (USD)' });
    const bankAmt = field('Amount in bank \\(USD\\)', dialog());
    await bankAmt.fill('110');
    await bankAmt.blur();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await toast('Recorded');
    await page.locator('.page-head .badge', { hasText: 'Paid' }).waitFor();
  });

  // ============ bank: spend, receive, transfer ============
  await step('Receive money (opening balance) and multi-line spend money', async () => {
    await go('bank'); await page.locator('.tile', { hasText: 'HKD Main' }).click();
    await page.getByRole('button', { name: 'Receive money' }).click();
    await field('Amounts are', dialog()).selectOption('none');
    await dialog().locator('.lines-table tbody tr').first().locator('input').nth(0).fill('Opening balance');
    await dialog().locator('.lines-table tbody tr').first().locator('input').nth(2).fill('50000');
    await dialog().locator('.lines-table tbody tr').first().locator('select').first().selectOption({ label: '3200 Opening Balances' });
    await dialog().getByRole('button', { name: 'Save' }).click();
    await toast('Saved');
    await dialog().waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Spend money' }).click();
    await dialog().getByRole('button', { name: 'Add line' }).click();
    const rows = dialog().locator('.lines-table tbody tr');
    await rows.nth(0).locator('input').nth(0).fill('Lunch'); await rows.nth(0).locator('input').nth(2).fill('110'); await rows.nth(0).locator('select').nth(0).selectOption({ label: '6500 General Expenses' }); await rows.nth(0).locator('select').nth(1).selectOption({ label: 'GST 10%' });
    await rows.nth(1).locator('input').nth(0).fill('Taxi'); await rows.nth(1).locator('input').nth(2).fill('90'); await rows.nth(1).locator('select').nth(0).selectOption({ label: '6400 Travel' });
    await rows.nth(1).locator('input').nth(2).blur();
    assert.match(await dialog().locator('.totals').innerText(), /Total HKD\s+200\.00/);
    await dialog().getByRole('button', { name: 'Save' }).click();
    await dialog().waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Account transactions' }).click();
    assert.match(await page.locator('table.grid tbody tr').first().innerText(), /Lunch[\s\S]*200\.00\s+50,200\.00/); // newest first; 400 already received from Client One, plus 50,000, less 200
  });

  await step('Edit then delete a spend money entry', async () => {
    await page.locator('table.grid tbody tr', { hasText: 'Lunch' }).click();
    await dialog().locator('.lines-table tbody tr').nth(1).locator('input').nth(2).fill('190');
    await dialog().locator('.lines-table tbody tr').nth(1).locator('input').nth(2).blur();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await dialog().waitFor({ state: 'detached' });
    await page.locator('table.grid tbody tr', { hasText: /300\.00\s*50,100\.00/ }).first().waitFor();
    await page.locator('table.grid tbody tr', { hasText: 'Lunch' }).click();
    await dialog().getByRole('button', { name: 'Delete' }).click();
    await dialog().waitFor({ state: 'detached' });
    assert.equal(await page.locator('table.grid tbody tr', { hasText: 'Lunch' }).count(), 0);
  });

  await step('Transfer HKD to USD keeps both balances right', async () => {
    await page.getByRole('button', { name: 'Transfer', exact: true }).click();
    await field('To', dialog()).selectOption({ label: 'USD Account (USD)' });
    await field('Amount sent', dialog()).fill('7800'); await field('Amount sent', dialog()).blur();
    await field('Amount received', dialog()).fill('1000'); await field('Amount received', dialog()).blur();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await toast('Transfer saved');
    await go('bank');
    assert.match(await page.locator('.tile', { hasText: 'HKD Main' }).innerText(), /42,600\.00/);            // 400 + 50,000 - 7,800
    assert.match(await page.locator('.tile', { hasText: 'USD Account' }).innerText(), /790\.00\s+USD/);      // 1,000 - 100 - 110
  });

  await step('Transfer to the same account is refused', async () => {
    await page.getByRole('button', { name: 'Transfer money' }).click();
    await field('To', dialog()).selectOption({ label: 'HKD Main (HKD)' });
    await field('Amount sent', dialog()).fill('5'); await field('Amount sent', dialog()).blur();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await errorToast('two different bank accounts');
    await dialog().getByRole('button', { name: 'Cancel' }).click();
  });

  // ============ statement import and reconcile ============
  await step('Import a statement with separate in/out columns and odd dates', async () => {
    await go('bank'); await page.locator('.tile', { hasText: 'HKD Main' }).click();
    await page.getByRole('button', { name: 'Import statement' }).click();
    const d = new Date(); d.setDate(d.getDate() - 3);
    const dmy = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
    await page.locator('input[type=file]').setInputFiles({ name: 's.csv', mimeType: 'text/csv', buffer: Buffer.from(
      `Date,Details,Money out,Money in,Balance\n${dmy},"CLIENT ONE, ${inv1}",,500.00,1\n${dmy},Bank charges,25.00,,2\nnot a date,broken,1,,3\n`) });
    await page.getByText('2 new lines').waitFor();
    await page.getByText(/1 row skipped/).waitFor();
    await dialog().getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByText('Reconcile (2)').waitFor();
  });

  await step('Reconcile: match to the invoice by number; code the charge with a suggested account', async () => {
    const one = page.locator('.recon', { hasText: 'CLIENT ONE' });
    await one.locator('.idea', { hasText: inv1 }).locator('input[type=checkbox]').check();
    await one.getByRole('button', { name: 'Record payment received' }).click();
    await page.getByText('Reconcile (1)').waitFor();
    const fee = page.locator('.recon', { hasText: 'Bank charges' });
    assert.equal(await field('Account', fee).evaluate((el) => el.selectedOptions[0].textContent), '6050 Bank Fees');
    await fee.getByRole('button', { name: 'Save and reconcile' }).click();
    await page.getByText('Reconcile (0)').waitFor();
    await go('sales');
    await page.locator('tr', { hasText: inv1 }).getByText('Paid').waitFor();
  });

  await step('Statement lines: unreconcile keeps the entry; an open line can be deleted', async () => {
    await go('bank'); await page.locator('.tile', { hasText: 'HKD Main' }).click();
    await page.getByRole('button', { name: 'Statement lines' }).click();
    await page.locator('tr', { hasText: 'Bank charges' }).getByRole('button', { name: 'Unreconcile' }).click();
    await page.locator('tr', { hasText: 'Bank charges' }).getByText('To do').waitFor();
    await page.getByRole('button', { name: /Reconcile \(1\)/ }).click();
    // the earlier entry is still in the books, so it is offered as a match
    await page.locator('.recon', { hasText: 'Bank charges' }).getByText('already in books').waitFor();
    await page.locator('.recon', { hasText: 'Bank charges' }).getByRole('button', { name: 'Match', exact: true }).last().click();
    await page.getByText('Reconcile (0)').waitFor();
  });

  // ============ journals, lock date ============
  await step('Manual journal must balance', async () => {
    await go('journals/new');
    await field('Narration').fill('Accrue audit fee');
    const rows = page.locator('.lines-table tbody tr');
    await rows.nth(0).locator('select').selectOption({ label: '6100 Professional Fees' });
    await rows.nth(0).locator('input').nth(1).fill('1000'); await rows.nth(0).locator('input').nth(1).blur();
    await rows.nth(1).locator('select').selectOption({ label: '2300 Accruals' });
    await rows.nth(1).locator('input').nth(2).fill('900'); await rows.nth(1).locator('input').nth(2).blur();
    await page.getByText('Out by').waitFor();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await errorToast('Debits and credits must be equal');
    await rows.nth(1).locator('input').nth(2).fill('1000'); await rows.nth(1).locator('input').nth(2).blur();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('heading', { name: 'Manual journals' }).waitFor();
    await page.locator('tr', { hasText: 'Accrue audit fee' }).waitFor();
  });

  await step('Lock date stops new, changed and deleted entries in the locked period', async () => {
    await go('settings');
    await field('Lock date').fill(daysAgo(15));
    await page.getByRole('button', { name: 'Save settings' }).click();
    await toast('Settings saved');
    await newDoc('sales/new', { contact: 'Client One', date: daysAgo(16), lines: [{ desc: 'Late entry', price: '5', account: '4000 Sales' }] });
    await page.getByRole('button', { name: 'Save draft' }).click();
    await errorToast('Period is locked');
    await go('sales'); await page.locator('tr', { hasText: inv1 }).click();        // dated 40 days ago
    await fillLine(0, { desc: 'Changed' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await errorToast('Period is locked');
    await page.locator('.card', { hasText: 'Payments' }).locator('button.icon').first().click(); // a payment or credit inside the locked period
    await errorToast('Period is locked');
    await go('settings');
    await field('Lock date').fill('');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await toast('Settings saved');
  });

  // ============ repeating ============
  await step('Weekly repeating invoice catches up as drafts and can be stopped', async () => {
    await go('repeating/new');
    await field('Repeat every').fill('1');
    await page.locator('.pair select').selectOption('week');
    await field('Next invoice date').fill(daysAgo(15));
    await field('To').selectOption({ label: 'Client Two' });
    await fillLine(0, { desc: 'Retainer [Month] [Year]', price: '1000', account: '4000 Sales' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await answer('Create them');
    await page.getByRole('heading', { name: 'Repeating invoices' }).waitFor();
    await go('sales');
    await page.getByRole('button', { name: /^Draft/ }).click();
    assert.equal(await page.locator('table.grid tbody tr', { hasText: 'Client Two' }).count(), 3); // 15, 8 and 1 days ago
    assert.equal(await page.locator('table.grid tbody tr .tag', { hasText: 'repeat' }).count(), 3);
    await go('repeating');
    await page.locator('table.grid tbody tr').first().click();
    await field('Status').selectOption({ label: 'Stopped' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('table.grid .badge', { hasText: 'Stopped' }).waitFor();
  });

  // ============ lists ============
  await step('Contacts: edit, delete guard, delete unused', async () => {
    await go('contacts');
    await page.locator('tr', { hasText: 'Client One' }).click();
    await field('Email', dialog()).fill('one@example.com');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.locator('tr', { hasText: 'one@example.com' }).waitFor();
    await page.locator('tr', { hasText: 'Client One' }).click();
    await dialog().getByRole('button', { name: 'Delete' }).click();
    await errorToast('used on documents');
    await dialog().getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'New contact' }).click();
    await field('Name', dialog()).fill('Nobody');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.locator('tr', { hasText: 'Nobody' }).click();
    await dialog().getByRole('button', { name: 'Delete' }).click();
    await page.locator('tr', { hasText: 'Nobody' }).waitFor({ state: 'detached' });
  });

  await step('Wise statement: recognised with no column setup, fee coded to Bank Fees, second import adds nothing', async () => {
    const dmy = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`; };
    const wise = `"TransferWise ID",Date,"Date Time",Amount,Currency,Description,"Payment Reference","Running Balance","Exchange From","Exchange To","Exchange Rate","Payer Name","Payee Name","Payee Account Number",Merchant,"Card Last Four Digits","Card Holder Full Name",Attachment,Note,"Total fees","Exchange To Amount","Transaction Type","Transaction Details Type"
TRANSFER-91,${dmy(1)},"${dmy(1)} 06:01:09.587",75.00,USD,"Received money from WISE PAYER LTD with reference W-1","W-1",1234.56,,,,WISE PAYER LTD,,,,,,,,0.00,,CREDIT,DEPOSIT
TRANSFER-90,${dmy(2)},"${dmy(2)} 00:10:15.648",-40.00,USD,"Sent money to Wise Payee (fee: 1.31 USD)",,1159.56,USD,SGD,1.29,,"Wise Payee","(7171) 1",,,,,,1.31,51.60,DEBIT,TRANSFER
FEE-TRANSFER-90,${dmy(2)},"${dmy(2)} 00:10:15.647",-1.31,USD,"Wise Charges for: TRANSFER-90",,1199.56,,,,,Wise,,,,,,,0,,DEBIT,TRANSFER
TRANSFER-80,${dmy(3)},"${dmy(3)} 09:00:00.000",20.00,EUR,"Received money from Euro Client",,20.00,,,,Euro Client,,,,,,,,0.00,,CREDIT,DEPOSIT
`;
    const file = { name: 'statement_1_USD.csv', mimeType: 'text/csv', buffer: Buffer.from(wise) };
    await go('bank'); await page.locator('.tile', { hasText: 'USD Account' }).click();
    await page.getByRole('button', { name: 'Import statement' }).click();
    await page.locator('input[type=file]').setInputFiles(file);
    await page.getByText('Wise statement recognised').waitFor();
    assert.equal(await dialog().locator('label.field', { hasText: 'Date column' }).count(), 0);   // no column pickers
    assert.match(await dialog().innerText(), /1 Wise fee is on its own line/);
    assert.match(await dialog().innerText(), /balance of 1,234\.56 USD/);
    assert.match(await dialog().innerText(), /1 row is in EUR, not USD/);
    await page.getByText('3 new lines').waitFor();
    await dialog().getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByText('Reconcile (3)').waitFor();
    const fee = page.locator('.recon', { hasText: 'Wise fee for TRANSFER-90' });
    assert.equal(await field('Account', fee).evaluate((el) => el.selectedOptions[0].textContent), '6050 Bank Fees');
    await fee.getByRole('button', { name: 'Save and reconcile' }).click();
    await page.getByText('Reconcile (2)').waitFor();
    // The same file again: nothing new, even though one line is now reconciled.
    await page.getByRole('button', { name: 'Import statement' }).click();
    await page.locator('input[type=file]').setInputFiles(file);
    await page.getByText('0 new lines, 3 already imported').waitFor();
    assert.ok(await dialog().getByRole('button', { name: 'Import', exact: true }).isDisabled());
    await dialog().getByRole('button', { name: 'Cancel' }).click();
    // Clear the two open lines so later steps see a clean account.
    await page.getByRole('button', { name: 'Statement lines' }).click();
    for (const t of ['WISE PAYER LTD', 'Wise Payee']) await page.locator('tr', { hasText: t }).getByRole('button', { name: /Delete|×/ }).click();
  });

  await step('Accounts: add, duplicate code refused, used account cannot be deleted but can be archived', async () => {
    await go('accounts');
    await page.getByRole('button', { name: 'New account' }).click();
    await field('Code', dialog()).fill('4000');
    await field('Name', dialog()).fill('Dup');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await errorToast('already used');
    await field('Code', dialog()).fill('6999');
    await field('Name', dialog()).fill('Team Lunches');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.locator('tr', { hasText: 'Team Lunches' }).waitFor();
    await page.locator('tr', { hasText: '6050' }).click();
    await dialog().getByRole('button', { name: 'Delete' }).click();
    await errorToast('in use');
    await dialog().locator('input[type=checkbox]').check();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.locator('tr', { hasText: '6050' }).getByText('archived').waitFor();
    await go('bills/new');
    assert.equal(await line(0).locator('select').first().locator('option', { hasText: '6050 Bank Fees' }).count(), 0); // hidden from pick lists
  });

  // ============ reports ============
  await step('Reports agree with each other', async () => {
    const tb = await reportText('trial');
    const [, dr, cr] = /Total\s+([\d,.]+)\s+([\d,.]+)/.exec(tb);
    assert.equal(dr, cr);
    const bs = await reportText('balance');
    assert.equal(/Net assets\s+([\d,.()]+)/.exec(bs)[1], /Total equity\s+([\d,.()]+)/.exec(bs)[1]);
    const pnl = await reportText('pnl');
    const profit = /Net profit\s+([\d,.()]+)/.exec(pnl)[1];
    assert.match(bs, new RegExp(`Current Year Earnings\\s+${profit.replace(/[().]/g, '\\$&')}`));
    const tax = await reportText('tax');
    assert.match(tax, /GST 10%\s+1,000\.00\s+100\.00/);           // sales: UAT-0100 only (the inclusive one was voided)
    assert.match(tax, /Net tax to pay/);
    const ar = await reportText('receivables');
    assert.ok(!/Client One/.test(ar));                             // fully settled
    const ap = await reportText('payables');
    assert.match(ap, /Nothing to show|Total\s+0\.00/);
  });

  await step('Account transactions report and CSV export', async () => {
    await go('reports/account');
    await page.getByText('Pick an account.').waitFor();
    await field('Account').selectOption({ label: '4000 Sales' });
    await page.locator('.report-table .r-grand').waitFor();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
    const csv = await readFile(await dl.path(), 'utf8');
    assert.match(csv, /UAT Co/);
    assert.match(csv, /Account transactions: 4000 Sales/);
    assert.match(csv, /Closing balance/);
  });

  await step('Report period presets change the figures', async () => {
    await go('reports/pnl');
    const sel = field('Period');
    await sel.selectOption({ label: 'Last financial year' });
    await page.locator('.report-table .r-grand', { hasText: /Net profit\s*0\.00/ }).waitFor();
    await sel.selectOption({ label: 'This financial year' });
    await page.waitForFunction(() => !/Net profit\s+0\.00/.test(document.querySelector('.report-table .r-grand')?.innerText || ''));
  });

  // ============ backup round trip and second company ============
  let backup;
  await step('Export, remove, and open the backup file again', async () => {
    await go('settings');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export UAT Co' }).click()]);
    backup = await readFile(await dl.path());
    const doc = JSON.parse(backup.toString());
    assert.equal(doc.name, 'UAT Co');
    assert.ok(doc.invoices.length >= 6);
    assert.ok(!backup.toString().includes('googleClientId') && !backup.toString().includes('sk-ant'));
    await page.locator('.side .company').click();
    await page.locator('tr', { hasText: 'UAT Co' }).getByRole('button', { name: 'Remove' }).click();
    assert.match(await answer('Remove'), /only copy/); // Drive is not connected yet, and the question says so
    await page.locator('tr', { hasText: 'UAT Co' }).waitFor({ state: 'detached' });
    await page.locator('input[type=file][accept*=json]').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: backup });
    await page.getByRole('heading', { name: 'UAT Co' }).waitFor();
    await go('sales');
    await page.locator('tr', { hasText: inv1 }).waitFor();
  });

  await step('A file that is not a company is refused', async () => {
    await page.locator('.side .company').click();
    await page.locator('input[type=file][accept*=json]').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"hello":1}') });
    await errorToast('Not a company file');
  });

  await step('Second company is separate; switching back restores the first', async () => {
    await field('Name').fill('Other Co');
    await field('Home currency').selectOption('USD');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.getByRole('heading', { name: 'Other Co' }).waitFor();
    await go('sales');
    await page.getByText('No invoices yet.').waitFor();
    await go('contacts');
    assert.equal(await page.locator('tr', { hasText: 'Client One' }).count(), 0);
    await page.locator('.side .company').click();
    await page.locator('tr', { hasText: 'UAT Co' }).getByRole('button', { name: 'Open' }).click();
    await page.getByRole('heading', { name: 'UAT Co' }).waitFor();
    await go('contacts');
    await page.locator('tr', { hasText: 'Client One' }).waitFor();
  });

  await step('Settings left open do not undo a newer invoice number', async () => {
    // Open Settings in one tab, use an invoice number in the same company from another tab, then save Settings.
    await go('settings');
    const other = await context.newPage();
    other.on('dialog', (d) => d.accept(''));
    await other.route(/frankfurter\.(dev|app)|open\.er-api\.com/, (route) => route.fulfill({ contentType: 'application/json', body: '{"date":"2026-11-30","rates":{"HKD":7.8}}' }));
    await other.goto(url + '#/sales/new');
    await other.locator('.lines-table').waitFor();
    await other.locator('label.field', { has: other.locator('.label', { hasText: /^To/ }) }).locator('select').selectOption({ label: 'Client One' });
    await other.locator('.lines-table tbody tr input').nth(0).fill('Second tab');
    await other.locator('.lines-table tbody tr input').nth(2).fill('7');
    await other.locator('.lines-table tbody tr input').nth(2).blur();
    await other.locator('.lines-table tbody tr select').first().selectOption({ label: '4000 Sales' });
    await other.getByRole('button', { name: 'Approve' }).click();
    await other.locator('.page h1', { hasText: /UAT-\d+/ }).waitFor();
    const used = +(await other.locator('.page h1').innerText()).match(/UAT-(\d+)/)[1];
    await other.getByRole('button', { name: 'Void' }).click();
    await answer('Void it', other);
    await other.locator('.page-head .badge', { hasText: 'Void' }).waitFor();
    await other.close();
    await page.reload();                                   // this tab now holds the newer books
    await go('settings');
    assert.equal(+(await field('Next invoice number').inputValue()), used + 1);
    await field('Payment terms').fill('21');               // change something unrelated and save
    await page.getByRole('button', { name: 'Save settings' }).click();
    await toast('Settings saved');
    await go('dashboard'); await go('settings');
    assert.equal(+(await field('Next invoice number').inputValue()), used + 1);
    assert.equal(await field('Payment terms').inputValue(), '21');
  });

  await step('Comma decimals in quantity and rate; cancelling a new contact keeps the old one', async () => {
    await newDoc('sales/new', { contact: 'Client One', date: TODAY, lines: [{ desc: 'Half day', qty: '0,5', price: '1000', account: '4000 Sales' }], taxMode: 'none' });
    assert.match(await totalText(), /Total HKD\s+500\.00/);
    await field('To').selectOption('+');
    await page.getByRole('dialog', { name: 'New contact' }).getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await field('To').evaluate((el) => el.selectedOptions[0].textContent), 'Client One');
    await go('dashboard');
  });

  // ============ Google Drive and Gmail (stand-ins) ============
  const companyFile = () => [...drive.files.values()].find((f) => f.appProperties?.companyId && f.name === 'UAT Co.json');
  await step('Connect Drive: company file is created in the Zenith Accounts folder', async () => {
    await go('settings');
    await field('Google client ID').fill('test-client.apps.googleusercontent.com');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await toast('Settings saved');
    await page.getByRole('button', { name: 'Connect Drive and allow sending email' }).click();
    await page.locator('.drive.saved').waitFor();
    const folder = [...drive.files.values()].find((f) => f.folder && f.name === 'Zenith Accounts');
    assert.ok(folder, 'folder');
    assert.equal(companyFile().parent, folder.id);
    assert.equal(JSON.parse(companyFile().data.toString()).name, 'UAT Co');
  });

  await step('An edit reaches Drive, with one dated backup copy first', async () => {
    const rev = companyFile().headRevisionId;
    await go('contacts');
    await page.getByRole('button', { name: 'New contact' }).click();
    await field('Name', dialog()).fill('Drive Test');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.waitForFunction(() => document.querySelector('.drive.saving'), null, { timeout: 6000 });
    await page.locator('.drive.saved').waitFor();
    assert.notEqual(companyFile().headRevisionId, rev);
    assert.ok(JSON.parse(companyFile().data.toString()).contacts.some((c) => c.name === 'Drive Test'));
    const backups = [...drive.files.values()].filter((f) => f.id.startsWith('c'));
    assert.equal(backups.length, 1);
    assert.match(backups[0].name, new RegExp(`UAT Co ${TODAY}\\.json`));
  });

  await step('A change made elsewhere is a conflict; choosing the Drive copy replaces local', async () => {
    const f = companyFile();
    const remote = JSON.parse(f.data.toString());
    remote.contacts.push({ id: 'far', name: 'Added On Phone', email: '', address: '' });
    put({ ...f, data: Buffer.from(JSON.stringify(remote)) });
    await page.getByRole('button', { name: 'New contact' }).click();
    await field('Name', dialog()).fill('Added Here');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.getByRole('dialog', { name: 'Two different copies' }).waitFor({ timeout: 8000 });
    assert.ok(!JSON.parse(companyFile().data.toString()).contacts.some((c) => c.name === 'Added Here')); // nothing overwritten
    await page.getByRole('button', { name: 'Use the Drive copy' }).click();
    await page.locator('tr', { hasText: 'Added On Phone' }).waitFor();
    assert.equal(await page.locator('tr', { hasText: 'Added Here' }).count(), 0);
  });

  await step('Email an invoice through Gmail', async () => {
    await go('sales');
    await page.locator('tr', { hasText: inv1 }).click();
    await more('Email');
    assert.match(await answer('Send'), /one@example\.com.*PDF attachment/);
    await toast('Email sent');
    const m = decodeMail(drive.mail.at(-1));
    assert.match(m.head, /^To: one@example\.com\r\n/);
    assert.match(m.head, new RegExp(`Subject: Invoice ${inv1} from UAT Co`));
    assert.ok(m.message.includes('Hi Client One,'));
    assert.ok(!m.message.includes('Design'), 'the invoice is not in the body');     // the first line item of this invoice
    assert.match(m.pdfHead, new RegExp(`Content-Type: application/pdf; name="Invoice ${inv1}\\.pdf"`));
    assert.match(m.pdfHead, new RegExp(`Content-Disposition: attachment; filename="Invoice ${inv1}\\.pdf"`));
    assert.equal(m.pdf.subarray(0, 5).toString(), '%PDF-');
    const look = await inspectPdf(m.pdf);
    assert.equal(look.pages, 1);
    assert.ok(look.ink > 1500, 'the PDF page is not blank (' + look.ink + ')');
    await page.getByText(/Emailed \d/).waitFor();
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('button', { name: 'Email again' }).waitFor();
    await page.keyboard.press('Escape');
  });

  await step('Repeating invoice set to email sends once on creation', async () => {
    const sent = drive.mail.length;
    await go('repeating/new');
    await field('To').selectOption({ label: 'Client One' });
    await field('Create as').selectOption('approved');
    await page.locator('label.check', { hasText: 'Email each invoice' }).locator('input').check();
    await fillLine(0, { desc: 'Monthly retainer', price: '2000', account: '4000 Sales' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    assert.match(await answer('Create them'), /created now and emailed/);
    await page.getByRole('heading', { name: 'Repeating invoices' }).waitFor();
    await expectMail(sent + 1);                                         // sent as soon as the rule is saved
    assert.match(drive.mail.at(-1), /To: one@example\.com/);
    await page.locator('.side .company').click();
    await page.locator('tr', { hasText: 'UAT Co' }).getByRole('button', { name: 'Open' }).click();
    await page.getByRole('heading', { name: 'UAT Co' }).waitFor();
    await page.waitForTimeout(600);
    assert.equal(drive.mail.length, sent + 1, 'sent twice');
  });

  await step('Auto-email to a contact with no address is refused when the rule is saved', async () => {
    await go('repeating/new');
    await field('To').selectOption({ label: 'Client Two' });
    await field('Create as').selectOption('approved');
    await page.locator('label.check', { hasText: 'Email each invoice' }).locator('input').check();
    await fillLine(0, { desc: 'x', price: '1', account: '4000 Sales' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await errorToast('no email address');
  });

  await step('Repeating invoice with Cc: bad address refused, then everyone gets the email with the PDF', async () => {
    const sent = drive.mail.length;
    await go('repeating');
    await go('repeating/new');
    await field('To').selectOption({ label: 'Client One' });
    await field('Create as').selectOption('approved');
    await page.locator('label.check', { hasText: 'Email each invoice' }).locator('input').check();
    await field('Cc').fill('boss@one.test, finance@one.test, not-an-address');
    await fillLine(0, { desc: 'Cc retainer', price: '3000', account: '4000 Sales' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await errorToast('not-an-address');
    assert.equal(await field('Cc').getAttribute('aria-invalid'), 'true');
    await field('Cc').fill('boss@one.test, finance@one.test');
    await field('Message').fill('Dear [Contact], retainer for this month attached. Total [Total].');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await answer('Create them');
    await expectMail(sent + 1);
    const m = decodeMail(drive.mail.at(-1));
    assert.match(m.head, /^To: one@example\.com\r\nCc: boss@one\.test, finance@one\.test\r\n/);
    assert.equal(m.head.match(/^Cc:/gm).length, 1);
    assert.match(m.message, /Dear Client One, retainer for this month attached\. Total 3,000\.00\./);
    assert.match(m.head, /Subject: Invoice UAT-\d+ from UAT Co/);       // subject left alone follows Settings
    assert.equal(m.pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await inspectPdf(m.pdf)).pages, 1);
  });

  await step('A long invoice with Chinese text becomes a PDF of two pages', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => ({ desc: i === 0 ? '月費服務 Retainer 香港' : `Line ${i + 1} deliverable`, qty: '1', price: String(100 + i), account: '4000 Sales' }));
    await newDoc('sales/new', { contact: 'Client One', date: TODAY, lines, taxMode: 'none' });
    await approve();
    const number = await docNumber();
    await more('Email');
    await answer('Send');
    await toast('Email sent');
    const m = decodeMail(drive.mail.at(-1));
    const look = await inspectPdf(m.pdf, !!shots);
    assert.equal(look.pages, 2, 'pages');
    assert.ok(look.ink > 1500);
    assert.match(m.pdfHead, new RegExp(`filename="Invoice ${number}\\.pdf"`));
    if (shots) for (const [i, png] of look.images.entries()) fs.writeFileSync(`${shots}/long-invoice-p${i + 1}.png`, Buffer.from(png.split(',')[1], 'base64'));
  });

  await step('Contact has its own email wording and Cc, used when an invoice is emailed', async () => {
    await go('contacts');
    await page.locator('tr', { hasText: 'Client One' }).first().click();
    await field('Always Cc', dialog()).fill('cfo@one.test, nope');
    await field('Message', dialog()).fill('Dear [Contact], a note just for you. [Total] due [Due Date].');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await errorToast('nope');
    assert.equal(await field('Always Cc', dialog()).getAttribute('aria-invalid'), 'true');
    await field('Always Cc', dialog()).fill('cfo@one.test');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await toast('Saved');
    // A repeating invoice for this contact starts from the contact's wording and shows their Cc.
    await go('repeating/new');
    await field('To').selectOption({ label: 'Client One' });
    assert.match(await field('Message').inputValue(), /^Dear \[Contact\], a note just for you/);
    await page.getByText('Also copied, from this contact: cfo@one.test').waitFor();
    await page.getByText(/This is the wording saved on Client One/).waitFor();
    await fillLine(0, { desc: 'x', price: '10', account: '4000 Sales' });
    await page.locator('.mail-head', { hasText: 'cfo@one.test' }).waitFor();
    // An ordinary invoice emailed by hand uses it too.
    await newDoc('sales/new', { contact: 'Client One', date: TODAY, lines: [{ desc: 'Own wording', qty: '1', price: '250', account: '4000 Sales' }], taxMode: 'none' });
    await approve();
    await more('Email');
    assert.match(await answer('Send'), /with a copy to cfo@one\.test/);
    await toast('Email sent');
    const m = decodeMail(drive.mail.at(-1));
    assert.match(m.head, /^To: one@example\.com\r\nCc: cfo@one\.test\r\n/);
    assert.match(m.message, /Dear Client One, a note just for you\. 250\.00 due/);
    // Put the contact back so later steps see the company wording.
    await go('contacts');
    await page.locator('tr', { hasText: 'Client One' }).first().click();
    await field('Always Cc', dialog()).fill('');
    await dialog().getByRole('button', { name: 'Use the company wording' }).click();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await toast('Saved');
  });

  await step('Repeating invoice shows a sample of the email, and flags a contact with no address', async () => {
    await go('repeating');      // the previous step left a half-filled form open at repeating/new
    await go('repeating/new');
    await field('To').selectOption({ label: 'Client Two' });
    await fillLine(0, { desc: 'Retainer [Months]', price: '1500', account: '4000 Sales' });
    const box = page.locator('.email-sample-box');
    await box.waitFor();
    assert.match(await box.innerText(), /Email is off/);
    assert.match(await box.innerText(), /no email address/);
    assert.match(await box.innerText(), /\[Months\]/);          // typo in brackets is caught
    await field('To').selectOption({ label: 'Client One' });
    await page.locator('.mail-head', { hasText: 'one@example.com' }).waitFor();
    assert.match(await page.locator('.mail-head').innerText(), /Invoice .* from UAT Co/);
    await field('Cc').fill('boss@one.test, finance@one.test');          // Cc and wording are there without turning auto email on
    await page.locator('.mail-head', { hasText: 'boss@one.test, finance@one.test' }).waitFor();
    assert.match(await field('Message').inputValue(), /^Hi \[First Name\],/);   // starts from the company wording
    await field('Subject').fill('Your [Type] [Number], with thanks');
    await field('Message').fill('Dear [Contact],\n\nThis month: [Total]. Kind regards.');
    await page.locator('.mail-head', { hasText: /Your invoice UAT-\d+, with thanks/ }).waitFor();
    await page.locator('.email-sample', { hasText: 'Dear Client One,' }).first().waitFor();
    assert.match(await page.locator('.email-sample').first().innerText(), /This month: 1,500\.00\. Kind regards\./);
    await page.getByRole('button', { name: 'Use the company wording' }).click();
    await page.locator('.email-sample', { hasText: 'Hi Client One,' }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: 'Use the company wording' }).count(), 0);
    assert.match(await page.locator('.mail-head').innerText(), /attached\s+Invoice UAT-\d+\.pdf/i);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download sample PDF' }).click()]);
    const file = await dl.path();
    assert.equal(fs.readFileSync(file).subarray(0, 5).toString(), '%PDF-');
    assert.match(dl.suggestedFilename(), /^Sample Invoice UAT-\d+\.pdf$/);
    assert.ok(await page.locator('.email-sample', { hasText: 'Retainer' }).count());
    if (shots) await page.screenshot({ path: `${shots}/repeating-sample.png`, fullPage: true });
    // Saved ones can be previewed from the list.
    await go('repeating');
    await page.locator('tr', { hasText: 'Client One' }).first().getByRole('button', { name: 'Sample email' }).click();
    await page.getByRole('dialog', { name: 'Sample email' }).locator('.email-sample').first().waitFor();
    assert.match(await page.getByRole('dialog', { name: 'Sample email' }).innerText(), /one@example\.com/);
    await page.getByRole('dialog', { name: 'Sample email' }).getByRole('button', { name: 'Close' }).click();
  });

  await step('Payment reminders: steps in Settings, due list asks first, sends once, stops when paid or switched off', async () => {
    // Off to start: nothing on the dashboard.
    await go('dashboard');
    assert.equal(await page.locator('#reminders-due').count(), 0);
    await go('settings');
    const card = page.locator('#reminder-settings');
    await card.getByLabel('Remind clients about unpaid invoices').check();
    assert.equal(await card.locator('fieldset.rem-step').count(), 4);
    // A reminder with no subject is refused and the box is marked.
    const third = card.locator('fieldset.rem-step').nth(2);
    const subject = await field('Subject', third).inputValue();
    await field('Subject', third).fill('');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await errorToast('Reminder 3 needs a subject');
    assert.equal(await field('Subject', third).getAttribute('aria-invalid'), 'true');
    await field('Subject', third).fill(subject);
    if (shots) await card.screenshot({ path: `${shots}/reminders-settings.png` });
    await page.getByRole('button', { name: 'Save settings' }).click();
    await toast('Settings saved');

    // An invoice ten days overdue: one reminder is offered, the latest step that has passed.
    const sent = drive.mail.length;
    await newDoc('sales/new', { contact: 'Client One', date: daysAgo(40), lines: [{ desc: 'Chase me', qty: '1', price: '300', account: '4000 Sales' }], taxMode: 'none' });
    await field('Due date').fill(daysAgo(10));
    await approve();
    const num = await docNumber();
    await page.getByText(/A reminder is due now \(7 days after the due date\)/).waitFor();
    await go('dashboard');
    const due = page.locator('#reminders-due');
    const row = due.locator('tr', { hasText: num });
    assert.equal(await row.count(), 1);
    assert.match(await row.innerText(), /300\.00[\s\S]*10 days overdue[\s\S]*7 days after the due date/);
    await row.getByText('not emailed from the app').waitFor();
    await page.locator('nav.side .nav-count').waitFor();
    await expectMail(sent);                                             // listing a reminder sends nothing
    // Preview shows the exact email and what to check; Send is the only thing that sends.
    await row.getByRole('button', { name: 'Preview' }).click();
    const text = await dialog().innerText();
    assert.match(text, /one@example\.com/);
    assert.match(text, /never emailed from the app/);
    // The subject and message can be changed for this one email.
    assert.equal(await field('Subject', dialog()).inputValue(), `Invoice ${num} is 10 days overdue`);
    assert.match(await field('Message', dialog()).inputValue(), /300\.00 is still unpaid/);
    await field('Message', dialog()).fill((await field('Message', dialog()).inputValue()) + '\n\nP.S. typed just for this one.');
    await dialog().getByRole('button', { name: 'Send' }).click();
    await toast('Reminder sent');
    await expectMail(sent + 1);
    const m = decodeMail(drive.mail.at(-1));
    assert.match(m.head, new RegExp(`^To: one@example\\.com\\r\\nSubject: Invoice ${num} is 10 days overdue\\r\\n`));
    assert.match(m.message, /was due on .* and HKD 300\.00 is still unpaid/);
    assert.match(m.message, /P\.S\. typed just for this one\./);
    assert.equal(m.pdf.subarray(0, 5).toString(), '%PDF-');
    assert.match(m.pdfHead, new RegExp(`filename="Invoice ${num}\\.pdf"`));
    // Sent once: the row is gone and stays gone after a reload.
    await row.waitFor({ state: 'detached' });
    await page.reload();
    await page.locator('.page h1').first().waitFor();
    assert.equal(await page.locator('#reminders-due tr', { hasText: num }).count(), 0);
    // The invoice keeps the history and says what comes next.
    await page.goto(url + '#/sales');
    await page.locator('tr', { hasText: num }).first().click();
    await page.getByText(/reminder sent \(7 days after the due date\) to one@example\.com/).waitFor();
    await page.getByText(/Next: 14 days after the due date/).waitFor();
    // Stopping reminders is saved at once, and an ordinary Save keeps both the switch and the history.
    await page.getByLabel('Send payment reminders for this invoice').uncheck();
    await toast('Reminders stopped for this invoice');
    await field('Reference').fill('chased');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await toast('Approved');
    await page.reload();
    await page.locator('.page h1').first().waitFor();
    assert.equal(await page.getByLabel('Send payment reminders for this invoice').isChecked(), false);
    await page.getByText(/reminder sent \(7 days after the due date\)/).waitFor();
    await page.getByText('Stopped. No reminder will be offered for this invoice.').waitFor();

    // Twenty days overdue: only the 14-day step is offered, never the earlier ones as well. Skip can be undone; paying removes it.
    await newDoc('sales/new', { contact: 'Client One', date: daysAgo(50), lines: [{ desc: 'Older', qty: '1', price: '120', account: '4000 Sales' }], taxMode: 'none' });
    await field('Due date').fill(daysAgo(20));
    await approve();
    const num2 = await docNumber();
    await go('dashboard');
    const row2 = page.locator('#reminders-due tr', { hasText: num2 });
    assert.equal(await row2.count(), 1);
    assert.match(await row2.innerText(), /20 days overdue[\s\S]*14 days after the due date/);
    await row2.getByRole('button', { name: 'Skip' }).click();
    await row2.waitFor({ state: 'detached' });
    await page.locator('.toast', { hasText: 'Reminder skipped' }).getByRole('button', { name: 'Undo' }).click();
    await row2.waitFor();
    await row2.getByRole('link').click();
    await page.getByRole('button', { name: 'Record payment' }).click();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await toast('Recorded');
    await page.getByText('Paid in full, so no more reminders.').waitFor();
    await go('dashboard');
    assert.equal(await page.locator('#reminders-due tr', { hasText: num2 }).count(), 0);

    // A contact with no address is listed but cannot be sent; set to never, it is not listed at all.
    await newDoc('sales/new', { contact: 'Client Two', date: daysAgo(30), lines: [{ desc: 'No address', qty: '1', price: '80', account: '4000 Sales' }], taxMode: 'none' });
    await field('Due date').fill(daysAgo(8));
    await approve();
    const num3 = await docNumber();
    await go('dashboard');
    const row3 = page.locator('#reminders-due tr', { hasText: num3 });
    await row3.getByText('no email address').waitFor();
    assert.equal(await row3.getByRole('button', { name: 'Send' }).isDisabled(), true);
    await go('contacts');
    await page.locator('tr', { hasText: 'Client Two' }).first().click();
    await field('Payment reminders', dialog()).selectOption({ label: 'Never send reminders' });
    await dialog().getByRole('button', { name: 'Save' }).click();
    await toast('Saved');
    await go('dashboard');
    assert.equal(await page.locator('#reminders-due tr', { hasText: num3 }).count(), 0);
    await expectMail(sent + 1);

    // A repeating invoice starts from the level above and can take its own steps, with a sample of each.
    await go('repeating/new');
    await field('To').selectOption({ label: 'Client One' });
    await fillLine(0, { desc: 'Retainer', price: '500', account: '4000 Sales' });
    const rep = page.locator('#repeat-reminders');
    assert.equal(await rep.locator('.rem-list li').count(), 4);
    await field('Payment reminders', rep).selectOption({ label: 'Own reminders' });
    assert.equal(await rep.locator('fieldset.rem-step').count(), 4);
    await rep.getByRole('button', { name: 'Remove reminder 1' }).click();
    await rep.getByRole('button', { name: 'Remove reminder 1' }).click();
    const firstOwn = rep.locator('fieldset.rem-step').first();
    await firstOwn.getByLabel('Reminder 1 days').fill('5');
    await field('Subject', firstOwn).fill('Retainer [Number] unpaid after [Days Overdue] days');
    assert.equal(await rep.locator('details.rem-sample').count(), 2);
    await rep.locator('details.rem-sample summary').first().click();
    await rep.locator('details.rem-sample').first().getByText(/unpaid after 5 days/).waitFor();
    await page.locator('label.field', { hasText: 'Repeat every' }).locator('select').selectOption('week');
    await field('Next invoice date').fill(daysAgo(12));
    await field('Due after').fill('0');
    await field('Create as').selectOption('approved');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await answer('Create them');
    await toast('Saved');
    // Its invoices carry those steps: 12 and 5 days overdue, each offered the 5-day step in the rule's own words.
    await page.waitForFunction(() => document.body.dataset.route === '#/repeating');
    await go('dashboard');
    const own = page.locator('#reminders-due tr', { hasText: '5 days after the due date' });
    await own.first().waitFor();
    assert.equal(await own.count(), 2);
    // The list fits a phone: no sideways scroll, and its buttons are big enough to press.
    await page.setViewportSize({ width: 390, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'no sideways scroll with reminders listed');
    for (const b of await page.locator('#reminders-due button').all()) assert.ok((await b.boundingBox()).height >= 44, 'reminder buttons are 44px on a phone');
    if (shots) await page.screenshot({ path: `${shots}/reminders-phone.png`, fullPage: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    if (shots) await page.locator('#reminders-due').screenshot({ path: `${shots}/reminders-due.png` });
    await own.first().getByRole('button', { name: 'Preview' }).click();
    assert.match(await dialog().innerText(), /Wording from its repeating invoice/);
    assert.match(await field('Subject', dialog()).inputValue(), /^Retainer UAT-\d+ unpaid after 12 days$/);
    await dialog().getByRole('button', { name: 'Close' }).click();
    // Send all asks first, then sends every row that has an address.
    const ready = await page.locator('#reminders-due tbody tr').count();
    await page.getByRole('button', { name: `Send all ${ready}` }).click();
    assert.match(await answer('Send'), /check the bank first/);
    await toast(`${ready} reminders sent`);
    await expectMail(sent + 1 + ready);
    assert.equal(await page.locator('#reminders-due').count(), 0);
    // Stop the rule so later steps are not affected.
    await go('repeating');
    await page.locator('tr', { hasText: '500.00' }).last().click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await toast('Repeating invoice deleted');
    await page.waitForFunction(() => document.body.dataset.route === '#/repeating');
  });

  await step('Uploaded bill is saved to Drive and can be opened', async () => {
    await go('bills');
    const pdf = makePdf(['ZED PRINT LIMITED', 'Invoice No: ZP-77', 'Invoice Date: 14/11/2026', 'Business cards  HKD 300.00', 'Total Due  HKD 300.00']);
    await page.locator('label.button input[type=file]').setInputFiles({ name: 'zed.pdf', mimeType: 'application/pdf', buffer: pdf });
    await page.getByText('Read from zed.pdf on this device').waitFor({ timeout: 20000 });
    const att = [...drive.files.values()].find((f) => f.name.endsWith('zed.pdf'));
    assert.ok(att && att.data.equals(pdf), 'file bytes in Drive');
    assert.equal(drive.files.get(att.parent).name, 'attachments');
    assert.equal(await page.getByText('original file was not kept').count(), 0);
    const [popup] = await Promise.all([context.waitForEvent('page'), page.locator('.attached button').click()]);
    for (let i = 0; i < 40 && !drive.fetched.includes(att.id); i++) await page.waitForTimeout(100);
    assert.ok(drive.fetched.includes(att.id), 'file fetched from Drive for viewing'); // headless Chromium cannot show a PDF tab, so check the fetch
    await popup.close().catch(() => {});
  });

  await step('Uploads: confirmations are read, matched and entered only after approval', async () => {
    const blank = { kind: 'other', date: '', fromName: '', toName: '', ourFromAccountCode: '', ourToAccountCode: '', sentAmount: '', sentCurrency: '', receivedAmount: '', receivedCurrency: '',
      fee: '', feeCurrency: '', reference: '', invoiceNumbers: [], unsure: [], notes: '' };
    const replies = [], asked = [];
    await page.route('https://api.anthropic.com/**', async (route) => {
      const req = route.request();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const sent = JSON.stringify(req.postDataJSON());
      asked.push(sent);
      const codeOf = (name) => sent.match(new RegExp(`(\\d+) ${name} \\(`))?.[1] || '';
      const next = replies.shift();
      const reply = typeof next === 'function' ? next(codeOf) : next;
      return route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ id: 'msg_u', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: JSON.stringify(reply) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }) });
    });
    await page.evaluate(() => localStorage.setItem('anthropicKey', 'sk-ant-test-key'));

    await newDoc('bills/new', { contact: 'Inbox Vendor', date: TODAY, lines: [{ desc: 'Paper', qty: '1', price: '1234.50', account: '6200 Office Expenses' }], taxMode: 'none' });
    await approve();
    const billHash = await page.evaluate(() => location.hash);
    await newDoc('sales/new', { contact: 'Inbox Client', date: TODAY, lines: [{ desc: 'Advice', qty: '1', price: '4321', account: '4000 Sales' }], taxMode: 'none' });
    await approve();
    const invHash = await page.evaluate(() => location.hash);

    const card = (name) => page.locator(`.inbox-card[data-upload="${name}"]`);
    const upload = async (name, reply) => {
      replies.push(reply);
      await go('inbox');
      await page.locator('label.button input[type=file]').setInputFiles({ name, mimeType: 'application/pdf', buffer: makePdf(['Payment confirmation', name]) });
    };
    const save = async () => { await dialog().getByRole('button', { name: 'Save' }).click(); await dialog().waitFor({ state: 'detached' }); };

    // a payment to a supplier settles the one bill it matches, and the fee is entered beside it
    await upload('pay.pdf', (code) => ({ ...blank, kind: 'payment_out', date: TODAY, toName: 'Inbox Vendor', ourFromAccountCode: code('HKD Main'), sentAmount: '1234.50', sentCurrency: 'HKD', fee: '15.00', feeCurrency: 'HKD', reference: 'Paper order' }));
    await card('pay.pdf').waitFor({ timeout: 20000 });
    assert.match(asked[0], /HKD Main \(HKD\)/, 'the reader is told the bank accounts');
    assert.match(asked[0], /Inbox Vendor/, 'and the contacts');
    assert.match(await page.locator('.nav a', { hasText: 'Uploads' }).innerText(), /1/, 'count in the menu');
    assert.equal(await field('What to do', card('pay.pdf')).inputValue(), 'pay_bill');
    assert.match(await field('Which bill', card('pay.pdf')).locator('option:checked').innerText(), /Inbox Vendor.*1,234\.50/);
    // Bank Fees was archived in an earlier step: the fee cannot be entered until the account is back
    assert.match(await card('pay.pdf').innerText(), /No bank fees account was found/);
    assert.equal(await card('pay.pdf').locator('label.check input').isChecked(), false);
    await go('accounts');
    await page.locator('tr', { hasText: '6050' }).click();
    await dialog().locator('input[type=checkbox]').uncheck();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await dialog().waitFor({ state: 'detached' });
    await go('inbox');
    assert.equal(await card('pay.pdf').locator('label.check input').isChecked(), true, 'fee offered');
    assert.ok([...drive.files.values()].some((f) => f.name.endsWith('pay.pdf')), 'the file is kept in Drive');
    await page.goto(url + billHash);
    assert.equal(await page.locator('.page-head .badge', { hasText: 'Paid' }).count(), 0, 'nothing entered before approval');
    await go('inbox');
    await card('pay.pdf').getByRole('button', { name: 'Review and approve' }).click();
    await save();
    await card('pay.pdf').waitFor({ state: 'detached' });
    await page.goto(url + billHash);
    await page.locator('.page-head .badge', { hasText: 'Paid' }).waitFor();
    await go('bank'); await page.locator('.tile', { hasText: 'HKD Main' }).click();
    await page.getByRole('button', { name: 'Account transactions' }).click();
    await page.getByText('Transfer fee: pay.pdf').first().waitFor();

    // money received settles the invoice
    await upload('recv.pdf', (code) => ({ ...blank, kind: 'payment_in', date: TODAY, fromName: 'INBOX CLIENT', ourToAccountCode: code('HKD Main'), receivedAmount: '4321.00', receivedCurrency: 'HKD' }));
    await card('recv.pdf').waitFor({ timeout: 20000 });
    assert.equal(await field('What to do', card('recv.pdf')).inputValue(), 'receive_invoice');
    await card('recv.pdf').getByRole('button', { name: 'Review and approve' }).click();
    await save();
    await page.goto(url + invHash);
    await page.locator('.page-head .badge', { hasText: 'Paid' }).waitFor();

    // a move between two own accounts becomes a transfer with both amounts
    await upload('move.pdf', (code) => ({ ...blank, kind: 'own_transfer', date: TODAY, ourFromAccountCode: code('HKD Main'), ourToAccountCode: code('USD Account'), sentAmount: '780.00', sentCurrency: 'HKD', receivedAmount: '100.00', receivedCurrency: 'USD' }));
    await card('move.pdf').waitFor({ timeout: 20000 });
    assert.equal(await field('What to do', card('move.pdf')).inputValue(), 'transfer');
    await card('move.pdf').getByRole('button', { name: 'Review and approve' }).click();
    await save();
    await card('move.pdf').waitFor({ state: 'detached' });

    // no bill to match: offered as spend money, can be discarded and put back
    await upload('shop.pdf', { ...blank, kind: 'payment_out', date: TODAY, toName: 'Mystery Shop', sentAmount: '55.00', sentCurrency: 'HKD', unsure: ['amount'] });
    await card('shop.pdf').waitFor({ timeout: 20000 });
    assert.equal(await field('What to do', card('shop.pdf')).inputValue(), 'spend');
    assert.match(await card('shop.pdf').innerText(), /not sure of the amount/);
    await card('shop.pdf').getByRole('button', { name: 'Add as a contact' }).click();
    await toast('Contact added');
    await page.setViewportSize({ width: 390, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'no sideways scroll on a phone');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/uploads-phone.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/uploads.png`, fullPage: true });
    await card('shop.pdf').getByRole('button', { name: 'Discard' }).click();
    await card('shop.pdf').waitFor({ state: 'detached' });
    await page.locator('.toast.undo', { hasText: 'shop.pdf' }).getByRole('button', { name: 'Undo' }).click();
    await card('shop.pdf').waitFor();
    await card('shop.pdf').getByRole('button', { name: 'Discard' }).click();
    await card('shop.pdf').waitFor({ state: 'detached' });

    // a bill dropped in the same place becomes a draft bill
    replies.push({ ...blank, kind: 'bill' });
    await upload('newbill.pdf', { supplierName: 'Inbox Vendor', billNumber: 'IV-900', date: TODAY, dueDate: TODAY, currency: 'HKD', taxMode: 'none',
      lines: [{ description: 'Ink', quantity: '1', unitPrice: '90.00', accountCode: '6200', taxRateName: '' }], total: '90.00', tax: '', unsure: [], notes: '' });
    await page.waitForFunction(() => /^#\/bills\/.+/.test(location.hash), null, { timeout: 20000 });
    await page.getByText('IV-900').first().waitFor();
    await go('inbox');
    await page.locator('tr', { hasText: 'newbill.pdf' }).waitFor();

    // without a key the page says what it can and cannot read
    await page.evaluate(() => localStorage.removeItem('anthropicKey'));
    await page.reload();
    await page.getByText('Without an Anthropic key every upload is read as a bill').waitFor();
    await page.unroute('https://api.anthropic.com/**');
  });

  await step('Disconnect: status shows it and edits stay local', async () => {
    await go('settings');
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await page.locator('.drive.signed-out').waitFor();
    const rev = companyFile().headRevisionId;
    await go('contacts');
    await page.getByRole('button', { name: 'New contact' }).click();
    await field('Name', dialog()).fill('Offline Only');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.locator('tr', { hasText: 'Offline Only' }).waitFor();
    await page.waitForTimeout(3200);
    assert.equal(companyFile().headRevisionId, rev);
  });

  // ============ reload and layout ============
  await step('Everything survives a reload', async () => {
    await go('dashboard');
    await page.reload();
    await page.getByRole('heading', { name: 'UAT Co' }).waitFor();
    await go('contacts');
    await page.locator('tr', { hasText: 'Offline Only' }).waitFor();
    const tb = await reportText('trial');
    const [, dr, cr] = /Total\s+([\d,.]+)\s+([\d,.]+)/.exec(tb);
    assert.equal(dr, cr);
  });

  // ============ UI review: keyboard, dialogs, unsaved work, undo, errors ============
  await step('Lists open from the keyboard, and Ctrl+S saves the open form', async () => {
    await go('sales');
    await page.getByRole('button', { name: /^Draft/ }).click();
    const link = page.locator('table.grid .row-open').first();
    await link.focus();
    await page.keyboard.press('Enter');
    await page.locator('.lines-table').waitFor();
    const desc = line(0).locator('input').nth(0);
    await desc.focus();
    await page.keyboard.press('End');
    await page.keyboard.type(' (edited by keyboard)');
    await page.keyboard.press('Control+s');
    await toast('Saved');
    await page.reload();
    await page.locator('.lines-table').waitFor();
    assert.match(await line(0).locator('input').nth(0).inputValue(), /\(edited by keyboard\)$/);
    assert.equal(await line(0).locator('input').nth(1).getAttribute('aria-label'), 'Line 1 quantity'); // boxes are named for screen readers
    assert.match(await page.title(), /Invoices · UAT Co · Zenith Accounts/);
  });

  await step('Dialogs hold focus, give it back, and protect what was typed', async () => {
    await go('contacts');
    const opener = page.locator('.page-head').getByRole('button', { name: 'New contact' });
    await opener.focus();
    await page.keyboard.press('Enter');
    const dlg = page.getByRole('dialog', { name: 'New contact' });
    await dlg.waitFor();
    assert.equal(await dlg.getAttribute('aria-modal'), 'true');
    const inside = () => page.evaluate(() => !!document.activeElement.closest('.modal'));
    assert.ok(await inside(), 'focus starts inside');
    for (let i = 0; i < 14; i++) { await page.keyboard.press('Tab'); assert.ok(await inside(), `Tab ${i + 1} left the dialog`); }
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Shift+Tab'); assert.ok(await inside(), 'Shift+Tab left the dialog'); }
    await page.keyboard.press('Escape');                                   // nothing typed: closes at once
    await dlg.waitFor({ state: 'detached' });
    assert.ok(await opener.evaluate((el) => el === document.activeElement), 'focus returns to the button that opened it');
    await page.keyboard.press('Enter');
    await dlg.waitFor();
    await page.keyboard.type('Half Typed');
    await page.mouse.click(5, 300);                                        // a click outside no longer throws the entry away
    assert.ok(await dlg.isVisible());
    await page.keyboard.press('Escape');
    assert.match(await answer('Keep editing'), /Discard what you entered/);
    assert.ok(await dlg.isVisible());
    await page.keyboard.press('Escape');
    await answer('Discard');
    await dlg.waitFor({ state: 'detached' });
    assert.equal(await page.locator('tr', { hasText: 'Half Typed' }).count(), 0);
  });

  await step('Leaving unsaved work asks first; an untouched form does not', async () => {
    await go('sales/new');
    await page.goto(url + '#/contacts');                                   // untouched: no question
    await page.waitForFunction(() => document.body.dataset.route === '#/contacts');
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    await go('sales/new');
    await line(0).locator('input').nth(0).fill('Keep me');
    await page.goto(url + '#/contacts');
    assert.match(await answer('Stay'), /have not been saved/);
    assert.equal(await page.evaluate(() => location.hash), '#/sales/new');
    assert.equal(await line(0).locator('input').nth(0).inputValue(), 'Keep me');
    await page.goto(url + '#/contacts');
    await answer('Leave');
    await page.getByRole('heading', { name: 'Contacts' }).waitFor();
  });

  await step('Delete is immediate and Undo puts everything back', async () => {
    await go('contacts');
    await page.locator('.page-head').getByRole('button', { name: 'New contact' }).click();
    await field('Name', dialog()).fill('Temp Person');
    await field('Email', dialog()).fill('temp@example.com');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.locator('tr', { hasText: 'Temp Person' }).click();
    await dialog().getByRole('button', { name: 'Delete' }).click();
    await page.locator('tr', { hasText: 'Temp Person' }).waitFor({ state: 'detached' });
    await page.locator('.toast.undo', { hasText: 'Contact "Temp Person" deleted' }).getByRole('button', { name: 'Undo' }).click();
    await page.locator('tr', { hasText: 'Temp Person' }).getByText('temp@example.com').waitFor();
    assert.equal(await page.locator('.toast.undo').count(), 0);
  });

  await step('A failed save points at the field and the message stays until dismissed', async () => {
    await go('sales/new');
    await fillLine(0, { desc: 'x', price: '5' });
    await page.getByRole('button', { name: 'Approve' }).click();
    await errorToast('Pick a contact');
    assert.ok(await field('To').evaluate((el) => el === document.activeElement && el.getAttribute('aria-invalid') === 'true'));
    await page.waitForTimeout(4200);                                        // confirmations fade by now; errors do not
    assert.ok(await page.locator('.toast.error', { hasText: 'Pick a contact' }).isVisible());
    assert.equal(await page.locator('[role=alert] .toast.error').count(), 1); // announced as an alert
    await field('To').selectOption({ label: 'Client One' });
    assert.equal(await field('To').getAttribute('aria-invalid'), null);
    await page.getByRole('button', { name: 'Approve' }).click();
    await errorToast('Every line needs an account');
    assert.ok(await line(0).locator('select').first().evaluate((el) => el === document.activeElement));
    await page.locator('.toast.error').getByRole('button', { name: 'Dismiss message' }).click();
    assert.equal(await page.locator('.toast.error').count(), 0);
    await go('dashboard');
  });

  // ============ UI review: phone, dark mode, text size ============
  await step('On a phone every control is at least 44px, and the bottom bar reaches every page', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    const small = [];
    for (const p of ['dashboard', 'sales', 'sales/new', 'bills', 'bank', 'contacts', 'repeating', 'reports/pnl', 'settings']) {
      await go(p);
      const found = await page.evaluate(() => [...document.querySelectorAll('button, a.row-open, .phone-bar a, .menu-page a, select, textarea, input:not([type=hidden]):not([type=file]):not([type=checkbox]), label.check, label.button')]
        .filter((el) => el.offsetParent !== null && !el.closest('.toasts'))
        .map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ el, r }) => r.height < 43.5 || (el.tagName === 'BUTTON' && r.width < 43.5))
        .map(({ el, r }) => `${el.tagName.toLowerCase()}.${el.className || ''} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 20)}" ${Math.round(r.width)}x${Math.round(r.height)}`));
      for (const f of [...new Set(found)]) small.push(`${p}: ${f}`);
    }
    assert.deepEqual(small, []);
    await go('dashboard');
    assert.ok(await page.locator('.phone-bar').isVisible());
    assert.ok(!(await page.locator('.side .nav').isVisible()));
    await page.locator('.phone-bar').getByRole('link', { name: 'More' }).click();
    await page.locator('.menu-page').getByRole('link', { name: 'Journals' }).click();
    await page.getByRole('heading', { name: 'Manual journals' }).waitFor();
    await page.locator('.phone-bar').getByRole('link', { name: 'Bank' }).click();
    await page.getByRole('heading', { name: 'Bank accounts' }).waitFor();
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  // Contrast of every visible piece of text against what is behind it, as rendered.
  const contrastProblems = () => page.evaluate(() => {
    const parse = (c) => {
      let m = /^rgba?\(([^)]+)\)/.exec(c);
      if (m) { const p = m[1].split(/[ ,/]+/).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
      m = /^color\(srgb ([^)]+)\)/.exec(c);
      if (m) { const p = m[1].split(/[ /]+/).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1]; }
      return [0, 0, 0, 0];
    };
    const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
    const bgOf = (el) => {
      const stack = [];
      for (let n = el; n; n = n.parentElement) { const b = parse(getComputedStyle(n).backgroundColor); if (b[3] > 0) stack.push(b); if (b[3] === 1) break; }
      let out = [255, 255, 255, 1];
      for (const b of stack.reverse()) out = over(b, out);
      return out;
    };
    const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const bad = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const el = t.parentElement;
      if (!t.nodeValue.trim() || !el || el.offsetParent === null || el.closest('.toasts, svg, option, .sheet')) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || +cs.opacity < 1 || el.closest('[disabled], [aria-busy]')) continue;
      const bg = bgOf(el), fg = over(parse(cs.color), bg);
      const a = lum(fg), b = lum(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const px = parseFloat(cs.fontSize), large = px >= 24 || (px >= 18.66 && +cs.fontWeight >= 700);
      if (ratio < (large ? 3 : 4.5) - 0.05) bad.push(`"${t.nodeValue.trim().slice(0, 24)}" ${ratio.toFixed(2)}:1 (${el.tagName.toLowerCase()}.${el.className})`);
    }
    return [...new Set(bad)];
  });
  const LOOK = ['dashboard', 'sales', 'bills', 'bank', 'contacts', 'repeating', 'reports/pnl', 'reports/receivables', 'accounts', 'journals', 'settings'];

  await step('Light theme: all text meets contrast', async () => {
    const bad = [];
    for (const p of LOOK) { await go(p); for (const b of await contrastProblems()) bad.push(`${p}: ${b}`); }
    await go('sales'); await page.locator('table.grid tbody tr').first().click(); await page.locator('.lines-table').waitFor();
    for (const b of await contrastProblems()) bad.push(`invoice: ${b}`);
    assert.deepEqual(bad, []);
  });

  await step('Dark theme follows the device, all text meets contrast, and invoices stay white', async () => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await go('dashboard');
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(25, 33, 37)');
    const bad = [];
    for (const p of LOOK) { await go(p); for (const b of await contrastProblems()) bad.push(`${p}: ${b}`); }
    await go('sales'); await page.locator('table.grid tbody tr', { hasText: inv1 }).click(); await page.locator('.lines-table').waitFor();
    for (const b of await contrastProblems()) bad.push(`invoice: ${b}`);
    if (shots) await page.screenshot({ path: `${shots}/dark-invoice.png`, fullPage: true });
    await more('Print / PDF');
    assert.equal(await page.locator('.sheet').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
    assert.equal(await page.locator('.sheet').evaluate((el) => getComputedStyle(el).color), 'rgb(25, 33, 37)');
    if (shots) { await go('dashboard'); await page.screenshot({ path: `${shots}/dark-dashboard.png`, fullPage: true }); await go('settings'); await page.screenshot({ path: `${shots}/dark-settings.png` }); }
    await page.emulateMedia({ colorScheme: 'light' });
    assert.deepEqual(bad, []);
  });

  await step('Text follows a larger browser font size without breaking the layout', async () => {
    await go('dashboard');
    const before = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.tile-name')).fontSize));
    await page.addStyleTag({ content: 'html { font-size: 150% !important; }' });
    const after = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.tile-name')).fontSize));
    assert.ok(Math.abs(after / before - 1.5) < 0.02, `scaled ${before} -> ${after}`);
    assert.ok(before >= 11, 'smallest label is at least 11px');
    for (const p of ['dashboard', 'sales/new', 'settings']) { await go(p); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${p} overflows`); }
    await page.reload();
    await page.locator('.page h1').first().waitFor();
  });

  await step('No sideways scroll on any main page at phone width', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    for (const p of ['dashboard', 'sales', 'sales/new', 'bills', 'repeating', 'bank', 'contacts', 'reports', 'reports/pnl', 'reports/receivables', 'accounts', 'journals', 'settings']) {
      await go(p);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(over <= 0, `${p} overflows by ${over}px`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  await step('New device: client ID is pasted on the Companies page, then the company opens from Drive', async () => {
    await go('companies');
    await page.locator('tr', { hasText: 'UAT Co' }).getByRole('button', { name: 'Remove' }).click();
    await answer('Remove');
    await page.evaluate(() => localStorage.clear()); // as if this browser had never seen the app
    await page.goto(url + '#/companies');
    await page.reload();
    await page.locator('.page h1').first().waitFor();
    assert.match(await page.locator('.card', { hasText: 'Google Drive' }).innerText(), /Not set up/);
    await field('Google client ID').fill('test-client.apps.googleusercontent.com');
    await page.getByRole('button', { name: 'Save client ID' }).click();
    await page.getByRole('button', { name: 'Connect Google Drive' }).click();
    const row = page.locator('tr', { hasText: 'UAT Co' });
    await row.getByRole('button', { name: 'Open' }).click();
    await page.waitForFunction(() => document.body.dataset.route === '#/dashboard');
    assert.match(await page.locator('.page h1').first().innerText(), /UAT Co/);
  });
} finally {
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '\n      ' + r.why}`);
  console.log(`\n${results.length - failed.length} of ${results.length} steps passed`);
  await browser.close();
  server.close();
  process.exitCode = failed.length ? 1 : 0;
}

async function expectMail(n) {
  for (let i = 0; i < 40 && drive.mail.length < n; i++) await page.waitForTimeout(100);
  assert.equal(drive.mail.length, n, 'emails sent');
}

function makePdf(lines) {
  const esc = (t) => t.replace(/[\\()]/g, (c) => '\\' + c);
  const stream = 'BT /F1 12 Tf 50 780 Td 16 TL ' + lines.map((l) => `(${esc(l)}) Tj T*`).join(' ') + ' ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const at = objs.map((o, i) => { const pos = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return pos; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map((p) => String(p).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
