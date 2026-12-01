// Kamera kadrında sənədi ayrıca axında axtarır ki, interfeys donmasın.
import { detectCore, detectSize } from './scanner.js';

let canvas = null, g = null;

self.onmessage = (e) => {
  const { bitmap, W, H, id } = e.data;
  try {
    const { w, h } = detectSize(W, H);
    if (!canvas || canvas.width !== w || canvas.height !== h) {
      canvas = new OffscreenCanvas(w, h);
      g = canvas.getContext('2d', { willReadFrequently: true });
    }
    g.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const res = detectCore(g.getImageData(0, 0, w, h).data, w, h, W, H);
    self.postMessage({ id, ...res });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
