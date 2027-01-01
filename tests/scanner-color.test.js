import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMatrix, colorMatrix, isNeutral, measureBackground, readBackground } from '../viewer/scanner-color.js';
const fill = (color, n) => Array.from({ length: n }, () => color).flat();
const apply = (rgb, matrix) => { const data = new Uint8ClampedArray([...rgb, 255]); applyMatrix(data, matrix); return [...data]; };

test('Mide el fondo sin confundirlo con el tejido ni con el relleno del escáner', () => {
  assert.deepEqual(measureBackground([...fill([232, 252, 246], 40), ...fill([190, 110, 190], 60), ...fill([255, 255, 255], 500), ...fill([0, 0, 0], 500)]), [232, 252, 246]);
});
test('Sin fondo claro suficiente no hay corrección', () => {
  assert.equal(measureBackground([...fill([232, 252, 246], 1), ...fill([190, 110, 190], 99)]), undefined);
  assert.equal(measureBackground([]), undefined);
  assert.ok(isNeutral(colorMatrix()));
});
test('El muestreo de niveles grandes usa bloques distintos y respeta el límite y los bordes', async () => {
  const windows = new Set();
  let color = [232, 252, 246];
  const page = {
    getWidth: () => 3100, getHeight: () => 2000, getTileWidth: () => 512, getTileHeight: () => 512,
    async readRGB({ window: [x,y,right,bottom] }) {
      assert.ok(x >= 0 && y >= 0 && right <= 3100 && bottom <= 2000);
      assert.ok(x % 512 === 0 && y % 512 === 0 && right > x && bottom > y);
      assert.ok(!windows.has(x + ',' + y));
      windows.add(x + ',' + y);
      return Uint8Array.from(color);
    }
  };
  assert.deepEqual(await readBackground([page]), color);
  assert.ok(windows.size >= 4 && windows.size * 512 * 512 <= 6000000);
  windows.clear();
  color = [150, 70, 175];
  assert.equal(await readBackground([page]), undefined);
  assert.equal(await readBackground([]), undefined);
});
test('El fondo queda neutro y la transparencia no cambia', () => {
  assert.deepEqual(apply([232, 252, 246], colorMatrix([232, 252, 246])), [250, 250, 250, 255]);
  assert.deepEqual(apply([232, 252, 246], colorMatrix([232, 252, 246], 100)), [250, 250, 250, 255]);
});
test('Menos violeta quita azul al magenta y respeta los grises', () => {
  const matrix = colorMatrix(undefined, 100);
  assert.deepEqual(apply([120, 120, 120], matrix), [120, 120, 120, 255]);
  const [r, g, b] = apply([200, 120, 210], matrix);
  assert.deepEqual([r, g], [200, 120]); assert.ok(b < 180);
});
