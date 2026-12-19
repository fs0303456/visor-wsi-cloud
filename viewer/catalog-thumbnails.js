import { catalogDate, catalogSize } from './catalog-order.js';
import { isLabelDescription, rgbToRgba } from './label.js';

// Miniaturas de láminas para la vista de tarjetas. Se leen de la imagen reducida
// que el SVS ya contiene (sin descargar la pirámide) y se guardan en el navegador.
const cacheName = 'wsi-catalog-thumbnails-v1';
const width = 360, maxConcurrent = 3, maxSourcePixels = 4_000_000;
const memory = new Map(), waiting = [];
let active = 0, library;

const thumbnailKey = item => `${item.id}:${catalogSize(item) ?? ''}:${catalogDate(item) ?? ''}`;
export const supportsThumbnail = item => item.mode === 'gcs' || item.mode === 'demo';

function loadLibrary() {
  library ??= Promise.all([import('openseadragon'), import('geotiff-tilesource')]).then(([{ default: OpenSeadragon }, { enableGeoTIFFTileSource }]) => {
    enableGeoTIFFTileSource(OpenSeadragon); return OpenSeadragon;
  });
  return library;
}
async function cache() {
  try { return 'caches' in window ? await caches.open(cacheName) : null; } catch { return null; }
}
const cacheUrl = key => new URL(`/__catalog-thumbnails/${encodeURIComponent(key)}`, location.origin).href;

// Elige la imagen reducida más pequeña que siga viéndose nítida, sin etiqueta ni macro.
export function chooseThumbnailImage(images) {
  const candidates = images.filter(image => {
    const description = image.getFileDirectory?.()?.ImageDescription;
    return !isLabelDescription(description) && !/(?:^|[\r\n|])\s*macro\b/i.test(description || '');
  }).sort((a, b) => a.getWidth() * a.getHeight() - b.getWidth() * b.getHeight());
  const image = candidates.find(entry => Math.max(entry.getWidth(), entry.getHeight()) >= width * 0.66) ?? candidates.at(-1);
  return image && image.getWidth() * image.getHeight() <= maxSourcePixels ? image : undefined;
}

async function render(item) {
  const response = await fetch(`/api/cases/${encodeURIComponent(item.id)}/access`, { method: 'POST' });
  const access = await response.json().catch(() => ({}));
  if (!response.ok || !access.url) throw new Error(access.error || 'Sin acceso a la lámina.');
  const OpenSeadragon = await loadLibrary();
  const sources = await OpenSeadragon.GeoTIFFTileSource.getAllTileSources(access.url, {
    logLatency: false, GeoTIFFOptions: { allowFullFile: false, blockSize: 65536, cacheSize: 20, maxRanges: 1 },
  });
  const image = chooseThumbnailImage(sources.flatMap(source => source.GeoTIFFImages ?? []));
  if (!image) return null;
  const scale = Math.min(1, width / image.getWidth());
  const w = Math.max(1, Math.round(image.getWidth() * scale)), h = Math.max(1, Math.round(image.getHeight() * scale));
  const rgb = await image.readRGB({ interleave: true, width: w, height: h });
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  canvas.getContext('2d').putImageData(new ImageData(rgbToRgba(rgb, w, h), w, h), 0, 0);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
}

async function produce(item) {
  const key = thumbnailKey(item), store = item.protectedView ? null : await cache();
  const stored = await store?.match(cacheUrl(key)).catch(() => null);
  if (stored) return URL.createObjectURL(await stored.blob());
  await new Promise(resolve => { if (active < maxConcurrent) { active++; resolve(); } else waiting.push(resolve); });
  try {
    const blob = await render(item);
    if (!blob) return null;
    await store?.put(cacheUrl(key), new Response(blob, { headers: { 'Content-Type': 'image/jpeg' } })).catch(() => {});
    return URL.createObjectURL(blob);
  } finally { const next = waiting.shift(); if (next) next(); else active--; }
}

// Devuelve la URL de la miniatura o null si la lámina no tiene una imagen reducida utilizable.
export function loadThumbnail(item) {
  const key = thumbnailKey(item);
  if (!memory.has(key)) memory.set(key, produce(item).catch(() => null));
  return memory.get(key);
}
