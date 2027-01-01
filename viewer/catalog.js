import './catalog.css';
import { loginUrl } from './session.js';
import { CATALOG_ORDERS, catalogDate, catalogSize, compareCatalog } from './catalog-order.js';
import { createCatalogUploads } from './catalog-upload.js';
import { setupTrash } from './trash.js';
import { prepareThumbnails, loadThumbnail, supportsThumbnail } from './catalog-thumbnails.js';

const $ = id => document.getElementById(id);
const text = (tag, value, className) => {
  const node = document.createElement(tag); node.textContent = value;
  if (className) node.className = className;
  return node;
};
const button = (label, action, className = 'button button-secondary') => {
  const node = text('button', label, className); node.type = 'button'; node.addEventListener('click', action); return node;
};
export const belongsToFolder = (item, id) => (item.folderIds ?? [item.folderId ?? null]).includes(id);
const dateFormat = new Intl.DateTimeFormat('es', { day: '2-digit', month: 'short', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' });
const numberFormat = new Intl.NumberFormat('es', { maximumFractionDigits: 2 });
function fileSize(bytes) {
  if (bytes === null) return '—';
  const unit = Math.min(4, Math.floor(Math.log10(Math.max(1, bytes)) / 3));
  return `${numberFormat.format(bytes / 1000 ** unit)} ${['B', 'KB', 'MB', 'GB', 'TB'][unit]}`;
}
function icon(folder) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  svg.classList.add(folder ? 'folder-icon' : 'catalog-file-icon');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', folder ? 'M3 5a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z' : 'M5 2a3 3 0 0 0-3 3v14a3 3 0 0 0 3 3h14a3 3 0 0 0 3-3V5a3 3 0 0 0-3-3ZM5 17l4-5 3 3 3-4 4 6Z');
  path.setAttribute('fill', 'currentColor'); path.setAttribute('fill-rule', 'evenodd');
  svg.append(path); return svg;
}

export function setupCatalog({ openCase, openFolder, refresh, onNavigate }) {
  const scope = /^\/folders\/([a-f0-9-]{36})\/?$/.exec(location.pathname)?.[1] ?? null;
  let current = new URLSearchParams(location.search).get('folder') || scope;
  let folders = [], cases = [], orderedFolderCases = [], enabled = false, uploadsEnabled = false, selectedId, action;
  // Clave de un enlace compartido: se conserva en las direcciones para que recargar siga funcionando.
  const shareKey = /^[a-f0-9]{32}$/.test(new URLSearchParams(location.search).get('key') || '') ? new URLSearchParams(location.search).get('key') : null;
  let canPrepare = false;
  let sharedView = false, shareTarget, sharingEnabled = false;
  let dragged, dropTarget, moving = false, ignoreClickUntil = 0;
  const dragType = 'application/x-wsi-catalog-slide';
  const requestedOrder = new URLSearchParams(location.search).get('sort');
  if (CATALOG_ORDERS.includes(requestedOrder)) $('catalog-sort').value = requestedOrder;
  $('catalog-search').value = new URLSearchParams(location.search).get('q') || '';
  const independent = Boolean(scope);
  document.body.classList.toggle('folder-only', independent);
  if (independent) {
    document.querySelector('.app-header h1').textContent = 'Carpeta de láminas';
    $('portal-link').hidden = false;
  }
  const find = id => folders.find(folder => folder.id === id);
  function ancestry(id) {
    const result = [], seen = new Set();
    while (id && !seen.has(id)) {
      seen.add(id); const folder = find(id); if (!folder) break;
      result.unshift(folder); id = folder.parentId;
    }
    return result;
  }
  function inScope(id) { return !scope || ancestry(id).some(folder => folder.id === scope); }
  function validCurrent() { return (!current || Boolean(find(current))) && inScope(current); }
  const itemFolders = item => [...new Set(item.folderIds ?? [item.folderId ?? null])]
    .filter(id => (id === null || find(id)) && inScope(id));
  const sourceFolder = item => belongsToFolder(item, current) ? current : itemFolders(item)[0];
  const fullPath = id => ['Láminas', ...ancestry(id).map(folder => folder.name)].join(' / ');
  const displayPath = id => scope ? ancestry(id).slice(ancestry(id).findIndex(folder => folder.id === scope)).map(folder => folder.name).join(' / ') : fullPath(id);
  const normalUrl = id => id ? `/?folder=${encodeURIComponent(id)}` : '/';
  function urlFor(id, query = $('catalog-search').value.trim()) {
    const url = new URL(scope ? `/folders/${scope}${id !== scope ? `?folder=${encodeURIComponent(id)}` : ''}` : normalUrl(id), location.origin);
    if ($('catalog-sort').value !== 'name') url.searchParams.set('sort', $('catalog-sort').value);
    if (query) url.searchParams.set('q', query);
    if (shareKey) url.searchParams.set('key', shareKey);
    return url.pathname + url.search;
  }
  function navigate(id, push = true, query = '') {
    current = id;
    $('catalog-search').value = query;
    if (push) history.pushState({}, '', urlFor(id));
    onNavigate?.(); render();
  }
  async function request(path, body, method) {
    const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (response.status === 401) { location.assign(loginUrl()); throw new Error('Inicia sesión para continuar.'); }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo guardar el cambio.');
    return result;
  }
  async function save(path, body, method) { const result = await request(path, body, method); await refresh(); return result; }
  const trash = setupTrash({ save, sourceFolder, displayPath, dragStatus, formatBytes: fileSize });
  function dragStatus(message, error = false) {
    $('catalog-status').textContent = message;
    $('catalog-status').classList.toggle('catalog-status-error', error);
  }
  // Selección múltiple de láminas: Ctrl/Cmd+clic, Mayús+clic o recuadro desde un espacio vacío.
  const selection = new Set();
  let selectionAnchor, marquee;
  const caseRows = () => [...$('case-list').querySelectorAll('.catalog-row')];
  function paintSelection() {
    for (const row of caseRows()) {
      const selected = selection.has(row.dataset.id);
      row.classList.toggle('catalog-selected', selected); row.setAttribute('aria-selected', String(selected));
    }
    if (!dragged && !moving && selection.size > 1) dragStatus(`${selection.size} láminas seleccionadas. Arrástralas a una carpeta para moverlas.`);
    else if (!dragged && !moving && $('catalog-status').dataset.selection) dragStatus('');
    $('catalog-status').dataset.selection = selection.size > 1 ? '1' : '';
  }
  function clearSelection() { if (selection.size) { selection.clear(); paintSelection(); } }
  $('case-list').addEventListener('click', event => {
    const entry = event.target.closest('.case-button');
    if (!entry || !(event.ctrlKey || event.metaKey || event.shiftKey)) { if (entry) clearSelection(); return; }
    event.preventDefault(); event.stopPropagation();
    const id = entry.dataset.id, ids = caseRows().map(row => row.dataset.id);
    if (event.shiftKey && selectionAnchor && ids.includes(selectionAnchor)) {
      const [from, to] = [ids.indexOf(selectionAnchor), ids.indexOf(id)].sort((a, b) => a - b);
      if (!event.ctrlKey && !event.metaKey) selection.clear();
      ids.slice(from, to + 1).forEach(value => selection.add(value));
    } else {
      if (selection.has(id)) selection.delete(id); else selection.add(id);
      selectionAnchor = id;
    }
    paintSelection();
  }, true);
  // El recuadro puede empezar en cualquier espacio vacío de la página, también en el fondo gris.
  document.addEventListener('mousedown', event => {
    if (event.button !== 0 || moving || event.clientX >= document.documentElement.clientWidth || event.clientY >= document.documentElement.clientHeight) return;
    if (event.target.closest('button, a, input, select, summary, details, label, dialog, [draggable=true], .app-header, .location-bar, .catalog-columns, #catalog-uploads, .catalog-row-actions, .catalog-locations, #error')) return;
    event.preventDefault(); closeMenus();
    marquee = { x: event.clientX, y: event.clientY, base: event.ctrlKey || event.metaKey ? new Set(selection) : new Set(), box: null };
  });
  document.addEventListener('mousemove', event => {
    if (!marquee) return;
    const left = Math.min(marquee.x, event.clientX), top = Math.min(marquee.y, event.clientY);
    const width = Math.abs(event.clientX - marquee.x), height = Math.abs(event.clientY - marquee.y);
    if (!marquee.box && width + height < 5) return;
    if (!marquee.box) { marquee.box = text('div', '', 'catalog-marquee'); document.body.append(marquee.box); }
    Object.assign(marquee.box.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    selection.clear(); marquee.base.forEach(id => selection.add(id));
    for (const row of caseRows()) {
      const box = row.getBoundingClientRect();
      if (box.right > left && box.left < left + width && box.bottom > top && box.top < top + height) selection.add(row.dataset.id);
    }
    paintSelection();
  });
  document.addEventListener('mouseup', () => {
    if (!marquee) return;
    if (marquee.box) { marquee.box.remove(); ignoreClickUntil = performance.now() + 300; }
    else if (!marquee.base.size) clearSelection();
    marquee = undefined;
  });
  function clearDrag() {
    dragged?.rows.forEach(row => row.classList.remove('catalog-dragging'));
    dropTarget?.classList.remove('catalog-drop-target');
    dropTarget = undefined; dragged = undefined;
    $('catalog-panel').classList.remove('catalog-drag-active');
  }
  function movable(entry, destination) {
    const item = cases.find(value => value.id === entry.id);
    return item?.mode === 'gcs' && belongsToFolder(item, entry.sourceFolderId) && destination !== entry.sourceFolderId;
  }
  function canDrop(destination, transfer) {
    return Boolean(dragged && !moving && enabled && validCurrent() &&
      transfer?.types.includes(dragType) && dragged.items.some(entry => movable(entry, destination)) &&
      (destination === null || find(destination)) && inScope(destination));
  }
  const dragLabel = () => dragged.items.length === 1 ? `«${dragged.items[0].title}»` : `${dragged.items.length} láminas`;
  function dropDestination(node, destination) {
    node.addEventListener('dragover', event => {
      if (!canDrop(destination(), event.dataTransfer)) return;
      event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move';
      if (dropTarget !== node) {
        dropTarget?.classList.remove('catalog-drop-target');
        dropTarget = node; node.classList.add('catalog-drop-target');
        dragStatus(`Suelta para mover ${dragLabel()} a «${displayPath(destination())}».`);
      }
    });
    node.addEventListener('dragleave', event => {
      if (node.contains(event.relatedTarget) || dropTarget !== node) return;
      node.classList.remove('catalog-drop-target'); dropTarget = undefined;
      if (dragged) dragStatus(`Arrastra ${dragged.items.length === 1 ? 'la lámina' : `las ${dragged.items.length} láminas`} a una carpeta o a la ruta superior.`);
    });
    node.addEventListener('drop', async event => {
      if (!dragged) return;
      event.preventDefault(); event.stopPropagation();
      const target = destination();
      if (!canDrop(target, event.dataTransfer)) { clearDrag(); dragStatus(''); return; }
      const items = dragged.items.filter(entry => movable(entry, target)), destinationName = displayPath(target);
      moving = true; clearDrag(); ignoreClickUntil = performance.now() + 300;
      $('catalog-panel').setAttribute('aria-busy', 'true');
      const failed = [];
      try {
        for (const [index, { id, title, sourceFolderId }] of items.entries()) {
          dragStatus(items.length === 1 ? `Moviendo «${title}»…` : `Moviendo ${index + 1} de ${items.length} láminas…`);
          try { await request(`/api/cases/${encodeURIComponent(id)}`, { folderId: target, sourceFolderId }, 'PATCH'); selection.delete(id); }
          catch (error) { failed.push({ title, error }); }
        }
        await refresh().catch(() => {});
        if (items.length === 1) dragStatus(failed.length ? `No se pudo mover «${failed[0].title}». ${failed[0].error.message}` : `«${items[0].title}» movida a «${destinationName}».`, failed.length > 0);
        else if (!failed.length) dragStatus(`${items.length} láminas movidas a «${destinationName}».`);
        else dragStatus(`Se movieron ${items.length - failed.length} de ${items.length} láminas a «${destinationName}». No se pudo mover ${failed.map(entry => `«${entry.title}»`).join(', ')}. ${failed[0].error.message}`, true);
      } finally { moving = false; $('catalog-panel').removeAttribute('aria-busy'); paintSelection(); }
    });
  }
  function draggableSlide(row, entry, item) {
    if (!enabled || !validCurrent() || item.mode !== 'gcs') return;
    entry.draggable = true;
    entry.setAttribute('aria-describedby', 'catalog-drag-hint');
    row.addEventListener('click', event => {
      if ((dragged || performance.now() < ignoreClickUntil) && event.target.closest('.case-button')) {
        event.preventDefault(); event.stopPropagation();
      }
    }, true);
    row.addEventListener('dragstart', event => {
      if (moving || !event.dataTransfer || event.target.closest('.catalog-row-actions, .catalog-locations')) { event.preventDefault(); return; }
      closeMenus();
      const group = selection.has(item.id) && selection.size > 1
        ? cases.filter(value => selection.has(value.id) && value.mode === 'gcs') : [item];
      if (!selection.has(item.id)) clearSelection();
      const rows = caseRows().filter(value => group.some(entry => entry.id === value.dataset.id));
      dragged = { items: group.map(value => ({ id: value.id, title: value.title || value.id, sourceFolderId: sourceFolder(value) })), rows };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(dragType, group.map(value => value.id).join('\n'));
      event.dataTransfer.setData('text/plain', dragged.items.map(value => value.title).join('\n'));
      if (group.length > 1) {
        const badge = text('div', `${group.length} láminas`, 'catalog-drag-badge'); document.body.append(badge);
        event.dataTransfer.setDragImage(badge, 16, 16); setTimeout(() => badge.remove());
      } else event.dataTransfer.setDragImage(row, 20, row.clientHeight / 2);
      rows.forEach(value => value.classList.add('catalog-dragging')); $('catalog-panel').classList.add('catalog-drag-active');
      const sources = [...new Set(dragged.items.map(value => value.sourceFolderId))];
      dragStatus(group.length === 1 ? `Arrastra la lámina desde «${displayPath(dragged.items[0].sourceFolderId)}» a una carpeta o a la ruta superior.`
        : `Arrastra las ${group.length} láminas${sources.length === 1 ? ` desde «${displayPath(sources[0])}»` : ''} a una carpeta o a la ruta superior.`);
    });
    row.addEventListener('dragend', () => {
      const cancelled = Boolean(dragged);
      clearDrag(); ignoreClickUntil = performance.now() + 300;
      if (cancelled && !moving) dragStatus('');
    });
  }
  dropDestination($('folder-up'), () => find(current)?.parentId ?? null);
  // Los archivos arrastrados desde el equipo se cargan en la carpeta abierta.
  const uploads = createCatalogUploads({ container: $('catalog-uploads'), onComplete: () => refresh() });
  const hasFiles = event => !dragged && Boolean(event.dataTransfer?.types.includes('Files'));
  const canUploadHere = () => uploadsEnabled && validCurrent() && !$('catalog-search').value.trim();
  function uploadHere(files) {
    if (!files.length || !canUploadHere()) return;
    uploads.add(files, current, displayPath(current) || 'Láminas');
    dragStatus(`Cargando ${files.length === 1 ? `«${files[0].name}»` : `${files.length} archivos`} en «${displayPath(current) || 'Láminas'}».`);
  }
  let fileDepth = 0;
  const endFileDrag = () => { fileDepth = 0; $('catalog-panel').classList.remove('catalog-file-drop'); };
  $('catalog-panel').addEventListener('dragenter', event => {
    if (!hasFiles(event)) return;
    event.preventDefault(); fileDepth++;
    if (!canUploadHere()) return;
    $('catalog-panel').dataset.dropLabel = `Suelta para cargar en «${displayPath(current) || 'Láminas'}»`;
    $('catalog-panel').classList.add('catalog-file-drop');
  });
  $('catalog-panel').addEventListener('dragleave', event => {
    if (hasFiles(event) && --fileDepth <= 0) endFileDrag();
  });
  $('catalog-panel').addEventListener('dragover', event => {
    if (hasFiles(event)) { event.preventDefault(); event.dataTransfer.dropEffect = canUploadHere() ? 'copy' : 'none'; }
    if (dragged && !dropTarget && event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  });
  $('catalog-panel').addEventListener('drop', event => {
    if (hasFiles(event)) { event.preventDefault(); endFileDrag(); uploadHere(Array.from(event.dataTransfer.files)); }
    if (dragged) { event.preventDefault(); clearDrag(); dragStatus(''); }
  });
  // Evita que el navegador abra el archivo si se suelta fuera del panel.
  window.addEventListener('dragover', event => { if (hasFiles(event)) event.preventDefault(); });
  window.addEventListener('drop', event => { if (hasFiles(event)) { event.preventDefault(); endFileDrag(); } });
  $('upload-here').addEventListener('click', () => { $('new-menu').open = false; $('upload-here-file').click(); });
  $('upload-here-file').addEventListener('change', event => { uploadHere(Array.from(event.target.files)); event.target.value = ''; });
  const shareUrl = folder => `${location.origin}/folders/${folder.id}?key=${folder.shareKey}`;
  const shareStatus = (message, error = false) => {
    $('share-status').textContent = message; $('share-status').classList.toggle('catalog-status-error', error);
  };
  function renderShare() {
    const folder = find(shareTarget);
    if (!folder) { $('share-dialog').close(); return; }
    $('share-title').textContent = `Compartir «${folder.name}»`;
    $('share-off').hidden = Boolean(folder.shareKey); $('share-on').hidden = !folder.shareKey;
    $('share-names').checked = $('share-names').defaultChecked;
    $('share-names-state').textContent = folder.shareNames === true
      ? 'Este enlace muestra los nombres del catálogo, incluidos los cambios posteriores.'
      : 'Este enlace oculta los nombres de las láminas. Para mostrarlos, revoca el enlace y genera uno nuevo.';
    $('share-link').value = folder.shareKey ? shareUrl(folder) : '';
    $('share-revoke').textContent = 'Revocar enlace'; delete $('share-revoke').dataset.confirm;
  }
  function showShare(folder) {
    closeMenus(); shareTarget = folder.id; shareStatus(''); renderShare(); $('share-dialog').showModal();
    (folder.shareKey ? $('share-copy') : $('share-create')).focus();
  }
  async function shareChange(method, done) {
    const buttons = [$('share-create'), $('share-copy'), $('share-revoke'), $('share-names')];
    const options = method === 'POST' ? { showNames: $('share-names').checked } : undefined;
    buttons.forEach(node => { node.disabled = true; });
    try { await save(`/api/folders/${encodeURIComponent(shareTarget)}/share`, options, method); renderShare(); shareStatus(done); }
    catch (error) { shareStatus(error.message, true); }
    finally { buttons.forEach(node => { node.disabled = false; }); }
  }
  $('folder-share').addEventListener('click', () => { $('folder-menu').open = false; if (find(current)) showShare(find(current)); });
  $('share-create').addEventListener('click', async () => {
    await shareChange('POST', 'Enlace generado. Cópialo y envíalo a quien quieras darle acceso.');
    if (!$('share-on').hidden) { $('share-copy').focus(); $('share-link').select(); }
  });
  $('share-copy').addEventListener('click', async () => {
    const link = $('share-link').value;
    try { await navigator.clipboard.writeText(link); }
    catch { $('share-link').select(); document.execCommand('copy'); }
    shareStatus('Enlace copiado al portapapeles.');
  });
  $('share-link').addEventListener('focus', () => $('share-link').select());
  $('share-revoke').addEventListener('click', () => {
    if (!$('share-revoke').dataset.confirm) {
      $('share-revoke').dataset.confirm = '1'; $('share-revoke').textContent = 'Sí, revocar: el enlace dejará de funcionar';
      shareStatus('Pulsa de nuevo para confirmar. Quien tenga el enlace perderá el acceso.'); return;
    }
    void shareChange('DELETE', 'Enlace revocado. Ya no permite abrir la carpeta. Puedes generar uno nuevo cuando quieras.');
  });
  $('share-close').addEventListener('click', () => $('share-dialog').close());
  function showDialog(kind, item) {
    const sourceFolderId = kind === 'move-case' ? sourceFolder(item) : current;
    action = { kind, item, sourceFolderId };
    const moving = kind.startsWith('move') || kind === 'link-case', creating = kind === 'create';
    $('catalog-dialog-title').textContent = moving ? `${kind === 'link-case' ? 'Agregar acceso a' : 'Mover'} «${item.name || item.title}»` : creating ? 'Nueva carpeta' : 'Renombrar';
    $('catalog-name-label').hidden = moving; $('catalog-name').required = !moving;
    $('catalog-destination-label').hidden = !moving;
    $('catalog-name').value = creating ? '' : item.name || item.title;
    $('catalog-dialog-error').textContent = '';
    $('catalog-dialog-note').textContent = kind === 'link-case' ? 'Crea un acceso a la misma lámina; no duplica el archivo.' : kind === 'rename-case' ? 'El nombre se actualiza en todas las carpetas que contienen esta lámina.' : kind === 'move-case' ? `Mueve el acceso desde «${displayPath(sourceFolderId)}». Se conservan los accesos de otras carpetas.` : '';
    $('catalog-destination').replaceChildren();
    const choices = [{ id: null, path: 'Láminas' }, ...folders.map(folder => ({ id: folder.id, path: fullPath(folder.id) }))];
    for (const choice of choices.sort((a, b) => a.path.localeCompare(b.path, 'es'))) {
      if (kind === 'move-folder' && ancestry(choice.id).some(folder => folder.id === item.id)) continue;
      if (kind === 'link-case' && belongsToFolder(item, choice.id)) continue;
      const option = text('option', choice.path); option.value = choice.id || ''; $('catalog-destination').append(option);
    }
    if (kind !== 'link-case') $('catalog-destination').value = (kind === 'move-folder' ? item.parentId : sourceFolderId) || '';
    $('catalog-dialog').showModal();
    (moving ? $('catalog-destination') : $('catalog-name')).focus();
  }
  $('catalog-dialog-cancel').addEventListener('click', () => $('catalog-dialog').close());
  $('catalog-dialog-form').addEventListener('submit', async event => {
    event.preventDefault(); if (!action) return;
    $('catalog-dialog-save').disabled = true;
    $('catalog-dialog-error').textContent = '';
    try {
      const { kind, item, sourceFolderId } = action, title = $('catalog-name').value.trim(), destination = $('catalog-destination').value || null;
      if (kind === 'create') await save('/api/folders', { name: title, parentId: current }, 'POST');
      else if (kind === 'rename-folder') await save(`/api/folders/${item.id}`, { name: title }, 'PATCH');
      else if (kind === 'move-folder') await save(`/api/folders/${item.id}`, { parentId: destination }, 'PATCH');
      else {
        const change = kind === 'move-case' ? { folderId: destination, sourceFolderId } : kind === 'link-case' ? { addFolderId: destination } : { title };
        await save(`/api/cases/${encodeURIComponent(item.id)}`, change, 'PATCH');
      }
      $('catalog-dialog').close(); $('catalog-status').textContent = 'Cambio guardado.';
    } catch (error) { $('catalog-dialog-error').textContent = error.message; }
    finally { $('catalog-dialog-save').disabled = false; }
  });
  $('folder-create').addEventListener('click', () => showDialog('create'));
  $('folder-rename').addEventListener('click', () => showDialog('rename-folder', find(current)));
  $('folder-up').addEventListener('click', () => navigate(find(current)?.parentId ?? null));
  $('folder-open-all').addEventListener('click', () => openFolder(orderedFolderCases, current));
  $('catalog-search').addEventListener('input', () => {
    history.replaceState({}, '', urlFor(current)); render();
  });
  function setOrder(order) {
    $('catalog-sort').value = order;
    history.replaceState({}, '', urlFor(current)); render();
  }
  $('catalog-sort').addEventListener('change', () => setOrder($('catalog-sort').value));
  document.querySelectorAll('[data-sort]').forEach(header => header.addEventListener('click', () => {
    const key = header.dataset.sort, order = $('catalog-sort').value;
    setOrder(order === key ? key === 'name' ? 'name-desc' : `${key}-asc` : key);
  }));
  // Abrir una lámina carga toda su carpeta en el visor, comenzando en la lámina elegida.
  const openSlide = item => openCase(item, item.mode !== 'local' ? sourceFolder(item) : undefined);
  // Vista de tarjetas con miniaturas; se recuerda entre visitas.
  const thumbnailObserver = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    for (const { isIntersecting, target } of entries) if (isIntersecting) { thumbnailObserver.unobserve(target); showThumbnail(target); }
  }, { rootMargin: '200px' }) : null;
  function showThumbnail(frame) {
    const item = cases.find(entry => entry.id === frame.dataset.id);
    if (!item || frame.dataset.loading) return;
    frame.dataset.loading = '1'; frame.classList.add('catalog-thumb-loading');
    loadThumbnail(item).then(url => {
      const missing = () => {
        frame.classList.remove('catalog-thumb-loading');
        frame.classList.add('catalog-thumb-missing');
        frame.title = 'Vista previa no disponible';
      };
      if (!url) return missing();
      const image = document.createElement('img');
      image.alt = ''; image.decoding = 'async';
      image.onerror = missing;
      image.onload = () => {
        frame.classList.remove('catalog-thumb-loading');
        frame.append(image); frame.classList.add('catalog-thumb-ready');
      };
      image.src = url;
    });
  }
  function observeThumbnails() {
    if (!$('catalog-panel').classList.contains('catalog-tiles')) return;
    for (const frame of $('case-list').querySelectorAll('.catalog-thumb[data-id]:not([data-loading])')) {
      if (thumbnailObserver) thumbnailObserver.observe(frame); else showThumbnail(frame);
    }
  }
  function setTiles(tiles) {
    $('catalog-panel').classList.toggle('catalog-tiles', tiles);
    $('catalog-view').setAttribute('aria-pressed', String(tiles));
    $('catalog-view-list').setAttribute('aria-pressed', String(!tiles));
    try { localStorage.setItem('wsi-catalog-view', tiles ? 'tiles' : 'list'); } catch { /* opcional */ }
    observeThumbnails();
  }
  $('catalog-view').addEventListener('click', () => setTiles(true));
  $('catalog-view-list').addEventListener('click', () => setTiles(false));
  try { if (localStorage.getItem('wsi-catalog-view') === 'tiles') setTiles(true); } catch { /* opcional */ }
  window.addEventListener('popstate', () => {
    const query = new URLSearchParams(location.search), order = query.get('sort');
    $('catalog-sort').value = CATALOG_ORDERS.includes(order) ? order : 'name';
    navigate(query.get('folder') || scope, false, query.get('q') || '');
  });
  function closeMenus(except) {
    document.querySelectorAll('.catalog-menu[open]').forEach(menu => { if (menu !== except) menu.open = false; });
  }
  document.querySelectorAll('.header-menu').forEach(menu => menu.addEventListener('toggle', () => { if (menu.open) closeMenus(menu); }));
  document.addEventListener('click', event => {
    // Cerrar el menú al elegir una de sus acciones o al pulsar fuera de él.
    const item = event.target.closest('.catalog-menu-items > *');
    if (item) item.closest('.catalog-menu').open = false;
    else if (!event.target.closest('.catalog-menu')) closeMenus();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const menu = document.querySelector('.catalog-menu[open]');
    if (menu) { event.preventDefault(); menu.open = false; menu.querySelector('summary').focus(); }
    else if (!$('catalog-dialog').open && !dragged) clearSelection();
  });
  function rowActions(item, folder = false) {
    const cell = text('div', '', 'catalog-row-actions'); cell.setAttribute('role', 'cell');
    const menu = text('details', '', 'catalog-menu');
    const summary = text('summary', '⋮'); summary.setAttribute('aria-label', `Más acciones de ${item.name || item.title || item.id}`);
    summary.title = 'Más acciones';
    const actions = text('div', '', 'catalog-menu-items');
    const add = (label, run) => actions.append(button(label, () => { menu.open = false; run(); }, 'catalog-menu-action'));
    if (folder) add('Abrir carpeta', () => navigate(item.id));
    else add('Abrir lámina', () => openSlide(item));
    if (enabled && (folder || item.mode === 'gcs')) {
      add('Renombrar', () => showDialog(folder ? 'rename-folder' : 'rename-case', item));
      add('Mover', () => showDialog(folder ? 'move-folder' : 'move-case', item));
      if (folder && sharingEnabled) add('Compartir…', () => showShare(item));
      if (!folder) add('Agregar a carpeta', () => showDialog('link-case', item));
      if (trash.enabled()) {
        if (!folder && item.folderIds?.length > 1) add('Quitar de esta carpeta', () => trash.confirm(item, 'unlink'));
        add('Enviar a la papelera', () => trash.confirm(item, folder ? 'folder' : 'case'));
      }
    }
    menu.addEventListener('toggle', () => {
      if (!menu.open) return;
      closeMenus(menu);
      const height = actions.scrollHeight, bounds = summary.getBoundingClientRect();
      menu.classList.toggle('opens-up', innerHeight - bounds.bottom < height + 16 && bounds.top > height + 16);
    });
    menu.append(summary, actions); cell.append(menu); return cell;
  }
  function addMetadata(row, item, folder = false) {
    const date = text('div', '', 'catalog-date'); date.setAttribute('role', 'cell');
    const timestamp = catalogDate(item);
    if (timestamp === null) { date.textContent = '—'; date.title = 'Fecha no disponible'; }
    else {
      const time = text('time', ''); time.dateTime = new Date(timestamp).toISOString();
      time.append(text('span', dateFormat.format(timestamp)), text('span', timeFormat.format(timestamp), 'catalog-time'));
      date.title = `${folder ? 'Creada' : 'Cargada'}: ${dateFormat.format(timestamp)}, ${timeFormat.format(timestamp)} (${timeFormat.resolvedOptions().timeZone})`;
      date.append(time);
    }
    const bytes = folder ? null : catalogSize(item), size = text('div', fileSize(bytes), 'catalog-size');
    size.setAttribute('role', 'cell'); size.title = bytes === null ? folder ? 'Carpeta' : 'Tamaño no disponible' : `${bytes.toLocaleString('es')} bytes`;
    row.append(date, size, rowActions(item, folder));
  }
  function addLocations(cell, ids) {
    const locations = text('div', '', 'catalog-locations');
    for (const id of ids) {
      const link = text('a', displayPath(id), 'catalog-location');
      link.href = urlFor(id, ''); link.title = `Abrir carpeta: ${displayPath(id)}`;
      link.setAttribute('aria-label', link.title);
      link.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); navigate(id);
      });
      locations.append(link);
    }
    cell.append(locations);
  }
  function render() {
    const valid = validCurrent(), folder = find(current);
    const normalize = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');
    const search = normalize($('catalog-search').value.trim()), searching = Boolean(search);
    const matches = name => normalize(name).includes(search);
    $('catalog-panel').classList.toggle('catalog-search-results', searching);
    $('folder-create').disabled = !enabled || !valid || searching;
    $('upload-here').disabled = !uploadsEnabled || !valid || searching;
    $('upload-here').title = !uploadsEnabled ? 'La carga no está habilitada en este servidor.' : searching ? 'Borra la búsqueda para cargar láminas aquí.' : 'También puedes arrastrar archivos .svs a la carpeta.';
    $('folder-create').title = !enabled ? 'La gestión de carpetas no está disponible en este servidor.' : !valid ? 'Abre una carpeta válida para crear una subcarpeta.' : searching ? 'Borra la búsqueda para crear una carpeta aquí.' : 'Crear una carpeta aquí';
    $('folder-rename').hidden = !folder || !enabled || !valid || searching;
    $('folder-share').hidden = !folder || !enabled || !valid || searching || sharedView || !sharingEnabled;
    $('folder-share').textContent = folder?.shareKey ? 'Compartida · ver enlace…' : 'Compartir carpeta…';
    $('folder-up').disabled = !folder || current === scope || !valid;
    $('folder-independent').hidden = !folder || !valid || searching;
    $('folder-independent').href = current ? `/folders/${current}` : '/';
    $('catalog-heading').textContent = valid ? searching ? 'Resultados de búsqueda' : folder?.name || 'Láminas' : 'Carpeta no disponible';
    $('catalog-description').textContent = searching ? scope ? 'Buscando en esta carpeta independiente y todas sus subcarpetas.' : 'Buscando en todas las carpetas y subcarpetas del catálogo.' : 'Organiza tus láminas por día, caso o el nombre que prefieras.';
    if (independent) {
      document.querySelector('.app-header h1').textContent = valid ? folder?.name || 'Carpeta de láminas' : 'Carpeta no disponible';
      document.title = `${valid ? folder?.name || 'Carpeta' : 'Carpeta no disponible'} · Visor WSI`;
    }
    $('folder-breadcrumb').replaceChildren();
    const route = ancestry(current), start = scope ? route.findIndex(item => item.id === scope) : 0;
    if (!scope) {
      const root = button('Láminas', () => navigate(null));
      dropDestination(root, () => null); $('folder-breadcrumb').append(root);
    }
    if (valid) for (const item of route.slice(Math.max(0, start))) {
      if ($('folder-breadcrumb').childElementCount) $('folder-breadcrumb').append(text('span', ' / '));
      const crumb = button(item.name, () => navigate(item.id));
      dropDestination(crumb, () => item.id);
      if (item.id === current) crumb.setAttribute('aria-current', 'page');
      $('folder-breadcrumb').append(crumb);
    }
    $('folder-list').replaceChildren(); $('case-list').replaceChildren();
    const order = $('catalog-sort').value, sort = compareCatalog(order);
    for (const key of ['name', 'date', 'size']) {
      const column = $(`column-${key}`), active = order === key || order.startsWith(`${key}-`);
      const ascending = order === 'name' || order.endsWith('-asc');
      column.setAttribute('aria-sort', active ? ascending ? 'ascending' : 'descending' : 'none');
      column.querySelector('.sort-direction').textContent = active ? ascending ? '↑' : '↓' : '';
    }
    const visibleFolders = valid ? folders.filter(item => (searching ? inScope(item.id) : item.parentId === current) && matches(item.name)).sort(sort) : [];
    const folderCases = valid ? cases.filter(item => belongsToFolder(item, current)).sort(sort) : [];
    orderedFolderCases = folderCases;
    $('folder-open-all').disabled = !folderCases.length;
    $('folder-open-all').hidden = searching;
    const visibleCases = valid ? (searching ? cases.filter(item => itemFolders(item).length) : folderCases)
      .filter(item => matches(item.title || item.id)).sort(sort) : [];
    for (const item of visibleFolders) {
      const row = text('div', '', 'catalog-row folder-row'); row.dataset.id = item.id; row.setAttribute('role', 'row');
      const cell = text('div', '', 'catalog-name'); cell.setAttribute('role', 'cell');
      const entry = button('', () => navigate(item.id), 'folder-button');
      entry.title = item.name;
      const count = folders.filter(folder => folder.parentId === item.id).length + cases.filter(slide => belongsToFolder(slide, item.id)).length;
      const label = text('span', '', 'catalog-entry-label'); label.append(text('strong', item.name), text('small', `${item.shareKey ? 'Compartida · ' : ''}${count} elementos`));
      entry.append(icon(true), label); cell.append(entry); row.append(cell); addMetadata(row, item, true);
      if (searching) addLocations(cell, [item.id === scope ? scope : item.parentId]);
      dropDestination(row, () => item.id);
      $('folder-list').append(row);
    }
    const targets = canPrepare ? visibleCases.filter(item => item.mode === 'gcs') : [];
    $('prepare-thumbnails').hidden = !targets.length;
    $('prepare-thumbnails').onclick = () => { closeMenus(); prepareThumbnails(targets, render); };
    for (const item of visibleCases) {
      const row = text('div', '', 'catalog-row');
      row.dataset.id = item.id; row.setAttribute('role', 'row'); row.setAttribute('aria-selected', 'false');
      const cell = text('div', '', 'catalog-name'); cell.setAttribute('role', 'cell');
      const entry = button('', () => openSlide(item), 'case-button'); entry.dataset.id = item.id;
      entry.title = item.title || item.id; entry.setAttribute('aria-label', `Abrir ${item.title || item.id}`);
      entry.classList.toggle('selected', item.id === selectedId);
      const label = text('span', '', 'catalog-entry-label'); label.append(text('strong', item.title || item.id), text('small', item.mode === 'demo' ? 'Demostración' : item.mode === 'local' ? 'Archivo local · sin subir' : item.kind === 'photo' ? 'Fotografía JPEG · Google Cloud' : 'SVS · Google Cloud'));
      const frame = text('span', '', 'catalog-thumb'); frame.append(icon(false));
      if (supportsThumbnail(item)) frame.dataset.id = item.id;
      entry.append(frame, label); cell.append(entry); row.append(cell); addMetadata(row, item);
      if (searching) addLocations(cell, itemFolders(item));
      draggableSlide(row, entry, item);
      $('case-list').append(row);
    }
    observeThumbnails();
    for (const id of [...selection]) if (!visibleCases.some(item => item.id === id)) selection.delete(id);
    paintSelection();
    $('catalog-count').textContent = valid ? `${searching ? 'Resultados: ' : ''}${visibleFolders.length} carpetas · ${visibleCases.length} láminas` : '';
    $('catalog-drag-hint').hidden = !enabled || !valid || !visibleCases.some(item => item.mode === 'gcs');
    $('catalog-empty').hidden = !valid || Boolean(visibleCases.length + visibleFolders.length);
    $('catalog-empty').textContent = searching ? scope ? 'No hay coincidencias en esta carpeta independiente ni en sus subcarpetas.' : 'No hay coincidencias en el catálogo.' : !enabled ? 'Esta carpeta está vacía.' : uploadsEnabled ? 'Esta carpeta está vacía. Arrastra aquí archivos .svs para cargarlos o crea una carpeta.' : 'Esta carpeta está vacía. Crea una carpeta o sube una lámina aquí.';
    $('catalog-status').textContent = valid ? '' : 'La carpeta no existe o no pertenece a esta vista. Abre una carpeta válida desde el portal.';
    $('catalog-status').classList.remove('catalog-status-error');
  }
  return {
    independent,
    get current() { return current; },
    get valid() { return validCurrent(); },
    path: fullPath,
    update(data, id) {
      folders = data.folders || []; cases = data.cases; enabled = Boolean(data.catalogEnabled);
      canPrepare = Boolean(data.canPrepareThumbnails);
      sharingEnabled = Boolean(data.sharingEnabled);
      $('new-menu').hidden = Boolean(data.readOnly);
      if (data.readOnly) {
        $('shared-badge').textContent = 'Solo lectura';
        $('shared-badge').hidden = false;
      }
      trash.update(enabled && !data.shared ? data.trash : null);
      if (data.shared && !sharedView) {
        sharedView = true; document.body.classList.add('shared-view'); $('shared-badge').hidden = false;
        document.querySelector('.app-brand').href = urlFor(data.shared.folderId, '');
      }
      uploadsEnabled = Boolean(data.uploadsEnabled); uploads.setLimit(data.maxUploadBytes || 0); selectedId = id; render();
      if (data.catalogEnabled == null) $('catalog-status').textContent = 'El servidor está usando una versión anterior. Vuelve a abrir Iniciar-visor.cmd para actualizarlo.';
    },
    select(id) { selectedId = id; document.querySelectorAll('.case-button').forEach(node => node.classList.toggle('selected', node.dataset.id === id)); },
    showFolder(id) { if (inScope(id)) navigate(id); },
  };
}
