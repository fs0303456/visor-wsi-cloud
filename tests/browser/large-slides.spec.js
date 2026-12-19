import { test, expect } from '@playwright/test';
import { writeFile, stat } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { execFileSync } from 'node:child_process';
import { observeEngine, geometry, settled } from './navigation-helpers.js';

// Solo se ejercitan ficheros elegidos explícitamente. El informe omite nombres, rutas e imágenes.
const files = process.env.WSI_AUDIT_FILES?.split(delimiter).filter(Boolean) || [];
test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

async function memory(page, client, browserClient) {
  const { usedSize, backingStorageSize } = await client.send('Runtime.getHeapUsage');
  const sample = { jsMiB: Math.round(usedSize / 1048576), buffersMiB: Math.round(backingStorageSize / 1048576),
    workers: page.workers().length };
  if (process.platform === 'win32') {
    const { processInfo } = await browserClient.send('SystemInfo.getProcessInfo');
    const ids = processInfo.map(p => Number(p.id)).filter(id => id > 0);
    const bytes = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      '(Get-Process -Id ' + ids.join(',') + ' -ErrorAction SilentlyContinue | Measure-Object PrivateMemorySize64 -Sum).Sum.ToString("0")']);
    sample.chromePrivateMiB = Math.round(Number(bytes) / 1048576);
  }
  return sample;
}

async function gesture(client, start, end) {
  const send = (type, touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
  await send('touchStart', start);
  for (let step = 1; step <= 10; step++) {
    await send('touchMove', start.map(({ x, y, id }, i) => ({
      id, x: x + (end[i].x - x) * step / 10, y: y + (end[i].y - y) * step / 10
    })));
  }
  await send('touchEnd', []);
}

test('SVS locales grandes · apertura, tacto, cambios repetidos y memoria', async ({ page, browser }) => {
  test.skip(files.length < 2, 'Indica al menos dos rutas en WSI_AUDIT_FILES.');
  test.setTimeout(360_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.name));
  page.on('crash', () => errors.push('crash'));
  await page.route('**/*', route => {
    const req = route.request();
    if (req.method() === 'GET' && new URL(req.url()).hostname === 'localhost') return route.continue();
    errors.push('unexpected request');
    return route.abort();
  });
  const client = await page.context().newCDPSession(page);
  const browserClient = await browser.newBrowserCDPSession();
  await observeEngine(page);
  await page.goto('/viewer?local=1');
  const report = { browser: browser.version(), viewport: page.viewportSize(), samples: [],
    start: await memory(page, client, browserClient) };
  await page.locator('#local-file').setInputFiles(files);
  for (let i = 0; i < files.length * 2; i++) {
    const index = i % files.length;
    if (i) await page.locator('#viewer-slide-select').selectOption({ index });
    await expect(page.locator('#viewer-status')).toContainText('lista para explorar', { timeout: 30000 });
    await settled(page);
    const size = await page.locator('#viewer-slide-select').evaluate((el, sizes) =>
      sizes.find(s => s.name === el.selectedOptions[0].textContent)?.bytes,
      await Promise.all(files.map(async path => ({ name: path.split(/[\\/]/).at(-1), bytes: (await stat(path)).size }))));
    const sample = { index, size, first: await page.locator('#first-render').textContent(),
      field: await page.locator('#visible-field').textContent(), calibrated: await page.locator('#scale').isVisible() };
    await page.locator('#wsi-viewer .openseadragon-canvas').focus();
    await page.keyboard.press('0');
    const initial = await geometry(page);
    await gesture(client, [{x:460,y:400,id:1},{x:564,y:400,id:2}], [{x:380,y:400},{x:644,y:400}]);
    const zoomed = await geometry(page);
    expect(zoomed.scale).toBeGreaterThan(initial.scale * 1.2);
    await gesture(client, [{x:500,y:400,id:1}], [{x:600,y:480}]);
    const moved = await geometry(page);
    expect(Math.hypot(moved.x - zoomed.x, moved.y - zoomed.y) * moved.scale).toBeGreaterThan(20);
    await page.locator('#wsi-viewer .openseadragon-canvas').focus();
    await page.keyboard.press('4');
    await settled(page);
    if (sample.calibrated) {
      await page.keyboard.press('m');
      await page.touchscreen.tap(462, 400);
      await page.touchscreen.tap(562, 400);
      await expect(page.locator('#ruler-distance')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('#ruler-message')).toBeHidden();
    }
    expect((await geometry(page)).scale).toBeGreaterThan(zoomed.scale);
    await expect(page.locator('#error')).toBeHidden();
    expect(errors).toEqual([]);
    report.samples.push({ ...sample, ...await memory(page, client, browserClient) });
    await writeFile('results/large-slides.json', JSON.stringify(report, null, 2));
  }
});
