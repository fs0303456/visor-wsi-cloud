import { readMagnification, readMicronsPerPixel } from '../viewer/magnification.js';

// Reconstrucción del lado servidor. Jamás se copian cabeceras, huecos o directorios
// del archivo original. Un rango sólo puede leer la cabecera nueva y teselas filtradas.
const MiB = 1024 * 1024;
export class UnsupportedSlide extends Error {}
function check(condition) {
  if (!condition) throw new UnsupportedSlide('Formato no compatible con la vista protegida.');
}

// Conservar solo marcadores técnicos de JPEG secuencial, hasta EOI. Se retiran
// comentarios, EXIF, XMP, perfiles y cualquier otro APPn, incluso de JPEGTables.
export function cleanJpeg(src, tile) {
  check(src.readUInt16BE(0) === 0xffd8);
  let frame = false, scan = false, cursor = 2;
  const parts = [src.subarray(0, 2)];
  while (cursor < src.length) {
    const start = cursor;
    check(src[cursor++] === 255);
    const code = src[cursor++];
    if (code === 0xd9) {
      check(tile ? scan : !frame && !scan);
      parts.push(src.subarray(start, cursor));
      return Buffer.concat(parts);
    }
    const len = src.readUInt16BE(cursor);
    check(len >= 2 && cursor + len <= src.length);
    if ((code >= 0xe0 && code <= 0xef) || code === 0xfe) { cursor += len; continue; }
    check(!scan && [0xdb, 0xc4, 0xdd, 0xc0, 0xda].includes(code));
    if (code === 0xc0) {
      check(tile && !frame && len === 17 && src[cursor + 2] === 8 && src[cursor + 7] === 3);
      check(src.readUInt16BE(cursor + 3) === tile.height && src.readUInt16BE(cursor + 5) === tile.width);
      frame = true;
    }
    cursor += len;
    if (code === 0xda) {
      check(frame && len === 12);
      scan = true;
      while (cursor < src.length) {
        const next = src.indexOf(255, cursor);
        check(next >= 0);
        const marker = src[next + 1];
        if (marker !== 0 && !(marker >= 0xd0 && marker <= 0xd7)) { cursor = next; break; }
        cursor = next + 2;
      }
    }
    parts.push(src.subarray(start, cursor));
  }
  check(false);
}

const bytesPerType = { 2: 1, 3: 2, 4: 4, 7: 1, 16: 8 };
const number = (buffer, at, bytes) => {
  const n = bytes === 8 ? Number(buffer.readBigUInt64LE(at)) : buffer.readUIntLE(at, bytes);
  check(Number.isSafeInteger(n));
  return n;
};
const put64 = (buffer, at, value) => buffer.writeBigUInt64LE(BigInt(value), at);

async function readLevels(read, size) {
  const header = await read(0, 16);
  const magic = header.readUInt16LE(2);
  check(header.toString('ascii', 0, 2) === 'II' && (magic === 42 || magic === 43));
  const big = magic === 43;
  if (big) check(header.readUInt32LE(4) === 8);
  const word = big ? 8 : 4, prefix = big ? 8 : 2, stride = big ? 20 : 12;
  let offset = number(header, word, word), tiles = 0;
  const visited = new Set(), levels = [];
  while (offset) {
    check(visited.size < 64 && !visited.has(offset) && offset < size);
    visited.add(offset);
    const dir = await read(offset, Math.min(8192, size - offset));
    const count = number(dir, 0, prefix);
    check(count && count <= 384 && prefix + stride * count + word <= dir.length);
    const tags = new Map();
    for (let i = 0; i < count; i++) {
      const p = prefix + i * stride;
      const id = dir.readUInt16LE(p);
      check(!tags.has(id));
      tags.set(id, { type: dir.readUInt16LE(p + 2), count: number(dir, p + 4, word), at: p + 4 + word });
    }
    offset = number(dir, prefix + count * stride, word);
    function scalar(id, fallback) {
      const tag = tags.get(id);
      if (!tag) return fallback;
      check(tag.count === 1 && [3, 4].includes(tag.type));
      return number(dir, tag.at, bytesPerType[tag.type]);
    }
    async function field(id, types, limit) {
      const tag = tags.get(id);
      check(types.includes(tag?.type) && tag.count <= limit);
      const length = tag.count * bytesPerType[tag.type];
      if (length <= word) return dir.subarray(tag.at, tag.at + length);
      const start = number(dir, tag.at, word);
      check(start + length <= size);
      return read(start, length);
    }
    if (!tags.has(324) || scalar(254, 0) !== 0) { check(levels.length); continue; }
    const description = tags.has(270) ? (await field(270, [2], 65536)).toString('latin1') : '';
    if (/\b(?:label|macro|thumbnail|overview)\b/i.test(description)) { check(levels.length); continue; }
    const width = scalar(256), height = scalar(257), photo = scalar(262);
    const tile = { width: scalar(322), height: scalar(323) };
    check(width && height && [tile.width, tile.height].every(n => n >= 64 && n <= 2048));
    check([2, 6].includes(photo) && scalar(259) === 7 && scalar(277) === 3 && scalar(284, 1) === 1);
    if (levels.length) {
      const base = levels[0];
      // Sólo niveles sucesivos del mismo campo y formato.
      check(width < levels.at(-1).width && height < levels.at(-1).height);
      check(Math.abs(width / height / (base.width / base.height) - 1) < .005);
      check(base.tile.width === tile.width && base.tile.height === tile.height);
    }
    const n = Math.ceil(width / tile.width) * Math.ceil(height / tile.height);
    tiles += n;
    check(tiles <= 400000 && tags.get(324).count === n && tags.get(325)?.count === n);
    const [offsets, sizes, tables] = await Promise.all([
      field(324, [3, 4, 16], n), field(325, [3, 4, 16], n),
      tags.has(347) ? field(347, [7], 65536).then(b => cleanJpeg(b)) : undefined,
    ]);
    const starts = new Float64Array(n), lengths = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const start = number(offsets, i * (offsets.length / n), offsets.length / n);
      const len = number(sizes, i * (sizes.length / n), sizes.length / n);
      check(len >= 32 && len <= 4 * MiB && start + len <= size);
      starts[i] = start;
      lengths[i] = len;
    }
    const calibration = [];
    if (!levels.length) {
      const mag = readMagnification(description);
      const mpp = readMicronsPerPixel(description);
      if (!mag.estimated) calibration.push('AppMag=' + mag.value);
      if (mpp) calibration.push('MPP=' + mpp);
    }
    levels.push({ width, height, tile, photo, n, starts, lengths, tables, calibration });
  }
  check(levels.length);
  return levels;
}

// El archivo virtual es BigTIFF, con datos de teselas contiguos tras los índices.
function makeHeader(levels) {
  const align = n => Math.ceil(n / 8) * 8;
  let size = 16;
  for (const level of levels) {
    const { width, height, tile, photo, n, tables, calibration } = level;
    const tags = [[254,4,0], [256,4,width], [257,4,height], [258,3,Buffer.from([8,0,8,0,8,0])], [259,3,7], [262,3,photo]];
    if (calibration.length) tags.push([270,2,Buffer.from(calibration.join('|') + '\0')]);
    level.offsets = Buffer.alloc(n * 8);
    const counts = Buffer.alloc(n * 4);
    level.lengths.forEach((length, i) => counts.writeUInt32LE(length, i * 4));
    tags.push([277,3,3], [284,3,1], [322,4,tile.width], [323,4,tile.height], [324,16,level.offsets], [325,4,counts]);
    if (tables) tags.push([347,7,tables]);
    level.tags = tags;
    size += align(16 + tags.length * 20);
    for (const [, , v] of tags) if (v.length > 8) size += align(v.length);
  }
  const header = Buffer.alloc(size);
  header.write('II'); header.writeUInt16LE(43, 2); header.writeUInt16LE(8, 4);
  let pointer = 8, cursor = 16;
  for (const level of levels) {
    level.begin = size;
    for (let i = 0; i < level.n; i++) {
      put64(level.offsets, i * 8, size);
      size += level.lengths[i];
    }
    level.end = size;
    put64(header, pointer, cursor);
    put64(header, cursor, level.tags.length);
    let at = cursor + 8;
    pointer = at + level.tags.length * 20;
    cursor = align(pointer + 8);
    for (const [id, type, value] of level.tags) {
      header.writeUInt16LE(id, at); header.writeUInt16LE(type, at + 2);
      put64(header, at + 4, Buffer.isBuffer(value) ? value.length / bytesPerType[type] : 1);
      if (typeof value === 'number') header.writeUInt32LE(value, at + 12);
      else if (value.length <= 8) value.copy(header, at + 12);
      else { put64(header, at + 12, cursor); value.copy(header, cursor); cursor += align(value.length); }
      if (id === 324) level.offsets = header.subarray(value.length <= 8 ? at + 12 : cursor - value.length, value.length <= 8 ? at + 20 : cursor);
      at += 20;
    }
    delete level.tags;
  }
  return { header, size };
}

export async function buildSharedTiff(read, originalSize) {
  const levels = await readLevels(read, originalSize);
  return virtualImage(levels, read);
}

// Reutilizar únicamente el nivel más pequeño de la pirámide validada.
export async function reducedTiff(read, originalSize) {
  const level = (await readLevels(read, originalSize)).at(-1);
  check(level.width * level.height <= 32_000_000 && level.n <= 1024);
  const small = virtualImage([level], read);
  check(small.size <= 8 * MiB);
  return small.range(0, small.size - 1);
}

function virtualImage(levels, read) {
  const { header, size } = makeHeader(levels);
  return { size, async range(start, end) {
    check(start >= 0 && start <= end && end < size && end - start < 8 * MiB);
    const result = Buffer.alloc(end - start + 1);
    if (start < header.length) header.copy(result, 0, start, end + 1);
    for (const level of levels) {
      if (end < level.begin || start >= level.end) continue;
      const { starts, lengths, offsets, n, tile } = level;
      const at = i => number(offsets, i * 8, 8);
      let lo = 0, hi = n;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (at(mid) <= start) lo = mid; else hi = mid;
      }
      // Agrupar teselas físicamente consecutivas. Nunca copiar los huecos originales.
      while (lo < n && at(lo) <= end) {
        const first = lo;
        let length = lengths[lo++];
        while (lo < n && at(lo) <= end && starts[lo] === starts[first] + length && length + lengths[lo] <= 4 * MiB) length += lengths[lo++];
        const chunk = await read(starts[first], length);
        for (let i = first; i < lo; i++) {
          const from = starts[i] - starts[first];
          const jpeg = cleanJpeg(chunk.subarray(from, from + lengths[i]), tile);
          const delta = at(i) - start;
          if (jpeg.length + delta > 0) jpeg.copy(result, Math.max(0, delta), Math.max(0, -delta));
        }
      }
    }
    return result;
  } };
}
