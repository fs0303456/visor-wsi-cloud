import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { createLoginAttempts } from './login-attempts.js';

const scrypt = promisify(scryptCallback);
const sessionSeconds = 8 * 60 * 60;
const shareSeconds = 12 * 60 * 60, shareCacheMs = 5000;

export function safeReturnPath(value) {
  if (typeof value !== 'string' || value.length > 512 || /[\\\x00-\x1f\x7f]/.test(value)) return '/';
  try {
    const url = new URL(value, 'http://local.invalid');
    if (!value.startsWith('/') || url.origin !== 'http://local.invalid' ||
        !(url.pathname === '/' || url.pathname === '/upload' || url.pathname === '/upload.html' || url.pathname === '/viewer' || url.pathname === '/viewer.html' || /^\/folders\/[a-f0-9-]{36}\/?$/.test(url.pathname))) return '/';
    return url.pathname + url.search;
  } catch { return '/'; }
}

export const defaultWebUsername = 'visor';
export const usernamePattern = /^[a-z0-9._-]{3,64}$/;

export function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

// Genera usuario y contraseña. Se puede conservar una contraseña existente (por ejemplo,
// al migrar una configuracion v1) y la clave de sesion, para no cerrar sesiones abiertas.
export async function generateWebCredentials({ username = defaultWebUsername, password, sessionKey } = {}) {
  username = normalizeUsername(username);
  if (!usernamePattern.test(username)) throw new Error('El usuario debe tener entre 3 y 64 caracteres: letras minusculas, numeros, punto, guion o guion bajo.');
  password ??= randomBytes(18).toString('base64url');
  const salt = randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 32);
  return { username, password, config: { version: 2, username, salt, hash: hash.toString('hex'), sessionKey: sessionKey ?? randomBytes(32).toString('base64url') } };
}

export function parseWebConfig(raw, required = false) {
  if (!raw) {
    if (required) throw new Error('Falta la configuracion de acceso web. Se cancela el inicio del servicio.');
    return null;
  }
  const config = JSON.parse(raw);
  if (config.version === 1) throw new Error('La configuracion de acceso web no incluye usuario (version 1). Configura un usuario y publica una nueva version del secreto de acceso.');
  if (config.version !== 2 || typeof config.username !== 'string' || !usernamePattern.test(config.username) || !/^[a-f0-9]{32}$/.test(config.salt) || !/^[a-f0-9]{64}$/.test(config.hash) || !/^[A-Za-z0-9_-]{43}$/.test(config.sessionKey)) throw new Error('Configuracion de acceso web invalida.');
  return config;
}

function equal(a, b) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function makeSession(config, now = Date.now(), sessionId) {
  const prefix = sessionId ? 'v2.' + sessionId : 'v1';
  const payload = `${prefix}.${Math.floor(now / 1000) + sessionSeconds}.${randomBytes(16).toString('base64url')}`;
  return `${payload}.${createHmac('sha256', config.sessionKey).update(payload).digest('base64url')}`;
}

function sessionIdentity(token, config, now) {
  if (!token || token.length > 200) return null;
  const match = /^(v1|v2\.([a-f0-9]{32}))\.(\d+)\.[A-Za-z0-9_-]{22}\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match || Number(match[3]) <= Math.floor(now / 1000)) return null;
  const payload = token.slice(0, token.lastIndexOf('.'));
  if (!equal(createHmac('sha256', config.sessionKey).update(payload).digest('base64url'), match[4])) return null;
  return match[1] === 'v1' ? 'admin' : match[2];
}

export function validSession(token, config, now = Date.now()) {
  return sessionIdentity(token, config, now) === 'admin';
}

async function readCredentials(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new Error('Formato no admitido.');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 2048) throw new Error('Solicitud demasiado grande.');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (typeof body.username !== 'string' || body.username.length > 128 || typeof body.password !== 'string' || body.password.length > 256) throw new Error('Formato no admitido.');
  return { username: normalizeUsername(body.username), password: body.password };
}

export const loginLimits = { failures: 10, windowMs: 15 * 60_000, trackedClients: 5000, concurrent: 4 };

// Identifica al cliente para limitar sus intentos sin afectar a los demás.
// Tras un proxy de confianza (Cloud Run), se usa la entrada que añadió ese proxy,
// contando desde la derecha: las entradas de la izquierda las puede inventar el cliente.
export function clientKey(req, trustedProxyHops = 0) {
  if (trustedProxyHops > 0) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map(part => part.trim()).filter(Boolean);
    if (forwarded.length >= trustedProxyHops) return forwarded[forwarded.length - trustedProxyHops];
  }
  return req.socket?.remoteAddress || 'desconocido';
}

// resolveShare(key) devuelve la carpeta de un enlace compartido vigente, o null si no existe o fue revocado.
export function createWebAuth(config, { secure = true, now = Date.now, trustedProxyHops = 0, resolveShare, users, loginObjects } = {}) {
  const reserve = config && createLoginAttempts({ objects: loginObjects, secret: config.sessionKey, now, limits: loginLimits });
  const cookieName = secure ? '__Host-wsi-session' : 'wsi-session';
  const shareCookieName = secure ? '__Host-wsi-share' : 'wsi-share';
  const shares = new Map();
  // Breve caché para no leer el catálogo en cada recurso; revocar tarda como máximo unos segundos.
  async function sharedFolder(key) {
    if (!resolveShare || typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key)) return null;
    const cached = shares.get(key);
    if (cached && cached.until > now()) return cached.folderId;
    const folderId = await resolveShare(key).catch(() => null);
    if (shares.size >= 1000) shares.delete(shares.keys().next().value);
    shares.set(key, { folderId, until: now() + shareCacheMs });
    return folderId;
  }
  let loginPage;
  let inFlight = 0;
  // Fallos por cliente con ventana fija. Map conserva el orden de inserción: al llegar
  // al tope se descarta el registro más antiguo, sin bloquear a clientes nuevos.
  const failures = new Map();
  function failureCount(key) {
    const entry = failures.get(key);
    if (!entry) return 0;
    if (now() - entry.windowStart >= loginLimits.windowMs) { failures.delete(key); return 0; }
    return entry.count;
  }
  function recordFailure(key) {
    const entry = failures.get(key);
    if (entry && now() - entry.windowStart < loginLimits.windowMs) { entry.count++; return; }
    failures.delete(key);
    if (failures.size >= loginLimits.trackedClients) failures.delete(failures.keys().next().value);
    failures.set(key, { count: 1, windowStart: now() });
  }
  const send = (res, code, value) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  function pause(res, seconds) {
    res.setHeader('Retry-After', String(seconds));
    const wait = seconds < 60 ? seconds + (seconds === 1 ? ' segundo' : ' segundos')
      : Math.ceil(seconds / 60) + (seconds === 60 ? ' minuto' : ' minutos');
    return send(res, 429, { error: 'Demasiados intentos. Vuelve a intentarlo en ' + wait + '.' });
  }
  const cookie = (value, maxAge, name = cookieName) => `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  const redirect = (res, location) => { res.writeHead(303, { Location: location, 'Cache-Control': 'no-store' }); res.end(); };
  return async function auth(req, res, next) {
    const path = new URL(req.url, 'http://local.invalid').pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (path === '/healthz' && req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end('ok'); }
    if (!config) {
      if (path === '/auth/status') return send(res, 200, { enabled: false });
      return next();
    }
    const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map(part => part.trim().split('=')));
    const identity = sessionIdentity(cookies[cookieName], config, now());
    const admin = identity === 'admin';
    const member = identity && !admin && !['/auth/logout', '/auth/session'].includes(path)
      ? await users?.activeBySession(identity) : null;
    const authenticated = admin || Boolean(member);
    req.role = admin ? 'admin' : member?.role;
    req.authenticated = authenticated;
    // Enlace compartido: sin sesión, permite ver solo su carpeta. La aplicación limita los datos.
    const queryKey = new URL(req.url, 'http://local.invalid').searchParams.get('key');
    const shareKey = queryKey || cookies[shareCookieName];
    if (!authenticated && shareKey && resolveShare && (!path.startsWith('/auth/') || path === '/auth/status')) {
      const folderId = await sharedFolder(shareKey);
      if (folderId) {
        // Alias distintos por enlace. La clave que los deriva no se entrega al visitante.
        const alias = (...parts) => createHmac('sha256', config.sessionKey)
          .update(JSON.stringify(['shared-slide', shareKey, ...parts])).digest('hex').slice(0, 32);
        req.share = { key: shareKey, folderId, alias };
        if (queryKey && cookies[shareCookieName] !== queryKey) res.setHeader('Set-Cookie', cookie(queryKey, shareSeconds, shareCookieName));
        if (path === '/auth/status') return send(res, 200, { enabled: true, authenticated: false, shared: true });
        if (['/', '/upload', '/upload.html', '/index.html'].includes(path)) return redirect(res, `/folders/${folderId}?key=${shareKey}`);
        return next();
      }
      res.setHeader('Set-Cookie', cookie('', 0, shareCookieName));
      if (path.startsWith('/api/')) return send(res, 401, { error: 'El enlace compartido ya no está disponible.', shareRevoked: true });
      if (queryKey) return redirect(res, '/auth/login?shared=invalid');
    }
    if (path === '/auth/status' && req.method === 'GET') return send(res, 200, {
      enabled: true, authenticated,
      ...(authenticated && users ? { username: admin ? config.username : member.username, role: req.role } : {}),
    });
    if (['/auth/session', '/auth/logout'].includes(path)) {
      if (req.method !== 'POST') return send(res, 405, { error: 'Metodo no admitido.' });
      try {
        if (!req.headers.origin || new URL(req.headers.origin).host !== req.headers.host || req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Origen no autorizado.' });
      } catch { return send(res, 403, { error: 'Origen no autorizado.' }); }
      if (path === '/auth/logout') {
        res.setHeader('Set-Cookie', [cookie('', 0), cookie('', 0, shareCookieName)]); return send(res, 200, { ok: true });
      }
      const client = clientKey(req, trustedProxyHops);
      if (failureCount(client) >= loginLimits.failures) {
        const remaining = failures.get(client).windowStart + loginLimits.windowMs - now();
        return pause(res, Math.max(1, Math.ceil(remaining / 1000)));
      }
      // Tope global de verificaciones simultáneas: protege la CPU (scrypt) y solo demora unos instantes.
      if (inFlight >= loginLimits.concurrent) {
        res.setHeader('Retry-After', '1'); return send(res, 429, { error: 'El servicio está ocupado. Vuelve a intentarlo en unos segundos.' });
      }
      inFlight++;
      try {
        const { username, password } = await readCredentials(req);
        const initial = username === config.username;
        let account, attempt;
        try {
          account = initial ? config : await users?.activeByName(username);
          attempt = await reserve(username, Boolean(account));
        } catch {
          res.setHeader('Retry-After', '5');
          return send(res, 503, { error: 'No se pudo comprobar el acceso. Inténtalo de nuevo en unos segundos.' });
        }
        if (attempt.retryAfter) return pause(res, attempt.retryAfter);
        // También se ejecuta scrypt para nombres desconocidos y cuentas suspendidas.
        const credentials = account ?? config;
        const hash = await scrypt(password, credentials.salt, 32);
        const validPassword = equal(hash, Buffer.from(credentials.hash, 'hex'));
        const validUser = Boolean(account);
        if (!(validUser && validPassword)) { recordFailure(client); return send(res, 401, { error: 'Usuario o contraseña incorrectos.' }); }
        // El intento ya quedó reservado. Si falla la limpieza, expirará por sí solo.
        await attempt.clear().catch(() => {});
        failures.delete(client);
        res.setHeader('Set-Cookie', cookie(makeSession(config, now(), initial ? undefined : account.sessionId), sessionSeconds));
        return send(res, 200, { ok: true });
      } catch { recordFailure(client); return send(res, 400, { error: 'No se pudo procesar el acceso.' }); }
      finally { inFlight--; }
    }
    if (path === '/auth/login' && req.method === 'GET' && authenticated) { res.writeHead(303, { Location: safeReturnPath(new URL(req.url, 'http://local.invalid').searchParams.get('next')), 'Cache-Control': 'no-store' }); return res.end(); }
    if (!authenticated) {
      if (path.startsWith('/api/')) return send(res, 401, { error: 'Inicia sesion para acceder al visor.' });
      if (path !== '/auth/login' && path !== '/') { res.writeHead(303, { Location: `/auth/login?next=${encodeURIComponent(safeReturnPath(req.url))}`, 'Cache-Control': 'no-store' }); return res.end(); }
      loginPage ??= await readFile(new URL('./login.html', import.meta.url));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(loginPage);
    }
    if (req.role === 'reader' && ['/upload', '/upload.html'].includes(path)) return redirect(res, '/');
    return next();
  };
}
