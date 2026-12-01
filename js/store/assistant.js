// The in-app helper. Sends the user's question and the app guide to Claude with
// the user's own API key. It never sends anything from the books.
import { claudeKey } from './billreader.js';
import { APP_GUIDE, HELPER_SYSTEM } from '../core/guide.js';

const KEEP_TURNS = 20;

// history: [{ role: 'user' | 'assistant', text }], ending with the new question.
// onText is called with the answer so far as it streams in. Returns the full answer.
export async function askHelper(history, screen, onText) {
  if (!claudeKey()) throw new Error('Add an Anthropic API key in Settings to use the helper.');
  const { default: Anthropic } = await import('../../vendor/anthropic-sdk.js');
  const client = new Anthropic({ apiKey: claudeKey(), dangerouslyAllowBrowser: true });
  const turns = history.slice(-KEEP_TURNS);
  const first = turns.findIndex((t) => t.role === 'user'); // the API needs a user turn first
  const messages = turns.slice(first).map((t, i, all) => ({
    role: t.role,
    content: i === all.length - 1 && screen ? `${t.text}\n\n(I am on the ${screen} page.)` : t.text,
  }));
  try {
    const stream = client.beta.messages.stream({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      output_config: { effort: 'low' }, // quick how-to answers
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      // The guide never changes between questions, so it is cached.
      system: [{ type: 'text', text: HELPER_SYSTEM + APP_GUIDE, cache_control: { type: 'ephemeral' } }],
      messages,
    });
    stream.on('text', (_delta, soFar) => onText(soFar));
    const final = await stream.finalMessage();
    if (final.stop_reason === 'refusal') return 'I cannot help with that one. Try asking about how to do something in the app.';
    const text = final.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    return text || 'No answer came back. Try asking again.';
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('The Anthropic API key was not accepted. Check it in Settings.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Anthropic is rate-limiting this key right now. Try again in a minute.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Could not reach Anthropic. Check your connection.');
    if (e instanceof Anthropic.APIError) throw new Error(`Anthropic returned an error (${e.status}).`);
    throw e;
  }
}
