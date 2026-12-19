import { test, expect } from '@playwright/test';
import { clickControl } from './navigation-helpers.js';

test.use({ timezoneId: 'UTC' });

const folder = '11111111-1111-1111-1111-111111111111';
const other = '22222222-2222-2222-2222-222222222222';
const nested = '33333333-3333-3333-3333-333333333333';
const items = [
  { id: 'C1', title: 'Corte 1 — muestra de revisión con nombre largo de archivo original.svs', sizeBytes: 303_100_000, uploadedAt: '2026-11-05T14:25:00Z' },
  { id: 'C2', title: 'Corte 2.svs', sizeBytes: 186_500_000, uploadedAt: '2026-11-05T15:25:00Z' },
  { id: 'C10', title: 'Corte 10.svs', sizeBytes: 1_010_000_000, uploadedAt: '2026-11-04T12:00:00Z' },
  { id: 'NA', title: 'Sin metadatos.svs' },
].map(item => ({ ...item, mode: 'gcs', folderIds: item.id === 'C1' ? [folder, other] : [folder] }));

test.beforeEach(async ({ page }) => {
  await page.route('**/api/cases', route => route.fulfill({ json: {
    catalogEnabled: true, cloudConfigured: false,
    folders: [{ id: folder, name: 'Estudios de noviembre', parentId: null, createdAt: '2026-11-01T12:00:00Z' }, { id: other, name: 'Archivo', parentId: null }, { id: nested, name: 'Subcarpeta', parentId: folder }],
    cases: [...items, { id: 'OUTSIDE', title: 'Lámina de otra carpeta', mode: 'gcs', folderIds: [other], sizeBytes: 5_000_000_000 }, { id: 'NESTED', title: 'Lámina interna', mode: 'gcs', folderIds: [nested], sizeBytes: 50_000_000 }],
  } }));
  await page.route('**/api/cases/*/access', route => route.fulfill({ json: {
    url: '/demo/slide.tif', images: [], generation: '1', sourceId: 'cloud-fixture', slideId: route.request().url().split('/').at(-2),
  } }));
});
const ids = page => page.locator('.case-button').evaluateAll(nodes => nodes.map(node => node.dataset.id));

test('Columnas de nombre, fecha y tamaño ordenan dentro de la carpeta y conservan el orden al recargar y abrir el visor', async ({ page }) => {
  await page.goto(`/?folder=${folder}`);
  await expect(page.locator('.case-button')).toHaveCount(4);
  expect(await ids(page)).toEqual(['C1', 'C2', 'C10', 'NA']);
  const row = page.locator('.catalog-row[data-id="C1"]');
  await expect(row.locator('.catalog-size')).toHaveText('303,1 MB');
  await expect(row.locator('.case-button')).toHaveAttribute('title', items[0].title);
  await expect(page.locator('.catalog-row[data-id="C2"] .catalog-date')).toHaveAttribute('title', /15:25.*UTC/);
  await expect(page.locator('.catalog-row[data-id="NA"] .catalog-date')).toHaveText('—');
  await expect(page.locator('.catalog-row[data-id="NA"] .catalog-size')).toHaveText('—');
  await page.locator('[data-sort="name"]').click();
  expect(await ids(page)).toEqual(['NA', 'C10', 'C2', 'C1']);
  await expect(page.locator('#column-name')).toHaveAttribute('aria-sort', 'descending');
  await page.locator('[data-sort="date"]').click();
  expect(await ids(page)).toEqual(['C2', 'C1', 'C10', 'NA']);
  await page.locator('[data-sort="date"]').click();
  expect(await ids(page)).toEqual(['C10', 'C1', 'C2', 'NA']);
  await page.locator('[data-sort="size"]').click();
  expect(await ids(page)).toEqual(['C10', 'C1', 'C2', 'NA']);
  await page.locator('[data-sort="size"]').click();
  expect(await ids(page)).toEqual(['C2', 'C1', 'C10', 'NA']);
  await expect(page.locator('#column-size')).toHaveAttribute('aria-sort', 'ascending');
  await page.reload();
  await expect(page.locator('#catalog-sort')).toHaveValue('size-asc');
  expect(await ids(page)).toEqual(['C2', 'C1', 'C10', 'NA']);
  await page.getByLabel('Buscar en todas las carpetas', { exact: true }).fill('Corte 1');
  expect(await ids(page)).toEqual(['C1', 'C10']);
  await page.getByLabel('Buscar en todas las carpetas', { exact: true }).fill('');
  await page.screenshot({ path: 'results/catalogo-nube-lista.png', fullPage: true });
  await page.locator('#folder-open-all').click();
  await expect(page.locator('#slide-title')).toHaveText('Corte 2.svs');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await page.locator('#viewer-next').click();
  await expect(page.locator('#slide-title')).toHaveText(items[0].title);
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
});

test('Busca en todas las carpetas desde cualquier ubicación, sin duplicar láminas, y conserva la búsqueda al volver del visor', async ({ page }) => {
  await page.goto(`/?folder=${folder}`);
  const search = page.getByLabel('Buscar en todas las carpetas', { exact: true });
  await search.fill('LAMINA');
  await expect(page.locator('#catalog-heading')).toHaveText('Resultados de búsqueda');
  await expect(page.locator('.case-button')).toHaveCount(2);
  expect(await ids(page)).toEqual(['OUTSIDE', 'NESTED']);
  await expect(page.locator('.catalog-row[data-id="OUTSIDE"] .catalog-locations')).toHaveText('Láminas / Archivo');
  await expect(page.locator('.catalog-row[data-id="NESTED"] .catalog-locations')).toHaveText('Láminas / Estudios de noviembre / Subcarpeta');
  await expect(page.locator('#folder-open-all')).toBeHidden();
  await search.fill('Corte 1');
  await expect(page.locator('.case-button')).toHaveCount(2);
  await expect(page.locator('.catalog-row[data-id="C1"] .catalog-location')).toHaveCount(2);
  await page.reload();
  await expect(search).toHaveValue('Corte 1');
  await expect(page.locator('.case-button')).toHaveCount(2);
  await page.locator('.case-button[data-id="C1"]').click();
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await page.locator('#viewer-back-catalog').click();
  await expect(search).toHaveValue('Corte 1');
  await expect(page.locator('.case-button')).toHaveCount(2);
  await page.screenshot({ path: 'results/catalogo-busqueda-global.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'results/catalogo-busqueda-global-movil.png', fullPage: true });
  await page.locator('.catalog-row[data-id="C1"] .catalog-location').filter({ hasText: /^Láminas \/ Archivo$/ }).click();
  await expect(page.locator('#catalog-heading')).toHaveText('Archivo');
  await expect(search).toBeEmpty();
  await expect(page.locator('.case-button')).toHaveCount(2);
  await search.fill('ninguna coincidencia');
  await expect(page.locator('#catalog-empty')).toHaveText('No hay coincidencias en el catálogo.');
  await search.fill('');
  await expect(page.locator('#catalog-heading')).toHaveText('Archivo');
  await expect(page.locator('.case-button')).toHaveCount(2);
});

test('Encuentra carpetas lejanas y las abre; la búsqueda independiente incluye descendientes y conserva su alcance', async ({ page }) => {
  await page.goto(`/?folder=${other}&q=subcarpeta`);
  await expect(page.locator('.folder-row')).toHaveCount(1);
  await expect(page.locator('.folder-row .catalog-location')).toHaveText('Láminas / Estudios de noviembre');
  await page.locator('.folder-button').click();
  await expect(page.locator('#catalog-heading')).toHaveText('Subcarpeta');
  await expect(page.locator('#catalog-search')).toBeEmpty();
  await page.goto(`/folders/${folder}?q=lamina`);
  await expect(page.locator('.case-button')).toHaveCount(1);
  expect(await ids(page)).toEqual(['NESTED']);
  await expect(page.locator('.catalog-locations')).toHaveText('Estudios de noviembre / Subcarpeta');
  await page.locator('#catalog-search').fill('Corte 1');
  await expect(page.locator('.catalog-row[data-id="C1"] .catalog-location')).toHaveCount(1);
  await expect(page.locator('.catalog-locations').first()).not.toContainText('Archivo');
});

test('Menú de tres puntos se cierra con Escape y al cambiar de fila; lista y tarjetas funcionan en móvil', async ({ page }) => {
  await page.goto(`/?folder=${folder}`);
  const first = page.locator('.catalog-row[data-id="C1"]'), second = page.locator('.catalog-row[data-id="C2"]');
  await first.locator('summary').click();
  await expect(first.getByRole('button', { name: 'Renombrar', exact: true })).toBeVisible();
  await second.locator('summary').click();
  await expect(first.locator('details')).not.toHaveAttribute('open', '');
  await page.keyboard.press('Escape');
  await expect(second.locator('summary')).toBeFocused();
  await expect(second.locator('details')).not.toHaveAttribute('open', '');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const name = await first.locator('.catalog-name').boundingBox(), date = await first.locator('.catalog-date').boundingBox();
  expect(name.x + name.width).toBeLessThanOrEqual(date.x);
  await first.locator('summary').click();
  await expect(first.getByRole('button', { name: 'Mover', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: 'results/catalogo-nube-movil.png', fullPage: true });
  await clickControl(page, '#catalog-view');
  await expect(page.locator('#catalog-panel')).toHaveClass(/catalog-tiles/);
  await expect(first.locator('.catalog-size')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'results/catalogo-nube-tarjetas.png', fullPage: true });
});

test('Abrir una lámina carga toda su carpeta y comienza en la lámina elegida', async ({ page }) => {
  await page.goto(`/?folder=${folder}`);
  await page.locator('.case-button[data-id="C2"]').click();
  await expect(page).toHaveURL(new RegExp(`folder=${folder}`));
  await expect(page.locator('#slide-title')).toHaveText('Corte 2.svs');
  await expect(page.locator('#viewer-queue-count')).toHaveText('2 / 4');
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await page.locator('#viewer-next').click();
  await expect(page.locator('#slide-title')).toHaveText('Corte 10.svs');
  // En una búsqueda global, la lámina se abre en la carpeta donde está guardada.
  await page.goto(`/?folder=${folder}`);
  await page.getByLabel('Buscar en todas las carpetas', { exact: true }).fill('otra carpeta');
  await page.locator('.case-button[data-id="OUTSIDE"]').click();
  await expect(page).toHaveURL(new RegExp(`folder=${other}`));
  await expect(page.locator('#viewer-queue-count')).toHaveText('2 / 2');
});
