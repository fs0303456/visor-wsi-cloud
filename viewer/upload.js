const chunkBytes = 8 * 1024 * 1024;
const abortError = () => new DOMException('Carga pausada.', 'AbortError');

export function checksum(file, progress) {
  const worker = new Worker(new URL('./checksum.worker.js', import.meta.url), { type: 'module' });
  let cancel;
  const result = new Promise((resolve, reject) => {
    cancel = () => { worker.terminate(); reject(abortError()); };
    worker.onmessage = ({ data }) => {
      if (data.crc32c) resolve(data.crc32c);
      else if (data.error) reject(new Error(data.error));
      else progress(data.progress);
    };
    worker.onerror = () => reject(new Error('No se pudo comprobar la integridad del archivo.'));
    worker.postMessage(file);
  });
  return { result: result.finally(() => worker.terminate()), cancel };
}

export async function api(path, { method = 'POST', body, signal } = {}) {
  const response = await fetch(path, { method, signal, headers: { 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(response.status === 401 ? 'Tu sesión terminó. Vuelve a iniciar sesión y selecciona el mismo archivo para reanudar.' : data.error || 'No se pudo completar la carga.');
    error.status = response.status; throw error;
  }
  return data;
}

function sendChunk(uri, file, offset, signal, progress) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const end = Math.min(file.size, offset + chunkBytes);
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const finish = callback => value => { signal.removeEventListener('abort', abort); callback(value); };
    const fail = finish(reject), done = finish(resolve);
    xhr.open('PUT', uri);
    xhr.timeout = 120_000;
    xhr.setRequestHeader('Content-Type', 'image/tiff');
    xhr.setRequestHeader('Content-Range', `bytes ${offset}-${end - 1}/${file.size}`);
    xhr.upload.onprogress = event => progress(Math.min(file.size, offset + event.loaded));
    xhr.onload = () => {
      if ([200, 201].includes(xhr.status)) return done({ receivedBytes: file.size, complete: true });
      if (xhr.status === 308) {
        const match = /^bytes=0-(\d+)$/.exec(xhr.getResponseHeader('Range') || '');
        return done(match ? { receivedBytes: Number(match[1]) + 1, complete: false } : null);
      }
      const error = new Error([404, 410].includes(xhr.status) ? 'La sesión de carga venció. Pulsa Iniciar de nuevo para comenzar otra vez.' : 'Google Cloud no pudo recibir este bloque.');
      error.status = xhr.status; fail(error);
    };
    xhr.onerror = xhr.ontimeout = () => fail(new Error('Se interrumpió la conexión con Google Cloud.'));
    xhr.onabort = () => fail(abortError());
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(file.slice(offset, end));
  });
}

export const formatUploadSize = bytes => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
const invalid = message => Object.assign(new Error(message), { invalid: true });

// Sube un archivo SVS completo: valida, calcula la integridad y envía los bloques
// reanudables. `item` conserva id, fingerprint y crc32c para poder reanudar.
export async function uploadFile(item, { limit, signal, update, onChecking, onPrepared }) {
  const file = item.file;
  const progress = bytes => update(`${(bytes / item.sizeBytes * 100).toFixed(1)} % · ${formatUploadSize(bytes)} de ${formatUploadSize(item.sizeBytes)}`, bytes / item.sizeBytes * 100);
  update('Comprobando el archivo…');
  if (!/\.svs$/i.test(file.name)) throw invalid('Selecciona un archivo con extensión .svs.');
  if (file.size < 16 || file.size > limit) throw invalid(`El archivo debe tener entre 16 bytes y ${formatUploadSize(limit)}.`);
  const first = await file.slice(0, 1024 * 1024).arrayBuffer();
  const magic = Array.from(new Uint8Array(first, 0, 4), byte => byte.toString(16).padStart(2, '0')).join('');
  if (!['49492a00', '4d4d002a', '49492b00', '4d4d002b'].includes(magic)) throw invalid('El archivo no tiene una cabecera TIFF/SVS válida.');
  if (signal.aborted) throw abortError();
  const checking = checksum(file, value => update(`Comprobando integridad… ${Math.round(value * 100)} %`));
  onChecking?.(checking);
  const crc32c = await checking.result;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${file.size}:${crc32c}:` + Array.from(new Uint8Array(first, 0, Math.min(first.byteLength, 256))).join(',')));
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  if (item.fingerprint && item.fingerprint !== fingerprint) throw new Error('El contenido no coincide con el archivo pendiente. Selecciona el archivo original.');
  if (signal.aborted) throw abortError();
  item.crc32c = crc32c; item.fingerprint = fingerprint;
  update(item.id ? 'Reanudando carga…' : 'Preparando carga…'); onPrepared?.();
  const upload = item.id ? await api(`/api/uploads/${item.id}`, { method: 'GET', signal }) :
    await api('/api/uploads', { body: { fileName: file.name, title: item.title, sizeBytes: file.size, fingerprint, crc32c, folderId: item.folderId ?? null }, signal });
  item.id = upload.id; item.folderId = upload.folderId ?? null; onPrepared?.();
  if (upload.origin !== location.origin || new URL(upload.uri).origin !== 'https://storage.googleapis.com') throw new Error('Reanuda esta carga desde la dirección del portal donde la iniciaste.');
  if (upload.fingerprint !== fingerprint || upload.sizeBytes !== file.size) throw new Error('El archivo no coincide con la carga pendiente.');
  let state = await api(`/api/uploads/${item.id}/status`, { signal }), failures = 0;
  while (!state.complete) {
    if (signal.aborted) throw abortError();
    const offset = state.receivedBytes;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= file.size) throw new Error('La posición de carga recibida no es válida.');
    progress(offset);
    try {
      state = await sendChunk(upload.uri, file, offset, signal, progress) || await api(`/api/uploads/${item.id}/status`, { signal });
      if (state.receivedBytes <= offset) throw new Error('No se confirmó la recepción del bloque.');
      failures = 0;
    } catch (error) {
      if (signal.aborted || (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) || ++failures > 3) throw error;
      update(`Reconectando… intento ${failures} de 3.`);
      await new Promise(resolve => setTimeout(resolve, failures * 1000));
      state = await api(`/api/uploads/${item.id}/status`, { signal });
    }
  }
  progress(file.size); update('Verificando y registrando la lámina…');
  return (await api(`/api/uploads/${item.id}/complete`, { signal })).case;
}
