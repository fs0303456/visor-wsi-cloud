// Recorre la cadena de directorios (IFD) de un TIFF/BigTIFF sin descargar el archivo completo.
// El visor (geotiff-tilesource) sigue esa cadena sin detectar ciclos: un directorio que apunta
// a uno anterior bloquea la pestaña y agota su memoria. Esta comprobación rechaza esos archivos
// antes de registrarlos en el catálogo compartido.

export const tiffLimits = { maxDirectories: 64, maxEntries: 4096 };

export class TiffStructureError extends Error {}

function offsetValue(value) {
  const number = typeof value === 'bigint' ? Number(value) : value;
  if (!Number.isSafeInteger(number)) throw new TiffStructureError('Offset fuera de rango.');
  return number;
}

/**
 * @param {(start: number, length: number) => Promise<Uint8Array>} read lee `length` bytes desde `start`.
 * @param {number} size tamaño total del archivo.
 * @returns {Promise<{ directories: number, bigTiff: boolean }>}
 */
export async function inspectTiffChain(read, size, limits = tiffLimits) {
  const header = await read(0, 16);
  if (header.length < 8) throw new TiffStructureError('Cabecera incompleta.');
  const order = String.fromCharCode(header[0], header[1]);
  if (order !== 'II' && order !== 'MM') throw new TiffStructureError('Orden de bytes desconocido.');
  const little = order === 'II';
  const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (bytes, at) => view(bytes).getUint16(at, little);
  const u32 = (bytes, at) => view(bytes).getUint32(at, little);
  const u64 = (bytes, at) => view(bytes).getBigUint64(at, little);
  const magic = u16(header, 2);
  let bigTiff, offset;
  if (magic === 42) { bigTiff = false; offset = u32(header, 4); }
  else if (magic === 43) {
    if (header.length < 16 || u16(header, 4) !== 8 || u16(header, 6) !== 0) throw new TiffStructureError('Cabecera BigTIFF inválida.');
    bigTiff = true; offset = offsetValue(u64(header, 8));
  } else throw new TiffStructureError('No es un TIFF.');

  const countSize = bigTiff ? 8 : 2, entrySize = bigTiff ? 20 : 12, pointerSize = bigTiff ? 8 : 4;
  const visited = new Set();
  if (offset === 0) throw new TiffStructureError('El archivo no contiene directorios.');
  while (offset !== 0) {
    if (visited.has(offset)) throw new TiffStructureError('La cadena de directorios contiene un ciclo.');
    if (visited.size >= limits.maxDirectories) throw new TiffStructureError('El archivo tiene demasiados directorios.');
    if (offset < 8 || offset + countSize > size) throw new TiffStructureError('Directorio fuera del archivo.');
    visited.add(offset);
    const countBytes = await read(offset, countSize);
    if (countBytes.length < countSize) throw new TiffStructureError('Directorio incompleto.');
    const count = bigTiff ? offsetValue(u64(countBytes, 0)) : u16(countBytes, 0);
    if (count === 0 || count > limits.maxEntries) throw new TiffStructureError('Número de entradas inválido.');
    const pointerAt = offset + countSize + count * entrySize;
    if (pointerAt + pointerSize > size) throw new TiffStructureError('Directorio fuera del archivo.');
    const pointer = await read(pointerAt, pointerSize);
    if (pointer.length < pointerSize) throw new TiffStructureError('Directorio incompleto.');
    offset = bigTiff ? offsetValue(u64(pointer, 0)) : u32(pointer, 0);
  }
  return { directories: visited.size, bigTiff };
}
