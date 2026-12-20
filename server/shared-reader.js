import { buildSharedTiff } from './shared-tiff.js';

export async function openRanges(source, signal) {
  let size;
  async function read(start, length) {
    const end = start + length - 1;
    const response = await fetch(source.url, {
      headers: { Range: 'bytes=' + start + '-' + end }, signal: signal ?? AbortSignal.timeout(20_000), redirect: 'error',
    });
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range'));
    if (response.status !== 206 || !range || +range[1] !== start || +range[2] !== end ||
        Number(response.headers.get('Content-Length')) !== length || response.headers.get('Content-Encoding') ||
        !Number.isSafeInteger(+range[3]) || (size && +range[3] !== size)) {
      await response.body?.cancel();
      throw new Error('Rango no válido.');
    }
    size = +range[3];
    return Buffer.from(await response.arrayBuffer());
  }
  const head = await read(0, 16);
  return { size, read: (start, len) => start === 0 && len === 16 ? Promise.resolve(head) : read(start, len) };
}

// En proceso. Las URL firmadas nunca salen en una respuesta al visitante.
// Se fijan a una generación y sólo se reutilizan para el mismo objeto.
export function createSharedReader(signObject) {
  const cache = new Map();
  async function open(item) {
    const source = await signObject(item.slide, item.generation);
    const until = Math.min(Date.now() + 300_000, Date.parse(source.expiresAt) - 30_000);
    const { read, size } = await openRanges(source);
    const image = await buildSharedTiff(read, size);
    return { image, generation: source.generation, until };
  }
  return async function sharedImage(item) {
    const key = JSON.stringify([item.slide, item.generation]);
    const entry = cache.get(key);
    if (entry && (!entry.done || Date.now() < entry.until)) return entry.promise;
    if (cache.size >= 4 && !entry) cache.delete(cache.keys().next().value);
    const next = { promise: open(item) };
    cache.set(key, next);
    try {
      const result = await next.promise;
      next.until = result.until;
      return result;
    } finally { next.done = true; }
  };
}
