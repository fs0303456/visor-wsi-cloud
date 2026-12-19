import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createUploadService, catalogPath, uniquePhotoTitle, maxPhotoBytes } from '../server/uploads.js';
import { createHandler } from '../server/app.js';

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const slide = { id: 'SVS-1', title: '4792-2026', slide: 'slides/uploads/1.svs', generation: '7', images: [], folderId: 'f1', folderIds: ['f1', 'f2'] };

function memoryObjects(cases = [slide]) {
  const json = new Map([[catalogPath, { data: cases, generation: '1' }]]), photos = new Map(); let serial = 1;
  return {
    json, photos,
    async readJson(path) { const record = json.get(path); return record ? structuredClone(record) : { data: null, generation: 0 }; },
    async writeJson(path, data, generation) {
      if ((json.get(path)?.generation ?? 0) !== generation) throw Object.assign(new Error('Conflict'), { code: 412 });
      json.set(path, { data: structuredClone(data), generation: String(++serial) });
    },
    async savePhoto(path, bytes) { photos.set(path, bytes); return '99'; },
  };
}

test('Los nombres repetidos en una carpeta reciben un sufijo', () => {
  assert.equal(uniquePhotoTitle('4792-1-26.jpg', ['otra.jpg']), '4792-1-26.jpg');
  assert.equal(uniquePhotoTitle('4792-1-26.jpg', ['4792-1-26.JPG', '4792-1-26 (2).jpg']), '4792-1-26 (3).jpg');
});

test('Registra la fotografía en las carpetas de su lámina, bajo el prefijo escribible', async () => {
  const objects = memoryObjects(), uploads = createUploadService(objects);
  const first = await uploads.addPhoto(slide, { bytes: jpeg, title: '4792-1-26.jpg', folderIds: slide.folderIds });
  assert.match(first.id, /^FOTO-[0-9a-f-]{36}$/);
  assert.match(first.slide, /^slides\/uploads\/photos\/[0-9a-f-]{36}\.jpg$/);
  assert.deepEqual([first.kind, first.folderIds, first.generation, first.sourceCaseId, first.sizeBytes], ['photo', ['f1', 'f2'], '99', 'SVS-1', jpeg.length]);
  assert.deepEqual(objects.photos.get(first.slide), jpeg);
  const second = await uploads.addPhoto(slide, { bytes: jpeg, title: '4792-1-26.jpg', folderIds: ['f2'] });
  assert.equal(second.title, '4792-1-26 (2).jpg');
  assert.equal(objects.json.get(catalogPath).data.length, 3);
});

test('Rechaza datos que no son JPEG, nombres inválidos, exceso de tamaño y fotos de fotos', async () => {
  const uploads = createUploadService(memoryObjects());
  const attempts = [
    [slide, { bytes: Buffer.from('GIF89a'), title: 'a.jpg' }, 400],
    [slide, { bytes: jpeg, title: '../a.jpg' }, 400],
    [slide, { bytes: jpeg, title: 'a.exe' }, 400],
    [slide, { bytes: Buffer.concat([jpeg, Buffer.alloc(maxPhotoBytes)]), title: 'a.jpg' }, 413],
    [{ ...slide, kind: 'photo' }, { bytes: jpeg, title: 'a.jpg' }, 400],
  ];
  for (const [item, input, status] of attempts) await assert.rejects(uploads.addPhoto(item, input), error => error.status === status);
});

test('La ruta guarda la fotografía y la devuelve como elemento del catálogo', async () => {
  const objects = memoryObjects(), uploads = createUploadService(objects);
  const server = createServer(createHandler({ config: { project: 'p', bucket: 'b', signer: 's' }, uploads, signObject: async () => ({}) }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const send = (id, body, headers = {}) => fetch(`${base}/api/cases/${id}/photos?title=${encodeURIComponent('4792-1-26.jpg')}`,
      { method: 'POST', body, headers: { 'Content-Type': 'image/jpeg', Origin: base, ...headers } });
    assert.equal((await send('SVS-1', jpeg, { Origin: '' })).status, 403);
    assert.equal((await send('SVS-1', jpeg, { 'Content-Type': 'image/png' })).status, 415);
    assert.equal((await send('NADA', jpeg)).status, 404);
    const response = await send('SVS-1', jpeg);
    assert.equal(response.status, 201);
    const { case: photo } = await response.json();
    assert.deepEqual([photo.kind, photo.title, photo.folderIds], ['photo', '4792-1-26.jpg', ['f1', 'f2']]);
    assert.ok(!JSON.stringify(photo).includes('slides/'));
    const listed = await (await fetch(`${base}/api/cases`)).json();
    assert.equal(listed.cases.find(item => item.id === photo.id)?.kind, 'photo');
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
