// The in-app helper. Uses the user's own Anthropic key from the browser.
// Without books access it sends only the question and the app guide.
// With books access (the user switches it on per company) the model may call
// read-only tools, and what those tools return about the open company is sent too.
import { claudeKey } from './billreader.js';
import { APP_GUIDE, HELPER_SYSTEM, BOOKS_SYSTEM } from '../core/guide.js';
import { TOOLS, runTool, helperMessages } from '../core/helpertools.js';

const KEEP_TURNS = 20;
const MAX_ROUNDS = 8; // tool round-trips allowed for one question

const flag = (companyId) => `helperBooks:${companyId}`;
// 'yes' | 'no' | null (not asked yet)
export const booksAccess = (companyId) => { try { return localStorage.getItem(flag(companyId)); } catch { return null; } };
export const setBooksAccess = (companyId, allow) => { try { localStorage.setItem(flag(companyId), allow ? 'yes' : 'no'); } catch { /* private window */ } };

const STAGE = { get_overview: 'the overview', run_checks: 'the automatic checks', get_report: 'a report', list_documents: 'your documents', get_document: 'a document',
  list_accounts: 'the chart of accounts', account_transactions: 'an account', list_bank_lines: 'bank lines', list_contacts: 'contacts', list_repeating: 'repeating invoices' };

// history: [{ role: 'user' | 'assistant', text, images? }], ending with the new question. images: [{ mime, base64 }] from helperImage.
// opts.books: a function returning { company, analysis, journals, today } when the helper may read the books, else null.
// opts.onText(answerSoFar), opts.onStage(text) report progress. Returns the full answer.
export async function askHelper(history, { screen, books = null, onText = () => {}, onStage = () => {} } = {}) {
  if (!claudeKey()) throw new Error('Add an Anthropic API key in Settings to use the helper.');
  const { default: Anthropic } = await import('../../vendor/anthropic-sdk.js');
  const client = new Anthropic({ apiKey: claudeKey(), dangerouslyAllowBrowser: true });
  const messages = helperMessages(history.slice(-KEEP_TURNS), screen);
  const request = {
    model: 'claude-sonnet-5-5',
    max_tokens: 16000,
    output_config: { effort: books ? 'medium' : 'low' }, // quick how-to answers; more care when reviewing books
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    // The guide and tools never change between questions, so they are cached.
    system: [{ type: 'text', text: HELPER_SYSTEM + APP_GUIDE + (books ? BOOKS_SYSTEM : ''), cache_control: { type: 'ephemeral' } }],
    ...(books ? { tools: TOOLS } : {}),
  };

  let said = '';
  try {
    for (let round = 0; round <= MAX_ROUNDS; round++) {
      const stream = client.beta.messages.stream({ ...request, messages });
      const before = said;
      stream.on('text', (_delta, soFar) => onText((before ? before + '\n\n' : '') + soFar));
      const final = await stream.finalMessage();
      const text = final.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      if (text) said = (said ? said + '\n\n' : '') + text;

      if (final.stop_reason === 'refusal') return said || 'I cannot help with that one. Try asking about your bookkeeping or how to do something in the app.';
      // A turn cut off by the length limit may hold a half-written tool call: never run it.
      if (final.stop_reason === 'max_tokens') return (said ? said + '\n\n' : '') + '(The answer was cut short. Ask again, or ask about one thing at a time.)';
      const calls = final.content.filter((b) => b.type === 'tool_use');
      if (final.stop_reason !== 'tool_use' || !calls.length || !books) return said || 'No answer came back. Try asking again.';
      if (round === MAX_ROUNDS) return (said ? said + '\n\n' : '') + '(I stopped looking after several steps. Ask a narrower question to go further.)';

      onStage(`Looking at ${[...new Set(calls.map((c) => STAGE[c.name] || 'your books'))].join(', ')}…`);
      messages.push({ role: 'assistant', content: final.content }); // sent back unchanged, thinking blocks included
      const ctx = books();
      messages.push({ role: 'user', content: calls.map((c) => {
        let result;
        try { result = runTool(c.name, c.input, ctx); } catch (e) { result = { error: `The tool failed: ${e.message}` }; }
        return { type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(result), ...(result.error ? { is_error: true } : {}) };
      }) });
    }
    return said;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('The Anthropic API key was not accepted. Check it in Settings.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Anthropic is rate-limiting this key right now. Try again in a minute.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Could not reach Anthropic. Check your connection.');
    if (e instanceof Anthropic.APIError) throw new Error(`Anthropic returned an error (${e.status}).`);
    throw e;
  }
}

// Make a photo or screenshot ready to send: any picture the browser can open becomes a JPEG no larger
// than the model reads anyway (1568px on the long side), so a phone photo of several megabytes goes as a few hundred KB.
// Returns { name, mime, base64, url } where url shows it in the chat.
export async function helperImage(file) {
  if (!/^image\//.test(file.type || '') && !/\.(png|jpe?g|gif|webp|heic|heif|bmp)$/i.test(file.name || '')) throw new Error(`${file.name || 'That file'} is not a picture. Attach a photo or a screenshot.`);
  const src = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error(`${file.name || 'That picture'} could not be opened by this browser. Try a PNG or JPEG, or take a screenshot of it.`));
      i.src = src;
    });
    const scale = Math.min(1, 1568 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';                       // see-through screenshots would turn black as JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', 0.85);
    return { name: file.name || 'picture', mime: 'image/jpeg', base64: url.split(',')[1], url };
  } finally { URL.revokeObjectURL(src); }
}
