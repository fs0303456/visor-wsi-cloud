import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createWebAuth, generateWebCredentials, makeSession, validSession, parseWebConfig, clientKey, loginLimits } from '../server/web-auth.js';

const credentials = await generateWebCredentials();
const config = credentials.config;
async function withAuth(callback) {
  const auth = createWebAuth(config);
  const server = createServer((req, res) => auth(req, res, () => { res.writeHead(200); res.end('protected'); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await callback(base); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
test('El despliegue cancela su inicio si falta configurar la autenticacion', () => {
  assert.throws(() => parseWebConfig('', true));
  assert.equal(parseWebConfig('', false), null);
  assert.throws(() => parseWebConfig('{}', true));
  const { username, ...withoutUser } = config;
  assert.throws(() => parseWebConfig(JSON.stringify({ ...withoutUser, version: 1 }), true), /usuario/);
  assert.throws(() => parseWebConfig(JSON.stringify({ ...config, username: 'X' }), true));
  assert.deepEqual(parseWebConfig(JSON.stringify(config)), config);
});
test('Las credenciales incluyen usuario y pueden conservar una contraseña existente', async () => {
  assert.equal(credentials.username, 'visor');
  const migrated = await generateWebCredentials({ username: 'Patologia', password: 'clave-anterior', sessionKey: config.sessionKey });
  assert.equal(migrated.username, 'patologia');
  assert.equal(migrated.password, 'clave-anterior');
  assert.equal(migrated.config.sessionKey, config.sessionKey);
  await assert.rejects(generateWebCredentials({ username: 'a b' }));
});
test('La sesion rechaza manipulacion, vencimiento y claves diferentes', async () => {
  const token = makeSession(config, 0);
  assert.equal(validSession(token, config, 1000), true);
  assert.equal(validSession(token + 'x', config, 1000), false);
  assert.equal(validSession(token, config, 8 * 60 * 60 * 1000), false);
  assert.equal(validSession(token, (await generateWebCredentials()).config, 1000), false);
});
test('Sin sesion no se revela el catalogo ni se firman URLs', async () => {
  await withAuth(async base => {
    assert.equal((await fetch(`${base}/api/cases`)).status, 401);
    assert.equal((await fetch(`${base}/api/cases/TEST-001/access`, { method: 'POST' })).status, 401);
    const login = await fetch(base);
    assert.ok((await login.text()).includes('Contraseña'));
    assert.equal(login.headers.get('cache-control'), 'no-store');
  });
});
test('El acceso correcto crea una cookie segura y habilita la aplicacion', async () => {
  await withAuth(async base => {
    const login = await fetch(`${base}/auth/session`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ username: credentials.username, password: credentials.password }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie');
    assert.match(cookie, /__Host-wsi-session=/); assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/); assert.match(cookie, /SameSite=Lax/);
    const session = cookie.split(';')[0];
    assert.equal(await (await fetch(`${base}/api/cases`, { headers: { cookie: session } })).text(), 'protected');
    const logout = await fetch(`${base}/auth/logout`, { method: 'POST', headers: { origin: base, cookie: session } });
    assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  });
});
test('El acceso rechaza contrasena incorrecta, otro origen y solicitudes grandes', async () => {
  await withAuth(async base => {
    const post = (password, origin = base) => fetch(`${base}/auth/session`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ username: credentials.username, password }) });
    assert.equal((await post('incorrecta')).status, 401);
    assert.equal((await post(credentials.password, 'https://untrusted.example')).status, 403);
    const as = (username, password) => fetch(`${base}/auth/session`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
    const wrongUser = await as('otro-usuario', credentials.password);
    assert.equal(wrongUser.status, 401);
    assert.equal((await wrongUser.json()).error, 'Usuario o contraseña incorrectos.');
    assert.equal((await as(credentials.username, 'incorrecta')).status, 401);
    assert.equal((await as(`  ${credentials.username.toUpperCase()} `, credentials.password)).status, 200);
    assert.equal((await post('x'.repeat(3000))).status, 400);
  });
});

// Solicitudes simuladas para controlar la IP del cliente y el reloj.
function loginRequest(auth, { ip, password, username = credentials.username, type = 'application/json', forwarded } = {}) {
  const body = password === undefined ? 'x' : JSON.stringify({ username, password });
  const headers = { host: 'visor.test', origin: 'https://visor.test', 'content-type': type, ...(forwarded ? { 'x-forwarded-for': forwarded } : {}) };
  const req = { method: 'POST', url: '/auth/session', headers, socket: { remoteAddress: ip }, async *[Symbol.asyncIterator]() { yield Buffer.from(body); } };
  const res = { status: 0, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, writeHead(s) { this.status = s; }, end() {} };
  return auth(req, res, () => {}).then(() => res);
}
test('Los fallos de un cliente no bloquean el acceso de otros clientes', async () => {
  let clock = 1_000_000;
  const auth = createWebAuth(config, { now: () => clock });
  for (let i = 0; i < 40; i++) await loginRequest(auth, { ip: '203.0.113.9', type: 'text/plain' });
  assert.equal((await loginRequest(auth, { ip: '203.0.113.9', password: credentials.password })).status, 429);
  assert.equal((await loginRequest(auth, { ip: '198.51.100.7', password: credentials.password })).status, 200);
  clock += loginLimits.windowMs;
  assert.equal((await loginRequest(auth, { ip: '203.0.113.9', password: credentials.password })).status, 200);
});
test('Un acceso correcto reinicia los fallos del cliente', async () => {
  const auth = createWebAuth(config);
  for (let i = 0; i < loginLimits.failures - 1; i++) assert.equal((await loginRequest(auth, { ip: '203.0.113.1', password: 'mal' })).status, 401);
  assert.equal((await loginRequest(auth, { ip: '203.0.113.1', password: credentials.password })).status, 200);
  for (let i = 0; i < loginLimits.failures - 1; i++) assert.equal((await loginRequest(auth, { ip: '203.0.113.1', password: 'mal' })).status, 401);
});
test('Tras el proxy, X-Forwarded-For inventado por el cliente no evita el límite ni bloquea a otros', async () => {
  const auth = createWebAuth(config, { trustedProxyHops: 1 });
  for (let i = 0; i < loginLimits.failures; i++) await loginRequest(auth, { ip: '10.0.0.1', type: 'text/plain', forwarded: `192.0.2.${i}, 203.0.113.50` });
  assert.equal((await loginRequest(auth, { ip: '10.0.0.1', password: credentials.password, forwarded: '192.0.2.200, 203.0.113.50' })).status, 429);
  assert.equal((await loginRequest(auth, { ip: '10.0.0.1', password: credentials.password, forwarded: '203.0.113.50, 198.51.100.7' })).status, 200);
});
test('La identificación del cliente usa la entrada añadida por el proxy de confianza', () => {
  const req = (forwarded, ip = '10.0.0.1') => ({ headers: forwarded ? { 'x-forwarded-for': forwarded } : {}, socket: { remoteAddress: ip } });
  assert.equal(clientKey(req('1.1.1.1, 2.2.2.2'), 0), '10.0.0.1');
  assert.equal(clientKey(req('1.1.1.1, 2.2.2.2'), 1), '2.2.2.2');
  assert.equal(clientKey(req('1.1.1.1, 2.2.2.2, 3.3.3.3'), 2), '2.2.2.2');
  assert.equal(clientKey(req(''), 1), '10.0.0.1');
});
