import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createUploadService, catalogPath } from '../server/uploads.js';
import { createHandler } from '../server/app.js';
import { createWebAuth, generateWebCredentials } from '../server/web-auth.js';
import { updateCrc32c, encodeCrc32c } from '../viewer/crc32c.js';
import { buildTiff } from './helpers/tiff.js';

function memoryObjects() {
  const json = new Map(), slides = new Map(); let serial = 0;
  return {
    json, slides,
    async readJson(path) { const record = json.get(path); return record ? structuredClone(record) : { data: null, generation: 0 }; },
    async writeJson(path, data, generation) {
      if ((json.get(path)?.generation ?? 0) !== generation) throw Object.assign(new Error('Conflict'), { code: 412 });
      json.set(path, { data: structuredClone(data), generation: String(++serial) });
    },
    async startUpload(record) { return `https://storage.googleapis.com/upload/test/${record.id}`; },
    async inspectSlide(path) {
      if (!slides.has(path)) throw new Error('Incomplete');
      return slides.get(path);
    },
    async readRange(path, _generation, start, length) { return slides.get(path).bytes.subarray(start, start + length); },
    async uploadStatus(record) { return { receivedBytes: slides.has(record.slide) ? record.sizeBytes : 0, complete: slides.has(record.slide) }; },
  };
}
const input = { fileName: 'lamina.svs', title: 'Nueva lámina', sizeBytes: 1000, fingerprint: 'a'.repeat(64), crc32c: '4waSgw==' };
const origin = 'https://visor.example';
function finish(objects, upload, bytes = buildTiff({ bigTiff: true, size: 1000 })) {
  objects.slides.set(`slides/uploads/${upload.id}.svs`, {
    metadata: { size: '1000', generation: '1234567890123456', crc32c: input.crc32c, metadata: { portalUploadId: upload.id } },
    header: bytes.subarray(0, 16), bytes,
  });
}

test('El checksum incremental coincide con el vector CRC32C conocido', () => {
  let state = updateCrc32c(0xffffffff, Buffer.from('1234'));
  state = updateCrc32c(state, Buffer.from('56789'));
  assert.equal(encodeCrc32c(state), '4waSgw==');
});

test('Rechaza extensión, tamaños y nombres inválidos antes de iniciar una carga', async () => {
  const objects = memoryObjects(), uploads = createUploadService(objects);
  for (const change of [{ fileName: 'archivo.exe' }, { fileName: '../archivo.svs' }, { sizeBytes: 0 }, { sizeBytes: 51 * 1024 ** 3 }, { sizeBytes: 1.5 }, { title: 'x'.repeat(161) }, { title: {} }, { fingerprint: '' }]) {
    await assert.rejects(uploads.create({ ...input, ...change }, origin), error => error.status === 400);
  }
  assert.equal(objects.json.size, 0);
});

test('Una lámina solo aparece tras verificar el objeto, y el catálogo sobrevive al reinicio', async () => {
  const objects = memoryObjects(), uploads = createUploadService(objects);
  const upload = await uploads.create(input, origin);
  assert.deepEqual(await uploads.list(), []);
  await assert.rejects(uploads.complete(upload.id));
  finish(objects, upload);
  const item = await uploads.complete(upload.id);
  assert.equal(item.title, input.title);
  assert.equal(item.generation, '1234567890123456');
  assert.equal(item.slide, `slides/uploads/${upload.id}.svs`);
  const restarted = createUploadService(objects);
  assert.equal((await restarted.list()).length, 1);
  assert.deepEqual(await restarted.complete(upload.id), item);
  assert.equal((await restarted.list()).length, 1);
  assert.equal((await restarted.resume(upload.id)).uri, upload.uri);
});

test('No registra archivos de otro tamaño, otra sesión o cabecera inválida', async () => {
  for (const corrupt of [slide => { slide.metadata.size = '999'; }, slide => { slide.metadata.crc32c = 'AAAAAA=='; }, slide => { slide.metadata.metadata.portalUploadId = 'different'; }, slide => { slide.header = Buffer.alloc(16); }]) {
    const objects = memoryObjects(), uploads = createUploadService(objects);
    const upload = await uploads.create(input, origin);
    finish(objects, upload); corrupt(objects.slides.get(`slides/uploads/${upload.id}.svs`));
    await assert.rejects(uploads.complete(upload.id), error => error.status === 422);
    assert.deepEqual(await uploads.list(), []);
  }
});

test('No registra un TIFF con directorios cíclicos o fuera del archivo', async () => {
  for (const bytes of [buildTiff({ bigTiff: true, size: 1000, cycle: true }), buildTiff({ size: 1000, cycle: true }), buildTiff({ size: 1000, nextOffset: 5000 })]) {
    const objects = memoryObjects(), uploads = createUploadService(objects);
    const upload = await uploads.create(input, origin);
    finish(objects, upload, bytes);
    await assert.rejects(uploads.complete(upload.id), error => error.status === 422 && /estructura interna/.test(error.message));
    assert.deepEqual(await uploads.list(), []);
  }
});

test('Dos finalizaciones concurrentes conservan ambas láminas mediante precondiciones', async () => {
  const objects = memoryObjects();
  const left = createUploadService(objects), right = createUploadService(objects);
  const first = await left.create(input, origin), second = await right.create({ ...input, title: 'Segunda lámina' }, origin);
  finish(objects, first); finish(objects, second);
  await Promise.all([left.complete(first.id), right.complete(second.id)]);
  const cases = (await objects.readJson(catalogPath)).data;
  assert.equal(cases.length, 2);
  assert.equal(new Set(cases.map(item => item.id)).size, 2);
});

test('API protege las cargas, rechaza otros orígenes y no filtra errores privados', async () => {
  const credentials = await generateWebCredentials(), objects = memoryObjects();
  const uploads = createUploadService(objects);
  const handler = createHandler({ config: { project: 'p', bucket: 'b', signer: 's' }, uploads, signObject: async () => ({ url: 'https://storage.example/read' }) });
  const authenticate = createWebAuth(credentials.config, { secure: false });
  const server = createServer((req, res) => authenticate(req, res, () => handler(req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/uploads`, { method: 'POST' })).status, 401);
    const login = await fetch(`${base}/auth/session`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ username: credentials.username, password: credentials.password }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const headers = { cookie, origin: base, 'content-type': 'application/json' };
    assert.equal((await fetch(`${base}/api/uploads`, { method: 'POST', headers: { ...headers, origin: 'https://evil.example' }, body: JSON.stringify(input) })).status, 403);
    assert.equal((await fetch(`${base}/api/uploads`, { method: 'POST', headers, body: JSON.stringify({ ...input, title: 'x'.repeat(5000) }) })).status, 413);
    const response = await fetch(`${base}/api/uploads`, { method: 'POST', headers, body: JSON.stringify(input) });
    assert.equal(response.status, 201);
    const upload = await response.json(); finish(objects, upload);
    const complete = await fetch(`${base}/api/uploads/${upload.id}/complete`, { method: 'POST', headers });
    assert.equal(complete.status, 200);
    const item = (await complete.json()).case;
    const catalog = await (await fetch(`${base}/api/cases`, { headers: { cookie } })).json();
    assert.ok(catalog.cases.some(entry => entry.id === item.id));
    assert.ok(!JSON.stringify(catalog).includes('upload/test'));
    assert.ok(!JSON.stringify(catalog).includes('slides/uploads'));
    assert.equal((await fetch(`${base}/api/cases/${item.id}/access`, { method: 'POST', headers })).status, 200);
    objects.startUpload = async () => { throw new Error('SECRET_SESSION_URI'); };
    const failed = await fetch(`${base}/api/uploads`, { method: 'POST', headers, body: JSON.stringify(input) });
    assert.equal(failed.status, 500);
    assert.ok(!(await failed.text()).includes('SECRET'));
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
