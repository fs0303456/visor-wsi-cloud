import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { createFolderService } from '../../server/folders.js';
import { createHandler } from '../../server/app.js';
import { memoryCatalogObjects } from '../helpers/catalog-objects.js';

test('El catálogo restaura y vacía la papelera sin autorizar la lectura de archivos retirados', async ({ page }) => {
  const catalog = createFolderService(memoryCatalogObjects());
  const cases = [{ id: 'TEST', title: 'Lámina de prueba', slide: 'slides/base.svs' }];
  const server = createServer(createHandler({ catalog, cases, config: {} }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    await page.goto(base);
    const row = page.locator('.catalog-row[data-id="TEST"]');
    const trash = page.locator('#trash-dialog');
    async function remove() {
      await row.locator('summary').click();
      await row.getByText('Enviar a la papelera').click();
      await trash.locator('#trash-apply').click();
      await expect(row).toHaveCount(0);
    }
    async function open() {
      await page.locator('#folder-menu summary').click();
      await page.locator('#trash-open').click();
    }
    await remove();
    expect((await page.request.post(base + '/api/cases/TEST/access')).status()).toBe(404);
    await page.reload();
    await open();
    await trash.getByText('Restaurar').click();
    await expect(row).toBeVisible();
    await trash.locator('#trash-close').click();
    await remove();
    await open();
    await trash.getByText('Vaciar papelera').click();
    await expect(trash.locator('#trash-apply')).toBeDisabled();
    await trash.locator('input').fill('VACIAR');
    await trash.locator('#trash-apply').click();
    await expect(trash).toBeHidden();
    await open();
    await expect(trash).toContainText('La papelera está vacía.');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('La cuenta inicial ve el contenido y el espacio, y el vaciado borra solo las cargas', async ({ page }) => {
  const objects = memoryCatalogObjects(), catalog = createFolderService(objects), deleted = [];
  const id = n => `0000000${n}-0000-4000-8000-000000000000`;
  const upload = n => ({ id: 'SVS-' + id(n), title: 'Lámina ' + n, slide: `slides/uploads/${id(n)}.svs`, generation: '1', sizeBytes: 1_500_000_000 });
  const uploads = { list: async () => [upload(1), upload(2)] };
  const handler = createHandler({ catalog, uploads, cases: [], config: {} });
  const server = createServer((req, res) => { Object.assign(req, { authenticated: true, role: 'admin' }); return handler(req, res); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const openTrash = async () => { await page.locator('#folder-menu summary').click(); await page.locator('#trash-open').click(); };
  try {
    const folder = await catalog.create({ name: 'Caso' });
    await catalog.updateCase(upload(1), { folderId: folder.id });
    const { trash: { revision } } = await catalog.snapshot(await uploads.list(), []);
    await catalog.trash({ revision, kind: 'folder', id: folder.id }, await uploads.list());
    await page.goto(base); await openTrash();
    const trash = page.locator('#trash-dialog');
    await expect(trash).toContainText('Ocupa 1,5 GB en 1 archivo.');
    await expect(trash).toContainText('npm run papelera');
    await expect(trash.locator('#trash-apply')).toBeHidden();
    await trash.getByText('Ver contenido').click();
    await expect(trash.locator('li')).toHaveText('Lámina 1 · 1,5 GB');
    await page.screenshot({ path: 'results/papelera.png' });
    objects.deleteUpload = async path => { deleted.push(path); };
    await page.reload(); await openTrash();
    await trash.getByText('Vaciar papelera').click();
    await expect(trash).toContainText('Se eliminarán del almacenamiento 1 archivo (1,5 GB)');
    await trash.locator('input').fill('VACIAR');
    await trash.locator('#trash-apply').click();
    await expect(trash).toBeHidden();
    expect(deleted).toEqual([upload(1).slide]);
    await expect(page.locator('.catalog-row[data-id="' + upload(2).id + '"]')).toBeVisible();
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
