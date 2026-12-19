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
