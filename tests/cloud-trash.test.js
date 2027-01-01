import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resources } from '../scripts/cloud/resources.js';
import { trash } from '../scripts/cloud/trash.js';

const c = resources({ project: 'mi-visor-123', region: 'europe-west1', service: 'microscopio', id: 'abcdef234567' });
const url = 'https://microscopio.run.app', first = c.service + '-v0-6-6-abcdef12';

function fixture({ enabled = false, version = first, latest = version, fail } = {}) {
  const calls = [], log = [], bindings = [{ role: 'roles/storage.objectViewer', members: ['serviceAccount:' + c.runtime], condition: { title: 'verificacion' } }];
  const env = Object.entries({ GCS_BUCKET: c.bucket, GCS_PROJECT: c.project, GCS_UPLOADS_ENABLED: 'true', GCS_SIGNER_EMAIL: c.signer,
    GCS_PURGE_ENABLED: String(enabled) }).map(([name, value]) => ({ name, value }));
  env.push({ name: 'WSI_AUTH_CONFIG', valueFrom: { secretKeyRef: { name: c.secret, key: '1' } } });
  const service = { metadata: { name: c.service, labels: { 'wsi-install': c.id } },
    spec: { template: { spec: { serviceAccountName: c.runtime, containers: [{ env }] } } },
    status: { url, latestCreatedRevisionName: latest, latestReadyRevisionName: latest, traffic: [{ revisionName: version, percent: 100 }] } };
  const revisions = { [version]: structuredClone(env) };
  const run = (options = {}) => trash(c, {
    account: () => 'admin@example.org', log: text => log.push(text), confirm: async phrase => phrase,
    check(address) { if (address === fail) throw new Error('No responde'); },
    json(args) {
      switch (args.slice(0, 3).join(' ')) {
        case 'run services describe': return structuredClone(service);
        case 'run revisions describe': return { spec: { containers: [{ env: revisions[args[3]] }] } };
        case 'storage buckets get-iam-policy': return { bindings: structuredClone(bindings) };
        case 'storage buckets describe': return { softDeletePolicy: { retentionDurationSeconds: '604800' } };
        default: assert.fail(args.join(' '));
      }
    },
    cloud(args) {
      calls.push(args);
      const flag = name => args.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
      if (args[2] === 'add-iam-policy-binding') bindings.push({ role: flag('role'), members: [flag('member')], condition: { title: flag('condition').split('title=')[1] } });
      if (args[2] === 'remove-iam-policy-binding') bindings.splice(1);
      if (args[2] === 'update') {
        const name = c.service + '-' + flag('revision-suffix');
        Object.assign(service.status, { latestCreatedRevisionName: name, latestReadyRevisionName: name });
        service.status.traffic.push({ tag: flag('tag'), revisionName: name, url: 'https://test.run.app' });
        env.find(e => e.name === 'GCS_PURGE_ENABLED').value = flag('update-env-vars').split('=')[1];
        revisions[name] = structuredClone(env);
      }
      if (args[2] === 'update-traffic' && flag('to-revisions')) service.status.traffic = [{ revisionName: flag('to-revisions').split('=')[0], percent: 100 }];
    },
    ...options,
  });
  return { run, calls, log, service };
}

test('Consultar y simular no cambian nada', async () => {
  const f = fixture();
  await f.run();
  await f.run({ mode: 'activar', plan: true });
  await assert.rejects(f.run({ mode: 'activar', confirm: async () => '' }), /Cancelado/);
  await assert.rejects(f.run({ mode: 'borrar' }), /estado, activar/);
  assert.deepEqual(f.calls, []);
  assert.match(f.log.join('\n'), /desactivado[\s\S]*7 días/);
});

test('Activar limita el permiso a las cargas y conserva la versión para futuras actualizaciones', async () => {
  const f = fixture();
  await f.run({ mode: 'activar' });
  const [grant, update, traffic] = f.calls;
  assert.ok(grant.includes('--role=roles/storage.objectUser') && grant.includes('--member=serviceAccount:' + c.runtime));
  assert.ok(grant.some(a => a.includes("/objects/slides/uploads/'")));
  assert.match(update.join(' '), /run services update .*--revision-suffix=v0-6-6-[a-f0-9]{8} --no-traffic .*GCS_PURGE_ENABLED=true/);
  assert.match(traffic.join(' '), /--to-revisions=microscopio-v0-6-6-/);
  const count = f.calls.length;
  await f.run({ mode: 'activar' });
  assert.equal(f.calls.length, count);
  await f.run({ mode: 'desactivar' });
  assert.match(f.calls.at(-1).join(' '), /remove-iam-policy-binding/);
  assert.match(f.log.at(-1), /desactivado/);
});

test('No activa sobre versiones anteriores ni a partir de una actualización fallida', async () => {
  const old = fixture({ version: c.service + '-v0-6-5-abcdef12' });
  await assert.rejects(old.run({ mode: 'activar' }), /npm run actualizar/);
  assert.deepEqual(old.calls, []);
  const pending = fixture({ latest: c.service + '-v0-6-7-abcdef12' });
  await assert.rejects(pending.run({ mode: 'activar' }), /otra versión/);
  assert.ok(pending.calls.every(a => a[0] !== 'run'));
});

test('Si falla la comprobación vuelve a la revisión anterior y se puede reintentar', async () => {
  const f = fixture({ fail: url });
  await assert.rejects(f.run({ mode: 'activar' }), /Tráfico devuelto/);
  assert.equal(f.service.status.traffic[0].revisionName, first);
  await f.run();
  assert.match(f.log.join('\n'), /configuración incompleta/);
  await f.run({ mode: 'activar', check() {} });
  assert.match(f.log.at(-1), /activado/);
});
