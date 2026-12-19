import { test, expect } from '@playwright/test';
import { createDemoTiff } from '../../server/demo.js';

async function mockUploads(page, { transfer } = {}) {
  const records = [], cases = [];
  await page.route('**/api/cases', route => route.fulfill({ json: { cases, cloudConfigured: true, uploadsEnabled: true, maxUploadBytes: 50 * 1024 ** 3 } }));
  await page.route('**/api/uploads**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/uploads') {
      const body = route.request().postDataJSON();
      const id = `d96cb93a-ea0b-414b-ab2a-${String(records.length + 1).padStart(12, '0')}`;
      const record = { ...body, id, uri: `https://storage.googleapis.com/upload/mock/${id}`, origin: url.origin, receivedBytes: 0 };
      records.push(record); return route.fulfill({ status: 201, json: record });
    }
    const record = records.find(item => url.pathname.includes(item.id));
    if (url.pathname.endsWith('/status')) return route.fulfill({ json: { receivedBytes: record.receivedBytes, complete: record.receivedBytes === record.sizeBytes } });
    if (url.pathname.endsWith('/complete')) {
      const item = { id: `SVS-${record.id}`, title: record.title, mode: 'gcs', sizeBytes: record.sizeBytes, folderId: record.folderId };
      if (!cases.some(entry => entry.id === item.id)) cases.push(item);
      return route.fulfill({ json: { case: item } });
    }
    return route.fulfill({ json: record });
  });
  await page.route('https://storage.googleapis.com/upload/mock/**', async route => {
    const record = records.find(item => item.uri === route.request().url());
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(route.request().headers()['content-range']);
    const start = Number(match[1]), end = Number(match[2]);
    expect(start).toBe(record.receivedBytes);
    expect(Number(match[3])).toBe(record.sizeBytes);
    if (transfer && await transfer({ route, record, start, end })) return;
    record.receivedBytes = end + 1;
    await route.fulfill({ status: record.receivedBytes === record.sizeBytes ? 200 : 308, headers: { Range: `bytes=0-${record.receivedBytes - 1}` }, body: '' });
  });
  return { records, cases };
}

test('Carga automática por bloques, pausa y reanuda tras recargar sin duplicar el registro', async ({ page }) => {
  const bytes = Buffer.alloc(17 * 1024 * 1024); createDemoTiff().copy(bytes);
  let hold = true, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const { records } = await mockUploads(page, { transfer: async ({ route, start, end }) => {
    expect(route.request().postDataBuffer().equals(bytes.subarray(start, end + 1))).toBe(true);
    if (hold && start > 0) { await waiting; await route.abort().catch(() => {}); return true; }
  } });
  await page.goto('/upload');
  const secondBlock = page.waitForRequest(request => request.headers()['content-range']?.startsWith('bytes 8388608-'));
  await page.locator('#cloud-file').setInputFiles({ name: 'prueba.svs', mimeType: 'image/tiff', buffer: bytes });
  await secondBlock;
  expect(records[0].receivedBytes).toBe(8 * 1024 * 1024);
  await page.getByRole('button', { name: 'Pausar', exact: true }).click();
  await expect(page.locator('.upload-file-status')).toContainText('Carga pausada');
  hold = false; release();
  await page.reload();
  await expect(page.locator('.upload-file-status')).toContainText('Selecciona el mismo archivo');
  await page.locator('#cloud-file').setInputFiles({ name: 'prueba.svs', mimeType: 'image/tiff', buffer: bytes });
  await expect(page.locator('.upload-file-status')).toContainText('Ya está disponible');
  expect(records).toHaveLength(1);
  expect(records[0].receivedBytes).toBe(bytes.length);
  expect(records[0].folderId).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('wsi-pending-uploads-v2'))).toBeNull();
});

test('Una cola de varios archivos continúa después de un archivo inválido y guarda todo en la raíz', async ({ page }) => {
  const { records, cases } = await mockUploads(page);
  await page.goto('/upload');
  const bytes = createDemoTiff();
  await page.locator('#cloud-file').setInputFiles([
    { name: 'primera.svs', mimeType: 'image/tiff', buffer: bytes },
    { name: 'falso.svs', mimeType: 'image/tiff', buffer: Buffer.alloc(100) },
    { name: 'segunda.svs', mimeType: 'image/tiff', buffer: bytes },
  ]);
  await expect(page.locator('#upload-count')).toHaveText('2 de 3 completadas');
  await expect(page.locator('[data-state=invalid]')).toContainText('cabecera TIFF/SVS válida');
  expect(records.map(item => item.fileName)).toEqual(['primera.svs', 'segunda.svs']);
  expect(records.every(item => item.folderId === null)).toBe(true);
  expect(cases).toHaveLength(2);
  await page.screenshot({ path: 'results/cargador-cola.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'results/cargador-cola-movil.png', fullPage: true });
});

test('Permite cancelar la carga activa y sigue con la siguiente', async ({ page }) => {
  let hold = true, release, entered;
  const waiting = new Promise(resolve => { release = resolve; });
  const held = new Promise(resolve => { entered = resolve; });
  const { records, cases } = await mockUploads(page, { transfer: async ({ route }) => {
    if (hold) { entered(); await waiting; await route.abort().catch(() => {}); return true; }
  } });
  await page.goto('/upload');
  await page.locator('#cloud-file').setInputFiles(['cancelar', 'siguiente'].map(name => ({ name: `${name}.svs`, mimeType: 'image/tiff', buffer: createDemoTiff() })));
  await held; hold = false;
  await page.locator('.upload-file').first().getByRole('button', { name: 'Cancelar', exact: true }).click(); release();
  await expect(page.locator('[data-state=cancelled]')).toContainText('Carga cancelada');
  await expect(page.locator('[data-state=done]')).toContainText('siguiente.svs');
  expect(records).toHaveLength(2); expect(cases.map(item => item.title)).toEqual(['siguiente']);
});

test('Arrastrar archivos agrega láminas a la cola y la pantalla mantiene el estilo del portal', async ({ page }) => {
  await mockUploads(page);
  await page.goto('/upload');
  await expect(page.getByRole('button', { name: 'Elegir archivos' })).toBeEnabled();
  await expect(page.locator('#upload-panel')).toBeVisible();
  await page.screenshot({ path: 'results/cargador-laminas.png', fullPage: true });
  const dataTransfer = await page.evaluateHandle(bytes => {
    const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(bytes)], 'arrastrada.svs', { type: 'image/tiff' })); return transfer;
  }, [...createDemoTiff()]);
  await page.locator('#upload-dropzone').dispatchEvent('drop', { dataTransfer });
  await expect(page.locator('[data-state=done]')).toContainText('arrastrada.svs');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('La pantalla informa cuando las cargas no están habilitadas', async ({ page }) => {
  await page.route('**/api/cases', route => route.fulfill({ json: { cases: [], uploadsEnabled: false, maxUploadBytes: 50 * 1024 ** 3 } }));
  await page.goto('/upload');
  await expect(page.locator('#upload-status')).toContainText('no está habilitada');
  await expect(page.getByRole('button', { name: 'Elegir archivos' })).toBeDisabled();
});

test('Reintentar pendientes recupera un error sin crear una segunda sesión', async ({ page }) => {
  const { records } = await mockUploads(page);
  let unavailable = true;
  await page.route('**/api/uploads/*/status', route => unavailable ? route.fulfill({ status: 503, json: { error: 'Conexión temporalmente interrumpida.' } }) : route.fallback());
  await page.goto('/upload');
  await page.locator('#cloud-file').setInputFiles({ name: 'reintento.svs', mimeType: 'image/tiff', buffer: createDemoTiff() });
  await expect(page.locator('[data-state=error]')).toContainText('Conexión temporalmente interrumpida');
  unavailable = false;
  await page.getByRole('button', { name: 'Reintentar pendientes', exact: true }).click();
  await expect(page.locator('[data-state=done]')).toContainText('Ya está disponible');
  expect(records).toHaveLength(1);
});

test('Migra la carga pendiente antigua y conserva su destino original', async ({ page }) => {
  let hold = true, release, entered;
  const held = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  const { records } = await mockUploads(page, { transfer: async ({ route }) => {
    if (hold) { entered(); await waiting; await route.abort().catch(() => {}); return true; }
  } });
  await page.goto('/upload');
  const file = { name: 'archivo-original.svs', mimeType: 'image/tiff', buffer: createDemoTiff() };
  await page.locator('#cloud-file').setInputFiles(file);
  await held;
  await page.getByRole('button', { name: 'Pausar', exact: true }).click();
  await expect(page.locator('.upload-file-status')).toContainText('Carga pausada');
  hold = false; release();
  records[0].folderId = 'd96cb93a-ea0b-414b-ab2a-000000000999';
  await page.evaluate(folderId => {
    const [draft] = JSON.parse(localStorage.getItem('wsi-pending-uploads-v2'));
    delete draft.fileName;
    draft.title = 'Nombre anterior en el portal'; draft.folderId = folderId;
    localStorage.setItem('wsi-pending-upload-v1', JSON.stringify(draft));
    localStorage.removeItem('wsi-pending-uploads-v2');
  }, records[0].folderId);
  await page.reload();
  await expect(page.locator('.upload-file-status')).toContainText('Selecciona el mismo archivo');
  await page.locator('#cloud-file').setInputFiles(file);
  await expect(page.locator('[data-state=done]')).toContainText('carpeta original');
  expect(records).toHaveLength(1);
  expect(await page.evaluate(() => localStorage.getItem('wsi-pending-upload-v1'))).toBeNull();
});

test('Soltar un archivo en una carpeta del catálogo lo carga en esa carpeta sin abrir otra pantalla', async ({ page }) => {
  const bytes = Buffer.alloc(2 * 1024 * 1024); createDemoTiff().copy(bytes);
  const folderId = 'a1b2c3d4-0000-4000-8000-000000000001';
  const { records, cases } = await mockUploads(page);
  await page.route('**/api/cases', route => route.fulfill({ json: { cases, catalogEnabled: true, cloudConfigured: true, uploadsEnabled: true,
    maxUploadBytes: 50 * 1024 ** 3, folders: [{ id: folderId, name: 'Prueba', parentId: null }] } }));
  await page.goto(`/?folder=${folderId}`);
  await expect(page.locator('#catalog-empty')).toContainText('Arrastra aquí');
  const transfer = await page.evaluateHandle(data => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(data)], 'arrastrada.svs', { type: 'image/tiff' }));
    return dt;
  }, [...bytes]);
  await page.locator('#catalog-panel').dispatchEvent('dragenter', { dataTransfer: transfer });
  await expect(page.locator('#catalog-panel')).toHaveClass(/catalog-file-drop/);
  await page.locator('#catalog-panel').dispatchEvent('drop', { dataTransfer: transfer });
  await expect(page.locator('#catalog-panel')).not.toHaveClass(/catalog-file-drop/);
  await expect(page.locator('.catalog-upload-status')).toContainText('Completada');
  expect(records).toHaveLength(1);
  expect(records[0].folderId).toBe(folderId);
  await expect(page.locator('.case-button')).toContainText('arrastrada');
  expect(await page.evaluate(() => localStorage.getItem('wsi-pending-uploads-v2'))).toBeNull();
});
