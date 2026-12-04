// Turns the invoice HTML (the same markup the Print view uses) into a PDF, in the browser.
// The page is drawn with the browser's own text engine, so any language the browser can show comes out right.
// The pages are pictures: the text in the PDF cannot be selected or searched.
import { makePdf, A4 } from '../core/pdf.js';

const WIDTH = 760;              // layout width of the invoice, in CSS pixels
const SIDE = 40, TOP = 48;      // white margin around it
const SCALE = 2;                // pixels per CSS pixel; 2 reads cleanly on screen and when printed
const PAGE_W = WIDTH + 2 * SIDE;
const PAGE_H = Math.round(PAGE_W * A4.h / A4.w);
const ROOM = PAGE_H - 2 * TOP;  // invoice height that fits on one page

function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Where a page may end without cutting a row of text in half: the bottom edge of every table row and block.
function breakPoints(host) {
  const top = host.getBoundingClientRect().top;
  const edges = new Set();
  for (const el of host.querySelectorAll('tr, div, p')) edges.add(Math.floor(el.getBoundingClientRect().bottom - top));
  return [...edges].sort((a, b) => a - b);
}

export async function invoicePdf(html) {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${WIDTH}px;background:#fff`;
  host.innerHTML = html;
  document.body.appendChild(host);
  try {
    const height = Math.ceil(host.getBoundingClientRect().height);
    const edges = breakPoints(host);
    const node = host.firstElementChild.cloneNode(true);
    node.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(node)}</foreignObject></svg>`;
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode().catch(() => { throw new Error('this browser could not draw the invoice'); });

    // Cut into pages: each ends at the last break point that still fits, or where the page is full.
    const cuts = [];
    for (let start = 0; start < height;) {
      let end = height;
      if (height - start > ROOM) end = edges.filter((e) => e > start + 40 && e <= start + ROOM).pop() || start + ROOM;
      cuts.push([start, end]);
      start = end;
    }

    const pages = [];
    for (const [from, to] of cuts) {
      const canvas = document.createElement('canvas');
      canvas.width = PAGE_W * SCALE; canvas.height = PAGE_H * SCALE;
      const g = canvas.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
      g.scale(SCALE, SCALE);
      g.drawImage(img, 0, from, WIDTH, to - from, SIDE, TOP, WIDTH, to - from);
      if (!pages.length) { // a browser that cannot draw it gives an empty white page; never send that
        const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
        let ink = 0;
        for (let i = 0; i < px.length && !ink; i += 16) if (px[i] < 200) ink++;
        if (!ink) throw new Error('this browser drew a blank page');
      }
      const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.9));
      if (!blob) throw new Error('this browser could not make the picture');
      pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height });
    }
    const bytes = makePdf(pages);
    return { bytes, base64: toBase64(bytes), pages: pages.length };
  } finally {
    host.remove();
  }
}
