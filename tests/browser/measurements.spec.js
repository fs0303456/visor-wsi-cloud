import { test, expect } from '@playwright/test';
import { observeEngine, settled, clickControl } from './navigation-helpers.js';
import { magnificationTiff } from './magnification-fixture.js';

async function openSlide(page, description = 'AppMag=40|MPP=.25') {
  await page.locator('#local-file').setInputFiles({ name:'escala.svs', mimeType:'image/tiff',
    buffer:magnificationTiff(description, 'MPP=1') });
  await settled(page);
}

test('Escala física y regla conservan las coordenadas al ampliar y girar', async ({page}) => {
  await observeEngine(page); await page.goto('/viewer?local=1');
  await openSlide(page);
  await clickControl(page, '#magnification-40'); await settled(page);
  const scale = page.locator('#scale'), segment = page.locator('#ruler-overlay line');
  await expect(scale).toHaveText('20 µm');
  expect((await scale.locator('i').boundingBox()).width).toBeCloseTo(80);
  await page.keyboard.press('m');
  await expect(page.locator('#ruler')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.click(670, 550); await page.mouse.click(770, 550);
  await expect(page.locator('#ruler-distance')).toHaveText('25 µm');
  await clickControl(page, '#magnification-20'); await settled(page);
  await expect(scale).toHaveText('50 µm');
  await clickControl(page, '#rotate-right'); await settled(page);
  await expect(page.locator('#ruler-distance')).toHaveText('25 µm');
  const [x1,x2,y1,y2] = await segment.evaluate(line => ['x1','x2','y1','y2'].map(k=>Number(line.getAttribute(k))));
  expect(x2-x1).toBeCloseTo(0); expect(Math.abs(y2-y1)).toBeCloseTo(50);
  await page.keyboard.press('Escape');
  await expect(page.locator('#ruler-overlay')).toBeHidden();
  await clickControl(page, '#scale-toggle'); await expect(scale).toBeHidden();
  await clickControl(page, '#scale-toggle'); await expect(scale).toBeVisible();
  await openSlide(page, 'Objective=40');
  await expect(scale).toBeHidden(); await expect(page.locator('#ruler')).toBeDisabled();
});

test('Regla táctil con pantalla de alta densidad y foto con escala opcional', async ({browser,baseURL}) => {
  const page = await browser.newPage({baseURL, viewport:{width:320,height:700}, deviceScaleFactor:2, hasTouch:true});
  try {
    await observeEngine(page); await page.goto('/viewer?local=1');
    await openSlide(page);
    await page.locator('#magnification-40').tap(); await settled(page);
    await page.locator('#ruler').tap();
    await page.touchscreen.tap(100,350); await page.touchscreen.tap(220,350);
    await expect(page.locator('#ruler-distance')).toHaveText('30 µm');
    await page.locator('#ruler-close').tap();
    await expect(page.locator('#ruler-distance')).toBeHidden();
    await clickControl(page, '#photo-scale');
    const pending = page.waitForEvent('download');
    // En pantallas táctiles el botón redondo sustituye a «Foto» y se oculta con el menú abierto.
    if (await page.locator('#viewer-tools').isVisible()) await page.locator('#tools-toggle').tap();
    await page.locator('#photo-round').tap();
    const stream = await (await pending).createReadStream(), chunks = [];
    for await (const data of stream) chunks.push(data);
    const black = await page.evaluate(async base64 => {
      const image = new Image(); image.src = 'data:image/jpeg;base64,' + base64; await image.decode();
      const ctx = document.createElement('canvas').getContext('2d'); ctx.canvas.width=image.width;ctx.canvas.height=image.height;
      ctx.drawImage(image,0,0);
      return ctx.getImageData(18,image.height-13,1,1).data[0];
    },Buffer.concat(chunks).toString('base64'));
    expect(black).toBeLessThan(100);
  } finally { await page.close(); }
});
