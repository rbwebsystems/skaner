// Mətn tanıma (OCR) — Tesseract, Azərbaycan dili, telefonda oflayn.
// İlk istifadədə ~6 MB (mühərrik + dil modeli) yüklənir, sonra keşdən işləyir.

let workerPromise = null;
let progressCb = null;

const base = new URL('../vendor/tesseract/', import.meta.url).href.replace(/\/$/, '');

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { default: Tesseract } = await import('../vendor/tesseract/tesseract.esm.min.js');
      return Tesseract.createWorker('aze', 1 /* LSTM */, {
        workerPath: base + '/worker.min.js',
        corePath: base,
        langPath: base + '/lang',
        gzip: true,
        workerBlobURL: false,
        logger: m => progressCb?.(m),
      });
    })();
    workerPromise.catch(() => { workerPromise = null; });
  }
  return workerPromise;
}

// canvas -> { text, confidence }
export async function recognize(canvas, onProgress) {
  progressCb = onProgress;
  try {
    const worker = await getWorker();
    const { data } = await worker.recognize(canvas);
    return { text: (data.text || '').replace(/\n{3,}/g, '\n\n').trim(), confidence: data.confidence };
  } finally {
    progressCb = null;
  }
}
