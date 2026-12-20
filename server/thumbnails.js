import { createHash } from 'node:crypto';
import { openRanges } from './shared-reader.js';
import { reducedTiff } from './shared-tiff.js';

export function thumbnailPath(slide, generation) {
  if (!slide || !/^\d+$/.test(String(generation))) throw new Error('Falta la versión del archivo.');
  const key = createHash('sha256').update(JSON.stringify([slide, String(generation)])).digest('hex');
  return 'metadata/portal/thumbnails/' + key + '.jpg';
}

export async function encodeThumbnail(input) {
  const { default: sharp } = await import('sharp');
  const jpeg = await sharp(input, { limitInputPixels: 32_000_000 })
    .resize(360, 360, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 80 }).toBuffer();
  if (jpeg.length >= 128 * 1024) throw new Error('Miniatura demasiado grande.');
  return jpeg;
}

// Una consulta del catálogo solo puede leer el derivado. Para casos base sin
// generación fijada, el firmante resuelve la versión consultando metadatos.
export function createThumbnails(objects, signObject) {
  const pending = new Map();
  async function generation(item) {
    return item.generation ?? (await signObject(item.slide)).generation;
  }
  async function generate(item, version, path, photo) {
    if (await objects.hasThumbnail(path)) return true;
    let input = photo;
    if (!input) {
      const source = await signObject(item.slide, version);
      const { read, size } = await openRanges(source, AbortSignal.timeout(15_000));
      if (item.kind === 'photo') {
        if (size > 1_000_000) return false;
        input = await read(0, size);
        if (input[0] !== 255 || input[1] !== 216) return false;
      } else {
        input = await reducedTiff(read, size);
      }
    }
    const jpeg = await encodeThumbnail(input);
    try { await objects.saveThumbnail(path, jpeg); }
    catch (error) { if (error.code !== 412) throw error; }
    return true;
  }
  return {
    async read(item) {
      return objects.readThumbnail(thumbnailPath(item.slide, await generation(item)));
    },
    async ensure(item, photo) {
      try {
        const version = await generation(item);
        const path = thumbnailPath(item.slide, version);
        if (pending.has(path)) return await pending.get(path);
        // Limitar memoria por instancia. Las siguientes aperturas permiten reintentar.
        if (pending.size >= 2) return false;
        pending.set(path, generate(item, version, path, photo));
        try { return await pending.get(path); }
        finally { pending.delete(path); }
      } catch {
        // Una imagen incompatible o un fallo del derivado nunca invalida la carga.
        return false;
      }
    },
  };
}
