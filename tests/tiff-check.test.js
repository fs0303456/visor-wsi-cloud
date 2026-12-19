import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectTiffChain, TiffStructureError } from '../server/tiff-check.js';
import { buildTiff } from './helpers/tiff.js';

const reader = bytes => {
  const reader = async (start, length) => { reader.calls++; return bytes.subarray(start, start + length); };
  reader.calls = 0;
  return reader;
};
const inspect = (bytes, limits) => inspectTiffChain(reader(bytes), bytes.length, limits);
const rejected = promise => assert.rejects(promise, TiffStructureError);

test('Acepta cadenas terminadas en TIFF y BigTIFF, en ambos órdenes de bytes', async () => {
  for (const bigTiff of [false, true]) {
    for (const littleEndian of [true, false]) {
      assert.deepEqual(await inspect(buildTiff({ bigTiff, littleEndian, directories: 6 })), { directories: 6, bigTiff });
    }
  }
});

test('Rechaza un directorio que apunta a sí mismo o a uno anterior', async () => {
  for (const bigTiff of [false, true]) {
    await rejected(inspect(buildTiff({ bigTiff, cycle: true })));
    await rejected(inspect(buildTiff({ bigTiff, directories: 5, cycle: true })));
  }
});

test('El recorrido de un ciclo termina con pocas lecturas', async () => {
  const read = reader(buildTiff({ directories: 3, cycle: true }));
  await rejected(inspectTiffChain(read, 1000));
  assert.ok(read.calls <= 1 + 3 * 2, `lecturas: ${read.calls}`);
});

test('Rechaza directorios fuera del archivo, vacíos o demasiado numerosos', async () => {
  await rejected(inspect(buildTiff({ nextOffset: 5000 })));
  await rejected(inspect(buildTiff({ bigTiff: true, nextOffset: 2 ** 60 })));
  await rejected(inspect(buildTiff().subarray(0, 12)));
  const empty = buildTiff(); empty.writeUInt16LE(0, 8);
  await rejected(inspect(empty));
  await rejected(inspect(buildTiff({ directories: 5 }), { maxDirectories: 4, maxEntries: 10 }));
  await rejected(inspect(Buffer.from('not a tiff at all')));
});
