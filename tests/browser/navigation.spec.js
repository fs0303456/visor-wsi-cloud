import { test, expect } from '@playwright/test';
import { createDemoTiff } from '../../server/demo.js';
import { observeEngine, settled, geometry, expectSameView, clickControl } from './navigation-helpers.js';

async function openDemo(page) {
  await observeEngine(page); await page.goto('/viewer?slide=DEMO');
  await settled(page);
  await expect(page.locator('#zoom-in')).toBeEnabled();
}
const canvas = page => page.locator('#wsi-viewer .openseadragon-canvas');

test('Zoom anclado, clic simple, factores recíprocos y ráfagas sin deriva', async ({ page }) => {
  // La vista amplia deja la muestra de 1024 × 768 cerca del límite de zoom.
  // Reservar escala suficiente para comprobar el doble clic ×2 sin recorte al máximo.
  await page.setViewportSize({ width: 1440, height: 480 });
  await openDemo(page);
  const fit = await geometry(page);
  await page.locator('#zoom-in').click();
  const enlarged = await geometry(page);
  expect(enlarged.scale / fit.scale).toBeCloseTo(1.35, 3);
  await canvas(page).click();
  expectSameView(await geometry(page), enlarged);
  await page.keyboard.press('+');
  expect((await geometry(page)).scale / enlarged.scale).toBeCloseTo(1.2, 3);
  await page.keyboard.press('-'); expectSameView(await geometry(page), enlarged);
  const browserWheel = await canvas(page).evaluate(element => element.dispatchEvent(new WheelEvent('wheel', {
    deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true,
  })));
  expect(browserWheel).toBe(true);
  expectSameView(await geometry(page), enlarged);
  await page.locator('#tools-toggle').focus(); await page.keyboard.press('r');
  expectSameView(await geometry(page), enlarged);
  const box = await canvas(page).boundingBox();
  const point = { x: box.width * .58, y: box.height * .42 };
  const anchor = await page.evaluate(point => {
    const vp = window.navigationEngine.viewport;
    return vp.pointFromPixel(Object.assign(vp.getCenter(true), point), true);
  }, point);
  await canvas(page).dblclick({ position: point });
  expect((await geometry(page)).scale / enlarged.scale).toBeCloseTo(2, 3);
  const projected = await page.evaluate(anchor => {
    const vp = window.navigationEngine.viewport;
    return vp.pixelFromPoint(Object.assign(vp.getCenter(true), anchor), true);
  }, anchor);
  expect(Math.hypot(projected.x - point.x, projected.y - point.y)).toBeLessThanOrEqual(2);
  await page.mouse.move(box.x + point.x, box.y + point.y);
  await page.mouse.wheel(0, -100); await settled(page);
  const wheeled = await page.evaluate(anchor => {
    const vp = window.navigationEngine.viewport;
    return vp.pixelFromPoint(Object.assign(vp.getCenter(true), anchor), true);
  }, anchor);
  expect(Math.hypot(wheeled.x - point.x, wheeled.y - point.y)).toBeLessThanOrEqual(2);
  const beforeBurst = await geometry(page);
  await page.evaluate(() => {
    for (let i = 0; i < 10; i++) { document.getElementById('zoom-in').click(); document.getElementById('zoom-out').click(); }
  });
  expectSameView(await geometry(page), beforeBurst);
});

test('Flechas en ejes de pantalla, giro reversible y F sin espejo', async ({ page }) => {
  await openDemo(page);
  await canvas(page).dblclick(); await settled(page);
  await canvas(page).dblclick(); await settled(page);
  const initial = await geometry(page);
  for (let i = 0; i < 4; i++) { await clickControl(page, '#rotate-right'); await settled(page); }
  expectSameView(await geometry(page), initial);
  await clickControl(page, '#rotate-right'); await settled(page);
  await canvas(page).focus();
  for (const [key, fraction] of [['Control+ArrowRight', .08], ['ArrowRight', .3], ['Shift+ArrowRight', .55]]) {
    await page.locator('#tools-toggle').click();
    await page.locator('#save-view').click();
    await canvas(page).focus();
    const before = await page.evaluate(() => {
      const vp = window.navigationEngine.viewport;
      return { center: vp.getCenter(true), width: vp.getContainerSize().x };
    });
    await page.keyboard.press(key); await settled(page);
    const oldCenterOnScreen = await page.evaluate(point => {
      const vp = window.navigationEngine.viewport;
      return vp.pixelFromPoint(Object.assign(vp.getCenter(true), point), true);
    }, before.center);
    expect(oldCenterOnScreen.x).toBeCloseTo(before.width * (.5 - fraction), 0);
    await page.locator('#return-view').click(); await settled(page);
    await page.locator('#tools-toggle').click();
  }
  await canvas(page).focus(); await page.keyboard.press('f');
  const beforeFullscreen = await geometry(page);
  await expect(page.locator('#fullscreen')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#viewer-panel .viewer-footer')).toHaveCount(0);
  expect((await geometry(page)).flipped).toBe(false);
  await page.keyboard.press('Escape');
  await expect(page.locator('#fullscreen')).toHaveAttribute('aria-pressed', 'false');
  expectSameView(await geometry(page), beforeFullscreen);
  await canvas(page).focus();
  await page.keyboard.down('ArrowDown');
  await page.waitForTimeout(450);
  await page.locator('#tools-toggle').focus();
  await page.keyboard.up('ArrowDown'); await settled(page);
  const stopped = await geometry(page);
  await page.waitForTimeout(400);
  expectSameView(await geometry(page), stopped);
});

test('Ajustar y exploración libre conservan su modo al cambiar panel y tamaño', async ({ page }) => {
  await openDemo(page);
  await clickControl(page, '#rotate-right'); await settled(page);
  const expectFits = async () => {
    const points = await page.evaluate(() => {
      const engine = window.navigationEngine, item = engine.world.getItemAt(0), size = engine.viewport.getContainerSize();
      return [[0, 0], [1024, 0], [0, 768], [1024, 768]].map(([x, y]) => {
        const p = engine.viewport.pixelFromPoint(item.imageToViewportCoordinates(x, y), true);
        return { x: p.x, y: p.y, width: size.x, height: size.y };
      });
    });
    for (const p of points) {
      expect(p.x, JSON.stringify(points)).toBeGreaterThanOrEqual(-2);
      expect(p.y, JSON.stringify(points)).toBeGreaterThanOrEqual(-2);
      expect(p.x, JSON.stringify(points)).toBeLessThanOrEqual(p.width + 2);
      expect(p.y, JSON.stringify(points)).toBeLessThanOrEqual(p.height + 2);
    }
  };
  await expectFits();
  await page.setViewportSize({ width: 1250, height: 950 }); await settled(page); await expectFits();
  await page.setViewportSize({ width: 1100, height: 900 }); await settled(page); await expectFits();
  await canvas(page).dblclick(); await settled(page);
  const free = await geometry(page);
  await page.setViewportSize({ width: 1250, height: 950 }); await settled(page);
  expectSameView(await geometry(page), free);
  await page.setViewportSize({ width: 1350, height: 1000 }); await settled(page);
  expectSameView(await geometry(page), free);
  await page.locator('#home').click(); await settled(page); await expectFits();
  await page.setViewportSize({ width: 390, height: 844 }); await settled(page); await expectFits();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'results/visor-navegacion-movil.png', fullPage: true });
});

test('Mapa, vistas por versión, referencia guardada y renovación sin saltos de lámina', async ({ page }) => {
  await observeEngine(page);
  let generation = '100', requests = 0, renewSoon = false;
  await page.route('**/api/cases', route => route.fulfill({ json: {
    cases: ['A', 'B'].map(id => ({ id, title: `Lámina ${id}`, mode: 'gcs' })), cloudConfigured: true,
  } }));
  await page.route('**/api/cases/*/access', async route => {
    requests++;
    const id = new URL(route.request().url()).pathname.split('/')[3];
    await route.fulfill({ json: { url: `/demo/slide.tif?slide=${id}&version=${generation}`, slideId: id,
      sourceId: id, generation, images: [], mode: 'gcs', expiresAt: renewSoon ? new Date(Date.now() + 61_000).toISOString() : null } });
  });
  const open = async id => {
    await page.locator('#viewer-slide-select').selectOption(id); await settled(page);
  };
  await page.goto('/viewer?folder=root'); await settled(page);
  await canvas(page).dblclick(); await settled(page);
  await page.locator('#tools-toggle').click();
  await page.locator('#rotation-input').fill('37'); await page.locator('#rotation-input').press('Enter'); await settled(page);
  await page.locator('#save-view').click();
  const bookmark = await geometry(page);
  await page.locator('#zoom-in').click(); await settled(page);
  await canvas(page).focus(); await page.keyboard.press('Control+ArrowRight'); await settled(page);
  const last = await geometry(page);
  await open('B');
  expect((await geometry(page)).angle).toBe(0);
  await open('A'); expectSameView(await geometry(page), last);
  await page.locator('#return-view').click(); expectSameView(await geometry(page), bookmark);
  const map = page.locator('#slide-map'); const mapBox = await map.boundingBox();
  await map.click({ position: { x: mapBox.width * .6, y: mapBox.height * .5 } });
  const mapped = await geometry(page);
  expect(Math.hypot(mapped.x - bookmark.x, mapped.y - bookmark.y)).toBeGreaterThan(5);
  await page.locator('#map-toggle').click(); expectSameView(await geometry(page), mapped);
  await page.locator('#map-toggle').click();
  renewSoon = true;
  await clickControl(page, '#open'); await settled(page);
  const beforeRenew = await geometry(page), beforeRequests = requests;
  renewSoon = false;
  await expect.poll(() => requests, { timeout: 8000 }).toBeGreaterThan(beforeRequests);
  await settled(page); expectSameView(await geometry(page), beforeRenew);
  generation = '101'; await clickControl(page, '#open'); await settled(page);
  await expect(page.locator('#view-notice')).toContainText('cambió de versión');
  expect((await geometry(page)).angle).toBe(0);
  await expect(page.locator('#return-view')).toBeDisabled();
  await page.screenshot({ path: 'results/visor-navegacion.png', fullPage: true });
});

test('Una respuesta de acceso antigua y archivos locales distintos no comparten vista', async ({ page }) => {
  await openDemo(page);
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  await page.route('**/api/cases/DEMO/access', async route => { await delayed; await route.fulfill({ json: {
    url: '/demo/slide.tif', slideId: 'DEMO', sourceId: 'demo', generation: '1', images: [], mode: 'demo',
  } }); });
  const pending = page.waitForRequest('**/api/cases/DEMO/access');
  await clickControl(page, '#open'); await pending;
  await page.locator('#local-file').setInputFiles({ name: 'primera.tif', mimeType: 'image/tiff', buffer: createDemoTiff() });
  await settled(page); release();
  await expect(page.locator('#source-badge')).toHaveText('Archivo local');
  await settled(page); await clickControl(page, '#rotate-right'); await settled(page);
  const first = await geometry(page);
  const firstId = await page.locator('#viewer-slide-select').inputValue();
  await page.locator('#local-file').setInputFiles({ name: 'segunda.tif', mimeType: 'image/tiff', buffer: createDemoTiff() });
  await settled(page); expect((await geometry(page)).angle).toBe(0);
  await page.locator('#viewer-slide-select').selectOption(firstId);
  expectSameView(await geometry(page), first);
  await expect(page.locator('#source-badge')).toHaveText('Archivo local');
});
