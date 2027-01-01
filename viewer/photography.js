import { applyMatrix } from './scanner-color.js';

export const MAX_PHOTO_BYTES = 1_000_000;

export function centralCrop(width, height) {
  const unit = Math.min(width / 4, height / 3);
  if (!Number.isFinite(unit) || unit < 1) throw new Error('El área de imagen es demasiado pequeña para fotografiar.');
  return { x: (width - 4 * unit) / 2, y: (height - 3 * unit) / 2,
    width: 4 * unit, height: 3 * unit, unit: Math.floor(unit) };
}

// La secuencia pertenece a esta página y se comparte entre cortes del mismo estudio/año.
export function createPhotoNames() {
  const counters = new Map();
  return (name, now = new Date()) => {
    const match = String(name).match(/^\s*(\d+)-(\d{4})(?=\s*(?:;|\.|$))/);
    if (match) {
      const [, study, year] = match, key = `${study}-${year}`;
      const next = (counters.get(key) || 0) + 1;
      counters.set(key, next);
      return `${study}-${next}-${year.slice(-2)}.jpg`;
    }
    const base = String(name).replace(/\.(svs|tiff?)$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 120) || 'lamina';
    return `${base}_${now.toISOString().replace(/[:.]/g, '-')}_4x3.jpg`;
  };
}

export function colorFilter({ brightness = 100, contrast = 100, saturation = 100 } = {}) {
  return `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
}

// Equivalente por píxel de colorFilter, con los mismos pasos y límites. Safari no admite filtros al dibujar en un canvas.
export function applyColors(data, { brightness = 100, contrast = 100, saturation = 100 } = {}) {
  const b = brightness / 100, c = contrast / 100, s = saturation / 100;
  if (b !== 1) applyMatrix(data, [[b, 0, 0], [0, b, 0], [0, 0, b]]);
  if (c !== 1) for (let p = 0; p < data.length; p++) if (p % 4 !== 3) data[p] = (data[p] - 127.5) * c + 127.5;
  if (s !== 1) {
    const grey = [.213, .715, .072];
    applyMatrix(data, [0, 1, 2].map(row => grey.map((weight, column) => weight * (1 - s) + (row === column ? s : 0))));
  }
}

// Copia síncrona de lo ya dibujado: los cambios de vista durante toBlob no alteran la foto.
export function snapshot(source, colors, background, matrix) {
  const crop = centralCrop(source.width, source.height), canvas = document.createElement('canvas');
  canvas.width = crop.unit * 4; canvas.height = crop.unit * 3;
  const context = canvas.getContext('2d'), native = 'filter' in context, filter = colorFilter(colors);
  let image = source, area = crop;
  if (matrix || (!native && filter !== colorFilter())) {
    image = document.createElement('canvas'); image.width = canvas.width; image.height = canvas.height;
    const pixels = image.getContext('2d', { willReadFrequently: true });
    pixels.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, image.width, image.height);
    const data = pixels.getImageData(0, 0, image.width, image.height);
    if (matrix) applyMatrix(data.data, matrix);
    if (!native) applyColors(data.data, colors);
    pixels.putImageData(data, 0, 0);
    area = { x: 0, y: 0, width: image.width, height: image.height };
  }
  context.fillStyle = background; context.fillRect(0, 0, canvas.width, canvas.height);
  if (native) context.filter = filter;
  context.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function compactJpeg(original) {
  let canvas = original;
  while (true) {
    for (const quality of [.92, .82, .72, .62, .52, .42]) {
      const blob = await new Promise((resolve, reject) => {
        try { canvas.toBlob(value => value ? resolve(value) : reject(new Error('No se pudo generar el JPEG.')), 'image/jpeg', quality); }
        catch (error) { reject(error); }
      });
      if (blob.type !== 'image/jpeg') throw new Error('Este navegador no admite exportación JPEG.');
      if (blob.size <= MAX_PHOTO_BYTES) return { blob, width: canvas.width, height: canvas.height };
    }
    const unit = Math.floor(canvas.width / 4 * .8);
    if (unit < 1) throw new Error('No se pudo reducir la fotografía al tamaño permitido.');
    canvas = document.createElement('canvas'); canvas.width = unit * 4; canvas.height = unit * 3;
    canvas.getContext('2d').drawImage(original, 0, 0, canvas.width, canvas.height);
  }
}
