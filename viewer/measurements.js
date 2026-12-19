const number = new Intl.NumberFormat('es', { maximumSignificantDigits: 4 });
export const distanceLabel = um => um >= 1000 ? number.format(um / 1000) + ' mm' : number.format(um) + ' µm';

// Escoger la mayor longitud 1, 2 o 5 × 10ⁿ que cabe en el espacio disponible.
export function scaleBar(umPerPixel, maxWidth) {
  const limit = umPerPixel * maxWidth;
  const unit = 10 ** Math.floor(Math.log10(limit));
  const um = (limit >= 5 * unit ? 5 : limit >= 2 * unit ? 2 : 1) * unit;
  return { width: um / umPerPixel, label: distanceLabel(um) };
}

export function createMeasurements(viewer) {
  const $ = id => document.getElementById(id);
  const bar = $('scale'), toggle = $('scale-toggle'), photo = $('photo-scale');
  const ruler = $('ruler'), overlay = $('ruler-overlay'), message = $('ruler-message');
  const label = $('ruler-distance'), [line, start, end] = overlay.children;
  let image, mpp, umPerPixel, active = false, visible = true, a, b;

  function activate(enabled) {
    active = enabled;
    a = b = undefined;
    ruler.setAttribute('aria-pressed', String(enabled));
    viewer.canvas.classList.toggle('measuring', enabled);
    overlay.setAttribute('hidden', '');
    label.hidden = true;
    message.hidden = !enabled;
    message.firstElementChild.value = enabled ? 'Marca el primer punto' : '';
  }
  function toggleRuler() {
    if (!mpp) return;
    activate(!active);
    viewer.canvas.focus({ preventScroll: true });
  }
  ruler.addEventListener('click', toggleRuler);
  $('ruler-close').addEventListener('click', toggleRuler);
  toggle.addEventListener('click', () => {
    visible = !visible;
    toggle.setAttribute('aria-pressed', String(visible));
    bar.hidden = !visible;
  });
  document.addEventListener('keydown', event => {
    if (!mpp || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.toLowerCase() === 'm' && !event.target.closest('input, textarea, select, [contenteditable="true"]') ||
        active && event.key === 'Escape') {
      event.preventDefault(); toggleRuler();
    }
  });

  function draw() {
    const p = image.imageToViewerElementCoordinates(a);
    const q = b ? image.imageToViewerElementCoordinates(b) : p;
    line.setAttribute('x1', p.x); line.setAttribute('y1', p.y);
    line.setAttribute('x2', q.x); line.setAttribute('y2', q.y);
    start.setAttribute('cx', p.x); start.setAttribute('cy', p.y);
    end.setAttribute('cx', q.x); end.setAttribute('cy', q.y);
    label.style.left = (p.x + q.x) / 2 + 'px';
    label.style.top = (p.y + q.y) / 2 + 'px';
  }
  // Usar el evento del motor permite seguir navegando con arrastre y pinza.
  viewer.addHandler('canvas-double-click', event => { if (active) event.preventDefaultAction = true; });
  viewer.addHandler('canvas-click', event => {
    if (!active || !event.quick) return;
    event.preventDefaultAction = true;
    const point = image.viewerElementToImageCoordinates(event.position);
    const size = image.getContentSize();
    if (point.x < 0 || point.x > size.x || point.y < 0 || point.y > size.y) return;
    if (!a || b) {
      a = point; b = undefined;
      message.firstElementChild.value = 'Marca el segundo punto';
    } else {
      b = point;
      label.textContent = distanceLabel(a.distanceTo(b) * mpp);
      message.firstElementChild.value = label.textContent + ' · Nuevo punto para repetir';
    }
    draw();
    overlay.removeAttribute('hidden');
    label.hidden = !b;
  });

  return {
    reset(item, calibration) {
      image = item; mpp = calibration; umPerPixel = undefined;
      activate(false);
      ruler.disabled = toggle.disabled = photo.disabled = !mpp;
      bar.hidden = true;
      const info = mpp ? number.format(mpp) + ' µm/píxel según el MPP de la lámina.' :
        'Sin calibración MPP válida. Escala y regla desactivadas.';
      $('calibration').textContent = info;
      ruler.title = mpp ? 'Medir entre dos puntos (M)' : info;
    },
    update(zoom) {
      if (!mpp || !(zoom > 0)) return;
      const next = mpp / zoom;
      if (next !== umPerPixel) {
        umPerPixel = next;
        const { width, label } = scaleBar(next, 128);
        bar.firstElementChild.textContent = label;
        bar.lastElementChild.style.width = width + 'px';
        bar.hidden = !visible;
      }
      if (a) draw();
    },
    stamp(canvas, pixelRatio) {
      if (!umPerPixel || !photo.checked) return;
      // La foto final tiene recorte 4:3 y puede tener más píxeles que el visor CSS.
      const { width, label } = scaleBar(umPerPixel / pixelRatio, canvas.width * .19);
      const ctx = canvas.getContext('2d'), font = canvas.width / 54;
      ctx.save(); ctx.filter = 'none';
      ctx.font = '600 ' + font + 'px sans-serif'; ctx.textAlign = 'center';
      const box = Math.max(ctx.measureText(label).width, width) + font;
      ctx.translate(font + box / 2, canvas.height - font * 1.6);
      ctx.fillStyle = '#081322db'; ctx.fillRect(-box / 2, -font * 1.7, box, font * 2.3);
      ctx.fillStyle = '#fff'; ctx.fillText(label, 0, -font * .45);
      ctx.fillRect(-width / 2, 0, width, font * .14);
      ctx.restore();
    },
  };
}
