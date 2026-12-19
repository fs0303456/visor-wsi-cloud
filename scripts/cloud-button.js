import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const file = new URL('../README.md', import.meta.url);
const remote = execFileSync('git',['remote','get-url','origin'],{encoding:'utf8'}).trim();
const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/.exec(remote)?.[1]?.replace(/\.git$/, '');
const branch = process.argv[2] || 'main';
if (!repo || !/^[\w./-]+$/.test(branch)) throw new Error('Se requiere un origin de GitHub sin credenciales y una rama válida.');
const source = 'https://github.com/' + repo;
const url = 'https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=' + source +
  '.git&cloudshell_git_branch=' + branch + '&cloudshell_tutorial=docs/INSTALAR.md';
const readme = readFileSync(file,'utf8');
const block = ['<!-- cloud-shell -->',
  '[![Abrir en Google Cloud Shell](https://gstatic.com/cloudssh/images/open-btn.svg)](' + url + ')',
  '<!-- /cloud-shell -->'].join('\n');
if (!readme.includes('<!-- /cloud-shell -->')) throw new Error('Falta el bloque de Cloud Shell en el README.');
writeFileSync(file,readme.replace(/<!-- cloud-shell -->[\s\S]*?<!-- \/cloud-shell -->/,block));
console.log('Botón actualizado para ' + repo + ' (' + branch + ').');
