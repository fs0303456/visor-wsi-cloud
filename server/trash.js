import { randomUUID } from 'node:crypto';
import { UploadError } from './uploads.js';

const conflict = message => { throw new UploadError(409, message); };
const missing = () => { throw new UploadError(404, 'El elemento ya no está disponible.'); };
const entry = (state, id) => Object.hasOwn(state.entries, id) ? state.entries[id] : {};
function setEntry(state, id, value) {
  Object.defineProperty(state.entries, id, { value, enumerable: true, configurable: true, writable: true });
}

export function activeCases(state, cases) {
  const ids = new Set([null, ...state.folders.map(folder => folder.id)]);
  return cases.flatMap(item => {
    const fields = entry(state, item.id);
    if (fields.trashed) return [];
    const result = { ...item, ...fields };
    // Una carga puede finalizar después de eliminar su destino.
    const locations = (result.folderIds ?? [result.folderId ?? null]).filter(id => ids.has(id));
    return [{ ...result, folderIds: locations.length ? locations : [null], folderId: locations[0] ?? null }];
  });
}

// Cargas que el vaciado borra del almacenamiento. Excluye originales base y archivos que otro caso usa.
function purgeFiles(list, cases, base) {
  const byId = new Map(cases.map(item => [item.id, item]));
  const originals = new Set(base.map(item => item.id));
  const occupied = new Set(base.map(item => item.slide));
  const seen = new Set();
  for (const item of cases) {
    if (seen.has(item.slide)) occupied.add(item.slide);
    seen.add(item.slide);
    for (const image of item.images ?? []) occupied.add(image);
  }
  const files = [];
  for (const record of list) {
    for (const link of record.links) {
      if (!link.exclusive) continue;
      const item = byId.get(link.id);
      if (!item) conflict('Faltan datos del catálogo. Revisa la configuración antes de vaciar.');
      if (originals.has(item.id) || occupied.has(item.slide)) continue;
      const photo = item.kind === 'photo';
      const uuid = item.id.slice(photo ? 5 : 4);
      const expected = photo ? 'slides/uploads/photos/' + uuid + '.jpg' : 'slides/uploads/' + uuid + '.svs';
      if (!item.id.startsWith(photo ? 'FOTO-' : 'SVS-') || !/^[a-f0-9-]{36}$/.test(uuid) ||
          item.slide !== expected || !/^\d+$/.test(item.generation)) continue;
      files.push({ path: expected, generation: String(item.generation), sizeBytes: item.sizeBytes ?? 0 });
    }
  }
  return files;
}

function requireDelete(files, canDelete) {
  if (files.length && !canDelete) conflict('El borrado definitivo de archivos está desactivado en este servidor. Para activarlo, ejecuta en Cloud Shell: npm run papelera -- --modo activar');
}

export function trashSummary(state, generation, cases, base, canDelete) {
  let emptyReason, files = [];
  const byId = new Map(cases.map(item => [item.id, item]));
  if (base && state.trash?.length) {
    try { files = purgeFiles(state.trash, cases, base); requireDelete(files, canDelete); }
    catch (error) {
      if (!(error instanceof UploadError)) throw error;
      emptyReason = error.message;
    }
  }
  return { canEmpty: !emptyReason, emptyReason, revision: String(generation),
    purgeCount: files.length, purgeBytes: files.reduce((total, file) => total + file.sizeBytes, 0), items: (state.trash ?? []).map(({ id, kind, title, deletedAt, folders, links, purging }) =>
    ({ id, kind, title, deletedAt, folders: folders.length, files: links.filter(link => link.exclusive).length, purging,
      contents: links.filter(link => link.exclusive).map(link => {
        const item = byId.get(link.id);
        return { title: entry(state, link.id).title || item?.title || link.id, kind: item?.kind === 'photo' ? 'photo' : 'slide', sizeBytes: item?.sizeBytes ?? null };
      }) })) };
}

export function createTrash({ mutate, objects, requireFolder, uniqueName }) {
  function checkRevision(input, generation) {
    if (input?.revision !== String(generation)) conflict('El catálogo cambió. Actualiza la página antes de continuar.');
  }

  return {
    async trash(input, cases) {
      return mutate((state, generation) => {
        checkRevision(input, generation);
        const active = activeCases(state, cases);
        const { id, kind } = input;
        let title, folders = [];
        const ids = new Set();
        if (kind === 'folder') {
          const folder = requireFolder(state, id);
          if (!folder) missing();
          title = folder.name;
          ids.add(id);
          for (let grew = true; grew;) {
            grew = false;
            for (const f of state.folders) if (ids.has(f.parentId) && !ids.has(f.id)) { ids.add(f.id); grew = true; }
          }
          folders = state.folders.filter(f => ids.has(f.id)).map(({ shareKey, sharedAt, shareNames, ...f }) => f);
          state.folders = state.folders.filter(f => !ids.has(f.id));
        } else if (kind === 'case' || kind === 'unlink') {
          const item = active.find(item => item.id === id);
          if (!item) missing();
          title = item.title || item.id;
          if (kind === 'unlink') {
            const rest = item.folderIds.filter(location => location !== input.sourceFolderId);
            if (!rest.length || rest.length === item.folderIds.length) conflict('Se requiere otro acceso a este archivo.');
            setEntry(state, id, { ...entry(state, id), folderIds: rest, folderId: rest[0] });
            return { ok: true };
          }
        } else throw new UploadError(400, 'Acción de papelera inválida.');

        const links = [];
        for (const item of active) {
          const removed = item.folderIds.filter(location => kind === 'folder' ? ids.has(location) : item.id === id);
          if (!removed.length) continue;
          const rest = item.folderIds.filter(location => !removed.includes(location));
          links.push({ id: item.id, removed, exclusive: !rest.length });
          setEntry(state, item.id, { ...entry(state, item.id), folderIds: rest, folderId: rest[0] ?? null, trashed: !rest.length });
        }
        state.trash ??= [];
        state.trash.unshift({ id: randomUUID(), kind, rootId: id, title, folders, links, deletedAt: new Date().toISOString() });
        return { ok: true };
      });
    },

    async restore(input) {
      return mutate((state, generation) => {
        checkRevision(input, generation);
        const item = state.trash?.find(item => item.id === input.id);
        if (!item) missing();
        if (item.purging) conflict('El vaciado ya se inició. Reintenta vaciar la papelera.');
        const ids = new Set([null, ...state.folders.map(f => f.id)]);
        if (item.kind === 'folder') {
          const root = item.folders.find(f => f.id === item.rootId);
          if (!ids.has(root.parentId)) root.parentId = null;
          uniqueName(state, root.name, root.parentId);
          state.folders.push(...item.folders);
          for (const f of item.folders) ids.add(f.id);
        }
        for (const link of item.links) {
          const previous = entry(state, link.id);
          if (previous.trashed && !link.exclusive) {
            // Si la última ubicación se retiró con otra carpeta, esta restauración
            // devuelve el archivo a la vista y lo excluye del vaciado de esa carpeta.
            const other = state.trash.find(record => record.kind === 'folder' && !record.purging &&
              record.links.some(otherLink => otherLink.id === link.id && otherLink.exclusive));
            if (!other) continue;
            other.links.find(otherLink => otherLink.id === link.id).exclusive = false;
          }
          const locations = [...new Set([...previous.folderIds, ...link.removed.filter(id => ids.has(id))])];
          if (!locations.length) locations.push(null);
          if (locations.length > 100) conflict('Quita algún acceso antes de restaurar. Se admiten hasta 100 por archivo.');
          setEntry(state, link.id, { ...previous, folderIds: locations, folderId: locations[0], trashed: false });
        }
        state.trash = state.trash.filter(record => record !== item);
        return { ok: true };
      });
    },

    async emptyTrash(input, cases, base) {
      if (input?.confirm !== 'VACIAR') throw new UploadError(400, 'Confirma el vaciado de la papelera.');
      // Reservar exactamente el lote visto por el usuario antes de cualquier borrado externo.
      const batch = await mutate((state, generation) => {
        checkRevision(input, generation);
        const list = state.trash ?? [];
        const files = purgeFiles(list, cases, base);
        requireDelete(files, objects.deleteUpload);
        for (const record of list) record.purging = true;
        return { files, ids: list.map(item => item.id) };
      });
      // Un fallo parcial nunca vuelve a habilitar una referencia a un archivo ya borrado.
      try {
        for (const file of batch.files) await objects.deleteUpload(file.path, file.generation);
      } catch {
        conflict('Vaciado incompleto. Revisa permisos y versiones de los objetos y vuelve a vaciar la papelera.');
      }
      return mutate(state => {
        const ids = new Set(batch.ids);
        for (const record of state.trash ?? []) if (ids.has(record.id)) {
          for (const link of record.links) if (link.exclusive) setEntry(state, link.id, { trashed: true });
        }
        state.trash = (state.trash ?? []).filter(item => !ids.has(item.id));
        return { ok: true };
      });
    },
  };
}
