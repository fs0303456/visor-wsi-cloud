import { Storage } from '@google-cloud/storage';
import { GoogleAuth, Impersonated } from 'google-auth-library';

export function cloudConfig(env = process.env) {
  const minutes = Number(env.SIGNED_URL_MINUTES || 30);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 60) throw new Error('SIGNED_URL_MINUTES debe estar entre 5 y 60.');
  return { project: env.GCS_PROJECT || '', bucket: env.GCS_BUCKET || '', signer: env.GCS_SIGNER_EMAIL || '', minutes };
}

export function createSigner(config, sourceProvider = () => new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient(), storageFactory = options => new Storage(options)) {
  let storagePromise;
  async function getStorage() {
    storagePromise ??= (async () => {
      const sourceClient = await sourceProvider();
      const authClient = new Impersonated({ sourceClient, targetPrincipal: config.signer,
        targetScopes: ['https://www.googleapis.com/auth/devstorage.read_only'], lifetime: 3600 });
      return storageFactory({ projectId: config.project, authClient });
    })().catch(error => { storagePromise = undefined; throw error; });
    return storagePromise;
  }
  return async function signObject(path, generation) {
    const storage = await getStorage();
    const file = storage.bucket(config.bucket).file(path);
    // Si el catálogo no fijó versión, resolverla una vez al autorizar y firmar esa misma.
    const version = String(generation ?? (await file.getMetadata())[0].generation);
    if (!/^\d+$/.test(version)) throw new Error('No se pudo identificar la versión del objeto.');
    const expires = Date.now() + config.minutes * 60_000;
    const [url] = await file.getSignedUrl({
      version: 'v4', action: 'read', expires,
      queryParams: { generation: version },
    });
    return { url, expiresAt: new Date(expires).toISOString(), generation: version };
  };
}
