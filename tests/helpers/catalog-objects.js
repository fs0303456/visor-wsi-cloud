import { buildTiff } from './tiff.js';

export function memoryCatalogObjects() {
  const records = new Map(), slides = new Map(); let serial = 0;
  return {
    records, slides,
    async readJson(path) { return structuredClone(records.get(path) ?? { data: null, generation: 0 }); },
    async writeJson(path, data, generation) {
      if ((records.get(path)?.generation ?? 0) !== generation) throw Object.assign(new Error('Conflict'), { code: 412 });
      records.set(path, { data: structuredClone(data), generation: String(++serial) });
    },
    async startUpload(record) { return `https://storage.googleapis.com/upload/catalog-test/${record.id}`; },
    async inspectSlide(path) { if (!slides.has(path)) throw new Error('Incomplete'); return slides.get(path); },
    async readRange(path, _generation, start, length) { return slides.get(path).bytes.subarray(start, start + length); },
    async uploadStatus(record) { return { receivedBytes: slides.has(record.slide) ? record.sizeBytes : 0, complete: slides.has(record.slide) }; },
  };
}

export function finishCatalogUpload(objects, upload, size, crc32c, header) {
  const bytes = buildTiff({ bigTiff: true, size: Math.max(size, 64) });
  objects.slides.set(`slides/uploads/${upload.id}.svs`, {
    metadata: { size: String(size), generation: '1234567890123456', crc32c, metadata: { portalUploadId: upload.id } },
    header: header ?? bytes.subarray(0, 16), bytes,
  });
}
