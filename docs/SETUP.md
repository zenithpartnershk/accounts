# Setup

Set up once: somewhere to host the app, and a Google client ID so it can save to your Drive (and send email, if you want that). An Anthropic key is optional.

## 1. Host the app

The repo is a static site. Any static host works. The site holds only code; your books are never uploaded to the host.

| Host | Cost | Notes |
|---|---|---|
| Cloudflare Pages | Free | Works with a private repo. Build command: none. Output directory: `/` |
| Netlify | Free | Works with a private repo. Publish directory: `/` |
| GitHub Pages | Free for public repos | A private repo needs a paid GitHub plan |
| Your own computer | Free | `python3 -m http.server 8080`, then http://localhost:8080 |

Write down the address you end up with, for example `https://ledger.example.pages.dev`. You need it in step 2.

Browser data is tied to the address. If you change host, export each company first (Settings, Backup) or let Drive sync finish, then open them again at the new address.

## 2. Google client ID (for Drive)

About ten minutes, in the Google account whose Drive you want to use.

1. Go to https://console.cloud.google.com and create a project (any name).
2. **APIs & Services → Library**: enable **Google Drive API**. Enable **Gmail API** too if you want to email invoices.
3. **APIs & Services → OAuth consent screen**. It opens a page titled **Google Auth Platform** (search for that name if you cannot find it). Press **Get started**: give an app name and your email, under **Audience** choose **External**, give a contact email, agree, **Create**.
4. Left menu **Audience**: leave the status at **Testing** and add your own Google address under **Test users**. In a Google Workspace account **Internal** also works, if you sign in to the app with an address in that Workspace; there are then no test users to add.
5. Left menu **Data access → Add or remove scopes**: tick `.../auth/drive.file`. For email also tick `.../auth/gmail.send`.
6. Left menu **Clients → Create client**. Type: **Web application**. Under **Authorised JavaScript origins** add your app address from step 1 (no trailing slash), and `http://localhost:8080` if you also run it locally.
7. Copy the **Client ID** (ends in `.apps.googleusercontent.com`).

Then either:

- paste it in the app, on the **Companies** page under Google Drive (or later under **Settings → Google Drive and Gmail**). It is stored in that browser only, or
- put it in `js/config.js` and redeploy, so every device has it.

A client ID is public, not a secret. There is no client secret anywhere in this app.

### What the app can see

- `drive.file`: only files the app itself created. It cannot read the rest of your Drive.
- `gmail.send` (optional): send mail as you. It cannot read your mail.

### Good to know

- While the consent screen is in **Testing**, Google shows an "unverified app" notice at sign-in. That is expected for a personal app; continue past it. Only the test users you listed can sign in.
- Google sign-in in the browser lasts about an hour. After that, or after a page reload, click **Drive not connected: connect** in the corner. Changes made meanwhile are kept on the device and uploaded once you reconnect.
- Files live in a Drive folder called **Zenith Accounts**, one `.json` per company. **Zenith Accounts/backups** gets one dated copy per company per day that you make changes. Delete old ones whenever you like.
- Do not edit the JSON files by hand in Drive.

## 3. Email invoices (optional)

1. Do the Gmail parts of step 2.
2. In the app: **Settings → Connect Drive and allow sending email**.
3. Give each customer an email address in **Contacts**.
4. Edit the subject and message under **Settings → Invoice email**.

The email carries your message, and the invoice is attached as a PDF (**Settings → Invoice email → The invoice goes** switches this to the old way, with the invoice below the message). You can then press **Email** on any approved invoice.

Payment reminders use the same connection. Switch them on in **Settings → Payment reminders**. Reminders that come due are listed on the dashboard and wait for you to press **Send**. For a retainer, open **Repeating**, set the invoice to be created as **Approved**, and tick **Email each invoice**. Add anyone else who should get a copy in the **Cc** box, separated by commas.

Automatic email goes out when the app is open and connected to Google, on or after the invoice date. Invoices that are more than seven days old by then are held, and the dashboard asks you before sending them. Mail is sent from your own Gmail address, and a copy lands in your Sent folder.

## 4. Anthropic API key (optional)

Needed for three things: Claude reading uploaded bills, Claude reading transfer and payment confirmations on the Uploads page, and the help panel. Without it, bills are read on the device (weaker), confirmations are not read, and the help panel is off.

1. Go to https://console.anthropic.com, sign in, and add a payment method.
2. Create an API key. Set a low monthly spend limit on it; this app needs very little.
3. In the app: **Settings → Reading uploaded bills**, paste the key.

The key is stored in that browser only. Anyone who can use that browser profile can use the key, so do not save it on a shared computer. To remove it, clear the box.

Cost is charged to your Anthropic account: roughly a cent or two per bill read, and less than a cent per help question.

## 5. Exchange rates

Nothing to set up. Rates come from free public services and are saved in the browser per day. If the note under a rate says none was found, type the rate in.

## Moving to a new device

Open the app. On the Companies page paste the Google client ID under Google Drive and press **Save client ID**, then **Connect Google Drive**. The page then lists what is in Drive. Press **Open**. You do not need to create a company first.
