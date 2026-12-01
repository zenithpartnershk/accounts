# Setup

Two things to set up once: somewhere to host the app, and a Google client ID so it can save to your Drive (and send email, if you want that).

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
3. **APIs & Services → OAuth consent screen**: choose **External**, fill in the app name and your email. Leave it in **Testing** and add your own Google address under **Test users**.
4. On the scopes step add `.../auth/drive.file`. For email also add `.../auth/gmail.send`.
5. **APIs & Services → Credentials → Create credentials → OAuth client ID**. Type: **Web application**.
6. Under **Authorised JavaScript origins** add your app address from step 1 (no trailing slash), and `http://localhost:8080` if you also run it locally.
7. Copy the **Client ID** (ends in `.apps.googleusercontent.com`).

Then either:

- paste it in the app under **Settings → Google Drive and Gmail** (stored in that browser only), or
- put it in `js/config.js` and redeploy, so every device has it.

A client ID is public, not a secret. There is no client secret anywhere in this app.

### What the app can see

- `drive.file`: only files the app itself created. It cannot read the rest of your Drive.
- `gmail.send` (optional): send mail as you. It cannot read your mail.

### Good to know

- While the consent screen is in **Testing**, Google shows an "unverified app" notice at sign-in. That is expected for a personal app; continue past it. Only the test users you listed can sign in.
- Google sign-in in the browser lasts about an hour. After that, or after a page reload, click **Drive not connected: connect** in the corner. Changes made meanwhile are kept on the device and uploaded once you reconnect.
- Files live in a Drive folder called **Ledger**, one `.json` per company. **Ledger/backups** gets one dated copy per company per day that you make changes. Delete old ones whenever you like.
- Do not edit the JSON files by hand in Drive.

## 3. Email invoices (optional)

1. Do the Gmail parts of step 2.
2. In the app: **Settings → Connect Drive and allow sending email**.
3. Give each customer an email address in **Contacts**.
4. Edit the subject and message under **Settings → Invoice email**.

You can then press **Email** on any approved invoice. For a retainer, open **Repeating**, set the invoice to be created as **Approved**, and tick **Email each invoice**.

Automatic email goes out when the app is open and connected to Google, on or after the invoice date. Invoices that are more than seven days old by then are held, and the dashboard asks you before sending them. Mail is sent from your own Gmail address, and a copy lands in your Sent folder.

## Moving to a new device

Open the app, connect Google Drive, and the Companies page lists what is in Drive. Press **Open**.
