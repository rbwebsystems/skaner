# Modellər

- `uvdoc.onnx` — UVDoc sənəd düzəltmə modeli (əyilmə, bükülmə, perspektiv).
  Mənbə: https://huggingface.co/PaddlePaddle/UVDoc_onnx (`inference.onnx`), lisenziya: Apache-2.0.
  Orijinal iş: Verhoeven, Magne, Sorkine-Hornung, "UVDoc: Neural Grid-based Document Unwarping" (2023).

`vendor/ort/` — ONNX Runtime Web 1.31.1 (Microsoft, MIT lisenziyası), yalnız WASM backend.

`vendor/tesseract/` — mətn tanıma (OCR):
- tesseract.js 7.0.0 (`tesseract.esm.min.js`, `worker.min.js`), Apache-2.0
- tesseract.js-core 7.0.0 (LSTM wasm variantları), Apache-2.0
- `lang/aze.traineddata.gz` — @tesseract.js-data/aze 1.0.0 (4.0.0_best_int), MIT
