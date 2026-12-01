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

// Ən böyük bəzi işıqlı (kağız) sahəni tapır və onun 4 küncünü qaytarır.
// Nəticə: { quad: [tl,tr,br,bl], found: boolean } — koordinatlar mənbə ölçüsündə.
export const DETECT_SIZE = 320;

export function detectSize(W, H) {
  const S = DETECT_SIZE / Math.max(W, H);
  return { w: Math.max(8, Math.round(W * S)), h: Math.max(8, Math.round(H * S)) };
}

export function detectDocument(src) {
  const W = src.videoWidth || src.width, H = src.videoHeight || src.height;
  const { w, h } = detectSize(W, H);
  const c = makeCanvas(w, h);
  const g = ctx2d(c);
  g.drawImage(src, 0, 0, w, h);
  return detectCore(g.getImageData(0, 0, w, h).data, w, h, W, H);
}

// DOM-suz əsas alqoritm (Web Worker-də də işləyir).
// d: w×h RGBA kiçildilmiş şəkil, W×H: əsl ölçü
export function detectCore(d, w, h, W, H) {
  const S = w / W;
  const N = w * h;

  // Kağız adətən həm parlaq, həm də az rəngli olur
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

  const mask = new Uint8Array(N);
  for (let i = 0; i < N; i++) mask[i] = g8[i] > thr ? 1 : 0;

  // Nazik körpüləri qırmaq üçün eroziya (3x3)
  const er = new Uint8Array(N);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    er[i] = mask[i] & mask[i - 1] & mask[i + 1] & mask[i - w] & mask[i + w];
  }

  // Ən böyük əlaqəli komponent
  const label = new Int32Array(N);
  const stack = new Int32Array(N);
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

  const fallback = { quad: defaultQuad(W, H), found: false };
  if (!bestLabel || bestSize < N * 0.08) return fallback;

  // Künclər: müxtəlif istiqamətlərdə ən uzaq nöqtələr
  let tl, tr, br, blc;
  let mTL = Infinity, mTR = -Infinity, mBR = -Infinity, mBL = Infinity;
  for (let i = 0; i < N; i++) {
    if (label[i] !== bestLabel) continue;
    const x = i % w, y = (i / w) | 0;
    const s = x + y, df = x - y;
    if (s < mTL) { mTL = s; tl = { x, y }; }
    if (s > mBR) { mBR = s; br = { x, y }; }
    if (df > mTR) { mTR = df; tr = { x, y }; }
    if (df < mBL) { mBL = df; blc = { x, y }; }
  }
  // Eroziya ilə itirilən 1 pikseli geri qaytar və mənbə ölçüsünə keçir
  const k = 1 / S;
  const q = [
    { x: (tl.x - 0.5) * k, y: (tl.y - 0.5) * k },
    { x: (tr.x + 1.5) * k, y: (tr.y - 0.5) * k },
    { x: (br.x + 1.5) * k, y: (br.y + 1.5) * k },
    { x: (blc.x - 0.5) * k, y: (blc.y + 1.5) * k },
  ].map(p => ({ x: Math.min(W, Math.max(0, p.x)), y: Math.min(H, Math.max(0, p.y)) }));

  const area = quadArea(q);
  if (!isConvex(q) || area < W * H * 0.1 || area > W * H * 0.985) return fallback;
  return { quad: q, found: true };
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

export function warp(src, quad) {
  const [tl, tr, br, bl] = quad;
  let W = Math.max(dist(tl, tr), dist(bl, br));
  let H = Math.max(dist(tl, bl), dist(tr, br));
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

// Kağızın işıqlanmasını (fonu) qiymətləndirir: mətni silir, yalnız kölgə/ləkə qalır.
function estimateBackground(src) {
  const W = src.width, H = src.height;
  const S = 200 / Math.max(W, H);
  const w = Math.max(4, Math.round(W * S)), h = Math.max(4, Math.round(H * S));
  const small = makeCanvas(w, h);
  const sg = ctx2d(small);
  sg.imageSmoothingQuality = 'high';
  sg.drawImage(src, 0, 0, w, h);
  const id = sg.getImageData(0, 0, w, h);
  const d = id.data;
  for (let ch = 0; ch < 3; ch++) {
    const a = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) a[i] = d[i * 4 + ch];
    // Closing: dilation mətni silir, erosion isə ləkə/kölgə kənarlarını geri qaytarır
    let m = rankFilter(a, w, h, 3, Math.max);
    m = rankFilter(m, w, h, 3, Math.min);
    m = boxBlurGray(m, w, h, 1);         // yüngül hamarlama
    for (let i = 0; i < w * h; i++) d[i * 4 + ch] = m[i];
  }
  sg.putImageData(id, 0, 0);
  const big = makeCanvas(W, H);
  const bg = ctx2d(big);
  bg.imageSmoothingEnabled = true;
  bg.imageSmoothingQuality = 'high';
  bg.drawImage(small, 0, 0, W, H);
  return bg.getImageData(0, 0, W, H).data;
}

const clamp = v => (v < 0 ? 0 : v > 255 ? 255 : v);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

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
  auto: { color: true, sat: 1.3, gamma: 1.32, sharp: 0.9, white: [200, 238], inkCap: 105 },
  text: { color: false, gamma: 1.6, sharp: 1.2, white: [185, 225], inkCap: 135 },
  gray: { color: false, gamma: 1.15, sharp: 0.8, white: [215, 245], inkCap: 90 },
  bw: { color: false, gamma: 1.4, sharp: 1.0, white: [185, 225], inkCap: 135, bw: true },
};

export function enhance(src, mode = 'auto') {
  const W = src.width, H = src.height;
  const out = makeCanvas(W, H);
  const og = ctx2d(out);
  if (mode === 'original') { og.drawImage(src, 0, 0); return out; }
  const P = PRESETS[mode] || PRESETS.auto;

  const sd = ctx2d(src).getImageData(0, 0, W, H).data;
  const bg = estimateBackground(src);
  const N = W * H;

  // 1) İşıqlanmanı bərabərləşdir: hər piksel / kağızın yerli rəngi -> kölgə və ləkə yox olur
  const Y = new Float32Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 4) {
    const r = sd[j] / Math.max(bg[j], 24), g = sd[j + 1] / Math.max(bg[j + 1], 24), b = sd[j + 2] / Math.max(bg[j + 2], 24);
    Y[i] = (0.299 * r + 0.587 * g + 0.114 * b) * 255;
  }

  // 2) Avtomatik səviyyələr: ən tünd mürəkkəb -> qara, kağız -> ağ
  const lo = Math.min(percentile(Y, 0.004), P.inkCap);
  const hi = Math.max(lo + 60, Math.min(250, percentile(Y, 0.6)) - 6);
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
  og.putImageData(od, 0, 0);
  return out;
}
