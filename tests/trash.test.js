import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFolderService } from '../server/folders.js';
import { memoryCatalogObjects } from './helpers/catalog-objects.js';
import { randomUUID } from 'node:crypto';

const base = { id: 'BASE', slide: 'slides/base.svs', generation: '123' };
const sid = randomUUID(), pid = randomUUID();
const slide = { id: 'SVS-' + sid, slide: 'slides/uploads/' + sid + '.svs', generation: '9999' };
const photo = { id: 'FOTO-' + pid, slide: 'slides/uploads/photos/' + pid + '.jpg', kind: 'photo', generation: '2222' };
const all = [base, slide, photo];

function fixture() {
  const objects = memoryCatalogObjects(), catalog = createFolderService(objects);
  const snapshot = () => createFolderService(objects).snapshot(all, [base]);
  const revision = async () => (await snapshot()).trash.revision;
  const remove = async (kind, id, sourceFolderId) => catalog.trash({ revision: await revision(), kind, id, sourceFolderId }, all);
  const restore = async id => catalog.restore({ revision: await revision(), id });
  const empty = async () => catalog.emptyTrash({ revision: await revision(), confirm: 'VACIAR' }, all, [base]);
  return { objects, catalog, snapshot, revision, remove, restore, empty };
}

test('Papelera persistente de carpetas revoca enlaces y conserva accesos externos al restaurar', async () => {
  const { catalog, snapshot, remove, restore } = fixture();
  const root = await catalog.create({ name: 'A' });
  const child = await catalog.create({ name: 'B', parentId: root.id });
  const key = (await catalog.shareFolder(child.id)).shareKey;
  await catalog.updateCase(slide, { folderIds: [root.id, child.id] });
  await catalog.updateCase(photo, { addFolderId: child.id });
  await remove('folder', root.id);
  const hidden = await snapshot();
  assert.deepEqual(hidden.folders, []);
  assert.deepEqual(hidden.cases.map(item => item.id), [base.id, photo.id]);
  assert.deepEqual(hidden.cases[1].folderIds, [null]);
  assert.equal(await catalog.resolveShare(key), null);
  assert.equal(hidden.trash.items[0].files, 1);
  await assert.rejects(catalog.updateCase(slide, { title: 'No' }), { status: 404 });
  await restore(hidden.trash.items[0].id);
  const active = await snapshot();
  assert.equal(active.folders.length, 2);
  assert.ok(active.folders.every(folder => !('shareNames' in folder)));
  assert.deepEqual(active.cases[1].folderIds, [root.id, child.id]);
  assert.deepEqual(active.cases[2].folderIds, [null, child.id]);
  assert.equal(await catalog.resolveShare(key), null);
  await remove('unlink', photo.id, child.id);
  assert.deepEqual((await snapshot()).cases[2].folderIds, [null]);
  await assert.rejects(remove('unlink', photo.id, null), { status: 409 });
});

test('La papelera distingue los metadatos de las cargas que requieren borrado físico', async () => {
  const { snapshot, remove, objects, empty } = fixture();
  await remove('case', base.id);
  assert.equal((await snapshot()).trash.canEmpty, true);
  await empty();
  await remove('case', slide.id);
  const { trash } = await snapshot();
  assert.equal(trash.canEmpty, false);
  assert.match(trash.emptyReason, /desactivado/);
  objects.deleteUpload = async () => {};
  assert.equal((await snapshot()).trash.canEmpty, true);
});

test('Vaciado confirmado y versionado protege los originales e impide restauraciones tras un fallo parcial', async () => {
  const { objects, catalog, snapshot, revision, remove, restore, empty } = fixture();
  await remove('case', base.id);
  await remove('case', slide.id);
  const stale = await revision();
  await remove('case', photo.id);
  await assert.rejects(catalog.emptyTrash({ revision: stale, confirm: 'VACIAR' }, all, [base]), { status: 409 });
  await assert.rejects(catalog.emptyTrash({ revision: await revision() }, all, [base]), { status: 400 });
  await assert.rejects(empty(), { status: 409 });
  assert.ok(!(await snapshot()).trash.items[0].purging);
  const calls = [];
  objects.deleteUpload = async (path, generation) => {
    calls.push([path, generation]);
    if (calls.length === 2) throw Object.assign(new Error('Changed'), { code: 412 });
  };
  await assert.rejects(empty(), { status: 409 });
  const paused = await snapshot();
  assert.equal(paused.trash.items.length, 3);
  await assert.rejects(restore(paused.trash.items[0].id), { status: 409 });
  await empty();
  assert.deepEqual(calls.slice(-2), [[photo.slide, photo.generation], [slide.slide, slide.generation]]);
  const after = await snapshot();
  assert.deepEqual(after.trash.items, []);
  assert.deepEqual(after.cases, []);
});

test('Papelera evita borrar un archivo que otro caso usa y recupera en raíz si la carpeta ya no existe', async () => {
  const { objects, catalog, snapshot, revision, remove, restore } = fixture();
  const folder = await catalog.create({ name: 'Vieja' });
  await catalog.updateCase(slide, { folderId: folder.id });
  await remove('case', slide.id);
  const saved = (await snapshot()).trash.items[0];
  await remove('folder', folder.id);
  await restore(saved.id);
  assert.deepEqual((await snapshot()).cases[1].folderIds, [null]);
  await remove('case', slide.id);
  objects.deleteUpload = () => assert.fail('Se intentó borrar un objeto compartido');
  await catalog.emptyTrash({ revision: await revision(), confirm: 'VACIAR' }, [...all, { ...slide, id: 'COPY' }], [base]);
  assert.deepEqual((await snapshot()).cases.map(item => item.id), [base.id, photo.id]);
});

test('Restaurar la primera de dos carpetas retiradas protege el archivo al vaciar la otra', async () => {
  const { catalog, snapshot, remove, restore, empty } = fixture();
  const first = await catalog.create({ name: 'Uno' });
  const second = await catalog.create({ name: 'Dos' });
  await catalog.updateCase(slide, { folderIds: [first.id, second.id] });
  await remove('folder', first.id);
  const saved = (await snapshot()).trash.items[0];
  await remove('folder', second.id);
  await restore(saved.id);
  await empty();
  assert.deepEqual((await snapshot()).cases[1].folderIds, [first.id]);
});

test('El resumen muestra el contenido y cuenta una sola vez lo que se liberará', async () => {
  const objects = memoryCatalogObjects(), catalog = createFolderService(objects);
  const sized = [base, { ...slide, title: 'Original', sizeBytes: 3000 }, { ...photo, title: 'foto.jpg', sizeBytes: 200 }];
  const snapshot = () => catalog.snapshot(sized, [base]);
  const remove = async (kind, id) => catalog.trash({ revision: (await snapshot()).trash.revision, kind, id }, sized);
  const folder = await catalog.create({ name: 'Caso' });
  await catalog.updateCase(sized[1], { folderIds: [folder.id], title: 'Renombrada' });
  await catalog.updateCase(sized[2], { addFolderId: folder.id });
  await remove('folder', folder.id);
  await remove('case', base.id);
  let { trash } = await snapshot();
  assert.equal(trash.purgeCount, 1);
  assert.equal(trash.purgeBytes, 3000);
  assert.deepEqual(trash.items.find(item => item.kind === 'folder').contents, [{ title: 'Renombrada', kind: 'slide', sizeBytes: 3000 }]);
  // Sin permiso de borrado se informa igualmente del espacio ocupado.
  assert.equal(trash.canEmpty, false);
  assert.match(trash.emptyReason, /npm run papelera/);
  await remove('case', photo.id);
  ({ trash } = await snapshot());
  assert.deepEqual([trash.purgeCount, trash.purgeBytes], [2, 3200]);
});
