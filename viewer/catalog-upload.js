import { uploadFile, formatUploadSize as formatSize } from './upload.js';

// Cola de cargas iniciadas desde el catálogo: los archivos se suben a la carpeta
// donde se soltaron, sin abrir la pantalla de carga separada.
const storageKey = 'wsi-pending-uploads-v2';
const finished = state => ['done', 'cancelled', 'invalid'].includes(state);

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (className) element.className = className;
  return element;
}

export function createCatalogUploads({ container, onComplete }) {
  const queue = [];
  let running = false, active, limit = 0;

  // Guarda las cargas pendientes junto a las de la pantalla de carga, para que
  // puedan reanudarse allí si esta ventana se cierra.
  function persist() {
    try {
      const own = item => saved => (item.id && saved.id === item.id) || (saved.fileName === item.fileName && saved.sizeBytes === item.sizeBytes);
      let saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
      if (!Array.isArray(saved)) saved = [];
      saved = saved.filter(entry => !queue.some(item => own(item)(entry)));
      for (const item of queue) if (item.id && !finished(item.state)) saved.push({
        fileName: item.fileName, sizeBytes: item.sizeBytes, fingerprint: item.fingerprint,
        crc32c: item.crc32c, id: item.id, title: item.title, folderId: item.folderId ?? null,
      });
      if (saved.length) localStorage.setItem(storageKey, JSON.stringify(saved));
      else localStorage.removeItem(storageKey);
    } catch { /* La carga continúa aunque el navegador no permita guardarla. */ }
  }
  function render() {
    container.hidden = !queue.length;
    for (const item of queue) {
      if (!item.row) {
        item.row = node('li', '', 'catalog-upload');
        const head = node('div', '', 'catalog-upload-head'), info = node('div', '', 'catalog-upload-info');
        info.append(node('strong', item.fileName), node('small', `${formatSize(item.sizeBytes)} · ${item.destination}`));
        item.actions = node('div', '', 'catalog-upload-actions');
        head.append(info, item.actions);
        item.progress = node('progress'); item.progress.max = 100;
        item.progress.setAttribute('aria-label', `Progreso de ${item.fileName}`);
        item.note = node('p', '', 'catalog-upload-status');
        item.row.append(head, item.progress, item.note); container.append(item.row);
      }
      item.row.dataset.state = item.state;
      item.note.textContent = item.noteText || 'En espera';
      item.progress.value = item.percent || 0;
      item.progress.hidden = !['uploading', 'done', 'paused', 'error'].includes(item.state);
      if (item.actionState === item.state) continue;
      item.actionState = item.state;
      item.actions.replaceChildren();
      const action = (label, callback) => {
        const element = node('button', label, 'button button-secondary'); element.type = 'button';
        element.addEventListener('click', callback); item.actions.append(element);
      };
      if (['paused', 'error'].includes(item.state) && item.file) action('Reanudar', () => { item.state = 'queued'; render(); void process(); });
      if (!finished(item.state)) action('Cancelar', () => stop(item));
      else action('Quitar', () => { item.row.remove(); queue.splice(queue.indexOf(item), 1); render(); });
    }
  }
  function stop(item) {
    item.cancelled = true;
    if (active === item) { item.controller.abort(); item.checking?.cancel(); return; }
    item.state = 'cancelled'; item.noteText = 'Carga cancelada.'; item.file = undefined;
    persist(); render();
  }
  async function run(item) {
    item.controller = new AbortController();
    const update = (text, percent) => { item.noteText = text; if (percent !== undefined) item.percent = percent; render(); };
    try {
      item.state = 'checking';
      await uploadFile(item, { limit, signal: item.controller.signal, update,
        onChecking: checking => { item.checking = checking; },
        onPrepared: () => { item.state = 'uploading'; persist(); } });
      item.state = 'done'; item.file = undefined;
      update(`Completada · Disponible en «${item.destination}».`, 100);
      await onComplete?.();
    } catch (error) {
      item.state = item.cancelled ? 'cancelled' : error.invalid ? 'invalid' : 'error';
      update(item.cancelled ? 'Carga cancelada.' : error.message);
      if (item.state !== 'error') item.file = undefined;
    } finally { item.checking = undefined; persist(); render(); }
  }
  async function process() {
    if (running) return;
    running = true;
    try { while ((active = queue.find(item => item.state === 'queued' && item.file))) await run(active); }
    finally { active = undefined; running = false; render(); }
  }
  window.addEventListener('beforeunload', event => { if (running) { event.preventDefault(); event.returnValue = ''; } });

  return {
    get busy() { return running; },
    setLimit(value) { limit = value; },
    add(files, folderId, destination) {
      for (const file of files) {
        if (queue.some(item => item.file === file || (item.file && item.fileName === file.name && item.sizeBytes === file.size && !finished(item.state)))) continue;
        queue.push({ file, fileName: file.name, sizeBytes: file.size, title: file.name.replace(/\.svs$/i, '').slice(0, 160),
          folderId, destination, state: 'queued', noteText: 'En espera' });
      }
      render(); void process();
    },
  };
}
