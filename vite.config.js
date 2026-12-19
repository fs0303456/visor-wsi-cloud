import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [{
    name: 'geotiff-worker-relative-path',
    enforce: 'pre',
    transform(code, id) {
      // La distribución 2.3.2 publica el worker como /assets/...; Vite necesita
      // resolverlo junto al módulo de origen para empaquetar también sus codecs.
      if (id.includes('geotiff-tilesource/dist/main-')) {
        // La biblioteca crea un decodificador por núcleo incluso en el catálogo.
        // Con seis descargas simultáneas, reservar más de seis no ayuda al visor.
        return code.replaceAll(/"\/assets\/(tiff\.worker-[^"]+\.js)"/g, '"./assets/$1"')
          .replace('&& navigator.hardwareConcurrency || 2', '&& Math.min(6, navigator.hardwareConcurrency) || 2');
      }
    },
  }],
  root: fileURLToPath(new URL('./viewer', import.meta.url)),
  optimizeDeps: { exclude: ['geotiff-tilesource'] },
  worker: { format: 'es' },
  build: { outDir: '../dist', emptyOutDir: true, rollupOptions: { input: {
    catalog: fileURLToPath(new URL('./viewer/index.html', import.meta.url)),
    viewer: fileURLToPath(new URL('./viewer/viewer.html', import.meta.url)),
    upload: fileURLToPath(new URL('./viewer/upload.html', import.meta.url)),
  } } },
  server: { host: '127.0.0.1', fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/users.local.json*'] } },
});
