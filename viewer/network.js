const nativeFetch = window.fetch.bind(window);
let active;

export function beginNetworkSession(url, onUpdate, onError) {
  stopNetworkSession();
  active = { url: new URL(url, location.href).href, controllers: new Set(), bytes: 0, requests: 0, partials: 0, errors: 0, onUpdate, onError };
  return active;
}

export function stopNetworkSession() {
  if (active) for (const controller of active.controllers) controller.abort();
  active = undefined;
}

// Solo observa la fuente de la lámina activa; no cuenta API, fotos ni otros recursos.
window.fetch = async function observedFetch(input, init = {}) {
  const url = input instanceof Request ? input.url : new URL(String(input), location.href).href;
  const session = active;
  if (!session || url !== session.url || (init.method || (input instanceof Request ? input.method : 'GET')) === 'HEAD') return nativeFetch(input, init);
  const controller = new AbortController();
  session.controllers.add(controller);
  const originalSignal = init.signal || (input instanceof Request ? input.signal : undefined);
  const signal = originalSignal ? AbortSignal.any([controller.signal, originalSignal]) : controller.signal;
  let failed = false;
  const fail = error => {
    if (!failed && !controller.signal.aborted && !originalSignal?.aborted) {
      failed = true;
      session.lastError = error instanceof TypeError
        ? new Error('No se pudo leer la imagen. Comprueba la conexión y que CORS del bucket permita el origen ' + location.origin + ' y exponga Content-Range.')
        : error;
      session.errors++; session.onUpdate(); session.onError(session.lastError);
    }
  };
  const timeout = setTimeout(() => { fail(new Error('La lectura tardó demasiado. Comprueba la conexión.')); controller.abort(); }, 30_000);
  const finish = () => { clearTimeout(timeout); session.controllers.delete(controller); };
  session.requests++; session.onUpdate();
  try {
    const credentials = new URL(url).origin === location.origin ? 'same-origin' : 'omit';
    const response = await nativeFetch(input, { ...init, signal, credentials, referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error(response.status === 403 ? 'El acceso fue rechazado o venció. Vuelve a abrir la lámina para renovar el acceso.' : `La lectura de imagen falló (HTTP ${response.status}).`);
    if (response.status !== 206 || !/^bytes \d+-\d+\/\d+$/.test(response.headers.get('Content-Range') || '')) {
      throw new Error('El origen no devolvió un rango parcial válido. Se detuvo la descarga completa del archivo.');
    }
    const maxBytes = 32 * 1024 * 1024;
    if (Number(response.headers.get('Content-Length')) > maxBytes) throw new Error('El rango solicitado supera el límite de 32 MiB de esta prueba.');
    session.partials++; session.onUpdate();
    const reader = response.body.getReader();
    let received = 0;
    const body = new ReadableStream({
      async pull(stream) {
        try {
          const { done, value } = await reader.read();
          if (done) { finish(); stream.close(); return; }
          received += value.byteLength;
          if (received > maxBytes) throw new Error('Se superó el límite de lectura parcial.');
          session.bytes += value.byteLength; session.onUpdate(); stream.enqueue(value);
        } catch (error) { fail(error); controller.abort(); finish(); stream.error(error); }
      },
      cancel(reason) { finish(); controller.abort(); return reader.cancel(reason); },
    });
    const observed = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    Object.defineProperty(observed, 'url', { value: response.url });
    return observed;
  } catch (error) {
    fail(error); controller.abort(); finish(); throw error;
  }
};
