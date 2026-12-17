// Reads an uploaded bill (PDF or picture) into an "extraction" (see core/billparse.js).
// Two readers: Claude, when an Anthropic API key is saved in this browser, and an
// on-device one (PDF text layer, else OCR, then rules). The heavy libraries are
// loaded only when a bill is actually read.
import { parseBillText, EXTRACTION_SCHEMA, extractionPrompt } from '../core/billparse.js';

const KEY = 'anthropicKey';
export const claudeKey = () => localStorage.getItem(KEY) || '';
export function setClaudeKey(v) {
  if (v.trim()) localStorage.setItem(KEY, v.trim()); else localStorage.removeItem(KEY);
}

export const MAX_BYTES = 20 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export const ACCEPT = ['application/pdf', ...IMAGE_TYPES].join(',');
const vendor = (path) => new URL(`../../vendor/${path}`, import.meta.url).href;

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(new Error('Could not read that file.'));
    r.readAsDataURL(file);
  });
}

// ---- Claude ----

// Send one file to Claude with instructions and get back an answer in the given shape.
export async function askClaudeAboutFile(file, schema, prompt) {
  const { default: Anthropic, betaJSONSchemaOutputFormat } = await import('../../vendor/anthropic-sdk.js');
  // The key is the user's own and stays in this browser, so calling straight from the page is intended here.
  const client = new Anthropic({ apiKey: claudeKey(), dangerouslyAllowBrowser: true });
  const data = await toBase64(file);
  const fileBlock = file.type === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: file.type, data } };
  try {
    const res = await client.beta.messages.parse({
      model: 'claude-sonnet-5-5',
      max_tokens: 16000,
      // If a safety check declines the request, let the API retry it on its default fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { format: betaJSONSchemaOutputFormat(schema) },
      messages: [{ role: 'user', content: [fileBlock, { type: 'text', text: prompt }] }],
    });
    if (res.stop_reason === 'refusal') throw new Error('Claude declined to read this file.');
    if (res.stop_reason === 'max_tokens' || !res.parsed_output) throw new Error('Claude\'s answer was cut short or could not be understood.');
    return res.parsed_output;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('The Anthropic API key was not accepted. Check it in Settings.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('This Anthropic API key is not allowed to use that model.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Anthropic is rate-limiting this key right now. Try again in a minute.');
    if (e instanceof Anthropic.BadRequestError) throw new Error(`Anthropic could not accept this file (${e.message}).`);
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Could not reach Anthropic. Check your connection.');
    if (e instanceof Anthropic.APIError) throw new Error(`Anthropic returned an error (${e.status}).`);
    throw e;
  }
}

const readWithClaude = (file, company) => askClaudeAboutFile(file, EXTRACTION_SCHEMA, extractionPrompt(company));

// Size and type every reader accepts.
export function checkFile(file) {
  if (file.size > MAX_BYTES) throw new Error('That file is over 20 MB. Use a smaller scan.');
  if (file.type !== 'application/pdf' && !IMAGE_TYPES.includes(file.type)) throw new Error('Use a PDF, JPG, PNG or WebP file.');
}

// ---- on device ----

async function pdfPages(file) {
  const pdfjs = await import('../../vendor/pdfjs/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = vendor('pdfjs/pdf.worker.min.js');
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
  const pages = [];
  for (let i = 1; i <= Math.min(doc.numPages, 5); i++) pages.push(await doc.getPage(i));
  return pages;
}

// Rebuild reading order from positioned text: group by baseline, then left to right.
async function pageText(page) {
  const { items } = await page.getTextContent();
  const rows = new Map();
  for (const it of items) {
    if (!it.str?.trim()) continue;
    const y = Math.round(it.transform[5] / 3) * 3;
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push({ x: it.transform[4], s: it.str });
  }
  return [...rows].sort((a, b) => b[0] - a[0]).map(([, r]) => r.sort((a, b) => a.x - b.x).map((c) => c.s).join('  ')).join('\n');
}

async function pageCanvas(page) {
  const viewport = page.getViewport({ scale: 2 });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return canvas;
}

async function ocr(images, onStage) {
  const T = await import('../../vendor/tesseract/tesseract.esm.min.js');
  const createWorker = T.createWorker || T.default.createWorker;
  let worker;
  try {
    worker = await createWorker('eng', 1, {
      workerPath: vendor('tesseract/worker.min.js'),
      corePath: vendor('tesseract/tesseract-core-simd-lstm.wasm.js'),
      langPath: vendor('tesseract').replace(/\/$/, ''),
      workerBlobURL: false,
    });
  } catch (e) {
    throw new Error('The on-device reader could not start in this browser. Add an Anthropic key in Settings to read pictures and scans.');
  }
  try {
    const out = [];
    for (let i = 0; i < images.length; i++) {
      onStage?.(`Reading the picture${images.length > 1 ? ` (${i + 1} of ${images.length})` : ''}…`);
      out.push((await worker.recognize(images[i])).data.text);
    }
    return out.join('\n');
  } finally {
    await worker.terminate();
  }
}

async function readOnDevice(file, company, onStage) {
  let text = '';
  if (file.type === 'application/pdf') {
    const pages = await pdfPages(file);
    text = (await Promise.all(pages.map(pageText))).join('\n');
    if ((text.match(/[A-Za-z0-9]/g) || []).length < 30) {
      // A scan: no text layer, so read the page pictures instead.
      const canvases = [];
      for (const p of pages.slice(0, 3)) canvases.push(await pageCanvas(p));
      text = await ocr(canvases, onStage);
    }
  } else {
    text = await ocr([file], onStage);
  }
  const ex = parseBillText(text, { contacts: company.contacts, baseCurrency: company.settings.baseCurrency });
  ex.unsure = [...new Set([...ex.unsure, 'lines', 'account'])]; // rules never read line items
  return ex;
}

// -> { extraction, reader: 'claude' | 'device', note }
export async function readBill(file, company, onStage) {
  checkFile(file);
  if (claudeKey()) {
    try {
      onStage?.('Sending to Claude…');
      return { extraction: await readWithClaude(file, company), reader: 'claude', note: '' };
    } catch (e) {
      onStage?.('Claude could not read it; trying on this device…');
      const extraction = await readOnDevice(file, company, onStage);
      return { extraction, reader: 'device', note: `Read on this device instead of by Claude: ${e.message}` };
    }
  }
  onStage?.('Reading on this device…');
  return { extraction: await readOnDevice(file, company, onStage), reader: 'device', note: '' };
}
