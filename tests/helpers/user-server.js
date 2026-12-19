import { createServer } from 'node:http';
import { createHandler } from '../../server/app.js';
import { createFolderService } from '../../server/folders.js';
import { createWebAuth, generateWebCredentials } from '../../server/web-auth.js';
import { createUserService } from '../../server/users.js';
import { memoryCatalogObjects } from './catalog-objects.js';

export async function userServer() {
  const admin = await generateWebCredentials();
  const objects = memoryCatalogObjects();
  const catalog = createFolderService(objects);
  const users = createUserService(objects, admin.username);
  const auth = createWebAuth(admin.config, { secure: false, users, resolveShare: key => catalog.resolveShare(key) });
  const handler = createHandler({ config: {}, users, catalog });
  const server = createServer((req, res) => auth(req, res, () => handler(req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    admin, objects, catalog, users, base: 'http://127.0.0.1:' + server.address().port,
    close() { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); },
  };
}
