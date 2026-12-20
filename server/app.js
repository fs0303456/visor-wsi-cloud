import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDemoTiff } from './demo.js';
import { createHash } from 'node:crypto';
import { publicCase } from './catalog.js';
import { createSharedReader } from './shared-reader.js';
import { UnsupportedSlide } from './shared-tiff.js';
import { UploadError, maxUploadBytes, maxPhotoBytes } from './uploads.js';

export const demoCase = { id: 'DEMO', title: 'Muestra de demostración', mode: 'demo', imageCount: 0, scanner: 'Imagen sintética' };

export function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return false;
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false;
    start = Math.max(size - suffix, 0); end = size - 1;
  } else {
    start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return false;
  return { start, end };
}

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

export function createHandler({ cases = [], config, signObject, uploads, catalog, users, thumbnails, distDir, devMiddleware, demoBuffer }) {
  let demo = demoBuffer;
  const cloudReady = Boolean(config.project && config.bucket && config.signer);
  async function currentCases() {
    const uploaded = uploads ? await uploads.list() : [];
    return [...new Map([...cases, ...uploaded].map(item => [item.id, item])).values()];
  }
  async function readJson(req) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new UploadError(415, 'Envía los datos como JSON.');
    const chunks = []; let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4096) throw new UploadError(413, 'Solicitud demasiado grande.');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new UploadError(400, 'Los datos de la carga no son válidos.'); }
  }
  // Vista de un enlace compartido: la carpeta compartida (como raíz) y sus subcarpetas,
  // con las láminas que contienen. No incluye claves, carpetas superiores ni la demostración.
  const sharedImage = createSharedReader(signObject);
  const snapshots = new Map();
  async function sharedSnapshot({ folderId, key, alias }) {
    const snapshot = await catalog.snapshot(await currentCases());
    const root = snapshot.folders.find(f => f.id === folderId && f.shareKey === key);
    if (!root) throw new UploadError(403, 'Enlace revocado.');
    const ids = new Set([folderId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const folder of snapshot.folders) if (!ids.has(folder.id) && ids.has(folder.parentId)) { ids.add(folder.id); grew = true; }
    }
    const folders = snapshot.folders.filter(folder => ids.has(folder.id))
      .map(({ id, parentId }, index) => ({ id, name: id === folderId ? 'Carpeta compartida' : 'Carpeta ' + (index + 1),
        parentId: id === folderId ? null : parentId }));
    const sources = new Map(), cases = [];
    for (const item of snapshot.cases) {
      if (item.kind === 'photo') continue;
      const folderIds = item.folderIds.filter(id => ids.has(id));
      if (!folderIds.length) continue;
      const id = alias(item.id, item.slide, item.generation);
      sources.set(id, item);
      // Solo el nombre visible del catálogo. Nunca recurrir a la ruta ni al identificador del archivo.
      const title = root.shareNames === true && typeof item.title === 'string' && item.title.trim()
        ? item.title : 'Lámina ' + (cases.length + 1);
      cases.push({ id, title, mode: 'gcs', kind: 'slide', imageCount: 0,
        protectedView: true, folderIds, folderId: folderIds[0] });
    }
    return { folders, cases, sources };
  }
  function getSnapshot(share, refresh) {
    // Evitar dos lecturas del catálogo de Cloud Storage por cada bloque de 64 KiB.
    const cached = snapshots.get(share.key);
    if (!refresh && cached && cached.until > Date.now()) return cached.promise;
    if (snapshots.size >= 16) snapshots.delete(snapshots.keys().next().value);
    const promise = sharedSnapshot(share);
    snapshots.set(share.key, { promise, until: Date.now() + 3000 });
    return promise;
  }
  const json = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  return async function handler(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    try {
      const url = new URL(req.url, 'http://local.invalid');
      const path = url.pathname;
      if (path.startsWith('/api/')) {
        if (['POST', 'PATCH', 'DELETE', 'PUT'].includes(req.method)) {
          const origin = req.headers.origin;
          if (req.headers['sec-fetch-site'] === 'cross-site' || (origin && new URL(origin).host !== req.headers.host)) {
            return json(res, 403, { error: 'Origen no autorizado.' });
          }
        }
        if (path === '/api/users') {
          if (!users || req.role !== 'admin' || !req.authenticated || req.share) return json(res, 403, { error: 'Solo la cuenta inicial puede gestionar usuarios.' });
          if (req.method === 'GET') return json(res, 200, await users.list());
          if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) return json(res, 405, { error: 'Método no admitido.' });
          if (!req.headers.origin) return json(res, 403, { error: 'Origen no autorizado.' });
          await users.change(req.method, await readJson(req));
          return json(res, req.method === 'POST' ? 201 : 200, { ok: true });
        }
        const thumb = /^\/api\/cases\/([A-Za-z0-9_-]+)\/thumbnail$/.exec(path);
        if (thumb) {
          const create = req.method === 'POST';
          if (req.method !== 'GET' && !create) return json(res, 405, {});
          if (create && (!req.authenticated || !['admin','editor'].includes(req.role) || req.share || !req.headers.origin)) {
            return json(res, 403, {});
          }
          if (!thumbnails || !catalog) return json(res, 404, {});
          const item = req.share
            ? (await getSnapshot(req.share, true)).sources.get(thumb[1])
            : (await catalog.snapshot(await currentCases())).cases.find(c => c.id === thumb[1]);
          if (!item) return json(res, 404, {});
          if (create) return json(res, 200, { available: await thumbnails.ensure(item) });
          const jpeg = await thumbnails.read(item);
          if (!jpeg) { res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store',
            'Content-Length': jpeg.length, 'Cross-Origin-Resource-Policy': 'same-origin' });
          return res.end(jpeg);
        }
        const readOnly = req.role === 'reader';
        if (readOnly && !(path === '/api/cases' && req.method === 'GET') &&
            !(req.method === 'POST' && /^\/api\/cases\/[A-Za-z0-9_-]+\/access$/.test(path))) {
          return json(res, 403, { error: 'Tu cuenta solo tiene permiso de lectura.' });
        }
        const editor = req.role === 'editor';
        function visibleFolder({ shareKey, sharedAt, shareNames, ...folder }) { return folder; }
        if (!req.share && path === '/api/health' && req.method === 'GET') {
          return json(res, 200, { ok: true, application: 'visor-wsi-cloud', cloudConfigured: cloudReady, catalogEnabled: Boolean(catalog), region: process.env.GCS_REGION || null, caseCount: cases.length });
        }
        if (req.share) {
          // Un enlace compartido solo puede leer su carpeta y abrir sus láminas en el visor.
          if (!catalog) return json(res, 503, { error: 'Compartir carpetas no está disponible en este servidor.' });
          const shared = await getSnapshot(req.share, path === '/api/cases' || req.method === 'POST');
          if (path === '/api/cases' && req.method === 'GET') {
            return json(res, 200, { cases: shared.cases, folders: shared.folders, catalogEnabled: false,
              cloudConfigured: cloudReady, uploadsEnabled: false, maxUploadBytes: 0, shared: { folderId: req.share.folderId } });
          }
          const access = req.method === 'POST' && /^\/api\/cases\/([A-Za-z0-9_-]+)\/access$/.exec(path);
          const data = ['GET', 'HEAD'].includes(req.method) && /^\/api\/shared\/([a-f0-9]{32})\/([a-f0-9]{32})\.tif$/.exec(path);
          if (!access && !data) return json(res, 403, { error: 'El enlace compartido solo permite leer esta carpeta.' });
          const id = (access || data)[1], item = shared.sources.get(id);
          if (!item) return json(res, 404, { error: 'El caso no existe.' });
          if (!cloudReady) return json(res, 503, { error: 'Almacenamiento no disponible.' });
          try {
            const { image, generation } = await sharedImage(item);
            const version = req.share.alias(id, generation);
            if (access) return json(res, 200, { url: '/api/shared/' + id + '/' + version + '.tif',
              images: [], mode: 'gcs', kind: 'slide', slideId: id, sourceId: id, generation: version });
            if (version !== data[2]) return json(res, 404, { error: 'Versión no disponible.' });
            const range = parseRange(req.headers.range, image.size);
            const headers = { 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes', 'Content-Type': 'image/tiff' };
            if (!req.headers.range && req.method === 'HEAD') {
              res.writeHead(200, { ...headers, 'Content-Length': image.size }); return res.end();
            }
            if (!range || range.end - range.start >= 8 * 1024 * 1024) {
              res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + image.size }); return res.end();
            }
            const bytes = req.method === 'HEAD' ? undefined : await image.range(range.start, range.end);
            res.writeHead(206, { ...headers, 'Content-Length': range.end - range.start + 1,
              'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + image.size });
            return res.end(bytes);
          } catch (error) {
            return json(res, error instanceof UnsupportedSlide ? 422 : 502,
              { error: 'No se pudo generar la vista protegida de esta lámina. Se requiere un SVS compatible con teselas JPEG.' });
          }
        }
        if (path === '/api/cases' && req.method === 'GET') {
          const items = await currentCases();
          const snapshot = catalog ? await catalog.snapshot(items, cases) : { cases: items, folders: [] };
          return json(res, 200, { cases: [demoCase, ...snapshot.cases.map(publicCase)],
            folders: readOnly || editor ? snapshot.folders.map(visibleFolder) : snapshot.folders,
            catalogEnabled: Boolean(catalog && !readOnly), sharingEnabled: Boolean(catalog && req.authenticated && !readOnly && !editor),
            canPrepareThumbnails: Boolean(thumbnails && req.authenticated && req.role === 'admin'),
            cloudConfigured: cloudReady, readOnly, uploadsEnabled: Boolean(uploads && !readOnly), maxUploadBytes,
            trash: readOnly ? undefined : editor && snapshot.trash ? { ...snapshot.trash, canEmpty: false, emptyReason: undefined } : snapshot.trash });
        }
        if (path === '/api/trash' || path === '/api/trash/restore') {
          if (editor && req.method === 'DELETE') return json(res, 403, { error: 'Solo la cuenta inicial puede vaciar la papelera.' });
          if (!catalog) return json(res, 503, { error: 'La gestión del catálogo no está habilitada.' });
          if (!req.headers.origin) return json(res, 403, { error: 'Origen no autorizado.' });
          if (req.method === 'POST' && path.endsWith('/restore')) return json(res, 200, await catalog.restore(await readJson(req)));
          if (path === '/api/trash' && req.method === 'POST') return json(res, 200, await catalog.trash(await readJson(req), await currentCases()));
          if (path === '/api/trash' && req.method === 'DELETE') return json(res, 200, await catalog.emptyTrash(await readJson(req), await currentCases(), cases));
          return json(res, 405, { error: 'Método no admitido.' });
        }
        const folderRoute = /^\/api\/folders(?:\/([a-f0-9-]{36})(\/share)?)?$/.exec(path);
        const caseRoute = /^\/api\/cases\/([A-Za-z0-9_-]+)$/.exec(path);
        if (folderRoute || (caseRoute && req.method === 'PATCH')) {
          if (!catalog) return json(res, 503, { error: 'La gestión del catálogo no está habilitada.' });
          if (req.method !== 'GET' && !req.headers.origin) return json(res, 403, { error: 'Origen no autorizado.' });
          if (folderRoute && req.method === 'POST' && !folderRoute[1]) return json(res, 201, { folder: await catalog.create(await readJson(req)) });
          if (folderRoute?.[2]) {
            if (editor) return json(res, 403, { error: 'Solo la cuenta inicial puede gestionar enlaces.' });
            if (!req.authenticated) return json(res, 403, { error: 'Para compartir se requiere un servidor con inicio de sesión.' });
            if (req.method === 'POST') {
              const hasBody = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'];
              const options = hasBody ? await readJson(req) : {};
              return json(res, 200, { folder: await catalog.shareFolder(folderRoute[1], options?.showNames) });
            }
            if (req.method === 'DELETE') return json(res, 200, { folder: await catalog.unshareFolder(folderRoute[1]) });
            return json(res, 405, { error: 'Método no admitido.' });
          }
          if (folderRoute?.[1] && req.method === 'PATCH') {
            const folder = await catalog.updateFolder(folderRoute[1], await readJson(req));
            return json(res, 200, { folder: editor ? visibleFolder(folder) : folder });
          }
          if (caseRoute && req.method === 'PATCH') {
            const item = (await currentCases()).find(item => item.id === caseRoute[1]);
            if (!item) return json(res, 404, { error: 'La lámina no existe o no se puede modificar.' });
            return json(res, 200, { case: publicCase(await catalog.updateCase(item, await readJson(req))) });
          }
          return json(res, 405, { error: 'Método no admitido.' });
        }
        const uploadRoute = /^\/api\/uploads(?:\/([a-f0-9-]{36})(?:\/(complete|status))?)?$/.exec(path);
        if (uploadRoute) {
          if (!uploads) return json(res, 503, { error: 'La carga de láminas no está habilitada en este entorno.' });
          if (req.method === 'POST' && !req.headers.origin) return json(res, 403, { error: 'Origen no autorizado.' });
          const [, id, action] = uploadRoute;
          if (!id && req.method === 'POST') return json(res, 201, await uploads.create(await readJson(req), req.headers.origin));
          if (id && !action && req.method === 'GET') return json(res, 200, await uploads.resume(id));
          if (id && action === 'status' && req.method === 'POST') return json(res, 200, await uploads.status(id));
          if (id && action === 'complete' && req.method === 'POST') {
            const item = await uploads.complete(id);
            const current = catalog ? (await catalog.snapshot([item])).cases[0] : item;
            if (!current) return json(res, 404, { error: 'El archivo no está disponible.' });
            await thumbnails?.ensure(current);
            return json(res, 200, { case: publicCase(current) });
          }
          return json(res, 405, { error: 'Método no admitido.' });
        }
        const photoRoute = /^\/api\/cases\/([A-Za-z0-9_-]+)\/photos$/.exec(path);
        if (photoRoute) {
          if (req.method !== 'POST') return json(res, 405, { error: 'Método no admitido.' });
          if (!uploads) return json(res, 503, { error: 'Guardar fotografías en la nube no está habilitado en este entorno.' });
          if (!req.headers.origin) return json(res, 403, { error: 'Origen no autorizado.' });
          if (!/^image\/jpeg$/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'Envía la fotografía como JPEG.' });
          const item = (await currentCases()).find(entry => entry.id === photoRoute[1]);
          if (!item) return json(res, 404, { error: 'La lámina no existe.' });
          const chunks = []; let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > maxPhotoBytes) return json(res, 413, { error: 'La fotografía supera 1 MB.' });
            chunks.push(chunk);
          }
          const current = catalog ? (await catalog.snapshot([item])).cases[0] : item;
          if (!current) return json(res, 404, { error: 'La lámina no está disponible.' });
          const photo = await uploads.addPhoto(current, { bytes: Buffer.concat(chunks), title: url.searchParams.get('title'),
            folderIds: current.folderIds ?? [current.folderId ?? null] });
          await thumbnails?.ensure(photo, Buffer.concat(chunks));
          return json(res, 201, { case: publicCase(photo) });
        }
        const access = /^\/api\/cases\/([A-Za-z0-9_-]+)\/access$/.exec(path);
        if (access && req.method === 'POST') {
          if (access[1] === 'DEMO') return json(res, 200, { url: '/demo/slide.tif', expiresAt: null, images: [], mode: 'demo', slideId: 'DEMO', sourceId: 'demo', generation: '1' });
          const item = (await currentCases()).find(item => item.id === access[1]);
          if (!item || (catalog && !(await catalog.snapshot([item])).cases.length)) return json(res, 404, { error: 'El caso no existe.' });
          if (!cloudReady) return json(res, 503, { error: 'Falta configurar el proyecto, bucket y cuenta de firma de Google Cloud.' });
          try {
            const slide = await signObject(item.slide, item.generation);
            const images = await Promise.all((item.images || []).map(async (name, index) => ({ id: index, ...(await signObject(name)) })));
            const sourceId = createHash('sha256').update(`${config.bucket}\0${item.slide}`).digest('hex');
            return json(res, 200, { ...slide, images, mode: 'gcs', kind: item.kind === 'photo' ? 'photo' : 'slide', slideId: item.id, sourceId,
              generation: slide.generation ?? (item.generation == null ? null : String(item.generation)) });
          } catch {
            // No registrar el error original: puede incluir credenciales o URLs.
            return json(res, 502, { error: 'No se pudo autorizar la lectura. Revisa las credenciales ADC, IAM Credentials y los permisos del firmante.' });
          }
        }
        return json(res, 404, { error: 'Ruta no disponible.' });
      }
      if (path === '/demo/slide.tif' && ['GET', 'HEAD'].includes(req.method)) {
        demo ??= createDemoTiff();
        const range = parseRange(req.headers.range, demo.length);
        const headers = { 'Content-Type': 'image/tiff', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
        if (range === false) {
          res.writeHead(416, { ...headers, 'Content-Range': `bytes */${demo.length}` }); return res.end();
        }
        if (range) {
          res.writeHead(206, { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${demo.length}`, 'Content-Length': range.end - range.start + 1 });
          return res.end(req.method === 'HEAD' ? undefined : demo.subarray(range.start, range.end + 1));
        }
        res.writeHead(200, { ...headers, 'Content-Length': demo.length });
        return res.end(req.method === 'HEAD' ? undefined : demo);
      }
      if (devMiddleware) {
        if (path === '/viewer') req.url = '/viewer.html' + url.search;
        if (path === '/upload') req.url = '/upload.html' + url.search;
        return devMiddleware(req, res, () => { res.writeHead(404); res.end('No encontrado'); });
      }
      if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); return res.end(); }
      const decoded = decodeURIComponent(path);
      const root = resolve(distDir || fileURLToPath(new URL('../dist', import.meta.url)));
      const file = resolve(root, decoded === '/upload' ? 'upload.html' : decoded === '/viewer' ? 'viewer.html' : decoded === '/' || /^\/folders\/[a-f0-9-]{36}\/?$/.test(decoded) ? 'index.html' : `.${decoded}`);
      if (!file.startsWith(root + sep) || decoded.split('/').some(part => part.startsWith('.'))) { res.writeHead(404); return res.end(); }
      let info;
      try { info = await stat(file); } catch { res.writeHead(404); return res.end('No encontrado'); }
      if (!info.isFile()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream',
        'Content-Length': info.size, 'Cache-Control': file.endsWith('.html') ? 'no-cache' : 'public, max-age=3600' });
      if (req.method === 'HEAD') return res.end();
      const stream = createReadStream(file);
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      if (!res.headersSent) json(res, error instanceof UploadError ? error.status : 500, { error: error instanceof UploadError ? error.message : 'No se pudo completar la solicitud.' });
      else res.destroy();
    }
  };
}
