import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { createFolderService } from '../../server/folders.js';
import { createHandler, parseRange } from '../../server/app.js';
import { createWebAuth, generateWebCredentials } from '../../server/web-auth.js';
import { memoryCatalogObjects } from '../helpers/catalog-objects.js';
import { clickControl, observeEngine, settled } from './navigation-helpers.js';

test('El visitante abre un SVS JPEG real sin recibir el original ni la etiqueta', async ({ page }) => {
  const file = process.env.WSI_SHARED_SVS;
  test.skip(!file, 'Requiere un SVS local compatible para simular el almacenamiento privado.');
  const size = statSync(file).size;
  const catalog = createFolderService(memoryCatalogObjects());
  const folder = await catalog.create({ name: 'Nombre privado' });
  const { shareKey } = await catalog.shareFolder(folder.id, false);
  const item = { id: 'PRIVADO', title: 'Caso privado', slide: 'slides/privado.svs' };
  await catalog.updateCase(item, { folderId: folder.id });
  const { config } = await generateWebCredentials();
  const auth = createWebAuth(config, { secure: false, resolveShare: key => catalog.resolveShare(key) });
  const endpoint = server => 'http://127.0.0.1:' + server.address().port;
  const storage = createServer((req, res) => {
    const { start, end } = parseRange(req.headers.range, size);
    res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + end + '/' + size, 'Content-Length': end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
  });
  const handler = createHandler({ cases: [item], catalog, config: { project: 'p', bucket: 'b', signer: 's' },
    signObject: async () => ({ url: endpoint(storage), generation: '1234', expiresAt: new Date(Date.now() + 600000).toISOString() }) });
  const server = createServer((req, res) => auth(req, res, () => handler(req, res)));
  for (const app of [storage, server]) await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    let partials = 0;
    const failures = [];
    page.on('response', r => {
      if (r.url().startsWith(endpoint(storage)) || r.status() >= 400) failures.push(r.status());
      if (r.url().includes('/api/shared/') && r.status() === 206) partials++;
    });
    await observeEngine(page);
    await page.goto(endpoint(server) + '/folders/' + folder.id + '?key=' + shareKey);
    await page.locator('.case-button').filter({ hasText: 'Lámina 1' }).click();
    await expect(page.locator('#zoom-in')).toBeEnabled({ timeout: 25000 });
    await expect(page.locator('#loading')).toBeHidden({ timeout: 15000 });
    await expect(page.locator('#slide-label')).toBeHidden();
    await expect(page.locator('#developer-tools')).toBeHidden();
    await expect(page.locator('#slide-title')).toHaveText('Lámina 1');
    await settled(page);
    await clickControl(page, '#magnification-20');
    await settled(page);
    await expect(page.locator('#magnification-20')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#loading')).toBeHidden({ timeout: 15000 });
    await expect(page.locator('#error')).toBeHidden();
    expect(partials).toBeGreaterThan(1);
    expect(failures).toEqual([]);
  } finally {
    for (const app of [server, storage]) { app.closeAllConnections(); app.close(); }
  }
});
