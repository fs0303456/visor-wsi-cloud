import { expect } from '@playwright/test';

// Observa el registro del motor instalado sin exponer APIs de prueba en la aplicación.
export async function observeEngine(page) {
  await page.addInitScript(() => {
    const set = Map.prototype.set;
    Map.prototype.set = function(key, value) {
      if (key instanceof HTMLElement && key.id === 'wsi-viewer' && typeof value?.addHandler === 'function') {
        window.navigationEngine = value;
        Map.prototype.set = set;
      }
      return set.call(this, key, value);
    };
  });
}

export async function settled(page) {
  // Dejar iniciar el ciclo del motor antes de consultar isAnimating; el flag anterior
  // puede seguir en false inmediatamente después de un clic que cambió el destino.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect.poll(() => page.evaluate(() => {
    const engine = window.navigationEngine;
    return Boolean(engine?.world.getItemAt(0)?.getFullyLoaded() && !engine.isAnimating());
  }), { timeout: 15_000 }).toBe(true);
  // El cuadro final se dibuja después de actualizar los springs y el estado de carga.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

export async function geometry(page) {
  await settled(page);
  return page.evaluate(() => {
    const engine = window.navigationEngine, vp = engine.viewport, image = engine.world.getItemAt(0);
    const center = image.viewportToImageCoordinates(vp.getCenter(true));
    return { x: center.x, y: center.y, scale: image.viewportToImageZoom(vp.getZoom(true)),
      angle: ((vp.getRotation(true) % 360) + 360) % 360, flipped: vp.getFlip(),
      width: vp.getContainerSize().x, height: vp.getContainerSize().y };
  });
}

export function expectSameView(actual, expected) {
  expect(Math.hypot(actual.x - expected.x, actual.y - expected.y) * expected.scale).toBeLessThanOrEqual(2);
  expect(Math.abs(actual.scale / expected.scale - 1)).toBeLessThanOrEqual(.001);
  expect(Math.min(Math.abs(actual.angle - expected.angle), 360 - Math.abs(actual.angle - expected.angle))).toBeLessThanOrEqual(.1);
  expect(actual.flipped).toBe(false);
}

// Algunos controles viven en menús o en el panel «⋯». Abre su contenedor si hace falta,
// pulsa el control y vuelve a cerrar el panel para no tapar la imagen en la prueba.
export async function clickControl(page, selector) {
  const target = page.locator(selector);
  // La barra del visor se oculta al quedar el puntero sobre la imagen; moverlo la vuelve a mostrar.
  if (await page.locator('.viewer-header.hidden-bar').count()) { await page.mouse.move(4, 4); await page.mouse.move(8, 8); }
  if (await target.isVisible()) return target.click();
  const container = await target.evaluate(node => node.closest('#viewer-tools') ? 'tools' : node.closest('details')?.id || null);
  if (container === 'tools') {
    if (!await page.locator('#viewer-tools').isVisible()) await page.locator('#tools-toggle').click();
    const closed = target.locator('xpath=ancestor::details[not(@open)]/summary');
    if (await closed.count()) await closed.click();
    await target.click();
    if (await page.locator('#viewer-tools').isVisible()) await page.locator('#tools-toggle').click();
    return;
  }
  if (container) await page.locator(`#${container} > summary`).click();
  await target.click();
}
