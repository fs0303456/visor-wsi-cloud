import { createHmac, randomUUID } from 'node:crypto';

// Se reserva antes de verificar la clave para contar también las solicitudes simultáneas.
// Cada intento caduca por separado. Un rechazo no prolonga el bloqueo.
export function createLoginAttempts({ objects, secret, now, limits }) {
  const local = new Map(), unknown = new Map();
  return async function reserve(username, known) {
    const key = createHmac('sha256', secret).update('login-attempts\0').update(username).digest('hex');
    const path = 'metadata/portal/login-attempts/' + key + '.json';
    // Un nombre arbitrario nunca crea archivos en el bucket ni expulsa a una cuenta real.
    const storage = known && objects;
    const memory = known ? local : unknown;
    const id = randomUUID();

    async function change(success) {
      for (let retry = 0; retry < 5; retry++) {
        const { data, generation } = storage ? await storage.readJson(path) : { data: memory.get(key) };
        const time = now();
        if (data && (!Array.isArray(data.attempts) || !data.attempts.every(a =>
          Number.isSafeInteger(a.time) && typeof a.id === 'string'))) throw new Error('Registro de acceso inválido');
        let attempts = (data?.attempts ?? []).filter(a => a.time > time - limits.windowMs);
        if (success) {
          const index = attempts.findIndex(a => a.id === id);
          if (index < 0) return;
          // Conserva los intentos iniciados después del acceso correcto.
          attempts = attempts.slice(index + 1);
        } else {
          if (attempts.length >= limits.failures) {
            const retryAt = Math.min(...attempts.map(a => a.time)) + limits.windowMs;
            return { retryAfter: Math.ceil((retryAt - time) / 1000) };
          }
          attempts.push({ time, id });
        }
        if (storage) {
          try { await storage.writeJson(path, { attempts }, generation); }
          catch (error) {
            if (error.code === 412) continue;
            throw error;
          }
        } else {
          memory.delete(key);
          if (memory.size >= limits.trackedClients) memory.delete(memory.keys().next().value);
          if (attempts.length) memory.set(key, { attempts });
        }
        return success ? undefined : { clear: () => change(true) };
      }
      throw new Error('Contador ocupado');
    }
    return change(false);
  };
}
