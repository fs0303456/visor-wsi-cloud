import './style.css';
import './catalog.css';
import './upload-page.css';
import { uploadFile, formatUploadSize as formatSize } from './upload.js';
import { loginUrl } from './session.js';
import { setupThemeToggle } from './theme.js';

const $ = id => document.getElementById(id);
setupThemeToggle($('theme-toggle'));
const storageKey = 'wsi-pending-uploads-v2';
const queue = [];
let enabled = false, limit = 0, active, running = false;
$('app-version').textContent = `v${__APP_VERSION__}`;
function message(value, error = false) {
  $('upload-status').textContent = value;
  $('upload-status').classList.toggle('upload-error', error);
}
function persist() {
  try {
    const pending = queue.filter(item => !['done', 'cancelled', 'invalid'].includes(item.state)).map(item => ({
      fileName: item.fileName, sizeBytes: item.sizeBytes, fingerprint: item.fingerprint,
      crc32c: item.crc32c, id: item.id, title: item.title, folderId: item.folderId ?? null,
    }));
    if (pending.length) localStorage.setItem(storageKey, JSON.stringify(pending));
    else localStorage.removeItem(storageKey);
  } catch { message('El navegador no permite guardar las cargas pendientes. Mantén abierta esta ventana.', true); }
}
function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (className) element.className = className;
  return element;
}
function action(label, callback) {
  const element = node('button', label, 'button button-secondary');
  element.type = 'button'; element.addEventListener('click', callback); return element;
}
function render() {
  $('upload-empty').hidden = queue.length > 0;
  const done = queue.filter(item => item.state === 'done').length;
  $('upload-count').textContent = queue.length ? `${done} de ${queue.length} completadas` : 'Aún no hay archivos';
  $('upload-retry').disabled = !enabled || !queue.some(item => item.file && ['paused', 'error'].includes(item.state));
  $('upload-clear').hidden = !queue.some(item => ['done', 'cancelled', 'invalid'].includes(item.state));
  for (const item of queue) {
    if (!item.row) {
      item.row = node('li', '', 'upload-file');
      const head = node('div', '', 'upload-file-head'), info = node('div');
      info.append(node('h3', item.fileName, 'upload-file-name'), node('span', formatSize(item.sizeBytes), 'upload-file-size'));
      item.actions = node('div', '', 'upload-file-actions'); head.append(info, item.actions);
      item.progress = node('progress'); item.progress.max = 100; item.progress.value = 0;
      item.progress.setAttribute('aria-label', `Progreso de ${item.fileName}`);
      item.note = node('p', '', 'upload-file-status');
      item.row.append(head, item.progress, item.note); $('upload-queue').append(item.row);
    }
    item.row.dataset.state = item.state;
    item.note.textContent = item.noteText || 'En espera';
    item.progress.value = item.percent || 0;
    item.progress.hidden = !['uploading', 'done', 'paused', 'error'].includes(item.state);
    const actionState = `${item.state}:${Boolean(item.file)}:${Boolean(item.expired)}:${item.caseId || ''}`;
    if (item.actionState === actionState) continue;
    item.actionState = actionState;
    item.actions.replaceChildren();
    if (['checking', 'uploading'].includes(item.state)) {
      item.actions.append(action('Pausar', () => stop(item, false)));
    }
    if (['paused', 'error'].includes(item.state) && item.file) {
      item.actions.append(action('Reanudar', () => { item.state = 'queued'; render(); void processQueue(); }));
      if (item.expired) item.actions.append(action('Iniciar de nuevo', () => {
        item.id = undefined; item.folderId = null; item.expired = false; item.percent = 0;
        item.state = 'queued'; persist(); render(); void processQueue();
      }));
    }
    if (!['done', 'cancelled', 'invalid'].includes(item.state)) item.actions.append(action('Cancelar', () => stop(item, true)));
    if (item.state === 'done' && item.caseId) {
      const link = node('a', 'Abrir lámina ↗', 'button button-secondary');
      link.href = `/viewer?${new URLSearchParams({ slide: item.caseId, from: '/' })}`;
      link.target = '_blank'; link.rel = 'noopener'; item.actions.append(link);
    }
  }
}
function stop(item, cancel) {
  item.cancelled = cancel;
  if (active === item) { item.controller.abort(); item.checking?.cancel(); }
  else {
    item.state = cancel ? 'cancelled' : 'paused';
    item.noteText = cancel ? 'Carga cancelada.' : 'Carga pausada.';
    if (cancel) item.file = undefined;
    persist(); render();
  }
}
function restore() {
  try {
    let saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    // Conserva también la carga pendiente creada antes de separar esta pantalla.
    const legacy = JSON.parse(localStorage.getItem('wsi-pending-upload-v1') || 'null');
    if (Array.isArray(saved) && legacy?.id && !saved.some(item => item.id === legacy.id)) saved.push({ ...legacy, fileName: legacy.fileName || `${legacy.title}.svs`, sizeBytes: legacy.sizeBytes });
    if (!Array.isArray(saved)) return;
    for (const item of saved) {
      if (typeof item.fileName !== 'string' || !Number.isSafeInteger(item.sizeBytes) || item.sizeBytes < 16 ||
        (item.id && !/^[a-f0-9-]{36}$/.test(item.id))) continue;
      queue.push({ ...item, state: 'missing', noteText: 'Pendiente · Selecciona el mismo archivo para reanudar.' });
    }
    persist(); localStorage.removeItem('wsi-pending-upload-v1');
  } catch { /* La carga funciona aunque no haya datos guardados válidos. */ }
}
function addFiles(files) {
  if (!enabled) return;
  for (const file of files) {
    const pending = queue.find(item => item.state === 'missing' && item.sizeBytes === file.size && item.fileName === file.name);
    if (pending) { pending.file = file; pending.state = 'queued'; pending.noteText = 'En espera de reanudación'; continue; }
    // Las cargas antiguas no guardaban el nombre original del archivo.
    const legacy = queue.find(item => item.state === 'missing' && item.id && item.sizeBytes === file.size && item.fingerprint && item.fileName === `${item.title}.svs`);
    if (legacy) { legacy.file = file; legacy.state = 'queued'; legacy.noteText = 'Comprobando archivo pendiente'; continue; }
    if (queue.some(item => item.file?.name === file.name && item.sizeBytes === file.size && !['cancelled', 'invalid'].includes(item.state))) continue;
    queue.push({ file, fileName: file.name, sizeBytes: file.size, title: file.name.replace(/\.svs$/i, '').slice(0, 160), folderId: null, state: 'queued', noteText: 'En espera' });
  }
  $('cloud-file').value = ''; persist(); render(); void processQueue();
}
async function uploadItem(item) {
  item.controller = new AbortController();
  const signal = item.controller.signal;
  const update = (text, percent) => {
    item.noteText = text; if (percent !== undefined) item.percent = percent; render();
  };
  try {
    item.state = 'checking';
    const result = await uploadFile(item, { limit, signal, update,
      onChecking: checking => { item.checking = checking; },
      onPrepared: () => { item.state = 'uploading'; persist(); } });
    item.state = 'done'; item.caseId = result.id; item.file = undefined;
    update(item.folderId ? 'Completada · Ya está disponible en su carpeta original.' : 'Completada · Ya está disponible en el directorio principal.');
  } catch (error) {
    item.invalid = Boolean(error.invalid);
    item.expired = error.status === 410 || /venci[oó]|vencida|no existe/i.test(error.message);
    item.state = item.cancelled ? 'cancelled' : item.controller.signal.aborted ? 'paused' : item.invalid ? 'invalid' : 'error';
    update(item.cancelled ? 'Carga cancelada.' : item.state === 'paused' ? 'Carga pausada. Puedes reanudarla cuando quieras.' : error.message);
    if (item.cancelled || item.invalid) item.file = undefined;
    if (/contenido no coincide/.test(error.message)) { item.file = undefined; item.state = 'missing'; }
  } finally { item.checking = undefined; persist(); render(); }
}
async function processQueue() {
  if (running || !enabled) return;
  running = true;
  try {
    while ((active = queue.find(item => item.state === 'queued' && item.file))) {
      message(`Cargando ${active.fileName}. Las demás láminas seguirán en orden.`);
      await uploadItem(active);
    }
    active = undefined;
    const pending = queue.filter(item => !['done', 'cancelled', 'invalid'].includes(item.state));
    const invalid = queue.some(item => item.state === 'invalid');
    message(pending.length ? 'Hay cargas pendientes. Reintenta o selecciona los mismos archivos para continuar.' : invalid ? 'Proceso terminado. Revisa los archivos rechazados; las cargas completadas están en el catálogo.' : queue.some(item => item.state === 'done') ? 'Carga terminada. Las láminas ya están disponibles en el catálogo.' : 'No hay cargas pendientes.', invalid);
  } finally { active = undefined; running = false; render(); }
}
$('upload-choose').addEventListener('click', () => $('cloud-file').click());
$('cloud-file').addEventListener('change', event => addFiles(Array.from(event.target.files)));
let dragDepth = 0;
const zone = $('upload-dropzone');
zone.addEventListener('dragenter', event => { event.preventDefault(); dragDepth++; if (enabled) zone.classList.add('dragging'); });
zone.addEventListener('dragover', event => { event.preventDefault(); event.dataTransfer.dropEffect = enabled ? 'copy' : 'none'; });
zone.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; zone.classList.remove('dragging'); } });
zone.addEventListener('drop', event => { event.preventDefault(); dragDepth = 0; zone.classList.remove('dragging'); addFiles(Array.from(event.dataTransfer.files)); });
window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', event => event.preventDefault());
$('upload-retry').addEventListener('click', () => {
  for (const item of queue) if (item.file && ['paused', 'error'].includes(item.state)) item.state = 'queued';
  render(); void processQueue();
});
$('upload-clear').addEventListener('click', () => {
  for (let i = queue.length - 1; i >= 0; i--) if (['done', 'cancelled', 'invalid'].includes(queue[i].state)) { queue[i].row?.remove(); queue.splice(i, 1); }
  render();
});
window.addEventListener('beforeunload', event => { if (running) { event.preventDefault(); event.returnValue = ''; } });
$('logout').addEventListener('click', async () => {
  if (running) { message('Pausa las cargas antes de cerrar sesión.', true); return; }
  const response = await fetch('/auth/logout', { method: 'POST' });
  if (response.ok) location.replace(loginUrl());
});
restore(); render();
fetch('/auth/status').then(response => response.ok ? response.json() : null).then(status => { $('logout').hidden = !status?.enabled; }).catch(() => {});
try {
  const response = await fetch('/api/cases');
  if (response.status === 401) { location.replace(loginUrl()); throw new Error('Inicia sesión para continuar.'); }
  if (!response.ok) throw new Error('No se pudo comprobar la disponibilidad de la carga. Recarga la página.');
  const data = await response.json(); enabled = Boolean(data.uploadsEnabled); limit = data.maxUploadBytes;
  $('upload-choose').disabled = $('cloud-file').disabled = !enabled;
  $('upload-limit').textContent = `Archivos .svs de hasta ${formatSize(limit)} cada uno. Se guardan sin conversión.`;
  message(enabled ? queue.length ? 'Selecciona los mismos archivos para reanudar las cargas pendientes.' : 'Elige tus láminas. La carga comenzará automáticamente.' : 'La carga no está habilitada en este entorno. Configura el acceso de escritura a Google Cloud para activarla.', !enabled);
  render();
} catch (error) { message(error.message, true); }
