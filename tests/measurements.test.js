import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMicronsPerPixel } from '../viewer/magnification.js';
import { distanceLabel, scaleBar } from '../viewer/measurements.js';

test('Solo se mide con MPP declarado y sin datos contradictorios', () => {
  for (const text of ['AppMag=40|MPP=.25', 'Objective=20; MPP: 0,25 µm/pixel', 'MPP=2.5e-1|MPP=.25']) {
    assert.equal(readMicronsPerPixel(text), .25);
  }
  for (const text of [null, 'AppMag=40', 'MPP=.25|MPP=0.3', 'MPP=-1', 'MPP=0', 'MPP=0.3 mm',
    'MPP=1e300', 'MPP=1e-322', 'Comment=MPP=.2', 'MPP=.25|MPP_Y=.5', 'MPP=.3|MPP=']) {
    assert.equal(readMicronsPerPixel(text), undefined);
  }
});

test('Escala con longitud variable en µm y mm según el nivel de zoom', () => {
  assert.deepEqual(scaleBar(.25, 128), { width:80, label:'20 µm' });
  assert.deepEqual(scaleBar(10, 128), { width:100, label:'1 mm' });
  assert.equal(distanceLabel(1250), '1,25 mm');
  assert.equal(distanceLabel(0.25), '0,25 µm');
});
