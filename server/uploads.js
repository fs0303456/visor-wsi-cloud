import { thumbnailPath } from './thumbnails.js';
import { randomUUID } from 'node:crypto';
import { Storage } from '@google-cloud/storage';
import { validateCatalog } from './catalog.js';
import { inspectTiffChain, TiffStructureError } from './tiff-check.js';

export const catalogPath = 'metadata/portal/cases.json';
export const maxUploadBytes = 50 * 1024 ** 3;
const uploadPath = id => `metadata/portal/uploads/${id}.json`;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class UploadError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const maxPhotoBytes = 1_000_000;
export const isJpeg = bytes => bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

// Evita dos fotografías con el mismo nombre en una misma carpeta: «a.jpg», «a (2).jpg»…
export function uniquePhotoTitle(title, taken) {
  const used = new Set([...taken].map(value => value.toLocaleLowerCase('es')));
  if (!used.has(title.toLocaleLowerCase('es'))) return title;
  const base = title.replace(/\.jpe?g$/i, '');
  for (let copy = 2; ; copy++) {
    const candidate = `${base} (${copy}).jpg`;
    if (!used.has(candidate.toLocaleLowerCase('es'))) return candidate;
  }
}

export function isTiff(bytes) {
  return bytes.length >= 8 && ['49492a00', '4d4d002a', '49492b00', '4d4d002b'].includes(Buffer.from(bytes).subarray(0, 4).toString('hex'));
}

export function createGcsObjects(config, storage = new Storage({ projectId: config.project })) {
  const bucket = storage.bucket(config.bucket);
  return {
    async hasThumbnail(path) {
      return (await bucket.file(path).exists())[0];
    },
    async readThumbnail(path) {
      try { return (await bucket.file(path).download())[0]; }
      catch (error) { if (error.code === 404) return null; throw error; }
    },
    async saveThumbnail(path, jpeg) {
      await bucket.file(path).save(jpeg, { resumable: false, preconditionOpts: { ifGenerationMatch: 0 },
        metadata: { contentType: 'image/jpeg', cacheControl: 'private, no-store' } });
    },
    deleteUpload: process.env.GCS_PURGE_ENABLED === 'true' ? async (path, generation) => {
      try { await bucket.file(path).delete({ ifGenerationMatch: generation }); }
      catch (error) { if (error.code !== 404) throw error; }
      await bucket.file(thumbnailPath(path, generation)).delete({ ignoreNotFound: true });
    } : undefined,
    async readJson(path) {
      for (let attempt = 0; attempt < 4; attempt++) {
        let metadata;
        try { [metadata] = await bucket.file(path).getMetadata(); }
        catch (error) { if (error.code === 404) return { data: null, generation: 0 }; throw error; }
        try {
          const [bytes] = await bucket.file(path, { generation: metadata.generation }).download();
          return { data: JSON.parse(bytes.toString('utf8')), generation: metadata.generation };
        } catch (error) { if (error.code !== 404 || attempt === 3) throw error; }
      }
    },
    async writeJson(path, data, generation) {
      await bucket.file(path).save(JSON.stringify(data), { resumable: false,
        metadata: { contentType: 'application/json', cacheControl: 'no-store' },
        preconditionOpts: { ifGenerationMatch: generation } });
    },
    async startUpload(record, origin) {
      const [uri] = await bucket.file(record.slide).createResumableUpload({ origin,
        preconditionOpts: { ifGenerationMatch: 0 },
        metadata: { contentType: 'image/tiff', contentLength: record.sizeBytes, crc32c: record.crc32c,
          metadata: { portalUploadId: record.id } } });
      return uri;
    },
    async inspectSlide(path) {
      try {
        const [metadata] = await bucket.file(path).getMetadata();
        const [header] = await bucket.file(path, { generation: metadata.generation }).download({ start: 0, end: 15, validation: false });
        return { metadata, header };
      } catch (error) { if (error.code === 404) throw new UploadError(409, 'La transferencia todavía no ha terminado. Reanuda la carga.'); throw error; }
    },
    // Las fotografías van bajo slides/uploads/, el único prefijo que el portal puede escribir.
    async savePhoto(path, bytes) {
      const file = bucket.file(path);
      await file.save(bytes, { resumable: false, preconditionOpts: { ifGenerationMatch: 0 },
        metadata: { contentType: 'image/jpeg', cacheControl: 'private, max-age=3600' } });
      return String(file.metadata.generation);
    },
    async readRange(path, generation, start, length) {
      const [bytes] = await bucket.file(path, { generation }).download({ start, end: start + length - 1, validation: false });
      return bytes;
    },
    async uploadStatus(record) {
      const response = await fetch(record.uri, { method: 'PUT', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${record.sizeBytes}`, Origin: record.origin }, signal: AbortSignal.timeout(20_000) });
      await response.body?.cancel();
      if ([200, 201].includes(response.status)) return { receivedBytes: record.sizeBytes, complete: true };
      if ([404, 410].includes(response.status)) throw new UploadError(410, 'La sesión de carga venció. Inicia una carga nueva.');
      if (response.status !== 308) throw new Error('No se pudo consultar la transferencia.');
      const range = response.headers.get('range');
      const match = range && /^bytes=0-(\d+)$/.exec(range);
      if (range && !match) throw new Error('Rango de carga inesperado.');
      return { receivedBytes: match ? Number(match[1]) + 1 : 0, complete: false };
    },
  };
}

export function createUploadService(objects, { now = Date.now, assertFolder = async id => {
  if (id !== null) throw new UploadError(400, 'El catálogo de carpetas no está habilitado.');
} } = {}) {
  async function getRecord(id) {
    if (!uuid.test(id)) throw new UploadError(400, 'Identificador de carga inválido.');
    const { data } = await objects.readJson(uploadPath(id));
    if (!data) throw new UploadError(404, 'La carga no existe.');
    return data;
  }
  async function list() {
    const { data } = await objects.readJson(catalogPath);
    return validateCatalog(data ?? []);
  }
  return {
    list,
    // Registra una fotografía del visor como un elemento más, en las carpetas de su lámina.
    async addPhoto(slide, { bytes, title, folderIds }) {
      if (slide.kind === 'photo') throw new UploadError(400, 'Solo se guardan fotografías tomadas de una lámina.');
      if (bytes.length > maxPhotoBytes) throw new UploadError(413, 'La fotografía supera 1 MB.');
      if (!isJpeg(bytes)) throw new UploadError(400, 'La fotografía debe ser un JPEG.');
      if (typeof title !== 'string' || !/^[^\\/\x00-\x1f]{1,150}\.jpe?g$/i.test(title.trim())) throw new UploadError(400, 'Nombre de fotografía inválido.');
      if (!Array.isArray(folderIds) || !folderIds.length) folderIds = [null];
      const id = randomUUID(), path = `slides/uploads/photos/${id}.jpg`;
      const generation = await objects.savePhoto(path, bytes);
      const item = { id: `FOTO-${id}`, kind: 'photo', title: title.trim(), slide: path, sizeBytes: bytes.length,
        generation, images: [], uploadedAt: new Date(now()).toISOString(), sourceCaseId: slide.id,
        folderId: folderIds[0], folderIds };
      for (let attempt = 0; attempt < 6; attempt++) {
        const { data, generation: version } = await objects.readJson(catalogPath);
        const cases = validateCatalog(data ?? []);
        const neighbours = cases.filter(entry => (entry.folderIds ?? [entry.folderId ?? null]).some(folder => folderIds.includes(folder)));
        item.title = uniquePhotoTitle(title.trim(), neighbours.map(entry => entry.title || entry.id));
        validateCatalog([item]);
        try { await objects.writeJson(catalogPath, [...cases, item], version); return item; }
        catch (error) { if (error.code !== 412) throw error; }
      }
      throw new UploadError(409, 'El catálogo cambió en otra sesión. La fotografía se descargó, pero no se registró.');
    },
    async create(input, origin) {
      if (!input || typeof input.fileName !== 'string' || !/\.svs$/i.test(input.fileName) || input.fileName.length > 255 || /[\\/\x00-\x1f]/.test(input.fileName)) throw new UploadError(400, 'Selecciona un archivo .svs válido.');
      if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 16 || input.sizeBytes > maxUploadBytes) throw new UploadError(400, 'El archivo debe tener entre 16 bytes y 50 GiB.');
      const title = (input.title || input.fileName.replace(/\.svs$/i, ''));
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 160 || /[\x00-\x1f]/.test(title)) throw new UploadError(400, 'El nombre de la lámina debe tener entre 1 y 160 caracteres.');
      if (typeof input.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(input.fingerprint)) throw new UploadError(400, 'Falta identificar el archivo para poder reanudarlo.');
      if (typeof input.crc32c !== 'string' || !/^[A-Za-z0-9+/]{6}==$/.test(input.crc32c)) throw new UploadError(400, 'Falta el checksum de integridad del archivo.');
      const folderId = input.folderId ?? null;
      await assertFolder(folderId);
      const id = randomUUID();
      const record = { id, caseId: `SVS-${id}`, title: title.trim(), fileName: input.fileName,
        sizeBytes: input.sizeBytes, fingerprint: input.fingerprint, crc32c: input.crc32c, slide: `slides/uploads/${id}.svs`,
        createdAt: new Date(now()).toISOString(), origin, folderId };
      record.uri = await objects.startUpload(record, origin);
      await objects.writeJson(uploadPath(id), record, 0);
      return { id, uri: record.uri, sizeBytes: record.sizeBytes, fingerprint: record.fingerprint, origin, folderId };
    },
    async resume(id) {
      const record = await getRecord(id);
      return { id, uri: record.uri, sizeBytes: record.sizeBytes, fingerprint: record.fingerprint, origin: record.origin, folderId: record.folderId ?? null };
    },
    async status(id) { return objects.uploadStatus(await getRecord(id)); },
    async complete(id) {
      const record = await getRecord(id);
      // Repetir la finalización después de perder una respuesta no duplica casos.
      const previous = (await list()).find(item => item.id === record.caseId);
      if (previous) return previous;
      const { metadata, header } = await objects.inspectSlide(record.slide);
      if (Number(metadata.size) !== record.sizeBytes || metadata.crc32c !== record.crc32c || metadata.metadata?.portalUploadId !== id || !isTiff(header)) throw new UploadError(422, 'El archivo recibido no coincide con la carga o no tiene una cabecera TIFF/SVS válida. No se agregó al catálogo.');
      // Rechazar directorios cíclicos o fuera del archivo antes de que otra persona abra la lámina.
      try { await inspectTiffChain((start, length) => objects.readRange(record.slide, metadata.generation, start, length), record.sizeBytes); }
      catch (error) {
        if (error instanceof TiffStructureError) throw new UploadError(422, 'La estructura interna del archivo TIFF/SVS no es válida. No se agregó al catálogo.');
        throw error;
      }
      const item = { id: record.caseId, title: record.title, slide: record.slide,
        sizeBytes: record.sizeBytes, generation: String(metadata.generation), crc32c: metadata.crc32c,
        images: [], uploadedAt: new Date(now()).toISOString(), folderId: record.folderId ?? null };
      validateCatalog([item]);
      for (let attempt = 0; attempt < 6; attempt++) {
        const { data, generation } = await objects.readJson(catalogPath);
        const cases = validateCatalog(data ?? []);
        const existing = cases.find(entry => entry.id === item.id);
        if (existing) return existing;
        try { await objects.writeJson(catalogPath, [...cases, item], generation); return item; }
        catch (error) { if (error.code !== 412) throw error; }
      }
      throw new UploadError(409, 'Otra carga está actualizando el catálogo. Pulsa Reanudar para completar el registro.');
    },
  };
}
