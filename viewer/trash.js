const $ = id => document.getElementById(id);
const count = (value, one, many) => value + ' ' + (value === 1 ? one : many);
const dates = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' });

export function setupTrash({ save, sourceFolder, displayPath, dragStatus, formatBytes }) {
  let data, busy = false;
  const dialog = $('trash-dialog'), list = $('trash-list'), apply = $('trash-apply');
  const close = $('trash-close'), confirm = $('trash-confirm'), input = confirm.querySelector('input');
  const open = $('trash-open');
  close.onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });

  function show(title, note, label, action) {
    $('trash-title').textContent = title;
    $('trash-note').textContent = note;
    $('trash-error').textContent = '';
    list.replaceChildren();
    confirm.hidden = true;
    close.textContent = action ? 'Cancelar' : 'Cerrar';
    apply.hidden = !action;
    apply.disabled = false;
    apply.textContent = label || '';
    apply.onclick = action ?? null;
    if (!dialog.open) dialog.showModal();
    close.focus();
  }

  async function run(path, body, method, message, stay = false) {
    if (busy) return;
    busy = true;
    for (const btn of dialog.querySelectorAll('button')) btn.disabled = true;
    try {
      await save(path, body, method);
      if (stay) showList();
      else { dialog.close(); dragStatus(message); }
    } catch (error) {
      $('trash-error').textContent = error.message;
    } finally {
      busy = false;
      for (const btn of dialog.querySelectorAll('button')) btn.disabled = false;
    }
  }

  function promptEmpty(revision) {
    show('¿Vaciar la papelera?', (data.purgeCount ? 'Se eliminarán del almacenamiento ' + count(data.purgeCount, 'archivo', 'archivos') + ' (' + formatBytes(data.purgeBytes) + '). Google puede conservar y cobrar una copia recuperable durante unos días.'
      : 'No hay archivos que eliminar del almacenamiento.') + ' Los originales base y los archivos con accesos activos se conservan. Esta acción no se puede deshacer desde el visor.',
      'Eliminar definitivamente', () => {
        if (input.value !== 'VACIAR') { input.focus(); return; }
        run('/api/trash', { revision, confirm: input.value }, 'DELETE', 'Papelera vaciada.');
      });
    confirm.hidden = false;
    input.value = '';
    apply.disabled = true;
    input.oninput = () => { apply.disabled = busy || input.value !== 'VACIAR'; };
    input.focus();
  }

  function showList() {
    const { revision, items, purgeCount, purgeBytes } = data;
    const note = 'Se recupera la ubicación original si todavía existe. Los enlaces revocados no se reactivan.';
    show('Papelera', items.length ? [purgeCount ? 'Ocupa ' + formatBytes(purgeBytes) + ' en ' + count(purgeCount, 'archivo', 'archivos') + '.' : '', note, data.emptyReason].filter(Boolean).join(' ') : 'La papelera está vacía.',
      'Vaciar papelera', items.length && data.canEmpty !== false ? () => promptEmpty(revision) : null);
    close.textContent = 'Cerrar';
    for (const item of items) {
      const row = document.createElement('div'), label = document.createElement('div');
      label.textContent = item.title;
      const info = document.createElement('small');
      info.textContent = [dates.format(new Date(item.deletedAt)), item.kind === 'folder' ? count(item.folders, 'carpeta', 'carpetas') + ' · ' + count(item.files, 'archivo', 'archivos') : item.contents?.[0]?.sizeBytes ? formatBytes(item.contents[0].sizeBytes) : '', item.purging ? 'Vaciado pendiente' : ''].filter(Boolean).join(' · ');
      label.append(info);
      if (item.kind === 'folder' && item.contents?.length) {
        const details = document.createElement('details'), summary = document.createElement('summary'), files = document.createElement('ul');
        summary.textContent = 'Ver contenido';
        for (const file of item.contents) {
          const entry = document.createElement('li');
          entry.textContent = [file.title, file.kind === 'photo' ? 'fotografía' : '', file.sizeBytes ? formatBytes(file.sizeBytes) : ''].filter(Boolean).join(' · ');
          files.append(entry);
        }
        details.append(summary, files); label.append(details);
      }
      row.append(label);
      if (!item.purging) {
        const button = document.createElement('button');
        button.className = 'button button-secondary';
        button.textContent = 'Restaurar';
        button.onclick = () => run('/api/trash/restore', { id: item.id, revision }, 'POST', '', true);
        row.append(button);
      }
      list.append(row);
    }
  }

  open.onclick = showList;
  return {
    enabled: () => Boolean(data),
    update(trash) {
      data = trash;
      open.hidden = !trash;
      if (!trash) { dialog.close(); return; }
      open.textContent = trash.items.length ? 'Papelera (' + trash.items.length + ')' : 'Papelera';
    },
    confirm(item, kind) {
      const unlink = kind === 'unlink';
      const body = { id: item.id, kind, revision: data.revision };
      if (unlink) body.sourceFolderId = sourceFolder(item);
      const note = unlink ? 'Solo se quitará el acceso desde «' + displayPath(body.sourceFolderId) + '». El archivo seguirá en las otras carpetas.'
        : kind === 'folder' ? 'Se incluyen sus subcarpetas y archivos exclusivos. Los accesos en otras carpetas se mantienen. Se revocarán los enlaces de esta carpeta y sus subcarpetas.'
        : 'Se quitará de todas sus ubicaciones. Puedes recuperarlo desde la papelera antes de vaciarla.';
      show((unlink ? '¿Quitar «' : '¿Enviar a la papelera «') + (item.name || item.title || item.id) + '»?', note,
        unlink ? 'Quitar acceso' : 'Enviar a la papelera',
        () => run('/api/trash', body, 'POST', unlink ? 'Acceso quitado.' : 'Enviado a la papelera.'));
    },
  };
}
