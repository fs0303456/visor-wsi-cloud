import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLabelDescription, findLabelImage, rgbToRgba } from '../viewer/label.js';

test('Reconoce la etiqueta de Aperio y no la macro, la miniatura ni la pirámide', () => {
  assert.equal(isLabelDescription('Aperio Image Library v12.0.0.1\nlabel 588x523|AppMag = 40'), true);
  assert.equal(isLabelDescription('Aperio Image Library v12.0.0.1\r\nLabel 588x523'), true);
  for (const description of [undefined, null, '', 'Aperio Image Library v12.0.0.1\nmacro 588x1774|AppMag = 40',
    'Aperio Image Library v12.0.0.1\n91747x136294 [0,0 91747x136294] [512x512] JPEG/RGB Q = 75|AppMag = 40',
    'Aperio\n1000x800|Comment = label 10x10', 'Aperio\nlabels 10x10']) {
    assert.equal(isLabelDescription(description), false);
  }
});

test('Elige la imagen de etiqueta entre las fuentes', () => {
  const page = ImageDescription => ({ getFileDirectory: () => ({ ImageDescription }) });
  const label = page('Aperio\nlabel 588x523|x');
  assert.equal(findLabelImage([{ GeoTIFFImages: [page('Aperio\n10x10 JPEG')] }, { GeoTIFFImages: [page('Aperio\nmacro 5x5')] }, { GeoTIFFImages: [label] }]), label);
  assert.equal(findLabelImage([{ GeoTIFFImages: [page('Aperio\nmacro 5x5')] }]), undefined);
  assert.equal(findLabelImage(undefined), undefined);
});

test('Convierte RGB intercalado a RGBA opaco', () => {
  assert.deepEqual(Array.from(rgbToRgba(Uint8Array.of(1, 2, 3, 4, 5, 6), 2, 1)), [1, 2, 3, 255, 4, 5, 6, 255]);
});
