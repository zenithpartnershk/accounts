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
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}/`;
const shots = process.env.SHOTS;

// A one-page PDF with real text, built by hand so the test needs no PDF library.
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
  await page.locator('.page-head').getByRole('button', { name: 'Add bank account' }).click();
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
  await field('To').selectOption('+');                      // opens the real contact form
  await page.getByRole('dialog', { name: 'New contact' }).locator('label.field', { hasText: 'Name' }).first().locator('input').fill('Acme Ltd');
  await page.getByRole('dialog', { name: 'New contact' }).getByRole('button', { name: 'Save' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('label.field select')].some((el) => el.selectedOptions[0]?.textContent === 'Acme Ltd'));
  await page.locator('.lines-table input[placeholder=Description]').fill('Consulting');
  await page.locator('.lines-table tbody tr').first().locator('input.num').nth(1).fill('1000');
  await page.locator('.lines-table tbody tr').first().locator('select').first().selectOption({ label: '4000 Sales' });
  assert.equal(await field('Shown on this invoice').inputValue(), 'Bank: HSBC\nAccount: 123-456');
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('heading', { name: /Invoice INV-0001/ }).waitFor();
  await page.getByText('Awaiting payment').first().waitFor();
  await shot('invoice');

  // print view
  await page.getByRole('button', { name: 'More' }).click();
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
  // the account is suggested from the words in the line; no contact is invented for "Office rent"
  assert.equal(await rent.locator('label.field', { hasText: 'Account' }).locator('select').evaluate((el) => el.selectedOptions[0].textContent), '6250 Rent');
  await rent.getByText('Suggested: words in the bank line').waitFor();
  await rent.getByText('No name found in this bank line').waitFor();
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
  await page.getByRole('alertdialog', { name: 'Create invoices now?' }).getByRole('button', { name: 'Create them' }).click();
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

  // upload a bill (PDF with a text layer), read on this device into a draft
  const billLines = ['ACME CLOUD LIMITED', 'Tax Invoice', 'Invoice No: AC-20417', 'Invoice Date: 14/11/2026', 'Due Date: 14/12/2030',
    'Hosting subscription November        HKD 1,200.00', 'Total Due       HKD 1,200.00'];
  await page.goto(url + '#/bills');
  await page.locator('label.button input[type=file]').setInputFiles({ name: 'acme.pdf', mimeType: 'application/pdf', buffer: makePdf(billLines) });
  await page.getByRole('heading', { name: /Bill AC-20417/ }).waitFor();
  await page.getByText('Read from acme.pdf on this device').waitFor();
  assert.equal(await field('Date').inputValue(), '2026-11-14');
  assert.equal(await field('Due date').inputValue(), '2030-12-14');
  assert.equal(await page.locator('.lines-table tbody tr').first().locator('input.num').nth(1).inputValue(), '1200.00');
  assert.match(await page.locator('.lines-table tbody tr select').first().evaluate((el) => el.selectedOptions[0].textContent), /6350 Software/);
  await page.getByText('original file was not kept').waitFor();
  await shot('bill-read');
  await page.getByRole('button', { name: 'Add as a new contact' }).click();
  await page.getByText('Contact added').waitFor();
  assert.equal(await field('From').evaluate((el) => el.selectedOptions[0].textContent), 'ACME CLOUD LIMITED');
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Awaiting payment').first().waitFor();
  await page.locator('.banner.read').waitFor({ state: 'detached' });

  // a photo of the same bill goes through OCR, and is flagged as a likely duplicate
  const shotPage = await browser.newPage({ viewport: { width: 900, height: 520 } });
  await shotPage.setContent(`<body style="font:22px Arial;padding:30px;background:#fff;color:#000">${billLines.map((l) => `<div style="white-space:pre">${l}</div>`).join('')}</body>`);
  const photo = await shotPage.screenshot({ type: 'png' });
  await shotPage.close();
  await page.goto(url + '#/bills');
  await page.locator('label.button input[type=file]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: photo });
  await page.getByText('Read from photo.png on this device').waitFor({ timeout: 90000 });
  assert.equal(await field('Their invoice number').inputValue(), 'AC-20417');
  assert.equal(await page.locator('.lines-table tbody tr').first().locator('input.num').nth(1).inputValue(), '1200.00');
  await page.getByText(/looks like a bill you already have \(AC-20417/).waitFor();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('heading', { name: 'Bills', exact: true }).waitFor();

  // with an API key saved, the bill goes to Claude (a stand-in here) and comes back itemised
  const claudeCalls = [];
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    claudeCalls.push({ url: req.url(), headers: await req.allHeaders(), body: req.postDataJSON() });
    const extraction = { supplierName: 'ACME CLOUD LIMITED', billNumber: 'AC-20555', date: '2026-11-28', dueDate: '2026-12-28', currency: 'USD', taxMode: 'none',
      lines: [{ description: 'Hosting', quantity: '1', unitPrice: '80.00', accountCode: '6350', taxRateName: '' }, { description: 'Support hours', quantity: '2', unitPrice: '35.00', accountCode: '6100', taxRateName: '' }],
      total: '150.00', tax: '', unsure: [], notes: '' };
    return route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
      content: [{ type: 'text', text: JSON.stringify(extraction) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }) });
  });
  await page.goto(url + '#/settings');
  await field('Anthropic API key').fill('sk-ant-test-key');
  await page.getByText('Unsaved changes').waitFor();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.getByText('Settings saved').waitFor();
  await page.goto(url + '#/bills');
  await page.locator('label.button input[type=file]').setInputFiles({ name: 'acme2.pdf', mimeType: 'application/pdf', buffer: makePdf(billLines) });
  await page.getByText('Read from acme2.pdf by Claude').waitFor();
  assert.equal(claudeCalls.length, 1);
  const sent = claudeCalls[0];
  assert.ok(sent.url.includes('/v1/messages'));
  assert.equal(sent.body.model, 'claude-sonnet-5-5');
  assert.equal(sent.body.fallbacks, 'default');
  assert.match(sent.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  assert.equal(sent.headers.authorization, 'Bearer sk-ant-test-key'); // this SDK version sends the key as a bearer token
  assert.equal(sent.body.messages[0].content[0].type, 'document');
  assert.equal(sent.body.messages[0].content[0].source.media_type, 'application/pdf');
  assert.ok(sent.body.messages[0].content[1].text.includes('6350 Software and Subscriptions'));
  assert.equal(sent.body.output_config.format.type, 'json_schema');
  assert.equal(await field('From').evaluate((el) => el.selectedOptions[0].textContent), 'ACME CLOUD LIMITED'); // matched the contact added earlier
  assert.equal(await field('Currency').inputValue(), 'USD');
  assert.equal(await field('Rate').inputValue(), '7.8');
  assert.equal(await page.locator('.lines-table tbody tr').count(), 2);
  assert.match(await page.locator('.lines-table tbody tr').nth(1).locator('select').first().evaluate((el) => el.selectedOptions[0].textContent), /6100 Professional Fees/);
  assert.match(await page.locator('.totals .grand').innerText(), /150\.00/);
  assert.equal(await page.getByText(/add up to/).count(), 0);
  await shot('bill-claude');
  // the key lives in this browser only, never in the company file
  const saved = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('ledger'); r.onsuccess = () => { const q = r.result.transaction('companies').objectStore('companies').getAll(); q.onsuccess = () => res(JSON.stringify(q.result)); }; }));
  assert.ok(!saved.includes('sk-ant-test-key'));
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('heading', { name: 'Bills', exact: true }).waitFor();

  // help panel: question goes out with the guide and the page name, books stay behind, answer streams back
  await page.unroute('https://api.anthropic.com/**');
  const helpCalls = [];
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    helpCalls.push(req.postDataJSON());
    const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const body = ev('message_start', { message: { id: 'msg_2', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } })
      + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '1. Open Repeating.\n' } })
      + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '2. Press New repeating invoice.' } })
      + ev('content_block_stop', { index: 0 })
      + ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } })
      + ev('message_stop', {});
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body });
  });
  await page.goto(url + '#/bills');
  await page.getByRole('button', { name: 'Ask for help' }).click();
  await page.getByRole('button', { name: 'How do I set up a monthly retainer invoice?' }).click();
  await page.locator('.msg.assistant .said', { hasText: '2. Press New repeating invoice.' }).waitFor();
  assert.equal(await page.locator('.msg.assistant .said').innerText(), '1. Open Repeating.\n2. Press New repeating invoice.');
  const h = helpCalls[0];
  assert.equal(h.model, 'claude-sonnet-5-5');
  assert.equal(h.stream, true);
  assert.ok(h.system[0].text.includes('ZENITH ACCOUNTS: HOW THE APP WORKS'));
  assert.deepEqual(h.system[0].cache_control, { type: 'ephemeral' });
  assert.equal(h.messages.at(-1).content, 'How do I set up a monthly retainer invoice?\n\n(I am on the Bills page.)');
  const wire = JSON.stringify(h);
  for (const secret of ['Acme Ltd', 'INV-0001', 'HSBC', 'Test Co']) assert.ok(!wire.includes(secret), `books leaked: ${secret}`);
  await page.getByLabel('Your question').fill('And then?');
  await page.getByLabel('Your question').press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.msg.assistant').length === 2 && !document.querySelector('.help-ask button').textContent.includes('Answering'));
  assert.deepEqual(helpCalls[1].messages.map((m) => m.role), ['user', 'assistant', 'user']);
  await shot('help');
  assert.equal(helpCalls[0].tools, undefined); // books access not given yet: no tools, nothing to read

  // pictures: a file that is not a picture is refused; a screenshot is shown, can be removed, and goes out ahead of the words as a JPEG
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const attach = page.locator('.help-ask input[type=file]');
  await attach.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await page.locator('.help-ask [role=alert]', { hasText: 'notes.txt is not a picture' }).waitFor();
  assert.equal(await page.locator('.pics.waiting img').count(), 0);
  await attach.setInputFiles([{ name: 'screen.png', mimeType: 'image/png', buffer: png }, { name: 'second.png', mimeType: 'image/png', buffer: png }]);
  await page.locator('.pics.waiting img').nth(1).waitFor();
  await page.getByRole('button', { name: 'Remove second.png' }).click();
  assert.equal(await page.locator('.pics.waiting img').count(), 1);
  await page.getByText('Pictures you attach are sent to Anthropic').waitFor();
  const before = helpCalls.length;
  await page.getByLabel('Your question').fill('What is wrong on this screen?');
  await page.getByLabel('Your question').press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.msg.assistant').length === 3 && !document.querySelector('.help-ask button').textContent.includes('Answering'));
  const sentPic = helpCalls[before].messages.at(-1).content;
  assert.deepEqual(sentPic.map((b) => b.type), ['image', 'text']);
  assert.equal(sentPic[0].source.type, 'base64');
  assert.equal(sentPic[0].source.media_type, 'image/jpeg');
  assert.equal(Buffer.from(sentPic[0].source.data, 'base64').subarray(0, 3).toString('hex'), 'ffd8ff', 'a real JPEG went out');
  assert.equal(sentPic[1].text, 'What is wrong on this screen?\n\n(I am on the Bills page.)');
  assert.equal(await page.locator('.msg.user .pics img').count(), 1);       // shown in the chat
  assert.equal(await page.locator('.pics.waiting').count(), 0);              // and cleared from the box
  // a picture alone is a question too, pasted straight into the box
  await page.getByLabel('Your question').evaluate((el, b64) => {
    const file = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'pasted.png', { type: 'image/png' });
    const dt = new DataTransfer(); dt.items.add(file);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, png.toString('base64'));
  await page.locator('.pics.waiting img').waitFor();
  await page.locator('.help-ask button[type=submit]').click();
  await page.waitForFunction(() => document.querySelectorAll('.msg.assistant').length === 4 && !document.querySelector('.help-ask button').textContent.includes('Answering'));
  assert.equal(helpCalls.at(-1).messages.at(-1).content.at(-1).text, 'Please look at the attached picture.\n\n(I am on the Bills page.)');
  assert.equal(helpCalls.at(-1).messages.filter((m) => Array.isArray(m.content)).length, 2);
  await shot('help-picture');

  // allow books access: the helper calls a read-only tool, gets the findings back, then answers
  await page.unroute('https://api.anthropic.com/**');
  const bookCalls = [];
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    bookCalls.push(req.postDataJSON());
    const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const start = ev('message_start', { message: { id: 'msg_' + bookCalls.length, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } });
    const body = bookCalls.length === 1
      ? start + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Let me look.' } }) + ev('content_block_stop', { index: 0 })
        + ev('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'run_checks', input: {} } }) + ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } }) + ev('content_block_stop', { index: 1 })
        + ev('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 9 } }) + ev('message_stop', {})
      : start + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'One bill is unpaid: AC-20417.' } }) + ev('content_block_stop', { index: 0 })
        + ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } }) + ev('message_stop', {});
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body });
  });
  await page.getByRole('button', { name: 'Clear' }).click();
  await page.getByText("Let the helper read Test Co's books?").waitFor(); // asked once per company, off until answered
  await page.getByRole('button', { name: 'Yes, let it read' }).click();
  await page.getByText('Books access is on').waitFor();
  await page.getByRole('button', { name: 'Check my books for mistakes.' }).click();
  await page.locator('.msg.assistant .said', { hasText: 'One bill is unpaid: AC-20417.' }).waitFor();
  assert.equal(await page.locator('.msg.assistant .said').innerText(), 'Let me look.\n\nOne bill is unpaid: AC-20417.');
  assert.equal(bookCalls.length, 2);
  assert.deepEqual(bookCalls[0].tools.map((t) => t.name).slice(0, 2), ['get_overview', 'run_checks']);
  assert.ok(bookCalls[0].system[0].text.includes('READING THEIR BOOKS'));
  const back = bookCalls[1].messages.at(-1);
  assert.equal(back.role, 'user');
  assert.equal(back.content[0].type, 'tool_result');
  assert.equal(back.content[0].tool_use_id, 'toolu_1');
  const findings = JSON.parse(back.content[0].content).findings;
  assert.ok(Array.isArray(findings));
  assert.deepEqual(bookCalls[1].messages.at(-2).content.map((b) => b.type), ['text', 'tool_use']); // assistant turn sent back whole
  assert.ok(!JSON.stringify(bookCalls).includes('sk-ant-test-key'));
  // switching it off again removes the tools
  await page.getByRole('button', { name: 'Turn off' }).click();
  await page.getByText('Books access is off').waitFor();
  await shot('help-books');
  await page.getByRole('button', { name: 'Close help' }).click();

  // other screens render
  for (const p of ['dashboard', 'bills', 'contacts', 'accounts', 'journals', 'journals/new', 'settings', 'reports', 'reports/tax', 'reports/account', 'reports/payables']) {
    await page.goto(url + '#/' + p);
    await page.locator('.page h1').waitFor();
  }
  // dashboard charts
  await page.goto(url + '#/dashboard');
  await page.locator('.chart').nth(7).waitFor();
  assert.equal(await page.locator('.chart').count(), 8);
  assert.equal(await page.locator('.chart-empty').count(), 0);
  const chart = (title) => page.locator('.chart', { has: page.getByRole('heading', { name: title }) });
  // top customers: all income here came from Acme
  assert.match(await chart('Top customers').locator('.hbar').first().innerText(), /Acme Ltd\s+6,780\.00/);
  assert.match(await chart('Top costs').innerText(), /Rent\s+250\.00/);
  assert.match(await chart('Who owes you, by age').locator('.hbar').first().innerText(), /Current\s+5,000\.00/);
  // hover readout on this month's profit column
  const profitHits = chart('Profit by month').locator('rect.hit');
  assert.equal(await profitHits.count(), 12);
  await profitHits.last().hover();
  assert.match(await chart('Profit by month').locator('.chart-tip').innerText(), /6,525\.00\s*Profit/);
  assert.match(await profitHits.last().getAttribute('aria-label'), /Profit 6,525\.00/);
  // figures table
  await chart('Money in and out').getByRole('button', { name: 'Show figures' }).click();
  assert.match(await chart('Money in and out').locator('.chart-table tbody tr').last().innerText(), /1,775\.00\s+250\.00/);
  // period switch changes the month charts and leaves the "today" charts alone
  const agedBefore = await chart('Who owes you, by age').innerText();
  await page.getByRole('button', { name: 'This financial year' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.chart')[1].querySelectorAll('rect.hit').length < 12 || new Date().getMonth() === 11);
  assert.match(await chart('Profit by month').locator('.chart-note').innerText(), /this financial year/);
  assert.equal(await chart('Who owes you, by age').innerText(), agedBefore);
  await page.reload();
  await page.getByRole('button', { name: 'This financial year', pressed: true }).waitFor(); // choice is remembered
  await page.getByRole('button', { name: 'Last 12 months' }).click();
  await shot('dashboard');
  // phone width: one column, no sideways scroll
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('.chart').first().waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot('dashboard-phone');
  await page.setViewportSize({ width: 1280, height: 900 });

  // reconcile: a clear new name makes a contact on save; an unclear one is flagged and makes nothing
  await page.goto(url + '#/bank');
  await page.locator('.tile', { hasText: 'HKD Current' }).click();
  await page.getByRole('button', { name: 'Import statement' }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 's2.csv', mimeType: 'text/csv',
    buffer: Buffer.from(`Date,Description,Amount\n${dmy},FPS TRANSFER BRIGHT SIGNS LTD 20261201 REF77,-300.00\n${dmy},POS 4421 STARBUCKS,-45.00\n`) });
  await page.getByText('2 new lines').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByText('Reconcile (2)').waitFor();
  const signs = page.locator('.recon', { hasText: 'BRIGHT SIGNS' });
  assert.equal(await signs.getByLabel('New contact name').inputValue(), 'Bright Signs Ltd');
  await signs.getByText('No account could be suggested').waitFor();
  await signs.locator('label.field', { hasText: 'Account' }).locator('select').selectOption({ label: '6000 Advertising' });
  await shot('reconcile-suggest');
  await signs.getByRole('button', { name: 'Save and reconcile' }).click();
  await page.getByText('Contact "Bright Signs Ltd" created').waitFor();
  const coffee = page.locator('.recon', { hasText: 'STARBUCKS' });
  await coffee.getByText('Not sure who this is').waitFor();
  assert.equal(await coffee.getByLabel('New contact name').count(), 0);
  await coffee.locator('label.field', { hasText: 'Account' }).locator('select').selectOption({ label: '6500 General Expenses' });
  await coffee.getByRole('button', { name: 'Save and reconcile' }).click();
  await page.getByText('Reconcile (0)').waitFor();
  await page.goto(url + '#/contacts');
  await page.locator('tr', { hasText: 'Bright Signs Ltd' }).waitFor();
  assert.equal(await page.locator('tr', { hasText: /starbucks/i }).count(), 0);

  // data survives a reload
  await page.goto(url + '#/dashboard');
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
