import { test, expect } from '@playwright/test';

// Simula una lámina del catálogo en la nube; la imagen es el TIFF de demostración del servidor.
test('La fotografía se descarga, se guarda en la carpeta del caso y se abre en el mismo visor', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  let saved, savedTitle;
  const slide = { id: 'SVS-1', title: '4792-2026', mode: 'gcs', kind: 'slide', sizeBytes: 1000, folderId: null, folderIds: [null] };
  const access = (id, url, kind) => ({ url, expiresAt: null, images: [], mode: 'gcs', kind, slideId: id, sourceId: 'a'.repeat(64), generation: '1' });
  await page.route('**/api/cases', route => route.fulfill({ json: { cases: [slide], folders: [], catalogEnabled: true, cloudConfigured: true, uploadsEnabled: true } }));
  await page.route('**/api/cases/SVS-1/access', route => route.fulfill({ json: access('SVS-1', '/demo/slide.tif', 'slide') }));
  await page.route('**/api/cases/SVS-1/photos?*', async route => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers()['content-type']).toBe('image/jpeg');
    saved = request.postDataBuffer(); savedTitle = new URL(request.url()).searchParams.get('title');
    await route.fulfill({ status: 201, json: { case: { id: 'FOTO-1', title: savedTitle, kind: 'photo', mode: 'gcs', sizeBytes: saved.length, folderIds: [null] } } });
  });
  await page.route('**/api/cases/FOTO-1/access', route => route.fulfill({ json: access('FOTO-1', '/prueba/foto.jpg', 'photo') }));
  await page.route('**/prueba/foto.jpg', route => route.fulfill({ body: saved, contentType: 'image/jpeg' }));

  await page.goto('/viewer?slide=SVS-1');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  const download = page.waitForEvent('download');
  await page.locator('#photo').click();
  expect((await download).suggestedFilename()).toBe('4792-1-26.jpg');
  await expect(page.locator('#view-notice')).toContainText('guardada en la carpeta del caso como «4792-1-26.jpg»');
  expect(savedTitle).toBe('4792-1-26.jpg');
  expect([...saved.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);

  // La foto queda en la lista del visor, sin cambiar la lámina abierta.
  await expect(page.locator('#viewer-queue')).toBeVisible();
  await expect(page.locator('#viewer-queue-count')).toHaveText('1 / 2');
  await expect(page.locator('#slide-title')).toHaveText('4792-2026');
  await page.locator('#viewer-next').click();
  await expect(page.locator('#slide-title')).toHaveText('4792-1-26.jpg');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await expect(page.locator('#viewer-queue-count')).toHaveText('2 / 2');
  await page.screenshot({ path: 'results/visor-foto-guardada.png' });

  // Una foto de una foto solo se descarga.
  let posts = 0; page.on('request', request => { if (request.url().includes('/photos')) posts++; });
  const second = page.waitForEvent('download');
  await page.locator('#photo').click(); await second;
  await expect(page.locator('#view-notice')).toContainText('Fotografía descargada');
  expect(posts).toBe(0);
  expect(errors).toEqual([]);
});

test('Si no se puede guardar, la fotografía igual se descarga y se informa el motivo', async ({ page }) => {
  const slide = { id: 'SVS-1', title: '4792-2026', mode: 'gcs', kind: 'slide', folderIds: [null] };
  await page.route('**/api/cases', route => route.fulfill({ json: { cases: [slide], folders: [] } }));
  await page.route('**/api/cases/SVS-1/access', route => route.fulfill({ json: { url: '/demo/slide.tif', expiresAt: null, images: [], mode: 'gcs', kind: 'slide', slideId: 'SVS-1', sourceId: 'a'.repeat(64), generation: '1' } }));
  await page.route('**/api/cases/SVS-1/photos?*', route => route.fulfill({ status: 503, json: { error: 'Guardar fotografías en la nube no está habilitado en este entorno.' } }));
  await page.goto('/viewer?slide=SVS-1');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  const download = page.waitForEvent('download');
  await page.locator('#photo').click(); await download;
  await expect(page.locator('#view-notice')).toContainText('No se pudo guardar en la carpeta del caso: Guardar fotografías en la nube no está habilitado');
  await expect(page.locator('#viewer-queue')).toBeHidden();
});
