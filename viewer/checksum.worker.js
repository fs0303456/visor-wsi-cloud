import { updateCrc32c, encodeCrc32c } from './crc32c.js';

self.onmessage = async ({ data: file }) => {
  try {
    let state = 0xffffffff;
    for (let offset = 0; offset < file.size; offset += 8 * 1024 * 1024) {
      const bytes = new Uint8Array(await file.slice(offset, offset + 8 * 1024 * 1024).arrayBuffer());
      state = updateCrc32c(state, bytes);
      self.postMessage({ progress: Math.min(file.size, offset + bytes.length) / file.size });
    }
    self.postMessage({ crc32c: encodeCrc32c(state) });
  } catch { self.postMessage({ error: 'No se pudo leer el archivo completo. Vuelve a seleccionarlo.' }); }
};
