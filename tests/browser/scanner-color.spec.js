import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import { createDemoTiff } from '../../server/demo.js';
import { observeEngine, settled } from './navigation-helpers.js';

// Lámina sintética: vidrio con el tinte verdoso medido en un escáner real y un rectángulo violeta.
const tissue = { r: 200, g: 120, b: 210 };
const slide = await sharp({ create: { width: 1024, height: 768, channels: 3, background: { r: 232, g: 252, b: 246 } } })
  .composite([{ input: { create: { width: 400, height: 300, channels: 3, background: tissue } }, left: 312, top: 234 }])
  .tiff({ tile: true, tileWidth: 256, tileHeight: 256, pyramid: true, compression: 'deflate' }).toBuffer();

const filter = page => page.evaluate(() => window.navigationEngine.drawer.canvas.style.filter);
async function open(page, name = 'a.tif', buffer = slide) {
  await page.locator('#local-file').setInputFiles({ name, mimeType: 'image/tiff', buffer }); await settled(page);
}
// Color en pantalla del centro de la imagen (violeta) y de un punto del vidrio.
async function seen(page) {
  await page.locator('#photo-crosshair').evaluate(node => { node.hidden = true; });
  const shot = (await page.locator('#wsi-viewer').screenshot()).toString('base64');
  return page.evaluate(async data => {
    const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
    const context = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d');
    context.drawImage(image, 0, 0);
    const engine = window.navigationEngine, ratio = image.width / engine.viewport.getContainerSize().x;
    const at = (x, y) => {
      const point = engine.world.getItemAt(0).imageToViewerElementCoordinates(Object.assign(engine.viewport.getCenter(), { x, y }));
      return [...context.getImageData(Math.round(point.x * ratio), Math.round(point.y * ratio), 1, 1).data].slice(0, 3);
    };
    return { tissue: at(512, 384), glass: at(150, 384) };
  }, shot);
}
const near = (actual, expected) => actual.forEach((value, i) => expect(Math.abs(value - expected[i])).toBeLessThanOrEqual(4));

test('La lámina se abre corregida y «Ver original» muestra el color del escáner sin perder los ajustes', async ({ page }) => {
  await observeEngine(page); await page.goto('/viewer?local=1'); await open(page);
  await expect.poll(() => filter(page)).toContain('scanner-filter');
  const corrected = await seen(page);
  near(corrected.glass, [250, 250, 250]);
  expect(corrected.tissue[2]).toBeLessThan(200);
  await page.locator('#tools-toggle').click();
  await expect(page.locator('#color-violet')).toHaveValue('40');
  const button = page.locator('#original-color');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#color-violet').fill('20');
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#color-violet')).toHaveValue('20');
  await page.locator('#tools-toggle').click();
  const original = await seen(page);
  near(original.glass, [232, 252, 246]); near(original.tissue, [200, 120, 210]);
  // Mover un control vuelve a la vista corregida. El ajuste manual sigue al cambiar de lámina.
  await page.locator('#tools-toggle').click(); await page.locator('#color-violet').fill('30');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await open(page, 'b.tif');
  await expect(page.locator('#color-violet')).toHaveValue('30');
  await page.locator('#reset-colors').click();
  await expect(page.locator('#color-violet')).toHaveValue('40');
  expect(await filter(page)).toContain('scanner-filter');
  await button.click(); await page.reload(); await open(page);
  await expect.poll(() => filter(page)).toContain('scanner-filter');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
});

test('Corrige el fondo al superar los seis millones de píxeles sin niveles menores', async ({ page }) => {
  const large = await sharp({ create: { width: 3100, height: 2000, channels: 3, background: { r: 232, g: 252, b: 246 } } })
    .tiff({ tile: true, tileWidth: 256, tileHeight: 256, pyramid: false, compression: 'deflate' }).toBuffer();
  await observeEngine(page); await page.goto('/viewer?local=1'); await open(page, 'grande.tif', large);
  await expect(page.locator('#color-violet')).toHaveValue('40');
  near((await seen(page)).glass, [250, 250, 250]);
});

test('Sin fondo claro se conserva el color original', async ({ page }) => {
  const dark = await sharp({ create: { width: 600, height: 400, channels: 3, background: tissue } })
    .tiff({ tile: true, tileWidth: 256, tileHeight: 256, pyramid: true, compression: 'deflate' }).toBuffer();
  await observeEngine(page); await page.goto('/viewer?local=1'); await open(page);
  await expect.poll(() => filter(page)).toContain('scanner-filter');
  await open(page, 'oscura.tif', dark);
  await expect.poll(() => filter(page)).not.toContain('scanner-filter');
  await expect(page.locator('#color-violet')).toHaveValue('0');
});

test('La fotografía coincide con la pantalla, también sin filtros de canvas como en Safari', async ({ page }) => {
  await observeEngine(page);
  await page.goto('/viewer?local=1'); await open(page);
  await expect.poll(() => filter(page)).toContain('scanner-filter');
  await page.locator('#tools-toggle').click();
  for (const [key, value] of [['brightness', '90'], ['contrast', '120'], ['saturation', '70']]) await page.locator(`#color-${key}`).fill(value);
  await page.locator('#tools-toggle').click();
  const screen = (await seen(page)).tissue;
  for (const native of [true, false]) {
    if (!native) await page.evaluate(() => { delete CanvasRenderingContext2D.prototype.filter; });
    const pending = page.waitForEvent('download');
    await page.evaluate(() => document.querySelector('#photo').click());
    const chunks = []; for await (const chunk of await (await pending).createReadStream()) chunks.push(chunk);
    const { data, info } = await sharp(Buffer.concat(chunks)).raw().toBuffer({ resolveWithObject: true });
    const center = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 3;
    near([...data.subarray(center, center + 3)], screen);
    await expect(page.locator('#photo')).toBeEnabled();
  }
});
