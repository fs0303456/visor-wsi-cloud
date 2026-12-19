import './users.css';
import { loginUrl } from './session.js';

const $ = id => document.getElementById(id);
const roles = { reader: 'Solo lectura', editor: 'Edición' };

export function setupUsers(admin) {
  const dialog = $('users-dialog'), form = $('user-form'), list = $('users-list');
  const name = $('user-name'), role = $('user-role'), enabled = $('user-enabled');
  const password = $('user-password'), repeat = $('user-repeat');
  const error = $('users-error'), status = $('users-status');
  let editing, revision, busy = false;
  $('admin-name').textContent = admin;
  $('manage-users').hidden = false;

  async function request(method, body) {
    const response = await fetch('/api/users', { method, ...(body ? {
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {}) });
    if (response.status === 401) location.replace(loginUrl());
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'No se pudo gestionar la cuenta.');
    return data;
  }

  function overview() {
    form.reset();
    form.hidden = true;
    $('users-overview').hidden = false;
    $('users-title').textContent = 'Usuarios';
    status.textContent = error.textContent = '';
    editing = null;
  }
  function describeRole() {
    $('role-note').textContent = role.value === 'reader'
      ? 'Puede ver las láminas y guardar copias en su equipo.'
      : 'También puede subir y organizar láminas, guardar fotos y mover elementos a la papelera o restaurarlos.';
  }
  function edit(user) {
    editing = user;
    $('users-title').textContent = user ? 'Editar usuario' : 'Nuevo usuario';
    status.textContent = error.textContent = '';
    $('users-overview').hidden = true;
    form.hidden = false;
    name.readOnly = Boolean(user);
    name.value = user?.username ?? '';
    role.value = user?.role ?? 'reader';
    enabled.checked = user?.enabled ?? true;
    $('user-remove').hidden = $('user-state').hidden = !user;
    password.required = repeat.required = !user;
    $('password-note').textContent = user
      ? 'Mínimo 6 caracteres. Puedes usar solo números. Deja ambos campos vacíos para conservar la contraseña. Al guardar se cierran las sesiones de esta cuenta.'
      : 'Mínimo 6 caracteres. Puedes usar solo números. La contraseña no se podrá consultar después.';
    describeRole();
    (user ? role : name).focus();
  }
  async function refresh() {
    list.replaceChildren();
    const data = await request('GET');
    revision = data.revision;
    for (const user of data.users) {
      const row = document.createElement('div'), label = document.createElement('strong');
      const info = document.createElement('span'), button = document.createElement('button');
      row.className = 'user-row';
      label.textContent = user.username;
      info.textContent = roles[user.role] + (user.enabled ? '' : ' · Suspendido');
      button.className = 'button button-secondary';
      button.textContent = 'Editar';
      button.setAttribute('aria-label', 'Editar ' + user.username);
      button.onclick = () => edit(user);
      row.append(label, info, button);
      list.append(row);
    }
    if (!data.users.length) list.textContent = 'Todavía no hay usuarios adicionales.';
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    error.textContent = '';
    const buttons = dialog.querySelectorAll('button');
    buttons.forEach(button => { button.disabled = true; });
    try { await action(); }
    catch (e) { error.textContent = e.message; }
    finally {
      busy = false;
      buttons.forEach(button => { button.disabled = false; });
    }
  }
  async function save(method, body, message) {
    await run(async () => {
      await request(method, { ...body, revision });
      overview();
      status.textContent = message;
      await refresh();
    });
  }
  $('manage-users').onclick = () => {
    overview();
    dialog.showModal();
    run(refresh);
  };
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  dialog.onclose = overview;
  $('users-close').onclick = () => dialog.close();
  $('user-new').onclick = () => edit(null);
  $('user-cancel').onclick = overview;
  role.onchange = describeRole;
  $('user-remove').onclick = () => {
    if (!editing || !confirm('¿Eliminar la cuenta de ' + editing.username + '? Perderá el acceso. Sus láminas y fotografías se conservarán.')) return;
    save('DELETE', { username: editing.username }, 'Cuenta eliminada.');
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (password.value !== repeat.value) {
      error.textContent = 'Las contraseñas no coinciden.';
      repeat.focus();
      return;
    }
    const body = { username: name.value, role: role.value, enabled: enabled.checked };
    if (password.value) body.password = password.value;
    save(editing ? 'PATCH' : 'POST', body, editing ? 'Cambios guardados.' : 'Usuario creado.');
  };
}
