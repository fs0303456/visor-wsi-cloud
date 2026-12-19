import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { observeEngine, geometry, expectSameView, settled, clickControl } from './navigation-helpers.js';

async function checkRealNavigation(page) {
  await page.locator('#zoom-in').click(); await page.locator('#zoom-in').click(); await settled(page);
  const original = await geometry(page);
  for (let i = 0; i < 4; i++) { await clickControl(page, '#rotate-right'); await settled(page); }
  expectSameView(await geometry(page), original);
  await page.locator('#tools-toggle').click();
  await page.locator('#rotation-input').fill('37'); await page.locator('#rotation-input').press('Enter');
  expectSameView(await geometry(page), { ...original, angle: 37 });
  await page.locator('#save-view').click();
  const saved = await geometry(page);
  await page.locator('#home').click(); await settled(page);
  await page.locator('#return-view').click(); expectSameView(await geometry(page), saved);
  await clickControl(page, '#open'); expectSameView(await geometry(page), saved);
  // Comprobar predefinidos usando el dato real de la imagen principal, no el texto del pie.
  const reference = await page.evaluate(() => {
    const pages = window.navigationEngine.world.getItemAt(0).source.GeoTIFFImages;
    const primary = pages.reduce((a, b) => a.getWidth() * a.getHeight() > b.getWidth() * b.getHeight() ? a : b);
    return Number(/(?:^|\|)\s*AppMag\s*=\s*([\d.]+)/i.exec(primary.getFileDirectory().ImageDescription || '')?.[1]);
  });
  expect(reference).toBeGreaterThan(0);
  await expect(page.locator('#scan-reference')).toContainText(`declarada: ${reference}×`);
  for (const value of [2, 5, 10, 20, 40]) {
    const prior = await geometry(page);
    await clickControl(page, `#magnification-${value}`);
    expectSameView(await geometry(page), { ...prior, scale: value / reference });
  }
}

test('Abre el SVS real desde el equipo', async ({ page }) => {
  test.skip(!process.env.WSI_LOCAL_SVS, 'Requiere un SVS local de prueba.');
  await observeEngine(page);
  await page.goto('/viewer?local=1');
  await page.locator('#local-file').setInputFiles(process.env.WSI_LOCAL_SVS);
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar', { timeout: 45_000 });
  await expect(page.locator('#first-render')).not.toHaveText('—');
  // La etiqueta física del SVS queda fija bajo la barra superior.
  await expect(page.locator('#slide-label')).toBeVisible();
  expect(await page.locator('#slide-label-image').evaluate(canvas => canvas.width * canvas.height)).toBeGreaterThan(0);
  await page.screenshot({ path: 'results/visor-etiqueta.png' });
  const initialZoom = await page.locator('#zoom-level').textContent();
  await page.getByRole('button', { name: 'Acercar', exact: true }).click();
  await expect(page.locator('#zoom-level')).not.toHaveText(initialZoom);
  await expect(page.locator('#error')).toBeHidden();
  await checkRealNavigation(page);
  await page.screenshot({ path: 'results/visor-svs-local.png', fullPage: true });
});

test('Abre el SVS real con acceso privado a Google Cloud', async ({ page }) => {
  test.skip(process.env.WSI_CLOUD_TEST !== '1', 'Requiere credenciales y un caso en Google Cloud.');
  await observeEngine(page);
  const statuses = [];
  page.on('response', response => { if (response.url().startsWith('https://storage.googleapis.com/')) statuses.push(response.status()); });
  await page.goto('/');
  await page.locator('.case-button[data-id="TEST-001"]').click();
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar', { timeout: 45_000 });
  const initialZoom = await page.locator('#zoom-level').textContent();
  await page.getByRole('button', { name: 'Acercar', exact: true }).click();
  await expect(page.locator('#zoom-level')).not.toHaveText(initialZoom);
  await expect.poll(() => statuses.filter(status => status === 206).length).toBeGreaterThan(0);
  expect(statuses.every(status => status === 206)).toBe(true);
  await expect(page.locator('#error')).toBeHidden();
  await checkRealNavigation(page);
  const downloadPromise = page.waitForEvent('download');
  await clickControl(page, '#export');
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  let csv = ''; for await (const chunk of stream) csv += chunk;
  expect(csv).toContain('TEST-001');
  expect(csv).not.toContain('https://');
  await writeFile('results/TEST-001-sesion.csv', csv);
  await page.screenshot({ path: 'results/visor-svs-google-cloud.png', fullPage: true });
});
