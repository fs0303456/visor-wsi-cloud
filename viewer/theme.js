// Modo claro u oscuro. Sin elección guardada se sigue el modo del sistema; los colores de las
// hojas usan light-dark(), que resuelve según color-scheme (ver style.css).
// El atributo data-theme se aplica antes de pintar con el script en línea del <head> de cada página.
export const THEME_KEY = 'wsi-theme';
const system = matchMedia('(prefers-color-scheme: dark)');
const root = document.documentElement;

function stored() {
  try { const value = localStorage.getItem(THEME_KEY); return value === 'light' || value === 'dark' ? value : null; } catch { return null; }
}
export const currentTheme = () => stored() ?? (system.matches ? 'dark' : 'light');

function apply() {
  const choice = stored();
  if (choice) root.dataset.theme = choice; else delete root.dataset.theme;
}

export function setupThemeToggle(button) {
  const paint = () => {
    const dark = currentTheme() === 'dark';
    button.textContent = dark ? '☀' : '☾';
    button.setAttribute('aria-label', dark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro');
    button.title = `${dark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}${stored() ? '' : ' · ahora sigue el modo del equipo'}`;
  };
  button.addEventListener('click', () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    // Si la elección coincide con el sistema, se olvida y se vuelve a seguir al equipo.
    try {
      if (next === (system.matches ? 'dark' : 'light')) localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {}
    apply(); paint();
  });
  system.addEventListener('change', paint);
  addEventListener('storage', event => { if (event.key === THEME_KEY || event.key === null) { apply(); paint(); } });
  apply(); paint();
}
