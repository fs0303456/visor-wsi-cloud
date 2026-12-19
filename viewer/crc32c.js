// CRC32C (Castagnoli), en el mismo orden de bytes usado por Cloud Storage.
const table = new Uint32Array(256);
for (let index = 0; index < 256; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0x82f63b78 : value >>> 1;
  table[index] = value >>> 0;
}
export function updateCrc32c(state, bytes) {
  for (let index = 0; index < bytes.length; index++) state = table[(state ^ bytes[index]) & 255] ^ (state >>> 8);
  return state >>> 0;
}
export function encodeCrc32c(state) {
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setUint32(0, (state ^ 0xffffffff) >>> 0);
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}
