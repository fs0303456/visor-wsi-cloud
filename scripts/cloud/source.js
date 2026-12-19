import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { compareVersions } from './resources.js';

export function sourceRepo(cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 });
  const text = (...args) => git(...args).toString().trim();
  function origin() {
    const url = text('remote','get-url','origin');
    const repo = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+)$/.exec(url)?.[1];
    if (!repo) throw new Error('Usa un clon de GitHub con un origin HTTPS sin tokens o SSH.');
    return repo.replace(/\.git$/,'').toLowerCase();
  }
  function newest() {
    const refs = text('ls-remote','--tags','--refs','origin');
    const releases = refs.split('\n').map(line => /^([a-f0-9]{40,64})\s+refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(line))
      .filter(Boolean).sort((a,b) => compareVersions(b[2], a[2]));
    if (!releases.length) return null;
    const [,hash,version] = releases[0];
    if (compareVersions(version,'0.6.0') < 0) return null;
    git('fetch','--no-tags','origin','refs/tags/v' + version);
    const commit = text('rev-parse','--verify',hash + '^{commit}');
    if (text('rev-parse','FETCH_HEAD^{commit}') !== commit) throw new Error('La etiqueta cambió durante la descarga.');
    return { commit, version };
  }
  function stage(dir, release) {
    const commit = release?.commit ?? text('rev-parse','HEAD');
    if (!release && text('status','--porcelain','--untracked-files=no')) throw new Error('Hay cambios locales. Usa una copia limpia para instalar.');
    const read = path => git('show',commit + ':' + path);
    const version = JSON.parse(read('package.json')).version;
    if (!/^\d+\.\d+\.\d+$/.test(version) || (release && release.version !== version) ||
        JSON.parse(read('package-lock.json')).version !== version) throw new Error('La versión del código no coincide con la publicación.');
    const files = ['Dockerfile','.dockerignore','.gcloudignore','package.json','package-lock.json','vite.config.js'];
    const paths = git('ls-tree','-r','--name-only','-z',commit,'--','viewer','server').toString().split('\0');
    for (const path of paths) {
      if (/^(viewer|server)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(js|css|html|svg|woff2?)$/.test(path)) files.push(path);
    }
    for (const path of files) {
      mkdirSync(dirname(join(dir,path)), { recursive:true });
      writeFileSync(join(dir,path),read(path));
    }
    // Una instalación distribuida mantiene el catálogo y las láminas en el bucket.
    mkdirSync(join(dir,'data'), { recursive:true });
    writeFileSync(join(dir,'data/cases.json'),'[]\n');
    return { commit, version };
  }
  return { newest, stage, origin };
}
