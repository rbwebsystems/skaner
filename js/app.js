import {
  loadToCanvas, canvasFromSource, detectDocument, detectCore, detectSize, defaultQuad, warp, enhance,
  rotateCanvas, canvasToBlob, makeCanvas, MODES, straightenText, docAspect,
} from './scanner.js';
import { buildPdf } from './pdf.js';
import { store } from './store.js';
import { aiUnwarp, aiSupported } from './ai.js';

const $ = id => document.getElementById(id);
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 16)));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

// ======================================================= Ümumi vəziyyət
let pages = [];               // açıq sənədin səhifələri (sıralı)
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

// ---- Alt pəncərələr (PDF, parametrlər, mətn)
const SHEETS = ['sheet', 'settings', 'ocrSheet'];
const openSheetId = () => SHEETS.find(id => $(id).classList.contains('open'));
function openSheet(id) {
  $(id).classList.add('open');
  if (!history.state?.inner) history.pushState({ inner: 1 }, '');
}
function closeSheet(id = openSheetId()) {
  if (!id) return;
  $(id).classList.remove('open');
  if (history.state?.inner && current === 'home' && !openSheetId()) { ignorePop = true; history.back(); }
}
SHEETS.forEach(id => $(id).addEventListener('click', e => { if (e.target === $(id)) closeSheet(id); }));

// Android "geri" düyməsi
window.addEventListener('popstate', () => {
  if (ignorePop) { ignorePop = false; return; }
  if (openSheetId()) {
    $(openSheetId()).classList.remove('open');
    if (current !== 'home') history.pushState({ inner: 1 }, '');
    return;
  }
  if (sorting) { setSorting(false); history.pushState({ inner: 1 }, ''); return; }
  if (current === 'doc') { goHome(); return; }
  if (current === 'camera') closeCamera();
  else if (current === 'crop') cancelCrop();
  else if (current === 'filter') filterBack();
});

// ======================================================= Sənədlər və səhifələr
// docs: { id, name, created, updated }   pages: { id, docId, order, warped, processed, mode, adj, w, h }
let docs = [], allPages = [];
let currentDoc = null;        // açıq sənəd (null = yeni skan yeni sənəd yaradacaq)

const fmtDate = t => {
  const d = new Date(t), z = n => String(n).padStart(2, '0');
  return `${z(d.getDate())}.${z(d.getMonth() + 1)}.${d.getFullYear()} ${z(d.getHours())}:${z(d.getMinutes())}`;
};
const pagesOf = id => allPages.filter(p => p.docId === id).sort((a, b) => a.order - b.order);

async function loadAll() {
  try {
    [docs, allPages] = await Promise.all([store.docs(), store.all()]);
  } catch (e) {
    console.warn(e);
    docs = []; allPages = [];
  }
  // Köhnə versiyadan qalan sənədsiz səhifələri bir sənədə yığ
  const orphans = allPages.filter(p => !p.docId || !docs.some(d => d.id === p.docId));
  if (orphans.length) {
    let t = Math.max(...orphans.map(p => p.order || 0));
    if (!(t > 1e12)) t = Date.now();   // order vaxt deyilsə
    const d = { id: uid(), name: 'Əvvəlki skanlar', created: t, updated: t };
    docs.push(d);
    await store.putDoc(d);
    for (const p of orphans) { p.docId = d.id; await store.put(p); }
  }
  renderDocs();
}

function thumbOf(p) {
  if (!thumbs.has(p.id)) thumbs.set(p.id, URL.createObjectURL(p.processed));
  return thumbs.get(p.id);
}

// ---- Ana ekran: sənədlər siyahısı (şəbəkə / sətir)
let viewMode = localStorage.getItem('view') || 'grid';
function renderDocs() {
  const box = $('docs');
  box.className = 'docs ' + viewMode;
  // ikon keçiləcək görünüşü göstərir (SVG-də "hidden" işləmir — display istifadə olunur)
  $('icoGrid').style.display = viewMode === 'list' ? '' : 'none';
  $('icoList').style.display = viewMode === 'grid' ? '' : 'none';
  box.innerHTML = '';
  const list = docs.slice().sort((a, b) => b.updated - a.updated);
  for (const d of list) {
    const ps = pagesOf(d.id);
    const el = document.createElement('button');
    el.className = 'doc-card';
    el.innerHTML = `<span class="thumb">${ps[0] ? `<img alt="" src="${thumbOf(ps[0])}">` : ''}<span class="badge">${ps.length}</span></span>
      <span class="meta"><div class="name"></div><div class="sub">${fmtDate(d.updated)} · ${ps.length} səhifə</div></span>
      <svg class="chev" viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>`;
    el.querySelector('.name').textContent = d.name;
    el.onclick = () => openDoc(d);
    box.appendChild(el);
  }
  $('empty').style.display = docs.length ? 'none' : '';
}
$('btnView').onclick = () => {
  viewMode = viewMode === 'grid' ? 'list' : 'grid';
  localStorage.setItem('view', viewMode);
  renderDocs();
};

function openDoc(d) {
  currentDoc = d;
  pages = pagesOf(d.id);
  $('docName').textContent = d.name;
  renderPages();
  show('doc');
}

function goHome() {
  if (sorting) setSorting(false);
  currentDoc = null;
  pages = [];
  renderDocs();
  show('home');
}
$('docBack').onclick = goHome;

// Açıq sənəd yoxdursa (yeni skan) — ilk səhifə saxlananda yaradılır
async function ensureDoc(name) {
  if (currentDoc) return currentDoc;
  const t = Date.now();
  currentDoc = { id: uid(), name: name || defaultName(), created: t, updated: t };
  docs.push(currentDoc);
  await store.putDoc(currentDoc);
  pages = [];
  return currentDoc;
}
async function touchDoc() {
  if (!currentDoc) return;
  currentDoc.updated = Date.now();
  await store.putDoc(currentDoc);
}
// Skan bitəndən sonra hara qayıdılsın
function showDocOrHome() {
  if (currentDoc && pagesOf(currentDoc.id).length) openDoc(currentDoc); else goHome();
}

$('docTitle').onclick = async () => {
  const name = prompt('Sənədin adı', currentDoc.name);
  if (!name || !name.trim()) return;
  currentDoc.name = name.trim();
  $('docName').textContent = currentDoc.name;
  await touchDoc();
};

async function deleteDoc(d) {
  for (const p of pagesOf(d.id)) {
    await store.del(p.id);
    if (thumbs.has(p.id)) { URL.revokeObjectURL(thumbs.get(p.id)); thumbs.delete(p.id); }
  }
  allPages = allPages.filter(p => p.docId !== d.id);
  docs = docs.filter(x => x !== d);
  await store.delDoc(d.id);
}

function renderPages() {
  const box = $('pages');
  box.innerHTML = '';
  pages.forEach((p, i) => {
    const el = document.createElement('button');
    el.className = 'page';
    el.dataset.id = p.id;
    el.innerHTML = `<img alt="" src="${thumbOf(p)}" draggable="false"><span class="num">${i + 1}</span>`;
    el.onclick = () => { if (!sorting) editPage(p); };
    box.appendChild(el);
  });
  $('btnPdf').disabled = !pages.length;
  $('btnClear').hidden = sorting;
  $('btnSort').hidden = pages.length < 2 || sorting;
  if (sorting && pages.length < 2) setSorting(false);
  $('camCount').textContent = pages.length;
}

function setThumb(p) {
  if (thumbs.has(p.id)) URL.revokeObjectURL(thumbs.get(p.id));
  thumbs.set(p.id, URL.createObjectURL(p.processed));
}

$('btnClear').onclick = async () => {
  if (!confirm(`"${currentDoc.name}" sənədi (${pages.length} səhifə) silinsin?`)) return;
  await deleteDoc(currentDoc);
  goHome();
  toast('Sənəd silindi');
};

// ---- Sürüşdürərək sıralama
let sorting = false, sortDrag = null;
function setSorting(on) {
  sorting = on;
  $('pages').classList.toggle('sorting', on);
  $('sortBar').hidden = !on;
  $('btnSort').hidden = on || pages.length < 2;
  $('btnClear').hidden = on;
}
$('btnSort').onclick = () => setSorting(true);
$('sortDone').onclick = () => setSorting(false);

$('pages').addEventListener('pointerdown', (e) => {
  if (!sorting) return;
  const tile = e.target.closest('.page');
  if (!tile) return;
  e.preventDefault();
  const r = tile.getBoundingClientRect();
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  ghost.innerHTML = `<img alt="" src="${tile.querySelector('img').src}">`;
  Object.assign(ghost.style, { width: r.width + 'px', height: r.height + 'px', left: r.left + 'px', top: r.top + 'px' });
  document.body.appendChild(ghost);
  tile.classList.add('placeholder');
  sortDrag = { tile, ghost, dx: e.clientX - r.left, dy: e.clientY - r.top, id: e.pointerId, scroll: 0 };
  $('pages').setPointerCapture(e.pointerId);
});

$('pages').addEventListener('pointermove', (e) => {
  if (!sortDrag || e.pointerId !== sortDrag.id) return;
  const { tile, ghost } = sortDrag;
  ghost.style.left = (e.clientX - sortDrag.dx) + 'px';
  ghost.style.top = (e.clientY - sortDrag.dy) + 'px';
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.page');
  if (over && over !== tile && over.parentElement === tile.parentElement) {
    const list = [...tile.parentElement.children];
    if (list.indexOf(tile) < list.indexOf(over)) over.after(tile); else over.before(tile);
  }
  // Kənara yaxın: siyahını avtomatik sürüşdür
  const box = $('pages').getBoundingClientRect();
  sortDrag.scroll = e.clientY < box.top + 60 ? -14 : e.clientY > box.bottom - 120 ? 14 : 0;
  if (sortDrag.scroll && !sortDrag.timer) {
    sortDrag.timer = setInterval(() => { if (sortDrag?.scroll) $('pages').scrollTop += sortDrag.scroll; }, 16);
  }
});

async function endSortDrag(e) {
  if (!sortDrag || e.pointerId !== sortDrag.id) return;
  const { tile, ghost, timer } = sortDrag;
  clearInterval(timer);
  sortDrag = null;
  ghost.remove();
  tile.classList.remove('placeholder');
  const ids = [...$('pages').children].map(el => el.dataset.id);
  const byId = new Map(pages.map(p => [p.id, p]));
  const next = ids.map(id => byId.get(id)).filter(Boolean);
  const changed = next.filter((p, i) => p !== pages[i]);
  if (!changed.length) return;
  next.forEach((p, i) => { p.order = i + 1; });
  pages = next;
  renderPages();
  await Promise.all(pages.map(p => store.put(p)));
}
$('pages').addEventListener('pointerup', endSortDrag);
$('pages').addEventListener('pointercancel', endSortDrag);

// ======================================================= Kamera
let stream = null, track = null, detectTimer = null, smoothQuad = null, torchOn = false;
const video = $('video'), overlay = $('overlay');

$('btnCamera').onclick = () => openCamera();                       // açıq sənədə səhifə əlavə et
$('homeCamera').onclick = () => { currentDoc = null; openCamera(); };  // yeni sənəd
$('homeGallery').onclick = () => { currentDoc = null; $('fileInput').click(); };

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
    show(currentDoc ? 'doc' : 'home');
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
  if (!track) return false;   // bu arada kamera bağlanıb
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
  else if (videoMP < 4.5 && camModeSetting() !== 'live') mode = 'native';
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
  showDocOrHome();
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
    hint.textContent = idJob ? (idJob.stage === 'front' ? 'Vəsiqənin ön tərəfi — çəkin' : 'Vəsiqənin arxa tərəfi — çəkin') : 'Sənəd tapıldı — çəkin';
    hint.classList.add('ok');
  } else if (now - lastFound > 700) {   // qısa itkilərdə yanıb-sönməsin
    targetQuad = null;
    hint.textContent = idJob ? (idJob.stage === 'front' ? 'Vəsiqənin ÖN tərəfini kadra yerləşdirin' : 'Vəsiqənin ARXA tərəfini kadra yerləşdirin') : 'Sənədi kadra yerləşdirin';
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
$('camHd').onclick = () => { stopStream(); show(currentDoc ? 'doc' : 'home'); $('nativeCam').click(); };
$('camGallery').onclick = () => { stopStream(); show(currentDoc ? 'doc' : 'home'); $('fileInput').click(); };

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
    show(currentDoc ? 'doc' : 'home');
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
  if (currentDoc) openDoc(currentDoc);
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
  else { stopStream(); showDocOrHome(); }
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
function fitAspect(c, quad, srcW, srcH) {
  const ratio = docAspect(quad, srcW, srcH);
  const qw = ratio, qh = 1;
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
  return found ? fitAspect(out, quad, src.width, src.height) : out;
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
    // Vəsiqə üfüqi olmalıdır: indi çevir ki, istifadəçi təmizləmə ekranında görüb lazım olsa düzəltsin
    if (idJob && w.height > w.width) {
      w = rotateCanvas(w, -1);
      toast('Vəsiqə tərs görünürsə, "Fırlat" ilə düzəldin', 2600);
    }
    busy(true);
    // Vəsiqə üçün rəngli surət lazımdır (banklar, qurumlar) — defolt "Orijinal"
    await openFilter({ isNew: true, warped: w, mode: idJob ? 'original' : 'auto' });
  } finally { busy(false); }
};

// ======================================================= Filtr / redaktə
let filt = null; // { isNew, page, warped, mode, cache, small, adj, url }
const preview = $('preview');

async function openFilter({ isNew, warped, mode, page = null, adj = null }) {
  filt = { isNew, page, warped, mode, cache: new Map(), small: new Map(), adj: adj || { b: 0, c: 0 }, url: null };
  $('filter').classList.toggle('is-new', isNew);
  $('filter').classList.toggle('id-mode', !!(idJob && isNew));
  $('filterTitle').textContent = idJob && isNew
    ? (idJob.stage === 'front' ? 'Vəsiqə — ön tərəf' : 'Vəsiqə — arxa tərəf')
    : isNew ? 'Təmizləmə' : `Səhifə ${pages.indexOf(page) + 1}`;
  $('adjB').value = filt.adj.b; $('adjC').value = filt.adj.c;
  $('adjPanel').hidden = true;
  $('fAdjust').classList.remove('on');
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

// ---- Əl ilə parlaqlıq / kontrast (LUT ilə, sürətli)
function applyAdj(src, adj) {
  if (!adj || (!+adj.b && !+adj.c)) return src;
  const b = +adj.b * 2.2, cc = +adj.c * 2;
  const k = (259 * (cc + 255)) / (255 * (259 - cc));
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = k * (v - 128) + 128 + b;
  const out = makeCanvas(src.width, src.height);
  const g = out.getContext('2d', { willReadFrequently: true });
  g.drawImage(src, 0, 0);
  const id = g.getImageData(0, 0, out.width, out.height), d = id.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  g.putImageData(id, 0, 0);
  return out;
}

// Önizləmə kiçik nüsxə üzərində (sürüşdürücü cəld cavab versin); saxlananda tam ölçü
async function renderPreview() {
  if (!filt) return;
  const base = filt.cache.get(filt.mode);
  let small = filt.small.get(filt.mode);
  if (!small) {
    const s = Math.min(1, 1400 / Math.max(base.width, base.height));
    small = makeCanvas(base.width * s, base.height * s);
    const g = small.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(base, 0, 0, small.width, small.height);
    filt.small.set(filt.mode, small);
  }
  const blob = await canvasToBlob(applyAdj(small, filt.adj), 'image/jpeg', 0.88);
  if (!filt) return;
  if (filt.url) URL.revokeObjectURL(filt.url);
  filt.url = URL.createObjectURL(blob);
  preview.src = filt.url;
}

async function applyMode(mode) {
  filt.mode = mode;
  renderModes();
  if (!filt.cache.get(mode)) {
    busy(true);
    await nextFrame();
    try { filt.cache.set(mode, enhance(filt.warped, mode)); }
    finally { busy(false); }
  }
  await renderPreview();
}

$('fAdjust').onclick = () => {
  const open = $('adjPanel').hidden;
  $('adjPanel').hidden = !open;
  $('fAdjust').classList.toggle('on', open);
};
let adjTimer = 0;
function onAdj() {
  filt.adj = { b: +$('adjB').value, c: +$('adjC').value };
  clearTimeout(adjTimer);
  adjTimer = setTimeout(renderPreview, 60);
}
$('adjB').oninput = onAdj;
$('adjC').oninput = onAdj;
$('adjReset').onclick = () => { $('adjB').value = 0; $('adjC').value = 0; onAdj(); };

function closeFilter() {
  if (filt?.url) URL.revokeObjectURL(filt.url);
  filt = null;
  preview.removeAttribute('src');
}

function filterBack() {
  if (filt?.isNew && crop) { closeFilter(); show('crop'); requestAnimationFrame(layoutCrop); return; }
  closeFilter();
  showDocOrHome();
}
$('filterBack').onclick = filterBack;

$('fRotate').onclick = async () => {
  filt.warped = rotateCanvas(filt.warped, 1);
  const old = filt.cache;
  filt.cache = new Map();
  for (const [k, v] of old) filt.cache.set(k, rotateCanvas(v, 1));
  filt.small = new Map();
  await applyMode(filt.mode);
};

async function savePage(page, warpedCanvas, processedCanvas, mode, adj = null) {
  const [warped, processed] = await Promise.all([
    canvasToBlob(warpedCanvas, 'image/jpeg', 0.92),
    canvasToBlob(processedCanvas, 'image/jpeg', 0.93),
  ]);
  if (!page) await ensureDoc();
  const p = page || { id: uid(), docId: currentDoc.id, order: Date.now() + Math.random() };
  Object.assign(p, { warped, processed, mode, adj, w: processedCanvas.width, h: processedCanvas.height });
  await store.put(p);
  if (!page) { pages.push(p); allPages.push(p); }
  setThumb(p);
  await touchDoc();
  return p;
}

// Telefonun öz kamerası (fayl seçicisi) istifadə olunurmu? O, YALNIZ düymə basılışı anında açıla bilər.
function usesNativeCamera() {
  return camModeSetting() === 'native' || camInfo?.mode === 'native' || !navigator.mediaDevices?.getUserMedia;
}

let saving = false;
async function saveFilter(thenCamera, pickerOpened = false) {
  if (!filt) { showDocOrHome(); return; }          // köhnə ekran qalıbsa — ilişmə
  if (saving) return;                               // iki dəfə basılsa təkrar səhifə yaranmasın
  saving = true;
  try {
    if (idJob && filt.isNew) return await saveIdSide();
    busy(true, 'Saxlanılır…');
    try {
      await savePage(filt.page, filt.warped, applyAdj(filt.cache.get(filt.mode), filt.adj), filt.mode, filt.adj);
    } catch (e) {
      console.error(e);
      toast('Saxlanmadı: ' + (e?.message || e), 5000);
      return;
    } finally { busy(false); }
    const wasNew = filt.isNew;
    closeFilter();
    crop = null;
    renderPages();
    if (thenCamera && !pickerOpened) {
      if (stream && track?.readyState === 'live' && camInfo?.mode !== 'photo') { show('camera'); startDetect(); }
      else openCamera();
    } else {
      // Telefon kamerası artıq açılıb (və ya sadəcə "Saxla"): arxada sənəd ekranı görünsün.
      // Amma istifadəçi artıq növbəti şəkli çəkib kəsmə ekranına keçibsə — ona toxunma.
      stopStream();
      if (current === 'filter') openDoc(currentDoc); else renderPages();
      if (wasNew && !thenCamera) toast('Səhifə əlavə olundu');
    }
  } catch (e) {
    console.error(e);
    toast('Xəta: ' + (e?.message || e), 5000);
    showDocOrHome();
  } finally {
    saving = false;
  }
}
$('filterSave').onclick = () => saveFilter(false);
$('fMore').onclick = () => {
  // Telefon kamerası rejimində kameranı DƏRHAL (toxunuş anında) aç — saxlama paralel gedir.
  // Əks halda iPhone fayl seçicisini bloklayır və ekran ilişib qalırdı.
  if (filt && !(idJob && filt.isNew) && usesNativeCamera()) {
    $('nativeCam').click();
    saveFilter(true, true);
  } else saveFilter(true);
};

async function editPage(p) {
  busy(true);
  try {
    const w = await loadToCanvas(p.warped, 4000);
    await openFilter({ isNew: false, page: p, warped: w, mode: p.mode, adj: p.adj });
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
  allPages = allPages.filter(x => x !== p);
  closeFilter();
  if (!pages.length) { await deleteDoc(currentDoc); goHome(); return; }
  await touchDoc();
  openDoc(currentDoc);
};

// ======================================================= Mətn tanıma (OCR)
const OCR_STATUS = {
  'loading tesseract core': 'Mətn tanıma yüklənir',
  'initializing tesseract': 'Hazırlanır',
  'loading language traineddata': 'Azərbaycan dili modeli yüklənir',
  'initializing api': 'Hazırlanır',
  'recognizing text': 'Mətn tanınır',
};
let ocrText = '';
$('fOcr').onclick = async () => {
  const base = applyAdj(filt.cache.get(filt.mode), filt.adj);
  busy(true, 'Mətn tanıma hazırlanır…');
  try {
    const { recognize } = await import('./ocr.js');
    const r = await recognize(base, m => {
      const label = OCR_STATUS[m.status] || 'Hazırlanır';
      busy(true, `${label}… ${Math.round((m.progress || 0) * 100)}%` + (m.status === 'recognizing text' ? '' : ' (yalnız ilk dəfə)'));
    });
    ocrText = r.text;
    $('ocrText').value = ocrText || '';
    $('ocrInfo').textContent = ocrText
      ? `${ocrText.split(/\s+/).filter(Boolean).length} söz tanındı · etibarlılıq ${Math.round(r.confidence)}%`
      : 'Mətn tapılmadı';
    openSheet('ocrSheet');
  } catch (e) {
    console.warn('OCR:', e);
    toast('Mətn tanıma alınmadı: ' + (e.message || e));
  } finally { busy(false); }
};
$('ocrCopy').onclick = async () => {
  const t = $('ocrText').value;
  try { await navigator.clipboard.writeText(t); toast('Mətn kopyalandı'); }
  catch { $('ocrText').select(); document.execCommand('copy'); toast('Mətn kopyalandı'); }
};
$('ocrShare').onclick = async () => {
  const file = new File([$('ocrText').value], 'metn.txt', { type: 'text/plain' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') toast('Paylaşma alınmadı'); }
  } else download(file, 'metn.txt');
};
$('ocrClose').onclick = () => closeSheet('ocrSheet');

// ======================================================= Şəxsiyyət vəsiqəsi rejimi
// Ön və arxa tərəf bir A4 səhifəyə HƏQİQİ ölçüdə (85.6 × 54 mm, 300 dpi) yerləşdirilir — çap üçün hazır.
let idJob = null;   // { stage: 'front' | 'back', front: canvas }
function renderIdBar() {
  $('idBar').hidden = !idJob;
  if (idJob) $('idText').textContent = idJob.stage === 'front' ? 'Vəsiqə: ÖN tərəfini çəkin' : 'Vəsiqə: indi ARXA tərəfini çəkin';
}
function startId() {
  currentDoc = null;                 // vəsiqə həmişə yeni sənəddir
  idJob = { stage: 'front', front: null };
  renderIdBar();
  openCamera();
}
$('homeId').onclick = startId;
$('idShoot').onclick = () => openCamera();
$('idCancel').onclick = () => { idJob = null; renderIdBar(); };

function composeId(front, back) {
  const W = 2480, H = 3508;                       // A4, 300 dpi
  const cw = Math.round(85.6 / 25.4 * 300), ch = Math.round(53.98 / 25.4 * 300);  // ID-1 kart: 1011 × 638
  const c = makeCanvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.imageSmoothingQuality = 'high';
  const place = (img, y) => {
    const src = img.height > img.width ? rotateCanvas(img, 1) : img;
    g.drawImage(src, Math.round((W - cw) / 2), y, cw, ch);
  };
  place(front, 560);
  place(back, 560 + ch + 200);
  return c;
}

async function saveIdSide() {
  const card = applyAdj(filt.cache.get(filt.mode), filt.adj);
  const nativeCam = camModeSetting() === 'native' || camInfo?.mode === 'native';
  closeFilter();
  crop = null;
  if (idJob.stage === 'front') {
    idJob.front = card;
    idJob.stage = 'back';
    renderIdBar();
    if (!nativeCam && navigator.mediaDevices?.getUserMedia) {
      toast('Ön tərəf hazırdır — indi arxa tərəfi çəkin', 2500);
      openCamera();
    } else {
      stopStream();
      show('home');
      toast('Ön tərəf hazırdır — "Çək" düyməsi ilə arxa tərəfi çəkin', 3000);
    }
    return;
  }
  busy(true, 'Vəsiqə səhifəsi hazırlanır…');
  try {
    const page = composeId(idJob.front, card);
    await ensureDoc('Şəxsiyyət vəsiqəsi ' + fmtDate(Date.now()).split(' ')[0]);
    await savePage(null, page, page, 'original');
  } finally { busy(false); }
  idJob = null;
  renderIdBar();
  stopStream();
  openDoc(currentDoc);
  toast('Vəsiqə səhifəsi hazırdır (həqiqi ölçüdə)', 2500);
}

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
  $('pdfName').value = currentDoc?.name || defaultName();
  openSheet('sheet');
  generatePdf();
};
$('sheetClose').onclick = () => closeSheet('sheet');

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
      await afterShared();
    } catch (e) {
      if (e.name !== 'AbortError') { toast('Paylaşma alınmadı, fayl yüklənir'); download(blob, name); }
    }
  } else {
    download(blob, name);
    toast('Bu brauzer paylaşmanı dəstəkləmir — PDF yükləndi');
  }
};

// "Paylaşdıqdan sonra sil" açıqdırsa: göndəriləndən sonra səhifələr telefondan silinir
async function afterShared() {
  if (localStorage.getItem('autoDel') !== '1' || !currentDoc) return;
  await deleteDoc(currentDoc);
  closeSheet('sheet');
  goHome();
  toast('PDF göndərildi — sənəd telefondan silindi', 3000);
}

$('pdfDownload').onclick = async () => {
  const blob = pdfCache?.blob || await generatePdf();
  if (blob) { download(blob, fileName()); toast('PDF yükləndi'); }
};

// ======================================================= Parametrlər
function camModeSetting() { return localStorage.getItem('camMode') || 'auto'; }
const CAM_INFO = {
  auto: 'Brauzer kamerası yaxşıdırsa canlı kamera (yaşıl çərçivə), zəifdirsə telefonun öz kamerası.',
  live: 'Həmişə canlı kamera, yaşıl çərçivə ilə.',
  native: 'Həmişə telefonun öz kamerası — ən yüksək keyfiyyət.',
};
function renderSettings() {
  const m = camModeSetting();
  $('setCam').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === m));
  $('setCamInfo').textContent = CAM_INFO[m];
  $('setAi').checked = aiOn;
  $('setAi').disabled = !aiSupported;
  $('setAutoDel').checked = localStorage.getItem('autoDel') === '1';
}
$('btnSettings').onclick = () => { renderSettings(); openSheet('settings'); };
$('settingsClose').onclick = () => closeSheet('settings');
$('setCam').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.v === 'auto') localStorage.removeItem('camMode'); else localStorage.setItem('camMode', b.dataset.v);
  renderSettings();
});
$('setAi').onchange = e => { aiOn = e.target.checked; localStorage.setItem('ai', aiOn ? '1' : '0'); renderAiBtn(); };
$('setAutoDel').onchange = e => localStorage.setItem('autoDel', e.target.checked ? '1' : '0');

// ======================================================= Başlanğıc
history.replaceState(null, '');
loadAll();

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
window.__scanner = { liveQuad: () => drawnQuad, crop: () => crop, camInfo: () => camInfo, openCrop, enhance, detectDocument, warp, generatePdf, get pages() { return pages; }, get docs() { return docs; } };
