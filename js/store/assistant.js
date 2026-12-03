// The in-app helper. Uses the user's own Anthropic key from the browser.
// Without books access it sends only the question and the app guide.
// With books access (the user switches it on per company) the model may call
// read-only tools, and what those tools return about the open company is sent too.
import { claudeKey } from './billreader.js';
import { APP_GUIDE, HELPER_SYSTEM, BOOKS_SYSTEM } from '../core/guide.js';
import { TOOLS, runTool } from '../core/helpertools.js';

const KEEP_TURNS = 20;
const MAX_ROUNDS = 8; // tool round-trips allowed for one question

const flag = (companyId) => `helperBooks:${companyId}`;
// 'yes' | 'no' | null (not asked yet)
export const booksAccess = (companyId) => { try { return localStorage.getItem(flag(companyId)); } catch { return null; } };
export const setBooksAccess = (companyId, allow) => { try { localStorage.setItem(flag(companyId), allow ? 'yes' : 'no'); } catch { /* private window */ } };

const STAGE = { get_overview: 'the overview', run_checks: 'the automatic checks', get_report: 'a report', list_documents: 'your documents', get_document: 'a document',
  list_accounts: 'the chart of accounts', account_transactions: 'an account', list_bank_lines: 'bank lines', list_contacts: 'contacts', list_repeating: 'repeating invoices' };

// history: [{ role: 'user' | 'assistant', text }], ending with the new question.
// opts.books: a function returning { company, analysis, journals, today } when the helper may read the books, else null.
// opts.onText(answerSoFar), opts.onStage(text) report progress. Returns the full answer.
export async function askHelper(history, { screen, books = null, onText = () => {}, onStage = () => {} } = {}) {
  if (!claudeKey()) throw new Error('Add an Anthropic API key in Settings to use the helper.');
  const { default: Anthropic } = await import('../../vendor/anthropic-sdk.js');
  const client = new Anthropic({ apiKey: claudeKey(), dangerouslyAllowBrowser: true });
  const turns = history.slice(-KEEP_TURNS);
  const first = turns.findIndex((t) => t.role === 'user'); // the API needs a user turn first
  const messages = turns.slice(first).map((t, i, all) => ({
    role: t.role,
    content: i === all.length - 1 && screen ? `${t.text}\n\n(I am on the ${screen} page.)` : t.text,
  }));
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
