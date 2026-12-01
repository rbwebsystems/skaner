// Minimal PDF yaradıcı: hər səhifəyə bir JPEG şəkil (A4, mərkəzdə, nisbət qorunur).

const A4 = [595.28, 841.89];
const enc = new TextEncoder();

// pages: [{ jpeg: Uint8Array, width, height }]
export function buildPdf(pages) {
  const chunks = [];
  let length = 0;
  const offsets = [];
  const push = (data) => {
    const b = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(b);
    length += b.length;
  };
  const startObj = (n) => { offsets[n] = length; push(`${n} 0 obj\n`); };

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const n = pages.length;
  // 1: Catalog, 2: Pages, sonra hər səhifə üçün 3 obyekt: Page, Content, Image
  const pageObj = i => 3 + i * 3;
  const kids = pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ');

  startObj(1); push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  startObj(2); push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>\nendobj\n`);

  pages.forEach((p, i) => {
    const landscape = p.width > p.height;
    const pw = landscape ? A4[1] : A4[0], ph = landscape ? A4[0] : A4[1];
    const s = Math.min(pw / p.width, ph / p.height);
    const w = p.width * s, h = p.height * s;
    const x = (pw - w) / 2, y = (ph - h) / 2;
    const po = pageObj(i), co = po + 1, io = po + 2;

    startObj(po);
    push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw.toFixed(2)} ${ph.toFixed(2)}] ` +
      `/Resources << /XObject << /Im0 ${io} 0 R >> >> /Contents ${co} 0 R >>\nendobj\n`);

    const content = `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im0 Do Q`;
    startObj(co);
    push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);

    startObj(io);
    push(`<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
    push(p.jpeg);
    push('\nendstream\nendobj\n');
  });

  const total = 3 + n * 3;
  const xref = length;
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) x += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  push(x);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  return new Blob(chunks, { type: 'application/pdf' });
}
