import { test, expect } from '@playwright/test';
import { observeEngine, settled, geometry, expectSameView, clickControl } from './navigation-helpers.js';

const canvas = page => page.locator('#wsi-viewer .openseadragon-canvas');
async function open(page, free = false) {
  await observeEngine(page); await page.goto('/viewer?slide=DEMO');
  await settled(page);
  if (free) { await canvas(page).dblclick(); await settled(page); await canvas(page).dblclick(); await settled(page); }
  await page.locator('#tools-toggle').click();
}
async function angle(page, degrees) {
  await page.locator('#rotation-input').fill(String(degrees));
  await page.locator('#rotation-input').press('Enter');
  await settled(page);
  await expect(page.locator('#rotation-level')).toHaveText(`${degrees}°`);
}

test('Deslizador, campo numérico y pasos de 15 grados sincronizados sin valores inválidos', async ({ page }) => {
  await open(page, true);
  const initial = await geometry(page);
  await angle(page, 37);
  expectSameView(await geometry(page), { ...initial, angle: 37 });
  await expect(page.locator('#rotation-slider')).toHaveValue('37');
  for (const invalid of ['360', '-1', '2.5', '']) {
    await page.locator('#rotation-input').fill(invalid); await page.locator('#rotation-input').press('Tab');
    await expect(page.locator('#rotation-input')).toHaveValue('37');
    expectSameView(await geometry(page), { ...initial, angle: 37 });
  }
  const slider = page.locator('#rotation-slider');
  await slider.focus(); await slider.press('End'); await settled(page);
  await expect(page.locator('#rotation-input')).toHaveValue('359');
  await page.locator('#rotate-fine-right').click();
  expectSameView(await geometry(page), { ...initial, angle: 14 });
  await page.locator('#rotate-fine-left').click();
  expectSameView(await geometry(page), { ...initial, angle: 359 });
  await slider.focus(); await slider.press('Home'); await slider.press('ArrowRight');
  expectSameView(await geometry(page), { ...initial, angle: 1 });
  await expect(page.locator('#rotation-input')).toHaveValue('1');
  const track = await slider.boundingBox();
  await page.mouse.move(track.x + 9, track.y + track.height / 2); await page.mouse.down();
  await page.mouse.move(track.x + track.width / 3, track.y + track.height / 2, { steps: 8 }); await page.mouse.up();
  const dragged = await geometry(page);
  expect(dragged.angle).toBeGreaterThan(90); expect(dragged.angle).toBeLessThan(140);
  await expect(page.locator('#rotation-input')).toHaveValue(String(dragged.angle));
  await page.setViewportSize({ width: 390, height: 844 }); await settled(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'results/visor-rotacion-libre-movil.png', fullPage: true });
});

test('Atajos de giro, cruce 359/0, foco propio y combinaciones reservadas', async ({ page }) => {
  await open(page, true); await canvas(page).focus();
  for (const [key, expected] of [['r', 15], ['Shift+r', 0], ['PageUp', 345], ['PageDown', 0],
    ['Shift+PageUp', 359], ['Shift+PageDown', 0]]) {
    await page.keyboard.press(key);
    expect((await geometry(page)).angle).toBe(expected);
  }
  await page.keyboard.down('r'); await page.keyboard.down('r'); await page.keyboard.up('r');
  expect((await geometry(page)).angle).toBe(15);
  const unhandled = await canvas(page).evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'PageDown', ctrlKey: true, bubbles: true, cancelable: true,
  })));
  expect(unhandled).toBe(true); expect((await geometry(page)).angle).toBe(15);
  await page.locator('#rotation-input').focus(); await page.keyboard.press('r');
  expect((await geometry(page)).angle).toBe(15);
  await page.locator('#rotation-slider').focus(); await page.keyboard.press('ArrowRight');
  expect((await geometry(page)).angle).toBe(16);
  await clickControl(page, '#rotate-right'); expect((await geometry(page)).angle).toBe(106);
  await page.locator('#reset-rotation').click(); expect((await geometry(page)).angle).toBe(0);
});

test('Ajustar encaja las cuatro esquinas a ángulos libres y al cambiar el panel', async ({ page }) => {
  await open(page);
  for (const degrees of [1, 15, 37, 89, 179, 359, 0]) {
    await angle(page, degrees);
    const corners = await page.evaluate(() => {
      const engine = window.navigationEngine, vp = engine.viewport, item = engine.world.getItemAt(0);
      const size = vp.getContainerSize();
      return [[0, 0], [1024, 0], [0, 768], [1024, 768]].map(([x, y]) => {
        const p = vp.pixelFromPoint(item.imageToViewportCoordinates(x, y), true);
        return { x: p.x, y: p.y, width: size.x, height: size.y };
      });
    });
    for (const point of corners) {
      expect(point.x).toBeGreaterThanOrEqual(-2); expect(point.y).toBeGreaterThanOrEqual(-2);
      expect(point.x).toBeLessThanOrEqual(point.width + 2); expect(point.y).toBeLessThanOrEqual(point.height + 2);
    }
    await expect(page.locator('#view-mode')).toHaveText('Vista ajustada');
  }
  await angle(page, 37); await page.setViewportSize({ width: 1250, height: 950 }); await settled(page);
  await expect(page.locator('#view-mode')).toHaveText('Vista ajustada');
  expect((await geometry(page)).angle).toBe(37);
});

test('Vista a 37 grados conserva escala, pan en pantalla, mapa, referencia y reapertura', async ({ page }) => {
  await open(page, true); await angle(page, 37);
  const initial = await geometry(page);
  await page.locator('#save-view').click();
  await canvas(page).focus(); await page.keyboard.press('Control+ArrowRight'); await settled(page);
  const displacement = await page.evaluate(initial => {
    const engine = window.navigationEngine, vp = engine.viewport, image = engine.world.getItemAt(0);
    return vp.pixelFromPoint(image.imageToViewportCoordinates(initial.x, initial.y), true);
  }, initial);
  expect(displacement.x).toBeCloseTo(initial.width * .42, 0);
  expect(displacement.y).toBeCloseTo(initial.height * .5, 0);
  const region = await page.evaluate(() => {
    const engine = window.navigationEngine, nav = engine.navigator;
    const center = nav.viewport.pixelFromPoint(engine.viewport.getCenter(true), true);
    const map = nav.element.getBoundingClientRect(), rect = nav.displayRegion.getBoundingClientRect();
    return { dx: (rect.left + rect.width / 2) - map.left - center.x,
      dy: (rect.top + rect.height / 2) - map.top - center.y };
  });
  expect(Math.abs(region.dx)).toBeLessThanOrEqual(3); expect(Math.abs(region.dy)).toBeLessThanOrEqual(3);
  await page.locator('#return-view').click(); expectSameView(await geometry(page), initial);
  for (let i = 0; i < 24; i++) await page.locator('#rotate-fine-right').click();
  expectSameView(await geometry(page), initial);
  await clickControl(page, '#open'); expectSameView(await geometry(page), initial);
  await page.setViewportSize({ width: 1250, height: 950 }); expectSameView(await geometry(page), initial);
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await page.screenshot({ path: 'results/visor-rotacion-libre.png', fullPage: true });
});
