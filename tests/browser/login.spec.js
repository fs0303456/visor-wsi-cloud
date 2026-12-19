import { test, expect } from '@playwright/test';
import { userServer } from '../helpers/user-server.js';

let local;
test.afterEach(async () => { await local?.close(); });

test('Acceso web con usuario y contrasena, apertura del visor y cierre de sesion', async ({ page }) => {
  local = await userServer();
  const { admin: credentials, base } = local;
  await page.goto(base + '/');
  await expect(page.getByRole('heading', { name: 'Visor WSI' })).toBeVisible();
  await page.screenshot({ path: 'results/acceso-web.png', fullPage: true });
  await page.getByLabel('Usuario').fill(credentials.username);
  await page.getByLabel('Contraseña').fill('incorrecta');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.locator('#login-error')).not.toBeEmpty();
  await page.getByLabel('Usuario').fill(credentials.username);
  await page.getByLabel('Contraseña').fill(credentials.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: 'Catálogo de láminas', exact: true, level: 1 })).toBeVisible();
  await page.locator('.case-button[data-id="DEMO"]').click();
  await expect(page.locator('#viewer-status')).toContainText('lista para explorar');
  await page.getByRole('link', { name: 'Volver a la carpeta' }).click();
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page.getByRole('heading', { name: 'Visor WSI' })).toBeVisible();
  expect((await page.request.get(base + '/api/cases')).status()).toBe(401);
});
