import './style.css';
import './navigation.css';
import { beginNetworkSession, stopNetworkSession } from './network.js';
import { createSlideViewer } from './viewer.js';
import { MAGNIFICATION_PRESETS } from './magnification.js';
import { compactJpeg, createPhotoNames } from './photography.js';
import { loginUrl, catalogReturnPath } from './session.js';
import './slide-page.css';
import './measurements.css';
import './touch.css';
import { compareCatalog } from './catalog-order.js';
import { drawLabel } from './label.js';
import { SCANNER_VIOLET } from './scanner-color.js';
import { touch } from './touch.js';

const $ = id => document.getElementById(id);
const parameters = new URLSearchParams(location.search);
const returnPath = catalogReturnPath(parameters.get('from'));
let sharedView = false, readOnly = false;
$('viewer-back-catalog').href = returnPath;
let cases = [], selected, session, network, renewal, operation = 0;
let lastAccess, identity, available = false, lastView;
const views = new Map();
const photoName = createPhotoNames();
let photoBusy = false;
let viewerQueue = [], queueMode = false, queueLabel = 'Lámina individual';
const colorKeys = ['brightness', 'contrast', 'saturation'];
// La corrección del escáner es el color normal del visor. «Ver original» la suspende sin perder los ajustes.
let scannerBackground, manualViolet, original = false;
const controls = ['zoom-in', 'zoom-out', 'home', 'fullscreen', 'rotate-left', 'rotate-right', 'rotation-slider', 'rotation-input', 'rotate-fine-left', 'rotate-fine-right', 'reset-rotation', 'save-view', 'return-view', 'map-toggle', ...MAGNIFICATION_PRESETS.map(value => `magnification-${value}`)];
const formatBytes = value => value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KiB` : `${(value / 1024 / 1024).toFixed(2)} MiB`;
controls.push('photo', 'photo-round', 'reset-colors', 'original-color', 'color-violet', ...colorKeys.map(key => `color-${key}`));
const formatTime = value => value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(2)} s`;
const setStatus = text => { $('viewer-status').textContent = text; };
const notice = text => { $('view-notice').textContent = text; $('view-notice').hidden = !text; };
const toolbar = document.querySelector('.viewer-header');
let toolbarTimer;
function hideToolbar() {
  clearTimeout(toolbarTimer);
  if (!available || !$('viewer-tools').hidden || toolbar.matches(':hover') || toolbar.querySelector(':focus-visible')) return;
  toolbar.classList.add('hidden-bar');
  toolbar.inert = true;
}
function showToolbar() {
  clearTimeout(toolbarTimer);
  toolbar.inert = false;
  toolbar.classList.remove('hidden-bar');
  if (available) toolbarTimer = setTimeout(hideToolbar, 2500);
}
// Superponer la barra mantiene fijo el campo de imagen al mostrarla y ocultarla.
new ResizeObserver(() => {
  $('viewer-panel').style.setProperty('--toolbar-height', `${toolbar.offsetHeight}px`);
}).observe(toolbar);
document.addEventListener('pointermove', event => {
  if (event.buttons && event.target.closest('#wsi-viewer')) hideToolbar();
  else if (event.pointerType !== 'touch') showToolbar();
});
$('wsi-viewer').addEventListener('wheel', event => {
  if (!event.ctrlKey && !event.metaKey) hideToolbar();
}, { passive: true });
$('wsi-viewer').addEventListener('pointerdown', event => {
  if (event.pointerType === 'touch') showToolbar();
});
toolbar.addEventListener('pointerenter', showToolbar);
toolbar.addEventListener('pointerleave', showToolbar);
toolbar.addEventListener('focusin', showToolbar);
toolbar.addEventListener('focusout', showToolbar);
document.addEventListener('keydown', event => {
  if (event.key === 'Tab') showToolbar();
});

function updateView(view = lastView) {
  if (!view) return;
  lastView = view;
  $('zoom-level').textContent = `${(view.scale * 100).toLocaleString('es', { maximumFractionDigits: view.scale < .001 ? 3 : 1 })} %`;
  $('zoom-level').title = `Zoom digital. 100 %: un píxel de imagen por píxel CSS. Relativo a Ajustar: ${view.relativeZoom.toFixed(2)}×`;
  $('rotation-level').textContent = `${Math.round(view.rotation)}°`;
  $('rotation-slider').value = String(Math.round(view.rotation) % 360);
  $('rotation-slider').setAttribute('aria-valuetext', `${Math.round(view.rotation) % 360} grados`);
  if (document.activeElement !== $('rotation-input')) $('rotation-input').value = String(Math.round(view.rotation) % 360);
  $('view-mode').textContent = view.mode === 'fit' ? 'Vista ajustada' : 'Exploración libre';
  $('zoom-in').disabled = !available || !view.canZoomIn;
  $('zoom-out').disabled = !available || !view.canZoomOut;
  $('return-view').disabled = !available || !views.get(selected?.id)?.bookmark;
  $('reset-rotation').disabled = !available || view.rotation === 0;
  updatePhotoButtons();
  const reference = view.magnification;
  const format = value => value.toLocaleString('es', { maximumSignificantDigits: 4,
    notation: value > 1e6 || (value > 0 && value < .001) ? 'scientific' : 'standard' });
  $('magnification-view').textContent = `Vista equivalente${reference.estimated ? ' estimada' : ''}: ${format(view.equivalent)}×`;
  const origin = reference.source === 'MPP' ? ` · 10 / MPP (${format(reference.mpp)} µm/píxel)` :
    reference.source === 'fallback' ? ' · sin metadatos válidos' : ` · ${reference.source}`;
  $('scan-reference').textContent = `Referencia de escaneo ${reference.estimated ? 'estimada' : 'declarada'}: ${format(reference.value)}×${origin}`;
  $('scan-reference').dataset.estimated = String(reference.estimated);
  let activePreset;
  for (const value of MAGNIFICATION_PRESETS) {
    const button = $(`magnification-${value}`), scale = value / reference.value;
    const reachable = scale >= view.minScale * (1 - 1e-8) && scale <= view.maxScale * (1 + 1e-8);
    button.disabled = !available || !reachable;
    const active = Math.abs(view.equivalent / value - 1) < .0001;
    if (active) activePreset = value;
    button.setAttribute('aria-pressed', String(active));
    button.title = `${value}× equivalente (tecla ${MAGNIFICATION_PRESETS.indexOf(value) + 1})${reference.estimated ? ' · referencia estimada' : ''}${reachable ? '' : ' · fuera de los límites de zoom de esta imagen'}`;
  }
}
function updatePhotoButtons() {
  for (const id of ['photo', 'photo-round']) $(id).disabled = !available || photoBusy;
}
function rememberView() {
  const state = viewer.state();
  if (!state || !identity || !session) return;
  const record = views.get(session.id);
  views.set(session.id, { identity, last: state, bookmark: record?.identity === identity ? record.bookmark : undefined });
}
function showError(error) { $('error').hidden = false; $('error').textContent = error.message || String(error); }
function clearError() { $('error').hidden = true; $('error').textContent = ''; }
function updateMetrics() {
  if (!session) return;
  $('bytes').textContent = session.mode === 'local' ? 'Local' : formatBytes(network?.bytes || 0);
  $('requests').textContent = session.mode === 'local' ? '—' : String(network?.requests || 0);
  $('errors').textContent = String(network?.errors || session.viewerErrors || 0);
  $('range-detail').textContent = session.mode === 'local' ? 'Archivo leído en este equipo' : `${network?.partials || 0} respuestas parciales · HTTP 206`;
}
const viewer = createSlideViewer({
  onDraw() {
    if (!session) return;
    if (session.firstDrawMs == null) session.firstDrawMs = performance.now() - session.start;
    $('first-render').textContent = formatTime(session.firstDrawMs);
    $('loading').hidden = true; $('empty-state').hidden = true;
    $('drop-zone').classList.add('loaded');
    setStatus('Lámina abierta · completando regiones visibles…');
    available = true; controls.forEach(id => $(id).disabled = false); $('color-violet').disabled = isPhoto(); updateView(); showToolbar();
    $('export').disabled = false;
    updateMetrics();
  },
  onReady() {
    if (!session) return;
    if (session.visibleFieldMs == null) session.visibleFieldMs = performance.now() - session.start;
    $('visible-field').textContent = 'Campo completo en ' + formatTime(session.visibleFieldMs);
    setStatus('Lámina abierta · lista para explorar');
  },
  onLoading() { if (session) setStatus('Lámina abierta · completando regiones visibles…'); },
  onError(error) {
    if (!session) return;
    session.viewerErrors = (session.viewerErrors || 0) + 1;
    showError(error); updateMetrics();
    $('loading').hidden = true;
    setStatus('Hay regiones que no se pudieron cargar');
  },
  onView: updateView,
  onFullscreen: toggleFullscreen,
  onPhoto: takePhoto,
});

const isPhoto = () => selected?.mode === 'gcs' && (lastAccess?.kind ?? selected.kind) === 'photo';
function updateColors() {
  const colors = Object.fromEntries(colorKeys.map(key => [key, Number($(`color-${key}`).value)]));
  const violet = Number($('color-violet').value);
  viewer.setColors(original ? {} : { ...colors, violet, scanner: scannerBackground });
  $('original-color').setAttribute('aria-pressed', String(original));
  $('violet-value').textContent = `${violet} %`;
  colorKeys.forEach(key => $(`${key}-value`).textContent = `${colors[key]} %`);
}
// Las fotografías guardadas ya llevan el color con que se tomaron.
function applyBackground(background) {
  scannerBackground = background;
  $('color-violet').value = String(isPhoto() ? 0 : manualViolet ?? (background ? SCANNER_VIOLET : 0));
  $('color-violet').disabled = !available || isPhoto();
  updateColors();
}
async function correctScanner() {
  if (isPhoto()) return applyBackground();
  const current = operation, background = await viewer.measureBackground();
  if (current === operation) applyBackground(background);
}
// Mover un control muestra su efecto: se sale de la vista original.
colorKeys.forEach(key => $(`color-${key}`).addEventListener('input', () => { original = false; updateColors(); }));
$('color-violet').addEventListener('input', () => { original = false; manualViolet = Number($('color-violet').value); updateColors(); });
$('original-color').addEventListener('click', () => { original = !original; updateColors(); });
$('reset-colors').addEventListener('click', () => {
  original = false; manualViolet = undefined;
  colorKeys.forEach(key => $(`color-${key}`).value = '100'); applyBackground(scannerBackground);
});
$('crosshair-toggle').addEventListener('click', () => {
  $('photo-crosshair').hidden = !$('photo-crosshair').hidden;
  $('crosshair-toggle').setAttribute('aria-pressed', String(!$('photo-crosshair').hidden));
});
async function takePhoto() {
  if (!available || photoBusy) return;
  const current = operation, source = selected, name = selected.file?.name || selected.title || selected.id;
  photoBusy = true; updatePhotoButtons();
  try {
    const captured = viewer.photograph();
    notice('Comprimiendo fotografía…');
    const { blob, width, height } = await compactJpeg(captured);
    const filename = photoName(name), url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = filename;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    const summary = `${filename} · ${width} × ${height} píxeles · ${blob.size.toLocaleString('es')} bytes`;
    if (current === operation) notice(`Fotografía descargada: ${summary}.`);
    // Además de descargarla, guardar la fotografía en las carpetas del catálogo de su lámina.
    if (source.mode === 'gcs' && source.kind !== 'photo' && !sharedView && !readOnly) {
      if (current === operation) notice(`Fotografía descargada: ${summary}. Guardando en la carpeta del caso…`);
      try {
        const response = await fetch(`/api/cases/${encodeURIComponent(source.id)}/photos?title=${encodeURIComponent(filename)}`,
          { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'El servidor no aceptó la fotografía.');
        addSavedPhoto({ ...result.case, mode: 'gcs' });
        if (current === operation) notice(`Fotografía descargada y guardada en la carpeta del caso como «${result.case.title}»: ${summary}.`);
      } catch (error) {
        if (current === operation) notice(`Fotografía descargada: ${summary}. No se pudo guardar en la carpeta del caso: ${error.message}`);
      }
    }
  } catch (error) {
    if (current === operation) showError(new Error(`No se pudo descargar la fotografía. ${error.name === 'SecurityError' ? 'El origen de la imagen no permite exportar el canvas.' : error.message}`));
  } finally {
    photoBusy = false; updatePhotoButtons();
  }
}
$('photo').addEventListener('click', takePhoto);
$('photo-round').addEventListener('click', takePhoto);

function reset() {
  rememberView(); available = false;
  showToolbar();
  operation++; clearTimeout(renewal); stopNetworkSession(); viewer.close(); network = undefined; session = undefined; lastAccess = undefined;
  identity = undefined; lastView = undefined;
  $('photos').replaceChildren(); $('photos-section').hidden = true;
  $('empty-state').hidden = false; $('loading').hidden = true; $('stage-label').hidden = true; $('slide-label').hidden = true;
  $('drop-zone').classList.remove('loaded');
  controls.forEach(id => $(id).disabled = true);
  $('export').disabled = true;
  $('visible-field').textContent = '';
  ['first-render', 'bytes', 'requests', 'errors'].forEach(id => $(id).textContent = '—');
  $('range-detail').textContent = 'Lecturas parciales HTTP Range';
  $('zoom-level').textContent = '—'; $('rotation-level').textContent = '0°'; $('view-mode').textContent = 'Sin lámina';
  $('rotation-slider').value = '0'; $('rotation-input').value = '0';
  $('rotation-slider').setAttribute('aria-valuetext', '0 grados');
  $('magnification-view').textContent = 'Vista equivalente: —'; $('scan-reference').textContent = 'Referencia de escaneo: —';
  delete $('scan-reference').dataset.estimated;
  MAGNIFICATION_PRESETS.forEach(value => { const button = $(`magnification-${value}`); button.setAttribute('aria-pressed', 'false'); button.disabled = true; });
  $('session-type').textContent = 'Sin sesión activa'; notice('');
  clearError(); setStatus('Listo para abrir');
  $('open').disabled = false;
}

function selectCase(item) {
  reset(); selected = item;
  $('slide-title').textContent = item.title;
  $('slide-title').title = item.title;
  $('slide-description').textContent = item.mode === 'demo' ? 'TIFF piramidal · imagen sintética' : item.mode === 'local' ? `${formatBytes(item.file.size)} · archivo en tu equipo` : item.kind === 'photo' ? `Fotografía JPEG · ${item.sizeBytes ? formatBytes(item.sizeBytes) : 'tamaño no registrado'}` : `${item.id} · ${item.sizeBytes ? formatBytes(item.sizeBytes) : 'SVS original'} · ${item.scanner || 'scanner no registrado'}`;
  $('source-badge').textContent = item.mode === 'demo' ? 'Demostración' : item.mode === 'local' ? 'Archivo local' : 'Google Cloud';
  document.title = `${item.title} · Visor WSI`;
  $('viewer-panel').hidden = false;
}

function switchQueue(index) {
  const item = viewerQueue[index]; if (!item) return;
  selectCase(item); openSelected();
  $('viewer-slide-select').value = item.id;
  $('viewer-previous').disabled = index === 0; $('viewer-next').disabled = index === viewerQueue.length - 1;
  $('viewer-queue-label').textContent = queueMode ? `${queueLabel} · ${index + 1} de ${viewerQueue.length}` : 'Lámina individual';
  $('viewer-queue-count').textContent = `${index + 1} / ${viewerQueue.length}`;
  $('viewer-slide-select').title = `${queueLabel} · ${index + 1} de ${viewerQueue.length} · ${item.title}`;
  if (queueMode && new URLSearchParams(location.search).has('folder')) {
    const url = new URL(location.href); url.searchParams.set('slide', item.id);
    history.replaceState({}, '', url.pathname + url.search);
  }
}
function openInViewer(items, all = false, initialIndex = 0) {
  if (!items.length) return;
  viewerQueue = items; queueMode = all;
  $('viewer-slide-select').replaceChildren();
  for (const item of items) { const option = document.createElement('option'); option.value = item.id; option.textContent = item.title; $('viewer-slide-select').append(option); }
  $('viewer-queue').hidden = !all || items.length < 2; $('viewer-queue-controls').hidden = !all;
  switchQueue(initialIndex);
}
// Una fotografía recién guardada se suma a la lista del visor sin cambiar la lámina abierta.
function addSavedPhoto(photo) {
  cases.push(photo);
  if (!queueMode) { queueMode = true; queueLabel = 'Lámina y fotografías'; }
  viewerQueue = [...viewerQueue, photo];
  const option = document.createElement('option'); option.value = photo.id; option.textContent = photo.title;
  $('viewer-slide-select').append(option);
  $('viewer-queue').hidden = false; $('viewer-queue-controls').hidden = false;
  const index = viewerQueue.findIndex(item => item.id === selected?.id);
  $('viewer-slide-select').value = selected?.id ?? '';
  $('viewer-previous').disabled = index <= 0; $('viewer-next').disabled = index === viewerQueue.length - 1;
  $('viewer-queue-label').textContent = `${queueLabel} · ${index + 1} de ${viewerQueue.length}`;
  $('viewer-queue-count').textContent = `${index + 1} / ${viewerQueue.length}`;
}
$('viewer-slide-select').addEventListener('change', event => switchQueue(viewerQueue.findIndex(item => item.id === event.target.value)));
$('viewer-previous').addEventListener('click', () => switchQueue(viewerQueue.findIndex(item => item.id === selected?.id) - 1));
$('viewer-next').addEventListener('click', () => switchQueue(viewerQueue.findIndex(item => item.id === selected?.id) + 1));
document.addEventListener('keydown', event => {
  if (!queueMode || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat ||
      event.target.closest('input, select, textarea, [contenteditable="true"]')) return;
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  switchQueue(viewerQueue.findIndex(item => item.id === selected?.id) + (event.key === 'ArrowLeft' ? -1 : 1));
});

function displayPhotos(images) {
  $('photos').replaceChildren(); $('photos-section').hidden = !images.length;
  images.forEach((item, index) => {
    const link = document.createElement('a'); link.href = item.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    const img = document.createElement('img'); img.src = item.url; img.alt = `Fotografía complementaria ${index + 1}`; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
    const caption = document.createElement('span'); caption.textContent = `Fotografía ${index + 1}`;
    link.append(img, caption); $('photos').append(link);
  });
}

async function openSelected({ renew = false } = {}) {
  if (!selected) return;
  const item = selected;
  reset(); const current = operation;
  session = { id: item.id, mode: item.mode, startedAt: new Date().toISOString(), start: performance.now(), firstDrawMs: null, authorizationMs: 0, viewerErrors: 0, renewed: renew };
  $('session-type').textContent = item.mode === 'gcs' ? 'Google Cloud · sesión de prueba' : item.mode === 'local' ? 'Archivo local · sin tráfico cloud' : 'Demostración · servidor local';
  $('metric-note').textContent = item.mode === 'gcs' ? 'Primer dibujo no equivale a campo completamente nítido. Para medir TTFB y caché usa una captura de red sin compartir URLs firmadas.' : item.mode === 'local' ? 'Este archivo se lee en tu navegador y no se sube. Su rendimiento no representa la latencia de Google Cloud.' : 'Muestra sintética servida por esta aplicación. Estos tiempos no representan el rendimiento de Google Cloud.';
  $('loading').hidden = false; $('open').disabled = true; setStatus(renew ? 'Renovando el acceso…' : 'Abriendo lámina…');
  clearError();
  try {
    let input;
    if (item.mode === 'local') { input = item.file; identity = item.id; }
    else {
      const response = await fetch(`/api/cases/${encodeURIComponent(item.id)}/access`, { method: 'POST' });
      const access = await response.json();
      if (current !== operation) return;
      if (!response.ok) throw new Error(access.error || 'No se pudo obtener acceso.');
      session.authorizationMs = performance.now() - session.start;
      lastAccess = access;
      identity = access.slideId === item.id && access.sourceId && access.generation ?
        JSON.stringify([item.id, access.sourceId, access.generation]) : `open:${current}`;
      input = access.url;
      network = beginNetworkSession(input, updateMetrics, error => { if (current === operation) showError(error); });
      displayPhotos(access.images);
    }
    const previous = views.get(item.id);
    if (previous && previous.identity !== identity) {
      views.delete(item.id);
      notice(identity === `open:${current}` ? 'No se pudo confirmar la versión del archivo. Se abrió una vista nueva.' : 'La lámina cambió de versión. Se abrió una vista nueva.');
    }
    const position = views.get(item.id)?.last;
    $('stage-label').hidden = item.mode !== 'demo';
    const dimensions = await viewer.open(input, position, item.mode === 'gcs' && (lastAccess?.kind ?? item.kind) === 'photo' ? 'photo' : 'slide');
    if (current !== operation) return;
    if (!renew && !readOnly && !sharedView && item.mode === 'gcs') {
      // Migración gradual al abrir un caso existente.
      fetch('/api/cases/' + encodeURIComponent(item.id) + '/thumbnail', { method: 'POST' }).catch(() => {});
    }
    correctScanner();
    session.dimensions = `${dimensions.width}×${dimensions.height}`;
    if (dimensions.label && !sharedView) drawLabel(dimensions.label, $('slide-label-image'), () => current === operation).then(() => {
      if (current === operation) $('slide-label').hidden = false;
    }).catch(() => {});
    if (lastAccess?.expiresAt) {
      const delay = Math.max(5_000, new Date(lastAccess.expiresAt).getTime() - Date.now() - 60_000);
      renewal = setTimeout(() => { if (current === operation) openSelected({ renew: true }); }, delay);
    }
  } catch (error) {
    if (current !== operation || error.name === 'AbortError') return;
    // El lector TIFF sustituye errores de red por un «Request failed» genérico.
    showError(network?.lastError ?? error);
    setStatus('No se pudo abrir la lámina'); $('loading').hidden = true;
    session.viewerErrors++; updateMetrics(); $('export').disabled = false;
  } finally { if (current === operation) $('open').disabled = false; }
}

function openLocal(files, folder = false) {
  const supported = Array.from(files || []).filter(file => /\.(svs|tiff?)$/i.test(file.name));
  if (!supported.length) { showError(new Error('Selecciona archivos .svs, .tif o .tiff.')); return; }
  supported.sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, 'es', { numeric: true }));
  const firstIndex = cases.filter(entry => entry.mode === 'local').length;
  if (folder) cases = cases.filter(entry => entry.mode !== 'local');
  cases.push(...supported.map(file => ({ id: `LOCAL-${crypto.randomUUID()}`, title: file.webkitRelativePath || file.name, mode: 'local', file })));
  queueLabel = folder ? supported[0].webkitRelativePath.split('/')[0] || 'Carpeta local' : 'Archivos locales';
  const localCases = cases.filter(entry => entry.mode === 'local');
  const url = new URL(location.href); url.searchParams.delete('slide'); url.searchParams.delete('folder'); url.searchParams.set('local', '1');
  history.replaceState({}, '', url.pathname + url.search);
  $('local-picker').hidden = false;
  openInViewer(localCases, localCases.length > 1, folder ? 0 : firstIndex);
}
$('local-file').addEventListener('change', event => { if (event.target.files.length) openLocal(event.target.files); event.target.value = ''; });
$('local-folder').addEventListener('change', event => { if (event.target.files.length) openLocal(event.target.files, true); event.target.value = ''; });
$('open').addEventListener('click', () => openSelected());
$('zoom-in').addEventListener('click', () => viewer.zoom(1.35));
$('zoom-out').addEventListener('click', () => viewer.zoom(1 / 1.35));
MAGNIFICATION_PRESETS.forEach(value => $(`magnification-${value}`).addEventListener('click', () => {
  viewer.setMagnification(value);
}));
$('home').addEventListener('click', () => viewer.home());
$('rotate-left').addEventListener('click', () => viewer.rotate(-90));
$('rotate-right').addEventListener('click', () => viewer.rotate(90));
$('rotate-fine-left').addEventListener('click', () => viewer.rotate(-15));
$('rotate-fine-right').addEventListener('click', () => viewer.rotate(15));
$('rotation-slider').addEventListener('input', event => viewer.rotate(Number(event.target.value), true));
$('rotation-input').addEventListener('change', event => {
  const input = event.target;
  if (!input.checkValidity() || input.value === '') {
    input.reportValidity(); input.value = String(Math.round(lastView?.rotation || 0)); return;
  }
  viewer.rotate(Number(input.value), true);
});
$('reset-rotation').addEventListener('click', () => viewer.rotate(0, true));
$('save-view').addEventListener('click', () => {
  rememberView(); const record = views.get(selected.id);
  if (record) { record.bookmark = viewer.state(); updateView(); notice('Vista guardada durante esta sesión.'); }
});
$('return-view').addEventListener('click', () => {
  const record = views.get(selected.id);
  if (record?.identity === identity && record.bookmark) { viewer.restore(record.bookmark); notice('Vista guardada recuperada.'); }
});
$('tools-toggle').addEventListener('click', () => {
  $('viewer-tools').hidden = !$('viewer-tools').hidden;
  $('tools-toggle').setAttribute('aria-expanded', String(!$('viewer-tools').hidden));
  showToolbar();
});
$('map-toggle').addEventListener('click', () => {
  $('map-shell').hidden = !$('map-shell').hidden;
  $('map-toggle').setAttribute('aria-pressed', String(!$('map-shell').hidden));
});
// En tabletas y teléfonos el mapa empieza oculto. Sigue disponible en Más herramientas → Vista.
$('map-shell').hidden = matchMedia('(max-width: 760px)').matches || touch.matches;
$('map-toggle').setAttribute('aria-pressed', String(!$('map-shell').hidden));
function updateFullscreen() {
  const expanded = document.fullscreenElement === $('viewer-panel') || $('viewer-panel').classList.contains('panel-expanded');
  $('fullscreen').setAttribute('aria-pressed', String(expanded));
  $('fullscreen').setAttribute('aria-label', expanded ? 'Salir de pantalla completa' : 'Pantalla completa');
  $('fullscreen').title = expanded ? 'Salir de pantalla completa (Esc)' : 'Pantalla completa (F)';
}
async function toggleFullscreen() {
  const panel = $('viewer-panel');
  try {
    if (document.fullscreenElement === panel) await document.exitFullscreen();
    else if (panel.classList.contains('panel-expanded')) panel.classList.remove('panel-expanded');
    else if (panel.requestFullscreen) await panel.requestFullscreen();
    else panel.classList.add('panel-expanded');
  } catch { panel.classList.toggle('panel-expanded'); }
  updateFullscreen();
}
$('fullscreen').addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', updateFullscreen);
document.addEventListener('keydown', event => {
  if (!event.defaultPrevented && event.key === 'Escape' && (document.fullscreenElement === $('viewer-panel') || $('viewer-panel').classList.contains('panel-expanded'))) toggleFullscreen();
});
for (const event of ['dragenter', 'dragover']) $('drop-zone').addEventListener(event, event => { event.preventDefault(); $('drop-zone').classList.add('dragging'); });
$('drop-zone').addEventListener('dragleave', () => $('drop-zone').classList.remove('dragging'));
$('drop-zone').addEventListener('drop', event => { event.preventDefault(); $('drop-zone').classList.remove('dragging'); openLocal(event.dataTransfer.files); });
$('export').addEventListener('click', () => {
  if (!session) return;
  const values = { fecha: session.startedAt, caso: session.mode === 'local' ? 'LOCAL' : session.id, origen: session.mode,
    primer_dibujo_ms: session.firstDrawMs == null ? '' : session.firstDrawMs.toFixed(2), campo_visible_ms: session.visibleFieldMs == null ? '' : session.visibleFieldMs.toFixed(2), autorizacion_ms: session.authorizationMs.toFixed(2),
    bytes_cuerpo: session.mode === 'local' ? '' : network?.bytes || 0, solicitudes: session.mode === 'local' ? '' : network?.requests || 0,
    respuestas_206: network?.partials || 0, errores_red: network?.errors || 0, errores_visor: session.viewerErrors,
    ttfb_ms: '', cache: 'no_registrada', dimensiones: session.dimensions || '', renovacion: session.renewed };
  const quote = value => `"${String(value).replaceAll('"', '""')}"`;
  const csv = '\uFEFF' + [Object.keys(values), Object.values(values)].map(row => row.map(quote).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = `sesion-wsi-${Date.now()}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
window.addEventListener('beforeunload', () => { stopNetworkSession(); clearTimeout(renewal); });
$('logout').addEventListener('click', async () => {
  const response = await fetch('/auth/logout', { method: 'POST' });
  if (response.ok) location.replace(loginUrl());
});
fetch('/auth/status').then(response => response.ok ? response.json() : null).then(status => {
  if (status?.enabled && !status.shared) $('logout').hidden = false;
}).catch(() => {});

try {
  const response = await fetch('/api/cases');
  if (response.status === 401) { location.replace(loginUrl()); throw new Error('Inicia sesión para acceder al visor.'); }
  if (!response.ok) throw new Error('No se pudo leer la lámina o carpeta solicitada.');
  const data = await response.json(); cases = data.cases; sharedView = Boolean(data.shared);
  readOnly = Boolean(data.readOnly);
  $('developer-tools').hidden = sharedView;
  if (parameters.get('local') === '1') {
    $('local-picker').hidden = false; $('open').disabled = true;
    $('slide-title').textContent = 'Archivo local';
    $('slide-description').textContent = 'Selecciona un archivo SVS o TIFF.';
  } else if (parameters.has('folder')) {
    const folderId = parameters.get('folder') === 'root' ? null : parameters.get('folder');
    const folder = data.folders?.find(entry => entry.id === folderId);
    if (folderId !== null && !folder) throw new Error('La carpeta solicitada no existe.');
    queueLabel = folder?.name || 'Láminas';
    const items = cases.filter(item => (item.folderIds ?? [item.folderId ?? null]).includes(folderId));
    const order = parameters.get('sort') || 'name';
    items.sort(compareCatalog(order));
    if (!items.length) throw new Error('Esta carpeta no contiene láminas.');
    openInViewer(items, true, Math.max(0, items.findIndex(item => item.id === parameters.get('slide'))));
  } else {
    const item = cases.find(entry => entry.id === parameters.get('slide'));
    if (!item) throw new Error('Selecciona una lámina o carpeta desde el catálogo.');
    openInViewer([item]);
  }
} catch (error) { showError(error); $('open').disabled = true; }
