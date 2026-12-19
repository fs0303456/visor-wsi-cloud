import './style.css';
import './catalog.css';
import { setupCatalog } from './catalog.js';
import { loginUrl } from './session.js';
import { setupThemeToggle } from './theme.js';
import { setupUsers } from './users.js';

const $ = id => document.getElementById(id);
setupThemeToggle($('theme-toggle'));
$('app-version').textContent = `v${__APP_VERSION__}`;
function showError(error) { $('error').hidden = false; $('error').textContent = error.message; }
// folderId: undefined abre solo la lámina; null o un id abre la carpeta completa en esa lámina.
function openViewer(item, folder = false, folderId) {
  const query = new URLSearchParams({ from: location.pathname + location.search });
  const withFolder = folder || folderId !== undefined;
  if (withFolder) {
    query.set('folder', (folder ? catalogView.current : folderId) || 'root');
    query.set('sort', $('catalog-sort').value);
  }
  if (item) query.set('slide', item.id);
  const key = new URLSearchParams(location.search).get('key');
  if (key) query.set('key', key);
  location.assign(`/viewer?${query}`);
}
async function refreshCatalog() {
  const response = await fetch('/api/cases');
  if (response.status === 401) { location.replace(loginUrl()); throw new Error('Inicia sesión para continuar.'); }
  if (!response.ok) throw new Error('No se pudo leer el catálogo.');
  const data = await response.json();
  catalogView.update(data);
  return data;
}
const catalogView = setupCatalog({
  openCase: (item, folderId) => openViewer(item, false, folderId),
  openFolder: () => openViewer(null, true),
  refresh: refreshCatalog,
  onNavigate() {
    $('open-local').href = `/viewer?${new URLSearchParams({ local: '1', from: location.pathname + location.search })}`;
  },
});
window.addEventListener('focus', () => refreshCatalog().catch(showError));
$('logout').addEventListener('click', async () => {
  const response = await fetch('/auth/logout', { method: 'POST' });
  if (response.ok) location.replace(loginUrl());
});
fetch('/auth/status').then(response => response.ok ? response.json() : null).then(status => {
  if (status?.enabled && !status.shared) $('logout').hidden = false;
  if (status?.role === 'admin') setupUsers(status.username);
}).catch(() => {});
try {
  await refreshCatalog();
  $('open-local').href = `/viewer?${new URLSearchParams({ local: '1', from: location.pathname + location.search })}`;
} catch (error) { showError(error); }
