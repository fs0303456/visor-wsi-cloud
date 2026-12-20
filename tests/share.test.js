import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createFolderService, foldersPath } from '../server/folders.js';
import { createHandler } from '../server/app.js';
import { createWebAuth, generateWebCredentials } from '../server/web-auth.js';
import { memoryCatalogObjects } from './helpers/catalog-objects.js';

const cases = [
  { id: 'IN-ROOT', title: 'En la carpeta', slide: 'slides/a.svs', scanner: 'PRIVADO', images: ['images/privada.jpeg'] },
  { id: 'IN-CHILD', title: 'En la subcarpeta', slide: 'slides/b.svs' },
  { id: 'OUTSIDE', title: 'Fuera', slide: 'slides/c.svs' },
  { id: 'PHOTO', kind: 'photo', title: 'Fotografía privada', slide: 'images/d.jpg' },
];

async function setup() {
  const objects = memoryCatalogObjects();
  const catalog = createFolderService(objects);
  const parent = await catalog.create({ name: 'Privada' });
  const shared = await catalog.create({ name: 'Compartida', parentId: parent.id });
  const child = await catalog.create({ name: 'Sub', parentId: shared.id });
  const other = await catalog.create({ name: 'Otra' });
  await catalog.updateCase(cases[0], { folderIds: [shared.id, other.id] });
  await catalog.updateCase(cases[1], { folderId: child.id });
  await catalog.updateCase(cases[2], { folderId: other.id });
  await catalog.updateCase(cases[3], { folderId: shared.id });
  const { config } = await generateWebCredentials();
  const handler = createHandler({ cases, catalog,
    thumbnails: { read: async () => Buffer.from([255,216,255,217]) },
    config: { project: 'p', bucket: 'b', signer: 's' },
    signObject: async name => ({ url: `https://storage.googleapis.com/b/${name}`, generation: '1' }) });
  let clock = 0;
  const auth = createWebAuth(config, { secure: false, now: () => clock, resolveShare: key => catalog.resolveShare(key) });
  const server = createServer((req, res) => auth(req, res, () => handler(req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { catalog, objects, parent, shared, child, other, base, server, advance: ms => { clock += ms; } };
}
const close = server => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };

test('La clave es única, se conserva al volver a compartir y se elimina al revocar', async () => {
  const { catalog, shared, other, server } = await setup();
  try {
    const first = await catalog.shareFolder(shared.id);
    assert.match(first.shareKey, /^[a-f0-9]{32}$/);
    assert.equal((await catalog.shareFolder(shared.id)).shareKey, first.shareKey);
    const second = await catalog.shareFolder(other.id);
    assert.notEqual(second.shareKey, first.shareKey);
    assert.equal(await catalog.resolveShare(first.shareKey), shared.id);
    assert.equal(await catalog.resolveShare('0'.repeat(32)), null);
    assert.equal(await catalog.resolveShare('../x'), null);
    await catalog.unshareFolder(shared.id);
    assert.equal(await catalog.resolveShare(first.shareKey), null);
    const again = await catalog.shareFolder(shared.id);
    assert.notEqual(again.shareKey, first.shareKey);
  } finally { await close(server); }
});

test('Cada enlace decide si muestra el marcador del catálogo sin revelar el archivo ni los datos del escáner', async t => {
  const { catalog, shared, child, base, server } = await setup();
  t.after(() => close(server));
  await catalog.updateCase(cases[0], { title: 'Ki-67' });
  await catalog.updateCase(cases[1], { title: 'CD20' });
  const named = await catalog.shareFolder(shared.id);
  const hidden = await catalog.shareFolder(child.id, false);
  const read = async key => (await fetch(base + '/api/cases?key=' + key + '&showNames=true')).json();
  const data = await read(named.shareKey);
  assert.deepEqual(data.cases.map(item => item.title), ['Ki-67', 'CD20']);
  assert.doesNotMatch(JSON.stringify(data), /IN-CHILD|IN-ROOT|PRIVADO|PHOTO|Fotografía|Compartida|Sub|\.svs|\.jpeg|Fuera/);
  assert.deepEqual((await read(hidden.shareKey)).cases.map(item => item.title), ['Lámina 1']);
  await assert.rejects(catalog.shareFolder(child.id, true), { status: 409 });
  await assert.rejects(catalog.shareFolder(child.id, 'true'), { status: 400 });
  assert.equal((await catalog.shareFolder(shared.id)).shareKey, named.shareKey);
  await catalog.updateCase(cases[0], { title: 'Ki-67 · control' });
  assert.equal((await read(named.shareKey)).cases[0].title, 'Ki-67 · control');
  await catalog.unshareFolder(shared.id);
  const renewed = await catalog.shareFolder(shared.id, false);
  assert.notEqual(renewed.shareKey, named.shareKey);
  assert.equal((await read(renewed.shareKey)).cases[0].title, 'Lámina 1');
});

test('Los enlaces anteriores sin preferencia guardada siguen ocultando nombres aunque se vuelvan a copiar', async t => {
  const { catalog, objects, shared, base, server } = await setup();
  t.after(() => close(server));
  const { shareKey } = await catalog.shareFolder(shared.id);
  const record = await objects.readJson(foldersPath);
  delete record.data.folders.find(f => f.id === shared.id).shareNames;
  await objects.writeJson(foldersPath, record.data, record.generation);
  assert.equal((await catalog.shareFolder(shared.id)).shareKey, shareKey);
  const data = await (await fetch(base + '/api/cases?key=' + shareKey)).json();
  assert.deepEqual(data.cases.map(item => item.title), ['Lámina 1', 'Lámina 2']);
  await catalog.unshareFolder(shared.id);
  const renewed = await catalog.shareFolder(shared.id);
  assert.equal(renewed.shareNames, true);
  assert.notEqual(renewed.shareKey, shareKey);
});

test('El enlace muestra solo su carpeta y subcarpetas, sin permitir cambios, y deja de funcionar al revocarlo', async () => {
  const { catalog, shared, child, other, parent, base, server, advance } = await setup();
  try {
    const { shareKey } = await catalog.shareFolder(shared.id, false);
    // Sin clave no hay acceso.
    assert.equal((await fetch(`${base}/api/cases`)).status, 401);
    const page = await fetch(`${base}/folders/${shared.id}?key=${shareKey}`, { redirect: 'manual' });
    assert.notEqual(page.status, 303);
    const cookie = page.headers.get('set-cookie').split(';')[0];
    assert.match(cookie, new RegExp(`^wsi-share=${shareKey}$`));
    const headers = { cookie };
    const data = await (await fetch(`${base}/api/cases`, { headers })).json();
    assert.deepEqual(data.shared, { folderId: shared.id });
    assert.equal(data.catalogEnabled, false); assert.equal(data.uploadsEnabled, false);
    assert.deepEqual(data.folders.map(folder => folder.id).sort(), [shared.id, child.id].sort());
    assert.equal(data.folders.find(folder => folder.id === shared.id).parentId, null);
    assert.ok(data.folders.every(folder => !('shareKey' in folder)));
    assert.ok(!JSON.stringify(data).includes(parent.id) && !JSON.stringify(data).includes(other.id));
    assert.deepEqual(data.cases.map(item => item.title), ['Lámina 1', 'Lámina 2']);
    assert.deepEqual(data.cases[0].folderIds, [shared.id]);
    assert.match(data.cases[0].id, /^[a-f0-9]{32}$/);
    assert.doesNotMatch(JSON.stringify(data), /IN-CHILD|IN-ROOT|PRIVADO|PHOTO|Fotografía|Compartida|Sub|\.svs|\.jpeg/);
    // Los identificadores reales no funcionan, ni siquiera los de la carpeta compartida.
    const post = path => fetch(`${base}${path}`, { method: 'POST', headers: { ...headers, origin: base } });
    assert.equal((await post('/api/cases/IN-CHILD/access')).status, 404);
    assert.equal((await post('/api/cases/PHOTO/access')).status, 404);
    assert.equal((await post('/api/cases/OUTSIDE/access')).status, 404);
    assert.equal((await post('/api/cases/DEMO/access')).status, 404);
    // Ningún cambio está permitido.
    assert.equal((await post(`/api/folders/${shared.id}/share`)).status, 403);
    assert.equal((await post('/api/folders')).status, 403);
    assert.equal((await post('/api/uploads')).status, 403);
    assert.equal((await fetch(`${base}/api/cases/IN-ROOT`, { method: 'PATCH', headers: { ...headers, origin: base, 'content-type': 'application/json' }, body: '{"title":"x"}' })).status, 403);
    // La portada lleva a la carpeta compartida; el estado de sesión lo indica.
    const root = await fetch(`${base}/`, { headers, redirect: 'manual' });
    assert.equal(root.status, 303);
    assert.equal(root.headers.get('location'), `/folders/${shared.id}?key=${shareKey}`);
    assert.deepEqual(await (await fetch(`${base}/auth/status`, { headers })).json(), { enabled: true, authenticated: false, shared: true });
    // Revocar corta el acceso (tras la breve caché).
    await catalog.unshareFolder(shared.id);
    advance(6000);
    const revoked = await fetch(`${base}/api/cases`, { headers });
    assert.equal(revoked.status, 401);
    assert.equal((await revoked.json()).shareRevoked, true);
    const link = await fetch(`${base}/folders/${shared.id}?key=${shareKey}`, { redirect: 'manual' });
    assert.equal(link.status, 303);
    assert.equal(link.headers.get('location'), '/auth/login?shared=invalid');
  } finally { await close(server); }
});

test('Un invitado solo puede leer miniaturas de su carpeta mediante alias vigentes', async t => {
  const { catalog, shared, base, server } = await setup();
  t.after(() => close(server));
  const {shareKey} = await catalog.shareFolder(shared.id);
  const data = await (await fetch(base+'/api/cases?key='+shareKey)).json();
  const get = (id,method='GET') => fetch(base+'/api/cases/'+id+'/thumbnail?key='+shareKey,{method, headers:{Origin:base}});
  const id = data.cases[0].id;
  const ok = await get(id);
  assert.equal(ok.status,200);
  assert.match(ok.headers.get('cache-control'),/no-store/);
  assert.equal((await get('OUTSIDE')).status,404);
  assert.equal((await get('IN-ROOT')).status,404);
  assert.equal((await get(id,'POST')).status,403);
  await catalog.unshareFolder(shared.id);
  assert.notEqual((await get(id)).status,200);
});
