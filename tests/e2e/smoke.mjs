// End-to-end smoke run. Usage: node tests/e2e/smoke.mjs  (serves the repo itself)
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('../../', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  try {
    const path = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
    const file = join(root, path === '/' ? 'index.html' : path);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}/`;
const shots = process.env.SHOTS;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
// Stand-in for the exchange rate service: 1 USD = 7.8 HKD on any date.
const rateCalls = [];
await page.route(/frankfurter\.(dev|app)|open\.er-api\.com/, (route) => {
  rateCalls.push(route.request().url());
  route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ base: 'USD', date: '2026-11-30', rates: { HKD: 7.8, EUR: 0.9 } }) });
});
let promptText = '';
page.on('dialog', (d) => d.accept(promptText));
const shot = async (name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
const field = (label) => page.locator('label.field', { has: page.locator('.label', { hasText: new RegExp(`^${label}`) }) }).locator('input, select, textarea').first();

try {
  await page.goto(url);
  // company
  await field('Name').fill('Test Co');
  await page.getByRole('button', { name: 'Create company' }).click();
  await page.getByRole('heading', { name: 'Test Co' }).waitFor();

  // bank account
  await page.goto(url + '#/bank');
  await page.getByRole('button', { name: 'Add bank account' }).click();
  await page.getByRole('dialog').locator('label.field', { hasText: 'Name' }).locator('input').fill('HKD Current');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await page.locator('.tile', { hasText: 'HKD Current' }).waitFor();

  // logo and payment details in settings
  await page.goto(url + '#/settings');
  await page.locator('input[aria-label="Choose logo"]').setInputFiles({ name: 'logo.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') });
  await page.locator('.logo-preview').waitFor();
  await page.getByRole('button', { name: 'Add payment details' }).click();
  await page.locator('.profile input').first().fill('HKD bank');
  await page.locator('.profile textarea').fill('Bank: HSBC\nAccount: 123-456');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.getByText('Settings saved').waitFor();
  await shot('settings');

  // invoice
  await page.goto(url + '#/sales/new');
  promptText = 'Acme Ltd';
  await field('To').selectOption('+');
  await page.locator('.lines-table input[placeholder=Description]').fill('Consulting');
  await page.locator('.lines-table tbody tr').first().locator('input.num').nth(1).fill('1000');
  await page.locator('.lines-table tbody tr').first().locator('select').first().selectOption({ label: '4000 Sales' });
  assert.equal(await field('Shown on this invoice').inputValue(), 'Bank: HSBC\nAccount: 123-456');
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('heading', { name: /Invoice INV-0001/ }).waitFor();
  await page.getByText('Awaiting payment').first().waitFor();
  await shot('invoice');

  // print view
  await page.getByRole('button', { name: 'Print / PDF' }).click();
  await page.locator('.sheet', { hasText: 'INVOICE' }).waitFor();
  assert.match(await page.locator('.sheet').innerText(), /Acme Ltd[\s\S]*Consulting[\s\S]*1,000\.00/);
  assert.match(await page.locator('.sheet').innerText(), /PAYMENT DETAILS\s+Bank: HSBC\s+Account: 123-456/i);
  assert.ok((await page.locator('.sheet img').getAttribute('src')).startsWith('data:image/png;base64,'));
  await shot('print');

  // statement import + reconcile
  await page.goto(url + '#/bank');
  await page.locator('.tile', { hasText: 'HKD Current' }).click();
  await page.getByRole('button', { name: 'Import statement' }).click();
  const today = new Date();
  const dmy = `${String(today.getDate()).padStart(2, '0')}/${String(today.getMonth() + 1).padStart(2, '0')}/${today.getFullYear()}`;
  await page.locator('input[type=file]').setInputFiles({ name: 's.csv', mimeType: 'text/csv',
    buffer: Buffer.from(`Date,Description,Amount\n${dmy},ACME LTD INV-0001,"1,000.00"\n${dmy},Office rent,-250.00\n`) });
  await page.getByText('2 new lines').waitFor();
  await shot('import');
  await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByText('Reconcile (2)').waitFor();
  await shot('reconcile');

  const acme = page.locator('.recon', { hasText: 'ACME LTD' });
  await acme.getByText('same amount').waitFor();
  await acme.locator('input[type=checkbox]').check();
  await acme.getByRole('button', { name: 'Record payment received' }).click();
  await page.getByText('Reconcile (1)').waitFor();

  const rent = page.locator('.recon', { hasText: 'Office rent' });
  await rent.locator('label.field', { hasText: 'Account' }).locator('select').selectOption({ label: '6250 Rent' });
  await rent.getByRole('button', { name: 'Save and reconcile' }).click();
  await page.getByText('Reconcile (0)').waitFor();

  // importing the same file again adds nothing
  await page.getByRole('button', { name: 'Import statement' }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 's.csv', mimeType: 'text/csv',
    buffer: Buffer.from(`Date,Description,Amount\n${dmy},ACME LTD INV-0001,"1,000.00"\n${dmy},Office rent,-250.00\n`) });
  await page.getByText('0 new lines, 2 already imported').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Account transactions' }).click();
  await page.locator('table.grid tbody tr').first().waitFor();
  assert.match(await page.locator('table.grid').innerText(), /750\.00/);
  await shot('transactions');

  // invoice is now paid
  await page.goto(url + '#/sales');
  await page.locator('tr', { hasText: 'INV-0001' }).getByText('Paid').waitFor();

  // repeating invoice due today is created at once
  await page.goto(url + '#/repeating/new');
  await field('To').selectOption({ label: 'Acme Ltd' });
  await page.locator('.lines-table input[placeholder=Description]').fill('Retainer [Month] [Year]');
  await page.locator('.lines-table tbody tr').first().locator('input.num').nth(1).fill('5000');
  await page.locator('.lines-table tbody tr').first().locator('select').first().selectOption({ label: '4000 Sales' });
  await field('Create as').selectOption('approved');
  await shot('repeating');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('heading', { name: 'Repeating invoices' }).waitFor();
  await page.goto(url + '#/sales');
  await page.locator('tr', { hasText: 'INV-0002' }).getByText('Awaiting payment').waitFor();
  await page.locator('tr', { hasText: 'INV-0002' }).click();
  const month = today.toLocaleString('en', { month: 'long' });
  assert.equal(await page.locator('.lines-table input[placeholder=Description]').inputValue(), `Retainer ${month} ${today.getFullYear()}`);

  // foreign currency invoice, paid into the HKD account at a worse rate
  await page.goto(url + '#/sales/new');
  await field('To').selectOption({ label: 'Acme Ltd' });
  await field('Currency').selectOption('USD');
  await page.waitForFunction(() => [...document.querySelectorAll('label.field')].some((l) => /^Rate/.test(l.textContent) && l.querySelector('input').value === '7.8'));
  await page.getByText('European Central Bank rate for 2026-11-30').waitFor();
  assert.ok(rateCalls.some((u) => u.includes('base=USD')));
  await page.locator('.lines-table input[placeholder=Description]').fill('US work');
  await page.locator('.lines-table tbody tr').first().locator('input.num').nth(1).fill('100');
  await page.locator('.lines-table tbody tr').first().locator('select').first().selectOption({ label: '4000 Sales' });
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('heading', { name: /Invoice INV-0003/ }).waitFor();
  await page.getByRole('button', { name: 'Record payment' }).click();
  const dlg = page.getByRole('dialog');
  const bankAmt = dlg.locator('label.field', { hasText: 'Amount in bank (HKD)' }).locator('input');
  assert.equal(await bankAmt.inputValue(), '780.00');
  await bankAmt.fill('775');
  await bankAmt.blur();
  await dlg.getByText('Rate 7.750000').waitFor();
  await dlg.getByRole('button', { name: 'Save' }).click();
  await page.locator('.page-head .badge', { hasText: 'Paid' }).waitFor();

  // reports
  await page.goto(url + '#/reports/pnl');
  const pnl = await page.locator('.report-table').innerText();
  assert.match(pnl, /4000 Sales\s+6,780\.00/);
  assert.match(pnl, /6250 Rent\s+250\.00/);
  assert.match(pnl, /Foreign Exchange Gain or Loss\s+5\.00/);
  assert.match(pnl, /Net profit\s+6,525\.00/);
  await shot('pnl');
  await page.goto(url + '#/reports/balance');
  const bs = await page.locator('.report-table').innerText();
  assert.match(bs, /Net assets\s+6,525\.00/);
  assert.match(bs, /Total equity\s+6,525\.00/);
  await page.goto(url + '#/reports/trial');
  await page.locator('.r-grand').waitFor();
  await page.goto(url + '#/reports/receivables');
  assert.match(await page.locator('.report-table').innerText(), /Acme Ltd\s+5,000\.00/);

  // other screens render
  for (const p of ['dashboard', 'bills', 'contacts', 'accounts', 'journals', 'journals/new', 'settings', 'reports', 'reports/tax', 'reports/account', 'reports/payables']) {
    await page.goto(url + '#/' + p);
    await page.locator('.page h1').waitFor();
  }
  await page.goto(url + '#/dashboard');
  await shot('dashboard');

  // data survives a reload
  await page.reload();
  await page.getByRole('heading', { name: 'Test Co' }).waitFor();
  await page.locator('.tile', { hasText: 'Owed to you' }).getByText('5,000.00').waitFor();

  assert.deepEqual(errors, []);
  console.log('smoke: ok');
} catch (e) {
  await shot('failure');
  console.error('console errors:', errors);
  throw e;
} finally {
  await browser.close();
  server.close();
}
