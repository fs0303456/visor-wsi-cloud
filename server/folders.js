import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { UploadError } from './uploads.js';
import { activeCases, createTrash, trashSummary } from './trash.js';

export const foldersPath = 'metadata/portal/folders.json';
export const validShareKey = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const validId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const empty = () => ({ version: 1, folders: [], entries: {} });

export function createLocalCatalogObjects(file) {
  // Serialize local compare-and-swap writes, including concurrent HTTP requests.
  let pending = Promise.resolve();
  async function read() {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return { generation: 0, data: null }; throw error; }
  }
  return {
    readJson: () => read(),
    writeJson(_path, data, generation) {
      const write = pending.then(async () => {
        const previous = await read();
        if (previous.generation !== generation) throw Object.assign(new Error('Conflict'), { code: 412 });
        await mkdir(dirname(file), { recursive: true });
        const temporary = `${file}.${randomUUID()}.tmp`;
        await writeFile(temporary, JSON.stringify({ generation: generation + 1, data }), 'utf8');
        await rename(temporary, file);
      });
      pending = write.catch(() => {});
      return write;
    },
  };
}

function name(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 160 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new UploadError(400, 'El nombre debe tener entre 1 y 160 caracteres, sin caracteres de control.');
  }
  return value.trim();
}

export function createFolderService(objects) {
  async function read() {
    const record = await objects.readJson(foldersPath);
    const state = record.data ?? empty();
    if (state.version !== 1 || !Array.isArray(state.folders) || !state.entries || typeof state.entries !== 'object') throw new Error('Invalid folder catalog');
    return { state, generation: record.generation };
  }
  function requireFolder(state, id) {
    if (id === null) return;
    if (!validId(id)) throw new UploadError(400, 'Identificador de carpeta inválido.');
    const folder = state.folders.find(item => item.id === id);
    if (!folder) throw new UploadError(404, 'La carpeta no existe.');
    return folder;
  }
  function uniqueName(state, title, parentId, except) {
    if (state.folders.some(item => item.id !== except && item.parentId === parentId && item.name.toLocaleLowerCase('es') === title.toLocaleLowerCase('es'))) {
      throw new UploadError(409, 'Ya existe una carpeta con ese nombre en este destino.');
    }
  }
  async function mutate(change) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const { state, generation } = await read();
      const result = change(state, generation);
      try { await objects.writeJson(foldersPath, state, generation); return result; }
      catch (error) { if (error.code !== 412) throw error; }
    }
    throw new UploadError(409, 'El catálogo cambió en otra sesión. Vuelve a intentarlo.');
  }
  return {
    ...createTrash({ mutate, objects, requireFolder, uniqueName }),
    async snapshot(cases, base) {
      const { state, generation } = await read();
      return { folders: state.folders, cases: activeCases(state, cases), trash: trashSummary(state, generation, cases, base, objects.deleteUpload) };
    },
    async assertFolder(id) { requireFolder((await read()).state, id); },
    // Enlace para ver una carpeta sin iniciar sesión: una clave aleatoria por carpeta.
    async shareFolder(id, showNames) {
      if (showNames !== undefined && typeof showNames !== 'boolean') throw new UploadError(400, 'Opción de nombres no válida.');
      return mutate(state => {
        const folder = requireFolder(state, id);
        if (!folder) throw new UploadError(400, 'Selecciona una carpeta para compartir.');
        if (!validShareKey(folder.shareKey)) {
          folder.shareKey = randomBytes(16).toString('hex');
          folder.sharedAt = new Date().toISOString();
          // Solo los enlaces nuevos guardan la preferencia. Los anteriores siguen anónimos.
          folder.shareNames = showNames ?? true;
        } else if (showNames !== undefined && showNames !== (folder.shareNames === true)) {
          throw new UploadError(409, 'La carpeta ya tiene un enlace. Revócalo antes de cambiar la visibilidad de los nombres.');
        }
        return folder;
      });
    },
    async unshareFolder(id) {
      return mutate(state => {
        const folder = requireFolder(state, id);
        if (!folder) throw new UploadError(400, 'Selecciona una carpeta.');
        delete folder.shareKey; delete folder.sharedAt; delete folder.shareNames; return folder;
      });
    },
    async resolveShare(key) {
      if (!validShareKey(key)) return null;
      return (await read()).state.folders.find(folder => folder.shareKey === key)?.id ?? null;
    },
    async create(input) {
      if (!input || typeof input !== 'object') throw new UploadError(400, 'Indica los datos de la carpeta.');
      const title = name(input.name), parentId = input.parentId ?? null;
      return mutate(state => {
        requireFolder(state, parentId); uniqueName(state, title, parentId);
        const folder = { id: randomUUID(), name: title, parentId, createdAt: new Date().toISOString() };
        state.folders.push(folder); return folder;
      });
    },
    async updateFolder(id, input) {
      if (!input || typeof input !== 'object' || (!Object.hasOwn(input, 'name') && !Object.hasOwn(input, 'parentId'))) throw new UploadError(400, 'Indica un nombre o un destino.');
      return mutate(state => {
        const folder = requireFolder(state, id);
        const title = Object.hasOwn(input, 'name') ? name(input.name) : folder.name;
        const parentId = Object.hasOwn(input, 'parentId') ? input.parentId : folder.parentId;
        requireFolder(state, parentId);
        let ancestor = parentId;
        while (ancestor !== null) {
          if (ancestor === id) throw new UploadError(409, 'Una carpeta no puede moverse dentro de sí misma ni de sus subcarpetas.');
          ancestor = requireFolder(state, ancestor).parentId;
        }
        uniqueName(state, title, parentId, id);
        Object.assign(folder, { name: title, parentId }); return folder;
      });
    },
    async updateCase(item, input) {
      if (!input || typeof input !== 'object' || !['title', 'folderId', 'folderIds', 'addFolderId'].some(key => Object.hasOwn(input, key))) throw new UploadError(400, 'Indica un nombre o un destino.');
      return mutate(state => {
        const entry = Object.hasOwn(state.entries, item.id) ? state.entries[item.id] : {};
        if (entry.trashed) throw new UploadError(404, 'El archivo no está disponible.');
        if (Object.hasOwn(input, 'title')) entry.title = name(input.title);
        if (['folderId', 'folderIds', 'addFolderId'].some(key => Object.hasOwn(input, key))) {
          const previous = activeCases(state, [item])[0].folderIds;
          let ids;
          if (Object.hasOwn(input, 'addFolderId')) ids = [...new Set([...previous, input.addFolderId])];
          else if (Object.hasOwn(input, 'sourceFolderId')) {
            requireFolder(state, input.sourceFolderId);
            if (!previous.includes(input.sourceFolderId)) throw new UploadError(409, 'La lámina ya no pertenece a la carpeta de origen. Actualiza el catálogo.');
            ids = [...new Set([...previous.filter(id => id !== input.sourceFolderId), input.folderId])];
          } else ids = Object.hasOwn(input, 'folderIds') ? input.folderIds : [input.folderId];
          if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || new Set(ids).size !== ids.length) throw new UploadError(400, 'Selecciona entre 1 y 100 destinos diferentes.');
          for (const id of ids) requireFolder(state, id);
          entry.folderIds = ids; entry.folderId = ids[0];
        }
        Object.defineProperty(state.entries, item.id, { value: entry, enumerable: true, configurable: true, writable: true });
        return { ...item, ...entry };
      });
    },
  };
}
