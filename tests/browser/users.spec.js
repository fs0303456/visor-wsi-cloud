import { test, expect } from '@playwright/test';
import { userServer } from '../helpers/user-server.js';

test('La cuenta inicial gestiona accesos en móvil y un lector pasa a editor', async ({ page, browser }) => {
  const server = await userServer();
  const other = await browser.newPage();
  const password = '004781';
  const login = async (tab, username, password) => {
    await tab.goto(server.base);
    await expect(tab.getByRole('heading', { name: 'Visor WSI' })).toBeVisible();
    await tab.locator('#username').fill(username);
    await tab.locator('#password').fill(password);
    await tab.locator('#submit').click();
    await expect(tab.locator('#logout')).toBeVisible();
  };
  try {
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, server.admin.username, server.admin.password);
    expect(await page.locator('h1').evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    await page.getByRole('button', { name: 'Usuarios' }).click();
    await page.locator('#user-new').click();
    await page.locator('#user-name').fill('Invitado.01');
    await expect(page.locator('#user-role')).toHaveValue('reader');
    await page.locator('#user-password').fill(password);
    await page.locator('#user-repeat').fill(password + 'x');
    await page.locator('#user-save').click();
    await expect(page.locator('#users-error')).toContainText('no coinciden');
    await page.locator('#user-repeat').fill(password);
    await page.locator('#user-save').click();
    const edit = page.getByRole('button', { name: 'Editar invitado.01' });
    await expect(edit).toBeVisible();
    expect(await page.locator('#users-dialog').evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    await login(other, 'invitado.01', password);
    await expect(other.locator('#shared-badge')).toHaveText('Solo lectura');
    await expect(other.locator('#shared-badge')).toBeVisible();
    await expect(other.locator('#manage-users')).toBeHidden();
    await expect(other.locator('#new-menu')).toBeHidden();
    await edit.click();
    await expect(page.locator('#user-password')).toHaveValue('');
    await page.locator('#user-role').selectOption('editor');
    const changed = '030512';
    await page.locator('#user-password').fill(changed);
    await page.locator('#user-repeat').fill(changed);
    await page.locator('#user-save').click();
    await expect(page.locator('#users-list')).toContainText('Edición');
    await login(other, 'invitado.01', changed);
    await expect(other.locator('#new-menu')).toBeVisible();
    await expect(other.locator('#manage-users')).toBeHidden();
    await edit.click();
    await page.locator('#user-enabled').uncheck();
    await page.locator('#user-save').click();
    await expect(page.locator('#users-list')).toContainText('Suspendido');
    await other.reload();
    await expect(other.locator('#username')).toBeVisible();
    await edit.click();
    page.once('dialog', d => d.accept());
    await page.locator('#user-remove').click();
    await expect(page.locator('#users-list')).toContainText('Todavía no hay');
  } finally {
    await other.close();
    await server.close();
  }
});
