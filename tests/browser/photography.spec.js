import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { createDemoTiff } from '../../server/demo.js';
import { observeEngine, settled } from './navigation-helpers.js';

async function openLocal(page, name = '4563-2026; corte A.svs') {
  await page.locator('#local-file').setInputFiles({ name, mimeType: 'image/tiff', buffer: createDemoTiff() });
  await settled(page);
}
async function downloadPhoto(page, action) {
  const pending = page.waitForEvent('download'); await action();
  const download = await pending, stream = await download.createReadStream(), chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  expect(bytes.length).toBeLessThanOrEqual(1_000_000);
  expect([...bytes.subarray(0, 2)]).toEqual([255, 216]);
  return { name: download.suggestedFilename(), base64: bytes.toString('base64'), size: bytes.length };
}

test('JPEG central conserva giro, zoom y color y excluye las ayudas con ventanas anchas/altas y DPR 2', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 2 });
  const page = await context.newPage(); await observeEngine(page); await page.goto('/viewer?local=1');
  await expect(page.locator('#photo')).toBeDisabled(); await openLocal(page);
  await page.locator('#tools-toggle').click();
  await page.locator('#rotation-input').fill('37'); await page.locator('#rotation-input').press('Enter');
  await page.locator('#zoom-in').click(); await settled(page);
  for (const [key, value] of [['saturation', '0'], ['brightness', '120']]) {
    await page.locator(`#color-${key}`).evaluate((input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  }
  for (const [width, height] of [[1440, 1100], [390, 1100]]) {
    await page.setViewportSize({ width, height }); await settled(page);
    // Referencia independiente en píxeles, tomada de la imagen dibujada antes de comprimir.
    const expected = await page.evaluate(() => {
      const source = window.navigationEngine.drawer.canvas;
      const unit = Math.min(source.width / 4, source.height / 3), k = Math.floor(unit);
      const reference = document.createElement('canvas'); reference.width = k * 4; reference.height = k * 3;
      const ctx = reference.getContext('2d'); ctx.fillStyle = getComputedStyle(document.querySelector('#drop-zone')).backgroundColor;
      ctx.fillRect(0, 0, reference.width, reference.height); ctx.filter = 'brightness(120%) contrast(100%) saturate(0%)';
      ctx.drawImage(source, (source.width - unit * 4) / 2, (source.height - unit * 3) / 2, unit * 4, unit * 3, 0, 0, reference.width, reference.height);
      window.photoReference = reference;
      // Las ayudas superpuestas deben quedar fuera incluso con colores intensos.
      document.querySelector('#photo-crosshair').style.background = 'red';
      document.querySelector('#map-shell').style.background = 'lime';
      return { width: reference.width, height: reference.height };
    });
    const photo = await downloadPhoto(page, () => page.locator('#photo').click());
    await writeFile(new URL(`../../results/fotografia-${width}.jpg`, import.meta.url), Buffer.from(photo.base64, 'base64'));
    const decoded = await page.evaluate(async base64 => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${base64}`)).blob());
      const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap, 0, 0);
      const actual = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const expected = window.photoReference.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let difference = 0, samples = 0;
      for (let i = 0; i < actual.length; i += 4 * 17) {
        for (let channel = 0; channel < 3; channel++) { difference += Math.abs(actual[i + channel] - expected[i + channel]); samples++; }
      }
      return { width: bitmap.width, height: bitmap.height, error: difference / samples };
    }, photo.base64);
    expect(decoded.width).toBe(expected.width); expect(decoded.height).toBe(expected.height);
    expect(decoded.width * 3).toBe(decoded.height * 4); expect(decoded.error).toBeLessThan(7);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.locator('#photo-crosshair').evaluate(element => element.style.removeProperty('background'));
  await page.locator('#map-shell').evaluate(element => element.style.removeProperty('background'));
  await page.screenshot({ path: 'results/visor-fotografia-movil.png', fullPage: true });
  await context.close();
});

test('Botón, P y Ctrl+Espacio comparten secuencia entre cortes; recargar la reinicia', async ({ page }) => {
  await observeEngine(page); await page.goto('/viewer?local=1'); await openLocal(page);
  expect((await downloadPhoto(page, () => page.locator('#photo').click())).name).toBe('4563-1-26.jpg');
  const canvas = page.locator('#wsi-viewer .openseadragon-canvas'); await canvas.focus();
  expect((await downloadPhoto(page, () => page.keyboard.press('p'))).name).toBe('4563-2-26.jpg');
  await openLocal(page, '4563-2026; corte B.svs'); await canvas.focus();
  // Aun con regiones pendientes, se fotografía de inmediato el dibujo disponible.
  await page.evaluate(() => {
    const image = window.navigationEngine.world.getItemAt(0);
    image.getFullyLoaded = () => false;
  });
  expect((await downloadPhoto(page, () => page.keyboard.press('Control+Space'))).name).toBe('4563-3-26.jpg');
  let downloads = 0; page.on('download', () => downloads++);
  await page.locator('#tools-toggle').click();
  await page.locator('#rotation-input').focus(); await page.keyboard.press('p');
  await canvas.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', repeat: true, bubbles: true })));
  await page.waitForTimeout(150); expect(downloads).toBe(0);
  await openLocal(page, 'otro corte.tif');
  expect((await downloadPhoto(page, () => page.locator('#photo').click())).name).toMatch(/^otro corte_.*_4x3\.jpg$/);
  await page.reload(); await openLocal(page);
  expect((await downloadPhoto(page, () => page.locator('#photo').click())).name).toBe('4563-1-26.jpg');
});

test('Ruido de alta resolución obliga a comprimir y reducir dimensiones antes de descargar', async ({ page }) => {
  await observeEngine(page); await page.goto('/viewer?local=1'); await openLocal(page);
  await page.evaluate(() => {
    document.querySelector('#photo').addEventListener('click', () => {
      const canvas = window.navigationEngine.drawer.canvas; canvas.width = 2800; canvas.height = 2100;
      const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(canvas.width, canvas.height);
      let seed = 42;
      for (let i = 0; i < pixels.data.length; i += 4) {
        for (let c = 0; c < 3; c++) { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; pixels.data[i + c] = seed >>> 24; }
        pixels.data[i + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
    }, { capture: true, once: true });
  });
  const photo = await downloadPhoto(page, () => page.locator('#photo').click());
  const dimensions = await page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${base64}`)).blob());
    return { width: bitmap.width, height: bitmap.height };
  }, photo.base64);
  expect(dimensions.width).toBeLessThan(2800); expect(dimensions.width * 3).toBe(dimensions.height * 4);
  await expect(page.locator('#view-notice')).toContainText(`${dimensions.width} × ${dimensions.height}`);
});
