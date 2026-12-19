import { test } from 'node:test';
import assert from 'node:assert/strict';
import { userServer } from './helpers/user-server.js';
import { createUserService } from '../server/users.js';

const member = { username: 'Lectura.01', password: 'contraseña de prueba 001' };
async function fixture(t) {
  const server = await userServer();
  t.after(server.close);
  const { base, admin } = server;
  function call(cookie, path, method = 'GET', data, origin = base) {
    return fetch(base + path, { method, headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify(data) });
  }
  async function login({ username, password }, code = 200) {
    const result = await call('', '/auth/session', 'POST', { username, password });
    assert.equal(result.status, code);
    return result.headers.get('set-cookie')?.split(';')[0];
  }
  const owner = await login(admin);
  const manage = (method, data, origin) => call(owner, '/api/users', method, data, origin);
  const list = async () => (await manage('GET')).json();
  return { ...server, call, login, owner, manage, list };
}

test('Solo el administrador inicial puede crear cuentas. No se exponen contraseñas ni verificadores', async t => {
  const { manage, admin, call, list, catalog, objects, login } = await fixture(t);
  const folder = await catalog.create({ name: 'Clases' });
  const { shareKey } = await catalog.shareFolder(folder.id);
  assert.equal((await call('', '/api/users')).status, 401);
  assert.equal((await call('wsi-share=' + shareKey, '/api/users')).status, 403);
  assert.equal((await manage('POST', member, 'https://other.example')).status, 403);
  assert.equal((await manage('POST', member, '')).status, 403);
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    assert.equal((await manage(method, { ...member, username: admin.username.toUpperCase() })).status, 403);
  }
  assert.equal((await manage('POST', { ...member, password: 'corta' })).status, 400);
  assert.equal((await manage('POST', { ...member, role: 'admin' })).status, 400);
  assert.equal((await manage('POST', member)).status, 201);
  const username = member.username.toLowerCase();
  assert.equal((await manage('POST', { ...member, username })).status, 409);
  const saved = await list();
  assert.deepEqual(saved.users, [{ username, role: 'reader', enabled: true }]);
  assert.deepEqual(await createUserService(objects, admin.username).list(), saved);
  const raw = objects.records.get('metadata/portal/users.json').data.users[0];
  assert.ok(raw.hash && raw.salt && !raw.password && !raw.sessionKey);
  await login({ username: 'desconocido', password: admin.password }, 401);
  await login({ username, password: admin.password }, 401);
});

test('Se admite un PIN de seis dígitos y se conservan los ceros iniciales', async t => {
  const { manage, login, list } = await fixture(t);
  const user = { username: 'lector', password: '001234' };
  assert.equal((await manage('POST', { ...user, password: '01234' })).status, 400);
  assert.equal((await manage('POST', user)).status, 201);
  await login(user);
  await login({ ...user, password: '1234' }, 401);
  const edit = { username: user.username, revision: (await list()).revision };
  assert.equal((await manage('PATCH', { ...edit, password: '01234' })).status, 400);
  assert.equal((await manage('PATCH', { ...edit, password: 'a1b2c3' })).status, 200);
  await login({ ...user, password: 'a1b2c3' });
});

test('Lectura y edición del catálogo completo sin acceso a cuentas, claves de enlaces ni vaciado definitivo', async t => {
  const { call, manage, catalog, login, list } = await fixture(t);
  const folder = await catalog.create({ name: 'Clases' });
  const { shareKey } = await catalog.shareFolder(folder.id);
  const path = '/api/folders/' + folder.id;
  await manage('POST', member);
  const reader = await login(member);
  assert.equal((await call(reader, '/api/cases/DEMO/access', 'POST')).status, 200);
  for (const [url, method] of [['/api/folders','POST'], [path,'PATCH'], ['/api/uploads','POST'],
    ['/api/uploads/' + folder.id,'GET'], ['/api/cases/DEMO/photos','POST'], ['/api/trash','POST']]) {
    assert.equal((await call(reader, url, method)).status, 403);
  }
  const { revision } = await list();
  assert.equal((await manage('PATCH', { username: member.username, revision, role: 'editor' })).status, 200);
  assert.equal((await call(reader, '/api/cases')).status, 401);
  const editor = await login(member);
  assert.equal((await call(editor, '/api/folders', 'POST', { name: 'Nueva carpeta' })).status, 201);
  const renamed = await call(editor, path, 'PATCH', { name: 'Clase nueva' });
  assert.equal(renamed.status, 200);
  assert.ok(!(await renamed.text()).includes(shareKey));
  const another = { ...member, username: 'lector2' };
  await manage('POST', another);
  for (const cookie of [editor, await login(another)]) {
    const data = await (await call(cookie, '/api/cases')).json();
    assert.equal(data.folders.length, 2);
    assert.equal(data.catalogEnabled, cookie === editor);
    assert.equal(data.sharingEnabled, false);
    assert.ok(!JSON.stringify(data).includes(shareKey));
    assert.ok(cookie === editor ? data.trash.canEmpty === false : !data.trash);
    for (const [url, method] of [['/api/users','GET'], ['/api/users','POST'], [path+'/share','POST'],
      [path+'/share','DELETE'], ['/api/trash','DELETE']]) {
      assert.equal((await call(cookie, url, method)).status, 403);
    }
  }
});

test('Restablecer, suspender y borrar revocan las sesiones. Una edición obsoleta no afecta a otra cuenta', async t => {
  const { manage, list, login, call } = await fixture(t);
  await manage('POST', member);
  const { username } = member;
  const update = async (patch, method = 'PATCH') => {
    assert.equal((await manage(method, { username, revision: (await list()).revision, ...patch })).status, 200);
  };
  const first = await login(member);
  const reset = { username, password: 'contraseña de prueba 002' };
  const stale = await list();
  await update(reset);
  await login(member, 401);
  const second = await login(reset);
  await update({ enabled: false });
  await login(reset, 401);
  await update({ enabled: true });
  const third = await login(reset);
  await update({}, 'DELETE');
  await login(reset, 401);
  assert.equal((await manage('POST', member)).status, 201);
  assert.equal((await manage('DELETE', { username, revision: stale.revision })).status, 409);
  for (const session of [first, second, third]) assert.equal((await call(session, '/api/cases')).status, 401);
  await login(member);
});
