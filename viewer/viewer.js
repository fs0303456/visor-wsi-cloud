import OpenSeadragon from 'openseadragon';
import { enableGeoTIFFTileSource } from 'geotiff-tilesource';
import { MAGNIFICATION_PRESETS, readMagnification, readMicronsPerPixel } from './magnification.js';
import { createMeasurements } from './measurements.js';
import { snapshot, colorFilter, centralCrop } from './photography.js';
import { colorMatrix, isNeutral, readBackground, svgMatrix } from './scanner-color.js';
import { findLabelImage, isLabelDescription } from './label.js';
import { inspectTiffChain } from '../server/tiff-check.js';
import { touch, compactSlide } from './touch.js';

enableGeoTIFFTileSource(OpenSeadragon);

const normalizeAngle = degrees => ((degrees % 360) + 360) % 360;

export function createSlideViewer({ onDraw, onReady, onError, onView, onLoading, onFullscreen, onPhoto }) {
  const element = document.getElementById('wsi-viewer');
  const viewer = OpenSeadragon({
    element, drawer: 'canvas', showNavigationControl: false, keyboardNavEnabled: false,
    showNavigator: !compactSlide, navigatorId: 'slide-map', navigatorAutoFade: false, navigatorRotate: true,
    autoResize: false, visibilityRatio: .6, constrainDuringPan: true, maxZoomPixelRatio: 3,
    animationTime: matchMedia('(prefers-reduced-motion: reduce)').matches ? .01 : .22,
    gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true, pinchRotate: false },
    gestureSettingsTouch: { clickToZoom: false, dblClickToZoom: true, pinchToZoom: true, pinchRotate: false, flickEnabled: false },
    gestureSettingsPen: { clickToZoom: false, dblClickToZoom: true, pinchRotate: false },
    gestureSettingsUnknown: { clickToZoom: false, dblClickToZoom: true, pinchRotate: false },
    zoomPerClick: 2, zoomPerScroll: 1.2,
    blendTime: 0, immediateRender: true, imageLoaderLimit: 6, timeout: 30_000,
    crossOriginPolicy: 'Anonymous', ajaxWithCredentials: false,
  });
  viewer.canvas.setAttribute('aria-label', 'Imagen de la lámina. Rueda para zoom; flechas para recorrer; 0 para ajustar; F para pantalla completa.');
  viewer.canvas.setAttribute('aria-describedby', 'viewer-help');
  // El foco está en el canvas interactivo del motor, no en un segundo contenedor.
  element.removeAttribute('tabindex');
  // El motor da foco por código al hacer clic y puede activar :focus-visible.
  // Reservar el contorno para la entrada con Tab evita enmarcar la imagen con el ratón.
  document.addEventListener('keydown', event => {
    if (event.key === 'Tab') element.classList.add('keyboard-focus');
  });
  document.addEventListener('pointerdown', () => element.classList.remove('keyboard-focus'), { capture: true });
  let token = 0, image, first = false, pending, mode = 'fit', failed = false, ready = false;
  let background, matrix, colors = {};
  let resizeFrame, readyFrame, heldKey, heldTimer, magnification, mpp;
  const measurements = createMeasurements(viewer);
  const isExpanded = () => Boolean(element.closest('.viewer-card:fullscreen, .viewer-card.panel-expanded'));
  let expanded = isExpanded();

  function fillScreen(view) {
    const viewport = viewer.viewport;
    const bounds = viewer.world.getHomeBounds().rotate(view.rotation).getBoundingBox();
    // Dejar solo un 2 % de margen en el eje corto; el resto se recorre con arrastre.
    const zoom = Math.min(viewport.getMaxZoom(), .98 * Math.max(
      1 / bounds.width, 1 / (bounds.height * viewport.getAspectRatio())));
    const scale = image.viewportToImageZoom(zoom);
    return view.scale < scale ? { ...view, mode: 'free', scale } : view;
  }

  function state(current = false) {
    if (!image || !viewer.viewport) return;
    const center = image.viewportToImageCoordinates(viewer.viewport.getCenter(current));
    return { schema: 1, mode, center: { x: center.x, y: center.y },
      scale: image.viewportToImageZoom(viewer.viewport.getZoom(current)),
      rotation: normalizeAngle(viewer.viewport.getRotation(current)) };
  }
  function report() {
    if (!image) return;
    const view = state(true), viewport = viewer.viewport;
    measurements.update(view.scale);
    onView?.({ ...view, relativeZoom: viewport.getZoom(true) / viewport.getHomeZoom(),
      magnification, equivalent: view.scale * magnification.value,
      minScale: image.viewportToImageZoom(viewport.getMinZoom()),
      maxScale: image.viewportToImageZoom(viewport.getMaxZoom()),
      canZoomIn: viewport.getZoom() < viewport.getMaxZoom() * .99999,
      canZoomOut: viewport.getZoom() > viewport.getMinZoom() * 1.00001 });
  }
  function loading() {
    if (!image || !first || failed) return;
    const complete = image.getFullyLoaded() && !viewer.isAnimating();
    if (complete !== ready) {
      ready = complete;
      if (ready) onReady?.(); else onLoading?.();
    }
  }
  function restore(view) {
    if (!image || !view || view.schema !== 1 || !['fit', 'free'].includes(view.mode) ||
      !Number.isFinite(view.rotation) || !Number.isFinite(view.scale) || view.scale <= 0 ||
      !Number.isFinite(view.center?.x) || !Number.isFinite(view.center?.y)) return false;
    mode = view.mode;
    viewer.viewport.setRotation(view.rotation, true);
    if (mode === 'fit') viewer.viewport.goHome(true);
    else {
      viewer.viewport.zoomTo(image.imageToViewportZoom(view.scale), null, true);
      viewer.viewport.panTo(image.imageToViewportCoordinates(view.center.x, view.center.y), true);
      viewer.viewport.applyConstraints(true);
    }
    report();
    return true;
  }
  function home() {
    if (!image) return;
    stopKeys(); mode = 'fit'; viewer.viewport.goHome(); report();
  }
  function zoom(factor) {
    if (!image) return;
    mode = 'free'; viewer.viewport.zoomBy(factor); viewer.viewport.applyConstraints(); report();
  }
  function setMagnification(value) {
    if (!image || !MAGNIFICATION_PRESETS.includes(value)) return false;
    const viewport = viewer.viewport, target = image.imageToViewportZoom(value / magnification.value);
    if (target < viewport.getMinZoom() * (1 - 1e-8) || target > viewport.getMaxZoom() * (1 + 1e-8)) return false;
    stopKeys(); mode = 'free';
    viewport.zoomTo(Math.min(viewport.getMaxZoom(), Math.max(viewport.getMinZoom(), target)));
    viewport.applyConstraints(); report(); return true;
  }
  function rotate(degrees, absolute = false) {
    if (!image || !Number.isFinite(degrees)) return;
    stopKeys();
    const view = state();
    view.rotation = normalizeAngle(absolute ? degrees : view.rotation + degrees);
    restore(view);
  }
  function pan(x, y, fraction, immediately = false) {
    if (!image) return;
    mode = 'free';
    const viewport = viewer.viewport, size = viewport.getContainerSize();
    const delta = viewport.deltaPointsFromPixels(new OpenSeadragon.Point(x * size.x * fraction, y * size.y * fraction));
    viewport.panBy(delta, immediately); viewport.applyConstraints(immediately); report();
  }
  function stopKeys() { clearTimeout(heldTimer); heldTimer = undefined; heldKey = undefined; }
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  viewer.canvas.addEventListener('keydown', event => {
    if (event.target !== viewer.canvas || !image || event.isComposing || event.altKey || event.metaKey) return;
    const direction = arrows[event.key];
    if (direction) {
      if (event.ctrlKey && event.shiftKey) return;
      event.preventDefault();
      if (event.repeat) return;
      stopKeys();
      const fraction = event.ctrlKey ? .08 : event.shiftKey ? .55 : .3;
      heldKey = event.key;
      pan(...direction, fraction);
      const repeat = () => {
        if (!heldKey || document.activeElement !== viewer.canvas) return stopKeys();
        // Pasos menores a frecuencia fija: velocidad independiente de la repetición del SO.
        pan(...direction, fraction / 4, true);
        heldTimer = setTimeout(repeat, 50);
      };
      heldTimer = setTimeout(repeat, 300);
      return;
    }
    if ((event.ctrlKey && !event.shiftKey && event.code === 'Space') ||
      (!event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'p')) {
      event.preventDefault(); if (!event.repeat) onPhoto?.(); return;
    }
    if (event.ctrlKey) return;
    if (['+', '=', '-', '−'].includes(event.key)) {
      event.preventDefault(); if (!event.repeat) zoom(['-', '−'].includes(event.key) ? 1 / 1.2 : 1.2);
    } else if (event.key === '0') {
      event.preventDefault(); if (!event.repeat) home();
    } else if (!event.shiftKey && /^[1-5]$/.test(event.key)) {
      event.preventDefault(); if (!event.repeat) setMagnification(MAGNIFICATION_PRESETS[Number(event.key) - 1]);
    } else if (event.key.toLowerCase() === 'f') {
      event.preventDefault(); if (!event.repeat) onFullscreen?.();
    } else if (event.key.toLowerCase() === 'r') {
      event.preventDefault(); if (!event.repeat) rotate(event.shiftKey ? -15 : 15);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      if (!event.repeat) rotate((event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 1 : 15));
    }
  });
  viewer.canvas.addEventListener('keyup', event => { if (event.key === heldKey) stopKeys(); });
  viewer.canvas.addEventListener('blur', stopKeys);
  window.addEventListener('blur', stopKeys);
  document.addEventListener('visibilitychange', stopKeys);

  viewer.addHandler('canvas-scroll', event => {
    if (event.originalEvent.ctrlKey || event.originalEvent.metaKey) {
      event.preventDefaultAction = true; event.preventDefault = false;
    } else { mode = 'free'; stopKeys(); }
  });
  for (const name of ['canvas-double-click', 'canvas-drag', 'canvas-pinch', 'navigator-click', 'navigator-drag']) {
    viewer.addHandler(name, () => { if (image) { mode = 'free'; stopKeys(); } });
  }
  // Gesto de dos dedos: mover, ampliar y girar a la vez, con la imagen fija bajo los dedos.
  // El motor recibe un evento por dedo y mezcla posiciones de antes y después, por lo que la imagen
  // se desvía al ampliar y gira el doble. Aquí cada paso parte de la posición real de ambos dedos.
  // Los primeros grados se ignoran para que ampliar no tuerza la imagen.
  const rotationDeadZone = 12, straightenWithin = 5;
  let fingers, twist = 0, twisting = false;
  function follow(from, to, factor, degrees) {
    const viewport = viewer.viewport, anchor = viewport.pointFromPixel(from, true);
    if (degrees) viewport.setRotation(viewport.getRotation(true) + degrees, true);
    viewport.zoomTo(Math.min(viewport.getMaxZoom(), Math.max(viewport.getMinZoom(), viewport.getZoom(true) * factor)), null, true);
    viewport.panTo(viewport.getCenter(true).plus(anchor.minus(viewport.pointFromPixel(to, true))), true);
    viewport.applyConstraints(true); report();
  }
  viewer.addHandler('canvas-pinch', event => {
    if (!image || !touch.matches) return;
    event.preventDefaultPanAction = event.preventDefaultZoomAction = event.preventDefaultRotateAction = true;
    const [a, b] = [...event.gesturePoints].sort((x, y) => x.id - y.id).map(point => point.currentPos);
    const previous = fingers;
    fingers = { center: a.plus(b).divide(2), distance: Math.max(1, a.distanceTo(b)), angle: Math.atan2(a.y - b.y, a.x - b.x) * 180 / Math.PI };
    if (!previous) return;
    const turn = normalizeAngle(fingers.angle - previous.angle + 180) - 180, turning = twisting;
    if (!twisting) { twist += turn; twisting = Math.abs(twist) >= rotationDeadZone; }
    follow(previous.center, fingers.center, fingers.distance / previous.distance, turning ? turn : 0);
  });
  viewer.canvas.addEventListener('pointerdown', () => { fingers = undefined; twist = 0; twisting = false; }, { capture: true });
  for (const name of ['pointerup', 'pointercancel']) viewer.canvas.addEventListener(name, () => {
    if (!twisting || !image || !fingers) return;
    twisting = false;
    // Al soltar cerca de una posición recta, enderezar.
    const rotation = viewer.viewport.getRotation(true), rest = Math.round(rotation / 90) * 90 - rotation;
    if (rest && Math.abs(rest) <= straightenWithin) follow(fingers.center, fingers.center, 1, rest);
  });
  viewer.addHandler('tile-drawn', event => {
    if (!image || event.tiledImage !== image) return;
    if (!first) {
      first = true; element.classList.remove('restoring');
      measurements.reset(image, mpp); measurements.update(state(true).scale);
      onDraw?.();
    }
  });
  viewer.addHandler('open', () => {
    if (!pending || pending.token !== token) return;
    image = viewer.world.getItemAt(0);
    if (!restore(pending.view)) { mode = 'fit'; viewer.viewport.setRotation(0, true); viewer.viewport.goHome(true); }
    if (isExpanded() && !pending.view) restore(fillScreen(state()));
    report();
    pending.resolve(); pending = undefined;
  });
  viewer.addHandler('open-failed', () => {
    if (!pending) return;
    const error = new Error('No se pudo abrir la estructura del archivo. Revisa su compatibilidad SVS/TIFF.');
    pending.reject(error); pending = undefined;
  });
  viewer.addHandler('tile-load-failed', event => {
    if (!image || event.tiledImage !== image || /abort/i.test(event.message || '')) return;
    failed = true; onError(new Error('No se pudo dibujar una región de la imagen. Revisa la conexión o vuelve a abrir la lámina.'));
  });
  viewer.addHandler('viewport-change', report);
  viewer.addHandler('animation-finish', report);
  viewer.addHandler('update-viewport', () => {
    // El evento de dibujo precede a la actualización final de isAnimating en el motor.
    cancelAnimationFrame(readyFrame);
    readyFrame = requestAnimationFrame(loading);
  });

  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      const wasExpanded = expanded;
      expanded = isExpanded();
      if (!image || !element.clientWidth || !element.clientHeight) return;
      const view = state();
      viewer.viewport.resize(new OpenSeadragon.Point(element.clientWidth, element.clientHeight), true);
      restore(expanded && !wasExpanded ? fillScreen(view) : view);
    });
  });
  observer.observe(element);

  function close() {
    mpp = undefined; measurements.reset();
    token++; stopKeys(); cancelAnimationFrame(resizeFrame); cancelAnimationFrame(readyFrame);
    pending?.reject(new DOMException('Apertura cancelada', 'AbortError')); pending = undefined;
    background = undefined;
    image = undefined; magnification = undefined; first = false; failed = false; ready = false; mode = 'fit';
    element.classList.add('restoring'); viewer.close();
  }
  return {
    async open(input, view, kind = 'slide') {
      close();
      const current = token;
      if (kind === 'photo') {
        // Fotografía JPEG guardada desde el visor: imagen simple, sin pirámide ni etiqueta.
        magnification = readMagnification(undefined);
        await new Promise((resolve, reject) => {
          pending = { resolve, reject, view, token: current };
          viewer.open({ type: 'image', url: input, crossOriginPolicy: 'Anonymous', ajaxWithCredentials: false });
        });
        if (current !== token) throw new DOMException('Apertura cancelada', 'AbortError');
        const size = image.getContentSize();
        return { width: size.x, height: size.y };
      }
      if (input instanceof Blob) {
        // Las láminas locales no pasan por la comprobación del cargador.
        await inspectTiffChain(async (start, length) => {
          if (current !== token) throw new DOMException('Apertura cancelada', 'AbortError');
          return new Uint8Array(await input.slice(start, start + length).arrayBuffer());
        }, input.size);
      }
      const sources = await OpenSeadragon.GeoTIFFTileSource.getAllTileSources(input, {
        // La miniatura SVS en tiras puede tener la proporción de la pirámide.
        // Usarla como nivel del mapa fija cientos de tiras en la caché y
        // desplaza las teselas visibles. La etiqueta sigue disponible aparte.
        imagesFilter(page, index, pages) {
          if (isLabelDescription(page.getFileDirectory().ImageDescription)) return !compactSlide;
          return page.isTiled || !pages[0].isTiled ||
            !pages.slice(1).some(other => other.isTiled);
        },
        logLatency: false,
        GeoTIFFOptions: { allowFullFile: false, blockSize: 65536, cacheSize: 100, maxRanges: 1 },
      });
      if (current !== token) throw new DOMException('Apertura cancelada', 'AbortError');
      if (!sources.length) throw new Error('No se encontró una imagen compatible en el archivo.');
      sources.sort((a, b) => b.width * b.height - a.width * a.height);
      const source = sources[0];
      // Leer solo la descripción de la imagen principal de esta pirámide, no la etiqueta ni los niveles reducidos.
      const primary = source.GeoTIFFImages?.reduce((largest, page) =>
        !largest || page.getWidth() * page.getHeight() > largest.getWidth() * largest.getHeight() ? page : largest, undefined);
      // Empezar antes del primer dibujo para que el cambio de color se note lo menos posible.
      background = readBackground(source.GeoTIFFImages).catch(() => undefined);
      const description = primary?.getFileDirectory()?.ImageDescription;
      magnification = readMagnification(description);
      if (primary?.getWidth() === source.width && primary.getHeight() === source.height) {
        mpp = readMicronsPerPixel(description);
      }
      await new Promise((resolve, reject) => { pending = { resolve, reject, view, token: current }; viewer.open(source); });
      if (current !== token) throw new DOMException('Apertura cancelada', 'AbortError');
      return { width: source.width, height: source.height, label: findLabelImage(sources) };
    },
    close, state, restore, zoom, home, rotate, setMagnification,
    // Una medida por lámina; sin fondo claro o si falla la lectura devuelve undefined.
    measureBackground() { return background; },
    setColors({ scanner, violet, ...adjustments }) {
      colors = adjustments;
      const next = colorMatrix(scanner, violet);
      matrix = isNeutral(next) ? undefined : next;
      if (matrix) document.getElementById('scanner-matrix').setAttribute('values', svgMatrix(matrix));
      viewer.drawer.canvas.style.filter = (matrix ? 'url("#scanner-filter") ' : '') + colorFilter(colors);
      if (viewer.navigator) viewer.navigator.drawer.canvas.style.filter = matrix ? 'url("#scanner-filter")' : '';
    },
    photograph() {
      if (!image || !first) throw new Error('Abre una lámina antes de fotografiar.');
      const source = viewer.drawer.canvas;
      const canvas = snapshot(source, colors, getComputedStyle(element.parentElement).backgroundColor, matrix);
      const crop = centralCrop(source.width, source.height);
      measurements.stamp(canvas, (source.width / viewer.viewport.getContainerSize().x) * (canvas.width / crop.width));
      return canvas;
    },
    focus() { viewer.canvas.focus({ preventScroll: true }); },
  };
}
