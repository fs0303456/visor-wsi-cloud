import { test, expect } from '@playwright/test';
import { observeEngine, settled, geometry, expectSameView, clickControl } from './navigation-helpers.js';
import { magnificationTiff } from './magnification-fixture.js';

const presets = [2, 5, 10, 20, 40];
const canvas = page => page.locator('#wsi-viewer .openseadragon-canvas');
async function openLocal(page, description, secondary = '') {
  await page.locator('#local-file').setInputFiles({ name: 'metadata.svs', mimeType: 'image/tiff',
    buffer: magnificationTiff(description, secondary) });
  await settled(page);
}

test('AppMag de la imagen principal, botones y teclas 1–5 alcanzan la escala real sin mover el centro', async ({ page }) => {
  await observeEngine(page); await page.goto('/viewer?local=1');
  await expect(page.locator('#magnification-20')).toBeDisabled();
  await openLocal(page, 'Aperio|AppMag=20|MPP=.25', 'AppMag=100');
  await expect(page.locator('#scan-reference')).toHaveText('Referencia de escaneo declarada: 20× · AppMag');
  for (const [index, value] of presets.entries()) {
    const before = await geometry(page);
    await clickControl(page, `#magnification-${value}`);
    const actual = await geometry(page);
    expectSameView(actual, { ...before, scale: value / 20 });
    await expect(page.locator(`#magnification-${value}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#magnification-view')).toHaveText(`Vista equivalente: ${value}×`);
    await canvas(page).focus(); await page.keyboard.press('0'); await settled(page);
    await page.keyboard.press(String(index + 1));
    expect((await geometry(page)).scale).toBeCloseTo(value / 20, 6);
  }
  await page.locator('#tools-toggle').click();
  await page.locator('#rotation-input').fill('37'); await page.locator('#rotation-input').press('Enter'); await settled(page);
  const rotated = await geometry(page);
  await clickControl(page, '#magnification-40');
  expectSameView(await geometry(page), { ...rotated, scale: 2 });
  await page.locator('#save-view').click();
  await clickControl(page, '#magnification-10'); await settled(page);
  await page.locator('#return-view').click(); expectSameView(await geometry(page), { ...rotated, scale: 2 });
  await clickControl(page, '#open'); expectSameView(await geometry(page), { ...rotated, scale: 2 });
  await page.locator('#zoom-out').click(); await settled(page);
  expect((await geometry(page)).scale).toBeCloseTo(2 / 1.35, 6);
  await expect(page.locator('#magnification-40')).toHaveAttribute('aria-pressed', 'false');
  await page.setViewportSize({ width: 390, height: 844 }); await settled(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'results/visor-aumentos-movil.png', fullPage: true });
});

test('Objective y ObjectivePower se leen; MPP y ausencia de datos se presentan como estimaciones', async ({ page }) => {
  await observeEngine(page); await page.goto('/viewer?local=1');
  for (const key of ['Objective', 'ObjectivePower']) {
    await openLocal(page, `${key}=20|MPP=.25`);
    await expect(page.locator('#scan-reference')).toHaveText(`Referencia de escaneo declarada: 20× · ${key}`);
  }
  await openLocal(page, 'MPP=0.25');
  await expect(page.locator('#scan-reference')).toContainText('estimada: 40× · 10 / MPP (0,25 µm/píxel)');
  await clickControl(page, '#magnification-40'); await settled(page);
  expect((await geometry(page)).scale).toBeCloseTo(1, 6);
  await expect(page.locator('#magnification-view')).toHaveText('Vista equivalente estimada: 40×');
  await openLocal(page, '', 'AppMag=100');
  await expect(page.locator('#scan-reference')).toHaveText('Referencia de escaneo estimada: 40× · sin metadatos válidos');
  await clickControl(page, '#magnification-20'); await settled(page);
  expect((await geometry(page)).scale).toBeCloseTo(.5, 6);
  await expect(page.locator('#magnification-view')).toHaveText('Vista equivalente estimada: 20×');
  await page.screenshot({ path: 'results/visor-aumentos.png', fullPage: true });
});

test('No se anuncian aumentos fuera de límites y los atajos respetan foco y modificadores', async ({ page }) => {
  await observeEngine(page); await page.goto('/viewer?local=1');
  // Con el campo de imagen mayor, usar una referencia cuyo 40× siga por encima
  // del mínimo de zoom, mientras 2× continúa fuera de los límites.
  await openLocal(page, 'MPP=0.02');
  await expect(page.locator('#magnification-2')).toBeDisabled();
  await expect(page.locator('#magnification-2')).toHaveAttribute('title', /fuera de los límites/);
  await expect(page.locator('#magnification-40')).toBeEnabled();
  const before = await geometry(page);
  await canvas(page).focus(); await page.keyboard.press('1'); expectSameView(await geometry(page), before);
  await openLocal(page, 'AppMag=20');
  const initial = await geometry(page);
  await page.locator('#tools-toggle').click(); await page.locator('#rotation-input').focus();
  await page.keyboard.press('1'); expectSameView(await geometry(page), initial);
  await canvas(page).focus();
  const edited = await geometry(page);
  const unhandled = await canvas(page).evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', {
    key: '1', ctrlKey: true, bubbles: true, cancelable: true,
  })));
  expect(unhandled).toBe(true); expectSameView(await geometry(page), edited);
});
