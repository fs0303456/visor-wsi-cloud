import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogDate, catalogSize, compareCatalog } from '../viewer/catalog-order.js';

test('Orden natural de nombres y orden numérico de tamaños con valores ausentes al final', () => {
  const items = [{ title: 'Corte 10', sizeBytes: 1_010_000_000 }, { title: 'Corte 2', sizeBytes: 186_500_000 }, { title: 'Sin tamaño' }, { title: 'Corte 1', sizeBytes: 303_100_000 }];
  const titles = order => [...items].sort(compareCatalog(order)).map(item => item.title);
  assert.deepEqual(titles('name'), ['Corte 1', 'Corte 2', 'Corte 10', 'Sin tamaño']);
  assert.deepEqual(titles('name-desc'), ['Sin tamaño', 'Corte 10', 'Corte 2', 'Corte 1']);
  assert.deepEqual(titles('size'), ['Corte 10', 'Corte 1', 'Corte 2', 'Sin tamaño']);
  assert.deepEqual(titles('size-asc'), ['Corte 2', 'Corte 1', 'Corte 10', 'Sin tamaño']);
  assert.equal(catalogSize({ sizeBytes: 0 }), 0);
  for (const sizeBytes of [null, -1, '100', NaN, Infinity]) assert.equal(catalogSize({ sizeBytes }), null);
});

test('Fecha ordena por carga o creación y deja fechas ausentes o inválidas al final', () => {
  const items = [{ title: 'A', uploadedAt: '2026-11-05T10:00:00Z' }, { title: 'B', createdAt: '2026-11-04T10:00:00Z' }, { title: 'C', uploadedAt: 'incorrecta' }, { title: 'D', uploadedAt: 'incorrecta', createdAt: '2026-11-03T10:00:00Z' }];
  assert.deepEqual([...items].sort(compareCatalog('date')).map(item => item.title), ['A', 'B', 'D', 'C']);
  assert.deepEqual([...items].sort(compareCatalog('date-asc')).map(item => item.title), ['D', 'B', 'A', 'C']);
  assert.equal(catalogDate({}), null);
  assert.equal(catalogDate({ uploadedAt: '1970-01-01T00:00:00Z' }), 0);
});
