import { test, expect } from '@playwright/test';

test('El modo de color sigue al equipo y el botón lo alterna y lo recuerda', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const root = page.locator('html'), toggle = page.locator('#theme-toggle');
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await expect(root).not.toHaveAttribute('data-theme');
  await expect(toggle).toHaveAttribute('aria-label', 'Cambiar a modo claro');
  expect(await background()).toBe('rgb(15, 17, 21)');
  await toggle.click();
  await expect(root).toHaveAttribute('data-theme', 'light');
  expect(await background()).toBe('rgb(245, 247, 251)');
  await page.goto('/upload');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('#theme-toggle')).toHaveAttribute('aria-label', 'Cambiar a modo oscuro');
  // Volver al modo del equipo olvida la elección: un cambio del sistema se sigue otra vez.
  await page.locator('#theme-toggle').click();
  await expect(root).not.toHaveAttribute('data-theme');
  expect(await page.evaluate(() => localStorage.getItem('wsi-theme'))).toBeNull();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('#theme-toggle')).toHaveAttribute('aria-label', 'Cambiar a modo oscuro');
  expect(await background()).toBe('rgb(245, 247, 251)');
});

test('El visor de láminas se mantiene oscuro en ambos modos', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/viewer?slide=DEMO');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(0, 0, 0)');
});
