import { generateWebCredentials } from '../../server/web-auth.js';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

export function resources({ project, region, service, id }) {
  if (![project,region,service,id].every(value => typeof value === 'string') ||
      !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
      !/^[a-z]+(?:-[a-z]+)+[0-9]+$/.test(region) ||
      !/^[a-z](?:[a-z0-9-]{0,28}[a-z0-9])?$/.test(service) ||
      !/^[a-f0-9]{12}$/.test(id)) throw new Error('Revisa el ID de proyecto, región, nombre del servicio y perfil.');
  const prefix = 'wsi-' + id, account = role => prefix + '-' + role + '@' + project + '.iam.gserviceaccount.com';
  return { project, region, service, id, bucket: project + '-' + prefix, secret: prefix + '-auth',
    runtime: account('run'), signer: account('sign'), builder: account('build') };
}

export function validateService(c, service) {
  const spec = service?.spec?.template?.spec, env = Object.fromEntries(
    (spec?.containers?.[0]?.env || []).map(e => [e.name, e]));
  const ref = env.WSI_AUTH_CONFIG?.valueFrom?.secretKeyRef;
  if (service?.metadata?.labels?.['wsi-install'] !== c.id || spec?.serviceAccountName !== c.runtime ||
      env.GCS_PROJECT?.value !== c.project || env.GCS_BUCKET?.value !== c.bucket ||
      env.GCS_SIGNER_EMAIL?.value !== c.signer || env.GCS_UPLOADS_ENABLED?.value !== 'true' ||
      ref?.name !== c.secret || !ref.key) {
    throw new Error('El servicio y el perfil no coinciden. No se sobrescribirá otra instalación.');
  }
}

// Permisos de Storage limitados a una ruta del bucket de la instalación.
export const pathCondition = (c, path, title) => "--condition=expression=resource.name.startsWith('projects/_/buckets/" +
  c.bucket + "/objects/" + path + "'),title=" + title;

export async function checkEndpoint(url) {
  if (!/^https:\/\/[a-z0-9.-]+\.run\.app$/.test(url)) throw new Error('URL de Cloud Run no válida.');
  const get = path => fetch(url + path, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  for (let i = 0; i < 6; i++) {
    try {
      // El frontal de Cloud Run puede devolver 404 en /healthz sin llegar al contenedor.
      const auth = await get('/auth/status');
      const status = await auth.json();
      const cases = await get('/api/cases');
      await cases.body?.cancel();
      if (auth.ok && status.enabled === true &&
          status.authenticated === false && cases.status === 401) return;
    } catch { /* La URL de una etiqueta nueva puede tardar en responder. */ }
    if (i < 5) await wait(3000);
  }
  throw new Error('No se confirmó el arranque y la protección del catálogo en ' + url);
}

export function deployment(c, { cloud, json, check = checkEndpoint, corsFile, saveLogin, log = console.log, sleep = wait }) {
  const { project, region, service, id, runtime, signer, builder, bucket, secret } = c;
  const location = '--region=' + region;
  const describe = () => json(['run', 'services', 'describe', service, location]);
  const member = email => '--member=serviceAccount:' + email;
  const gs = 'gs://' + bucket;
  let builderReadyAt = 0;

  async function grant(args) {
    for (let n = 0; ; n++) {
      try { cloud([...args, '--format=none']); return; }
      catch (error) {
        if (n >= 4 || !/does not exist|not found|conflict|concurrent/i.test(error.message)) throw error;
        await wait(3000 * (n + 1));
      }
    }
  }

  async function provision(username) {
    log('Habilitando APIs y comprobando el destino…');
    cloud(['services','enable', ...['serviceusage','cloudresourcemanager','iam','iamcredentials','storage',
      'cloudbuild','artifactregistry','secretmanager','run'].map(api => api + '.googleapis.com')]);
    const existing = json(['run','services','list',location]).find(s => s.metadata.name === service);
    if (existing) validateService(c, describe());

    const info = json(['projects','describe',project]);
    const buckets = json(['storage','buckets','list','--format=json(name)']);
    if (!buckets.some(b => b.name === bucket)) {
      cloud(['storage','buckets','create',gs,'--location=' + region,'--uniform-bucket-level-access','--public-access-prevention']);
    }
    const meta = json(['storage','buckets','describe',gs,'--raw']);
    if (!info.projectNumber || String(meta.projectNumber) !== String(info.projectNumber) || meta.location.toLowerCase() !== region ||
        meta.iamConfiguration?.publicAccessPrevention !== 'enforced' || !meta.iamConfiguration?.uniformBucketLevelAccess?.enabled) {
      throw new Error('El bucket no pertenece al proyecto o no cumple los requisitos de ubicación y privacidad.');
    }

    log('Configurando permisos y acceso…');
    const accounts = json(['iam','service-accounts','list']);
    for (const email of [runtime, signer, builder]) {
      if (!accounts.some(a => a.email === email)) cloud(['iam','service-accounts','create',email.split('@')[0]]);
    }
    await grant(['projects','add-iam-policy-binding',project,member(builder),'--role=roles/run.builder','--condition=None']);
    // El permiso puede tardar en llegar a Storage. El resto de la instalación cuenta para esta espera.
    if (!accounts.some(a => a.email === builder)) builderReadyAt = Date.now() + 120_000;
    await grant(['iam','service-accounts','add-iam-policy-binding',signer,member(runtime),
      '--role=roles/iam.serviceAccountTokenCreator','--condition=None']);
    const bucketGrant = (email, role, path, title) => grant(['storage','buckets','add-iam-policy-binding',gs,
      member(email),'--role=roles/storage.' + role, pathCondition(c, path, title)]);
    await bucketGrant(signer,'objectViewer','slides/uploads/','lectura');
    await bucketGrant(runtime,'objectCreator','slides/uploads/','carga');
    await bucketGrant(runtime,'objectViewer','slides/uploads/','verificacion');
    await bucketGrant(runtime,'objectUser','metadata/portal/','catalogo');

    const found = json(['secrets','list']).find(s => s.name.split('/').at(-1) === secret);
    if (!found) {
      if (existing) throw new Error('Falta el secreto del servicio. Revisa Secret Manager.');
      const login = await generateWebCredentials({ username });
      await saveLogin(login.username, login.password);
      cloud(['secrets','create',secret,'--replication-policy=user-managed','--locations=' + region,
        '--labels=wsi-install=' + id,'--data-file=-'], JSON.stringify(login.config));
    } else if (found.labels?.['wsi-install'] !== id) throw new Error('El secreto pertenece a otra instalación.');
    await grant(['secrets','add-iam-policy-binding',secret,member(runtime),'--role=roles/secretmanager.secretAccessor','--condition=None']);
    return existing ? describe() : null;
  }

  const launch = async (source, version, suffix, options, before) => {
    const remaining = builderReadyAt - Date.now();
    function checkDestination() {
      const live = json(['run','services','list',location]).find(s => s.metadata.name === service);
      if (live) validateService(c,live);
      if (Boolean(live) !== Boolean(before) || live?.metadata.uid !== before?.metadata.uid ||
          live?.metadata.generation !== before?.metadata.generation) {
        throw new Error('El servicio cambió mientras se esperaba a Google Cloud. Revisa el destino antes de reintentar.');
      }
    }
    if (remaining > 0) {
      log('Esperando la propagación de permisos de la nueva cuenta de compilación (' + Math.ceil(remaining/1000) + ' s)…');
      await sleep(remaining);
      checkDestination();
    }
    log('Compilando y desplegando ' + version + ' en Cloud Run…');
    const args = ['run','deploy',service,location,'--source=' + source,'--revision-suffix=' + suffix,
      '--build-service-account=projects/' + project + '/serviceAccounts/' + builder, ...options];
    const delays = [30, 60, 90, 120];
    const target = '/buckets/run-sources-' + project + '-' + region + '/objects/services/' + service + '/';
    for (const seconds of [...delays, 0]) {
      try { cloud(args); break; }
      catch (error) {
        // Cloud Build rechazó la solicitud antes de crear una compilación. No repetir otros fallos.
        const text = error.message;
        if (!/invalid build request.*could not resolve source.*403/is.test(text) ||
            !text.includes('storage.objects.get') || !text.includes(builder) || !text.includes(target)) throw error;
        if (!seconds) throw new Error('La cuenta de compilación sigue sin poder leer el ZIP. Comprueba roles/run.builder y las políticas de Storage. ' + text);
        log('Google aún no permite leer el ZIP de compilación. Nuevo intento en ' + seconds + ' s.');
        await sleep(seconds * 1000);
        checkDestination();
      }
    }
    const result = describe();
    validateService(c, result);
    if (result.status.latestReadyRevisionName !== service + '-' + suffix) throw new Error('La revisión esperada no está lista.');
    return result;
  };

  async function install(source, version, username) {
    const existing = await provision(username);
    const current = existing?.status?.latestReadyRevisionName ? existing : await launch(source, version, revision(version), [
      '--service-account=' + runtime, '--allow-unauthenticated','--cpu=1','--memory=512Mi','--min-instances=0',
      '--max-instances=2','--concurrency=20','--timeout=120','--port=8080','--update-labels=wsi-install=' + id,
      '--set-secrets=WSI_AUTH_CONFIG=' + secret + ':1',
      '--set-env-vars=GCS_PROJECT=' + project + ',GCS_BUCKET=' + bucket + ',GCS_REGION=' + region +
        ',GCS_SIGNER_EMAIL=' + signer + ',GCS_UPLOADS_ENABLED=true,GCS_PURGE_ENABLED=false,SIGNED_URL_MINUTES=30'
    ], existing);
    const url = current.status.url;
    if (!/^https:\/\/[a-z0-9.-]+\.run\.app$/.test(url)) throw new Error('URL de Cloud Run no válida.');
    const origins = [url];
    const urls = JSON.parse(current.metadata.annotations?.['run.googleapis.com/urls'] || '[]');
    for (const alt of urls) if (/^https:\/\/[a-z0-9.-]+\.run\.app$/.test(alt) && !origins.includes(alt)) origins.push(alt);
    const readCors = () => json(['storage','buckets','describe',gs,'--raw']).cors ?? [];
    const method = ['GET','HEAD','PUT'];
    const responseHeader = ['Content-Type','Content-Length','Content-Range','Accept-Ranges','ETag','Range'];
    const covers = (rules, origin) => rules.some(rule => rule.origin?.includes(origin) &&
      method.every(value => rule.method?.includes(value)) &&
      responseHeader.every(value => rule.responseHeader?.some(h => h.toLowerCase() === value.toLowerCase())));
    const rules = readCors();
    const missing = origins.filter(origin => !covers(rules, origin));
    if (missing.length) {
      log('Configurando lectura parcial de láminas desde el visor…');
      cloud(['storage','buckets','update',gs,'--cors-file=' + corsFile([
        ...rules, { origin: missing, method, maxAgeSeconds:3600, responseHeader }
      ])]);
    }
    const saved = readCors();
    if (!origins.every(origin => covers(saved, origin))) throw new Error('Storage no confirmó CORS para las URL del visor. Repite npm run instalar con el mismo perfil.');
    await check(url);
    return url;
  }

  function activeRevision() {
    const before = describe();
    validateService(c, before);
    const previous = before.status.traffic.find(t => t.percent === 100)?.revisionName;
    if (!previous) throw new Error('Hay tráfico dividido o indeterminado. Revisa las revisiones en Cloud Run.');
    const parts = previous.slice(service.length + 1).match(/^v(\d+)-(\d+)-(\d+)-/);
    if (!parts) throw new Error('No se reconoce la versión activa. Revisa el servicio antes de actualizar.');
    return { before, previous, active: parts.slice(1).join('.') };
  }

  async function update(source, version) {
    const { before, previous, active } = activeRevision();
    if (compareVersions(version, active) <= 0) {
      log('Ya se ejecuta una versión igual o posterior. No se hicieron cambios.');
      return before.status.url;
    }
    return promote(version, { before, previous }, (suffix, options) => launch(source, version, suffix, options, before));
  }

  // Cambia la configuración sin recompilar. Conserva la versión en el nombre de la revisión,
  // porque las actualizaciones siguientes la leen de ahí.
  async function reconfigure(options) {
    const { before, previous, active } = activeRevision();
    // La nueva revisión parte de la última creada, que puede ser una actualización fallida con otro código.
    if (!before.status.latestCreatedRevisionName?.startsWith(service + '-v' + active.replaceAll('.','-') + '-')) {
      throw new Error('La última revisión creada es de otra versión. Ejecuta npm run actualizar antes de cambiar la configuración.');
    }
    return promote(active, { before, previous }, (suffix, extra) => {
      cloud(['run','services','update',service,location,'--revision-suffix=' + suffix, ...extra, ...options]);
      const result = describe();
      validateService(c, result);
      if (result.status.latestReadyRevisionName !== service + '-' + suffix) throw new Error('La revisión esperada no está lista.');
      return result;
    });
  }

  // Comprueba la revisión nueva sin tráfico, la activa y vuelve a la anterior si falla.
  async function promote(version, { before, previous }, create) {
    const suffix = revision(version), tag = 'test-' + suffix.slice(-8), name = service + '-' + suffix;
    const traffic = ['run','services','update-traffic',service,location];
    log('Revisión anterior: ' + previous);
    const candidate = await create(suffix, ['--no-traffic','--tag=' + tag]);
    try {
      const probe = candidate.status.traffic.find(t => t.tag === tag && t.revisionName === name);
      if (!probe?.url) throw new Error('No se encontró la URL de prueba.');
      await check(probe.url);
      const active = describe();
      if (!active.status.traffic.some(t => t.percent === 100 && t.revisionName === previous) ||
          active.status.latestReadyRevisionName !== name) throw new Error('Otra operación cambió el servicio.');
      cloud([...traffic,'--to-revisions=' + name + '=100']);
      try { await check(before.status.url); }
      catch (error) {
        cloud([...traffic,'--to-revisions=' + previous + '=100']);
        throw new Error('Falló la comprobación final. Tráfico devuelto a ' + previous + '. ' + error.message);
      }
    } finally {
      try { cloud([...traffic,'--remove-tags=' + tag]); }
      catch { log('Retira la etiqueta temporal ' + tag + ' desde Cloud Run.'); }
    }
    return before.status.url;
  }
  return { install, update, activeRevision, reconfigure };
}

function revision(version) {
  return 'v' + version.replaceAll('.', '-') + '-' + randomBytes(4).toString('hex');
}

export function compareVersions(left, right) {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
