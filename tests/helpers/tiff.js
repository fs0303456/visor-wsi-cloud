// Construye TIFF/BigTIFF mínimos y ficticios para probar la cadena de directorios.
// Cada directorio tiene una sola entrada (ImageWidth = 1).
export function buildTiff({ bigTiff = false, littleEndian = true, size = 1000, directories = 1, cycle = false, nextOffset } = {}) {
  const bytes = Buffer.alloc(size);
  const u16 = (value, at) => littleEndian ? bytes.writeUInt16LE(value, at) : bytes.writeUInt16BE(value, at);
  const u32 = (value, at) => littleEndian ? bytes.writeUInt32LE(value, at) : bytes.writeUInt32BE(value, at);
  const u64 = (value, at) => littleEndian ? bytes.writeBigUInt64LE(BigInt(value), at) : bytes.writeBigUInt64BE(BigInt(value), at);
  bytes.write(littleEndian ? 'II' : 'MM', 0, 'latin1');
  const first = bigTiff ? 16 : 8;
  if (bigTiff) { u16(43, 2); u16(8, 4); u16(0, 6); u64(first, 8); }
  else { u16(42, 2); u32(first, 4); }
  const directorySize = bigTiff ? 8 + 20 + 8 : 2 + 12 + 4;
  for (let index = 0; index < directories; index++) {
    const at = first + index * directorySize;
    if (bigTiff) { u64(1, at); u16(256, at + 8); u16(3, at + 10); u64(1, at + 12); u16(1, at + 20); }
    else { u16(1, at); u16(256, at + 2); u16(3, at + 4); u32(1, at + 6); u16(1, at + 10); }
    const last = index === directories - 1;
    const next = last ? (nextOffset ?? (cycle ? first : 0)) : at + directorySize;
    if (bigTiff) u64(next, at + 28); else u32(next, at + 14);
  }
  return bytes;
}
