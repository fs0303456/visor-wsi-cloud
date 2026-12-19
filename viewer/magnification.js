export const MAGNIFICATION_PRESETS = [2, 5, 10, 20, 40];

// Solo interpretar pares completos de ImageDescription, sin mostrar su contenido
// (puede incluir identificadores del estudio u otros datos ajenos a la calibración).
function scanFields(description) {
  const fields = new Map();
  if (typeof description === 'string') {
    const pairs = /(?:^|[|;\r\n])\s*(AppMag|ObjectivePower|Objective|MPP)\s*[:=]\s*([^|;\r\n\0]*)/gi;
    for (const match of description.matchAll(pairs)) {
      const key = match[1].toLowerCase();
      const unit = key === 'mpp' ? '(?:(?:µm|μm|um)(?:\\s*\\/\\s*(?:pixel|px))?)?' : '[x×]?';
      const number = new RegExp(`^([+]?(?:\\d+(?:[.,]\\d*)?|[.,]\\d+)(?:e[+-]?\\d+)?)\\s*${unit}$`, 'i').exec(match[2].trim());
      const value = number ? Number(number[1].replace(',', '.')) : NaN;
      // Una declaración MPP ambigua no sirve para una medición física.
      const valid = Number.isFinite(value) && value > 0;
      if (key === 'mpp') {
        const conflict = fields.has(key) && fields.get(key) !== value;
        fields.set(key, valid && !conflict ? value : NaN);
      } else if (valid && !fields.has(key)) fields.set(key, value);
    }
  }
  return fields;
}

// El MPP de la imagen principal describe píxeles cuadrados. No deducir nunca
// distancias de AppMag, el aumento estimado ni la resolución de impresión.
export function readMicronsPerPixel(description) {
  const mpp = scanFields(description).get('mpp');
  if (!mpp || !Number.isFinite(10 / mpp) || !Number.isFinite(Number.MAX_SAFE_INTEGER * mpp)) return;
  if (/(?:^|[|;\r\n])\s*MPP[ _-]?[XY]\s*[:=]/i.test(description)) return;
  return mpp;
}

export function readMagnification(description) {
  const fields = scanFields(description);
  for (const [key, name] of [['appmag', 'AppMag'], ['objective', 'Objective'], ['objectivepower', 'ObjectivePower']]) {
    if (fields.has(key)) return { value: fields.get(key), estimated: false, source: name };
  }
  const mpp = fields.get('mpp');
  if (mpp && Number.isFinite(10 / mpp)) return { value: 10 / mpp, estimated: true, source: 'MPP', mpp };
  return { value: 40, estimated: true, source: 'fallback' };
}
