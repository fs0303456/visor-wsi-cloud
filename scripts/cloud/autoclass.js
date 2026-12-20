import { validateService } from './resources.js';

export async function autoclass(c, { mode = 'estado', plan, json, cloud, account, confirm, log = console.log }) {
  const { project, region, service, bucket } = c;
  if (!['estado', 'nearline', 'archive', 'desactivar'].includes(mode)) throw new Error('Usa estado, nearline, archive o desactivar.');
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project ?? '') || !/^[a-z]+(?:-[a-z]+)+[0-9]+$/.test(region ?? '') ||
      !/^[a-z][a-z0-9-]{0,48}$/.test(service ?? '') || !/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(bucket ?? '')) {
    throw new Error('Revisa el proyecto, región, servicio y bucket.');
  }
  const gs = 'gs://' + bucket;
  const describe = () => json(['storage','buckets','describe',gs,'--raw']);
  const state = b => b.autoclass?.enabled ? (b.autoclass.terminalStorageClass ?? 'NEARLINE').toLowerCase() : 'desactivar';
  function inspect() {
    const svc = json(['run','services','describe',service,'--region=' + region]);
    const env = Object.fromEntries(svc.spec.template.spec.containers[0].env.map(v => [v.name, v.value]));
    if (c.id) validateService(c, svc);
    const info = json(['projects','describe',project]);
    if (!info.projectNumber || info.projectId !== project || !svc.metadata.uid || svc.metadata.name !== service ||
        env.GCS_BUCKET !== bucket || env.GCS_PROJECT !== project || env.GCS_UPLOADS_ENABLED !== 'true') {
      throw new Error('El servicio no coincide con el destino.');
    }
    const b = describe();
    if (b.name !== bucket || String(b.projectNumber) !== String(info.projectNumber) ||
        b.location?.toLowerCase() !== region || !b.metageneration || !b.generation) {
      throw new Error('El bucket no coincide con el proyecto o la región.');
    }
    if (['archive','nearline'].includes(mode) && b.lifecycle?.rule?.some(r => r.action?.type === 'SetStorageClass' ||
        r.condition?.matchesStorageClass?.length)) throw new Error('Existen reglas de ciclo de vida incompatibles. Revísalas sin eliminarlas automáticamente.');
    return { current: state(b), uid: svc.metadata.uid, revision: svc.metadata.generation,
      generation: b.generation, metadata: b.metageneration, user: account() };
  }
  const before = inspect();
  log([before.user, project, region, service, gs].join(' · '));
  log('Autoclass actual · ' + (before.current === 'desactivar' ? 'desactivado' : before.current));
  if (mode === 'estado' || before.current === mode) return log('Sin cambios.');
  log('Cambio solicitado para TODO el bucket · ' + mode);
  log('La activación puede generar cargos iniciales y de gestión. Al desactivar, los objetos conservan su clase y vuelven a aplicarse las tarifas normales.');
  if (plan) return log('Simulación terminada. Sin cambios.');
  const phrase = mode + ' ' + bucket;
  if (await confirm(phrase) !== phrase) throw new Error('Cancelado. Sin cambios.');
  if (JSON.stringify(before) !== JSON.stringify(inspect())) throw new Error('Cambió la cuenta o el destino. Repite la simulación.');
  const flags = mode === 'desactivar' ? ['--no-enable-autoclass'] :
    ['--enable-autoclass', '--autoclass-terminal-storage-class=' + mode.toUpperCase()];
  cloud(['storage','buckets','update',gs,...flags]);
  const after = describe();
  if (after.generation !== before.generation || state(after) !== mode) throw new Error('No se pudo verificar el resultado. Consulta el estado antes de reintentar.');
  log('Configuración verificada · ' + (mode === 'desactivar' ? 'desactivado' : mode));
}
