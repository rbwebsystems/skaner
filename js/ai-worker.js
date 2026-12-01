// AI sənəd düzəltmə (UVDoc) — ayrıca axında işləyir ki, interfeys donmasın.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1;   // GitHub Pages çox axınlı WASM üçün lazım olan başlıqları vermir

const MODEL_URL = new URL('../models/uvdoc.onnx', import.meta.url).href;
let sessionPromise = null;

async function fetchWithProgress(url, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Model yüklənmədi (' + r.status + ')');
  const total = +r.headers.get('content-length') || 0;
  if (!r.body || !total) return new Uint8Array(await r.arrayBuffer());
  // Diqqət: server gzip ilə göndərəndə content-length sıxılmış ölçüdür,
  // gələn (açılmış) məlumat ondan böyük ola bilər — ona görə hissələri yığırıq.
  const reader = r.body.getReader();
  const chunks = [];
  let got = 0, last = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    const pct = Math.min(99, Math.floor(got * 100 / total));
    if (pct !== last) { last = pct; onProgress(pct); }
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return buf;
}

function getSession(id) {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const bytes = await fetchWithProgress(MODEL_URL, pct => self.postMessage({ id, progress: pct }));
      self.postMessage({ id, progress: 'init' });
      return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    })();
    sessionPromise.catch(() => { sessionPromise = null; });
  }
  return sessionPromise;
}

self.onmessage = async (e) => {
  const { id, width, height, buffer } = e.data;
  try {
    const session = await getSession(id);
    self.postMessage({ id, progress: 'run' });
    const d = new Uint8ClampedArray(buffer);
    const N = width * height;
    const f = new Float32Array(3 * N);
    for (let i = 0, j = 0; i < N; i++, j += 4) {
      f[i] = d[j] / 255; f[N + i] = d[j + 1] / 255; f[2 * N + i] = d[j + 2] / 255;
    }
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', f, [1, 3, height, width]) });
    const o = out[session.outputNames[0]];
    const [, , H, W] = o.dims;
    const M = W * H, od = o.data;
    const rgba = new Uint8ClampedArray(M * 4);
    for (let i = 0, j = 0; i < M; i++, j += 4) {
      rgba[j] = od[i] * 255; rgba[j + 1] = od[M + i] * 255; rgba[j + 2] = od[2 * M + i] * 255; rgba[j + 3] = 255;
    }
    self.postMessage({ id, done: true, width: W, height: H, buffer: rgba.buffer }, [rgba.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
