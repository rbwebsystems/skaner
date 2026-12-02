// Şəkil emalı: sənədin kənarlarını tapmaq, perspektivi düzəltmək, kölgə/ləkə təmizləmək.
// Heç bir xarici kitabxana istifadə olunmur.

const MAX_SRC = 3000;   // mənbə şəklin maksimum ölçüsü
const MAX_OUT = 2400;   // düzəldilmiş sənədin maksimum ölçüsü

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function ctx2d(c) {
  return c.getContext('2d', { willReadFrequently: true });
}

// Faylı/Blob-u canvas-a yüklə (EXIF istiqaməti brauzer tərəfindən tətbiq olunur)
export async function loadToCanvas(blob, maxDim = MAX_SRC) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('Şəkil açılmadı'));
      i.src = url;
    });
    const s = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const c = makeCanvas(img.naturalWidth * s, img.naturalHeight * s);
    const g = ctx2d(c);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function canvasFromSource(src, maxDim = MAX_SRC) {
  const w = src.videoWidth || src.width, h = src.videoHeight || src.height;
  const s = Math.min(1, maxDim / Math.max(w, h));
  const c = makeCanvas(w * s, h * s);
  const g = ctx2d(c);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

export function rotateCanvas(src, dir = 1) {
  const c = makeCanvas(src.height, src.width);
  const g = ctx2d(c);
  g.translate(c.width / 2, c.height / 2);
  g.rotate(dir * Math.PI / 2);
  g.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

export function canvasToBlob(c, type = 'image/jpeg', q = 0.9) {
  return new Promise((res, rej) =>
    c.toBlob(b => (b ? res(b) : rej(new Error('Kodlaşdırma alınmadı'))), type, q));
}

// ---------------------------------------------------------------- Kənar aşkarlama

function boxBlurGray(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const d = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    const row = y * w;
    for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / d;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / d;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

function otsu(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i] | 0]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; thr = t; }
  }
  return thr;
}

function quadArea(q) {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const p = q[i], n = q[(i + 1) % 4];
    a += p.x * n.y - n.x * p.y;
  }
  return Math.abs(a) / 2;
}

function isConvex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cr) < 1e-6) return false;
    const s = Math.sign(cr);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

export function defaultQuad(w, h, inset = 0.06) {
  const dx = w * inset, dy = h * inset;
  return [
    { x: dx, y: dy }, { x: w - dx, y: dy },
    { x: w - dx, y: h - dy }, { x: dx, y: h - dy },
  ];
}

// Sənəd aşkarlayıcı (v2): bir neçə üsulla dördbucaqlı namizədlər tapılır,
// hər biri kənarlar boyunca "kənar dəstəyi" ilə qiymətləndirilir, ən yaxşısı küncləri
// kənarlara yapışdırmaqla dəqiqləşdirilir.
//   1) Hough xətləri: güclü düz kənarlardan 2 üfüqi + 2 şaquli xətt kombinasiyaları
//   2) Bölgə: ən böyük işıqlı/az rəngli (kağız) sahə
// Nəticə: { quad: [tl,tr,br,bl], found, score } — koordinatlar mənbə ölçüsündə.

export const DETECT_SIZE = 320;

export function detectSize(W, H) {
  const S = DETECT_SIZE / Math.max(W, H);
  return { w: Math.max(8, Math.round(W * S)), h: Math.max(8, Math.round(H * S)) };
}

export function detectDocument(src, precise = false) {
  const W = src.videoWidth || src.width, H = src.videoHeight || src.height;
  const { w, h } = detectSize(W, H);
  const c = makeCanvas(w, h);
  const g = ctx2d(c);
  g.imageSmoothingQuality = 'medium';
  g.drawImage(src, 0, 0, w, h);
  const res = detectCore(g.getImageData(0, 0, w, h).data, w, h, W, H);
  if (!precise || !res.found) return res;

  // Dəqiq rejim: küncləri daha böyük şəkildə (≈1000px) kənarlara yapışdır
  const S2 = Math.min(1, 1000 / Math.max(W, H));
  const w2 = Math.round(W * S2), h2 = Math.round(H * S2);
  const c2 = makeCanvas(w2, h2);
  const g2 = ctx2d(c2);
  g2.imageSmoothingQuality = 'high';
  g2.drawImage(src, 0, 0, w2, h2);
  const E = edgeMap(g2.getImageData(0, 0, w2, h2).data, w2, h2);
  let q = res.quad.map(p => ({ x: p.x * S2, y: p.y * S2 }));
  q = refine(q, E, [4, 2, 1]);
  return { quad: clampQuad(q.map(p => ({ x: p.x / S2, y: p.y / S2 })), W, H), found: true, score: res.score };
}

// ---- Kənar xəritəsi: Sobel (parlaqlıq + "kağızlıq" kanalı), istiqamət və hədd
function edgeMap(d, w, h) {
  const N = w * h;
  const lum = new Float32Array(N), pap = new Float32Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 4) {
    const r = d[j], g = d[j + 1], b = d[j + 2];
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    pap[i] = mx - mn;                         // doyma: rəngli masa / ağ kağız fərqi
  }
  const L = boxBlurGray(boxBlurGray(lum, w, h, 1), w, h, 1);
  const P = boxBlurGray(boxBlurGray(pap, w, h, 1), w, h, 1);
  const mag = new Float32Array(N), gx = new Float32Array(N), gy = new Float32Array(N);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      let ax = (L[i - w + 1] + 2 * L[i + 1] + L[i + w + 1]) - (L[i - w - 1] + 2 * L[i - 1] + L[i + w - 1]);
      let ay = (L[i + w - 1] + 2 * L[i + w] + L[i + w + 1]) - (L[i - w - 1] + 2 * L[i - w] + L[i - w + 1]);
      const bx = (P[i - w + 1] + 2 * P[i + 1] + P[i + w + 1]) - (P[i - w - 1] + 2 * P[i - 1] + P[i + w - 1]);
      const by = (P[i + w - 1] + 2 * P[i + w] + P[i + w + 1]) - (P[i - w - 1] + 2 * P[i - w] + P[i - w + 1]);
      if (bx * bx + by * by > ax * ax + ay * ay) { ax = bx; ay = by; }
      gx[i] = ax; gy[i] = ay;
      mag[i] = Math.sqrt(ax * ax + ay * ay);
    }
  }
  // Hədd: güclü kənarların paylanmasına görə, amma zəif (ağ-üstündə-ağ) kənarları da tutsun
  let mmax = 0;
  for (let i = 0; i < N; i++) if (mag[i] > mmax) mmax = mag[i];
  const bins = 512, hist = new Uint32Array(bins), k = (bins - 1) / (mmax || 1);
  for (let i = 0; i < N; i++) hist[(mag[i] * k) | 0]++;
  let acc = 0, p90 = mmax;
  for (let b = 0; b < bins; b++) { acc += hist[b]; if (acc >= N * 0.9) { p90 = b / k; break; } }
  // Zəif kənarlar da (ağ masada ağ kağız) sayılsın: güclü daxili xətlər (cədvəl) həddi həddən artıq qaldırmasın
  const thr = Math.min(40, Math.max(12, p90 * 0.35));
  return { w, h, mag, gx, gy, thr, L, P, d };
}

// ---- Bir dördbucaqlının "kənar dəstəyi": tərəflər boyunca uyğun istiqamətli güclü kənar varmı?
function sideScore(a, b, E) {
  const { w, h, mag, gx, gy, thr, L, P } = E;
  const off = Math.max(3, Math.round(Math.max(w, h) / 100));
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
  if (len < 8) return { sc: 0, pol: 0 };
  const nx = -dy / len, ny = dx / len;          // saat əqrəbi sırasında içəriyə baxır
  const n = Math.max(10, Math.min(120, Math.round(len / 2)));
  let hit = 0, cnt = 0, pol = 0;
  for (let t = 0; t < n; t++) {
    const f = 0.06 + 0.88 * (t + 0.5) / n;      // künclərin yaxınlığını atla
    const px = a.x + dx * f, py = a.y + dy * f;
    // Şəkil kənarında (sənəd kadrdan kənara çıxır) — qismən xal
    if (px < 2 || py < 2 || px > w - 3 || py > h - 3) { hit += 0.35; cnt++; continue; }
    let best = 0;
    for (let o = -2; o <= 2; o++) {
      const xi = Math.round(px + nx * o), yi = Math.round(py + ny * o);
      if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) continue;
      const i = yi * w + xi, m = mag[i];
      if (m < thr) continue;
      const al = Math.abs(gx[i] * nx + gy[i] * ny) / (m || 1);   // istiqamət uyğunluğu
      if (al > 0.8) { const v = Math.min(1, m / (thr * 1.2)) * al; if (v > best) best = v; }
    }
    // Pillə testi: əsl kənarda iki tərəf fərqlənir, nazik xətdə (cədvəl, alt xətt) isə yox
    const x1 = Math.round(px + nx * off), y1 = Math.round(py + ny * off);
    const x2 = Math.round(px - nx * off), y2 = Math.round(py - ny * off);
    if (x1 >= 0 && y1 >= 0 && x1 < w && y1 < h && x2 >= 0 && y2 >= 0 && x2 < w && y2 < h) {
      const i1 = y1 * w + x1, i2 = y2 * w + x2;
      const dL = L[i1] - L[i2];
      pol += dL;
      if (best > 0) best *= Math.min(1, Math.max(Math.abs(dL), Math.abs(P[i1] - P[i2])) / 10);
    }
    hit += best; cnt++;
  }
  return { sc: hit / cnt, pol: pol / cnt };
}

function scoreQuad(q, E, usePol = true) {
  const sides = [];
  for (let s = 0; s < 4; s++) {
    const r = sideScore(q[s], q[(s + 1) % 4], E);
    if (!r.sc && Math.hypot(q[s].x - q[(s + 1) % 4].x, q[s].y - q[(s + 1) % 4].y) < 8) return 0;
    sides.push(r);
  }
  // Qütblülük: sənədin bütün tərəflərində içəri xaricdən eyni istiqamətdə fərqlənməlidir
  const major = Math.sign(sides.reduce((x, r) => x + r.pol, 0));
  let sum = 0, minSide = 1;
  for (const r of sides) {
    let sc = r.sc;
    if (usePol && major && Math.abs(r.pol) > 3 && Math.sign(r.pol) !== major) sc *= 0.4;
    sum += sc;
    if (sc < minSide) minSide = sc;
  }
  return 0.55 * (sum / 4) + 0.45 * minSide;
}

// Bir tərəfin xaricindəki orta rəng (masa/fon) — off*2 məsafədə
function outsideColor(a, b, E) {
  const { w, h, d } = E;
  const off = 2 * Math.max(3, Math.round(Math.max(w, h) / 100));
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const nx = dy / len, ny = -dx / len;            // xaricə baxır
  let r = 0, g = 0, bl = 0, n = 0;
  for (let t = 0.15; t <= 0.851; t += 0.05) {
    const x = Math.round(a.x + dx * t + nx * off), y = Math.round(a.y + dy * t + ny * off);
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const j = (y * w + x) * 4;
    r += d[j]; g += d[j + 1]; bl += d[j + 2]; n++;
  }
  return n >= 4 ? [r / n, g / n, bl / n] : null;
}

// Daxili uyğunluq: hər tərəfin içəri zolağının rəngi sənədin ortasındakı kağız rənginə
// bənzəməlidir. 3+ tərəf fərqlidirsə, bu çox güman ki, kağızı da içinə alan böyük obyektdir
// (kitab, qovluq, dəftər) — cəzalandır.
function interiorFactor(q, E) {
  const { w, h, d } = E;
  const at = (u, v) => {                       // dördbucaqlı daxilində bilinear nöqtə
    const top = { x: q[0].x + (q[1].x - q[0].x) * u, y: q[0].y + (q[1].y - q[0].y) * u };
    const bot = { x: q[3].x + (q[2].x - q[3].x) * u, y: q[3].y + (q[2].y - q[3].y) * u };
    const x = Math.round(top.x + (bot.x - top.x) * v), y = Math.round(top.y + (bot.y - top.y) * v);
    if (x < 0 || y < 0 || x >= w || y >= h) return null;
    const j = (y * w + x) * 4;
    return [d[j], d[j + 1], d[j + 2]];
  };
  const med = arr => { const s = arr.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
  const cs = [];
  for (let u = 0.3; u <= 0.701; u += 0.1) for (let v = 0.3; v <= 0.701; v += 0.1) { const c = at(u, v); if (c) cs.push(c); }
  if (cs.length < 5) return 1;
  const center = [0, 1, 2].map(i => med(cs.map(c => c[i])));
  // Kənar zolağı tək xətt deyil, 3–7.5% enli bant: təsadüfən oraya düşən nazik xətt (alt xətt, kolontitul) nəticəni pozmasın
  const RINGS = [0.03, 0.045, 0.06, 0.075];
  const sides = [
    (t, r) => at(t, r), (t, r) => at(1 - r, t), (t, r) => at(t, 1 - r), (t, r) => at(r, t),
  ];
  let bad = 0, chaotic = 0;
  for (const f of sides) {
    const cc = [];
    for (let t = 0.2; t <= 0.801; t += 0.05) for (const r of RINGS) { const c = f(t, r); if (c) cc.push(c); }
    if (cc.length < 4) continue;
    const m = [0, 1, 2].map(i => med(cc.map(c => c[i])));
    if (Math.hypot(m[0] - center[0], m[1] - center[1], m[2] - center[2]) > 35) {
      bad++;
      // Səpələnmə: tünd başlıq bircinslidir (qorunur), naxışlı masa/fon isə qarışıqdır (sənəd deyil)
      const spread = med(cc.map(c => Math.hypot(c[0] - m[0], c[1] - m[1], c[2] - m[2])));
      if (spread > 25) chaotic++;
    }
  }
  if (bad >= 3) return 0.6;
  return chaotic ? 0.7 : 1;
}

// Köhnə tərəf (a-b) ilə yeni tərəf (na-nb) arasındakı zolaq bircinslidirmi?
// Tünd başlıq zolağı — bəli (genişlənmə doğrudur); naxışlı masa/fon — xeyr.
function stripUniform(a, b, na, nb, E) {
  const { w, h, d } = E;
  const cc = [];
  for (let t = 0.15; t <= 0.851; t += 0.05) for (const f of [0.3, 0.5, 0.7]) {
    const x = Math.round(a.x + (b.x - a.x) * t + ((na.x + (nb.x - na.x) * t) - (a.x + (b.x - a.x) * t)) * f);
    const y = Math.round(a.y + (b.y - a.y) * t + ((na.y + (nb.y - na.y) * t) - (a.y + (b.y - a.y) * t)) * f);
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const j = (y * w + x) * 4;
    cc.push([d[j], d[j + 1], d[j + 2]]);
  }
  if (cc.length < 8) return false;
  const med = arr => { const s = arr.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
  const m = [0, 1, 2].map(i => med(cc.map(c => c[i])));
  return med(cc.map(c => Math.hypot(c[0] - m[0], c[1] - m[1], c[2] - m[2]))) < 25;
}

function lineThrough(p1, p2) {
  const dx = p2.x - p1.x, dy = p2.y - p1.y, len = Math.hypot(dx, dy) || 1;
  const c = -dy / len, s = dx / len;
  return { c, s, r: c * p1.x + s * p1.y };
}

// Genişləndirmə: tərəfdən kənarda paralel güclü xətt varsa və onun xarici tərəfi
// digər tərəflərin xarici tərəfinə (masaya) bənzəyirsə — sənəd oraya qədər uzanır
// (məs. tünd başlıq zolağı, kənara yaxın cədvəl xətti).
function expandQuad(q, lines, E) {
  const { w, h } = E;
  const cx = q.reduce((t, p) => t + p.x, 0) / 4, cy = q.reduce((t, p) => t + p.y, 0) / 4;
  for (let s = 0; s < 4; s++) {
    const a = q[s], b = q[(s + 1) % 4];
    const refs = [];
    for (let k = 1; k < 4; k++) {
      const o = outsideColor(q[(s + k) % 4], q[(s + k + 1) % 4], E);
      if (o) refs.push(o);
    }
    if (!refs.length) continue;
    const ref = [0, 1, 2].map(i => refs.reduce((t, o) => t + o[i], 0) / refs.length);
    const sdx = b.x - a.x, sdy = b.y - a.y, slen = Math.hypot(sdx, sdy);
    const prev = lineThrough(q[(s + 3) % 4], a), next = lineThrough(b, q[(s + 2) % 4]);
    const d0 = Math.hypot((a.x + b.x) / 2 - cx, (a.y + b.y) / 2 - cy);
    let best = null, bestD = d0 + 2;
    for (const l of lines) {
      // paralellik: xəttin istiqaməti (s, -c)
      const cross = Math.abs((sdx * -l.c - sdy * l.s) / slen);
      if (cross > 0.14) continue;
      const na = intersect(l, prev), nb = intersect(l, next);
      if (!na || !nb) continue;
      const dn = Math.hypot((na.x + nb.x) / 2 - cx, (na.y + nb.y) / 2 - cy);
      if (dn <= bestD || dn - d0 > 0.2 * Math.max(w, h)) continue;
      const nq = q.slice(); nq[s] = na; nq[(s + 1) % 4] = nb;
      if (!quadOK(nq, w, h)) continue;
      const sc = sideScore(na, nb, E).sc;
      if (sc < 0.6) continue;
      const o = outsideColor(na, nb, E);
      if (!o) continue;
      const dist = Math.hypot(o[0] - ref[0], o[1] - ref[1], o[2] - ref[2]);
      const din = outsideColor(a, b, E);                 // köhnə tərəfin xarici = yeni zolaq
      const distIn = din ? Math.hypot(din[0] - ref[0], din[1] - ref[1], din[2] - ref[2]) : 0;
      if (dist < 45 && distIn > dist + 25 && stripUniform(a, b, na, nb, E)) { best = nq; bestD = dn; }
    }
    if (best) q = best;
  }
  return q;
}

function quadOK(q, w, h) {
  if (!isConvex(q)) return false;
  const m = 0.03 * Math.max(w, h);
  for (const p of q) if (p.x < -m || p.y < -m || p.x > w + m || p.y > h + m) return false;
  const area = quadArea(q);
  if (area < w * h * 0.12 || area > w * h * 0.995) return false;
  // Çox iti bucaqlar olmasın
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
    const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
    const cos = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y));
    if (Math.abs(cos) > 0.6) return false;      // ~53°–127° arası
  }
  return true;
}

// İki iç-içə dördbucaqlı arasındakı zolaq kağız rəngindədirmi? (cədvəl→kağız kənarı: ağ boşluq — bəli;
// kağız→naxışlı masa / kitab: fərqli rəng — xeyr). Müqayisə daxili dördbucaqlının ortası ilə aparılır.
function bandIsPaper(inner, outer, E) {
  const { w, h, d } = E;
  const px = (x, y) => {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= w || y >= h) return null;
    const j = (y * w + x) * 4;
    return [d[j], d[j + 1], d[j + 2]];
  };
  const med = arr => { const s = arr.slice().sort((a, b) => a - b); return s[s.length >> 1]; };
  // daxili dördbucaqlının ortasındakı kağız (median — mətn/xətlər təsir etməsin)
  const cs = [];
  for (let u = 0.3; u <= 0.71; u += 0.1) for (let v = 0.3; v <= 0.71; v += 0.1) {
    const t = { x: inner[0].x + (inner[1].x - inner[0].x) * u, y: inner[0].y + (inner[1].y - inner[0].y) * u };
    const b = { x: inner[3].x + (inner[2].x - inner[3].x) * u, y: inner[3].y + (inner[2].y - inner[3].y) * u };
    const c = px(t.x + (b.x - t.x) * v, t.y + (b.y - t.y) * v);
    if (c) cs.push(c);
  }
  if (cs.length < 5) return false;
  const center = [0, 1, 2].map(i => med(cs.map(c => c[i])));
  let good = 0, sides = 0;
  for (let k = 0; k < 4; k++) {
    const a1 = inner[k], b1 = inner[(k + 1) % 4], a2 = outer[k], b2 = outer[(k + 1) % 4];
    const gap = Math.hypot((a1.x + b1.x - a2.x - b2.x) / 2, (a1.y + b1.y - a2.y - b2.y) / 2);
    if (gap < 3) { good++; sides++; continue; }        // bu tərəf demək olar eynidir
    const cc = [];
    for (let t = 0.2; t <= 0.81; t += 0.05) {
      const pi = { x: a1.x + (b1.x - a1.x) * t, y: a1.y + (b1.y - a1.y) * t };
      const po = { x: a2.x + (b2.x - a2.x) * t, y: a2.y + (b2.y - a2.y) * t };
      for (const f of [0.35, 0.5, 0.65]) { const c = px(pi.x + (po.x - pi.x) * f, pi.y + (po.y - pi.y) * f); if (c) cc.push(c); }
    }
    if (cc.length < 6) continue;
    sides++;
    const m = [0, 1, 2].map(i => med(cc.map(c => c[i])));
    if (Math.hypot(m[0] - center[0], m[1] - center[1], m[2] - center[2]) < 30) good++;
  }
  return sides >= 3 && good === sides;
}

// Nöqtə qabarıq dördbucaqlının içindədirmi (saat əqrəbi sırası, tol piksel güzəşt)
function insideQuad(p, q, tol = 0) {
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const ex = b.x - a.x, ey = b.y - a.y, len = Math.hypot(ex, ey) || 1;
    if ((ex * (p.y - a.y) - ey * (p.x - a.x)) / len < -tol) return false;
  }
  return true;
}

function orderQuad(pts) {
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4, cy = pts.reduce((s, p) => s + p.y, 0) / 4;
  const sorted = pts.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  // atan2 sırası: sol-yuxarıdan saat əqrəbi ilə (ekran koordinatlarında)
  let start = 0, best = Infinity;
  sorted.forEach((p, i) => { if (p.x + p.y < best) { best = p.x + p.y; start = i; } });
  return [0, 1, 2, 3].map(k => sorted[(start + k) % 4]);
}

function clampQuad(q, W, H) {
  return q.map(p => ({ x: Math.min(W, Math.max(0, p.x)), y: Math.min(H, Math.max(0, p.y)) }));
}

// ---- Hough xətləri
function houghLines(E, maxLines = 36) {
  const { w, h, mag, gx, gy, thr } = E;
  const T = 180, D = Math.ceil(Math.hypot(w, h)), R = 2 * D + 1;
  const acc = new Float32Array(T * R);
  const cs = new Float32Array(T), sn = new Float32Array(T);
  for (let t = 0; t < T; t++) { cs[t] = Math.cos(t * Math.PI / T); sn[t] = Math.sin(t * Math.PI / T); }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, m = mag[i];
      if (m < thr) continue;
      // Qeyri-maksimum basdırma (incə kənarlar)
      const ux = gx[i] / m, uy = gy[i] / m;
      const ox = Math.round(ux), oy = Math.round(uy);
      if (mag[i + oy * w + ox] > m || mag[i - oy * w - ox] > m) continue;
      let th = Math.atan2(gy[i], gx[i]);
      if (th < 0) th += Math.PI;
      const tc = Math.round(th * T / Math.PI);
      const wgt = Math.min(2, m / thr);
      for (let dt = -6; dt <= 6; dt++) {
        let t = tc + dt;
        if (t < 0) t += T; else if (t >= T) t -= T;
        const rho = Math.round(x * cs[t] + y * sn[t]) + D;
        acc[t * R + rho] += wgt;
      }
    }
  }
  // Ən güclü zirvələr (yaxın olanları basdır)
  const lines = [];
  const minVotes = Math.min(w, h) * 0.15;
  for (let k = 0; k < maxLines; k++) {
    let bi = -1, bv = minVotes;
    for (let i = 0; i < acc.length; i++) if (acc[i] > bv) { bv = acc[i]; bi = i; }
    if (bi < 0) break;
    const t = (bi / R) | 0, r = (bi % R) - D;
    lines.push({ c: cs[t], s: sn[t], r, v: bv });
    for (let dt = -3; dt <= 3; dt++) {
      let tt = t + dt, rr = r;
      if (tt < 0) { tt += T; rr = -r; } else if (tt >= T) { tt -= T; rr = -r; }
      for (let dr = -4; dr <= 4; dr++) {
        const ri = rr + dr + D;
        if (ri >= 0 && ri < R) acc[tt * R + ri] = 0;
      }
    }
  }
  return lines;
}

function intersect(a, b) {
  const det = a.c * b.s - a.s * b.c;
  if (Math.abs(det) < 1e-3) return null;
  return { x: (a.r * b.s - a.s * b.r) / det, y: (a.c * b.r - a.r * b.c) / det };
}

// ---- Bölgə üsulu: ən böyük parlaq, az rəngli sahənin ekstremal nöqtələri
function regionQuad(d, w, h) {
  const N = w * h;
  const gray = new Float32Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 4) {
    const r = d[j], gg = d[j + 1], b = d[j + 2];
    const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
    gray[i] = Math.max(0, 0.299 * r + 0.587 * gg + 0.114 * b - 0.5 * (mx - mn));
  }
  const bl = boxBlurGray(gray, w, h, 2);
  const g8 = new Uint8Array(N);
  for (let i = 0; i < N; i++) g8[i] = Math.min(255, bl[i]);
  const thr = otsu(g8);
  const er = new Uint8Array(N);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    er[i] = (g8[i] > thr && g8[i - 1] > thr && g8[i + 1] > thr && g8[i - w] > thr && g8[i + w] > thr) ? 1 : 0;
  }
  const label = new Int32Array(N), stack = new Int32Array(N);
  let bestLabel = 0, bestSize = 0, cur = 0;
  for (let s = 0; s < N; s++) {
    if (!er[s] || label[s]) continue;
    cur++;
    let sp = 0, size = 0;
    stack[sp++] = s; label[s] = cur;
    while (sp) {
      const i = stack[--sp]; size++;
      const x = i % w, y = (i / w) | 0;
      if (x > 0 && er[i - 1] && !label[i - 1]) { label[i - 1] = cur; stack[sp++] = i - 1; }
      if (x < w - 1 && er[i + 1] && !label[i + 1]) { label[i + 1] = cur; stack[sp++] = i + 1; }
      if (y > 0 && er[i - w] && !label[i - w]) { label[i - w] = cur; stack[sp++] = i - w; }
      if (y < h - 1 && er[i + w] && !label[i + w]) { label[i + w] = cur; stack[sp++] = i + w; }
    }
    if (size > bestSize) { bestSize = size; bestLabel = cur; }
  }
  if (!bestLabel || bestSize < N * 0.08) return null;
  let tl, tr, br, blc, mTL = Infinity, mTR = -Infinity, mBR = -Infinity, mBL = Infinity;
  for (let i = 0; i < N; i++) {
    if (label[i] !== bestLabel) continue;
    const x = i % w, y = (i / w) | 0, s = x + y, df = x - y;
    if (s < mTL) { mTL = s; tl = { x, y }; }
    if (s > mBR) { mBR = s; br = { x, y }; }
    if (df > mTR) { mTR = df; tr = { x, y }; }
    if (df < mBL) { mBL = df; blc = { x, y }; }
  }
  return [
    { x: tl.x - 0.5, y: tl.y - 0.5 }, { x: tr.x + 1.5, y: tr.y - 0.5 },
    { x: br.x + 1.5, y: br.y + 1.5 }, { x: blc.x - 0.5, y: blc.y + 1.5 },
  ];
}

// ---- Küncləri kənarlara yapışdır (koordinat-enişi)
function refine(q, E, steps) {
  let best = q.map(p => ({ ...p })), bs = scoreQuad(best, E, false);
  for (const st of steps) {
    for (let iter = 0; iter < 4; iter++) {
      let improved = false;
      for (let c = 0; c < 4; c++) {
        const base = best[c];
        let cand = null;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const t = best.slice();
          t[c] = { x: base.x + dx * st, y: base.y + dy * st };
          if (!isConvex(t)) continue;
          const s = scoreQuad(t, E, false);
          if (s > bs + 1e-4) { bs = s; cand = t; }
        }
        if (cand) { best = cand; improved = true; }
      }
      if (!improved) break;
    }
  }
  return best;
}

// İzləmə üçün: künclər yalnız bal nəzərəçarpacaq artanda dəyişir (səs-küyə görə titrəməsin)
function stickyRefine(q, E) {
  const s0 = scoreQuad(q, E, false);
  const r = refine(q, E, [2, 1]);
  const s1 = scoreQuad(r, E, false);
  return s1 > s0 + 0.03 ? { q: r, s: s1 } : { q, s: s0 };
}

// DOM-suz əsas alqoritm (Web Worker-də də işləyir). d: w×h RGBA, W×H: əsl ölçü
// prior: əvvəlki kadrda tapılmış çərçivə (əsl ölçüdə) — izləmə üçün ona üstünlük verilir
export function detectCore(d, w, h, W, H, prior = null, fast = false) {
  const E = edgeMap(d, w, h);
  const cands = [];

  // Sürətli izləmə yolu: əvvəlki çərçivə hələ kənarlara yaxşı oturursa, tam axtarışa ehtiyac yoxdur
  if (prior && fast) {
    const k0 = w / W;
    let q = clampQuad(prior.map(p => ({ x: p.x * k0, y: p.y * k0 })), w - 1, h - 1);
    if (quadOK(q, w, h)) {
      const st = stickyRefine(q, E);
      q = st.q;
      const sc = st.s;
      if (sc >= 0.6) {
        const k = W / w;
        return { quad: clampQuad(q.map(p => ({ x: p.x * k, y: p.y * k })), W, H), found: true, score: sc, tracked: true };
      }
    }
  }

  // 1) Hough xətlərindən
  const lines = houghLines(E);
  const hor = [], ver = [];
  for (const l of lines) (Math.abs(l.s) > Math.abs(l.c) ? hor : ver).push(l);
  const H8 = hor.slice(0, 9), V8 = ver.slice(0, 9);
  // Ən xarici xətləri də əlavə et: cədvəlin onlarla güclü xətti kağızın zəif kənarlarını
  // "ən güclü 9" siyahısından sıxışdırıb çıxarmasın (sənədin sərhədi həmişə ən kənardadır)
  const addExtremes = (group, set, posFn) => {
    if (!group.length) return;
    const minV = group[0].v * 0.2;
    const ok = group.filter(l => l.v >= minV);
    const sorted = ok.slice().sort((a, b) => posFn(a) - posFn(b));
    for (const l of [sorted[0], sorted[sorted.length - 1]]) if (l && !set.includes(l)) set.push(l);
  };
  addExtremes(hor, H8, l => (l.r - l.c * w / 2) / l.s);   // y mövqeyi (mərkəzdə)
  addExtremes(ver, V8, l => (l.r - l.s * h / 2) / l.c);   // x mövqeyi (mərkəzdə)
  for (let a = 0; a < H8.length; a++) for (let b = a + 1; b < H8.length; b++)
    for (let c = 0; c < V8.length; c++) for (let e = c + 1; e < V8.length; e++) {
      const p = [intersect(H8[a], V8[c]), intersect(H8[a], V8[e]), intersect(H8[b], V8[e]), intersect(H8[b], V8[c])];
      if (p.some(x => !x)) continue;
      const q = orderQuad(p);
      if (quadOK(q, w, h)) cands.push(q);
    }

  // 2) Bölgə üsulundan
  const rq = regionQuad(d, w, h);
  if (rq && quadOK(rq, w, h)) cands.push(rq);

  // 3) Əvvəlki kadrın çərçivəsi (izləmə): kiçik hərəkətə uyğunlaşsın deyə əvvəlcə dəqiqləşdirilir
  let pq = null;
  if (prior) {
    const k0 = w / W;
    pq = clampQuad(prior.map(p => ({ x: p.x * k0, y: p.y * k0 })), w - 1, h - 1);
    if (quadOK(pq, w, h)) { pq = stickyRefine(pq, E).q; cands.push(pq); } else pq = null;
  }

  // Qiymətləndir: kənar dəstəyi × ölçü (böyük sənədə üstünlük)
  let best = null, bestS = 0, bestIsPrior = false;
  const scored = [];
  for (const q of cands) {
    const qs = clampQuad(q, w - 1, h - 1);
    // Əvvəlki çərçivə artıq yoxlanılıb (məs. tünd başlığa qədər genişlənib) — qütblülük cəzası tətbiq olunmur
    const raw = scoreQuad(qs, E, q !== pq);
    let s0 = raw * (0.7 + 0.3 * Math.sqrt(quadArea(qs) / (w * h)));
    if (q === pq) s0 *= 1.15;   // sabitlik: yeni namizəd açıq-aydın yaxşı olmasa, köhnəni saxla
    scored.push({ q: qs, s0, raw, prior: q === pq });
  }
  // Daxili uyğunluq bahalıdır — yalnız ən yaxşı 30 namizəd üçün
  scored.sort((a, b) => b.s0 - a.s0);
  for (const c of scored.slice(0, 30)) {
    c.inner = interiorFactor(c.q, E);
    c.s = c.s0 * c.inner;
    if (c.s > bestS) { bestS = c.s; best = c.q; bestIsPrior = c.prior; }
  }
  if (!best || bestS < 0.3) return { quad: defaultQuad(W, H), found: false, score: bestS };

  // Xarici çərçivə qaydası: seçilmişi tamamilə əhatə edən, kənarları real olan və içi kağız rəngində
  // olan daha böyük dördbucaqlı varsa — o sənədin özüdür (seçilmiş isə içindəki cədvəl/başlıqdır).
  // Kitab/qovluq kimi daha böyük əşya interiorFactor < 1 olduğu üçün seçilmir.
  {
    const bestArea = quadArea(best);
    let outer = null, outerArea = bestArea * 1.12;
    for (const c of scored) {
      if (c.raw < 0.45 || c.s0 < bestS * 0.55) continue;
      const a = quadArea(c.q);
      if (a <= outerArea || !best.every(p => insideQuad(p, c.q, 2))) continue;   // ucuz yoxlamalar əvvəl
      if (c.inner === undefined) c.inner = interiorFactor(c.q, E);
      if (c.inner < 1 || !bandIsPaper(best, c.q, E)) continue;
      outer = c.q; outerArea = a;
    }
    if (outer) { best = outer; bestIsPrior = false; }
  }
  if (bestIsPrior) {
    const k = W / w;
    return { quad: clampQuad(best.map(p => ({ x: p.x * k, y: p.y * k })), W, H), found: true, score: bestS, tracked: true };
  }

  best = expandQuad(best, lines, E);
  best = refine(best, E, [2, 1]);
  const k = W / w;
  return { quad: clampQuad(best.map(p => ({ x: p.x * k, y: p.y * k })), W, H), found: true, score: bestS };
}

// ---------------------------------------------------------------- Perspektiv düzəltmə

function solve(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for (let r = i + 1; r < n; r++) {
      const f = A[r][i] / A[i][i];
      for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c];
    x[i] = s / A[i][i];
  }
  return x;
}

// from[i] -> to[i] çevirən homoqrafiya
function homography(from, to) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i], { x: u, y: v } = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return solve(A, b);
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Sənədin həqiqi en/hündürlük nisbəti (perspektiv nəzərə alınmaqla).
// Zhang & He (2007) "Whiteboard scanning and image enhancement": 4 küncdən kameranın fokus
// məsafəsi və düzbucaqlının həqiqi nisbəti hesablanır. Nəticə standart kağıza (A4, Letter)
// yaxındırsa, ona yapışdırılır.
const PAPER = [1 / Math.SQRT2, 8.5 / 11, 8.5 / 14];   // A4/A5/A3 (eyni nisbət), Letter, Legal
export function docAspect(quad, imgW, imgH) {
  const [tl, tr, br, bl] = quad;
  const naive = Math.max(dist(tl, tr), dist(bl, br)) / Math.max(dist(tl, bl), dist(tr, br));
  const u0 = imgW / 2, v0 = imgH / 2, L = Math.max(imgW, imgH);
  const P = p => [p.x - u0, p.y - v0, 1];
  const m1 = P(tl), m2 = P(tr), m3 = P(bl), m4 = P(br);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
  const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
  const n2 = m2.map((v, i) => k2 * v - m1[i]);
  const n3 = m3.map((v, i) => k3 * v - m1[i]);
  // Fokus məsafəsi: hesablanır, mümkün deyilsə (demək olar düz çəkiliş) tipik telefon kamerası
  // Qarşılıqlı tərəflər şəkildə demək olar paraleldirsə (k≈1), fokus məsafəsi müəyyən olunmur —
  // onda tipik telefon kamerası götürülür (~26 mm ekvivalent obyektiv)
  const fTyp = 0.78 * L;
  let f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
  const degenerate = Math.abs(k2 - 1) < 0.08 || Math.abs(k3 - 1) < 0.08;
  if (degenerate || !isFinite(f2) || f2 < (0.45 * L) ** 2 || f2 > (2.2 * L) ** 2) f2 = fTyp * fTyp;
  const num = (n2[0] ** 2 + n2[1] ** 2) / f2 + n2[2] ** 2;
  const den = (n3[0] ** 2 + n3[1] ** 2) / f2 + n3[2] ** 2;
  let r = Math.sqrt(num / den);
  if (!isFinite(r) || r <= 0 || Math.abs(Math.log(r / naive)) > 0.95) r = naive;  // ağlabatan deyilsə
  // Standart kağıza yapışdır (portret və ya landşaft)
  for (const a of PAPER) {
    for (const t of [a, 1 / a]) if (Math.abs(r / t - 1) < 0.07) return t;
  }
  return r;
}

export function warp(src, quad) {
  const [tl, tr, br, bl] = quad;
  const ratio = docAspect(quad, src.width, src.height);
  // Ölçü: daha uzun görünən tərəf əsas götürülür, digəri həqiqi nisbətdən
  const sideW = Math.max(dist(tl, tr), dist(bl, br)), sideH = Math.max(dist(tl, bl), dist(tr, br));
  let W, H;
  if (sideH * ratio >= sideW) { H = sideH; W = sideH * ratio; } else { W = sideW; H = sideW / ratio; }
  const s = Math.min(2, MAX_OUT / Math.max(W, H));
  W = Math.max(1, Math.round(W * s)); H = Math.max(1, Math.round(H * s));

  const h = homography(
    [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }],
    [tl, tr, br, bl]);

  const sw = src.width, sh = src.height;
  const sd = ctx2d(src).getImageData(0, 0, sw, sh).data;
  const out = makeCanvas(W, H);
  const og = ctx2d(out);
  const od = og.createImageData(W, H);
  const o = od.data;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h;

  let k = 0;
  for (let y = 0; y < H; y++) {
    const yy = y + 0.5;
    for (let x = 0; x < W; x++, k += 4) {
      const xx = x + 0.5;
      const dn = h6 * xx + h7 * yy + 1;
      let fx = (h0 * xx + h1 * yy + h2) / dn - 0.5;
      let fy = (h3 * xx + h4 * yy + h5) / dn - 0.5;
      if (fx < 0) fx = 0; else if (fx > sw - 1.001) fx = sw - 1.001;
      if (fy < 0) fy = 0; else if (fy > sh - 1.001) fy = sh - 1.001;
      const x0 = fx | 0, y0 = fy | 0, ax = fx - x0, ay = fy - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
      const w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
      o[k] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
      o[k + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
      o[k + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
      o[k + 3] = 255;
    }
  }
  og.putImageData(od, 0, 0);
  return out;
}

// ---------------------------------------------------------------- Təmizləmə (kölgə, ləkə)

// Separabel maksimum (op = Math.max) və ya minimum (op = Math.min) filtri
function rankFilter(arr, w, h, r, op) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = arr[y * w + x];
    for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) m = op(m, arr[y * w + k]);
    tmp[y * w + x] = m;
  }
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
    let m = tmp[y * w + x];
    for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) m = op(m, tmp[k * w + x]);
    out[y * w + x] = m;
  }
  return out;
}

// Kağızın işıqlanmasını (fonu) qiymətləndirir: mətni silir, kölgə/ləkə qalır.
// Böyük tünd sahələr (şəkil, loqo, tünd başlıq, kənarda qalan masa) kağız sayılmır —
// onların yerinə ətrafdakı kağızın rəngi qoyulur ki, "neqativ" kimi ağarmasınlar.
// Sərhəd kəskinliyi bu həddən aşağıdırsa tünd sahə kölgədir (sınaq: çap 0.63–0.69, kölgə/barmaq 0.32–0.35)
const SHADOW_SHARPNESS = 0.5;
function estimateBackground(src) {
  const W = src.width, H = src.height;
  const S = 200 / Math.max(W, H);
  const w = Math.max(4, Math.round(W * S)), h = Math.max(4, Math.round(H * S));
  const N = w * h;
  const small = makeCanvas(w, h);
  const sg = ctx2d(small);
  sg.imageSmoothingQuality = 'high';
  sg.drawImage(src, 0, 0, w, h);
  const id = sg.getImageData(0, 0, w, h);
  const d = id.data;

  // 1) Closing (dilation + erosion): mətni silir, kölgə və ləkə kənarlarını dəqiq izləyir
  const C = [0, 1, 2].map(ch => {
    const a = new Float32Array(N);
    for (let i = 0; i < N; i++) a[i] = d[i * 4 + ch];
    let m = rankFilter(a, w, h, 3, Math.max);
    m = rankFilter(m, w, h, 3, Math.min);
    return boxBlurGray(m, w, h, 1);
  });
  const lum = (arr, i) => 0.299 * arr[0][i] + 0.587 * arr[1][i] + 0.114 * arr[2][i];

  // 2) Blok şəbəkəsi: hər blokda ən işıqlı yarının orta rəngi = o yerdə kağızın rəngi
  const cell = 6;
  const gw = Math.ceil(w / cell), gh = Math.ceil(h / cell), GN = gw * gh;
  const G = [new Float32Array(GN), new Float32Array(GN), new Float32Array(GN)];
  const GL = new Float32Array(GN);
  for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
    const px = [];
    for (let y = by * cell; y < Math.min(h, by * cell + cell); y++)
      for (let x = bx * cell; x < Math.min(w, bx * cell + cell); x++) px.push(y * w + x);
    px.sort((i, j) => lum(C, j) - lum(C, i));
    const top = px.slice(0, Math.max(1, px.length >> 1));
    const k = by * gw + bx;
    for (let ch = 0; ch < 3; ch++) G[ch][k] = top.reduce((sum, i) => sum + C[ch][i], 0) / top.length;
    GL[k] = 0.299 * G[0][k] + 0.587 * G[1][k] + 0.114 * G[2][k];
  }

  // 3) Kağız olmayan blokları tap: qonşularından (və ümumi kağız səviyyəsindən) xeyli tünd
  const sortedL = Array.from(GL).sort((x, y) => x - y);
  const paper = sortedL[Math.floor(sortedL.length * 0.9)];
  const valid = new Uint8Array(GN);
  for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
    const nb = [];
    for (let y = Math.max(0, by - 3); y <= Math.min(gh - 1, by + 3); y++)
      for (let x = Math.max(0, bx - 3); x <= Math.min(gw - 1, bx + 3); x++) nb.push(GL[y * gw + x]);
    nb.sort((x, y) => x - y);
    const ref = Math.max(nb[nb.length >> 1], 0.6 * paper);
    valid[by * gw + bx] = GL[by * gw + bx] >= 0.75 * ref ? 1 : 0;
  }
  // 3b) Kölgə yoxsa tünd obyekt? Hər tünd sahə qrupunun sərhəd KƏSKİNLİYİ ölçülür:
  //     çap olunmuş başlıq/şəkil kəskin kənarlıdır (qorunur), kölgə və barmaq yumşaq kənarlıdır (təmizlənir).
  {
    const comp = new Int32Array(GN).fill(-1);
    let nc = 0;
    const stack = [];
    for (let k = 0; k < GN; k++) {
      if (valid[k] || comp[k] >= 0) continue;
      comp[k] = nc; stack.push(k);
      while (stack.length) {
        const q = stack.pop(), qx = q % gw, qy = (q / gw) | 0;
        for (const [nx, ny] of [[qx - 1, qy], [qx + 1, qy], [qx, qy - 1], [qx, qy + 1]]) {
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const j = ny * gw + nx;
          if (!valid[j] && comp[j] < 0) { comp[j] = nc; stack.push(j); }
        }
      }
      nc++;
    }
    if (nc) {
      // Sərhəd boyunca profil: tünd blokun mərkəzindən qonşu kağız blokuna qədər (closing parlaqlığı ilə — mətnsiz)
      const L = (x, y) => lum(C, Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x))));
      const sharp = new Float32Array(nc), cnt = new Int32Array(nc);
      for (let k = 0; k < GN; k++) {
        if (valid[k]) continue;
        const bx = k % gw, by = (k / gw) | 0;
        for (const [nx, ny] of [[bx - 1, by], [bx + 1, by], [bx, by - 1], [bx, by + 1]]) {
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh || !valid[ny * gw + nx]) continue;
          // profil: tünd blokun içindən kağız blokunun içinə (2 blok uzunluğunda)
          const ax = (bx + 0.5) * cell - (nx - bx) * cell * 0.5, ay = (by + 0.5) * cell - (ny - by) * cell * 0.5;
          const ex = (nx + 0.5) * cell + (nx - bx) * cell * 0.5, ey = (ny + 0.5) * cell + (ny - by) * cell * 0.5;
          const n = 2 * cell, prof = [];
          for (let t = 0; t <= n; t++) prof.push(L(ax + (ex - ax) * t / n, ay + (ey - ay) * t / n));
          const diff = Math.max(...prof) - Math.min(...prof);
          if (diff < 20) continue;
          let maxStep = 0;
          for (let t = 0; t + 2 <= n; t++) maxStep = Math.max(maxStep, Math.abs(prof[t + 2] - prof[t]));
          sharp[comp[k]] += maxStep / diff; cnt[comp[k]]++;
        }
      }
      for (let k = 0; k < GN; k++) {
        const c = comp[k];
        if (c >= 0 && cnt[c] && sharp[c] / cnt[c] < SHADOW_SHARPNESS) valid[k] = 1;   // yumşaq kənar = kölgə
      }
    }
  }

  // 4) Etibarsız blokları ətrafdakı kağızla doldur
  for (let pass = 0; pass < gw + gh; pass++) {
    let left = 0;
    const nv = valid.slice();
    for (let k = 0; k < GN; k++) {
      if (valid[k]) continue;
      const bx = k % gw, by = (k / gw) | 0;
      let n = 0, r = 0, g = 0, b = 0;
      for (let y = Math.max(0, by - 1); y <= Math.min(gh - 1, by + 1); y++)
        for (let x = Math.max(0, bx - 1); x <= Math.min(gw - 1, bx + 1); x++) {
          const j = y * gw + x;
          if (!valid[j]) continue;
          n++; r += G[0][j]; g += G[1][j]; b += G[2][j];
        }
      if (n) { G[0][k] = r / n; G[1][k] = g / n; G[2][k] = b / n; nv[k] = 1; } else left++;
    }
    valid.set(nv);
    if (!left) break;
  }
  const Gs = G.map(a => boxBlurGray(a, gw, gh, 1));

  // 5) Birləşdir: closing kağız səviyyəsinə yaxındırsa onu (dəqiq kölgə kənarları),
  //    çox tündsə (böyük tünd obyekt) şəbəkəni götür
  for (let y = 0; y < h; y++) {
    const fy = Math.min(gh - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const y0 = fy | 0, y1 = Math.min(gh - 1, y0 + 1), ay = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(gw - 1, Math.max(0, (x + 0.5) / cell - 0.5));
      const x0 = fx | 0, x1 = Math.min(gw - 1, x0 + 1), ax = fx - x0;
      const i = y * w + x;
      const gv = [0, 0, 0];
      for (let ch = 0; ch < 3; ch++) {
        const a = Gs[ch];
        gv[ch] = (a[y0 * gw + x0] * (1 - ax) + a[y0 * gw + x1] * ax) * (1 - ay) +
                 (a[y1 * gw + x0] * (1 - ax) + a[y1 * gw + x1] * ax) * ay;
      }
      const lg = 0.299 * gv[0] + 0.587 * gv[1] + 0.114 * gv[2];
      const t = smooth(0.6, 0.85, lum(C, i) / Math.max(lg, 1));
      for (let ch = 0; ch < 3; ch++) d[i * 4 + ch] = gv[ch] + (C[ch][i] - gv[ch]) * t;
    }
  }
  sg.putImageData(id, 0, 0);
  const big = makeCanvas(W, H);
  const bg = ctx2d(big);
  bg.imageSmoothingEnabled = true;
  bg.imageSmoothingQuality = 'high';
  bg.drawImage(small, 0, 0, W, H);
  return bg.getImageData(0, 0, W, H).data;
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp = v => (v < 0 ? 0 : v > 255 ? 255 : v);

export const MODES = [
  { id: 'auto', name: 'Avto' },
  { id: 'text', name: 'Mətn' },
  { id: 'bw', name: 'Ağ-qara' },
  { id: 'gray', name: 'Boz' },
  { id: 'original', name: 'Orijinal' },
];

function percentile(arr, p) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < arr.length; i++) { const v = arr[i]; hist[v < 0 ? 0 : v > 255 ? 255 : v | 0]++; }
  const target = arr.length * p;
  let acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= target) return i; }
  return 255;
}

// Rejim parametrləri
const PRESETS = {
  auto: { color: true, sat: 1.25, gamma: 1.22, sharp: 0.75, white: [205, 240], inkCap: 100 },
  autoGray: { color: true, sat: 1.2, gamma: 1.45, sharp: 1.0, white: [192, 230], inkCap: 125 },
  text: { color: false, gamma: 1.6, sharp: 1.2, white: [185, 225], inkCap: 135 },
  gray: { color: false, gamma: 1.15, sharp: 0.8, white: [215, 245], inkCap: 90 },
  bw: { color: false, gamma: 1.4, sharp: 1.0, white: [185, 225], inkCap: 135, bw: true },
};

export function enhance(src, mode = 'auto') {
  const W = src.width, H = src.height;
  const out = makeCanvas(W, H);
  const og = ctx2d(out);
  if (mode === 'original') { og.drawImage(src, 0, 0); return out; }
  let P = PRESETS[mode] || PRESETS.auto;

  const sd = ctx2d(src).getImageData(0, 0, W, H).data;
  const bg = estimateBackground(src);
  const N = W * H;

  // 1) İşıqlanmanı bərabərləşdir: hər piksel / kağızın yerli rəngi -> kölgə və ləkə yox olur
  const Y = new Float32Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 4) {
    const r = sd[j] / Math.max(bg[j], 24), g = sd[j + 1] / Math.max(bg[j + 1], 24), b = sd[j + 2] / Math.max(bg[j + 2], 24);
    Y[i] = (0.299 * r + 0.587 * g + 0.114 * b) * 255;
  }

  // Avto rejimdə: sənəd demək olar rəngsizdirsə (qara-ağ çap, surət) — daha güclü kontrast,
  // CamScanner-in qara-ağ sənədlərdəki kimi tünd və kəskin mətn. Rəngli sənədlərdə rənglər qorunur.
  if (mode === 'auto') {
    let ink = 0, colored = 0;
    for (let i = 0, j = 0; i < N; i += 7, j += 28) {
      if (Y[i] > 190) continue;                              // kağız
      ink++;
      const r = sd[j] / Math.max(bg[j], 24), g = sd[j + 1] / Math.max(bg[j + 1], 24), b = sd[j + 2] / Math.max(bg[j + 2], 24);
      if ((Math.max(r, g, b) - Math.min(r, g, b)) * 255 > 45) colored++;
    }
    if (ink > 50 && colored / ink < 0.04) P = PRESETS.autoGray;
  }

  // 2) Avtomatik səviyyələr: ən tünd mürəkkəb -> qara, kağız -> ağ
  const lo = Math.min(percentile(Y, 0.004), P.inkCap);
  const hi = Math.max(lo + 60, Math.min(250, percentile(Y, 0.85)) - 6);
  const inv = 1 / (hi - lo);
  const Y1 = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let t = (Y[i] - lo) * inv;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    Y1[i] = Math.pow(t, P.gamma) * 255;          // orta tonları tündləşdir -> mətn qalınlaşır
  }

  // 3) Kəskinləşdirmə (unsharp mask, ~1.5px) — hərf kənarları aydın olur, səs-küy az artır
  const blur = boxBlurGray(boxBlurGray(Y1, W, H, 1), W, H, 1);
  for (let i = 0; i < N; i++) Y1[i] += P.sharp * (Y1[i] - blur[i]);

  const od = og.createImageData(W, H);
  const o = od.data;
  const [w0, w1] = P.white;
  for (let i = 0, j = 0; i < N; i++, j += 4) {
    let v = Y1[i];
    // 4) Kağızı tam ağart (dənəvərlik, qalıq ləkə, zəif kölgə yox olur)
    const t = smooth(w0, w1, v);
    v = v + (255 - v) * t;
    if (P.curve) v = smooth(P.curve[0], P.curve[1], v) * 255;
    if (P.bw) {
      v = smooth(110, 175, v) * 255;
      o[j] = o[j + 1] = o[j + 2] = v;
    } else if (P.color) {
      // Rəngi saxla (möhür, imza): xrominans normallaşdırılmış şəkildən, kağızda isə sıfır
      const r = sd[j] / Math.max(bg[j], 24) * 255, g = sd[j + 1] / Math.max(bg[j + 1], 24) * 255, b = sd[j + 2] / Math.max(bg[j + 2], 24) * 255;
      const k = P.sat * (1 - t);
      o[j] = clamp(v + (r - Y[i]) * k);
      o[j + 1] = clamp(v + (g - Y[i]) * k);
      o[j + 2] = clamp(v + (b - Y[i]) * k);
    } else {
      o[j] = o[j + 1] = o[j + 2] = clamp(v);
    }
    o[j + 3] = 255;
  }
  cleanEdges(o, W, H);
  og.putImageData(od, 0, 0);
  return out;
}

// Kənar zolaqlarını təmizlə: kəsimə düşmüş kağız kənarı, masa zolağı, kənar kölgə xətti.
// Yalnız səhifənin ən kənarındakı nazik hissəyə toxunur — sənədin məzmunu (adətən ≥5% boşluqdan sonra) qorunur.
function cleanEdges(o, W, H) {
  const m = Math.min(W, H);
  const always = Math.max(2, Math.round(m * 0.006));   // ən kənar ~0.6%: həmişə ağ
  const band = Math.max(always, Math.round(m * 0.025)); // ~2.5%: yalnız xətt/zolaq kimi tünd sətirlər
  const whiteRow = y => { for (let x = 0, j = y * W * 4; x < W; x++, j += 4) o[j] = o[j + 1] = o[j + 2] = 255; };
  const whiteCol = x => { for (let y = 0, j = x * 4; y < H; y++, j += W * 4) o[j] = o[j + 1] = o[j + 2] = 255; };
  const darkRow = y => { let n = 0; for (let x = 0, j = y * W * 4; x < W; x++, j += 4) if (o[j] + o[j + 1] + o[j + 2] < 384) n++; return n / W; };
  const darkCol = x => { let n = 0; for (let y = 0, j = x * 4; y < H; y++, j += W * 4) if (o[j] + o[j + 1] + o[j + 2] < 384) n++; return n / H; };
  for (let k = 0; k < band; k++) {
    const top = k, bot = H - 1 - k, left = k, right = W - 1 - k;
    // Mətn sətri sətrin çox hissəsini tutmur (<30%); kağız kənarı/masa zolağı isə tutur
    if (k < always || darkRow(top) > 0.3) whiteRow(top);
    if (k < always || darkRow(bot) > 0.3) whiteRow(bot);
    if (k < always || darkCol(left) > 0.3) whiteCol(left);
    if (k < always || darkCol(right) > 0.3) whiteCol(right);
  }
}

// ---------------------------------------------------------------- Mətn sətirlərini düzləşdirmə
// AI-dən (və ya adi düzəltmədən) sonra qalan dalğalı/əyri sətirləri düzəldir.
// Səhifə şaquli zolaqlara bölünür, qonşu zolaqların sətir profilləri müqayisə edilərək
// hər yerdə şaquli sürüşmə tapılır, sonra şəkil bu sürüşmə xəritəsinə görə yenidən yığılır.
export function straightenText(src) {
  const W = src.width, H = src.height;
  const S = Math.min(1, 1000 / Math.max(W, H));
  const w = Math.round(W * S), h = Math.round(H * S);
  const c = makeCanvas(w, h);
  const g = ctx2d(c);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;

  const NS = 24, NG = 6;                       // zolaqlar (eninə) və seqmentlər (uzununa)
  const sw = Math.floor(w / NS);
  if (sw < 6 || h < 200) return { canvas: src, applied: false };

  // Hər zolağın sətir profili (tündlük), yüksək tezlikli hissə saxlanılır
  const prof = [];
  const hr = Math.max(3, Math.round(h / 60));
  for (let i = 0; i < NS; i++) {
    const p = new Float32Array(h);
    for (let y = 0; y < h; y++) {
      let sum = 0;
      for (let x = i * sw; x < (i + 1) * sw; x++) {
        const j = (y * w + x) * 4;
        sum += 255 - (0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]);
      }
      p[y] = sum / sw;
    }
    const lp = boxBlurGray(p, 1, h, hr);
    for (let y = 0; y < h; y++) p[y] -= lp[y];
    prof.push(p);
  }

  // Sətirlər arası məsafə (avtokorrelyasiya) -> qonşu zolaqlar arası maksimal axtarış
  const mid = NS >> 1;
  let period = 0;
  {
    const p = prof[mid];
    let best = 0;
    for (let lag = Math.round(h / 150); lag < h / 8; lag++) {
      let s = 0;
      for (let y = 0; y + lag < h; y++) s += p[y] * p[y + lag];
      if (s > best) { best = s; period = lag; }
    }
  }
  if (!period) return { canvas: src, applied: false };
  const maxStep = Math.max(2, Math.round(period * 0.35));

  // Hər seqmentdə qonşu zolaqlar arası sürüşmə (zəncirvari, mərkəzdən kənarlara)
  const segC = [], shift = [];
  for (let gi = 0; gi < NG; gi++) {
    const y0 = Math.round(gi * h / NG), y1 = Math.round((gi + 1) * h / NG);
    const a = Math.max(0, y0 - (y1 - y0) / 2), b = Math.min(h, y1 + (y1 - y0) / 2);
    segC.push((y0 + y1) / 2);
    const sh = new Float32Array(NS), wt = new Float32Array(NS);
    wt[mid] = 1;
    const step = (from, to) => {
      const P = prof[from], Q = prof[to];
      let bestL = 0, bestV = -Infinity;
      const vals = {};
      let nP = 0, nQ = 0;
      for (let y = a | 0; y < b; y++) { nP += P[y] * P[y]; nQ += Q[y] * Q[y]; }
      // Korrelyasiya: Q-nun (to) profilini P-yə (from) nisbətən sürüşdür
      const base = sh[from];
      for (let lag = -maxStep; lag <= maxStep; lag++) {
        let s = 0;
        for (let y = a | 0; y < b; y++) {
          const yp = Math.round(y + base), yq = Math.round(y + base + lag);
          if (yp < 0 || yp >= h || yq < 0 || yq >= h) continue;
          s += P[yp] * Q[yq];
        }
        vals[lag] = s;
        if (s > bestV) { bestV = s; bestL = lag; }
      }
      // parabola ilə alt-piksel dəqiqlik
      let sub = 0;
      if (bestL > -maxStep && bestL < maxStep) {
        const l = vals[bestL - 1], m = vals[bestL], r = vals[bestL + 1];
        const den = l - 2 * m + r;
        if (den < 0) sub = 0.5 * (l - r) / den;
      }
      const conf = bestV / (Math.sqrt(nP * nQ) || 1);
      if (conf > 0.35) { sh[to] = base + bestL + sub; wt[to] = conf; }
      else { sh[to] = base; wt[to] = 0; }
    };
    for (let i = mid + 1; i < NS; i++) step(i - 1, i);
    for (let i = mid - 1; i >= 0; i--) step(i + 1, i);

    // Hamar əyri: çəkili kvadratik + kub yaxınlaşma (səs-küyü atır)
    const xs = [], ys = [], ws = [];
    for (let i = 0; i < NS; i++) if (wt[i] > 0) { xs.push((i - mid) / NS); ys.push(sh[i]); ws.push(wt[i]); }
    const fit = new Float32Array(NS);
    if (xs.length >= 6) {
      const coef = polyfit(xs, ys, ws, 3);
      for (let i = 0; i < NS; i++) { const x = (i - mid) / NS; fit[i] = coef[0] + coef[1] * x + coef[2] * x * x + coef[3] * x * x * x; }
    }
    shift.push(fit);
  }

  // Ağlabatanlıq: çox kiçikdirsə dəyişmə, çox böyükdürsə (səhv) tətbiq etmə
  let maxAbs = 0;
  for (const f of shift) for (const v of f) maxAbs = Math.max(maxAbs, Math.abs(v));
  // Düz sənəddə (sütunlardakı mətnin hündürlük fərqləri) yalançı əyilmə tapılmasın: yalnız həqiqi əyilmə
  if (maxAbs < Math.max(4, h * 0.012) || maxAbs > h * 0.15) return { canvas: src, applied: false, maxAbs };

  // Tam ölçüdə yenidən yığ: out(x,y) = src(x, y + dy(x,y))
  const sd = ctx2d(src).getImageData(0, 0, W, H).data;
  const out = makeCanvas(W, H);
  const og = ctx2d(out);
  const od = og.createImageData(W, H);
  const o = od.data;
  const k = 1 / S;
  const colPos = new Float32Array(W), colI = new Int32Array(W);
  for (let x = 0; x < W; x++) {
    const fx = Math.min(NS - 1.001, Math.max(0, (x * S) / sw - 0.5));
    colI[x] = fx | 0; colPos[x] = fx - (fx | 0);
  }
  for (let y = 0; y < H; y++) {
    const ys = y * S;
    let gi = 0;
    while (gi < NG - 2 && ys > segC[gi + 1]) gi++;
    const ty = Math.min(1, Math.max(0, (ys - segC[gi]) / (segC[gi + 1] - segC[gi])));
    const A = shift[gi], B = shift[gi + 1];
    for (let x = 0; x < W; x++) {
      const i = colI[x], t = colPos[x];
      const da = A[i] + (A[i + 1] - A[i]) * t, db = B[i] + (B[i + 1] - B[i]) * t;
      let sy = y + (da + (db - da) * ty) * k;
      if (sy < 0) sy = 0; else if (sy > H - 1.001) sy = H - 1.001;
      const y0 = sy | 0, ay = sy - y0;
      const j0 = (y0 * W + x) * 4, j1 = j0 + W * 4, jo = (y * W + x) * 4;
      o[jo] = sd[j0] + (sd[j1] - sd[j0]) * ay;
      o[jo + 1] = sd[j0 + 1] + (sd[j1 + 1] - sd[j0 + 1]) * ay;
      o[jo + 2] = sd[j0 + 2] + (sd[j1 + 2] - sd[j0 + 2]) * ay;
      o[jo + 3] = 255;
    }
  }
  og.putImageData(od, 0, 0);
  return { canvas: out, applied: true, maxAbs };
}

// Çəkili ən kiçik kvadratlar polinomu (dərəcə n)
function polyfit(xs, ys, ws, n) {
  const m = n + 1;
  const A = Array.from({ length: m }, () => new Array(m).fill(0)), b = new Array(m).fill(0);
  for (let k = 0; k < xs.length; k++) {
    const pw = [1];
    for (let i = 1; i <= 2 * n; i++) pw.push(pw[i - 1] * xs[k]);
    for (let i = 0; i < m; i++) {
      b[i] += ws[k] * ys[k] * pw[i];
      for (let j = 0; j < m; j++) A[i][j] += ws[k] * pw[i + j];
    }
  }
  for (let i = 0; i < m; i++) A[i][i] += 1e-6;
  return solve(A, b);
}
