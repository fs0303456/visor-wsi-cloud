import { pathToFileURL } from 'node:url';

export async function checkRange(url, start = 0, end = 1048575) {
  const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(30_000) });
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
  if (response.status !== 206 || !match || Number(match[1]) !== start || Number(match[2]) !== Math.min(end, Number(match[3]) - 1)) {
    await response.body?.cancel();
    throw new Error(`Respuesta parcial inválida (HTTP ${response.status}). Descarga cancelada.`);
  }
  const expected = Number(match[2]) - start + 1;
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > expected) throw new Error('El servidor entregó más datos que el rango solicitado.');
  }
  if (bytes !== expected) throw new Error(`Tamaño incorrecto: ${bytes} de ${expected} bytes.`);
  return { bytes, total: Number(match[3]), status: response.status };
}

async function main() {
  let url = process.env.TEST_SIGNED_URL;
  if (!url) {
    const base = process.env.TEST_BASE_URL || 'http://localhost:8000';
    const id = process.env.TEST_CASE_ID || 'DEMO';
    const response = await fetch(`${base}/api/cases/${encodeURIComponent(id)}/access`, { method: 'POST' });
    if (!response.ok) throw new Error(`No se obtuvo acceso al caso (HTTP ${response.status}).`);
    url = new URL((await response.json()).url, base).href;
  }
  const first = await checkRange(url);
  for (const start of [Math.floor(first.total / 2), Math.max(0, first.total - 65536)]) await checkRange(url, start, Math.min(start + 65535, first.total - 1));
  console.log(`Range correcto: inicio, mitad y final. Tamaño total: ${first.total} bytes. No se descargó el archivo completo.`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Falló la prueba Range. Revisa conectividad, permisos, vigencia y Content-Range. No se muestran URLs ni credenciales.'); process.exitCode = 1; });
}
