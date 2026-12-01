# Ledger

A small accounting app that runs in the browser. No server, no build step. Your books are one JSON file per company, kept in the browser and (if you connect it) in your own Google Drive.

## What it does

- Many companies, each with its own home currency, financial year and tax rates
- Invoices, bills and credit notes, with part payments and print-to-PDF
- Repeating invoices for retainers, with optional email through your Gmail
- Bank accounts in any currency, CSV statement import, reconcile screen
- Multi-currency with realised exchange gain or loss on payment
- Double-entry ledger, manual journals, lock date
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

The first runs the accounting, sync and email logic in Node. The second drives the real app in a headless browser (needs Playwright).

## Things to know

- **No server means no background work.** Repeating invoices are created, and their emails sent, when you open the company on or after the due date. Nothing happens while the app is closed.
- **Exchange rates are typed in by hand.** The app does not fetch rates.
- **Foreign bank accounts are not revalued automatically.** Post a manual journal to the bank account to revalue it.
- **One person at a time.** If two devices change the same company before syncing, the app asks which copy to keep. It does not merge.
- **Not in this version:** bank feeds, payroll, inventory, fixed-asset depreciation, quotes, purchase orders, tax filing, PDF attachments on email (the invoice is the email body).

## Layout

```
index.html        page shell
css/app.css       styles, including print
vendor/           Preact + htm (one file, no CDN)
js/core/          accounting rules, no browser code: money, tax, posting, reports, csv, matching, recurring, email
js/store/         data: schema, IndexedDB, Drive calls, sync rules, app state
js/ui/            screens
tests/            unit tests and the browser smoke run
```

Journals are never stored for invoices, payments or bank items. `js/core/posting.js` rebuilds them from the documents each time, so the ledger cannot disagree with the documents.
