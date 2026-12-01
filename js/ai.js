// AI sənəd düzəltmə üçün əsas axın tərəfi (Worker ilə əlaqə)
import { makeCanvas } from './scanner.js';

const MAX_AI = 2400;      // AI-yə veriləcək şəklin maksimum ölçüsü (yaddaş üçün)
let worker = null, seq = 0;
const pending = new Map();

export const aiSupported = typeof WebAssembly === 'object' && typeof Worker !== 'undefined';

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./ai-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data, p = pending.get(m.id);
    if (!p) return;
    if (m.progress !== undefined) { p.onProgress?.(m.progress); return; }
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error)); else p.resolve(m);
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || 'AI xətası'));
    pending.clear();
    worker.terminate();
    worker = null;
  };
  return worker;
}

// Şəkli (sənəd + bir az fon) AI ilə düzəldir. Nəticə: düzəldilmiş sənəd canvas-ı.
export async function aiUnwarp(src, onProgress) {
  const s = Math.min(1, MAX_AI / Math.max(src.width, src.height));
  const c = makeCanvas(src.width * s, src.height * s);
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  const img = g.getImageData(0, 0, c.width, c.height);
  const id = ++seq;
  const r = await new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ id, width: c.width, height: c.height, buffer: img.data.buffer }, [img.data.buffer]);
  });
  const out = makeCanvas(r.width, r.height);
  out.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.buffer), r.width, r.height), 0, 0);
  return out;
}
