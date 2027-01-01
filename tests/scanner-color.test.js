import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMatrix, colorMatrix, isNeutral, measureBackground } from '../viewer/scanner-color.js';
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
