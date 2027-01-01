import { createThumbnails } from './thumbnails.js';
import { createServer } from 'node:http';
import { readCatalog } from './catalog.js';
import { cloudConfig, createSigner } from './signing.js';
import { createHandler } from './app.js';
import { createWebAuth, parseWebConfig } from './web-auth.js';
import { createUserService } from './users.js';
import { createGcsObjects, createUploadService } from './uploads.js';
import { createFolderService, createLocalCatalogObjects } from './folders.js';
import { fileURLToPath } from 'node:url';

const config = cloudConfig();
const cases = await readCatalog(import.meta.url);
const development = process.argv.includes('--dev');
let vite;
if (development) {
  const { createServer: createViteServer } = await import('vite');
  vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
}
const port = Number(process.env.PORT || 8000);
const host = process.env.HOST || (process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1');
const webConfig = parseWebConfig(process.env.WSI_AUTH_CONFIG, Boolean(process.env.K_SERVICE));
// En Cloud Run, el proxy de Google añade la IP del cliente al final de X-Forwarded-For.
const trustedProxyHops = Number(process.env.WSI_TRUSTED_PROXY_HOPS ?? (process.env.K_SERVICE ? 1 : 0));
if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 0 || trustedProxyHops > 5) throw new Error('WSI_TRUSTED_PROXY_HOPS debe ser un entero entre 0 y 5.');

const objects = process.env.GCS_UPLOADS_ENABLED === 'true' && config.bucket ? createGcsObjects(config) : undefined;
const catalog = objects ? createFolderService(objects) : process.env.K_SERVICE ? undefined :
  createFolderService(createLocalCatalogObjects(fileURLToPath(new URL('../data/catalog.local.json', import.meta.url))));
const userObjects = objects ?? (!process.env.K_SERVICE && createLocalCatalogObjects(fileURLToPath(new URL('../data/users.local.json', import.meta.url))));
const users = webConfig && userObjects ? createUserService(userObjects, webConfig.username) : undefined;
const authenticate = createWebAuth(webConfig, { users, loginObjects: objects, secure: Boolean(process.env.K_SERVICE), trustedProxyHops, resolveShare: catalog ? key => catalog.resolveShare(key) : undefined });
const uploads = objects ? createUploadService(objects, { assertFolder: id => catalog.assertFolder(id) }) : undefined;
const signObject = createSigner(config);
const thumbnails = objects ? createThumbnails(objects, signObject) : undefined;
const application = createHandler({ cases, config, uploads, catalog, users, signObject, thumbnails, devMiddleware: vite?.middlewares });
const server = createServer((req, res) => {
  authenticate(req, res, () => application(req, res)).catch(() => {
    if (!res.headersSent) { res.writeHead(500, { 'Cache-Control': 'no-store' }); res.end('No se pudo completar la solicitud.'); }
    else res.destroy();
  });
});
server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.listen(port, host, () => console.log(`Visor WSI listo: http://localhost:${port} (${development ? 'desarrollo' : 'compilado'})`));
server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `El puerto ${port} ya está ocupado.` : 'No se pudo iniciar el servidor.'); process.exitCode = 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await vite?.close(); server.close(); });
