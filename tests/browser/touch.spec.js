import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const ipad = { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true };
async function open(page) {
  await page.goto('/viewer?slide=DEMO');
  await expect(page.locator('#home')).toBeEnabled();
  await page.waitForTimeout(400);
}
const angle = async page => Number(await page.locator('#rotation-slider').inputValue());
const zoom = async page => parseFloat((await page.locator('#zoom-level').textContent()).replace(/\./g, '').replace(',', '.'));
// Dos dedos alrededor de un centro: giro en grados y separación inicial y final.
async function gesture(page, { degrees = 0, from = 120, to = from, steps = 20, center = { x: 560, y: 430 } }) {
  const client = await page.context().newCDPSession(page);
  const points = t => { const a = degrees * t * Math.PI / 180, r = from + (to - from) * t; return [0, 1].map(id => ({ id, x: center.x + (id ? -1 : 1) * r * Math.cos(a), y: center.y + (id ? -1 : 1) * r * Math.sin(a) })); };
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(0) });
  for (let i = 1; i <= steps; i++) { await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(i / steps) }); await page.waitForTimeout(12); }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(350); await client.detach();
}

test.describe('Tableta', () => {
  test.use(ipad);
  test('Dos dedos amplían sin torcer la imagen, giran cuando se pide y enderezan al soltar', async ({ page }) => {
    await open(page);
    const before = await zoom(page);
    await gesture(page, { degrees: 8, from: 80, to: 200 });
    expect(await angle(page)).toBe(0); expect(await zoom(page)).toBeGreaterThan(before * 1.8);
    await gesture(page, { degrees: 52 });
    const turned = await angle(page); expect(turned).toBeGreaterThan(34); expect(turned).toBeLessThan(44);
    await gesture(page, { degrees: -52 }); expect(await angle(page)).toBe(0);
    await gesture(page, { degrees: 104 }); expect(await angle(page)).toBe(90);
    await gesture(page, { degrees: 40 }); await gesture(page, { degrees: 8, from: 160, to: 110 });
    const kept = await angle(page); expect(kept).toBeGreaterThan(110); expect(kept).toBeLessThan(125);
  });
  test('El botón redondo fotografía sin mapa ni etiqueta', async ({ page }) => {
    await open(page);
    await expect(page.locator('#map-shell')).toBeHidden(); await expect(page.locator('#photo')).toBeHidden();
    const round = page.locator('#photo-round'); await expect(round).toBeVisible();
    const waiting = page.waitForEvent('download'); await round.tap(); const file = await waiting;
    const bytes = await readFile(await file.path());
    expect(file.suggestedFilename()).toMatch(/_4x3\.jpg$/); expect([bytes[0], bytes[1]]).toEqual([255, 216]);
    await expect(round).toBeEnabled();
    await page.locator('#tools-toggle').tap();
    await expect(page.locator('#map-toggle')).toBeHidden();
    await expect(page.locator('#slide-map canvas')).toHaveCount(0);
    await expect(page.locator('#slide-label')).toBeHidden();
  });
});
test('En el PC se mantienen el mapa y el botón Foto de la barra', async ({ page }) => {
  await open(page);
  await expect(page.locator('#map-shell')).toBeVisible(); await expect(page.locator('#photo')).toBeVisible(); await expect(page.locator('#photo-round')).toBeHidden();
});

for (const [name, viewport, center] of [
  ['vertical', { width: 360, height: 660 }, { x: 170, y: 380 }],
  ['acostado', { width: 740, height: 300 }, { x: 330, y: 180 }],
]) test.describe('Teléfono ' + name, () => {
  test.use({ viewport, hasTouch: true, isMobile: true });
  test('Gira con dos dedos, fotografía con el botón redondo y la barra cabe en la pantalla', async ({ page }) => {
    await open(page);
    await gesture(page, { degrees: 8, from: 40, to: 95, center }); expect(await angle(page)).toBe(0);
    await gesture(page, { degrees: 52, from: 90, center });
    const turned = await angle(page); expect(turned).toBeGreaterThan(34); expect(turned).toBeLessThan(44);
    await expect(page.locator('#photo')).toBeHidden(); await expect(page.locator('#map-shell')).toBeHidden();
    const waiting = page.waitForEvent('download'); await page.locator('#photo-round').tap();
    expect((await waiting).suggestedFilename()).toMatch(/_4x3\.jpg$/);
    await expect(page.locator('#slide-map canvas')).toHaveCount(0);
    await expect(page.locator('#slide-label')).toBeHidden();
    const bar = await page.locator('.viewer-header').boundingBox();
    expect(bar.height).toBeLessThan(viewport.height * .27); expect(bar.width).toBeLessThanOrEqual(viewport.width);
  });
});
