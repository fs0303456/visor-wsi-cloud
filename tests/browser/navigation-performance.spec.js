import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { observeEngine, settled } from './navigation-helpers.js';

test('Mide respuesta del primer cuadro con tiles disponibles y mapa visible/oculto', async ({ page }) => {
  await observeEngine(page);
  await page.goto('/viewer?slide=DEMO');
  await settled(page);
  const scenarios = [];
  const beforeImplementation = process.env.WSI_NAV_BASELINE === '1';
  for (const mapVisible of (beforeImplementation ? [false] : [true, false])) {
    await page.mouse.move(500, 400);
    if (!beforeImplementation && !mapVisible) {
      await page.locator('#tools-toggle').click(); await page.locator('#map-toggle').click();
    }
    // Mantener visible la barra durante la medición, como al usar sus botones.
    await page.locator('#zoom-in').hover();
    const samples = await page.evaluate(async () => {
      const engine = window.navigationEngine, samples = { in: [], out: [] };
      for (let index = 0; index < 20; index++) {
        for (const [kind, id] of [['in', 'zoom-in'], ['out', 'zoom-out']]) {
          const start = performance.now();
          const firstFrame = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
              engine.removeHandler('tile-drawn', handler);
              reject(new Error(`Sin dibujo tras ${id}, muestra ${index}: botón deshabilitado=${document.getElementById(id).disabled}`));
            }, 2000);
            const handler = () => { clearTimeout(timeout); engine.removeHandler('tile-drawn', handler); resolve(performance.now() - start); };
            engine.addHandler('tile-drawn', handler);
          });
          document.getElementById(id).click();
          samples[kind].push(await firstFrame);
          await new Promise(resolve => {
            const check = () => engine.isAnimating() ? requestAnimationFrame(check) : resolve();
            requestAnimationFrame(check);
          });
        }
      }
      return samples;
    });
    const p95 = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
    scenarios.push({ mapVisible, samples, p95InMs: p95(samples.in), p95OutMs: p95(samples.out) });
  }
  const report = { date: new Date().toISOString(), synthetic: true, cache: 'tiles already available',
    viewport: page.viewportSize(), browser: await page.context().browser().version(), scenarios };
  await writeFile(`results/navigation-${beforeImplementation ? 'baseline' : 'performance'}.json`, JSON.stringify(report, null, 2));
  if (!beforeImplementation) for (const scenario of scenarios) {
    expect(scenario.p95InMs).toBeLessThanOrEqual(100);
    expect(scenario.p95OutMs).toBeLessThanOrEqual(100);
  }
});
