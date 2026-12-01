import {
  loadToCanvas, canvasFromSource, detectDocument, detectCore, detectSize, defaultQuad, warp, enhance,
  rotateCanvas, canvasToBlob, makeCanvas, MODES, straightenText,
} from './scanner.js';
import { buildPdf } from './pdf.js';
import { store } from './store.js';
import { aiUnwarp, aiSupported } from './ai.js';

const $ = id => document.getElementById(id);
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 16)));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

// ======================================================= Ümumi vəziyyət
let pages = [];               // { id, order, warped: Blob, processed: Blob, mode, w, h }
const thumbs = new Map();     // id -> objectURL
let current = 'home';
let ignorePop = false;

function toast(msg, ms = 2400) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), ms);
}

function busy(on, text = '') {
  $('busy').classList.toggle('on', on);
  $('busyText').textContent = on ? text : '';
}

function show(view) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === view));
  current = view;
  if (view !== 'home' && !history.state?.inner) history.pushState({ inner: 1 }, '');
  if (view === 'home' && history.state?.inner) { ignorePop = true; history.back(); }
}

// Android "geri" düyməsi
window.addEventListener('popstate', () => {
  if (ignorePop) { ignorePop = false; return; }
  if ($('sheet').classList.contains('open')) { closeSheet(); return; }
  if (current === 'camera') closeCamera();
  else if (current === 'crop') cancelCrop();
  else if (current === 'filter') filterBack();
});

// ======================================================= Səhifələr
async function loadPages() {
  try {
    pages = (await store.all()).sort((a, b) => a.order - b.order);
  } catch (e) {
    console.warn(e);
    pages = [];
  }
  renderPages();
}

function renderPages() {
  const box = $('pages');
  box.innerHTML = '';
  const alive = new Set();
  pages.forEach((p, i) => {
    alive.add(p.id);
    if (!thumbs.has(p.id)) thumbs.set(p.id, URL.createObjectURL(p.processed));
    const el = document.createElement('button');
    el.className = 'page';
    el.innerHTML = `<img alt="" src="${thumbs.get(p.id)}"><span class="num">${i + 1}</span>`;
    el.onclick = () => editPage(p);
    box.appendChild(el);
  });
  for (const [id, url] of thumbs) if (!alive.has(id)) { URL.revokeObjectURL(url); thumbs.delete(id); }
  $('empty').style.display = pages.length ? 'none' : '';
  $('btnPdf').disabled = !pages.length;
  $('btnClear').hidden = !pages.length;
  $('camCount').textContent = pages.length;
}

function setThumb(p) {
  if (thumbs.has(p.id)) URL.revokeObjectURL(thumbs.get(p.id));
  thumbs.set(p.id, URL.createObjectURL(p.processed));
}

$('btnClear').onclick = async () => {
  if (!confirm(`Bütün ${pages.length} səhifə silinsin?`)) return;
  await store.clear();
  pages = [];
  renderPages();
};

// ======================================================= Kamera
let stream = null, track = null, detectTimer = null, smoothQuad = null, torchOn = false;
const video = $('video'), overlay = $('overlay');

$('btnCamera').onclick = () => openCamera();

async function openCamera() {
  // Bu cihazda brauzer kamerası aşağı keyfiyyətlidirsə — birbaşa telefonun öz kamerası (tam keyfiyyət)
  if (localStorage.getItem('camMode') === 'native') { $('nativeCam').click(); return; }
  if (!navigator.mediaDevices?.getUserMedia) {
    // Təhlükəsiz bağlantı (HTTPS) yoxdursa — sistem kamerası
    $('nativeCam').click();
    return;
  }
  show('camera');
  renderPages();
  const ok = await startStream();
  if (!ok) {
    show('home');
    toast('Kameraya icazə verilmədi. Sistem kamerasından istifadə edin.');
    $('nativeCam').click();
  }
}

async function startStream() {
  stopStream();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 4096 }, height: { ideal: 3072 } },
    });
  } catch (e) {
    console.warn(e);
    return false;
  }
  track = stream.getVideoTracks()[0];
  video.srcObject = stream;
  try { await video.play(); } catch {}
  const caps = track.getCapabilities?.() || {};
  $('camTorch').hidden = !caps.torch;
  torchOn = false;
  $('camTorch').classList.remove('on');
  // Fokus rejimi: davamlı
  if (caps.focusMode?.includes?.('continuous')) {
    track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  }
  await maximizeResolution();
  startDetect();
  return true;
}

// Kameranın verə biləcəyi ən yüksək keyfiyyəti tap və çəkiliş üsulunu seç:
//   photo  — ImageCapture ilə tam keyfiyyətli foto (Android Chrome)
//   video  — yüksək ölçülü video kadrı (≥ 4.5 MP)
//   native — brauzer kamerası zəifdir: telefonun öz kamerası açılır
let camInfo = null;
async function maximizeResolution() {
  const caps = track.getCapabilities?.() || {};
  if (caps.width?.max && caps.height?.max) {
    try { await track.applyConstraints({ width: { ideal: caps.width.max }, height: { ideal: caps.height.max } }); } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  const st = track.getSettings?.() || {};
  const vw = st.width || video.videoWidth, vh = st.height || video.videoHeight;
  const videoMP = vw * vh / 1e6;
  let ic = null, photoMP = 0;
  if ('ImageCapture' in window) {
    try {
      ic = new ImageCapture(track);
      const pc = await ic.getPhotoCapabilities();
      photoMP = (pc.imageWidth?.max || 0) * (pc.imageHeight?.max || 0) / 1e6;
    } catch { ic = null; }
  }
  let mode = 'video';
  if (ic && photoMP > videoMP * 1.3) mode = 'photo';
  else if (videoMP < 4.5) mode = 'native';
  camInfo = { mode, videoMP, photoMP, ic };
  const mp = (mode === 'photo' ? photoMP : videoMP).toFixed(1);
  if (mode === 'native') {
    $('camHint').textContent = 'Çəkəndə telefonun öz kamerası açılacaq (HD)';
  } else toast(`Kamera keyfiyyəti: ${mp} MP`, 1600);
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

function stopStream() {
  stopDetect();
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; track = null;
  video.srcObject = null;
}

function closeCamera() {
  stopStream();
  show('home');
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && current === 'camera' &&
      (!track || track.readyState === 'ended')) startStream();
});

function videoRect() {
  const stage = video.parentElement.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const s = Math.min(stage.width / vw, stage.height / vh);
  const w = vw * s, h = vh * s;
  return { x: (stage.width - w) / 2, y: (stage.height - h) / 2, w, h, s };
}

// ---- Canlı aşkarlama: ağır iş Web Worker-də, çərçivə isə requestAnimationFrame ilə hamar çəkilir
let detector = null;          // Worker | false (dəstəklənmir)
let detectBusy = false, detectStarted = 0, lastMainDetect = 0, lastFound = 0;
let targetQuad = null, drawnQuad = null, drawAlpha = 0, rafId = 0, needReset = true, pendingQuad = null;

function getDetector() {
  if (detector !== null) return detector;
  try {
    if (typeof OffscreenCanvas === 'undefined' || !window.createImageBitmap) throw new Error('no offscreen');
    detector = new Worker('js/detect-worker.js', { type: 'module' });
    detector.onmessage = e => onDetect(e.data);
    detector.onerror = () => { detector.terminate(); detector = false; detectBusy = false; };
  } catch { detector = false; }
  return detector;
}

async function detectTick() {
  if (current !== 'camera' || video.readyState < 2) return;
  const now = performance.now();
  if (detectBusy && now - detectStarted < 2000) return;
  const W = video.videoWidth, H = video.videoHeight;
  if (!W || !H) return;
  const wk = getDetector();
  detectBusy = true;
  detectStarted = now;
  if (wk) {
    try {
      const { w, h } = detectSize(W, H);
      let bmp;
      try { bmp = await createImageBitmap(video, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' }); }
      catch { bmp = await createImageBitmap(video); }
      wk.postMessage({ bitmap: bmp, W, H, reset: needReset }, [bmp]);
      needReset = false;
      return;
    } catch (e) {
      console.warn('worker detect:', e);
      detector = false;
    }
  }
  // Ehtiyat yol: əsas axında, amma seyrək
  if (now - lastMainDetect < 400) { detectBusy = false; return; }
  lastMainDetect = now;
  { const W2 = video.videoWidth, H2 = video.videoHeight; const sz = detectSize(W2, H2);
    const c = makeCanvas(sz.w, sz.h), cg = c.getContext('2d', { willReadFrequently: true }); cg.drawImage(video, 0, 0, sz.w, sz.h);
    onDetect(detectCore(cg.getImageData(0, 0, sz.w, sz.h).data, sz.w, sz.h, W2, H2, targetQuad, true)); }
}

function onDetect(r) {
  detectBusy = false;
  if (current !== 'camera') return;
  if (r.error) { detector = false; return; }
  const hint = $('camHint');
  const now = performance.now();
  if (camInfo?.mode === 'native') { if (r.found) { lastFound = now; targetQuad = r.quad; } return; }
  if (r.found) {
    lastFound = now;
    // Ölü zona + hamarlama: kiçik dəyişikliklərdə çərçivə yerində qalsın, böyük hərəkətdə dərhal getsin
    // Yeni mövqe yalnız iki ardıcıl kadr onu təsdiqləyəndə qəbul olunur (təsadüfi sıçrayışlar atılır)
    const size = Math.max(video.videoWidth, video.videoHeight) || 1;
    const diff = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));
    if (!targetQuad) { targetQuad = r.quad; pendingQuad = null; }
    else if (diff(r.quad, targetQuad) < size * 0.01) { pendingQuad = null; /* titrəmə — yerində saxla */ }
    else if (r.tracked) { targetQuad = r.quad; pendingQuad = null; }   // izlənən nəticə sabitdir — dərhal qəbul et
    else if (pendingQuad && diff(r.quad, pendingQuad) < size * 0.015) {
      // təsdiqləndi: iki nəticənin ortasına keç
      targetQuad = r.quad.map((p, i) => ({ x: (p.x + pendingQuad[i].x) / 2, y: (p.y + pendingQuad[i].y) / 2 }));
      pendingQuad = null;
    } else pendingQuad = r.quad;
    hint.textContent = 'Sənəd tapıldı — çəkin';
    hint.classList.add('ok');
  } else if (now - lastFound > 700) {   // qısa itkilərdə yanıb-sönməsin
    targetQuad = null;
    hint.textContent = 'Sənədi kadra yerləşdirin';
    hint.classList.remove('ok');
  }
}

function drawOverlay() {
  rafId = requestAnimationFrame(drawOverlay);
  const r = videoRect();
  if (!r) return;
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(r.w * dpr), ch = Math.round(r.h * dpr);
  if (overlay.width !== cw || overlay.height !== ch) {
    overlay.width = cw; overlay.height = ch;
    Object.assign(overlay.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
  }
  if (targetQuad) {
    drawnQuad = drawnQuad
      ? drawnQuad.map((p, i) => ({ x: p.x + (targetQuad[i].x - p.x) * 0.45, y: p.y + (targetQuad[i].y - p.y) * 0.45 }))
      : targetQuad.map(p => ({ ...p }));
    drawAlpha = Math.min(1, drawAlpha + 0.15);
  } else {
    drawAlpha = Math.max(0, drawAlpha - 0.1);
    if (!drawAlpha) drawnQuad = null;
  }
  const g = overlay.getContext('2d');
  g.clearRect(0, 0, cw, ch);
  if (!drawnQuad || !drawAlpha) return;
  const k = r.s * dpr;
  g.globalAlpha = drawAlpha;
  g.beginPath();
  drawnQuad.forEach((p, i) => (i ? g.lineTo(p.x * k, p.y * k) : g.moveTo(p.x * k, p.y * k)));
  g.closePath();
  g.fillStyle = 'rgba(20,184,166,.2)';
  g.fill();
  g.lineWidth = 3 * dpr;
  g.lineJoin = 'round';
  g.strokeStyle = '#14b8a6';
  g.stroke();
  g.globalAlpha = 1;
}

function startDetect() {
  stopDetect();
  targetQuad = drawnQuad = pendingQuad = null;
  drawAlpha = 0;
  detectBusy = false;
  needReset = true;
  detectTimer = setInterval(detectTick, 40);   // fasiləsiz: əvvəlki bitən kimi növbəti
  rafId = requestAnimationFrame(drawOverlay);
}

function stopDetect() {
  clearInterval(detectTimer);
  detectTimer = null;
  cancelAnimationFrame(rafId);
  overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
}

$('camClose').onclick = closeCamera;
$('camDone').onclick = closeCamera;
$('camHd').onclick = () => { stopStream(); show('home'); $('nativeCam').click(); };
$('camGallery').onclick = () => { stopStream(); show('home'); $('fileInput').click(); };

$('camTorch').onclick = async () => {
  if (!track) return;
  torchOn = !torchOn;
  try {
    await track.applyConstraints({ advanced: [{ torch: torchOn }] });
    $('camTorch').classList.toggle('on', torchOn);
  } catch { torchOn = false; }
};


$('camShot').onclick = async () => {
  if (!track || video.readyState < 2) return;
  // Brauzer kamerası zəifdir: telefonun öz kamerasını aç (düymə basılışı daxilində olmalıdır)
  if (camInfo?.mode === 'native') {
    localStorage.setItem('camMode', 'native');
    stopStream();
    show('home');
    $('nativeCam').click();
    toast('Bundan sonra kamera düyməsi telefonun öz kamerasını açacaq (tam keyfiyyət)', 3500);
    return;
  }
  const stage = video.parentElement;
  stage.classList.remove('flash'); void stage.offsetWidth; stage.classList.add('flash');
  navigator.vibrate?.(30);

  // Kəsmə ekranı dərhal video kadrı ilə açılır (ilişmə olmasın)
  const vw = video.videoWidth, vh = video.videoHeight;
  const canvas = canvasFromSource(video);
  const k = canvas.width / vw;
  const prior = targetQuad ? targetQuad.map(p => ({ x: p.x * k, y: p.y * k })) : null;
  stopDetect();
  openCrop(canvas, true, prior);

  // Tam keyfiyyətli foto arxa planda gəlir və kadrı əvəz edir
  if (camInfo?.mode === 'photo') {
    const sess = crop;
    sess.hd = (async () => {
      const blob = await withTimeout(camInfo.ic.takePhoto(), 6000);
      let c = await loadToCanvas(blob, 4000);
      if ((vh > vw) !== (c.height > c.width)) c = rotateCanvas(c, 1);   // bəzi cihazlarda istiqamət fərqli olur
      if (crop !== sess || sess.rotated) return;
      const sameAspect = Math.abs(c.width / c.height - sess.src.width / sess.src.height) < 0.02;
      if (sameAspect) {
        const kk = c.width / sess.src.width;
        sess.quad = sess.quad.map(p => ({ x: p.x * kk, y: p.y * kk }));
      } else {
        const r = detectDocument(c, true);
        sess.quad = r.quad; sess.found = r.found;
      }
      sess.src = c;
      if (current === 'crop') layoutCrop();
    })().catch(e => console.warn('takePhoto:', e));
  }
};

// ======================================================= Qalereya / sistem kamerası
$('btnGallery').onclick = () => $('fileInput').click();

$('nativeCam').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  busy(true);
  try { openCrop(await loadToCanvas(f), false); }
  catch { toast('Şəkil açılmadı'); }
  finally { busy(false); }
};

$('fileInput').onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  if (files.length === 1) {
    busy(true);
    try { openCrop(await loadToCanvas(files[0]), false); }
    catch { toast('Şəkil açılmadı'); }
    finally { busy(false); }
    return;
  }
  // Çox şəkil: avtomatik emal
  busy(true);
  let n = 0;
  for (const f of files) {
    try {
      await nextFrame();
      const src = await loadToCanvas(f);
      let w = warp(src, detectDocument(src, true).quad);
      const st = straightenText(w); if (st.applied) w = st.canvas;
      await savePage(null, w, enhance(w, 'auto'), 'auto');
      n++;
    } catch (err) { console.warn(err); }
  }
  busy(false);
  renderPages();
  toast(`${n} səhifə əlavə olundu. Düzəltmək üçün səhifəyə toxunun.`);
};

// ======================================================= Kəsmə
let crop = null; // { src, quad, fromCamera, scale }
const cropCanvas = $('cropCanvas'), cropSvg = $('cropSvg'), loupe = $('loupe');

function openCrop(src, fromCamera, prior = null) {
  const r = detectDocument(src, true);
  crop = { src, quad: r.found || !prior ? r.quad : prior, found: r.found || !!prior, fromCamera, scale: 1 };
  show('crop');
  requestAnimationFrame(layoutCrop);
}

function layoutCrop() {
  if (!crop) return;
  const stage = $('cropStage').getBoundingClientRect();
  const pad = 44;
  const s = Math.min((stage.width - pad) / crop.src.width, (stage.height - pad) / crop.src.height);
  crop.scale = s;
  const dw = crop.src.width * s, dh = crop.src.height * s;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cropCanvas.width = Math.round(dw * dpr);
  cropCanvas.height = Math.round(dh * dpr);
  cropCanvas.style.width = dw + 'px';
  cropCanvas.style.height = dh + 'px';
  const g = cropCanvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(crop.src, 0, 0, cropCanvas.width, cropCanvas.height);
  cropSvg.setAttribute('viewBox', `0 0 ${dw} ${dh}`);
  renderQuad();
}

function renderQuad() {
  const s = crop.scale;
  const pts = crop.quad.map(p => `${p.x * s},${p.y * s}`).join(' ');
  cropSvg.innerHTML = `<polygon points="${pts}"/>` +
    crop.quad.map(p => `<circle class="handle" cx="${p.x * s}" cy="${p.y * s}" r="13"/>`).join('');
}

window.addEventListener('resize', () => { if (current === 'crop') layoutCrop(); });

let drag = null;
$('cropStage').addEventListener('pointerdown', (e) => {
  if (!crop) return;
  const r = cropCanvas.getBoundingClientRect();
  const px = e.clientX - r.left, py = e.clientY - r.top;
  let best = -1, bd = 1e9;
  crop.quad.forEach((p, i) => {
    const d = Math.hypot(p.x * crop.scale - px, p.y * crop.scale - py);
    if (d < bd) { bd = d; best = i; }
  });
  if (bd > 70) return;
  const p = crop.quad[best];
  drag = { i: best, dx: p.x * crop.scale - px, dy: p.y * crop.scale - py, id: e.pointerId };
  $('cropStage').setPointerCapture(e.pointerId);
  moveCorner(e);
});

$('cropStage').addEventListener('pointermove', (e) => {
  if (drag && e.pointerId === drag.id) moveCorner(e);
});

const endDrag = (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  drag = null;
  loupe.style.display = 'none';
};
$('cropStage').addEventListener('pointerup', endDrag);
$('cropStage').addEventListener('pointercancel', endDrag);

function moveCorner(e) {
  const r = cropCanvas.getBoundingClientRect();
  const s = crop.scale;
  let x = (e.clientX - r.left + drag.dx) / s;
  let y = (e.clientY - r.top + drag.dy) / s;
  x = Math.max(0, Math.min(crop.src.width, x));
  y = Math.max(0, Math.min(crop.src.height, y));
  crop.quad[drag.i] = { x, y };
  renderQuad();
  drawLoupe(x, y, r);
}

function drawLoupe(x, y, r) {
  const stage = $('cropStage').getBoundingClientRect();
  const size = 110, zoom = 2.2;
  const srcSize = size / (crop.scale * zoom);
  const g = loupe.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, loupe.width, loupe.height);
  g.drawImage(crop.src, x - srcSize / 2, y - srcSize / 2, srcSize, srcSize, 0, 0, loupe.width, loupe.height);
  const c = loupe.width / 2;
  g.strokeStyle = '#14b8a6'; g.lineWidth = 3;
  g.beginPath(); g.moveTo(c - 18, c); g.lineTo(c + 18, c); g.moveTo(c, c - 18); g.lineTo(c, c + 18); g.stroke();
  // Barmağın üstündə göstər
  let lx = r.left - stage.left + x * crop.scale - size / 2;
  let ly = r.top - stage.top + y * crop.scale - size - 50;
  if (ly < 4) ly = r.top - stage.top + y * crop.scale + 50;
  lx = Math.max(4, Math.min(stage.width - size - 4, lx));
  loupe.style.left = lx + 'px';
  loupe.style.top = ly + 'px';
  loupe.style.display = 'block';
}

$('cropRotate').onclick = () => {
  crop.rotated = true;
  const H = crop.src.height;
  crop.src = rotateCanvas(crop.src, 1);
  const q = crop.quad.map(p => ({ x: H - p.y, y: p.x }));
  crop.quad = [q[3], q[0], q[1], q[2]];
  layoutCrop();
};
$('cropAuto').onclick = () => {
  const r = detectDocument(crop.src, true);
  crop.quad = r.quad;
  if (!r.found) toast('Sənəd avtomatik tapılmadı — küncləri əl ilə çəkin');
  renderQuad();
};
$('cropFull').onclick = () => { crop.quad = defaultQuad(crop.src.width, crop.src.height, 0); renderQuad(); };

function cancelCrop() {
  const fromCam = crop?.fromCamera;
  crop = null;
  if (fromCam && stream && camInfo?.mode !== 'photo') { show('camera'); startDetect(); }
  else if (fromCam && camInfo?.mode === 'photo') openCamera();   // takePhoto-dan sonra axını təzələ
  else { stopStream(); show('home'); }
}
$('cropCancel').onclick = cancelCrop;

// ---- AI rejimi (UVDoc): əyilmiş/bükülmüş səhifəni düzəldir
// Defolt sönülüdür: yalnız əyilmiş səhifələr (kitab, qatlanmış kağız) üçün lazımdır
let aiOn = aiSupported && localStorage.getItem('ai') === '1';
function renderAiBtn() {
  $('cropAi').classList.toggle('on', aiOn);
  $('cropAi').hidden = !aiSupported;
}
$('cropAi').onclick = () => {
  aiOn = !aiOn;
  localStorage.setItem('ai', aiOn ? '1' : '0');
  renderAiBtn();
  toast(aiOn ? 'AI düzəltmə açıqdır' : 'AI düzəltmə bağlıdır', 1400);
};
renderAiBtn();

// Seçilmiş sahəni bir az fonla birlikdə kəs (AI kənarları özü dəqiqləşdirir)
function cropAround(src, quad, margin = 0.05) {
  const xs = quad.map(p => p.x), ys = quad.map(p => p.y);
  const mx = (Math.max(...xs) - Math.min(...xs)) * margin, my = (Math.max(...ys) - Math.min(...ys)) * margin;
  const x0 = Math.max(0, Math.floor(Math.min(...xs) - mx)), y0 = Math.max(0, Math.floor(Math.min(...ys) - my));
  const x1 = Math.min(src.width, Math.ceil(Math.max(...xs) + mx)), y1 = Math.min(src.height, Math.ceil(Math.max(...ys) + my));
  const c = makeCanvas(x1 - x0, y1 - y0);
  c.getContext('2d').drawImage(src, x0, y0, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

// AI nəticəsini sənədin həqiqi nisbətinə gətir (künclərdən hesablanır)
function fitAspect(c, quad) {
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const qw = Math.max(d(quad[0], quad[1]), d(quad[3], quad[2]));
  const qh = Math.max(d(quad[0], quad[3]), d(quad[1], quad[2]));
  const long = Math.min(2400, Math.max(c.width, c.height));
  const w = qw >= qh ? long : Math.round(long * qw / qh);
  const h = qw >= qh ? Math.round(long * qh / qw) : long;
  const out = makeCanvas(w, h);
  const g = out.getContext('2d');
  g.imageSmoothingQuality = 'high';
  // Kənarlardan 1% kəs: AI nəticəsində bəzən nazik fon zolağı qalır
  const tx = c.width * 0.01, ty = c.height * 0.01;
  g.drawImage(c, tx, ty, c.width - 2 * tx, c.height - 2 * ty, 0, 0, w, h);
  return out;
}

async function runAi(src, quad, found) {
  const input = found ? cropAround(src, quad) : src;
  const out = await aiUnwarp(input, p => {
    if (typeof p === 'number') busy(true, `AI modeli yüklənir… ${p}% (yalnız ilk dəfə)`);
    else if (p === 'init') busy(true, 'AI hazırlanır…');
    else busy(true, 'AI sənədi düzəldir…');
  });
  return found ? fitAspect(out, quad) : out;
}

$('cropNext').onclick = async () => {
  if (crop.hd) { busy(true, 'HD foto hazırlanır…'); await crop.hd; }
  busy(true, aiOn ? 'AI sənədi düzəldir…' : '');
  await nextFrame();
  try {
    let w = null;
    if (aiOn) {
      try { w = await runAi(crop.src, crop.quad, crop.found); }
      catch (e) { console.warn('AI:', e); toast('AI alınmadı — adi rejim istifadə olundu'); }
    }
    if (!w) w = warp(crop.src, crop.quad);
    // Qalan əyri/dalğalı sətirləri düzləşdir
    busy(true, 'Sətirlər düzləşdirilir…');
    await nextFrame();
    try { const st = straightenText(w); if (st.applied) w = st.canvas; } catch (e) { console.warn('straighten:', e); }
    busy(true);
    await openFilter({ isNew: true, warped: w, mode: 'auto' });
  } finally { busy(false); }
};

// ======================================================= Filtr / redaktə
let filt = null; // { isNew, page, warped, mode, cache, url }
const preview = $('preview');

async function openFilter({ isNew, warped, mode, page = null }) {
  filt = { isNew, page, warped, mode, cache: new Map(), url: null };
  $('filter').classList.toggle('is-new', isNew);
  $('filterTitle').textContent = isNew ? 'Təmizləmə' : `Səhifə ${pages.indexOf(page) + 1}`;
  show('filter');
  await applyMode(mode);
}

function renderModes() {
  const box = $('modes');
  box.innerHTML = '';
  MODES.forEach(m => {
    const b = document.createElement('button');
    b.textContent = m.name;
    b.classList.toggle('on', m.id === filt.mode);
    b.onclick = () => applyMode(m.id);
    box.appendChild(b);
  });
}

async function applyMode(mode) {
  filt.mode = mode;
  renderModes();
  let c = filt.cache.get(mode);
  if (!c) {
    busy(true);
    await nextFrame();
    try { c = enhance(filt.warped, mode); filt.cache.set(mode, c); }
    finally { busy(false); }
  }
  const blob = await canvasToBlob(c, 'image/jpeg', 0.85);
  if (filt.url) URL.revokeObjectURL(filt.url);
  filt.url = URL.createObjectURL(blob);
  preview.src = filt.url;
}

function closeFilter() {
  if (filt?.url) URL.revokeObjectURL(filt.url);
  filt = null;
  preview.removeAttribute('src');
}

function filterBack() {
  if (filt?.isNew && crop) { closeFilter(); show('crop'); requestAnimationFrame(layoutCrop); return; }
  closeFilter();
  show('home');
}
$('filterBack').onclick = filterBack;

$('fRotate').onclick = async () => {
  filt.warped = rotateCanvas(filt.warped, 1);
  const old = filt.cache;
  filt.cache = new Map();
  for (const [k, v] of old) filt.cache.set(k, rotateCanvas(v, 1));
  await applyMode(filt.mode);
};

async function savePage(page, warpedCanvas, processedCanvas, mode) {
  const [warped, processed] = await Promise.all([
    canvasToBlob(warpedCanvas, 'image/jpeg', 0.92),
    canvasToBlob(processedCanvas, 'image/jpeg', 0.93),
  ]);
  const p = page || { id: uid(), order: Date.now() + Math.random() };
  Object.assign(p, { warped, processed, mode, w: processedCanvas.width, h: processedCanvas.height });
  await store.put(p);
  if (!page) pages.push(p);
  setThumb(p);
  return p;
}

async function saveFilter(thenCamera) {
  busy(true);
  try {
    await savePage(filt.page, filt.warped, filt.cache.get(filt.mode), filt.mode);
  } catch (e) {
    console.error(e);
    toast('Saxlanmadı: ' + e.message);
    return;
  } finally { busy(false); }
  const wasNew = filt.isNew;
  closeFilter();
  crop = null;
  renderPages();
  if (thenCamera) {
    if (stream && track?.readyState === 'live' && camInfo?.mode !== 'photo') { show('camera'); startDetect(); }
    else openCamera();
  } else {
    stopStream();
    show('home');
    if (wasNew) toast('Səhifə əlavə olundu');
  }
}
$('filterSave').onclick = () => saveFilter(false);
$('fMore').onclick = () => saveFilter(true);

async function editPage(p) {
  busy(true);
  try {
    const w = await loadToCanvas(p.warped, 4000);
    await openFilter({ isNew: false, page: p, warped: w, mode: p.mode });
  } catch (e) {
    toast('Səhifə açılmadı');
  } finally { busy(false); }
}

async function movePage(dir) {
  const i = pages.indexOf(filt.page), j = i + dir;
  if (j < 0 || j >= pages.length) return;
  const a = pages[i], b = pages[j];
  [a.order, b.order] = [b.order, a.order];
  pages.sort((x, y) => x.order - y.order);
  await Promise.all([store.put(a), store.put(b)]);
  renderPages();
  $('filterTitle').textContent = `Səhifə ${j + 1}`;
  toast(`Səhifə ${j + 1}-ci yerə köçürüldü`, 1400);
}
$('fLeft').onclick = () => movePage(-1);
$('fRight').onclick = () => movePage(1);

$('fDelete').onclick = async () => {
  if (!confirm('Bu səhifə silinsin?')) return;
  const p = filt.page;
  await store.del(p.id);
  pages = pages.filter(x => x !== p);
  closeFilter();
  renderPages();
  show('home');
};

// ======================================================= PDF
const QUALITY = {
  small: { max: 1400, q: 0.68 },
  normal: { max: 2000, q: 0.82 },
  high: { max: 2480, q: 0.92 },
};
let quality = 'normal';
let pdfCache = null; // { key, blob }
let pdfJob = 0;

function defaultName() {
  const d = new Date(), z = n => String(n).padStart(2, '0');
  return `Skan_${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}-${z(d.getMinutes())}`;
}

function fileName() {
  const n = ($('pdfName').value.trim() || defaultName()).replace(/[\\/:*?"<>|]+/g, '_');
  return n.toLowerCase().endsWith('.pdf') ? n : n + '.pdf';
}

const fmtSize = b => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

async function generatePdf() {
  const key = quality + '|' + pages.map(p => p.id + ':' + p.processed.size).join(',');
  if (pdfCache?.key === key) return pdfCache.blob;
  const job = ++pdfJob;
  $('pdfInfo').textContent = 'PDF hazırlanır…';
  $('pdfShare').disabled = $('pdfDownload').disabled = true;
  const { max, q } = QUALITY[quality];
  const items = [];
  for (const p of pages) {
    const c = await loadToCanvas(p.processed, max);
    const jpeg = new Uint8Array(await (await canvasToBlob(c, 'image/jpeg', q)).arrayBuffer());
    items.push({ jpeg, width: c.width, height: c.height });
    if (job !== pdfJob) return null;
  }
  const blob = buildPdf(items);
  if (job !== pdfJob) return null;
  pdfCache = { key, blob };
  $('pdfInfo').textContent = `${pages.length} səhifə · ${fmtSize(blob.size)}`;
  $('pdfShare').disabled = $('pdfDownload').disabled = false;
  return blob;
}

$('btnPdf').onclick = () => {
  $('pdfName').value = defaultName();
  $('sheet').classList.add('open');
  if (!history.state?.inner) history.pushState({ inner: 1 }, '');
  generatePdf();
};

function closeSheet() {
  $('sheet').classList.remove('open');
  if (history.state?.inner && current === 'home') { ignorePop = true; history.back(); }
}
$('sheetClose').onclick = closeSheet;
$('sheet').addEventListener('click', e => { if (e.target === $('sheet')) closeSheet(); });

$('quality').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  quality = b.dataset.q;
  $('quality').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  generatePdf();
});

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

$('pdfShare').onclick = async () => {
  const blob = pdfCache?.blob || await generatePdf();
  if (!blob) return;
  const name = fileName();
  const file = new File([blob], name, { type: 'application/pdf' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
    } catch (e) {
      if (e.name !== 'AbortError') { toast('Paylaşma alınmadı, fayl yüklənir'); download(blob, name); }
    }
  } else {
    download(blob, name);
    toast('Bu brauzer paylaşmanı dəstəkləmir — PDF yükləndi');
  }
};

$('pdfDownload').onclick = async () => {
  const blob = pdfCache?.blob || await generatePdf();
  if (blob) { download(blob, fileName()); toast('PDF yükləndi'); }
};

// ======================================================= Başlanğıc
history.replaceState(null, '');
loadPages();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then(reg => {
      // Tətbiq hər açılanda yeniləmə yoxlanılır
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    })
    .catch(e => console.warn('SW:', e));
  // Yeni versiya aktivləşəndə səhifəni bir dəfə yenilə
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded || current !== 'home') return;
    reloaded = true;
    location.reload();
  });
}

// Test üçün
window.__scanner = { liveQuad: () => drawnQuad, crop: () => crop, camInfo: () => camInfo, openCrop, enhance, detectDocument, warp, generatePdf, get pages() { return pages; } };
