import { compareVersions, deployment, pathCondition } from './resources.js';

const uploads = 'slides/uploads/', title = 'borrado', role = 'roles/storage.objectUser';

// El visor solo puede vaciar la papelera si el servicio lo permite y su cuenta puede borrar las cargas.
// El permiso se limita a slides/uploads/. El servidor reserva la operación a la cuenta inicial.
export async function trash(c, { mode = 'estado', plan, json, cloud, account, confirm, check, log = console.log }) {
  if (!['estado','activar','desactivar'].includes(mode)) throw new Error('Usa estado, activar o desactivar.');
  const gs = 'gs://' + c.bucket, member = 'serviceAccount:' + c.runtime;
  const service = deployment(c, { cloud, json, check, log });
  function inspect() {
    const { previous, active } = service.activeRevision();
    // Leer la revisión con tráfico: tras una activación fallida difiere de la plantilla del servicio.
    const serving = json(['run','revisions','describe',previous,'--region=' + c.region]);
    const env = serving.spec.containers[0].env.find(e => e.name === 'GCS_PURGE_ENABLED');
    const granted = (json(['storage','buckets','get-iam-policy',gs]).bindings ?? []).some(b => b.role === role &&
      b.condition?.title === title && b.members.includes(member));
    return { user: account(), version: active, revision: previous, enabled: env?.value === 'true', granted };
  }
  const before = inspect();
  log([before.user, c.project, c.region, c.service, gs, 'v' + before.version].join(' · '));
  log('Borrado definitivo · ' + (before.enabled && before.granted ? 'activado' : before.enabled || before.granted ? 'configuración incompleta' : 'desactivado'));
  const retention = Number(json(['storage','buckets','describe',gs,'--raw']).softDeletePolicy?.retentionDurationSeconds ?? 0);
  log(retention ? 'Google conserva y cobra lo borrado durante ' + Math.round(retention / 86400) + ' días más. Mientras tanto se puede recuperar desde Storage.' :
    'El bucket no tiene borrado recuperable. Lo que se vacíe no se podrá recuperar.');
  const on = mode === 'activar';
  if (mode === 'estado' || (before.enabled === on && before.granted === on)) return log('Sin cambios.');
  if (on && compareVersions(before.version, '0.6.6') < 0) throw new Error('Actualiza primero el visor con npm run actualizar.');
  log(on ? 'La cuenta inicial podrá vaciar la papelera. Se eliminarán las láminas y fotografías que contenga en ese momento.' :
    'La papelera seguirá permitiendo restaurar, sin liberar espacio.');
  if (plan) return log('Simulación terminada. Sin cambios.');
  const phrase = mode + ' ' + c.service;
  if (await confirm(phrase) !== phrase) throw new Error('Cancelado. Sin cambios.');
  if (JSON.stringify(before) !== JSON.stringify(inspect())) throw new Error('Cambió la cuenta o el servicio. Vuelve a consultar el estado.');
  const binding = action => cloud(['storage','buckets',action + '-iam-policy-binding',gs,
    '--member=' + member,'--role=' + role, pathCondition(c, uploads, title),'--format=none']);
  if (on && !before.granted) binding('add');
  if (before.enabled !== on) await service.reconfigure(['--update-env-vars=GCS_PURGE_ENABLED=' + on]);
  if (!on && before.granted) binding('remove');
  const after = inspect();
  if (after.enabled !== on || after.granted !== on) throw new Error('No se pudo verificar el resultado. Repite el comando.');
  log('Configuración verificada · borrado definitivo ' + (on ? 'activado. El permiso puede tardar unos minutos en aplicarse.' : 'desactivado.'));
}
