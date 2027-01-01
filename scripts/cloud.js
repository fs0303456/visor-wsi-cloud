import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { deployment, resources } from './cloud/resources.js';
import { autoclass } from './cloud/autoclass.js';
import { trash } from './cloud/trash.js';
import { uninstall } from './cloud/uninstall.js';
import { sourceRepo } from './cloud/source.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values, positionals:[action, ...extra] } = parseArgs({ allowPositionals:true, options:{
  perfil:{ type:'string', default:'visor' }, proyecto:{type:'string'}, region:{type:'string'},
  modo:{type:'string'}, bucket:{type:'string'}, servicio:{type:'string'}, usuario:{type:'string'}, plan:{type:'boolean'}
}});
const dir = join(homedir(),'.config','visor-wsi');
const input = createInterface({ input:process.stdin, output:process.stdout });
const temp = mkdtempSync(join(tmpdir(),'visor-wsi-'));
const source = join(temp,'src');
function gcloud(args, data) {
  const result = spawnSync('gcloud', args, { input:data, encoding:'utf8', maxBuffer:16*1024*1024,
    env: { ...process.env, CLOUDSDK_CORE_DISABLE_PROMPTS:'1' } });
  if (result.error) throw new Error('Se requiere Google Cloud CLI en Cloud Shell. ' + result.error.message);
  if (result.status !== 0) throw new Error(data && args[0] === 'secrets' ? 'No se pudo crear el secreto. Revisa permisos y Secret Manager.' :
    result.stderr.trim() || 'Falló gcloud ' + args.slice(0,2).join(' '));
  return result.stdout.trim();
}

async function main() {
  if (extra.length || !['install','update','uninstall','autoclass','trash'].includes(action) || !/^[a-z0-9-]{1,40}$/.test(values.perfil)) throw new Error('Indica una operación y un perfil válido.');
  if ((values.modo !== undefined && !['autoclass','trash'].includes(action)) || (values.bucket !== undefined && action !== 'autoclass')) throw new Error('Opción no admitida en esta operación.');
  const path = join(dir, values.perfil + '.json');
  const original = existsSync(path) ? readFileSync(path,'utf8') : null;
  const saved = original === null ? null : JSON.parse(original);
  if (action === 'autoclass') {
    const explicit = [values.proyecto, values.region, values.servicio, values.bucket];
    let target;
    if (explicit.every(Boolean)) {
      target = { project: values.proyecto, region: values.region, service: values.servicio, bucket: values.bucket };
    } else {
      if (explicit.some(v => v !== undefined) || !saved?.installed) throw new Error('Indica un perfil instalado o los cuatro argumentos --proyecto, --region, --servicio y --bucket.');
      if (saved.origin !== sourceRepo(root).origin()) throw new Error('Abre el repositorio de origen del perfil.');
      target = resources(saved);
    }
    const cloud = args => gcloud([...args, '--project=' + target.project, '--quiet']);
    return autoclass(target, {
      mode: values.modo, plan: values.plan, cloud,
      json: args => JSON.parse(cloud([...args,'--format=json'])),
      account() {
        const user = gcloud(['auth','list','--filter=status:ACTIVE','--format=value(account)']);
        if (!user) throw new Error('Autoriza Google Cloud Shell.');
        return user;
      },
      confirm: phrase => input.question('Confirma escribiendo «' + phrase + '»: ')
    });
  }
  if (action !== 'install' && !saved) throw new Error('Falta el perfil. Recupera su archivo en ' + path);
  if (saved && ((values.proyecto && values.proyecto !== saved.project) || (values.region && values.region !== saved.region) ||
      (values.servicio && values.servicio !== saved.service) || (values.usuario && values.usuario !== saved.username))) {
    throw new Error('El destino difiere del perfil guardado. Para otra instalación usa --perfil otro-nombre.');
  }
  if (action === 'install' && saved?.installed) throw new Error('El perfil ya está instalado. Usa npm run actualizar o selecciona otro perfil.');
  const ask = async (question, value, fallback) => value ?? ((await input.question(question)).trim() || fallback);
  const profile = saved || {
    project: await ask('ID del proyecto con facturación: ',values.proyecto),
    region: await ask('Región de Cloud Run y Storage (ej. europe-west1): ',values.region),
    service: await ask('Nombre del servicio [visor-wsi]: ',values.servicio,'visor-wsi'),
    username: await ask('Usuario de acceso [visor]: ',values.usuario,'visor'),
    id:randomBytes(6).toString('hex')
  };
  const c = resources(profile);
  if (!/^[a-z0-9._-]{3,64}$/.test(profile.username)) throw new Error('Usa de 3 a 64 letras minúsculas, números, puntos, guiones o guiones bajos.');
  const repo = sourceRepo(root);
  const origin = repo.origin();
  if (saved && profile.origin !== origin) throw new Error('El origen de GitHub difiere del perfil. Abre el clon de ' + profile.origin);
  profile.origin = origin;
  const cloud = (args, data) => gcloud([...args,'--project=' + c.project,'--quiet'],data);
  const json = args => JSON.parse(cloud(args.some(arg => arg.startsWith('--format=')) ? args : [...args,'--format=json']));
  const account = () => {
    const active = gcloud(['auth','list','--filter=status:ACTIVE','--format=value(account)']);
    if (!active) throw new Error('Autoriza Google Cloud Shell antes de continuar.');
    return active;
  };
  if (action === 'uninstall') {
    if (process.platform === 'win32') throw new Error('Ejecuta este comando en Google Cloud Shell o Linux con gcloud.');
    const checkProfile = () => {
      if (readFileSync(path,'utf8') !== original) throw new Error('El perfil cambió durante la operación. Revisa ' + path);
    };
    console.log('Perfil local: ' + path + '\nOrigen: ' + origin);
    return uninstall(c, {
      cloud, json, account, plan: values.plan,
      confirm: async phrase => {
        if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Confirma en una terminal interactiva.');
        const reply = await input.question('Para continuar escribe exactamente «' + phrase + '»: ');
        checkProfile();
        return reply;
      },
      removeProfile() { checkProfile(); unlinkSync(path); }
    });
  }
  if (action === 'trash') {
    if (!saved.installed) throw new Error('Termina primero la instalación con npm run instalar.');
    return trash(c, { mode: values.modo, plan: values.plan, cloud, json, account,
      confirm: phrase => input.question('Confirma escribiendo «' + phrase + '»: ') });
  }
  const release = action === 'update' && !values.plan ? repo.newest() : undefined;
  if (release === null) {
    console.log('No hay etiquetas estables v0.6.0 o posteriores en el repositorio de origen. Sin cambios.');
    return;
  }
  const { version, commit } = repo.stage(source,release);
  console.log('Código local o seleccionado: v' + version + ' (' + commit.slice(0,10) + ')');
  console.table({ origen:origin, proyecto:c.project, región:c.region, servicio:c.service, bucket:c.bucket, secreto:c.secret, perfil:path });
  if (values.plan) {
    console.log('Simulación local. Sin llamadas a Google Cloud ni descarga de versiones. Los nombres nuevos son provisionales.');
    return;
  }
  if (process.platform === 'win32') throw new Error('Ejecuta este comando en Google Cloud Shell o Linux con gcloud.');
  const install = action === 'install';
  if (install) {
    console.log('Cuenta de Google Cloud: ' + account());
    console.log('Se crearán recursos facturables y una URL pública protegida por el inicio de sesión del visor.');
    if (await input.question('Confirma escribiendo el ID del proyecto: ') !== c.project) throw new Error('Instalación cancelada.');
    const info = json(['projects','describe',c.project]);
    if (info.projectId !== c.project || info.lifecycleState !== 'ACTIVE') throw new Error('El proyecto no está activo.');
    mkdirSync(dir,{ recursive:true, mode:0o700 });
    if (!saved) writeFileSync(path, JSON.stringify(profile,null,2),{ mode:0o600, flag:'wx' });
  }
  const deploy = deployment(c,{
    cloud, json,
    corsFile(rules) {
      const file = join(temp,'cors.json');
      writeFileSync(file,JSON.stringify(rules));
      return file;
    },
    async saveLogin(user,password) {
      console.log('Usuario: ' + user + '\nContraseña de acceso: ' + password);
      console.log('Guárdala en tu gestor de contraseñas. El instalador no conserva una copia.');
      if (await input.question('Escribe GUARDADA para continuar: ') !== 'GUARDADA') throw new Error('Instalación detenida antes de registrar la contraseña.');
    }
  });
  const url = install ? await deploy.install(source,version,profile.username) : await deploy.update(source,version);
  if (install) writeFileSync(path,JSON.stringify({ ...profile, installed:true },null,2),{ mode:0o600 });
  if (install) console.log('Autoclass opcional · npm run autoclass -- --perfil ' + values.perfil + ' --modo archive --plan');
  console.log('Visor: ' + url + '\nUsuario: ' + profile.username + '\nConserva una copia del perfil ' + path);
}

try { await main(); }
catch (e) { console.error(e.message); process.exitCode=1; }
finally { input.close(); rmSync(temp,{recursive:true,force:true}); }
