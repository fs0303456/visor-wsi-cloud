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

// Copia síncrona de lo ya dibujado: los cambios de vista durante toBlob no alteran la foto.
export function snapshot(source, filter, background) {
  const crop = centralCrop(source.width, source.height), canvas = document.createElement('canvas');
  canvas.width = crop.unit * 4; canvas.height = crop.unit * 3;
  const context = canvas.getContext('2d');
  context.fillStyle = background; context.fillRect(0, 0, canvas.width, canvas.height);
  context.filter = filter;
  context.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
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
