export const CATALOG_ORDERS = ['name', 'name-desc', 'date', 'date-asc', 'size', 'size-asc'];
const names = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

export function catalogDate(item) {
  for (const value of [item.uploadedAt, item.createdAt]) {
    const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
    if (Number.isFinite(timestamp)) return timestamp;
  }
  return null;
}

export const catalogSize = item => Number.isSafeInteger(item.sizeBytes) && item.sizeBytes >= 0 ? item.sizeBytes : null;

export function compareCatalog(order = 'name') {
  const byName = (a, b) => names.compare(a.name || a.title || a.id, b.name || b.title || b.id);
  return (a, b) => {
    if (order.startsWith('date') || order.startsWith('size')) {
      const value = order.startsWith('date') ? catalogDate : catalogSize;
      const first = value(a), second = value(b);
      // Los datos ausentes quedan al final en ambos sentidos.
      if (first === null || second === null) return first === second ? byName(a, b) : first === null ? 1 : -1;
      const difference = (first - second) * (order.endsWith('-asc') ? 1 : -1);
      if (difference) return difference;
    }
    return byName(a, b) * (order === 'name-desc' ? -1 : 1);
  };
}
