// A minimal PDF writer: one JPEG picture per A4 page. No library, so the app stays a folder of plain files.
export const A4 = { w: 595, h: 842 }; // points

const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

// pages: [{ jpeg: Uint8Array, width, height }] (pixels). Each picture fills its page.
export function makePdf(pages) {
  if (!pages.length) throw new Error('A PDF needs at least one page.');
  const chunks = [];
  const offsets = [];
  let len = 0;
  const push = (b) => { chunks.push(b); len += b.length; };
  const text = (s) => push(latin1(s));
  const object = (n, dict, stream) => {
    offsets[n] = len;
    text(`${n} 0 obj\n${dict}`);
    if (stream) { text('\nstream\n'); push(stream); text('\nendstream'); }
    text('\nendobj\n');
  };

  text('%PDF-1.4\n%\x80\x81\x82\x83\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + 3 * i} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  pages.forEach((p, i) => {
    const page = 3 + 3 * i, content = page + 1, image = page + 2;
    const draw = latin1(`q ${A4.w} 0 0 ${A4.h} 0 0 cm /Im0 Do Q`);
    object(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << /Im0 ${image} 0 R >> >> /Contents ${content} 0 R >>`);
    object(content, `<< /Length ${draw.length} >>`, draw);
    object(image, `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
  });
  const count = 3 + 3 * pages.length;
  const xref = len;
  text(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) text(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  text(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(len);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
