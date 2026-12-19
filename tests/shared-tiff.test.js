import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSharedTiff, cleanJpeg, UnsupportedSlide } from '../server/shared-tiff.js';
import { createDemoTiff } from '../server/demo.js';

const segment = (marker, data) => Buffer.concat([Buffer.from([255, marker, 0, data.length + 2]), Buffer.from(data)]);
const jpeg = Buffer.concat([
  Buffer.from([255,216]), segment(225, 'PRIVATE EXIF'), segment(254, 'PRIVATE COMMENT'),
  segment(192, [8,1,0,1,0,3,1,17,0,2,17,0,3,17,0]),
  segment(218, [3,1,0,2,0,3,0,0,63,0]),
  Buffer.from([1,2,3,255,0,4,255,217]), Buffer.from('PRIVATE TAIL'),
]);

function syntheticSlide() {
  const source = createDemoTiff();
  // Un IFD clásico con descripción privada, teselas JPEG de prueba y etiqueta adicional.
  const main = 8, counts = source.readUInt32LE(main + 2 + 11 * 12 + 8);
  const pixels = source.readUInt32LE(source.readUInt32LE(main + 2 + 10 * 12 + 8));
  source.writeUInt16LE(7, main + 2 + 4 * 12 + 8);
  const description = Buffer.from('PRIVATE NAME|AppMag=40|MPP=0.25\0');
  const tag = main + 2 + 12 * 12;
  source.writeUInt16LE(13, main);
  source.writeUInt16LE(270, tag); source.writeUInt16LE(2, tag + 2);
  source.writeUInt32LE(description.length, tag + 4); source.writeUInt32LE(320, tag + 8);
  description.copy(source, 320);
  source.writeUInt32LE(368, tag + 12);
  source.fill(0, 368, 386);
  source.writeUInt16LE(1, 368); source.writeUInt16LE(254, 370); source.writeUInt16LE(4, 372);
  source.writeUInt32LE(1, 374); source.writeUInt32LE(1, 378);
  source.write('PRIVATE LABEL', 388);
  for (let i = 0; i < 12; i++) {
    source.writeUInt32LE(jpeg.length, counts + i * 4);
    jpeg.copy(source, pixels + 256 * 256 * 3 * i);
  }
  return source;
}

test('Recrea un TIFF sin etiquetas, EXIF, comentarios ni huecos de la fuente y conserva la calibración', async () => {
  const src = syntheticSlide();
  const image = await buildSharedTiff(async (start, n) => src.subarray(start, start + n), src.length);
  const all = await image.range(0, image.size - 1);
  assert.ok(image.size < 4096);
  assert.equal(all.readUInt16LE(2), 43);
  assert.equal(all.includes('PRIVATE'), false);
  assert.equal(all.includes('AppMag=40|MPP=0.25'), true);
  const clean = cleanJpeg(jpeg, { width: 256, height: 256 });
  assert.ok(all.includes(clean));
  const parts = [];
  for (let at = 0; at < all.length; at += 23) parts.push(await image.range(at, Math.min(all.length - 1, at + 22)));
  assert.deepEqual(Buffer.concat(parts), all);
  await assert.rejects(() => image.range(0, image.size), UnsupportedSlide);
});

test('La vista protegida rechaza imágenes incompatibles en vez de devolver datos originales', async () => {
  const src = createDemoTiff();
  await assert.rejects(() => buildSharedTiff(async (start, n) => src.subarray(start, start + n), src.length), UnsupportedSlide);
  assert.throws(() => cleanJpeg(jpeg, { width: 1024, height: 512 }), UnsupportedSlide);
  assert.throws(() => cleanJpeg(jpeg.subarray(0, -15), { width: 256, height: 256 }), UnsupportedSlide);
});
