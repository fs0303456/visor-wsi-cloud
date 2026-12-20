import { isLabelDescription, rgbToRgba } from './label.js';

if (typeof window !== 'undefined' && window.caches) {
  window.caches.delete('wsi-catalog-thumbnails-v1').catch(() => {});
}
const width = 360, maxSourcePixels = 4_000_000;
let library, demo;
export const supportsThumbnail = item => item.mode === 'gcs' || item.mode === 'demo';

function loadLibrary() {
  library ??= Promise.all([import('openseadragon'), import('geotiff-tilesource')]).then(([{ default: OpenSeadragon }, { enableGeoTIFFTileSource }]) => {
    enableGeoTIFFTileSource(OpenSeadragon); return OpenSeadragon;
  });
  return library;
}
// Elige la imagen reducida más pequeña que siga viéndose nítida, sin etiqueta ni macro.
export function chooseThumbnailImage(images) {
  const candidates = images.filter(image => {
    const description = image.getFileDirectory?.()?.ImageDescription;
    return !isLabelDescription(description) && !/(?:^|[\r\n|])\s*macro\b/i.test(description || '');
  }).sort((a, b) => a.getWidth() * a.getHeight() - b.getWidth() * b.getHeight());
  const image = candidates.find(entry => Math.max(entry.getWidth(), entry.getHeight()) >= width * 0.66) ?? candidates.at(-1);
  return image && image.getWidth() * image.getHeight() <= maxSourcePixels ? image : undefined;
}

async function renderDemo() {
  const OpenSeadragon = await loadLibrary();
  const sources = await OpenSeadragon.GeoTIFFTileSource.getAllTileSources('/demo/slide.tif', {
    logLatency: false, GeoTIFFOptions: { allowFullFile: false, blockSize: 65536, cacheSize: 20, maxRanges: 1 },
  });
  const image = chooseThumbnailImage(sources.flatMap(source => source.GeoTIFFImages ?? []));
  if (!image) return null;
  const scale = Math.min(1, width / image.getWidth());
  const w = Math.max(1, Math.round(image.getWidth() * scale)), h = Math.max(1, Math.round(image.getHeight() * scale));
  const rgb = await image.readRGB({ interleave: true, width: w, height: h });
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  canvas.getContext('2d').putImageData(new ImageData(rgbToRgba(rgb, w, h), w, h), 0, 0);
  return canvas.toDataURL('image/jpeg', 0.85);
}

// Nunca pedir /access para mostrar una tarjeta.
export async function loadThumbnail(item) {
  if (item.mode === 'demo') return demo ??= renderDemo().catch(() => null);
  return '/api/cases/' + encodeURIComponent(item.id) + '/thumbnail';
}

export function prepareThumbnails(items, refresh) {
  const dialog = document.getElementById('preview-dialog');
  const close = document.getElementById('preview-close');
  const start = document.getElementById('preview-start');
  const status = document.getElementById('preview-progress');
  document.getElementById('preview-note').textContent =
    'Se revisarán los ' + items.length + ' archivos de esta vista. Solo se leerán originales sin miniatura. Esto puede generar costes y devolver láminas archivadas a Standard.';
  status.textContent = '';
  start.hidden = false;
  close.textContent = 'Cancelar';
  let busy = false, stop = false;
  close.onclick = () => {
    if (!busy) return dialog.close();
    stop = true;
    close.disabled = true;
    close.textContent = 'Deteniendo…';
  };
  dialog.oncancel = event => { if (busy) { event.preventDefault(); close.onclick(); } };
  start.onclick = async () => {
    start.hidden = true;
    busy = true;
    close.textContent = 'Detener';
    let done = 0, available = 0;
    for (const item of items) {
      if (stop) break;
      status.textContent = 'Revisando archivo ' + (done + 1) + ' de ' + items.length + '…';
      try {
        const result = await fetch('/api/cases/' + encodeURIComponent(item.id) + '/thumbnail', { method: 'POST' });
        if ([401,403].includes(result.status)) { stop = true; break; }
        if (result.ok && (await result.json()).available) available++;
      } catch { stop = true; break; }
      done++;
    }
    busy = false;
    status.textContent = (stop ? 'Proceso detenido. ' : '') + 'Disponibles ' + available +
      ' de ' + done + ' revisadas. Sin miniatura ' + (done - available) + '.';
    close.textContent = 'Cerrar';
    close.disabled = false;
    refresh();
  };
  dialog.showModal();
  close.focus();
}
