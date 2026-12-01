// Dashboard charts, drawn as plain SVG and HTML: no chart library.
// Marks follow the Zenith Modernist system: flat fills, square ends, a 2px
// baseline rule. Every chart has a hover / focus readout and a figures table.
import { html, useState, useRef, useEffect, fmt, base } from './lib.js';
import { decimals } from '../core/money.js';

export const INK = { in: 'var(--color-accent)', out: 'var(--color-text)', loss: 'var(--color-burnt-orange)', line: 'var(--color-accent-700)' };

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

// Round axis steps: 1, 2 or 5 times a power of ten.
function niceScale(min, max, want = 4) {
  if (min === max) { max = min + 1; }
  const raw = (max - min) / want;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v));
  return { lo, hi, ticks };
}

// Axis labels: whole numbers under 10,000, compact above (10K, 1.2M). One style per axis.
function axisFormat(maxAbsMinor, currency) {
  const unit = 10 ** decimals(currency);
  const compact = maxAbsMinor / unit >= 10000;
  const f = new Intl.NumberFormat('en', compact ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 0 });
  return (minor) => f.format(minor / unit);
}

// Shared frame: title (a link to the matching report), note, legend, plot, figures table.
export function ChartFrame({ title, href, note, legend, table, empty, children }) {
  const [open, setOpen] = useState(false);
  return html`<section class="chart">
    <header><h3><a href=${href}>${title}</a></h3>${note && html`<span class="chart-note">${note}</span>`}</header>
    ${legend && !empty && html`<div class="legend">${legend.map((l) => html`<span key=${l.name}><i style=${`background:${l.color}`} />${l.name}</span>`)}</div>`}
    ${empty ? html`<p class="chart-empty">Not enough data yet.</p>` : children}
    ${!empty && html`<button class="chart-toggle" aria-expanded=${open} onClick=${() => setOpen(!open)}>${open ? 'Hide figures' : 'Show figures'}</button>`}
    ${!empty && open && html`<table class="grid chart-table"><thead><tr>${table.head.map((h, i) => html`<th class=${i ? 'num' : ''}>${h}</th>`)}</tr></thead>
      <tbody>${table.rows.map((r, i) => html`<tr key=${i}>${r.map((v, k) => html`<td class=${k ? 'num' : ''}>${typeof v === 'number' ? fmt(v, base()) : v}</td>`)}</tr>`)}</tbody></table>`}
  </section>`;
}

function Tip({ tip }) {
  if (!tip) return null;
  return html`<div class="chart-tip" style=${`left:${tip.x}px;top:${tip.y}px`} role="status">
    <div class="tip-label">${tip.label}</div>
    ${tip.rows.map((r) => html`<div class="tip-row" key=${r.name}>${r.color && html`<i style=${`background:${r.color}`} />`}<strong>${fmt(r.value, base())}</strong><span>${r.name}</span></div>`)}
  </div>`;
}

const H = 190, PAD = { top: 10, right: 6, bottom: 24, left: 44 };

// Columns over time. series: [{ name, color, key }]; groups: [{ label, year, [key]: value }].
// One series may go below zero; negative columns take `negColor`.
export function Columns({ groups, series, negColor, unitNote, labelWidth = 26 }) {
  const [ref, w] = useWidth();
  const [tip, setTip] = useState(null);
  const values = groups.flatMap((g) => series.map((s) => g[s.key]));
  const scale = niceScale(Math.min(0, ...values), Math.max(0, ...values));
  const axis = axisFormat(Math.max(Math.abs(scale.lo), Math.abs(scale.hi)), base());
  const plotW = Math.max(0, w - PAD.left - PAD.right), plotH = H - PAD.top - PAD.bottom;
  const y = (v) => PAD.top + plotH * (1 - (v - scale.lo) / (scale.hi - scale.lo));
  const band = groups.length ? plotW / groups.length : 0;
  const barW = Math.max(2, Math.min(24, (band - 6) / series.length - 2));
  const every = band < labelWidth ? Math.ceil(labelWidth / Math.max(band, 1)) : 1; // drop labels rather than let them collide
  const show = (g, i) => setTip({ x: Math.min(Math.max(PAD.left + band * i + band / 2, 70), Math.max(70, w - 70)), y: PAD.top, label: `${g.label}${g.year ? ' ' + g.year : ''}`,
    rows: series.map((s) => ({ name: s.name, value: g[s.key], color: g[s.key] < 0 && negColor ? negColor : s.color })) });
  return html`<div class="plot" ref=${ref} onPointerLeave=${() => setTip(null)}>
    ${w > 0 && html`<svg width=${w} height=${H} role="img" aria-label=${unitNote}>
      ${scale.ticks.map((t) => html`<g key=${t}><line x1=${PAD.left} x2=${w - PAD.right} y1=${y(t)} y2=${y(t)} class=${t === 0 ? 'zero' : 'grid-line'} />
        <text x=${PAD.left - 6} y=${y(t) + 4} text-anchor="end" class="tick">${axis(t)}</text></g>`)}
      ${groups.map((g, i) => {
        const x0 = PAD.left + band * i + (band - (barW + 2) * series.length + 2) / 2;
        return html`<g key=${g.key || g.label + i}>
          ${series.map((s, k) => { const v = g[s.key]; if (!v) return null;
            return html`<rect x=${x0 + k * (barW + 2)} width=${barW} y=${Math.min(y(v), y(0))} height=${Math.max(1, Math.abs(y(v) - y(0)))} fill=${v < 0 && negColor ? negColor : s.color} />`; })}
          ${i % every === 0 && html`<text x=${PAD.left + band * i + band / 2} y=${H - 7} text-anchor="middle" class="tick">${g.label}</text>`}
          <rect class="hit" x=${PAD.left + band * i} y=${PAD.top} width=${band} height=${plotH} tabindex="0"
            aria-label=${`${g.label}${g.year ? ' ' + g.year : ''}: ${series.map((s) => `${s.name} ${fmt(g[s.key], base())}`).join(', ')}`}
            onPointerEnter=${() => show(g, i)} onFocus=${() => show(g, i)} onBlur=${() => setTip(null)} />
        </g>`;
      })}
    </svg>`}
    <${Tip} tip=${tip} />
  </div>`;
}

// One line over time, from a zero baseline when all values are positive.
export function Line({ points, name }) {
  const [ref, w] = useWidth();
  const [tip, setTip] = useState(null);
  const values = points.map((p) => p.value);
  const scale = niceScale(Math.min(0, ...values), Math.max(0, ...values));
  const axis = axisFormat(Math.max(Math.abs(scale.lo), Math.abs(scale.hi)), base());
  const plotW = Math.max(0, w - PAD.left - PAD.right), plotH = H - PAD.top - PAD.bottom;
  const y = (v) => PAD.top + plotH * (1 - (v - scale.lo) / (scale.hi - scale.lo));
  const band = points.length ? plotW / points.length : 0;
  const x = (i) => PAD.left + band * i + band / 2;
  const every = band < 26 ? Math.ceil(26 / Math.max(band, 1)) : 1;
  const [at, setAt] = useState(null);
  const show = (p, i) => { setAt(i); setTip({ x: Math.min(Math.max(x(i), 70), Math.max(70, w - 70)), y: PAD.top, label: `End of ${p.label} ${p.year}`, rows: [{ name, value: p.value }] }); };
  const hide = () => { setAt(null); setTip(null); };
  const last = points.length - 1;
  return html`<div class="plot" ref=${ref} onPointerLeave=${hide}>
    ${w > 0 && html`<svg width=${w} height=${H} role="img" aria-label=${name}>
      ${scale.ticks.map((t) => html`<g key=${t}><line x1=${PAD.left} x2=${w - PAD.right} y1=${y(t)} y2=${y(t)} class=${t === 0 ? 'zero' : 'grid-line'} />
        <text x=${PAD.left - 6} y=${y(t) + 4} text-anchor="end" class="tick">${axis(t)}</text></g>`)}
      <polyline fill="none" stroke=${INK.line} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points=${points.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')} />
      ${points.map((p, i) => html`<g key=${p.key}>
        ${(i === last || i === at) && html`<rect x=${x(i) - 5} y=${y(p.value) - 5} width="10" height="10" fill=${INK.line} stroke="var(--color-bg)" stroke-width="2" />`}
        ${i % every === 0 && html`<text x=${x(i)} y=${H - 7} text-anchor="middle" class="tick">${p.label}</text>`}
        <rect class="hit" x=${PAD.left + band * i} y=${PAD.top} width=${band} height=${plotH} tabindex="0" aria-label=${`End of ${p.label} ${p.year}: ${fmt(p.value, base())}`}
          onPointerEnter=${() => show(p, i)} onFocus=${() => show(p, i)} onBlur=${hide} /></g>`)}
    </svg>`}
    <${Tip} tip=${tip} />
  </div>`;
}

// Ranked or ordered horizontal bars with the value at the end of each row.
export function Bars({ rows }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  return html`<div class="hbars">${rows.map((r) => html`<div class="hbar" key=${r.label} tabindex="0" aria-label=${`${r.label}: ${fmt(r.value, base())}`}>
    <span class="hbar-label" title=${r.label}>${r.label}</span>
    <span class="hbar-track"><span class="hbar-fill ${r.other ? 'other' : ''} ${r.value < 0 ? 'neg' : ''}" style=${`width:${(Math.abs(r.value) / max) * 100}%`} /></span>
    <span class="hbar-value num">${fmt(r.value, base())}</span>
  </div>`)}</div>`;
}
