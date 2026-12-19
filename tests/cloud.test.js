import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkEndpoint, deployment, resources } from '../scripts/cloud/resources.js';
import { sourceRepo } from '../scripts/cloud/source.js';
import { parseWebConfig } from '../server/web-auth.js';

const cfg = resources({ project:'mi-visor-123',region:'europe-west1',service:'microscopio',id:'abcdef234567' });
const url = 'https://microscopio.run.app';
const previous = cfg.service + '-v0-6-0-abcdef12';
function fixture(fail, failures = []) {
  const calls = [], probes = [], secrets = [], log = [];
  const env = Object.entries({GCS_BUCKET:cfg.bucket,GCS_PROJECT:cfg.project,GCS_UPLOADS_ENABLED:'true',GCS_SIGNER_EMAIL:cfg.signer})
    .map(([name,value])=>({name,value}));
  env.push({name:'WSI_AUTH_CONFIG',valueFrom:{secretKeyRef:{name:cfg.secret,key:'1'}}});
  const service = { metadata:{name:cfg.service,labels:{'wsi-install':cfg.id}},
    spec:{template:{spec:{serviceAccountName:cfg.runtime,containers:[{env}]}}},
    status:{url,traffic:[{revisionName:previous,percent:100}]} };
  const sleeps = [];
  let rules, password;
  const api = deployment(cfg, {
    log:message => log.push(message),
    sleep:async ms=>sleeps.push(ms),
    saveLogin(user,pass) { assert.equal(user,'docencia'); password = pass; },
    corsFile(value) { rules = value; return '/tmp/cors.json'; },
    check(address) { probes.push(address); if (address === fail) throw new Error('No responde'); },
    json(args) {
      switch(args.slice(0,3).join(' ')) {
        case 'run services describe': return structuredClone(service);
        case 'run services list': return [];
        case 'storage buckets list': return [];
        case 'storage buckets describe': return {projectNumber:'123',location:'EUROPE-WEST1',cors:fail === 'cors' ? [] : rules,
          iamConfiguration:{publicAccessPrevention:'enforced',uniformBucketLevelAccess:{enabled:true}}};
        case 'iam service-accounts list': return [];
        case 'secrets list': return [];
        case 'projects describe mi-visor-123': return {projectNumber:'123'};
        default: assert.fail(args.join(' '));
      }
    },
    cloud(args,data) {
      calls.push(args);
      if (data) secrets.push(data);
      if (args[1] === 'deploy') {
        if (failures.length) throw new Error(failures.shift());
        const flag = key => args.find(a => a.startsWith('--'+key+'='))?.split('=')[1];
        const name = cfg.service + '-' + flag('revision-suffix');
        service.status.latestReadyRevisionName = name;
        if (flag('tag')) service.status.traffic.push({tag:flag('tag'),revisionName:name,url:'https://test.run.app'});
      }
    }
  });
  return { api, service, calls, probes, secrets, log, sleeps, rules:()=>rules, password:()=>password };
}

test('Instala en un proyecto independiente con secreto por stdin, CORS acotado y bucket privado',async()=>{
  const f = fixture();
  assert.equal(await f.api.install('/tmp/src','0.6.0','docencia'),url);
  const commands = f.calls.map(a=>a.join(' ')).join('\n');
  assert.match(commands,/--uniform-bucket-level-access --public-access-prevention/);
  assert.match(commands,/--set-secrets=WSI_AUTH_CONFIG=wsi-abcdef234567-auth:1/);
  assert.match(commands,/GCS_PURGE_ENABLED=false/);
  assert.equal(parseWebConfig(f.secrets[0],true).username,'docencia');
  assert.ok(!JSON.stringify([f.calls,f.secrets,f.log]).includes(f.password()));
  assert.deepEqual(f.rules()[0].origin,[url]);
  assert.ok(f.rules()[0].method.includes('PUT'));
  assert.throws(()=>resources({...cfg,project:'--otro'}));
});

const denied = 'INVALID_ARGUMENT: Invalid build request. could not resolve source: googleapi: Error 403: ' +
  cfg.builder + ' does not have storage.objects.get access on //storage.googleapis.com/projects/_/buckets/run-sources-' +
  cfg.project + '-' + cfg.region + '/objects/services/' + cfg.service + '/123.zip';

test('Espera a IAM y reintenta el 403 del ZIP sin volver a crear secretos ni ampliar permisos', async()=>{
  const f = fixture(null,[denied,denied]);
  await f.api.install('src','0.6.2','docencia');
  assert.ok(f.sleeps[0]>0 && f.sleeps[0]<=120000);
  assert.deepEqual(f.sleeps.slice(1),[30000,60000]);
  assert.equal(f.secrets.length,1);
  const attempts = f.calls.filter(a=>a[1]==='deploy');
  assert.deepEqual(attempts,[attempts[0],attempts[0],attempts[0]]);
  assert.equal(f.calls.filter(a=>a[0]==='projects' && a[1]==='add-iam-policy-binding').length,1);
});

test('Limita los intentos y no reintenta otros errores ni permisos sobre otro servicio',async()=>{
  for (const message of [denied.replace(cfg.builder,'otra'), denied.replace('/services/','/otro/'), 'Build failed: 403']) {
    const f = fixture(null,[message]);
    await assert.rejects(f.api.install('src','0.6.2','docencia'),/403/);
    assert.equal(f.calls.filter(a=>a[1]==='deploy').length,1);
  }
  const f = fixture(null,Array(6).fill(denied));
  await assert.rejects(f.api.install('src','0.6.2','docencia'),/roles\/run.builder/);
  assert.equal(f.calls.filter(a=>a[1]==='deploy').length,5);
});

test('Comprueba el servicio aun si el frontal devuelve 404 en /healthz', async t=>{
  const requests = [];
  t.mock.method(globalThis,'fetch',async address=>{
    requests.push(address);
    if (address.endsWith('/auth/status')) return Response.json({enabled:true,authenticated:false});
    return new Response(null,{status:address.endsWith('/api/cases') ? 401 : 404});
  });
  await checkEndpoint(url);
  assert.deepEqual(requests,[url+'/auth/status',url+'/api/cases']);
});

test('Configura ambas URL antes de probar la web y detecta si Storage no guarda CORS',async()=>{
  const f = fixture(url);
  f.service.metadata.annotations = {'run.googleapis.com/urls':JSON.stringify([url,'https://otro.run.app'])};
  await assert.rejects(f.api.install('src','0.6.0','docencia'),/No responde/);
  assert.deepEqual(f.rules()[0].origin,[url,'https://otro.run.app']);
  await assert.rejects(fixture('cors').api.install('src','0.6.0','docencia'),/no confirmó CORS/);
});

test('Actualiza únicamente el código y conserva recursos, secretos y accesos',async()=>{
  const f = fixture();
  await f.api.update('src','0.6.0');
  assert.deepEqual(f.calls,[]);
  await f.api.update('src','0.7.0');
  assert.deepEqual(f.probes,['https://test.run.app',url]);
  assert.ok(f.calls[0].includes('--no-traffic'));
  assert.match(f.calls[1].join(' '),/--to-revisions=microscopio-v0-7-0-[a-f0-9]+=100/);
  assert.ok(f.calls.every(a=>a[0]==='run'));
  assert.doesNotMatch(JSON.stringify(f.calls),/env-vars|secrets|unauthenticated|--service-account=/);
});

test('Aborta si cambia el bucket, falla el ensayo o aparece tráfico dividido',async()=>{
  const f = fixture();
  f.service.spec.template.spec.containers[0].env[0].value = 'ajeno';
  await assert.rejects(f.api.update('src','0.7.0'),/no coinciden/);
  assert.equal(f.calls.length,0);
  const g = fixture('https://test.run.app');
  await assert.rejects(g.api.update('src','0.7.0'),/No responde/);
  assert.doesNotMatch(JSON.stringify(g.calls),/--to-revisions/);
  const h = fixture();
  h.service.status.traffic[0].percent=40;
  await assert.rejects(h.api.update('src','0.7.0'),/dividido/);
  assert.equal(h.calls.length,0);
});

test('Vuelve a la revisión previa tras un fallo de la URL principal',async()=>{
  const f = fixture(url);
  await assert.rejects(f.api.update('src','0.7.0'),/Tráfico devuelto/);
  assert.ok(f.calls[2].includes('--to-revisions=' + previous + '=100'));
  assert.match(f.calls.at(-1).join(' '),/--remove-tags=/);
});

test('Git elige la última versión estable anotada y omite datos locales sin modificar el clon',t=>{
  const dir = mkdtempSync(join(tmpdir(),'prueba-visor-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const repo = join(dir,'origen'), local = join(dir,'local'), stage = join(dir,'stage');
  mkdirSync(repo);
  const git = (...args)=>execFileSync('git',args,{cwd:repo,stdio:'pipe'});
  git('init','-b','main');
  git('config','user.name','Pruebas');
  git('config','user.email','test@example.org');
  git('config','commit.gpgsign','false');
  for (const name of ['Dockerfile','.dockerignore','.gcloudignore','vite.config.js','package.json','package-lock.json','.env']) {
    writeFileSync(join(repo,name),'{"version":"0.10.0"}');
  }
  mkdirSync(join(repo,'viewer'));
  writeFileSync(join(repo,'viewer/app.js'),'// visor');
  writeFileSync(join(repo,'viewer/checksum.worker.js'),'// worker');
  writeFileSync(join(repo,'viewer/test.svs'),'privado');
  git('add','-f','.');
  git('commit','-m','base');
  git('clone','--no-tags',repo,local);
  git('tag','v0.9.0');
  git('tag','-a','v0.10.0','-m','Versión');
  git('tag','v1.0.0-beta');
  const source = sourceRepo(local), release=source.newest();
  assert.equal(release.version,'0.10.0');
  source.stage(stage,release);
  assert.equal(readFileSync(join(stage,'viewer/app.js'),'utf8'),'// visor');
  assert.ok(existsSync(join(stage,'viewer/checksum.worker.js')));
  assert.equal(readFileSync(join(stage,'data/cases.json'),'utf8').trim(),'[]');
  assert.ok(!existsSync(join(stage,'.env')) && !existsSync(join(stage,'viewer/test.svs')));
});
