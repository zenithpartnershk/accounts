# Zenith Accounts

A small accounting app that runs in the browser. No server, no build step. Your books are one JSON file per company, kept in the browser and (if you connect it) in your own Google Drive. The look follows the Zenith Modernist design system.

## What it does

- Many companies, each with its own home currency, financial year and tax rates
- Invoices, bills and credit notes, with part payments and print-to-PDF
- Repeating invoices for retainers, with optional email through your Gmail: the invoice goes as a PDF attachment, others can be copied on by Cc, and each repeating invoice shows a sample of the email before anything is sent
- Payment reminders for unpaid invoices: steps you set (days before or after the due date, each with its own wording), at company, contact or repeating-invoice level. Due reminders are listed on the dashboard and wait for you to press Send; they stop when the invoice is paid
- Company logo and a payment details box on invoices, with saved payment details per currency; tick several bank accounts on one invoice to give the client a choice
- Contacts carry a company name and the recipient's first and last name: both print on invoices, and emails can greet by first name
- Upload a bill (PDF or photo) and have it read into a draft bill, by Claude or on the device
- Uploads page: drop in transfer and payment confirmations too. Claude reads each one and proposes the entry (pay a bill, payment on an invoice, transfer, spend or receive money). You review and approve each before anything is entered
- A help panel that answers questions about using the app and, if you allow it, reads your books to point out likely mistakes. You can attach photos or screenshots (button, paste or drag) for it to read
- Suggested contact and account when reconciling; contacts created from bills and bank lines when the name is clear, flagged when not
- Bank accounts in any currency, CSV statement import (Wise statements are recognised with no column setup), reconcile screen
- Multi-currency with daily exchange rates filled in for you, and realised exchange gain or loss on payment
- Double-entry ledger, manual journals, lock date
- Dashboard with eight charts (cash in and out, profit, bank balance, cash expected, ageing, top costs, top customers, income by account), last 12 months or this financial year
- Reports: profit and loss, balance sheet, trial balance, aged receivables and payables, account transactions, tax summary (CSV export and print)
- Google Drive save with a daily backup copy, plus manual export and import

## Run it

The app is plain files. It must be served over http(s); opening `index.html` by double-click does not work, because browsers block script modules on `file://`.

On your own computer:

```bash
python3 -m http.server 8080
```

Then open http://localhost:8080. To use it from any device, host the folder on a static host. See [docs/SETUP.md](docs/SETUP.md) for hosting and for the Google Drive and Gmail setup.

## Tests

```bash
npm test
```

```bash
node tests/e2e/smoke.mjs
```

```bash
node tests/e2e/uat.mjs
```

The first runs the accounting, sync, email, bill-reading and helper logic in Node, including one regression test per bug found so far. The second drives one long everyday flow in a headless browser. The third is the acceptance run: 63 named steps across every feature area, with stand-ins for Google Drive, Gmail and the rate service, reporting each step as PASS or FAIL. Both browser runs need Playwright.

## Things to know

- Deletes can be undone for 8 seconds from the bar at the foot of the page. Void, email and removing a company ask first.
- Leaving a form with unsaved changes asks first.
- Shortcuts: Ctrl/Cmd+S saves the open form, `/` goes to search, `n` starts a new item on a list page. Every list and dialog works by keyboard.
- Light or dark follows the device setting. Invoices print and email on white.
- On a phone, navigation is a bar at the bottom.

- **No server means no background work.** Repeating invoices are created, and their emails sent, when you open the company on or after the due date. Nothing happens while the app is closed.
- **Exchange rates are daily reference rates** (European Central Bank, with a second source for currencies it lacks). They are not your bank's rate; you can type over any rate.
- **Bill reading is a first draft, never a posting.** Every bill read from a file is a draft with a list of things to check. The on-device reader only gets the supplier, number, dates and total, and struggles with photos. Claude reads every line but still needs your eye.
- **Foreign bank accounts are not revalued automatically.** Post a manual journal to the bank account to revalue it.
- **One person at a time.** If two devices change the same company before syncing, the app asks which copy to keep. It does not merge.
- **Not in this version:** bank feeds, payroll, inventory, fixed-asset depreciation, quotes, purchase orders, tax filing, PDF attachments on email (the invoice is the email body).

## Layout

```
index.html        page shell
css/app.css       styles, including print
vendor/           Preact + htm, Inter font, pdf.js, Tesseract.js (OCR), Anthropic SDK bundle. No CDN.
js/core/          accounting rules, no browser code: money, tax, posting, reports, csv, matching, recurring, email, billparse, guide
js/store/         data: schema, IndexedDB, Drive calls, sync rules, rates, bill reader, helper, app state
js/ui/            screens
tests/            unit tests and the browser smoke run
```

Journals are never stored for invoices, payments or bank items. `js/core/posting.js` rebuilds them from the documents each time, so the ledger cannot disagree with the documents.

## What leaves your browser

| When | What is sent | Where |
|---|---|---|
| Drive connected | The company file, and bill files you upload | Your own Google Drive |
| You email an invoice | That invoice | Gmail, sent as you |
| A foreign currency is used | Currency codes and a date | The exchange rate services |
| You upload a bill with an Anthropic key saved | The bill file, your account names, tax rate names and supplier names | Anthropic |
| You upload a file on the Uploads page with an Anthropic key saved | The file, your company name, bank account names and codes, and contact names. A bill is then sent once more as in the row above | Anthropic |
| You ask the help panel, books access off | Your question, the page you are on, and the app's own guide. Nothing from your books | Anthropic |
| You ask the help panel, books access on | The above, plus whatever the helper looks up in that company: settings, accounts, documents, bank lines, reports, contact names | Anthropic |
| You attach a picture in the help panel | That picture, shrunk, with your question. It is not saved in the books or in Drive | Anthropic |

Without a Google client ID and without an Anthropic key, nothing but exchange rate lookups leaves the browser.

The Anthropic key and the Google client ID are stored in the browser's local storage on that device. They are never written to the company file or to this repository.
