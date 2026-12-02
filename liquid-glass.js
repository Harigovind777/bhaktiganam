/* Liquid glass, without React.

   Adapted from Aceternity UI's liquid-glass component (ui.aceternity.com).
   A displacement map shaped like a glass dome bends whatever sits behind the
   element, through an SVG filter used as `backdrop-filter`.

   Only Chromium browsers (Chrome, Edge, Android Chrome) can use an SVG filter
   as a backdrop filter. Safari, every iPhone browser and Firefox get frosted
   glass instead, and "reduce transparency" gets no glass at all.

   The glass is a layer behind the element's content, not the element itself:
   Chrome blurs an element's own content when it holds a video or an iframe
   and has an SVG backdrop filter.

   The element says which one it got in `data-glass`: "refract", "frost" or
   "off". For "refract" and "frost", give the element a see-through background
   (the tint); the glass blurs and bends it together with the page behind.
   Keep that tint dark or light enough for the text on its own, so the text
   stays readable even where a browser draws no glass.

   Usage:
     import { liquidGlass } from "./liquid-glass.js";
     liquidGlass(element, { bevel: 16, scale: 40 });   // element must be positioned
*/

const DEFAULTS = {
  radius: null,      // px; null reads the element's own border-radius
  bevel: 14,         // width of the rim that bends light, px
  scale: 48,         // how far the rim bends, px
  aberration: 4,     // colour fringe at the rim, px
  frost: 0.4,        // blur after bending, px
  saturate: 1.8,
  frostFilter: 'blur(18px) saturate(1.5)', // what non-Chromium browsers get
  refract: true,     // set false to force frosted glass (e.g. slow phones)
};

let counter = 0;

export function liquidGlass(el, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const mode = !matchMedia('(prefers-reduced-transparency: reduce)').matches
    ? (o.refract && canRefract() ? 'refract' : 'frost')
    : 'off';
  el.dataset.glass = mode;
  if (mode === 'off') return { mode, destroy() {} };

  // The glass layer sits under everything else in the element. The element
  // must be positioned (relative, absolute, fixed or sticky) in its CSS.
  el.style.isolation = 'isolate';
  const layer = document.createElement('span');
  layer.setAttribute('aria-hidden', 'true');
  layer.className = 'lg-layer';
  layer.style.cssText = 'position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none';
  el.prepend(layer);

  setBackdrop(layer, o.frostFilter);
  if (mode === 'frost') return { mode, destroy() { layer.remove(); } };

  const holder = document.createElement('span');
  holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
  layer.append(holder);

  let blobUrl = null;
  let timer = 0;
  let built = '';
  let alive = true;

  async function rebuild() {
    const rect = el.getBoundingClientRect();
    const w = Math.max(1, Math.round(el.offsetWidth || rect.width));
    const h = Math.max(1, Math.round(el.offsetHeight || rect.height));
    if (w < 4 || h < 4) return;
    const r = o.radius ?? (parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);
    const radius = Math.min(r, w / 2, h / 2);
    const bevel = Math.min(o.bevel, Math.min(w, h) / 2);
    const key = `${w}x${h}r${radius}`;
    if (key === built) return;
    built = key;

    const url = await displacementBlobUrl({ width: w, height: h, radius, bevelDepth: bevel, dpr: Math.min(devicePixelRatio || 1, 2) });
    await new Promise((done) => { const img = new Image(); img.onload = img.onerror = done; img.src = url; });
    if (!alive || built !== key) { URL.revokeObjectURL(url); return; }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = url;

    // A fresh id each time, because browsers cache filter output by id.
    const id = `lg-${++counter}-${Date.now().toString(36)}`;
    holder.innerHTML = filterSvg({ id, mapUrl: url, width: w, height: h, scale: o.scale, aberration: o.aberration, frost: o.frost });
    setBackdrop(layer, `url(#${id}) blur(0.5px) saturate(${o.saturate}) brightness(1.02)`);
  }

  const ro = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(rebuild, built ? 150 : 0); });
  ro.observe(el);

  return {
    mode,
    destroy() {
      alive = false;
      ro.disconnect();
      clearTimeout(timer);
      layer.remove();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    },
  };
}

function setBackdrop(el, value) {
  el.style.backdropFilter = value;
  el.style.webkitBackdropFilter = value;
}

// Chromium only. Safari (and every browser on iPhone, which are all Safari
// inside) and Firefox accept the CSS but draw nothing.
function canRefract() {
  const ua = navigator.userAgent;
  if (!/Chrome\/|Chromium\/|Edg\//.test(ua) || /iPhone|iPad|iPod|CriOS|EdgiOS|Firefox/.test(ua)) return false;
  return typeof CSS !== 'undefined' && CSS.supports && CSS.supports('backdrop-filter', 'url(#x)');
}

/* ---------- Displacement map ----------
   R = horizontal bend, G = vertical bend, B = rim highlight, A = shape.
   Grey (128) means no bend. */

// Signed distance to a rounded box centred on the origin; negative inside.
function sdRoundedBox(px, py, halfW, halfH, r) {
  const qx = Math.abs(px) - halfW + r;
  const qy = Math.abs(py) - halfH + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

// Slope of a squircle dome, bent by Snell's law. x = 0 at the rim, 1 inside.
function bendFromDepth(x) {
  const u = 1 - Math.min(1, Math.max(0, x));
  const denom = (1 - u ** 4) ** 0.75;
  if (denom < 1e-6) return 0;
  const thetaI = Math.atan(Math.min(u ** 3 / denom, 8));
  const sinT = Math.sin(thetaI) / 1.5;
  if (sinT >= 1) return Math.sin(thetaI);
  return Math.sin(thetaI - Math.asin(sinT));
}

function phiTable(bevelPx) {
  const n = Math.max(1, Math.ceil(bevelPx));
  const phi = new Float32Array(n + 1);
  for (let d = 1; d <= n; d++) phi[d] = phi[d - 1] + bendFromDepth(d / n);
  return phi;
}

function samplePhi(phi, depth) {
  const max = phi.length - 1;
  if (depth <= 0) return phi[0];
  if (depth >= max) return phi[max];
  const i = Math.floor(depth);
  const f = depth - i;
  return phi[i] * (1 - f) + phi[i + 1] * f;
}

function displacementData({ width, height, radius, bevelDepth, dpr = 1, gain = 1.35, light = { x: -0.55, y: -0.85 } }) {
  const lightLen = Math.hypot(light.x, light.y) || 1;
  const lx = light.x / lightLen;
  const ly = light.y / lightLen;
  const W = Math.max(1, Math.round(width * dpr));
  const H = Math.max(1, Math.round(height * dpr));
  const halfW = W / 2;
  const halfH = H / 2;
  const r = Math.min(radius * dpr, halfW, halfH);
  const bevel = Math.max(1, bevelDepth * dpr);
  const phi = phiTable(bevel);

  const field = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const py = y - halfH + 0.5;
    for (let x = 0; x < W; x++) {
      const d = sdRoundedBox(x - halfW + 0.5, py, halfW, halfH, r);
      field[y * W + x] = d > 0 ? 0 : samplePhi(phi, Math.min(bevel, -d));
    }
  }

  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const py = y - halfH + 0.5;
    for (let x = 0; x < W; x++) {
      const px = x - halfW + 0.5;
      const i = (y * W + x) << 2;
      const d = sdRoundedBox(px, py, halfW, halfH, r);
      if (d > 0) {
        data[i] = data[i + 1] = data[i + 2] = 128;
        data[i + 3] = 0;
        continue;
      }
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(W - 1, x + 1);
      const y0 = Math.max(0, y - 1);
      const y1 = Math.min(H - 1, y + 1);
      const dPhiX = (field[y * W + x1] - field[y * W + x0]) / (x1 - x0 || 1);
      const dPhiY = (field[y1 * W + x] - field[y0 * W + x]) / (y1 - y0 || 1);
      // Capped so the rim squeezes the picture but never folds it over.
      const dx = Math.max(-1, Math.min(1, dPhiX * gain));
      const dy = Math.max(-1, Math.min(1, dPhiY * gain));

      let specular = 0;
      if (d >= -bevel) {
        const gx = sdRoundedBox(px + 1, py, halfW, halfH, r) - sdRoundedBox(px - 1, py, halfW, halfH, r);
        const gy = sdRoundedBox(px, py + 1, halfW, halfH, r) - sdRoundedBox(px, py - 1, halfW, halfH, r);
        const len = Math.hypot(gx, gy) || 1;
        const dot = (gx / len) * lx + (gy / len) * ly;
        const rim = 1 - Math.min(1, -d / bevel);
        specular = (Math.max(0, dot) + Math.max(0, -dot) * 0.35) * rim;
      }
      data[i] = 128 + dx * 127;
      data[i + 1] = 128 + dy * 127;
      data[i + 2] = Math.round(specular * 255);
      data[i + 3] = 255;
    }
  }
  return { data, width: W, height: H };
}

// A PNG blob URL, because WebKit refuses data: URLs inside feImage.
async function displacementBlobUrl(opts) {
  const { data, width, height } = displacementData(opts);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
  const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
  return URL.createObjectURL(blob);
}

/* ---------- SVG filter ---------- */

function filterSvg({ id, mapUrl, width, height, scale, aberration, frost }) {
  const pad = Math.ceil(scale + aberration + 4);
  const px = (pad / Math.max(1, width)) * 100;
  const py = (pad / Math.max(1, height)) * 100;
  const region = `x="-${px.toFixed(3)}%" y="-${py.toFixed(3)}%" width="${(100 + 2 * px).toFixed(3)}%" height="${(100 + 2 * py).toFixed(3)}%"`;
  // The map in pixels, matched to the element; % units wash out the rim.
  const map = `<feImage href="${mapUrl}" xlink:href="${mapUrl}" x="0" y="0" width="${width}" height="${height}" result="map" preserveAspectRatio="none"/>`;
  const displace = (s, result) =>
    `<feDisplacementMap in="SourceGraphic" in2="map" scale="${s}" xChannelSelector="R" yChannelSelector="G" result="${result}"/>`;
  const body = aberration <= 0
    ? displace(scale, 'rgb')
    : `${displace(scale + aberration, 'dispR')}
  <feColorMatrix in="dispR" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="red"/>
  ${displace(scale, 'dispG')}
  <feColorMatrix in="dispG" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="green"/>
  ${displace(Math.max(0, scale - aberration), 'dispB')}
  <feColorMatrix in="dispB" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="blue"/>
  <feBlend in="red" in2="green" mode="screen" result="rg"/>
  <feBlend in="rg" in2="blue" mode="screen" result="rgb"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden"><filter id="${id}" color-interpolation-filters="sRGB" ${region}>
  ${map}
  ${body}
  <feGaussianBlur in="rgb" stdDeviation="${frost}"/>
</filter></svg>`;
}
