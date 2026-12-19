import { randomBytes } from 'node:crypto';
import { generateWebCredentials, normalizeUsername, usernamePattern } from './web-auth.js';
import { UploadError } from './uploads.js';

const usersPath = 'metadata/portal/users.json';
const roles = ['reader', 'editor'];
const conflict = () => new UploadError(409, 'La lista de usuarios cambió. Vuelve a abrirla antes de guardar.');

export function createUserService(objects, adminName) {
  async function read() {
    const { data, generation } = await objects.readJson(usersPath);
    const state = data ?? { version: 1, users: [] };
    if (state.version !== 1 || !Array.isArray(state.users) || !state.users.every(user =>
      typeof user.username === 'string' && usernamePattern.test(user.username) && roles.includes(user.role) &&
      typeof user.enabled === 'boolean' && /^[a-f0-9]{32}$/.test(user.sessionId) &&
      /^[a-f0-9]{32}$/.test(user.salt) && /^[a-f0-9]{64}$/.test(user.hash))) {
      throw new Error('Registro de usuarios inválido.');
    }
    return { users: state.users, generation };
  }
  return {
    async activeByName(username) {
      return (await read()).users.find(user => user.enabled && user.username === username && username !== adminName);
    },
    async activeBySession(id) {
      return (await read()).users.find(user => user.enabled && user.sessionId === id && user.username !== adminName);
    },
    async list() {
      const { users, generation } = await read();
      return { revision: String(generation), users: users.map(({ username, role, enabled }) => ({ username, role, enabled })) };
    },
    async change(method, body) {
      const username = normalizeUsername(body?.username);
      if (!usernamePattern.test(username)) throw new UploadError(400, 'Usa de 3 a 64 letras sin acentos, números, puntos o guiones.');
      if (username === adminName) throw new UploadError(403, 'La cuenta inicial está protegida.');
      const { users, generation } = await read();
      const index = users.findIndex(user => user.username === username);
      const creating = method === 'POST';
      if (creating && index >= 0) throw new UploadError(409, 'El nombre de usuario ya está en uso.');
      if (!creating && (body.revision !== String(generation) || index < 0)) throw conflict();
      if (method === 'DELETE') {
        users.splice(index, 1);
      } else {
        const user = creating ? { username, role: 'reader', enabled: true } : users[index];
        if (body.role !== undefined) {
          if (!roles.includes(body.role)) throw new UploadError(400, 'Permiso no válido.');
          user.role = body.role;
        }
        if (body.enabled !== undefined) {
          if (typeof body.enabled !== 'boolean') throw new UploadError(400, 'Estado no válido.');
          user.enabled = body.enabled;
        }
        if (creating || body.password !== undefined) {
          const password = body.password;
          if (typeof password !== 'string' || password.trim().length < 6 || password.length > 256) {
            throw new UploadError(400, 'Usa entre 6 y 256 caracteres. Se admite un PIN numérico.');
          }
          const { config } = await generateWebCredentials({ username, password });
          user.salt = config.salt;
          user.hash = config.hash;
        }
        // Cualquier cambio invalida las sesiones anteriores, incluso después de reactivar una cuenta.
        user.sessionId = randomBytes(16).toString('hex');
        if (creating) users.push(user);
      }
      try { await objects.writeJson(usersPath, { version: 1, users }, generation); }
      catch (error) { if (error.code === 412) throw conflict(); throw error; }
    },
  };
}
