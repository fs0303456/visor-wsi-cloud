import sharp from 'sharp';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { createFolderService } from '../../server/folders.js';
import { createUploadService } from '../../server/uploads.js';
import { createHandler } from '../../server/app.js';
import { createWebAuth, generateWebCredentials } from '../../server/web-auth.js';
import { createDemoTiff } from '../../server/demo.js';
import { memoryCatalogObjects, finishCatalogUpload } from '../helpers/catalog-objects.js';
import { clickControl } from './navigation-helpers.js';

let server, base, credentials, objects, catalog;
const initialCases = [
  { id: 'CASE-A', title: 'Lámina A', slide: 'slides/a.svs' },
  { id: 'CASE-B', title: 'Lámina B', slide: 'slides/b.svs' },
  { id: 'OTHER', title: 'Lámina fuera de carpeta', slide: 'slides/other.svs' },
];
test.beforeEach(async () => {
  objects = memoryCatalogObjects(); catalog = createFolderService(objects);
  credentials = await generateWebCredentials();
  const uploads = createUploadService(objects, { assertFolder: id => catalog.assertFolder(id) });
  const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'pink' } }).jpeg().toBuffer();
  const handler = createHandler({ cases: initialCases, uploads, catalog,
    thumbnails: { read: async item => item.id === 'OTHER' ? null : jpeg, ensure: async () => true },
    config: { project: 'test', bucket: 'test', signer: 'test' },
    signObject: async () => ({ url: '/demo/slide.tif', generation: '1234' }) });
  const auth = createWebAuth(credentials.config, { secure: false, resolveShare: key => catalog.resolveShare(key) });
  server = createServer((req, res) => auth(req, res, () => handler(req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterEach(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
async function login(page) {
  await page.getByLabel('Usuario').fill(credentials.username);
  await page.getByLabel('Contraseña').fill(credentials.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.locator('#catalog-panel')).toBeVisible();
}
async function createFolder(page, name) {
  await clickControl(page, '#folder-create');
  await page.locator('#catalog-name').fill(name);
  await page.locator('#catalog-dialog-save').click();
  await expect(page.locator('#catalog-dialog')).not.toBeVisible();
  await page.locator('.folder-button').filter({ hasText: name }).click();
}

test('Arrastrar una lámina a una carpeta mueve solo su acceso actual y persiste al recargar', async ({ page }) => {
  const source = await catalog.create({ name: 'Origen' });
  const destination = await catalog.create({ name: 'Destino', parentId: source.id });
  const shared = await catalog.create({ name: 'Compartidas' });
  await catalog.updateCase(initialCases[0], { folderIds: [source.id, shared.id] });
  await page.goto(`${base}/?folder=${source.id}`); await login(page);
  const file = page.locator('.case-button[data-id="CASE-A"]');
  const target = page.locator(`.folder-row[data-id="${destination.id}"]`);
  await expect(file).toHaveAttribute('draggable', 'true');
  const request = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith('/api/cases/CASE-A'));
  await file.dragTo(target);
  expect((await request).postDataJSON()).toEqual({ folderId: destination.id, sourceFolderId: source.id });
  await expect(file).toHaveCount(0);
  await expect(page.locator('#catalog-status')).toContainText('movida a');
  await expect(page.locator('#catalog-panel')).not.toHaveAttribute('aria-busy', 'true');
  let snapshot = await catalog.snapshot(initialCases);
  expect(snapshot.cases[0].folderIds).toEqual([shared.id, destination.id]);
  expect(snapshot.cases[0].slide).toBe(initialCases[0].slide);
  await page.reload();
  await expect(file).toHaveCount(0);
  await target.locator('.folder-button').click();
  await expect(file).toBeVisible();
  // La ruta superior también acepta el arrastre, sin abrir la carpeta al soltar.
  await file.dragTo(page.locator('#folder-breadcrumb button').filter({ hasText: /^Origen$/ }));
  await expect(file).toHaveCount(0);
  await expect(page.locator('#catalog-status')).toContainText('movida a');
  snapshot = await catalog.snapshot(initialCases);
  expect(snapshot.cases[0].folderIds).toEqual([shared.id, source.id]);
  await page.locator('#folder-up').click();
  await clickControl(page, '#catalog-view');
  await file.dragTo(target);
  await expect(file).toHaveCount(0);
  await expect(page.locator('#catalog-status')).toContainText('movida a');
  await page.reload();
  await target.locator('.folder-button').click();
  await expect(file).toBeVisible();
});

test('Arrastre hacia la raíz y carpeta superior, cancelación y rechazo del servidor sin perder la lámina', async ({ page }) => {
  const parent = await catalog.create({ name: 'Padre' });
  const child = await catalog.create({ name: 'Hija', parentId: parent.id });
  await catalog.updateCase(initialCases[0], { folderId: child.id });
  await page.goto(`${base}/?folder=${child.id}`); await login(page);
  const file = page.locator('.case-button[data-id="CASE-A"]');
  // Cancelar con Escape no guarda ni deja el destino resaltado.
  const sourceBox = await file.boundingBox(), upBox = await page.locator('#folder-up').boundingBox();
  await page.mouse.move(sourceBox.x + 20, sourceBox.y + 20);
  await page.mouse.down();
  await page.mouse.move(upBox.x + 20, upBox.y + 15, { steps: 12 });
  await page.mouse.move(upBox.x + 25, upBox.y + 15);
  await expect(page.locator('#folder-up')).toHaveClass(/catalog-drop-target/);
  await page.screenshot({ path: 'results/catalogo-arrastre-destino.png', fullPage: true });
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(page.locator('.catalog-drop-target')).toHaveCount(0);
  expect((await catalog.snapshot(initialCases)).cases[0].folderIds).toEqual([child.id]);
  await page.route('**/api/cases/CASE-A', route => route.fulfill({ status: 409, json: { error: 'El destino cambió. Actualiza el catálogo.' } }));
  await file.dragTo(page.locator('#folder-up'));
  await expect(page.locator('#catalog-status')).toContainText('No se pudo mover');
  await expect(file).toBeVisible();
  expect((await catalog.snapshot(initialCases)).cases[0].folderIds).toEqual([child.id]);
  await page.unroute('**/api/cases/CASE-A');
  await file.dragTo(page.locator('#folder-up'));
  await expect(file).toHaveCount(0);
  expect((await catalog.snapshot(initialCases)).cases[0].folderIds).toEqual([parent.id]);
  await page.locator('#folder-up').click();
  await expect(file).toBeVisible();
  await file.dragTo(page.locator('#folder-breadcrumb button').filter({ hasText: /^Láminas$/ }));
  await expect(file).toHaveCount(0);
  expect((await catalog.snapshot(initialCases)).cases[0].folderIds).toEqual([null]);
});

test('Arrastre ignora datos externos y el destino actual; la vista independiente mantiene su alcance', async ({ page }) => {
  const parent = await catalog.create({ name: 'Independiente' });
  const child = await catalog.create({ name: 'Destino', parentId: parent.id });
  await catalog.updateCase(initialCases[0], { folderId: parent.id });
  await page.goto(`${base}/folders/${parent.id}`); await login(page);
  const changes = [];
  page.on('request', request => { if (request.method() === 'PATCH') changes.push(request.url()); });
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer(); data.setData('application/x-wsi-catalog-slide', 'CASE-A'); return data;
  });
  const target = page.locator(`.folder-row[data-id="${child.id}"]`);
  await target.dispatchEvent('drop', { dataTransfer: transfer });
  expect(changes).toEqual([]);
  const file = page.locator('.case-button[data-id="CASE-A"]');
  await file.dragTo(page.locator('#folder-breadcrumb button[aria-current]'));
  expect(changes).toEqual([]);
  await expect(file).toBeVisible();
  await expect(page.locator('#folder-up')).toBeDisabled();
  await file.dragTo(target);
  await expect(file).toHaveCount(0);
  expect((await catalog.snapshot(initialCases)).cases[0].folderIds).toEqual([child.id]);
});

test('Mover desde la búsqueda global usa la carpeta real de origen en el arrastre y en el menú', async ({ page }) => {
  const start = await catalog.create({ name: 'Inicio' });
  const source = await catalog.create({ name: 'Origen remoto' });
  const shared = await catalog.create({ name: 'Compartidas' });
  const target = await catalog.create({ name: 'Láminas destino' });
  await catalog.updateCase(initialCases[0], { folderIds: [source.id, shared.id] });
  await page.goto(`${base}/?folder=${start.id}`); await login(page);
  await page.getByLabel('Buscar en todas las carpetas').fill('lamina');
  const file = page.locator('.case-button[data-id="CASE-A"]');
  const request = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith('/api/cases/CASE-A'));
  await file.dragTo(page.locator(`.folder-row[data-id="${target.id}"]`));
  expect((await request).postDataJSON()).toEqual({ folderId: target.id, sourceFolderId: source.id });
  await expect(page.locator('#catalog-status')).toContainText('movida a');
  expect((await catalog.snapshot(initialCases)).cases[0].folderIds).toEqual([shared.id, target.id]);
  const row = page.locator('.catalog-row[data-id="CASE-A"]');
  await expect(row.locator('.catalog-locations')).toContainText('Láminas destino');
  await row.locator('summary').click();
  await row.getByRole('button', { name: 'Mover', exact: true }).click();
  await expect(page.locator('#catalog-dialog-note')).toContainText('Láminas / Compartidas');
  await expect(page.locator('#catalog-destination')).toHaveValue(shared.id);
  await page.locator('#catalog-destination').selectOption(source.id);
  await page.locator('#catalog-dialog-save').click();
  await expect(page.locator('#catalog-dialog')).not.toBeVisible();
  expect((await catalog.snapshot(initialCases)).cases[0].folderIds).toEqual([target.id, source.id]);
  await expect(page.getByLabel('Buscar en todas las carpetas')).toHaveValue('lamina');
});

test('Catálogo y visor usan páginas separadas y el acceso directo al visor conserva la autenticación', async ({ page, context }) => {
  const requests = [], errors = [];
  page.on('request', request => requests.push(request.url()));
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base); await login(page);
  await expect(page.getByRole('heading', { name: 'Catálogo de láminas', exact: true, level: 1 })).toBeVisible();
  await expect(page.locator('#viewer-panel')).toHaveCount(0);
  await expect(page.locator('#wsi-viewer')).toHaveCount(0);
  await expect(page.locator('.metrics-section')).toHaveCount(0);
  expect(requests.some(url => /\/access$|\/demo\/slide|\/assets\/viewer-/.test(url))).toBe(false);
  await page.screenshot({ path: 'results/catalogo-gestion.png', fullPage: true });
  await page.locator('.case-button[data-id="CASE-A"]').click();
  await expect(page).toHaveURL(/\/viewer\?/);
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await expect(page.locator('#catalog-panel')).toHaveCount(0);
  await expect(page.locator('#upload-panel')).toHaveCount(0);
  await expect(page.locator('#folder-create')).toHaveCount(0);
  const viewerUrl = page.url();
  await page.reload();
  await expect(page.locator('#slide-title')).toHaveText('Lámina A');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await context.clearCookies(); await page.reload();
  await page.getByLabel('Usuario').fill(credentials.username);
  await page.getByLabel('Contraseña').fill(credentials.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(viewerUrl);
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await page.getByRole('link', { name: 'Volver a la carpeta' }).click();
  await expect(page).toHaveURL(base + '/');
  await expect(page.locator('#catalog-panel')).toBeVisible();
  await expect(page.locator('#viewer-panel')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Carga en una ventana independiente, mueve desde la raíz y conserva la vista privada', async ({ page, context }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(base); await login(page);
  await createFolder(page, 'Por día'); await createFolder(page, '2026-11-04');
  const folderId = new URL(page.url()).searchParams.get('folder');
  await expect(page.locator('#folder-breadcrumb')).toContainText('Por día');
  const popup = page.waitForEvent('popup');
  await clickControl(page, '#upload-toggle');
  const upload = await popup;
  await expect(upload).toHaveURL(base + '/upload');
  await expect(page.locator('#upload-panel')).toHaveCount(0);
  await expect(upload.locator('.upload-root-note')).toContainText('Directorio principal');
  const bytes = createDemoTiff();
  await upload.route('https://storage.googleapis.com/upload/catalog-test/**', async route => {
    const id = new URL(route.request().url()).pathname.split('/').pop();
    const record = (await objects.readJson(`metadata/portal/uploads/${id}.json`)).data;
    expect(record.folderId).toBeNull();
    expect(route.request().postDataBuffer().equals(bytes)).toBe(true);
    finishCatalogUpload(objects, { id }, bytes.length, record.crc32c, bytes.subarray(0, 16));
    await route.fulfill({ status: 200, body: '' });
  });
  await upload.locator('#cloud-file').setInputFiles({ name: 'Lámina del día.svs', mimeType: 'image/tiff', buffer: bytes });
  await expect(upload.locator('[data-state=done]')).toContainText('Ya está disponible');
  await upload.close();
  await page.goto(base);
  const row = page.locator('.catalog-row').filter({ hasText: 'Lámina del día' });
  await row.locator('summary').click();
  await row.getByRole('button', { name: 'Mover', exact: true }).click();
  await page.locator('#catalog-destination').selectOption(folderId);
  await page.locator('#catalog-dialog-save').click();
  await expect(page.locator('#catalog-dialog')).not.toBeVisible();
  await page.goto(`${base}/?folder=${folderId}`);
  await expect(page.locator('.case-button')).toHaveCount(1);
  await expect(page.locator('.case-button')).toContainText('Lámina del día');
  const direct = await page.locator('#folder-independent').getAttribute('href');
  expect(direct).toBe(`/folders/${folderId}`);
  await page.goto(base + direct);
  await expect(page.locator('#catalog-heading')).toHaveText('2026-11-04');
  await expect(page.locator('.sidebar')).not.toBeVisible();
  await expect(page.locator('.case-button')).toHaveCount(1);
  await expect(page.locator('#folder-breadcrumb')).not.toContainText('Por día');
  await page.reload();
  await expect(page.locator('.case-button')).toContainText('Lámina del día');
  await context.clearCookies(); await page.reload();
  await expect(page.getByLabel('Contraseña')).toBeVisible();
  await login(page);
  await expect(page).toHaveURL(base + direct);
  await expect(page.locator('.case-button')).toHaveCount(1);
  await page.getByRole('button', { name: 'Abrir Lámina del día', exact: true }).click();
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await expect(page.locator('#catalog-panel')).not.toBeVisible();
  await expect(page.locator('#viewer-queue-controls')).not.toBeVisible();
  await page.getByRole('link', { name: 'Volver a la carpeta' }).click();
  await expect(page.locator('#catalog-panel')).toBeVisible();
  await page.screenshot({ path: 'results/catalogo-carpeta-independiente.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'results/catalogo-carpeta-movil.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('Accesos sin duplicación, renombrado, movimiento, búsqueda y visor de carpeta con cambio de lámina', async ({ page }) => {
  const casesFolder = await catalog.create({ name: 'Por caso' });
  const caseFolder = await catalog.create({ name: 'CASO-1235', parentId: casesFolder.id });
  const day = await catalog.create({ name: 'Por día' });
  for (const item of initialCases.slice(0, 2)) await catalog.updateCase(item, { folderId: caseFolder.id });
  await page.goto(`${base}/folders/${caseFolder.id}`); await login(page);
  await expect(page.locator('.case-button')).toHaveCount(2);
  await expect(page.locator('#catalog-panel')).not.toContainText('fuera de carpeta');
  const row = page.locator('.catalog-row').filter({ has: page.locator('[data-id="CASE-A"]') });
  await row.locator('summary').click();
  await row.getByRole('button', { name: 'Agregar a carpeta' }).click();
  await page.locator('#catalog-destination').selectOption(day.id);
  await page.locator('#catalog-dialog-save').click();
  await expect(page.locator('#catalog-dialog')).not.toBeVisible();
  let snapshot = await catalog.snapshot(initialCases);
  expect(snapshot.cases.filter(item => item.id === 'CASE-A')).toHaveLength(1);
  expect(snapshot.cases[0].folderIds).toEqual([caseFolder.id, day.id]);
  await row.locator('summary').click();
  await row.getByRole('button', { name: 'Renombrar', exact: true }).click();
  await page.locator('#catalog-name').fill('Lámina compartida'); await page.locator('#catalog-dialog-save').click();
  await expect(row).toContainText('Lámina compartida');
  await page.locator('[data-sort="name"]').click();
  await page.getByRole('button', { name: 'Abrir todas en el visor' }).click();
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await expect(page.locator('#viewer-slide-select option')).toHaveCount(2);
  await expect(page.locator('#viewer-previous')).toBeDisabled();
  await page.getByRole('button', { name: 'Siguiente', exact: false }).click();
  await expect(page.locator('#slide-title')).toHaveText('Lámina B');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await expect(page.locator('#viewer-next')).toBeDisabled();
  await expect(page.locator('#viewer-queue-count')).toHaveText('2 / 2');
  await page.reload();
  await expect(page.locator('#slide-title')).toHaveText('Lámina B');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await expect(page.locator('#viewer-queue-count')).toHaveText('2 / 2');
  await page.getByLabel('Lámina de la carpeta').selectOption('CASE-A');
  await expect(page.locator('#slide-title')).toHaveText('Lámina compartida');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await page.screenshot({ path: 'results/catalogo-visor-carpeta.png', fullPage: true });
  await page.getByRole('link', { name: 'Volver a la carpeta' }).click();
  await page.getByLabel('Buscar en todas las carpetas').fill('compartida');
  await expect(page.locator('.case-button')).toHaveCount(1);
  await page.getByLabel('Buscar en todas las carpetas').fill('');
  await clickControl(page, '#catalog-view');
  await expect(page.locator('#catalog-panel')).toHaveClass(/catalog-tiles/);
  await row.locator('summary').click();
  await row.getByRole('button', { name: 'Mover', exact: true }).click();
  await page.locator('#catalog-destination').selectOption(day.id); await page.locator('#catalog-dialog-save').click();
  await expect(page.locator('.case-button')).toHaveCount(1);
  await page.goto(`${base}/folders/${day.id}`);
  await expect(page.locator('.case-button')).toHaveCount(1);
  await expect(page.locator('.case-button')).toContainText('Lámina compartida');
  snapshot = await catalog.snapshot(initialCases);
  expect(snapshot.cases[0].folderIds).toEqual([day.id]);
  expect(snapshot.cases[0].slide).toBe(initialCases[0].slide);
});

test('Una carpeta inexistente y una ruta fuera de la vista no muestran el catálogo general', async ({ page }) => {
  const first = await catalog.create({ name: 'Primera' }), other = await catalog.create({ name: 'Otra' });
  await page.goto(`${base}/folders/${first.id}?folder=${other.id}`); await login(page);
  await expect(page.locator('#catalog-status')).toContainText('no pertenece a esta vista');
  await expect(page.locator('.case-button')).toHaveCount(0);
  await expect(page.locator('#folder-create')).toBeDisabled();
  await expect(page.locator('#upload-panel')).toHaveCount(0);
  await page.goto(`${base}/folders/${'a'.repeat(36)}`);
  await expect(page.locator('#catalog-heading')).toHaveText('Carpeta no disponible');
  await expect(page.locator('.case-button')).toHaveCount(0);
});

test('El acceso directo a la carga conserva su ruta después de iniciar sesión', async ({ page, context }) => {
  await page.goto(base + '/upload');
  await expect(page.getByLabel('Contraseña')).toBeVisible();
  await page.getByLabel('Usuario').fill(credentials.username);
  await page.getByLabel('Contraseña').fill(credentials.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(base + '/upload');
  await expect(page.getByRole('button', { name: 'Elegir archivos' })).toBeEnabled();
  await context.clearCookies(); await page.reload();
  await page.getByLabel('Usuario').fill(credentials.username);
  await page.getByLabel('Contraseña').fill(credentials.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(base + '/upload');
  await expect(page.locator('#upload-panel')).toBeVisible();
});


test('Selecciona varias láminas con un recuadro o Ctrl+clic y las mueve juntas a una subcarpeta', async ({ page }) => {
  const source = await catalog.create({ name: 'Origen' });
  const destination = await catalog.create({ name: 'Destino', parentId: source.id });
  for (const item of initialCases) await catalog.updateCase(item, { folderId: source.id });
  await page.goto(`${base}/?folder=${source.id}`); await login(page);
  const row = id => page.locator(`.catalog-row[data-id="${id}"]`);
  // Recuadro desde el espacio vacío de la fila A hasta la fila B.
  const startBox = await row('CASE-A').locator('.catalog-size').boundingBox();
  const endBox = await row('CASE-B').locator('.catalog-size').boundingBox();
  await page.mouse.move(startBox.x + startBox.width + 4, startBox.y + 6);
  await page.mouse.down();
  await page.mouse.move(endBox.x + 4, endBox.y + endBox.height / 2, { steps: 8 });
  await expect(page.locator('.catalog-marquee')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.catalog-marquee')).toHaveCount(0);
  await expect(page.locator('.catalog-row.catalog-selected')).toHaveCount(2);
  await expect(row('OTHER')).not.toHaveClass(/catalog-selected/);
  await expect(page.locator('#catalog-status')).toContainText('2 láminas seleccionadas');
  await page.screenshot({ path: 'results/catalogo-seleccion-multiple.png', fullPage: true });
  await page.locator('.case-button[data-id="CASE-A"]').dragTo(page.locator(`.folder-row[data-id="${destination.id}"]`));
  await expect(page.locator('#catalog-status')).toContainText('2 láminas movidas a');
  await expect(row('CASE-A')).toHaveCount(0); await expect(row('CASE-B')).toHaveCount(0);
  await expect(row('OTHER')).toBeVisible();
  let snapshot = await catalog.snapshot(initialCases);
  expect(snapshot.cases.map(item => item.folderIds)).toEqual([[destination.id], [destination.id], [source.id]]);
  // Ctrl+clic selecciona sin abrir el visor; Escape limpia la selección.
  await page.locator(`.folder-row[data-id="${destination.id}"] .folder-button`).click();
  await page.locator('.case-button[data-id="CASE-A"]').click({ modifiers: ['Control'] });
  await page.locator('.case-button[data-id="CASE-B"]').click({ modifiers: ['Control'] });
  await expect(page).toHaveURL(/folder=/);
  await expect(page.locator('.catalog-row.catalog-selected')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('.catalog-row.catalog-selected')).toHaveCount(0);
  // El recuadro también empieza en el fondo gris, fuera del panel blanco.
  const panelBox = await page.locator('#catalog-panel').boundingBox();
  const rowB = await row('CASE-B').boundingBox();
  await page.mouse.move(panelBox.x - 40, rowB.y + 5);
  await page.mouse.down();
  await page.mouse.move(panelBox.x + 200, rowB.y + rowB.height - 5, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.catalog-row.catalog-selected')).toHaveCount(1);
  await expect(row('CASE-B')).toHaveClass(/catalog-selected/);
  await page.mouse.click(panelBox.x - 40, panelBox.y + panelBox.height + 40);
  await expect(page.locator('.catalog-row.catalog-selected')).toHaveCount(0);
  await page.locator('.case-button[data-id="CASE-A"]').click({ modifiers: ['Control'] });
  await page.locator('.case-button[data-id="CASE-B"]').click({ modifiers: ['Shift'] });
  await expect(page.locator('.catalog-row.catalog-selected')).toHaveCount(2);
  await page.locator('.case-button[data-id="CASE-B"]').dragTo(page.locator('#folder-breadcrumb button').filter({ hasText: /^Origen$/ }));
  await expect(page.locator('#catalog-status')).toContainText('2 láminas movidas a');
  snapshot = await catalog.snapshot(initialCases);
  expect(snapshot.cases.map(item => item.folderIds)).toEqual([[source.id], [source.id], [source.id]]);
});

test('La vista de tarjetas muestra miniaturas de las láminas, sin leer los originales y recuerda la vista', async ({ page }) => {
  const folder = await catalog.create({ name: 'Miniaturas' });
  for (const item of initialCases.slice(0, 2)) await catalog.updateCase(item, { folderId: folder.id });
  await page.goto(`${base}/?folder=${folder.id}`); await login(page);
  const access = [];
  page.on('request', request => { if (request.url().endsWith('/access')) access.push(request.url()); });
  await expect(page.locator('.catalog-thumb img')).toHaveCount(0);
  await clickControl(page, '#catalog-view');
  await expect(page.locator('#catalog-panel')).toHaveClass(/catalog-tiles/);
  const thumb = page.locator('.catalog-row[data-id="CASE-A"] .catalog-thumb img');
  await expect(thumb).toBeVisible();
  expect(await thumb.evaluate(image => image.naturalWidth > 0 && image.naturalHeight > 0)).toBe(true);
  await expect(page.locator('.catalog-row[data-id="CASE-B"] .catalog-thumb img')).toBeVisible();
  await page.screenshot({ path: 'results/catalogo-tarjetas-miniaturas.png', fullPage: true });
  expect(access).toHaveLength(0);
  // Cada lectura de la miniatura vuelve a comprobar el acceso.
  await page.reload();
  await expect(page.locator('#catalog-panel')).toHaveClass(/catalog-tiles/);
  await expect(thumb).toBeVisible();
  expect(access).toHaveLength(0);
  await expect(page.locator('#catalog-view')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#catalog-view-list').click();
  await expect(page.locator('#catalog-view-list')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#catalog-panel')).not.toHaveClass(/catalog-tiles/);
  await expect(thumb).toBeHidden();
});

test('Un invitado identifica los marcadores de IHQ en la carpeta y en el selector del visor', async ({ page, browser }) => {
  const folder = await catalog.create({ name: 'Panel de prueba' });
  await catalog.updateCase(initialCases[0], { folderId: folder.id, title: 'Ki-67' });
  await catalog.updateCase(initialCases[1], { folderId: folder.id, title: 'CD20' });
  await page.goto(base + '/?folder=' + folder.id);
  await login(page);
  await clickControl(page, '#folder-share');
  const checkbox = page.getByLabel('Mostrar nombres de las láminas');
  await expect(checkbox).toBeChecked();
  await page.locator('#share-create').click();
  await expect(page.locator('#share-names-state')).toContainText('muestra los nombres');
  const guest = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await guest.goto(await page.locator('#share-link').inputValue());
    await expect(guest.locator('.case-button')).toHaveCount(2);
    await expect(guest.locator('.case-button').filter({ hasText: 'CD20' })).toBeVisible();
    await guest.locator('.case-button').filter({ hasText: 'Ki-67' }).click();
    await expect(guest.locator('#slide-title')).toHaveText('Ki-67');
    await guest.locator('#viewer-slide-select').selectOption({ label: 'CD20' });
    await expect(guest.locator('#slide-title')).toHaveText('CD20');
    await expect(guest.locator('#slide-label-image')).toBeHidden();
  } finally { await guest.close(); }
});

test('Compartir una carpeta genera un enlace con clave que solo muestra esa carpeta y se puede revocar', async ({ page, browser }) => {
  const folder = await catalog.create({ name: 'Para compartir' });
  const child = await catalog.create({ name: 'Detalle', parentId: folder.id });
  const other = await catalog.create({ name: 'Privada' });
  await catalog.updateCase(initialCases[0], { folderId: folder.id });
  await catalog.updateCase(initialCases[1], { folderId: other.id });
  await page.goto(`${base}/?folder=${folder.id}`); await login(page);
  await clickControl(page, '#folder-share');
  await expect(page.locator('#share-dialog')).toBeVisible();
  await expect(page.locator('#share-title')).toContainText('Para compartir');
  await page.getByLabel('Mostrar nombres de las láminas').uncheck();
  await page.locator('#share-create').click();
  await expect(page.locator('#share-names-state')).toContainText('oculta los nombres');
  const link = page.locator('#share-link');
  await expect(link).toHaveValue(new RegExp(`/folders/${folder.id}\\?key=[a-f0-9]{32}$`));
  const url = await link.inputValue();
  await page.locator('#share-copy').click();
  await expect(page.locator('#share-status')).toContainText('copiado');
  await page.screenshot({ path: 'results/compartir-carpeta.png', fullPage: true });
  await page.locator('#share-close').click();
  await page.locator('#folder-up').click();
  await expect(page.locator(`.folder-row[data-id="${folder.id}"]`)).toContainText('Compartida');

  // Un visitante sin sesión ve solo la carpeta compartida y abre sus láminas.
  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await guest.goto(url);
  await expect(guest.locator('#shared-badge')).toBeVisible();
  await expect(guest.locator('.app-header h1')).toHaveText('Carpeta compartida');
  const sharedSlide = guest.locator('.case-button').filter({ hasText: 'Lámina 1' });
  await expect(sharedSlide).toBeVisible();
  await expect(guest.locator('.case-button[data-id="CASE-A"]')).toHaveCount(0);
  await expect(guest.locator(`.folder-row[data-id="${child.id}"]`)).toBeVisible();
  await expect(guest.locator('.case-button[data-id="CASE-B"]')).toHaveCount(0);
  await expect(guest.locator('#new-menu')).toBeHidden();
  await expect(guest.locator('#logout')).toBeHidden();
  await expect(sharedSlide).not.toHaveAttribute('draggable', 'true');
  await guest.screenshot({ path: 'results/compartir-visitante.png', fullPage: true });
  await sharedSlide.click();
  await expect(guest).toHaveURL(/\/viewer\?.*key=/);
  await expect(guest.locator('#slide-title')).toHaveText('Lámina 1');
  await guest.goto(`${base}/`);
  await expect(guest).toHaveURL(new RegExp(`/folders/${folder.id}\\?key=`));

  // Revocar exige confirmar y corta el acceso del visitante.
  await page.locator(`.folder-row[data-id="${folder.id}"] summary`).click();
  await page.locator(`.folder-row[data-id="${folder.id}"]`).getByRole('button', { name: 'Compartir…' }).click();
  await expect(page.locator('#share-link')).toHaveValue(url);
  await page.locator('#share-revoke').click();
  await expect(page.locator('#share-status')).toContainText('confirmar');
  await page.locator('#share-revoke').click();
  await expect(page.locator('#share-status')).toContainText('revocado');
  await expect(page.locator('#share-create')).toBeVisible();
  expect(await catalog.resolveShare(new URL(url).searchParams.get('key'))).toBeNull();
  await guest.waitForTimeout(5200);
  await guest.goto(url);
  await expect(guest).toHaveURL(/\/auth\/login\?shared=invalid/);
  await expect(guest.locator('#shared-invalid')).toContainText('ya no está disponible');
  await guestContext.close();
});

test('Preparar miniaturas solo procesa los archivos visibles tras confirmar y permite cancelar', async ({ page }) => {
  const folder = await catalog.create({name:'Archivo'});
  await catalog.updateCase(initialCases[0], {folderId:folder.id});
  await page.goto(base+'/?folder='+folder.id);
  await login(page);
  const generated = [];
  page.on('request', r => {
    if (r.method()==='POST' && r.url().endsWith('/thumbnail')) generated.push(new URL(r.url()).pathname);
  });
  await clickControl(page, '#prepare-thumbnails');
  await expect(page.locator('#preview-note')).toContainText('Standard');
  await page.locator('#preview-close').click();
  expect(generated).toEqual([]);
  await clickControl(page, '#prepare-thumbnails');
  await page.locator('#preview-start').click();
  await expect(page.locator('#preview-progress')).toContainText('Disponibles 1 de 1');
  expect(generated).toEqual(['/api/cases/CASE-A/thumbnail']);
  await page.locator('#preview-close').click();
  await expect(page.locator('#preview-dialog')).not.toBeVisible();
});
