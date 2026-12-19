import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDemoTiff } from '../../server/demo.js';
import { observeEngine, settled, geometry, expectSameView, clickControl } from './navigation-helpers.js';

test('Vista amplia y mapa grande conservan el espacio de imagen al abrir herramientas', async ({ page }) => {
  await page.goto('/viewer?slide=DEMO');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  const stage = await page.locator('#drop-zone').boundingBox();
  expect(stage.width).toBe(1440);
  expect(stage.y).toBe(0);
  expect(stage.height).toBe(1100);
  await expect(page.locator('.viewer-footer')).toHaveCount(0);
  const map = await page.locator('#slide-map').boundingBox();
  expect(map.width).toBeGreaterThan(300);
  expect(map.height).toBeGreaterThan(200);
  await page.locator('#tools-toggle').click();
  expect(await page.locator('#drop-zone').boundingBox()).toEqual(stage);
  await page.locator('#tools-toggle').click();
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await page.locator('#drop-zone').boundingBox();
  expect(mobile.height).toBeGreaterThan(844 * .8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.locator('.viewer-header').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
});

test('La barra se oculta sin mover la imagen y vuelve con el puntero, el teclado o un toque', async ({ page }) => {
  await observeEngine(page);
  await page.goto('/viewer?slide=DEMO');
  await settled(page);
  const toolbar = page.locator('.viewer-header');
  const initial = await geometry(page);
  await expect(toolbar).toHaveCSS('opacity', '0');
  expectSameView(await geometry(page), initial);
  await page.mouse.move(500, 400);
  await expect(toolbar).toHaveCSS('opacity', '1');
  await page.mouse.down(); await page.mouse.move(530, 420, { steps: 5 }); await page.mouse.up();
  await expect(toolbar).toHaveCSS('opacity', '0');
  // La barra oculta no intercepta la franja superior de la imagen.
  expect(await page.evaluate(() => document.elementFromPoint(500, 20).closest('#wsi-viewer') !== null)).toBe(true);
  await page.keyboard.press('Tab');
  await expect(toolbar).toHaveCSS('opacity', '1');
  await page.locator('#tools-toggle').click();
  await page.mouse.move(700, 500);
  await expect(page.locator('#viewer-tools')).toBeVisible();
  await page.waitForTimeout(2800);
  await expect(toolbar).toHaveCSS('opacity', '1');
  await page.locator('#tools-toggle').click();
  await page.locator('#wsi-viewer .openseadragon-canvas').focus();
  await page.mouse.move(700, 500);
  await expect(toolbar).toHaveCSS('opacity', '0');
  await page.locator('#wsi-viewer').dispatchEvent('pointerdown', { pointerType: 'touch' });
  await expect(toolbar).toHaveCSS('opacity', '1');
});

test('Varios archivos locales: contador, selector, límites, atajos y recuperación de la vista en pantalla completa', async ({ page }) => {
  const errors = [], uploads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (['POST', 'PUT'].includes(request.method())) uploads.push(request.url()); });
  await observeEngine(page);
  await page.goto('/viewer?local=1');
  await page.locator('#local-file').setInputFiles(['corte-10.tif', 'corte-2.tif', 'corte-1.tif'].map(name => ({
    name, mimeType: 'image/tiff', buffer: createDemoTiff(),
  })));
  await settled(page);
  await expect(page.locator('#slide-title')).toHaveText('corte-1.tif');
  await expect(page.locator('#viewer-queue-count')).toHaveText('1 / 3');
  await expect(page.locator('#viewer-previous')).toBeDisabled();
  await page.locator('#zoom-in').click(); await clickControl(page, '#rotate-right');
  await page.locator('#fullscreen').click();
  await expect(page.locator('#fullscreen')).toHaveAttribute('aria-pressed', 'true');
  const saved = await geometry(page);
  await page.locator('#viewer-next').click(); await settled(page);
  await expect(page.locator('#slide-title')).toHaveText('corte-2.tif');
  await expect(page.locator('#viewer-queue-count')).toHaveText('2 / 3');
  await page.keyboard.press('Alt+ArrowRight'); await settled(page);
  await expect(page.locator('#slide-title')).toHaveText('corte-10.tif');
  await expect(page.locator('#viewer-next')).toBeDisabled();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('#viewer-queue-count')).toHaveText('3 / 3');
  await page.keyboard.press('Alt+ArrowLeft'); await settled(page);
  await expect(page.locator('#viewer-queue-count')).toHaveText('2 / 3');
  const first = await page.locator('#viewer-slide-select option').first().getAttribute('value');
  await page.locator('#viewer-slide-select').selectOption(first); await settled(page);
  await page.locator('#fullscreen').click();
  await expect(page.locator('#fullscreen')).toHaveAttribute('aria-pressed', 'false');
  expectSameView(await geometry(page), saved);
  await expect(page.locator('#error')).toBeHidden();
  expect(errors).toEqual([]); expect(uploads).toEqual([]);
  await page.screenshot({ path: 'results/visor-amplio-archivos.png' });
});

test('Abrir carpeta local filtra formatos, ordena cortes y permite navegar en móvil sin desbordamiento', async ({ page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'wsi-folder-'));
  try {
    await mkdir(join(directory, 'subcarpeta'));
    await writeFile(join(directory, 'corte-2.tif'), createDemoTiff());
    await writeFile(join(directory, 'corte-1.svs'), createDemoTiff());
    await writeFile(join(directory, 'subcarpeta', 'corte-3.tiff'), createDemoTiff());
    await writeFile(join(directory, 'notas.txt'), 'Archivo que no debe abrirse en el visor.');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/viewer?local=1');
    await page.locator('#local-folder').setInputFiles(directory);
    await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
    await expect(page.locator('#viewer-slide-select option')).toHaveCount(3);
    await expect(page.locator('#slide-title')).toContainText('corte-1.svs');
    await page.locator('#viewer-next').click();
    await expect(page.locator('#slide-title')).toContainText('corte-2.tif');
    await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
    await expect(page.locator('#viewer-queue-count')).toHaveText('2 / 3');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: 'results/visor-amplio-carpeta-movil.png' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
