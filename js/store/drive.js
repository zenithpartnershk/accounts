// Google Drive REST calls from the browser. Scope is drive.file: the app can
// only see files it created itself.

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,headRevisionId,modifiedTime,trashed,appProperties';

let tokenClient, token = null, tokenExpiry = 0, clientId = '', wantGmail = false, gmailOk = false;

function loadGis() {
  return new Promise((resolve, reject) => {
    if (globalThis.google?.accounts?.oauth2) return resolve();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Google sign-in. Check your connection.'));
    document.head.append(s);
  });
}

export const isSignedIn = () => !!token && Date.now() < tokenExpiry;
export const canSendMail = () => isSignedIn() && gmailOk;

// interactive=false tries a silent refresh and fails quietly if Google needs a click.
// gmail: also ask for permission to send mail (only when the user turns emailing on).
export async function signIn(id, { interactive = true, gmail = wantGmail } = {}) {
  if (!id) throw new Error('Add a Google client ID in Settings first.');
  await loadGis();
  if (!tokenClient || clientId !== id || gmail !== wantGmail) {
    clientId = id;
    wantGmail = gmail;
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: id, scope: gmail ? `${DRIVE_SCOPE} ${GMAIL_SCOPE}` : DRIVE_SCOPE, callback: () => {},
    });
  }
  await new Promise((resolve, reject) => {
    tokenClient.callback = (r) => {
      if (r.error) return reject(new Error(r.error_description || r.error));
      token = r.access_token;
      tokenExpiry = Date.now() + (r.expires_in - 60) * 1000;
      gmailOk = google.accounts.oauth2.hasGrantedAllScopes(r, GMAIL_SCOPE);
      resolve();
    };
    tokenClient.error_callback = (e) => reject(new Error(e.message || e.type || 'Sign-in was cancelled'));
    tokenClient.requestAccessToken({ prompt: interactive ? '' : 'none' });
  });
}

export function signOut() {
  if (token && globalThis.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
  token = null;
  tokenExpiry = 0;
}

async function call(url, opts = {}, retry = true) {
  if (!isSignedIn()) await signIn(clientId, { interactive: false });
  const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` } });
  if (res.status === 401 && retry) {
    token = null;
    await signIn(clientId, { interactive: false });
    return call(url, opts, false);
  }
  if (!res.ok) {
    const err = new Error(`Google Drive error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

const json = async (url, opts) => (await call(url, opts)).json();
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

async function find(q) {
  const r = await json(`${API}/files?q=${encodeURIComponent(q + ' and trashed=false')}&fields=files(${FIELDS})&pageSize=200`);
  return r.files;
}

export async function ensureFolder(name, parent = 'root') {
  const hit = await find(`name='${esc(name)}' and mimeType='${FOLDER}' and '${parent}' in parents`);
  if (hit[0]) return hit[0].id;
  const r = await json(`${API}/files?fields=id`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }),
  });
  return r.id;
}

function multipart(meta, body) {
  const b = 'ledger' + Math.random().toString(36).slice(2);
  return {
    headers: { 'Content-Type': `multipart/related; boundary=${b}` },
    body: `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`,
  };
}

export const listCompanyFiles = (folderId) => find(`'${folderId}' in parents and mimeType='application/json'`);

export const createFile = (folderId, name, companyId, body) =>
  json(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, {
    method: 'POST', ...multipart({ name, parents: [folderId], mimeType: 'application/json', appProperties: { companyId } }, body),
  });

export const updateFile = (fileId, name, body) =>
  json(`${UPLOAD}/files/${fileId}?uploadType=multipart&fields=${FIELDS}`, { method: 'PATCH', ...multipart({ name }, body) });

// null when the file is gone or in the bin.
export async function getFile(fileId) {
  try {
    const f = await json(`${API}/files/${fileId}?fields=${FIELDS}`);
    return f.trashed ? null : f;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export const download = async (fileId) => (await call(`${API}/files/${fileId}?alt=media`)).json();

export const copyFile = (fileId, folderId, name) =>
  json(`${API}/files/${fileId}/copy?fields=id`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, parents: [folderId] }),
  });

// raw: base64url RFC 5322 message (see core/email.js). Sent from the signed-in Gmail account.
export const sendMail = (raw) =>
  json('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }),
  });

// A binary file (a bill PDF or photo) into a Drive folder.
export function uploadBinary(folderId, name, mime, blob) {
  const b = 'ledger' + Math.random().toString(36).slice(2);
  const head = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folderId], mimeType: mime })}\r\n--${b}\r\nContent-Type: ${mime}\r\n\r\n`;
  return json(`${UPLOAD}/files?uploadType=multipart&fields=id,name`, {
    method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body: new Blob([head, blob, `\r\n--${b}--`]),
  });
}

export const downloadBlob = async (fileId) => (await call(`${API}/files/${fileId}?alt=media`)).blob();
