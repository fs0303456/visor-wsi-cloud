import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMagnification } from '../viewer/magnification.js';

test('AppMag, Objective y ObjectivePower válidos prevalecen sobre MPP en el orden solicitado', () => {
  assert.deepEqual(readMagnification('Aperio Image Library|AppMag = 20|MPP = 0.25'), { value: 20, estimated: false, source: 'AppMag' });
  assert.deepEqual(readMagnification('Objective: 40×\r\nObjectivePower=10\r\nMPP=.5'), { value: 40, estimated: false, source: 'Objective' });
  assert.deepEqual(readMagnification('AppMag=invalid|Objective=0|ObjectivePower=20x'), { value: 20, estimated: false, source: 'ObjectivePower' });
  assert.equal(readMagnification('AppMag=.5|Objective=40').value, .5);
});

test('MPP admite punto o coma decimal y produce una referencia identificada como estimada', () => {
  for (const mpp of ['0.25', '0,25', '2.5e-1', '0.25 µm/pixel']) {
    assert.deepEqual(readMagnification(`AppMag=0|MPP=${mpp}`), { value: 40, estimated: true, source: 'MPP', mpp: .25 });
  }
  assert.equal(readMagnification('MPP=.5').value, 20);
});

test('Datos ausentes o inválidos usan 40 estimado sin confundir notas con campos de adquisición', () => {
  for (const description of [undefined, null, '', 'MPP=0', 'AppMag=-20|MPP=-.25', 'AppMag=Infinity|MPP=NaN',
    'AppMag=20 bogus|MPP=Infinity', 'MPP=1e-999', 'NotAppMag=20|SomeObjective=40', 'Comment=AppMag=20']) {
    assert.deepEqual(readMagnification(description), { value: 40, estimated: true, source: 'fallback' });
  }
});
