// Corrección del color propio de la digitalización. Solo cambia lo que se ve y las fotografías; nunca el archivo.
// Valor por defecto, elegido por el usuario al comparar muestras con una lámina H&E real.
export const SCANNER_VIOLET = 40;
const target = 250, maxSamples = 6_000_000;

// Color del vidrio vacío: el valor más repetido de cada canal entre los píxeles claros y casi neutros.
// Devuelve undefined si no hay fondo claro suficiente para una medida fiable.
export function measureBackground(rgb, channels = 3) {
  const histograms = [0, 1, 2].map(() => new Uint32Array(256));
  let count = 0, total = 0;
  for (let i = 0; i + 2 < rgb.length; i += channels) {
    const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2], low = Math.min(r, g, b), high = Math.max(r, g, b);
    // El relleno que agrega el escáner donde no capturó es blanco o negro exacto.
    if (low === 255 || high === 0) continue;
    total++;
    if (low < 200 || high - low > 30) continue;
    histograms[0][r]++; histograms[1][g]++; histograms[2][b]++; count++;
  }
  if (!count || count / total < .02) return;
  return histograms.map(histogram => histogram.indexOf(Math.max(...histogram)));
}

// Distribuye las muestras por toda la imagen, sin repetir bloques en láminas estrechas.
function sampleAxis(length, step, limit) {
  const blocks = Math.ceil(length / step), count = Math.min(blocks, limit);
  return Array.from({ length: count }, (_, i) => Math.floor((i + .5) * blocks / count) * step);
}

// En niveles grandes se decodifica por bloques, con el mismo límite de píxeles
// y sin cambiar el criterio de fondo claro ni leer el nivel completo.
export async function readBackground(pages) {
  if (!pages?.length) return;
  const page = pages.reduce((a, b) => a.getWidth() * a.getHeight() <= b.getWidth() * b.getHeight() ? a : b);
  const width = page.getWidth(), height = page.getHeight();
  if (width * height <= maxSamples) return measureBackground(await page.readRGB({ interleave: true }));

  const tw = page.getTileWidth(), th = page.getTileHeight();
  const budget = Math.floor(maxSamples / (tw * th));
  if (!Number.isSafeInteger(budget) || budget < 1 || tw <= 0 || th <= 0) return;
  const xs = sampleAxis(width, tw, Math.min(5, Math.floor(Math.sqrt(budget))));
  const ys = sampleAxis(height, th, Math.min(5, Math.floor(budget / xs.length)));
  const windows = xs.flatMap(x => ys.map(y => [x, y, Math.min(x + tw, width), Math.min(y + th, height)]));
  const pixels = new Uint8Array(windows.length * tw * th * 3);
  let offset = 0;
  for (let i = 0; i < windows.length; i += 3) {
    const samples = await Promise.all(windows.slice(i, i + 3).map(window => page.readRGB({ window, interleave: true })));
    for (const sample of samples) {
      pixels.set(sample, offset);
      offset += sample.length;
    }
  }
  return measureBackground(pixels.subarray(0, offset));
}

// Matriz 3×3: lleva el fondo a un blanco neutro y, aparte, quita azul solo donde hay magenta.
// Los grises y el blanco no cambian con «Menos violeta».
export function colorMatrix(background, violet = 0) {
  const gains = (background ?? [target, target, target]).map(value => Math.min(1.25, target / value));
  const k = violet / 100 * .4;
  return [[gains[0], 0, 0], [0, gains[1], 0], [-k / 2 * gains[0], k * gains[1], (1 - k / 2) * gains[2]]];
}
export const isNeutral = matrix => matrix.every((row, i) => row.every((value, j) => value === (i === j ? 1 : 0)));
export const svgMatrix = matrix => [...matrix.map(row => [...row, 0, 0].join(' ')), '0 0 0 1 0'].join(' ');

// Mismo cálculo sobre píxeles, para las fotografías: no depende de los filtros del navegador.
export function applyMatrix(data, [[a, b, c], [d, e, f], [g, h, i]]) {
  for (let p = 0; p < data.length; p += 4) {
    const red = data[p], green = data[p + 1], blue = data[p + 2];
    data[p] = a * red + b * green + c * blue;
    data[p + 1] = d * red + e * green + f * blue;
    data[p + 2] = g * red + h * green + i * blue;
  }
}
