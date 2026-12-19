import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createFolderService, createLocalCatalogObjects } from '../server/folders.js';
import { createUploadService } from '../server/uploads.js';
import { createHandler } from '../server/app.js';
import { createWebAuth, generateWebCredentials, safeReturnPath } from '../server/web-auth.js';
import { memoryCatalogObjects, finishCatalogUpload } from './helpers/catalog-objects.js';

const item = { id: 'CASE-A', title: 'Lámina original', slide: 'slides/original.svs', generation: '1234' };
const input = { fileName: 'lamina.svs', sizeBytes: 1000, fingerprint: 'a'.repeat(64), crc32c: '4waSgw==' };

test('Carpetas y nombres de láminas existentes persisten tras reiniciar el servicio local', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wsi-folders-'));
  try {
    const file = join(directory, 'catalog.json');
    const catalog = createFolderService(createLocalCatalogObjects(file));
    const day = await catalog.create({ name: 'Por día' });
    const date = await catalog.create({ name: '2026-10-27', parentId: day.id });
    await catalog.updateCase(item, { title: 'Lámina A', folderId: date.id });
    await catalog.updateFolder(date.id, { name: 'Caso 1235' });
    const restarted = createFolderService(createLocalCatalogObjects(file));
    const snapshot = await restarted.snapshot([item]);
    assert.equal(snapshot.folders.find(folder => folder.id === date.id).name, 'Caso 1235');
    assert.equal(snapshot.cases[0].title, 'Lámina A');
    assert.deepEqual(snapshot.cases[0].folderIds, [date.id]);
    assert.equal(snapshot.cases[0].slide, item.slide);
    const parallel = await Promise.all([restarted.create({ name: 'Uno' }), restarted.create({ name: 'Dos' })]);
    assert.equal(parallel.length, 2);
    assert.equal((await catalog.snapshot([])).folders.length, 4);
  } finally { await rm(join(directory, 'catalog.json'), { force: true }); await rmdir(directory); }
});

test('Rechaza ciclos, destinos inexistentes, nombres vacíos y carpetas hermanas repetidas', async () => {
  const catalog = createFolderService(memoryCatalogObjects());
  const root = await catalog.create({ name: 'Casos' });
  const child = await catalog.create({ name: 'Caso A', parentId: root.id });
  await assert.rejects(catalog.create({ name: ' casos ' }), error => error.status === 409);
  for (const name of ['', ' ', '\u0000', 'x'.repeat(161), {}]) await assert.rejects(catalog.create({ name }), error => error.status === 400);
  for (const parentId of [root.id, child.id]) await assert.rejects(catalog.updateFolder(root.id, { parentId }), error => error.status === 409);
  await assert.rejects(catalog.updateFolder(child.id, { parentId: 'a'.repeat(36) }), error => error.status === 404);
  await assert.rejects(catalog.updateCase(item, { folderIds: [] }), error => error.status === 400);
  await assert.rejects(catalog.updateCase(item, { folderIds: [null, null] }), error => error.status === 400);
  await catalog.updateFolder(child.id, { parentId: null });
  assert.equal((await catalog.snapshot([])).folders.find(folder => folder.id === child.id).parentId, null);
});

test('Accesos múltiples y movimientos conservan el mismo archivo y cambios concurrentes', async () => {
  const objects = memoryCatalogObjects(), left = createFolderService(objects), right = createFolderService(objects);
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(name => left.create({ name })));
  await left.updateCase(item, { folderId: a.id });
  await Promise.all([left.updateCase(item, { addFolderId: b.id }), right.updateCase(item, { addFolderId: c.id })]);
  let snapshot = await left.snapshot([item]);
  assert.deepEqual(new Set(snapshot.cases[0].folderIds), new Set([a.id, b.id, c.id]));
  await right.updateCase(item, { folderId: null, sourceFolderId: a.id });
  await left.updateCase(item, { title: 'Renombrada en todas las carpetas' });
  snapshot = await createFolderService(objects).snapshot([item]);
  assert.equal(snapshot.cases.length, 1);
  assert.equal(snapshot.cases[0].slide, item.slide);
  assert.deepEqual(new Set(snapshot.cases[0].folderIds), new Set([null, b.id, c.id]));
  await assert.rejects(left.updateCase(item, { folderId: b.id, sourceFolderId: a.id }), error => error.status === 409);
});

test('La carga conserva su destino al reanudar, finalizar y mover; no inicia con destinos inválidos', async () => {
  const objects = memoryCatalogObjects(), catalog = createFolderService(objects);
  const folder = await catalog.create({ name: 'Caso del día' });
  const options = { assertFolder: id => catalog.assertFolder(id) };
  const uploads = createUploadService(objects, options);
  await assert.rejects(uploads.create({ ...input, folderId: 'a'.repeat(36) }, 'https://visor.example'), error => error.status === 404);
  const upload = await uploads.create({ ...input, folderId: folder.id }, 'https://visor.example');
  assert.equal((await createUploadService(objects, options).resume(upload.id)).folderId, folder.id);
  finishCatalogUpload(objects, upload, input.sizeBytes, input.crc32c);
  const uploaded = await uploads.complete(upload.id);
  assert.equal(uploaded.folderId, folder.id);
  await catalog.updateCase(uploaded, { folderId: null, sourceFolderId: folder.id });
  const finalizedAgain = await uploads.complete(upload.id);
  assert.deepEqual((await catalog.snapshot([finalizedAgain])).cases[0].folderIds, [null]);
});

test('La URL independiente y las mutaciones requieren sesión y preservan el destino al entrar de nuevo', async () => {
  const objects = memoryCatalogObjects(), catalog = createFolderService(objects);
  const folder = await catalog.create({ name: 'Privada' });
  const credentials = await generateWebCredentials();
  const handler = createHandler({ catalog, cases: [item], config: {}, signObject: async () => {},
    distDir: fileURLToPath(new URL('../viewer/', import.meta.url)) });
  const authenticate = createWebAuth(credentials.config, { secure: false });
  const server = createServer((req, res) => authenticate(req, res, () => handler(req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, path = `/folders/${folder.id}`;
  try {
    const unauthenticated = await fetch(base + path, { redirect: 'manual' });
    assert.equal(unauthenticated.status, 303);
    assert.equal(unauthenticated.headers.get('location'), `/auth/login?next=${encodeURIComponent(path)}`);
    assert.equal((await fetch(base + '/api/folders', { method: 'POST' })).status, 401);
    const login = await fetch(base + '/auth/session', { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ username: credentials.username, password: credentials.password }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const headers = { cookie, origin: base, 'content-type': 'application/json' };
    const destination = await fetch(base + unauthenticated.headers.get('location'), { headers, redirect: 'manual' });
    assert.equal(destination.headers.get('location'), path);
    assert.equal((await fetch(base + path, { headers })).status, 200);
    assert.equal((await fetch(base + path, { headers })).headers.get('cache-control'), 'no-cache');
    const viewer = await fetch(base + '/viewer?slide=CASE-A', { headers });
    assert.equal(viewer.status, 200);
    const viewerHtml = await viewer.text();
    assert.ok(viewerHtml.includes('id="viewer-panel"'));
    assert.ok(!viewerHtml.includes('id="catalog-panel"'));
    const catalogHtml = await (await fetch(base, { headers })).text();
    assert.ok(catalogHtml.includes('id="catalog-panel"'));
    assert.ok(!catalogHtml.includes('id="viewer-panel"'));
    const rename = body => fetch(base + `/api/folders/${folder.id}`, { method: 'PATCH', headers: { ...headers, ...body.headers }, body: JSON.stringify({ name: 'Renombrada' }) });
    assert.equal((await rename({ headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await rename({ headers: { origin: '' } })).status, 403);
    assert.equal((await rename({ headers: {} })).status, 200);
    const response = await fetch(base + '/api/cases', { headers });
    const data = await response.json();
    assert.equal(data.folders[0].name, 'Renombrada');
    assert.ok(!JSON.stringify(data).includes(item.slide));
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('Los destinos de login solo admiten rutas internas del catálogo', () => {
  const path = '/folders/d96cb93a-ea0b-414b-ab2a-4370d18e005b?folder=a';
  assert.equal(safeReturnPath(path), path);
  assert.equal(safeReturnPath('/?folder=abc'), '/?folder=abc');
  assert.equal(safeReturnPath('/viewer?slide=CASE-A'), '/viewer?slide=CASE-A');
  for (const unsafe of ['https://evil.example', '//evil.example', '/\\evil.example', '/auth/logout', '/api/cases', '/\nSet-Cookie: test', null]) assert.equal(safeReturnPath(unsafe), '/');
});
