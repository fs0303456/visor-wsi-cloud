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

// Lee el nivel más pequeño de la pirámide, una vez por lámina.
export async function readBackground(pages) {
  const smallest = pages?.reduce((a, b) => a.getWidth() * a.getHeight() <= b.getWidth() * b.getHeight() ? a : b);
  if (!smallest || smallest.getWidth() * smallest.getHeight() > maxSamples) return;
  return measureBackground(await smallest.readRGB({ interleave: true }));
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
