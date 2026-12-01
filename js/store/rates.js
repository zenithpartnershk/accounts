// Daily reference exchange rates, fetched in the browser and kept per day so
// each date is asked for once and still works offline later.
// These are reference rates, not the rate a bank will give.
import * as idb from './idb.js';

const day = (d) => d.toISOString().slice(0, 10);
const tidy = (n) => Number(n).toFixed(8).replace(/\.?0+$/, '');

// Each source: build a URL, then read { rates, date } out of the reply.
// Tried in order; the first that has the wanted currency wins.
export const SOURCES = [
  {
    name: 'European Central Bank',
    url: (from, date, isToday) => `https://api.frankfurter.dev/v1/${isToday ? 'latest' : date}?base=${from}`,
    read: (j) => (j && j.rates ? { rates: j.rates, date: j.date } : null),
  },
  {
    name: 'European Central Bank',
    url: (from, date, isToday) => `https://api.frankfurter.app/${isToday ? 'latest' : date}?from=${from}`,
    read: (j) => (j && j.rates ? { rates: j.rates, date: j.date } : null),
  },
  {
    name: 'open.er-api.com', latestOnly: true,
    url: (from) => `https://open.er-api.com/v6/latest/${from}`,
    read: (j) => (j && j.result === 'success' && j.rates ? { rates: j.rates, date: day(new Date((j.time_last_update_unix || Date.now() / 1000) * 1000)) } : null),
  },
];

const defaults = {
  fetchJson: async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(String(r.status)); return r.json(); },
  cache: { get: (k) => idb.getMeta(k), set: (k, v) => idb.setMeta(k, v) },
  today: () => day(new Date()),
};
const pending = new Map();

async function table(from, date, deps) {
  const today = deps.today();
  const want = date > today ? today : date;
  const key = `rates:${from}:${want}`;
  const hit = await deps.cache.get(key).catch(() => null);
  // A table fetched for "today" may be yesterday's until the day's rates are out; that is fine for one day.
  if (hit) return hit;
  if (pending.has(key)) return pending.get(key);
  const job = (async () => {
    const tables = [];
    for (const src of SOURCES) {
      try {
        const got = src.read(await deps.fetchJson(src.url(from, want, want === today)));
        if (got) tables.push({ ...got, source: src.name, exactDate: !src.latestOnly || want === today });
      } catch { /* offline or blocked: try the next source */ }
      if (tables.length && !src.latestOnly) break;   // a dated ECB table is enough unless a currency is missing
    }
    if (!tables.length) return null;
    const merged = { rates: {}, meta: {} };
    for (const t of tables) for (const [cur, v] of Object.entries(t.rates)) {
      if (!(cur in merged.rates)) { merged.rates[cur] = v; merged.meta[cur] = { date: t.date, source: t.source, exactDate: t.exactDate }; }
    }
    await deps.cache.set(key, merged).catch(() => {});
    return merged;
  })();
  pending.set(key, job);
  try { return await job; } finally { pending.delete(key); }
}

// A missing currency in the first source triggers the wider source once.
async function tableWith(from, to, date, deps) {
  let t = await table(from, date, deps);
  if (t && !(to in t.rates)) {
    const today = deps.today();
    const want = date > today ? today : date;
    const wide = SOURCES.find((s) => s.latestOnly);
    try {
      const got = wide.read(await deps.fetchJson(wide.url(from)));
      if (got && to in got.rates) {
        t = { rates: { ...t.rates, [to]: got.rates[to] }, meta: { ...t.meta, [to]: { date: got.date, source: wide.name, exactDate: want === today } } };
        await deps.cache.set(`rates:${from}:${want}`, t).catch(() => {});
      }
    } catch { /* leave as is */ }
  }
  return t;
}

// -> { rate: '7.7812', date, source, note } or null when no rate could be found.
// rate = units of `to` for 1 unit of `from`.
export async function getRate(from, to, date, overrides = {}) {
  if (!from || !to) return null;
  if (from === to) return { rate: '1', date, source: '', note: '' };
  const deps = { ...defaults, ...overrides };
  const t = await tableWith(from, to, date, deps);
  const v = t?.rates?.[to];
  if (!(v > 0)) return null;
  const m = t.meta[to];
  const note = m.exactDate ? `${m.source} rate for ${m.date}` : `${m.source} latest rate (${m.date}); none found for ${date}`;
  return { rate: tidy(v), date: m.date, source: m.source, note };
}
