import { readFile } from 'node:fs/promises';

export function validateCatalog(cases) {
  if (!Array.isArray(cases)) throw new Error('El catálogo debe ser una lista.');
  const ids = new Set();
  for (const item of cases) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(item.id) || item.id === 'DEMO' || ids.has(item.id)) throw new Error('ID de caso inválido o repetido.');
    ids.add(item.id);
    for (const path of [item.slide, ...(item.images ?? [])]) {
      if (typeof path !== 'string' || !/^(slides|images)\//.test(path) || path.includes('..') || /[\\\x00-\x1f?#]/.test(path)) throw new Error('Ruta de objeto inválida.');
    }
    if (item.generation != null && !/^\d+$/.test(String(item.generation))) throw new Error('Generación inválida.');
    if (item.kind != null && item.kind !== 'photo') throw new Error('Tipo de elemento inválido.');
  }
  return cases;
}

export async function readCatalog(root) {
  let content;
  try { content = await readFile(new URL('../data/cases.local.json', root), 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    content = await readFile(new URL('../data/cases.json', root), 'utf8');
  }
  return validateCatalog(JSON.parse(content));
}

export function publicCase(item) {
  return { id: item.id, title: item.title || item.id, sizeBytes: item.sizeBytes ?? null,
    scanner: item.scanner ?? null, imageCount: item.images?.length ?? 0, mode: 'gcs', kind: item.kind === 'photo' ? 'photo' : 'slide',
    folderId: item.folderId ?? null, folderIds: item.folderIds ?? [item.folderId ?? null], uploadedAt: item.uploadedAt ?? null };
}
