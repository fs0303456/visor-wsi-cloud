// Imagen de la etiqueta física que los escáneres guardan junto a la pirámide.
// Aperio la marca en la segunda línea de ImageDescription: «label 588x523|…».
export function isLabelDescription(description) {
  if (typeof description !== 'string') return false;
  const header = description.split('|')[0];
  return /(?:^|[\r\n])\s*label\b/i.test(header);
}

// Busca entre las fuentes del archivo una imagen sola marcada como etiqueta.
export function findLabelImage(sources) {
  for (const source of sources ?? []) {
    const images = source.GeoTIFFImages ?? [];
    const label = images.find(image => isLabelDescription(image.getFileDirectory?.()?.ImageDescription));
    if (label) return label;
  }
}

// Convierte RGB intercalado (3 bytes por píxel) en RGBA para ImageData.
export function rgbToRgba(rgb, width, height) {
  const pixels = width * height, rgba = new Uint8ClampedArray(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    rgba[i * 4] = rgb[i * 3]; rgba[i * 4 + 1] = rgb[i * 3 + 1]; rgba[i * 4 + 2] = rgb[i * 3 + 2]; rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

export async function drawLabel(image, canvas, isCurrent = () => true) {
  const width = image.getWidth(), height = image.getHeight();
  if (width * height > 4_000_000) throw new Error('Etiqueta demasiado grande.');
  const rgb = await image.readRGB({ interleave: true });
  if (!isCurrent()) return;
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d').putImageData(new ImageData(rgbToRgba(rgb, width, height), width, height), 0, 0);
}
