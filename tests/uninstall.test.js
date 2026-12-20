import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resources } from '../scripts/cloud/resources.js';
import { uninstall } from '../scripts/cloud/uninstall.js';

const c = resources({ project:'mi-visor-123', region:'europe-west1', service:'microscopio', id:'abcdef234567' });
const source = 'run-sources-' + c.project + '-' + c.region;
const archive = 'services/' + c.service + '/123-abc.zip';
const image = c.region + '-docker.pkg.dev/' + c.project + '/cloud-run-source-deploy/' + c.service;
const repository = 'projects/' + c.project + '/locations/' + c.region + '/repositories/cloud-run-source-deploy';
const secret = { name:'projects/123/secrets/' + c.secret, labels:{'wsi-install':c.id},
  replication:{userManaged:{replicas:[{location:c.region}]}} };
const account = email => 'serviceAccount:' + email;
const name = 'metadata/portal/users.json';
const asset = { name, bucket:c.bucket, size:'1234', generation:'101' };

function fixture() {
  const env = Object.entries({ GCS_PROJECT:c.project, GCS_BUCKET:c.bucket, GCS_UPLOADS_ENABLED:'true', GCS_SIGNER_EMAIL:c.signer })
    .map(([name,value]) => ({name,value}));
  env.push({name:'WSI_AUTH_CONFIG',valueFrom:{secretKeyRef:{name:c.secret,key:'1'}}});
  const other = {metadata:{name:'principal'}};
  const service = {metadata:{name:c.service, uid:'abc', generation:2, labels:{'wsi-install':c.id}},
    spec:{template:{spec:{serviceAccountName:c.runtime,containers:[{env}]}}}};
  const state = {
    services:[other,service], revisions:[], jobs:[], secrets:[structuredClone(secret)],
    buckets:[{name:source},{name:c.bucket},{name:'principal'}],
    meta:{name:c.bucket,projectNumber:'123',location:'EUROPE-WEST1',generation:'10101'},
    files:[{...asset},{...asset,generation:'100'}],
    archives:[{name:archive,bucket:source,size:'500',generation:'201'}],
    packages:[{name:'principal'},{name:c.service,createTime:'2026-01-01T00:01:00Z'}],
    builds:[{serviceAccount:'projects/123/serviceAccounts/' + c.builder, images:[image + ':latest'],
      source:{storageSource:{bucket:source,object:archive,generation:'201'}},
      status:'SUCCESS',createTime:'2026-01-01T00:00:00Z'}],
    accounts:['other',c.runtime,c.signer,c.builder].map((email,i)=>({email,uniqueId:String(i+1)})),
    roles:[{role:'roles/run.builder',members:[account(c.builder),'serviceAccount:other']}],
    signer:[{role:'roles/iam.serviceAccountTokenCreator',members:[account(c.runtime)]}],
    profile:true, log:[], writes:[], confirmations:0
  };
  function json(args) {
    const cmd = args.slice(0,2).join(' ');
    switch(cmd) {
      case 'projects describe': return {projectId:c.project,projectNumber:'123',lifecycleState:'ACTIVE'};
      case 'projects get-iam-policy': return {bindings:state.roles};
      case 'run services': return state.services;
      case 'run revisions': return state.revisions;
      case 'run jobs': return state.jobs;
      case 'secrets list': return state.secrets;
      case 'storage buckets': return args[2] === 'list' ? state.buckets : state.meta;
      case 'storage objects': return args[3] === 'gs://' + c.bucket + '/**' ? state.files : state.archives;
      case 'iam service-accounts': return args[2] === 'list' ? state.accounts : {bindings:state.signer};
      case 'artifacts repositories': return [{name:repository}];
      case 'artifacts packages': return state.packages;
      case 'builds list': return state.builds;
      default: assert.fail(args.join(' '));
    }
  }
  function cloud(args, data) {
    state.writes.push({args,data});
    const cmd = args.slice(0,3).join(' ');
    if (cmd === state.fail) throw new Error('Fallo simulado');
    if (args[0] === 'storage' && args[1] === 'rm') {
      assert.deepEqual(args,['storage','rm','--read-paths-from-stdin']);
      const key = data.startsWith('gs://' + source + '/') ? 'archives' : 'files';
      const expected = state[key].map(x => 'gs://' + x.bucket + '/' + x.name + '#' + x.generation).sort();
      assert.deepEqual(data.trim().split('\n'),expected);
      state[key] = [];
    } else if (cmd === 'run services delete') {
      assert.equal(args[3],c.service);
      state.services = [other];
    } else if (cmd === 'artifacts packages delete') {
      assert.equal(args[3],c.service);
      assert.ok(args.includes('--repository=cloud-run-source-deploy'));
      state.packages = state.packages.filter(p=>p.name !== c.service);
    } else if (cmd === 'storage buckets delete') {
      assert.equal(args[3],'gs://' + c.bucket);
      assert.equal(state.files.length,0);
      state.buckets = state.buckets.filter(b=>b.name !== c.bucket);
    } else if (args[1] === 'remove-iam-policy-binding') {
      assert.equal(args[2],c.project);
      assert.ok(args.includes('--member=' + account(c.builder)));
      state.roles[0].members.shift();
    } else if (cmd === 'iam service-accounts remove-iam-policy-binding') {
      assert.equal(args[3],c.signer);
      state.signer = [];
    } else if (cmd === 'iam service-accounts delete') {
      assert.ok([c.runtime,c.signer,c.builder].includes(args[3]));
      state.accounts = state.accounts.filter(a=>a.email !== args[3]);
    } else if (args[1] === 'delete' && args[0] === 'secrets') {
      assert.equal(args[2],c.secret);
      state.secrets = [];
    } else assert.fail('Orden inesperada ' + cmd);
  }
  const run = options => uninstall(c, {
    account:()=> 'operador', json:args=>structuredClone(json(args)), cloud,
    log:line=>state.log.push(line), removeProfile:()=>{state.profile=false;},
    confirm:phrase=>{ state.confirmations++; assert.equal(phrase,'ELIMINAR ' + c.bucket); return phrase; },
    ...options
  });
  return {state,run};
}

test('El plan consulta los recursos sin borrar, pedir confirmación ni imprimir nombres de archivos', async()=>{
  const {run,state} = fixture();
  await run({plan:true});
  assert.equal(state.confirmations,0);
  assert.equal(state.writes.length,0);
  assert.ok(state.profile);
  assert.ok(state.log.some(line=>line.includes(c.bucket)));
  assert.ok(!state.log.join(' ').includes(name));
});

test('Retira solo la instalación seleccionada, conserva recursos compartidos y tolera un segundo intento', async()=>{
  const {run,state} = fixture();
  await run();
  assert.equal(state.confirmations,1);
  assert.equal(state.profile,false);
  assert.deepEqual(state.services.map(s=>s.metadata.name),['principal']);
  assert.deepEqual(state.accounts.map(a=>a.email),['other']);
  assert.deepEqual(state.packages,[{name:'principal'}]);
  assert.deepEqual(state.buckets,[{name:source},{name:'principal'}]);
  assert.deepEqual(state.roles[0].members,['serviceAccount:other']);
  assert.deepEqual(state.secrets,[]);
  assert.deepEqual(state.archives,[]);
  assert.equal(state.writes.length,11);
  state.profile = true;
  await run();
  assert.equal(state.writes.length,11);
  assert.ok(!state.profile);
});

test('Se detiene antes de borrar ante recursos ajenos, compilaciones activas o falta de identidad', async()=>{
  for (const alter of [
    s=>{s.services[1].metadata.labels={};},
    s=>{s.services[1].spec.template.spec.serviceAccountName='ajena';},
    s=>{s.secrets[0].labels={};},
    s=>{s.meta.projectNumber='999';},
    s=>{s.meta.location='asia-east1';},
    s=>{s.services.pop();s.secrets=[];},
    s=>{s.files.push({...asset,name:'datos-personales.txt'});},
    s=>{s.files.push({...asset,name:'slides/uploads/*.svs'});},
    s=>{s.archives[0].generation='999';},
    s=>{s.builds[0].status='WORKING';},
    s=>{s.builds[0].serviceAccount='other';},
    s=>{s.packages[1].createTime='2020-01-01T00:00:00Z';},
    s=>{s.roles.push({role:'roles/editor',members:[account(c.signer)]});},
    s=>{s.jobs.push({spec:{serviceAccountName:c.runtime}});},
    s=>{s.revisions.push({metadata:{name:'otra'},bucket:c.bucket});},
  ]) {
    const {run,state} = fixture();
    alter(state);
    await assert.rejects(run(),/detenida|perfil no coinciden/);
    assert.equal(state.writes.length,0);
    assert.equal(state.confirmations,0);
    assert.ok(state.profile);
  }
});

test('La confirmación incorrecta y cambios entre el plan y la ejecución no autorizan cambios', async()=>{
  for (const alter of [()=>false,s=>s.files.push({...asset,generation:'102'}),
    s=>++s.services[1].metadata.generation,s=>s.accounts[1].uniqueId='cambiado']) {
    const {run,state} = fixture();
    await assert.rejects(run({confirm:p=>alter(state) ? p : 'sí'}),/cancelada|cambiaron/);
    assert.equal(state.writes.length,0);
    assert.ok(state.profile);
  }
});

test('Un fallo parcial conserva el perfil y el secreto para completar lo pendiente', async()=>{
  const {run,state} = fixture();
  state.fail = 'storage buckets delete';
  await assert.rejects(run(),/incompleta/);
  assert.equal(state.services.length,1);
  assert.ok(state.profile && state.secrets.length);
  state.fail = null;
  await run();
  assert.equal(state.profile,false);
  assert.equal(state.writes.filter(w=>w.args[0]==='run').length,1);
});

test('Instalación rechazada con 403 antes de registrar la compilación. Exige confirmar el ZIP por separado',async()=>{
  const {run,state} = fixture();
  state.services.pop();
  state.packages.pop();
  state.secrets[0].createTime = '2026-01-01T00:00:00Z';
  const stamp = Date.parse('2026-01-01T00:00:08Z')/1000;
  const file = 'services/' + c.service + '/' + stamp + '.813-' + 'a'.repeat(32) + '.zip';
  Object.assign(state.archives[0],{name:file,timeCreated:'2026-01-01T00:00:09Z',contentType:'application/zip'});
  await run({plan:true});
  assert.ok(state.log.some(line=>line.includes(file)));
  await assert.rejects(run({confirm:()=>''}),/cancelada/);
  assert.equal(state.writes.length,0);
  state.archives[0].timeCreated = '2025-12-31T23:59:58Z';
  await assert.rejects(run({plan:true}),/sin identificar/);
  state.archives[0].timeCreated = '2026-01-01T00:00:09Z';
  const questions = [];
  await run({confirm:q=>{questions.push(q);return q;}});
  assert.deepEqual(questions,['ELIMINAR ZIP ' + c.service, 'ELIMINAR ' + c.bucket]);
  assert.equal(state.profile,false);
});

test('No retira el perfil si la cuenta cambia o si la comprobación final detecta un recurso', async()=>{
  const {run,state} = fixture();
  let n = 0;
  await assert.rejects(run({account:()=>String(++n)}),/cambiaron/);
  assert.equal(state.writes.length,0);
  await assert.rejects(run({cloud:()=>{}}),/pendientes/);
  assert.equal(state.profile,true);
});

test('Reconoce una instalación sin servicio por su secreto y admite un bucket vacío', async()=>{
  const {run,state} = fixture();
  state.services.pop();
  state.files = [];
  await run();
  assert.equal(state.profile,false);
  assert.equal(state.writes.filter(w=>w.args[0]==='run').length,0);
  assert.equal(state.buckets.some(b=>b.name===c.bucket),false);
});

test('La CLI exige el perfil local antes de contactar con Google Cloud', t=>{
  const home = mkdtempSync(join(tmpdir(),'visor-test-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  assert.throws(()=>execFileSync(process.execPath,['scripts/cloud.js','uninstall','--plan'],{
    env:{...process.env,HOME:home,USERPROFILE:home},stdio:'pipe'
  }),error=>error.stderr.toString().includes('Falta el perfil'));
});

test('El inventario admite únicamente miniaturas propias con identificador completo', async () => {
  const {state,run} = fixture();
  state.files.push({...state.files[0], name:'metadata/portal/thumbnails/'+'b'.repeat(64)+'.jpg'});
  await run({plan:true});
  state.files.at(-1).name='metadata/portal/thumbnails/otro.jpg';
  await assert.rejects(run({plan:true}), /sin identificar/);
});
