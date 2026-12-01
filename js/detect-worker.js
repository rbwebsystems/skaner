// Kamera kadrında sənədi ayrıca axında axtarır ki, interfeys donmasın.
import { detectCore, detectSize } from './scanner.js';

let canvas = null, g = null;
let last = null, misses = 0, n = 0;   // izləmə vəziyyəti

self.onmessage = (e) => {
  const { bitmap, W, H, id, reset } = e.data;
  if (reset) { last = null; misses = 0; }
  try {
    const { w, h } = detectSize(W, H);
    if (!canvas || canvas.width !== w || canvas.height !== h) {
      canvas = new OffscreenCanvas(w, h);
      g = canvas.getContext('2d', { willReadFrequently: true });
    }
    g.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    // Hər 6-cı kadrda tam axtarış (daha yaxşı namizəd varmı?), qalanında sürətli izləmə
    const res = detectCore(g.getImageData(0, 0, w, h).data, w, h, W, H, last, ++n % 6 !== 0);
    if (res.found) { last = res.quad; misses = 0; }
    else if (++misses > 3) last = null;     // sənəd həqiqətən itdi
    self.postMessage({ id, ...res });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
