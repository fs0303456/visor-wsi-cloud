import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHandler, parseRange } from '../server/app.js';
import { validateCatalog } from '../server/catalog.js';
import { checkRange } from '../scripts/test-range.js';
import { createDemoTiff } from '../server/demo.js';

const config = { project: 'test-project', bucket: 'bucket', signer: 'signer@example.test' };
async function withServer(options, callback) {
  const server = createServer(createHandler({ config, ...options }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await callback(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
test('Range maneja rangos de inicio, sufijos y rangos inválidos', () => {
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=-20', 100), { start: 80, end: 99 });
  assert.deepEqual(parseRange('bytes=80-999', 100), { start: 80, end: 99 });
  for (const header of ['bytes=100-', 'bytes=5-4', 'bytes=0-1,4-5', 'bytes=-0', 'bytes=-', 'invalid']) assert.equal(parseRange(header, 100), false);
});
test('El catálogo rechaza escapes de rutas, duplicados y generaciones inválidas', () => {
  for (const cases of [[{ id: 'X', slide: '../secret' }], [{ id: 'X', slide: 'slides/a?secret' }], [{ id: 'X', slide: 'slides/a', generation: 'x' }], [{ id: 'X', slide: 'slides/a' }, { id: 'X', slide: 'slides/b' }]]) assert.throws(() => validateCatalog(cases));
});
test('Solo firma objetos del catálogo, fija la generación y no expone rutas en el listado', async () => {
  const signed = [];
  await withServer({ cases: [{ id: 'TEST-001', slide: 'slides/private.svs', generation: '12345', images: ['images/TEST-001/a.jpg'] }],
    signObject: async (path, generation) => { signed.push({ path, generation }); return { url: 'https://storage.example/signed', expiresAt: '2030-01-01' }; } }, async base => {
    const cases = await (await fetch(`${base}/api/cases`)).text();
    assert.ok(!cases.includes('private.svs'));
    assert.equal((await fetch(`${base}/api/cases/UNKNOWN/access`, { method: 'POST' })).status, 404);
    assert.equal(signed.length, 0);
    const result = await fetch(`${base}/api/cases/TEST-001/access`, { method: 'POST' });
    assert.equal(result.status, 200); assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual(signed[0], { path: 'slides/private.svs', generation: '12345' });
    const data = await result.json();
    assert.equal(data.images.length, 1);
    assert.equal(data.slideId, 'TEST-001');
    assert.equal(data.generation, '12345');
    assert.match(data.sourceId, /^[a-f0-9]{64}$/);
    const cross = await fetch(`${base}/api/cases/TEST-001/access`, { method: 'POST', headers: { origin: 'https://untrusted.example' } });
    assert.equal(cross.status, 403);
  });
});
test('Los errores de autenticación no filtran el error original', async () => {
  await withServer({ cases: [{ id: 'X', slide: 'slides/x.svs' }], signObject: async () => { throw new Error('SECRET_URL_TOKEN'); } }, async base => {
    const response = await fetch(`${base}/api/cases/X/access`, { method: 'POST' });
    assert.equal(response.status, 502); assert.ok(!(await response.text()).includes('SECRET'));
    assert.equal((await fetch(`${base}/.env`)).status, 404);
    assert.equal((await fetch(`${base}/data/cases.json`)).status, 404);
  });
});
test('La demostración devuelve bytes exactos de inicio, centro y final', async () => {
  const tiff = createDemoTiff();
  assert.equal(tiff.toString('ascii', 0, 2), 'II');
  await withServer({ demoBuffer: tiff }, async base => {
    const url = `${base}/demo/slide.tif`;
    const first = await checkRange(url, 0, 1048575);
    assert.equal(first.bytes, 1048576); assert.equal(first.total, tiff.length);
    await checkRange(url, tiff.length - 10, tiff.length - 1);
    const range = await fetch(url, { headers: { Range: 'bytes=100-119' } });
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), tiff.subarray(100, 120));
    assert.equal((await fetch(url, { headers: { Range: `bytes=${tiff.length}-` } })).status, 416);
  });
});
test('El verificador cancela respuestas completas que ignoran Range', async () => {
  const server = createServer((_req, res) => { res.writeHead(200); res.end('not a range'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await assert.rejects(checkRange(`http://127.0.0.1:${server.address().port}`), /inválida/); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
