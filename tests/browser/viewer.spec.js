import { test, expect } from '@playwright/test';
import { createDemoTiff } from '../../server/demo.js';
import { buildTiff } from '../helpers/tiff.js';
import { clickControl } from './navigation-helpers.js';

test('Abre TIFF por Range, hace zoom y exporta una sesión sin URLs', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const partials = [];
  page.on('response', response => { if (response.url().includes('/demo/slide.tif')) partials.push(response.status()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Catálogo de láminas', exact: true, level: 1 })).toBeVisible();
  await expect(page.locator('#viewer-panel')).toHaveCount(0);
  await page.locator('.case-button[data-id="DEMO"]').click();
  await expect(page).toHaveURL(/\/viewer\?/);
  await expect(page.locator('#catalog-panel')).toHaveCount(0);
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await expect(page.locator('#first-render')).not.toHaveText('—');
  const initialZoom = await page.locator('#zoom-level').textContent();
  await page.getByRole('button', { name: 'Acercar', exact: true }).click();
  await expect(page.locator('#zoom-level')).not.toHaveText(initialZoom);
  await expect(page.locator('#stage-label')).toBeVisible();
  expect(partials.length).toBeGreaterThan(0);
  expect(partials.every(status => status === 206)).toBe(true);
  await page.locator('#tools-toggle').click();
  await expect(page.locator('#developer-tools summary')).toHaveText('Desarrollador');
  await expect(page.locator('#export')).toBeHidden();
  await expect(page.locator('#first-render')).toBeHidden();
  const downloadPromise = page.waitForEvent('download');
  await clickControl(page, '#export');
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  let csv = ''; for await (const chunk of stream) csv += chunk;
  expect(csv).toContain('primer_dibujo_ms'); expect(csv).not.toContain('http'); expect(csv).toContain('DEMO');
  await page.screenshot({ path: 'results/visor-demostracion.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('Lee un TIFF local sin subirlo y funciona en pantalla pequeña', async ({ page }) => {
  const externalUploads = [];
  page.on('request', request => { if (['PUT', 'POST'].includes(request.method())) externalUploads.push(request.url()); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/viewer?local=1');
  await page.locator('#local-file').setInputFiles({ name: 'local-test.tif', mimeType: 'image/tiff', buffer: createDemoTiff() });
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await expect(page.locator('#bytes')).toHaveText('Local');
  expect(externalUploads).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'results/visor-movil.png', fullPage: true });
});

test('Rechaza un ciclo TIFF local y permite abrir otra lámina', async ({ page }) => {
  await page.goto('/viewer?local=1');
  const open = (name, buffer) => page.locator('#local-file').setInputFiles({ name, mimeType: 'image/tiff', buffer });
  await open('ciclo.svs', buildTiff({ cycle: true }));
  await expect(page.locator('#error')).toContainText('ciclo');
  await open('correcto.svs', createDemoTiff());
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await expect(page.locator('#error')).toBeHidden();
});

test('Interrumpe la descarga si un origen ignora Range', async ({ page }) => {
  await page.route('**/demo/slide.tif', route => route.fulfill({ status: 200, contentType: 'image/tiff', body: createDemoTiff() }));
  await page.goto('/viewer?slide=DEMO');
  await expect(page.locator('#error')).toBeVisible();
  await expect(page.locator('#viewer-status')).toContainText('No se pudo abrir');
  await expect(page.locator('#bytes')).toHaveText('0.0 KiB');
  await expect(page.locator('#error')).toContainText('rango parcial');
});

test('Conserva el diagnóstico de lectura si el navegador bloquea la imagen', async ({ page }) => {
  await page.route('**/demo/slide.tif', route => route.abort('failed'));
  await page.goto('/viewer?slide=DEMO');
  await expect(page.locator('#viewer-status')).toContainText('No se pudo abrir');
  await expect(page.locator('#error')).toContainText('CORS');
  await expect(page.locator('#error')).not.toContainText('Request failed');
});
