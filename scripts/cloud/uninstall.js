import { isDeepStrictEqual } from 'node:util';
import { validateService } from './resources.js';

const repository = 'cloud-run-source-deploy';
const appFile = /^(?:metadata\/portal\/(?:(?:folders|cases|users)\.json|thumbnails\/[a-f0-9]{64}\.jpg|uploads\/[a-f0-9-]{36}\.json)|slides\/uploads\/(?:[a-f0-9-]{36}\.svs|photos\/[a-f0-9-]{36}\.jpg))$/;
const member = email => 'serviceAccount:' + email;
const location = c => '--region=' + c.region;
const registry = c => ['--location=' + c.region, '--repository=' + repository];

function requireMatch(ok, message) {
  if (!ok) throw new Error('Desinstalación detenida. ' + message);
}

// La lista incluye las versiones anteriores. Borramos generaciones concretas, nunca un comodín.
function files(json, bucket, prefix, allowed) {
  const entries = json(['storage','objects','list','gs://' + bucket + '/' + prefix + '**',
    '--raw','--exhaustive','--format=json(name,generation,size,bucket,timeCreated,contentType)']);
  let bytes = 0;
  const urls = entries.map(entry => {
    const { name, generation, size, bucket: owner } = entry;
    requireMatch(owner === bucket && typeof name === 'string' && name.startsWith(prefix) && allowed(name, entry) &&
      /^\d+$/.test(generation) && (typeof generation === 'string' || Number.isSafeInteger(generation)) &&
      /^\d+$/.test(size), 'Hay objetos sin identificar en gs://' + bucket + '. Revisa su contenido.');
    bytes += Number(size);
    return 'gs://' + bucket + '/' + name + '#' + generation;
  });
  return { urls: urls.sort(), bytes };
}

function buildAssets(c, json, buckets, secret) {
  const { project, service, region, builder } = c;
  const sourceBucket = 'run-sources-' + project + '-' + region;
  const prefix = 'services/' + service + '/';
  const image = region + '-docker.pkg.dev/' + project + '/' + repository + '/' + service;
  const repos = json(['artifacts','repositories','list','--location=' + region]);
  const repo = repos.find(r => r.name === repository || r.name.endsWith('/repositories/' + repository));
  const pkg = repo && json(['artifacts','packages','list',...registry(c)])
    .find(p => p.name === service || p.name === repo.name + '/packages/' + service);
  const builds = json(['builds','list',location(c),'--limit=10000',
    '--format=json(serviceAccount,images,status,source.storageSource,createTime)']);
  requireMatch(builds.length < 10000, 'No se pudo comprobar el historial completo de compilaciones.');
  const archives = new Set(), registered = new Set(), unbuilt = [];
  let firstBuild = Infinity, otherBuild = -Infinity;
  for (const build of builds) {
    const own = build.serviceAccount?.split('/').at(-1) === builder;
    const output = build.images?.some(item => item === image || item.startsWith(image + ':') || item.startsWith(image + '@'));
    const src = build.source?.storageSource;
    const input = src?.bucket === sourceBucket && src.object?.startsWith(prefix);
    if (input) registered.add(src.object);
    if (!own && !output && !input) continue;
    requireMatch(['SUCCESS','FAILURE','INTERNAL_ERROR','TIMEOUT','CANCELLED','EXPIRED'].includes(build.status),
      'Hay una compilación pendiente o en curso. Espera a que termine.');
    if (!own) {
      // Un servicio anterior pudo usar este nombre antes de crear la instalación.
      otherBuild = Math.max(otherBuild, Date.parse(build.createTime));
      continue;
    }
    requireMatch(input && output && src.generation, 'Una compilación usa recursos ajenos o compartidos. Revisa Cloud Build.');
    archives.add(src.object + '#' + src.generation);
    firstBuild = Math.min(firstBuild, Date.parse(build.createTime));
  }
  if (pkg) requireMatch(Date.parse(pkg.createTime) >= firstBuild && otherBuild < firstBuild,
    'No se puede atribuir el paquete de imágenes a esta instalación.');
  // Un 403 al resolver la fuente deja un ZIP sin registro en Cloud Build.
  // Nunca atribuirlo automáticamente ni aceptar versiones distintas de una fuente registrada.
  function sourceFile(name, { generation, timeCreated, contentType }) {
    const file = name.slice(prefix.length);
    if (registered.has(name)) return archives.has(name + '#' + generation) && /^[a-zA-Z0-9._-]+\.zip$/.test(file);
    const stamp = /^(\d{10}\.\d{1,7})-[a-f0-9]{32}\.zip$/.exec(file);
    const created = Date.parse(timeCreated), elapsed = created - Date.parse(secret?.createTime);
    if (!stamp || contentType !== 'application/zip' || !(elapsed >= 0 && elapsed <= 15 * 60_000) ||
        Math.abs(created - Number(stamp[1]) * 1000) > 120_000) return false;
    unbuilt.push('gs://' + sourceBucket + '/' + name + '#' + generation);
    return true;
  }
  const sources = buckets.has(sourceBucket) ? files(json, sourceBucket, prefix, sourceFile) : null;
  return { sources: sources?.urls ?? [], unbuilt: unbuilt.sort(), image: pkg ? image : null, imageUpdate: pkg?.updateTime };
}

function permissions(c, json, accounts) {
  const policies = json(['projects','get-iam-policy',c.project]).bindings ?? [];
  let grant = false;
  for (const binding of policies) {
    for (const email of [c.runtime,c.signer,c.builder]) {
      if (!binding.members.includes(member(email))) continue;
      requireMatch(email === c.builder && binding.role === 'roles/run.builder' && !binding.condition,
        'Una cuenta tiene permisos adicionales en el proyecto. Revisa IAM.');
      grant = true;
    }
  }
  const signer = accounts.some(a => a.email === c.signer);
  const roles = signer ? json(['iam','service-accounts','get-iam-policy',c.signer]).bindings ?? [] : [];
  const token = roles.some(b => b.role === 'roles/iam.serviceAccountTokenCreator' &&
    !b.condition && b.members.includes(member(c.runtime)));
  return { grant, token };
}

export function inventory(c, json) {
  const project = json(['projects','describe',c.project]);
  requireMatch(project.projectId === c.project && project.projectNumber && project.lifecycleState === 'ACTIVE',
    'El proyecto no coincide con el perfil o no está activo.');
  const services = json(['run','services','list',location(c)]);
  const service = services.find(s => s.metadata.name === c.service);
  if (service) {
    validateService(c, service);
    requireMatch(service.metadata.uid && service.metadata.generation, 'Falta la identidad del servicio.');
  }
  const revisions = json(['run','revisions','list',location(c)]);
  const jobs = json(['run','jobs','list',location(c)]);
  const others = [...services.filter(s => s !== service), ...jobs,
    ...revisions.filter(r => r.metadata.labels?.['serving.knative.dev/service'] !== c.service)];
  const image = '/' + repository + '/' + c.service;
  const references = ['wsi-' + c.id, image + '@', image + ':', image + '"'];
  for (const other of others) {
    const resource = JSON.stringify(other);
    requireMatch(!references.some(ref => resource.includes(ref)),
      'Otro servicio, revisión o tarea de Cloud Run utiliza recursos de esta instalación.');
  }
  const secret = json(['secrets','list']).find(s => s.name.split('/').at(-1) === c.secret);
  if (secret) requireMatch(secret.labels?.['wsi-install'] === c.id &&
    secret.replication?.userManaged?.replicas?.some(r => r.location === c.region),
    'El secreto pertenece a otra instalación o región.');
  const buckets = new Set(json(['storage','buckets','list','--format=json(name)']).map(b => b.name));
  const accounts = json(['iam','service-accounts','list'])
    .filter(a => [c.runtime,c.signer,c.builder].includes(a.email))
    .map(({email,uniqueId}) => ({email,uniqueId})).sort((a,b) => a.email.localeCompare(b.email));
  requireMatch(accounts.every(a => a.uniqueId), 'No se pueden identificar las cuentas de servicio.');
  const assets = buildAssets(c,json,buckets,secret);
  const iam = permissions(c,json,accounts);
  let bucket = null;
  if (buckets.has(c.bucket)) {
    const meta = json(['storage','buckets','describe','gs://' + c.bucket,'--raw']);
    requireMatch(meta.name === c.bucket && String(meta.projectNumber) === String(project.projectNumber) &&
      meta.location?.toLowerCase() === c.region && meta.generation &&
      (!meta.labels?.['wsi-install'] || meta.labels['wsi-install'] === c.id),
      'El bucket no coincide con la instalación.');
    bucket = { generation: meta.generation, ...files(json,c.bucket,'',name => appFile.test(name)) };
  }
  const state = {
    projectNumber: project.projectNumber,
    service: service ? { uid: service.metadata.uid, generation: service.metadata.generation } : null,
    secret: secret ? { created: secret.createTime, etag: secret.etag } : null,
    accounts, bucket, ...iam, ...assets
  };
  requireMatch(service || secret || !hasResources(state),
    'Sin servicio ni secreto etiquetado no se puede acreditar la propiedad de los recursos restantes.');
  return state;
}

function hasResources(state) {
  return Boolean(state.service || state.secret || state.bucket || state.grant || state.token ||
    state.accounts.length || state.image || state.sources.length);
}

function describe(c, state, log) {
  log('Proyecto ' + c.project + ' · región ' + c.region + ' · instalación ' + c.id);
  log(hasResources(state) ? 'Se retirarán los recursos de esta lista y el perfil local.' :
    'No quedan recursos de esta instalación en Google Cloud. Solo se retirará el perfil local.');
  if (state.service) log('• Cloud Run ' + c.service + ' y todas sus revisiones');
  if (state.image) log('• Imágenes del paquete ' + state.image);
  if (state.sources.length) log('• Archivos de compilación de ' + c.service + ' (' + state.sources.length + ')');
  if (state.unbuilt.length) {
    log('ZIP sin registro en Cloud Build. Comprueba que coincidan con los intentos fallidos de esta instalación.');
    for (const url of state.unbuilt) log('• ' + url);
  }
  if (state.bucket) {
    log('• gs://' + c.bucket + ' · ' + state.bucket.urls.length + ' objetos y versiones · ' +
      (state.bucket.bytes / 1048576).toFixed(2) + ' MiB');
    log('Se perderán las láminas, fotografías, usuarios, carpetas, enlaces y papelera. Guarda un respaldo antes de continuar.');
  }
  if (state.secret) log('• Secreto ' + c.secret + ' con todas sus versiones');
  for (const account of state.accounts) log('• Cuenta de servicio ' + account.email);
  if (state.grant) log('• Permiso run.builder de ' + c.builder);
  if (state.token) log('• Permiso de firma de ' + c.runtime + ' sobre ' + c.signer);
  log('Se conservan el proyecto, las APIs, el repositorio y el bucket compartido de compilaciones.');
}

function remove(c, state, cloud) {
  const removeFiles = urls => {
    if (urls.length) cloud(['storage','rm','--read-paths-from-stdin'],urls.join('\n') + '\n');
  };
  if (state.service) cloud(['run','services','delete',c.service,location(c)]);
  if (state.image) cloud(['artifacts','packages','delete',c.service,...registry(c)]);
  removeFiles(state.sources);
  if (state.bucket) {
    removeFiles(state.bucket.urls);
    // Esta operación falla si se añadieron objetos después de la confirmación.
    cloud(['storage','buckets','delete','gs://' + c.bucket]);
  }
  if (state.grant) cloud(['projects','remove-iam-policy-binding',c.project,
    '--member=' + member(c.builder),'--role=roles/run.builder','--condition=None','--format=none']);
  if (state.token) cloud(['iam','service-accounts','remove-iam-policy-binding',c.signer,
    '--member=' + member(c.runtime),'--role=roles/iam.serviceAccountTokenCreator','--condition=None','--format=none']);
  for (const {email} of state.accounts) cloud(['iam','service-accounts','delete',email]);
  // El secreto etiquetado permite reconocer la instalación en un reintento.
  if (state.secret) cloud(['secrets','delete',c.secret]);
}

export async function uninstall(c, { json, cloud, account, confirm, removeProfile, plan, log = console.log }) {
  const active = account();
  log('Cuenta de Google Cloud: ' + active);
  const state = inventory(c,json);
  describe(c,state,log);
  if (plan) { log('Simulación terminada. No se han hecho cambios.'); return; }
  if (state.unbuilt.length && await confirm('ELIMINAR ZIP ' + c.service) !== 'ELIMINAR ZIP ' + c.service) {
    throw new Error('Desinstalación cancelada. No se han hecho cambios.');
  }
  const phrase = 'ELIMINAR ' + c.bucket;
  if (await confirm(phrase) !== phrase) throw new Error('Desinstalación cancelada. No se han hecho cambios.');
  requireMatch(account() === active && isDeepStrictEqual(state, inventory(c,json)),
    'La cuenta o los recursos cambiaron. Vuelve a consultar el plan.');
  try {
    remove(c,state,cloud);
    requireMatch(!hasResources(inventory(c,json)), 'Todavía hay recursos pendientes.');
    removeProfile();
  } catch (error) {
    throw new Error('Desinstalación incompleta. Se conserva el perfil. Revisa el error y repite el comando. ' + error.message);
  }
  log('Desinstalación verificada. Se retiró el perfil local. Google puede conservar datos según sus políticas de retención.');
}
