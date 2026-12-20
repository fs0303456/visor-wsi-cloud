import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoclass } from '../scripts/cloud/autoclass.js';
import { resources } from '../scripts/cloud/resources.js';

const target = resources({ project: 'project-test', region: 'europe-west1', service: 'visor', id: 'abc123abc123' });
function fixture() {
  const c = target, calls = [];
  const bucket = { name:c.bucket, location:c.region, generation:'31', metageneration:'1', projectNumber:'123' };
  const env = Object.entries({ GCS_BUCKET:c.bucket, GCS_PROJECT:c.project, GCS_UPLOADS_ENABLED:'true',
    GCS_SIGNER_EMAIL:c.signer }).map(([name,value]) => ({name,value}));
  env.push({name:'WSI_AUTH_CONFIG', valueFrom:{secretKeyRef:{name:c.secret,key:'1'}}});
  const svc = {metadata:{name:c.service,uid:'uid',generation:3,labels:{'wsi-install':c.id}},
    spec:{template:{spec:{serviceAccountName:c.runtime,containers:[{env}]}}}};
  const run = (options={}, dest=c) => autoclass(dest,{
    json: ([cmd]) => ({projects:{projectId:c.project,projectNumber:'123'},run:svc,storage:bucket})[cmd],
    cloud: args => {
      calls.push(args);
      bucket.autoclass = {enabled:args.includes('--enable-autoclass'), terminalStorageClass:args.at(-1).split('=')[1]};
    },
    account: () => 'test', log: () => {}, confirm: phrase => phrase, ...options,
  });
  return {run, calls, bucket, svc};
}

test('Autoclass consulta, simula y aplica solo los cambios confirmados al bucket del visor', async () => {
  const {run,calls} = fixture();
  await run();
  await run({mode:'archive',plan:true});
  await assert.rejects(run({mode:'archive',confirm:()=>''}), /Cancelado/);
  assert.equal(calls.length,0);
  await run({mode:'archive'});
  await run({mode:'archive'});
  await run({mode:'nearline'});
  await run({mode:'desactivar'});
  assert.deepEqual(calls.map(args=>args.at(-1)),['--autoclass-terminal-storage-class=ARCHIVE',
    '--autoclass-terminal-storage-class=NEARLINE','--no-enable-autoclass']);
  assert.ok(calls.every(args=>args[3]==='gs://'+target.bucket));
});

test('Autoclass rechaza destinos incorrectos, reglas incompatibles y cambios concurrentes', async () => {
  const {run,calls,bucket,svc} = fixture();
  await assert.rejects(run({mode:'archive'}, {...target,id:undefined,bucket:'otro'}));
  await assert.rejects(run({mode:'archive',confirm:phrase=>{bucket.metageneration='2';return phrase;}}));
  bucket.lifecycle={rule:[{action:{type:'SetStorageClass'}}]};
  await assert.rejects(run({mode:'nearline'}), /incompatibles/);
  delete bucket.lifecycle;
  svc.metadata.labels={};
  await assert.rejects(run({mode:'archive'}));
  assert.equal(calls.length,0);
  await run({mode:'archive'}, {...target,id:undefined});
  assert.equal(calls.length,1);
});
