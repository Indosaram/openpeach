/**
 * OpenPeach Multi-Worker Compositor
 * - Primary backend: Real Skia / CanvasKit WASM (`canvaskit-wasm`) with WebGL or SW OffscreenCanvas surface,
 *   real SF Pro font shaping via `ParagraphBuilder`, and real Liquid Glass backdrop blur (`ImageFilter.MakeBlur`)
 * - Loads real wasm32-unknown-unknown engine (`./openpeach_engine.wasm`) for spring physics
 * - Retains WebGPU WGSL & OffscreenCanvas 2D fallback pipelines if CanvasKit is unavailable
 */

let canvas = null;
let ctx = null;
let backdropCanvas = null;
let backdropCtx = null;
let logicalWidth = 393;
let logicalHeight = 852;
let dpr = 1;

let currentScene = null;
let currentDamageRects = [];
let showHitboxes = false;
let showDamage = false;
let backendName = 'Skia-CanvasKit-Wasm';
let skiaLoaded = false;
let skiaFontLoaded = false;
let webgpuAvailable = false;
let assetBaseUrl = null;
let assetOverrides = null;

function normalizeBaseUrl(rawBaseUrl) {
  if (typeof rawBaseUrl === 'string' && rawBaseUrl.trim().length > 0) {
    const trimmed = rawBaseUrl.trim();
    const withSlash = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
    try {
      return new URL(withSlash).href;
    } catch {
      // Fall through to location-based default
    }
  }
  try {
    if (typeof self !== 'undefined' && self.location && typeof self.location.href === 'string') {
      return new URL('./', self.location.href).href;
    }
  } catch {
    // Ignore invalid location
  }
  return 'http://localhost/';
}

function resolveAssetUrl(relativePath, baseUrlOverride) {
  const clean = String(relativePath || '').replace(/^\/+/, '');
  const base = normalizeBaseUrl(baseUrlOverride !== undefined ? baseUrlOverride : assetBaseUrl);
  return new URL(clean, base).href;
}

// ---------------------------------------------------------------------------
// 1. WebAssembly Engine Loader (`openpeach_engine.wasm` resolved via baseUrl)
// ---------------------------------------------------------------------------
let wasmExports = null;
let wasmLoaded = false;

async function loadWasmEngine() {
  const wasmUrl = resolveAssetUrl(
    (assetOverrides && assetOverrides.engineWasmUrl) || 'openpeach_engine.wasm'
  );
  try {
    if (typeof WebAssembly === 'undefined' || typeof fetch !== 'function') {
      return false;
    }

    let result = null;
    if (typeof WebAssembly.instantiateStreaming === 'function') {
      try {
        result = await WebAssembly.instantiateStreaming(fetch(wasmUrl), {});
      } catch {
        const resp = await fetch(wasmUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const bytes = await resp.arrayBuffer();
        result = await WebAssembly.instantiate(bytes, {});
      }
    } else {
      const resp = await fetch(wasmUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const bytes = await resp.arrayBuffer();
      result = await WebAssembly.instantiate(bytes, {});
    }

    const exports = result && result.instance ? result.instance.exports : null;
    if (
      exports &&
      typeof exports.op_wasm_spring_step === 'function' &&
      typeof exports.op_wasm_spring_velocity === 'function'
    ) {
      wasmExports = exports;
      wasmLoaded = true;
      return true;
    }
  } catch {
    // Graceful JS fallback when WASM cannot be fetched/instantiated
  }
  wasmExports = null;
  wasmLoaded = false;
  return false;
}

const DEFAULT_SPRING = { stiffness: 180, damping: 22, mass: 1, precision: 0.01 };
const nodeSpringStates = new Map();
// Spring keys resolved during the frame being painted; states for keys not seen are pruned.
let springKeysSeenThisFrame = null;

function beginSpringFrame() {
  springKeysSeenThisFrame = new Set();
}

function endSpringFrame() {
  for (const key of nodeSpringStates.keys()) {
    if (!springKeysSeenThisFrame.has(key)) nodeSpringStates.delete(key);
  }
  springKeysSeenThisFrame = null;
}

function stepSpringValue(value, velocity, target, dt, cfg = DEFAULT_SPRING) {
  const stiffness = cfg.stiffness ?? DEFAULT_SPRING.stiffness;
  const damping = cfg.damping ?? DEFAULT_SPRING.damping;
  const mass = cfg.mass ?? DEFAULT_SPRING.mass;
  const precision = cfg.precision ?? DEFAULT_SPRING.precision;

  let nextValue;
  let nextVelocity;

  if (wasmLoaded && wasmExports) {
    nextValue = wasmExports.op_wasm_spring_step(value, velocity, target, dt, stiffness, damping, mass);
    nextVelocity = wasmExports.op_wasm_spring_velocity(value, velocity, target, dt, stiffness, damping, mass);
  } else {
    const clampedDt = Math.min(0.05, Math.max(0.001, Number.isFinite(dt) ? dt : 1 / 60));
    const safeMass = Number.isFinite(mass) && mass > 0 ? mass : 1;
    const accel = (-stiffness * (value - target) - damping * velocity) / safeMass;
    nextVelocity = velocity + accel * clampedDt;
    nextValue = value + nextVelocity * clampedDt;
  }

  const settled = Math.abs(nextValue - target) <= precision && Math.abs(nextVelocity) <= precision;
  return {
    value: settled ? target : nextValue,
    velocity: settled ? 0 : nextVelocity,
    settled,
  };
}

function finiteNumber(val, fallback) {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function clampUnit(val, fallback) {
  const n = finiteNumber(val, fallback);
  return Math.min(1, Math.max(0, n));
}

function resolveNodeTransform(node, nodeKey, dt) {
  const raw = node.presentationTransform || {};
  const target = {
    translateX: finiteNumber(raw.translateX, 0),
    translateY: finiteNumber(raw.translateY, 0),
    scale: finiteNumber(raw.scale, 1),
    scaleX: finiteNumber(raw.scaleX, 1),
    scaleY: finiteNumber(raw.scaleY, 1),
    rotate: finiteNumber(raw.rotate, 0),
    anchorX: finiteNumber(raw.anchorX, 0.5),
    anchorY: finiteNumber(raw.anchorY, 0.5),
    opacity: clampUnit(raw.opacity, 1),
  };
  if (!node.spring) {
    return target;
  }
  if (springKeysSeenThisFrame) springKeysSeenThisFrame.add(nodeKey);

  const cfg = typeof node.spring === 'object' ? node.spring : DEFAULT_SPRING;
  let state = nodeSpringStates.get(nodeKey);
  if (!state) {
    state = {
      tx: { value: target.translateX, velocity: 0 },
      ty: { value: target.translateY, velocity: 0 },
      scale: { value: target.scale, velocity: 0 },
      scaleX: { value: target.scaleX, velocity: 0 },
      scaleY: { value: target.scaleY, velocity: 0 },
      rotate: { value: target.rotate, velocity: 0 },
      anchorX: { value: target.anchorX, velocity: 0 },
      anchorY: { value: target.anchorY, velocity: 0 },
      opacity: { value: target.opacity, velocity: 0 },
    };
    nodeSpringStates.set(nodeKey, state);
    return target;
  }

  state.tx = stepSpringValue(state.tx.value, state.tx.velocity, target.translateX, dt, cfg);
  state.ty = stepSpringValue(state.ty.value, state.ty.velocity, target.translateY, dt, cfg);
  state.scale = stepSpringValue(state.scale.value, state.scale.velocity, target.scale, dt, cfg);
  state.scaleX = stepSpringValue(state.scaleX.value, state.scaleX.velocity, target.scaleX, dt, cfg);
  state.scaleY = stepSpringValue(state.scaleY.value, state.scaleY.velocity, target.scaleY, dt, cfg);
  state.rotate = stepSpringValue(state.rotate.value, state.rotate.velocity, target.rotate, dt, cfg);
  state.anchorX = stepSpringValue(state.anchorX.value, state.anchorX.velocity, target.anchorX, dt, cfg);
  state.anchorY = stepSpringValue(state.anchorY.value, state.anchorY.velocity, target.anchorY, dt, cfg);
  state.opacity = stepSpringValue(state.opacity.value, state.opacity.velocity, target.opacity, dt, cfg);

  return {
    translateX: state.tx.value,
    translateY: state.ty.value,
    scale: state.scale.value,
    scaleX: state.scaleX.value,
    scaleY: state.scaleY.value,
    rotate: state.rotate.value,
    anchorX: state.anchorX.value,
    anchorY: state.anchorY.value,
    opacity: clampUnit(state.opacity.value, 1),
  };
}

const NAMED_COLORS = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 1],
  white: [1, 1, 1, 1],
  red: [1, 0, 0, 1],
  green: [0, 0.502, 0, 1],
  blue: [0, 0, 1, 1],
  yellow: [1, 1, 0, 1],
  orange: [1, 0.647, 0, 1],
  purple: [0.502, 0, 0.502, 1],
  pink: [1, 0.753, 0.796, 1],
  cyan: [0, 1, 1, 1],
  gray: [0.502, 0.502, 0.502, 1],
  grey: [0.502, 0.502, 0.502, 1],
};

function parseColorToRGBA(colorStr, fallback = [0, 0, 0, 0]) {
  if (!colorStr || typeof colorStr !== 'string') return fallback;
  const s = colorStr.trim().toLowerCase();
  if (NAMED_COLORS[s]) return NAMED_COLORS[s];

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      return [
        parseInt(hex[0] + hex[0], 16) / 255,
        parseInt(hex[1] + hex[1], 16) / 255,
        parseInt(hex[2] + hex[2], 16) / 255,
        hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1,
      ];
    }
    if (hex.length === 6 || hex.length === 8) {
      return [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
        hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
      ];
    }
  }

  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (m) {
    return [
      Math.min(255, Math.max(0, Number(m[1]))) / 255,
      Math.min(255, Math.max(0, Number(m[2]))) / 255,
      Math.min(255, Math.max(0, Number(m[3]))) / 255,
      m[4] !== undefined ? Math.min(1, Math.max(0, Number(m[4]))) : 1,
    ];
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// 2. Primary Skia / CanvasKit Rendering Pipeline
// ---------------------------------------------------------------------------
let CanvasKit = null;
let skiaSurface = null;
let skiaFontProvider = null;
// Decoded SkImages keyed by a cheap fingerprint of the data URI. Map order is LRU order;
// evicted images are .delete()'d. Failed decodes are remembered so they are not retried per frame.
const SKIA_IMAGE_CACHE_LIMIT = 64;
const SKIA_FAILED_IMAGE_LIMIT = 256;
const skiaImageCache = new Map();
const skiaFailedImageKeys = new Set();

/**
 * Bounded-cost fingerprint of a (possibly multi-MB) base64 string: its length plus two FNV-style
 * lanes over the head, the tail (where PNG CRC / JPEG EOI data lives) and a strided sample.
 */
function imageDataKey(data) {
  const n = data.length;
  const WINDOW = 1024;
  let h1 = 0x811c9dc5;
  let h2 = 0x9747b28c;
  const mix = (i) => {
    const code = data.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x5bd1e995);
  };
  if (n <= WINDOW * 3) {
    for (let i = 0; i < n; i++) mix(i);
  } else {
    for (let i = 0; i < WINDOW; i++) mix(i);
    const step = Math.max(1, Math.floor((n - 2 * WINDOW) / WINDOW));
    for (let i = WINDOW; i < n - WINDOW; i += step) mix(i);
    for (let i = n - WINDOW; i < n; i++) mix(i);
  }
  return n + ':' + (h1 >>> 0).toString(36) + ':' + (h2 >>> 0).toString(36);
}

function getCachedSkImage(ck, data) {
  const key = imageDataKey(data);
  const cached = skiaImageCache.get(key);
  if (cached) {
    skiaImageCache.delete(key);
    skiaImageCache.set(key, cached);
    return cached;
  }
  if (skiaFailedImageKeys.has(key)) return null;

  let skImg = null;
  try {
    const bin = atob(data.replace(/^data:[^;]+;base64,/, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    skImg = ck.MakeImageFromEncoded(bytes);
  } catch {
    skImg = null;
  }
  if (!skImg) {
    skiaFailedImageKeys.add(key);
    if (skiaFailedImageKeys.size > SKIA_FAILED_IMAGE_LIMIT) {
      skiaFailedImageKeys.delete(skiaFailedImageKeys.values().next().value);
    }
    return null;
  }

  skiaImageCache.set(key, skImg);
  if (skiaImageCache.size > SKIA_IMAGE_CACHE_LIMIT) {
    const [oldestKey, oldestImg] = skiaImageCache.entries().next().value;
    skiaImageCache.delete(oldestKey);
    oldestImg.delete();
  }
  return skImg;
}

async function initSkia(targetCanvas) {
  try {
    if (typeof importScripts !== 'function') return false;
    const ckJsPath = (assetOverrides && assetOverrides.canvaskitJsUrl) || 'canvaskit/canvaskit.js';
    const ckWasmOverride = assetOverrides && assetOverrides.canvaskitWasmUrl;
    importScripts(resolveAssetUrl(ckJsPath));
    if (typeof self.CanvasKitInit !== 'function') return false;

    const ck = await self.CanvasKitInit({
      locateFile: (file) => {
        if (ckWasmOverride && file === 'canvaskit.wasm') {
          return resolveAssetUrl(ckWasmOverride);
        }
        return resolveAssetUrl('canvaskit/' + file);
      },
    });
    if (!ck) return false;

    const provider = ck.TypefaceFontProvider.Make();
    let loadedFont = false;
    const fontGroups = [
      {
        urls: [resolveAssetUrl('fonts/Inter-Variable.ttf'), resolveAssetUrl('fonts/SFNS.ttf')],
        families: [
          'SF Pro',
          'SF Pro Text',
          'SF Pro Display',
          'Inter',
          '-apple-system',
          'BlinkMacSystemFont',
          'system-ui',
          'sans-serif',
        ],
      },
      {
        urls: [resolveAssetUrl('fonts/JetBrainsMono-Variable.ttf'), resolveAssetUrl('fonts/SFNSMono.ttf')],
        families: ['SF Mono', 'SFMono-Regular', 'JetBrains Mono', 'ui-monospace', 'monospace'],
      },
    ];

    for (const group of fontGroups) {
      for (const url of group.urls) {
        try {
          const resp = await fetch(url);
          if (resp && resp.ok) {
            const buf = await resp.arrayBuffer();
            if (buf && buf.byteLength > 0) {
              for (const fam of group.families) {
                provider.registerFont(buf, fam);
              }
              loadedFont = true;
              break;
            }
          }
        } catch {
          // Ignore missing font candidate and try next fallback
        }
      }
    }

    let surface = null;
    let resolvedBackend = 'Skia-CanvasKit-Wasm';
    if (typeof ck.MakeWebGLCanvasSurface === 'function') {
      try {
        surface = ck.MakeWebGLCanvasSurface(targetCanvas);
        if (surface) {
          resolvedBackend = 'Skia-CanvasKit-WebGL';
        }
      } catch {
        surface = null;
      }
    }
    if (!surface && typeof ck.MakeSWCanvasSurface === 'function') {
      try {
        surface = ck.MakeSWCanvasSurface(targetCanvas);
        if (surface) {
          resolvedBackend = 'Skia-CanvasKit-Wasm';
        }
      } catch {
        surface = null;
      }
    }

    if (!surface) {
      provider.delete();
      return false;
    }

    CanvasKit = ck;
    skiaSurface = surface;
    skiaFontProvider = provider;
    skiaLoaded = true;
    skiaFontLoaded = loadedFont;
    backendName = resolvedBackend;
    return true;
  } catch {
    CanvasKit = null;
    skiaSurface = null;
    skiaLoaded = false;
    skiaFontLoaded = false;
    return false;
  }
}

function skiaColor(ck, colorStr, fallback = [0, 0, 0, 0]) {
  const [r, g, b, a] = parseColorToRGBA(colorStr, fallback);
  return ck.Color4f(r, g, b, a);
}

// <worker-text-style>
// Layout measures text with packages/core/src/skia-renderer.ts buildSkiaParagraph (Apple system
// tracking plus wght/opsz variations); drawing with any other style makes glyph runs wider than
// the laid-out box and wraps them. This is a classic worker with no module graph, so the rule is
// mirrored here; packages/web/test/compositor-text-style.test.ts checks it against core layout.
const SYSTEM_SF_FAMILIES = ['SF Pro', 'SF Pro Text', 'SF Pro Display'];
const APPLE_SYSTEM_TRACKING = [
  [12, undefined],
  [13.5, -0.08],
  [14.5, -0.15],
  [15.5, -0.23],
  [16.5, -0.31],
  [17.5, -0.43],
  [20.5, -0.45],
  [23.5, -0.26],
  [27.5, 0.36],
  [33.5, 0.38],
  [Infinity, 0.4],
];

function numericFontWeight(weight) {
  if (weight == null) return 400;
  const w = typeof weight === 'string' ? weight.trim().toLowerCase() : weight;
  const named = { thin: 100, extralight: 200, ultralight: 200, light: 300, normal: 400, regular: 400, medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, ultrabold: 800, heavy: 800, black: 900 };
  if (typeof w === 'string' && named[w] !== undefined) return named[w];
  const n = Number(w);
  return Number.isFinite(n) && n > 0 ? n : 400;
}

function layoutTextStyleExtras(st, fontSize) {
  const usesSystemSF = !st.fontFamily || SYSTEM_SF_FAMILIES.includes(st.fontFamily);
  const letterSpacing =
    typeof st.letterSpacing === 'number' && Number.isFinite(st.letterSpacing)
      ? st.letterSpacing
      : usesSystemSF
        ? APPLE_SYSTEM_TRACKING.find(([maxSize]) => fontSize <= maxSize)[1]
        : undefined;
  return {
    letterSpacing,
    fontVariations: [
      { axis: 'wght', value: numericFontWeight(st.fontWeight) },
      { axis: 'opsz', value: fontSize },
    ],
  };
}
// </worker-text-style>

function skiaFontWeight(ck, weight) {
  if (weight == null) return ck.FontWeight.Normal;
  const w = typeof weight === 'string' ? weight.trim().toLowerCase() : weight;
  if (w === 'thin' || w === 100 || w === '100') return ck.FontWeight.Thin;
  if (w === 'light' || w === 300 || w === '300') return ck.FontWeight.Light;
  if (w === 'medium' || w === 500 || w === '500') return ck.FontWeight.Medium;
  if (w === 'semibold' || w === 600 || w === '600') return ck.FontWeight.SemiBold;
  if (w === 'bold' || w === 700 || w === '700') return ck.FontWeight.Bold;
  if (w === 'extrabold' || w === 'heavy' || w === 800 || w === '800') return ck.FontWeight.ExtraBold;
  if (w === 'black' || w === 900 || w === '900') return ck.FontWeight.Black;
  return ck.FontWeight.Normal;
}

function skiaTextAlign(ck, align) {
  switch (align) {
    case 'center':
      return ck.TextAlign.Center;
    case 'right':
      return ck.TextAlign.Right;
    case 'justify':
      return ck.TextAlign.Justify;
    default:
      return ck.TextAlign.Left;
  }
}

// Core Animation continuous corners, mirrored from packages/core/src/skia-renderer.ts
// (continuousRoundedRectCommands); see the measurement and its source there.
const CONTINUOUS_CORNER_EDGE = 1.528665;
const CONTINUOUS_CORNER_CUBICS = [
  [1.088492957618529, 0, 0.8684069440630023, 0, 0.6314937928309925, 0.074911387847016],
  [0.37282382662574665, 0.16905955604437, 0.16905955604437, 0.37282382662574665, 0.074911387847016, 0.6314937928309925],
  [0, 0.8684069440630023, 0, 1.088492957618529, 0, 1.5286649847295823],
];

// SwiftUI's own RoundedCornerStyle.continuous, mirrored from packages/core/src/skia-renderer.ts
// (swiftUIContinuousRoundedRectCommands); see the measurement and its source there.
const SWIFTUI_CORNER_EDGE = Math.fround(1.528665);
const SWIFTUI_CORNER_FULL_LEAD = [Math.fround(1.08849), Math.fround(0.868407)];
const SWIFTUI_CORNER_SHORT_LEAD = [Math.fround(0.96), Math.fround(0.82)];
const SWIFTUI_CORNER_MIDDLE = [Math.fround(0.631494), Math.fround(0.0749114), Math.fround(0.372824), Math.fround(0.16906)];

function swiftUIContinuousRoundedRectCommands(x, y, w, h, radius) {
  const r = Math.min(radius, w / 2, h / 2);
  const [ax, ay, bx, by] = SWIFTUI_CORNER_MIDDLE;
  const corners = [
    [x + w, y + h, 0, 1, -1, 0, h, w],
    [x, y + h, -1, 0, 0, -1, w, h],
    [x, y, 0, -1, 1, 0, h, w],
    [x + w, y, 1, 0, 0, 1, w, h],
  ];
  const lead = (side) => {
    const e = Math.min(SWIFTUI_CORNER_EDGE * r, side / 2) / r;
    const t = (e - 1) / (SWIFTUI_CORNER_EDGE - 1);
    return [
      e,
      SWIFTUI_CORNER_SHORT_LEAD[0] + t * (SWIFTUI_CORNER_FULL_LEAD[0] - SWIFTUI_CORNER_SHORT_LEAD[0]),
      SWIFTUI_CORNER_SHORT_LEAD[1] + t * (SWIFTUI_CORNER_FULL_LEAD[1] - SWIFTUI_CORNER_SHORT_LEAD[1]),
    ];
  };
  const at = (c, a, b) => [c[0] - a * r * c[2] + b * r * c[4], c[1] - a * r * c[3] + b * r * c[5]];
  const cmds = [['M', x + w, y + h / 2]];
  for (const c of corners) {
    const [ei, c1i, c2i] = lead(c[6]);
    const [eo, c1o, c2o] = lead(c[7]);
    cmds.push(['L', ...at(c, ei, 0)]);
    cmds.push(['C', ...at(c, c1i, 0), ...at(c, c2i, 0), ...at(c, ax, ay)]);
    cmds.push(['C', ...at(c, bx, by), ...at(c, by, bx), ...at(c, ay, ax)]);
    cmds.push(['C', ...at(c, 0, c2o), ...at(c, 0, c1o), ...at(c, 0, eo)]);
  }
  cmds.push(['Z']);
  return cmds;
}

function makeContinuousRoundedRectPath(ck, x, y, w, h, radius, style = 'continuous') {
  if (style === 'swiftui-continuous') {
    const cmds = swiftUIContinuousRoundedRectCommands(x, y, w, h, radius);
    return ck.Path.MakeFromSVGString(cmds.map((cmd) => cmd.join(' ')).join(' '));
  }
  const r = Math.min(radius, w / 2, h / 2);
  const corners = [
    [x + w, y, 1, 0, 0, 1],
    [x + w, y + h, 0, 1, -1, 0],
    [x, y + h, -1, 0, 0, -1],
    [x, y, 0, -1, 1, 0],
  ];
  const at = (c, a, b) => [c[0] - a * r * c[2] + b * r * c[4], c[1] - a * r * c[3] + b * r * c[5]];
  const cmds = [['M', ...at(corners[3], 0, CONTINUOUS_CORNER_EDGE)]];
  for (const corner of corners) {
    cmds.push(['L', ...at(corner, CONTINUOUS_CORNER_EDGE, 0)]);
    for (const k of CONTINUOUS_CORNER_CUBICS) {
      cmds.push(['C', ...at(corner, k[0], k[1]), ...at(corner, k[2], k[3]), ...at(corner, k[4], k[5])]);
    }
  }
  cmds.push(['Z']);
  const path = ck.Path.MakeFromSVGString(cmds.map((cmd) => cmd.join(' ')).join(' '));
  if (path === null) return null;
  const extent = CONTINUOUS_CORNER_EDGE * r;
  if (extent <= w / 2 && extent <= h / 2) return path;
  const bounds = ck.Path.MakeFromSVGString(`M ${x} ${y} H ${x + w} V ${y + h} H ${x} Z`);
  if (bounds === null) return path;
  try {
    const resolved = ck.Path.MakeFromOp(path, bounds, ck.PathOp.Intersect);
    if (resolved === null) return path;
    path.delete();
    return resolved;
  } finally {
    bounds.delete();
  }
}

function continuousCornerStyle(radius, cornerCurve) {
  if (radius <= 0) return null;
  if (cornerCurve !== undefined) return cornerCurve === 'circular' ? null : cornerCurve;
  return radius >= 6 ? 'continuous' : null;
}

function skiaDrawRRectOrRect(ck, skCanvas, x, y, w, h, radius, paint, cornerCurve) {
  const rect = ck.LTRBRect(x, y, x + w, y + h);
  if (radius > 0) {
    const style = continuousCornerStyle(radius, cornerCurve);
    if (style !== null) {
      const path = makeContinuousRoundedRectPath(ck, x, y, w, h, radius, style);
      if (path) {
        try {
          skCanvas.drawPath(path, paint);
          return;
        } finally {
          path.delete();
        }
      }
    }
    const r = Math.min(radius, w / 2, h / 2);
    skCanvas.drawRRect(ck.RRectXY(rect, r, r), paint);
  } else {
    skCanvas.drawRect(rect, paint);
  }
}

function paintAmbientWallpaperSkia(ck, skCanvas, w, h) {
  const bgShader = ck.Shader.MakeLinearGradient(
    [0, 0],
    [w, h],
    [
      skiaColor(ck, '#DCE7F9'),
      skiaColor(ck, '#ECE6F8'),
      skiaColor(ck, '#F6E7E1'),
    ],
    [0, 0.5, 1],
    ck.TileMode.Clamp
  );
  const paint = new ck.Paint();
  try {
    paint.setStyle(ck.PaintStyle.Fill);
    paint.setShader(bgShader);
    skCanvas.drawRect(ck.LTRBRect(0, 0, w, h), paint);
  } finally {
    bgShader.delete();
    paint.delete();
  }

  const blobs = [
    { x: w * 0.2, y: h * 0.16, r: 120, color: 'rgba(96, 165, 250, 0.32)' },
    { x: w * 0.82, y: h * 0.34, r: 140, color: 'rgba(244, 114, 182, 0.24)' },
    { x: w * 0.32, y: h * 0.72, r: 150, color: 'rgba(52, 211, 153, 0.20)' },
  ];
  for (const b of blobs) {
    const radShader = ck.Shader.MakeRadialGradient(
      [b.x, b.y],
      b.r,
      [skiaColor(ck, b.color), ck.Color4f(1, 1, 1, 0)],
      [0, 1],
      ck.TileMode.Clamp
    );
    const bp = new ck.Paint();
    try {
      bp.setAntiAlias(true);
      bp.setStyle(ck.PaintStyle.Fill);
      bp.setShader(radShader);
      skCanvas.drawCircle(b.x, b.y, b.r, bp);
    } finally {
      radShader.delete();
      bp.delete();
    }
  }
}

function paintLiquidGlassSkia(ck, skCanvas, w, h, radius, st, glassCfg) {
  const cfg = typeof glassCfg === 'object' ? glassCfg : {};
  const rect = ck.LTRBRect(0, 0, w, h);
  const clampedR = Math.min(radius > 0 ? radius : 16, w / 2, h / 2);
  const rrect = ck.RRectXY(rect, clampedR, clampedR);
  const sigma = Math.max(1.5, (cfg.blurRadius ?? 20) * 0.5);

  let blurFilter = null;
  let tintPaint = null;
  let specShader = null;
  let specPaint = null;
  let rimPaint = null;
  try {
    skCanvas.save();
    skCanvas.clipRRect(rrect, ck.ClipOp.Intersect, true);

    blurFilter = ck.ImageFilter.MakeBlur(sigma, sigma, ck.TileMode.Clamp, null);
    skCanvas.saveLayer(undefined, rect, blurFilter, 0);
    skCanvas.restore();

    tintPaint = new ck.Paint();
    tintPaint.setAntiAlias(true);
    tintPaint.setStyle(ck.PaintStyle.Fill);
    tintPaint.setColor(
      skiaColor(ck, cfg.tintColor ?? st.backgroundColor ?? 'rgba(255, 255, 255, 0.38)', [1, 1, 1, 0.38])
    );
    skCanvas.drawRRect(rrect, tintPaint);

    const specTop = cfg.specularOpacity ?? 0.42;
    specShader = ck.Shader.MakeLinearGradient(
      [0, 0],
      [0, h],
      [ck.Color4f(1, 1, 1, specTop), ck.Color4f(1, 1, 1, 0.06), ck.Color4f(1, 1, 1, 0.14)],
      [0, 0.38, 1],
      ck.TileMode.Clamp
    );
    specPaint = new ck.Paint();
    specPaint.setAntiAlias(true);
    specPaint.setStyle(ck.PaintStyle.Fill);
    specPaint.setShader(specShader);
    skCanvas.drawRRect(rrect, specPaint);

    skCanvas.restore();

    const rimW = st.borderWidth || 0.75;
    const inset = rimW / 2;
    const rimRect = ck.LTRBRect(inset, inset, Math.max(inset, w - inset), Math.max(inset, h - inset));
    const rimRRect = ck.RRectXY(rimRect, Math.max(0, clampedR - inset), Math.max(0, clampedR - inset));
    rimPaint = new ck.Paint();
    rimPaint.setAntiAlias(true);
    rimPaint.setStyle(ck.PaintStyle.Stroke);
    rimPaint.setStrokeWidth(rimW);
    rimPaint.setColor(
      skiaColor(ck, cfg.borderHighlight ?? st.borderColor ?? 'rgba(255, 255, 255, 0.82)', [1, 1, 1, 0.82])
    );
    skCanvas.drawRRect(rimRRect, rimPaint);
  } finally {
    if (blurFilter) blurFilter.delete();
    if (tintPaint) tintPaint.delete();
    if (specShader) specShader.delete();
    if (specPaint) specPaint.delete();
    if (rimPaint) rimPaint.delete();
  }
}

function computePresentationTransformMatrix(rect, transform) {
  const tx = finiteNumber(transform && transform.translateX, 0);
  const ty = finiteNumber(transform && transform.translateY, 0);
  const uniformScale = finiteNumber(transform && transform.scale, 1);
  const sx = uniformScale * finiteNumber(transform && transform.scaleX, 1);
  const sy = uniformScale * finiteNumber(transform && transform.scaleY, 1);
  const rotateRad = finiteNumber(transform && transform.rotate, 0);
  const anchorX = finiteNumber(transform && transform.anchorX, 0.5);
  const anchorY = finiteNumber(transform && transform.anchorY, 0.5);

  const ax = rect.width * anchorX;
  const ay = rect.height * anchorY;
  const px = rect.x + ax + tx;
  const py = rect.y + ay + ty;

  const cos = Math.abs(rotateRad) > 1e-9 ? Math.cos(rotateRad) : 1;
  const sin = Math.abs(rotateRad) > 1e-9 ? Math.sin(rotateRad) : 0;

  const a = cos * sx;
  const b = -sin * sy;
  const c = px - a * ax - b * ay;
  const d = sin * sx;
  const e = cos * sy;
  const f = py - d * ax - e * ay;

  return [a, b, c, d, e, f, 0, 0, 1];
}

function applyPresentationTransform(skCanvas, rect, transform) {
  const tx = finiteNumber(transform && transform.translateX, 0);
  const ty = finiteNumber(transform && transform.translateY, 0);
  const uniformScale = finiteNumber(transform && transform.scale, 1);
  const sx = uniformScale * finiteNumber(transform && transform.scaleX, 1);
  const sy = uniformScale * finiteNumber(transform && transform.scaleY, 1);
  const rotateRad = finiteNumber(transform && transform.rotate, 0);
  const anchorX = finiteNumber(transform && transform.anchorX, 0.5);
  const anchorY = finiteNumber(transform && transform.anchorY, 0.5);

  const ax = rect.width * anchorX;
  const ay = rect.height * anchorY;
  const px = rect.x + ax + tx;
  const py = rect.y + ay + ty;

  skCanvas.translate(px, py);
  if (Math.abs(rotateRad) > 1e-9) {
    skCanvas.rotate((rotateRad * 180) / Math.PI, 0, 0);
  }
  if (sx !== 1 || sy !== 1) {
    skCanvas.scale(sx, sy);
  }
  skCanvas.translate(-ax, -ay);
}

function applyVectorTransformToCanvas(skCanvas, transform, refBounds) {
  if (!transform || typeof transform !== 'object') return;
  if (Array.isArray(transform.matrix) && transform.matrix.length === 6) {
    const [a, b, c, d, e, f] = transform.matrix;
    skCanvas.concat([
      finiteNumber(a, 1),
      finiteNumber(c, 0),
      finiteNumber(e, 0),
      finiteNumber(b, 0),
      finiteNumber(d, 1),
      finiteNumber(f, 0),
      0,
      0,
      1,
    ]);
    return;
  }

  const tx = finiteNumber(transform.translateX, 0);
  const ty = finiteNumber(transform.translateY, 0);
  const uniformScale = finiteNumber(transform.scale, 1);
  const sx = uniformScale * finiteNumber(transform.scaleX, 1);
  const sy = uniformScale * finiteNumber(transform.scaleY, 1);
  const rotateRad = finiteNumber(transform.rotate, 0);
  const hasAnchor = transform.anchorX != null || transform.anchorY != null;
  const ax = hasAnchor ? refBounds.x + refBounds.width * finiteNumber(transform.anchorX, 0.5) : 0;
  const ay = hasAnchor ? refBounds.y + refBounds.height * finiteNumber(transform.anchorY, 0.5) : 0;

  if (tx !== 0 || ty !== 0) {
    skCanvas.translate(tx, ty);
  }
  if (Math.abs(rotateRad) > 1e-9 || sx !== 1 || sy !== 1) {
    if (ax !== 0 || ay !== 0) skCanvas.translate(ax, ay);
    if (Math.abs(rotateRad) > 1e-9) {
      skCanvas.rotate((rotateRad * 180) / Math.PI, 0, 0);
    }
    if (sx !== 1 || sy !== 1) {
      skCanvas.scale(sx, sy);
    }
    if (ax !== 0 || ay !== 0) skCanvas.translate(-ax, -ay);
  }
}

function resolveWorkerStrokeCap(ck, cap) {
  switch (cap) {
    case 'round':
      return ck.StrokeCap.Round;
    case 'square':
      return ck.StrokeCap.Square;
    case 'butt':
    default:
      return ck.StrokeCap.Butt;
  }
}

function resolveWorkerStrokeJoin(ck, join) {
  switch (join) {
    case 'round':
      return ck.StrokeJoin.Round;
    case 'bevel':
      return ck.StrokeJoin.Bevel;
    case 'miter':
    default:
      return ck.StrokeJoin.Miter;
  }
}

function createWorkerVectorPaint(ck, paintVal, mode, paintStyle, opOpacity, objBounds) {
  if (paintVal == null || paintVal === 'none' || paintVal === 'transparent') {
    return null;
  }

  const baseAlpha =
    clampUnit(opOpacity, 1) *
    clampUnit(paintStyle && paintStyle.opacity, 1) *
    clampUnit(mode === 'fill' ? paintStyle && paintStyle.fillOpacity : paintStyle && paintStyle.strokeOpacity, 1);
  if (baseAlpha <= 0.001) return null;

  let shader = null;
  let pathEffect = null;
  const paint = new ck.Paint();

  try {
    paint.setAntiAlias(true);
    paint.setStyle(mode === 'fill' ? ck.PaintStyle.Fill : ck.PaintStyle.Stroke);

    if (mode === 'stroke') {
      const sw = finiteNumber(paintStyle && paintStyle.strokeWidth, 1);
      if (sw <= 0) {
        paint.delete();
        return null;
      }
      paint.setStrokeWidth(sw);
      paint.setStrokeCap(resolveWorkerStrokeCap(ck, paintStyle && paintStyle.strokeLineCap));
      paint.setStrokeJoin(resolveWorkerStrokeJoin(ck, paintStyle && paintStyle.strokeLineJoin));
      if (paintStyle && typeof paintStyle.strokeMiterLimit === 'number' && Number.isFinite(paintStyle.strokeMiterLimit)) {
        paint.setStrokeMiter(Math.max(1, paintStyle.strokeMiterLimit));
      }
      if (paintStyle && Array.isArray(paintStyle.strokeDashArray) && paintStyle.strokeDashArray.length > 0) {
        const clean = paintStyle.strokeDashArray.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
        const total = clean.reduce((sum, n) => sum + n, 0);
        if (clean.length > 0 && total > 0) {
          const evenDash = clean.length % 2 === 1 ? [...clean, ...clean] : clean;
          const offset = finiteNumber(paintStyle.strokeDashOffset, 0);
          pathEffect = ck.PathEffect.MakeDash(evenDash, offset);
          if (pathEffect) {
            paint.setPathEffect(pathEffect);
          }
        }
      }
    }

    if (typeof paintVal === 'string') {
      const [r, g, b, a] = parseColorToRGBA(paintVal, [0, 0, 0, 1]);
      if (a * baseAlpha <= 0.001) {
        if (pathEffect) pathEffect.delete();
        paint.delete();
        return null;
      }
      paint.setColor(ck.Color4f(r, g, b, a * baseAlpha));
    } else if (paintVal.kind === 'solid') {
      const [r, g, b, a] = parseColorToRGBA(paintVal.color, [0, 0, 0, 1]);
      if (a * baseAlpha <= 0.001) {
        if (pathEffect) pathEffect.delete();
        paint.delete();
        return null;
      }
      paint.setColor(ck.Color4f(r, g, b, a * baseAlpha));
    } else if (paintVal.kind === 'linearGradient') {
      const stops = Array.isArray(paintVal.stops)
        ? paintVal.stops
            .filter((s) => s && typeof s === 'object')
            .map((s) => ({ offset: clampUnit(s.offset, 0), color: typeof s.color === 'string' ? s.color : '#000000' }))
            .sort((a, b) => a.offset - b.offset)
        : [];
      if (stops.length === 0) {
        console.warn('[OpenPeach VectorDrawList] Skipping linearGradient with 0 stops');
        if (pathEffect) pathEffect.delete();
        paint.delete();
        return null;
      }
      if (stops.length === 1) {
        const [r, g, b, a] = parseColorToRGBA(stops[0].color, [0, 0, 0, 1]);
        paint.setColor(ck.Color4f(r, g, b, a * baseAlpha));
      } else {
        const isUserSpace = paintVal.units === 'userSpaceOnUse';
        const bx = objBounds.x;
        const by = objBounds.y;
        const bw = objBounds.width > 0 ? objBounds.width : 1;
        const bh = objBounds.height > 0 ? objBounds.height : 1;
        const x1 = isUserSpace ? finiteNumber(paintVal.x1, 0) : bx + finiteNumber(paintVal.x1, 0) * bw;
        const y1 = isUserSpace ? finiteNumber(paintVal.y1, 0) : by + finiteNumber(paintVal.y1, 0) * bh;
        const x2 = isUserSpace ? finiteNumber(paintVal.x2, 1) : bx + finiteNumber(paintVal.x2, 1) * bw;
        const y2 = isUserSpace ? finiteNumber(paintVal.y2, 0) : by + finiteNumber(paintVal.y2, 0) * bh;
        const colors = stops.map((s) => {
          const [r, g, b, a] = parseColorToRGBA(s.color, [0, 0, 0, 1]);
          return ck.Color4f(r, g, b, a * baseAlpha);
        });
        const pos = stops.map((s) => s.offset);
        shader = ck.Shader.MakeLinearGradient([x1, y1], [x2, y2], colors, pos, ck.TileMode.Clamp);
        if (!shader) {
          if (pathEffect) pathEffect.delete();
          paint.delete();
          return null;
        }
        paint.setShader(shader);
      }
    } else if (paintVal.kind === 'radialGradient') {
      const stops = Array.isArray(paintVal.stops)
        ? paintVal.stops
            .filter((s) => s && typeof s === 'object')
            .map((s) => ({ offset: clampUnit(s.offset, 0), color: typeof s.color === 'string' ? s.color : '#000000' }))
            .sort((a, b) => a.offset - b.offset)
        : [];
      if (stops.length === 0) {
        console.warn('[OpenPeach VectorDrawList] Skipping radialGradient with 0 stops');
        if (pathEffect) pathEffect.delete();
        paint.delete();
        return null;
      }
      if (stops.length === 1) {
        const [r, g, b, a] = parseColorToRGBA(stops[0].color, [0, 0, 0, 1]);
        paint.setColor(ck.Color4f(r, g, b, a * baseAlpha));
      } else {
        const isUserSpace = paintVal.units === 'userSpaceOnUse';
        const bx = objBounds.x;
        const by = objBounds.y;
        const bw = objBounds.width > 0 ? objBounds.width : 1;
        const bh = objBounds.height > 0 ? objBounds.height : 1;
        const cx = isUserSpace ? finiteNumber(paintVal.cx, 0.5) : bx + finiteNumber(paintVal.cx, 0.5) * bw;
        const cy = isUserSpace ? finiteNumber(paintVal.cy, 0.5) : by + finiteNumber(paintVal.cy, 0.5) * bh;
        const rVal = Math.max(0, finiteNumber(paintVal.r, 0.5));
        const radius = Math.max(0.001, isUserSpace ? rVal : rVal * Math.max(bw, bh));
        const colors = stops.map((s) => {
          const [r, g, b, a] = parseColorToRGBA(s.color, [0, 0, 0, 1]);
          return ck.Color4f(r, g, b, a * baseAlpha);
        });
        const pos = stops.map((s) => s.offset);
        shader = ck.Shader.MakeRadialGradient([cx, cy], radius, colors, pos, ck.TileMode.Clamp);
        if (!shader) {
          if (pathEffect) pathEffect.delete();
          paint.delete();
          return null;
        }
        paint.setShader(shader);
      }
    }

    return { paint, shader, pathEffect };
  } catch (err) {
    console.warn('[OpenPeach VectorDrawList] Failed to build paint:', err);
    if (shader) shader.delete();
    if (pathEffect) pathEffect.delete();
    paint.delete();
    return null;
  }
}

function buildWorkerSkPathForOp(ck, op) {
  try {
    switch (op.type) {
      case 'path': {
        if (!op.d || typeof op.d !== 'string') return null;
        let skPath = ck.Path.MakeFromSVGString(op.d);
        if (!skPath) {
          console.warn(`[OpenPeach VectorDrawList] Skipping malformed SVG path: "${op.d.slice(0, 80)}"`);
          return null;
        }
        const fillRule = op.fillRule || (op.paint && op.paint.fillRule);
        skPath.setFillType(fillRule === 'evenodd' ? ck.FillType.EvenOdd : ck.FillType.Winding);
        if (op.trimStart != null || op.trimEnd != null) {
          const start = clampUnit(op.trimStart, 0);
          const end = Math.max(start, clampUnit(op.trimEnd, 1));
          if (start > 0 || end < 1) {
            if (end - start <= 1e-6) {
              skPath.delete();
              return null;
            }
            if (typeof skPath.makeTrimmed === 'function') {
              const trimmed = skPath.makeTrimmed(start, end, false);
              skPath.delete();
              if (!trimmed) return null;
              skPath = trimmed;
            } else if (typeof skPath.trim === 'function') {
              const trimmed = skPath.trim(start, end, false);
              if (!trimmed) {
                skPath.delete();
                return null;
              }
            }
          }
        }
        return skPath;
      }
      case 'rect': {
        const w = Math.max(0, finiteNumber(op.width, 0));
        const h = Math.max(0, finiteNumber(op.height, 0));
        if (w <= 0 || h <= 0) return null;
        const x = finiteNumber(op.x, 0);
        const y = finiteNumber(op.y, 0);
        const pb = new ck.PathBuilder();
        try {
          const rect = ck.LTRBRect(x, y, x + w, y + h);
          const rx = Math.max(0, finiteNumber(op.rx != null ? op.rx : op.ry, 0));
          const ry = Math.max(0, finiteNumber(op.ry != null ? op.ry : op.rx, 0));
          if (rx > 0 || ry > 0) {
            pb.addRRect(ck.RRectXY(rect, Math.min(rx, w / 2), Math.min(ry, h / 2)));
          } else {
            pb.addRect(rect);
          }
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'circle': {
        const r = Math.max(0, finiteNumber(op.r, 0));
        if (r <= 0) return null;
        const cx = finiteNumber(op.cx, 0);
        const cy = finiteNumber(op.cy, 0);
        const pb = new ck.PathBuilder();
        try {
          pb.addOval(ck.LTRBRect(cx - r, cy - r, cx + r, cy + r));
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'ellipse': {
        const rx = Math.max(0, finiteNumber(op.rx, 0));
        const ry = Math.max(0, finiteNumber(op.ry, 0));
        if (rx <= 0 || ry <= 0) return null;
        const cx = finiteNumber(op.cx, 0);
        const cy = finiteNumber(op.cy, 0);
        const pb = new ck.PathBuilder();
        try {
          pb.addOval(ck.LTRBRect(cx - rx, cy - ry, cx + rx, cy + ry));
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'line': {
        const pb = new ck.PathBuilder();
        try {
          pb.moveTo(finiteNumber(op.x1, 0), finiteNumber(op.y1, 0));
          pb.lineTo(finiteNumber(op.x2, 0), finiteNumber(op.y2, 0));
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'polyline': {
        if (!Array.isArray(op.points) || op.points.length < 2) return null;
        const pb = new ck.PathBuilder();
        try {
          pb.moveTo(finiteNumber(op.points[0][0], 0), finiteNumber(op.points[0][1], 0));
          for (let i = 1; i < op.points.length; i++) {
            pb.lineTo(finiteNumber(op.points[i][0], 0), finiteNumber(op.points[i][1], 0));
          }
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'polygon': {
        if (!Array.isArray(op.points) || op.points.length < 2) return null;
        const pb = new ck.PathBuilder();
        try {
          pb.moveTo(finiteNumber(op.points[0][0], 0), finiteNumber(op.points[0][1], 0));
          for (let i = 1; i < op.points.length; i++) {
            pb.lineTo(finiteNumber(op.points[i][0], 0), finiteNumber(op.points[i][1], 0));
          }
          pb.close();
          const fillRule = op.fillRule || (op.paint && op.paint.fillRule);
          pb.setFillType(fillRule === 'evenodd' ? ck.FillType.EvenOdd : ck.FillType.Winding);
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      default:
        return null;
    }
  } catch (err) {
    console.warn(`[OpenPeach VectorDrawList] Failed to build path for op "${op.type}":`, err);
    return null;
  }
}

function drawWorkerVectorOp(skCanvas, ck, op, coordBounds, provider, inheritedPaint) {
  if (!op || typeof op !== 'object') return;
  const opOpacity = op.opacity != null ? clampUnit(op.opacity, 1) : 1;
  if (opOpacity <= 0.001) return;

  if (op.type === 'group') {
    const mergedPaint =
      inheritedPaint || op.paint ? { ...(inheritedPaint || {}), ...(op.paint || {}) } : undefined;
    let layerPaint = null;
    const useLayer = opOpacity < 0.999;
    try {
      if (useLayer) {
        layerPaint = new ck.Paint();
        layerPaint.setAlphaf(opOpacity);
        skCanvas.saveLayer(layerPaint);
      }
      skCanvas.save();
      applyVectorTransformToCanvas(skCanvas, op.transform, coordBounds);
      const children = Array.isArray(op.children) ? op.children : [];
      for (const child of children) {
        drawWorkerVectorOp(skCanvas, ck, child, coordBounds, provider, mergedPaint);
      }
      skCanvas.restore();
      if (useLayer) {
        skCanvas.restore();
      }
    } finally {
      if (layerPaint) layerPaint.delete();
    }
    return;
  }

  if (op.type === 'clipPath') {
    let combinedClip = null;
    let layerPaint = null;
    const useLayer = opOpacity < 0.999;
    try {
      const pb = new ck.PathBuilder();
      let hasAnyClip = false;
      try {
        const clipOps = Array.isArray(op.clipOps) ? op.clipOps : [];
        for (const clipOp of clipOps) {
          const part = buildWorkerSkPathForOp(ck, clipOp);
          if (part) {
            try {
              pb.addPath(part);
              hasAnyClip = true;
            } finally {
              part.delete();
            }
          }
        }
        if (!hasAnyClip) {
          pb.delete();
          return;
        }
        pb.setFillType(op.clipRule === 'evenodd' ? ck.FillType.EvenOdd : ck.FillType.Winding);
        combinedClip = pb.detachAndDelete();
      } catch (err) {
        pb.delete();
        throw err;
      }

      if (useLayer) {
        layerPaint = new ck.Paint();
        layerPaint.setAlphaf(opOpacity);
        skCanvas.saveLayer(layerPaint);
      }
      skCanvas.save();
      applyVectorTransformToCanvas(skCanvas, op.transform, coordBounds);
      skCanvas.clipPath(combinedClip, ck.ClipOp.Intersect, true);
      const children = Array.isArray(op.children) ? op.children : [];
      for (const child of children) {
        drawWorkerVectorOp(skCanvas, ck, child, coordBounds, provider, inheritedPaint);
      }
      skCanvas.restore();
      if (useLayer) {
        skCanvas.restore();
      }
    } finally {
      if (layerPaint) layerPaint.delete();
      if (combinedClip) combinedClip.delete();
    }
    return;
  }

  if (op.type === 'text') {
    if (!provider || !op.text) return;
    const mergedPaint = { ...(inheritedPaint || {}), ...(op.paint || {}) };
    const fillVal = mergedPaint.fill;
    const colorStr =
      typeof fillVal === 'string'
        ? fillVal
        : fillVal && typeof fillVal === 'object' && fillVal.kind === 'solid'
          ? fillVal.color
          : '#1C1C1E';
    const [r, g, b, a] = parseColorToRGBA(colorStr, [0.11, 0.11, 0.118, 1]);
    const finalA = a * opOpacity * clampUnit(mergedPaint.opacity, 1) * clampUnit(mergedPaint.fillOpacity, 1);
    if (finalA <= 0.001) return;

    const fontSize = Math.max(1, finiteNumber(op.fontSize, 16));
    let builder = null;
    let paragraph = null;
    try {
      const pStyle = new ck.ParagraphStyle({
        textAlign:
          op.textAnchor === 'middle'
            ? ck.TextAlign.Center
            : op.textAnchor === 'end'
              ? ck.TextAlign.Right
              : ck.TextAlign.Left,
        textStyle: {
          color: ck.Color4f(r, g, b, finalA),
          fontFamilies: op.fontFamily
            ? [op.fontFamily, 'Inter', 'SF Pro', 'sans-serif']
            : ['Inter', 'SF Pro', 'sans-serif'],
          fontSize,
          fontStyle: { weight: skiaFontWeight(ck, op.fontWeight) },
        },
      });
      builder = ck.ParagraphBuilder.MakeFromFontProvider(pStyle, provider);
      builder.addText(op.text);
      paragraph = builder.build();
      const layoutW = Math.max(coordBounds.width, fontSize * op.text.length * 2, 100);
      paragraph.layout(layoutW);
      const x = finiteNumber(op.x, 0);
      const y = finiteNumber(op.y, 0);
      const drawX =
        op.textAnchor === 'middle'
          ? x - layoutW / 2
          : op.textAnchor === 'end'
            ? x - layoutW
            : x;
      skCanvas.save();
      applyVectorTransformToCanvas(skCanvas, op.transform, coordBounds);
      skCanvas.drawParagraph(paragraph, drawX, y - fontSize);
      skCanvas.restore();
    } finally {
      if (paragraph) paragraph.delete();
      if (builder) builder.delete();
    }
    return;
  }

  const skPath = buildWorkerSkPathForOp(ck, op);
  if (!skPath) return;

  const mergedPaint = { ...(inheritedPaint || {}), ...(op.paint || {}) };
  let fillBundle = null;
  let strokeBundle = null;
  try {
    const tight = skPath.computeTightBounds();
    const objBounds = {
      x: Number.isFinite(tight[0]) ? tight[0] : coordBounds.x,
      y: Number.isFinite(tight[1]) ? tight[1] : coordBounds.y,
      width:
        Number.isFinite(tight[2]) && Number.isFinite(tight[0]) && tight[2] > tight[0]
          ? tight[2] - tight[0]
          : coordBounds.width,
      height:
        Number.isFinite(tight[3]) && Number.isFinite(tight[1]) && tight[3] > tight[1]
          ? tight[3] - tight[1]
          : coordBounds.height,
    };

    fillBundle = createWorkerVectorPaint(ck, mergedPaint.fill, 'fill', mergedPaint, opOpacity, objBounds);
    strokeBundle = createWorkerVectorPaint(ck, mergedPaint.stroke, 'stroke', mergedPaint, opOpacity, objBounds);

    if (fillBundle || strokeBundle) {
      skCanvas.save();
      applyVectorTransformToCanvas(skCanvas, op.transform, objBounds);
      if (fillBundle) {
        skCanvas.drawPath(skPath, fillBundle.paint);
      }
      if (strokeBundle) {
        skCanvas.drawPath(skPath, strokeBundle.paint);
      }
      skCanvas.restore();
    }
  } finally {
    if (fillBundle) {
      if (fillBundle.shader) fillBundle.shader.delete();
      if (fillBundle.pathEffect) fillBundle.pathEffect.delete();
      fillBundle.paint.delete();
    }
    if (strokeBundle) {
      if (strokeBundle.shader) strokeBundle.shader.delete();
      if (strokeBundle.pathEffect) strokeBundle.pathEffect.delete();
      strokeBundle.paint.delete();
    }
    skPath.delete();
  }
}

function drawVectorDrawList(skCanvas, ck, drawList, bounds, provider = skiaFontProvider) {
  if (!drawList || !Array.isArray(drawList.ops) || drawList.ops.length === 0) return;
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;

  skCanvas.save();
  try {
    skCanvas.translate(bounds.x, bounds.y);
    let coordBounds = { x: 0, y: 0, width: bounds.width, height: bounds.height };

    if (drawList.viewBox) {
      const vbW = Math.max(0, finiteNumber(drawList.viewBox.width, 0));
      const vbH = Math.max(0, finiteNumber(drawList.viewBox.height, 0));
      if (vbW > 0 && vbH > 0) {
        const vbX = finiteNumber(drawList.viewBox.x, 0);
        const vbY = finiteNumber(drawList.viewBox.y, 0);
        const sc = Math.min(bounds.width / vbW, bounds.height / vbH);
        const ox = (bounds.width - vbW * sc) / 2 - vbX * sc;
        const oy = (bounds.height - vbH * sc) / 2 - vbY * sc;
        skCanvas.translate(ox, oy);
        skCanvas.scale(sc, sc);
        coordBounds = { x: vbX, y: vbY, width: vbW, height: vbH };
      }
    }

    for (const op of drawList.ops) {
      drawWorkerVectorOp(skCanvas, ck, op, coordBounds, provider);
    }
  } finally {
    skCanvas.restore();
  }
}

function paintNodeSkia(ck, skCanvas, node, isRoot, path, dt) {
  if (!node) return;
  const r = node.presentationRect || node.modelRect;
  if (!r) return;

  const tr = resolveNodeTransform(node, node.testID || path, dt);
  const opacity = tr.opacity ?? 1;
  if (opacity <= 0.001) return;

  const st = node.style || {};
  const radius = st.borderRadius || 0;
  const glassCfg = node.glassEffect || node.glass || null;

  let opacityPaint = null;
  const usedOpacityLayer = opacity < 0.999;

  try {
    if (usedOpacityLayer) {
      opacityPaint = new ck.Paint();
      opacityPaint.setAlphaf(Math.max(0, Math.min(1, opacity)));
      skCanvas.saveLayer(opacityPaint);
    }

    skCanvas.save();
    applyPresentationTransform(skCanvas, r, tr);

    // Drop shadow
    if (st.shadowColor) {
      const sp = new ck.Paint();
      const sigma = Math.max(0.5, (st.shadowRadius ?? 12) * 0.5);
      const mf = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, sigma, true);
      try {
        sp.setAntiAlias(true);
        sp.setStyle(ck.PaintStyle.Fill);
        sp.setColor(skiaColor(ck, st.shadowColor, [0, 0, 0, 0.22]));
        sp.setMaskFilter(mf);
        skiaDrawRRectOrRect(ck, skCanvas, st.shadowOffsetX ?? 0, st.shadowOffsetY ?? 4, r.width, r.height, radius, sp, st.cornerCurve);
      } finally {
        mf.delete();
        sp.delete();
      }
    }

    if (isRoot && !st.linearGradient && !st.backgroundColor) {
      paintAmbientWallpaperSkia(ck, skCanvas, r.width, r.height);
    } else if (glassCfg) {
      paintLiquidGlassSkia(ck, skCanvas, r.width, r.height, radius, st, glassCfg);
    } else {
      if (st.linearGradient && Array.isArray(st.linearGradient.colors) && st.linearGradient.colors.length >= 2) {
        const g = st.linearGradient;
        const start = g.start || [0, 0];
        const end = g.end || [0, 1];
        const shader = ck.Shader.MakeLinearGradient(
          [start[0] * r.width, start[1] * r.height],
          [end[0] * r.width, end[1] * r.height],
          g.colors.map((c) => skiaColor(ck, c, [0, 0, 0, 1])),
          Array.isArray(g.stops) && g.stops.length === g.colors.length ? g.stops : null,
          ck.TileMode.Clamp
        );
        const gp = new ck.Paint();
        try {
          gp.setAntiAlias(true);
          gp.setStyle(ck.PaintStyle.Fill);
          gp.setShader(shader);
          skiaDrawRRectOrRect(ck, skCanvas, 0, 0, r.width, r.height, radius, gp, st.cornerCurve);
        } finally {
          shader.delete();
          gp.delete();
        }
      } else if (st.backgroundColor) {
        const [cr, cg, cb, ca] = parseColorToRGBA(st.backgroundColor, [0, 0, 0, 0]);
        if (ca > 0) {
          const fp = new ck.Paint();
          try {
            fp.setAntiAlias(true);
            fp.setStyle(ck.PaintStyle.Fill);
            fp.setColor(ck.Color4f(cr, cg, cb, ca));
            skiaDrawRRectOrRect(ck, skCanvas, 0, 0, r.width, r.height, radius, fp, st.cornerCurve);
          } finally {
            fp.delete();
          }
        }
      }

      if (st.borderWidth && st.borderColor) {
        const bp = new ck.Paint();
        try {
          bp.setAntiAlias(true);
          bp.setStyle(ck.PaintStyle.Stroke);
          bp.setStrokeWidth(st.borderWidth);
          bp.setColor(skiaColor(ck, st.borderColor, [0, 0, 0, 0]));
          const inset = st.borderWidth / 2;
          skiaDrawRRectOrRect(
            ck,
            skCanvas,
            inset,
            inset,
            Math.max(0, r.width - st.borderWidth),
            Math.max(0, r.height - st.borderWidth),
            Math.max(0, radius - inset),
            bp,
            st.cornerCurve
          );
        } finally {
          bp.delete();
        }
      }
    }

    // Active focus ring for focused TextInput (100% Skia)
    if (node.type === 'TextInput' && node.focused) {
      const haloPaint = new ck.Paint();
      const ringPaint = new ck.Paint();
      try {
        haloPaint.setAntiAlias(true);
        haloPaint.setStyle(ck.PaintStyle.Stroke);
        haloPaint.setStrokeWidth(4);
        haloPaint.setColor(ck.Color4f(10 / 255, 132 / 255, 1, 0.24));
        skiaDrawRRectOrRect(
          ck,
          skCanvas,
          -1,
          -1,
          r.width + 2,
          r.height + 2,
          radius > 0 ? radius + 1 : 0,
          haloPaint
        );

        ringPaint.setAntiAlias(true);
        ringPaint.setStyle(ck.PaintStyle.Stroke);
        ringPaint.setStrokeWidth(2);
        ringPaint.setColor(ck.Color4f(10 / 255, 132 / 255, 1, 1));
        skiaDrawRRectOrRect(
          ck,
          skCanvas,
          1,
          1,
          Math.max(0, r.width - 2),
          Math.max(0, r.height - 2),
          Math.max(0, radius - 1),
          ringPaint
        );
      } finally {
        ringPaint.delete();
        haloPaint.delete();
      }
    }

    // Raster image (base64 data URI or cached bytes)
    if (node.imageBase64) {
      const skImg = getCachedSkImage(ck, node.imageBase64);
      if (skImg) {
        const ip = new ck.Paint();
        try {
          ip.setAntiAlias(true);
          skCanvas.save();
          if (radius > 0) {
            const cr = Math.min(radius, r.width / 2, r.height / 2);
            skCanvas.clipRRect(ck.RRectXY(ck.LTRBRect(0, 0, r.width, r.height), cr, cr), ck.ClipOp.Intersect, true);
          }
          const iw = skImg.width();
          const ih = skImg.height();
          let srcRect = ck.LTRBRect(0, 0, iw, ih);
          if (st.objectFit === 'cover' && iw > 0 && ih > 0 && r.width > 0 && r.height > 0) {
            const imgAspect = iw / ih;
            const dstAspect = r.width / r.height;
            if (imgAspect > dstAspect) {
              const cropW = ih * dstAspect;
              const sx = (iw - cropW) / 2;
              srcRect = ck.LTRBRect(sx, 0, sx + cropW, ih);
            } else {
              const cropH = iw / dstAspect;
              const sy = (ih - cropH) / 2;
              srcRect = ck.LTRBRect(0, sy, iw, sy + cropH);
            }
          }
          skCanvas.drawImageRect(
            skImg,
            srcRect,
            ck.LTRBRect(0, 0, r.width, r.height),
            ip
          );
          skCanvas.restore();
        } finally {
          ip.delete();
        }
      }
    }

    // VectorDrawList or legacy SVG vector path
    const vectorDrawList = node.vectorDrawList || (node.props && node.props.vectorDrawList);
    if (vectorDrawList && Array.isArray(vectorDrawList.ops) && vectorDrawList.ops.length > 0) {
      const padL = st.paddingLeft ?? st.paddingHorizontal ?? st.padding ?? 0;
      const padR = st.paddingRight ?? st.paddingHorizontal ?? st.padding ?? 0;
      const padT = st.paddingTop ?? st.paddingVertical ?? st.padding ?? 0;
      const padB = st.paddingBottom ?? st.paddingVertical ?? st.padding ?? 0;
      drawVectorDrawList(
        skCanvas,
        ck,
        vectorDrawList,
        {
          x: padL,
          y: padT,
          width: Math.max(1, r.width - padL - padR),
          height: Math.max(1, r.height - padT - padB),
        },
        skiaFontProvider
      );
    } else {
      const svgStr = node.svgPath || (node.props && node.props.svgPath) || st.svgPath;
      if (svgStr) {
        const skPath = ck.Path.MakeFromSVGString(svgStr);
        if (skPath) {
          const vp = new ck.Paint();
          try {
            const padL = st.paddingLeft ?? st.paddingHorizontal ?? st.padding ?? 0;
            const padR = st.paddingRight ?? st.paddingHorizontal ?? st.padding ?? 0;
            const padT = st.paddingTop ?? st.paddingVertical ?? st.padding ?? 0;
            const padB = st.paddingBottom ?? st.paddingVertical ?? st.padding ?? 0;
            const innerW = Math.max(1, r.width - padL - padR);
            const innerH = Math.max(1, r.height - padT - padB);
            const bounds = skPath.computeTightBounds();
            const bw = Math.max(0.001, bounds[2] - bounds[0]);
            const bh = Math.max(0.001, bounds[3] - bounds[1]);
            const sc = Math.min(innerW / bw, innerH / bh);
            vp.setAntiAlias(true);
            vp.setStyle(ck.PaintStyle.Fill);
            vp.setColor(skiaColor(ck, st.color || '#1C1C1E', [0.11, 0.11, 0.118, 1]));
            skCanvas.save();
            skCanvas.translate(
              padL + (innerW - bw * sc) / 2 - bounds[0] * sc,
              padT + (innerH - bh * sc) / 2 - bounds[1] * sc
            );
            skCanvas.scale(sc, sc);
            skCanvas.drawPath(skPath, vp);
            skCanvas.restore();
          } finally {
            vp.delete();
            skPath.delete();
          }
        }
      }
    }

    // Real Skia ParagraphBuilder text rendering + TextInput caret/selection
    if (
      skiaFontProvider &&
      (node.type === 'Text' || node.type === 'TextInput')
    ) {
      const rawText = typeof node.text === 'string' ? node.text : '';
      const composing =
        node.type === 'TextInput' && typeof node.composingText === 'string' ? node.composingText : '';
      const rawSelStart =
        typeof node.selectionStart === 'number' && Number.isFinite(node.selectionStart)
          ? Math.max(0, Math.min(rawText.length, Math.floor(node.selectionStart)))
          : rawText.length;
      const rawSelEnd =
        typeof node.selectionEnd === 'number' && Number.isFinite(node.selectionEnd)
          ? Math.max(0, Math.min(rawText.length, Math.floor(node.selectionEnd)))
          : rawSelStart;
      const selStart = Math.min(rawSelStart, rawSelEnd);
      const selEnd = Math.max(rawSelStart, rawSelEnd);
      const effectiveText =
        composing.length > 0
          ? rawText.slice(0, selStart) + composing + rawText.slice(selEnd)
          : rawText;
      const isPlaceholder = node.type === 'TextInput' && effectiveText.length === 0;
      const display = effectiveText.length > 0 ? effectiveText : node.placeholder || '';
      const isFocusedInput = node.type === 'TextInput' && Boolean(node.focused);

      if (display || isFocusedInput) {
        const fontSize = st.fontSize || 16;
        const padL = st.paddingLeft ?? st.paddingHorizontal ?? st.padding ?? 0;
        const padR = st.paddingRight ?? st.paddingHorizontal ?? st.padding ?? 0;
        const padT = st.paddingTop ?? st.paddingVertical ?? st.padding ?? 0;
        const padB = st.paddingBottom ?? st.paddingVertical ?? st.padding ?? 0;
        const innerW = Math.max(1, r.width - padL - padR);
        const innerH = Math.max(1, r.height - padT - padB);
        const heightMult = st.lineHeight && st.lineHeight > 0 ? st.lineHeight / fontSize : undefined;

        let builder = null;
        let paragraph = null;
        let selPaint = null;
        let caretPaint = null;
        let paraH = Math.round(fontSize * 1.25);
        let yPos = node.type === 'TextInput' ? padT + Math.max(0, (innerH - paraH) / 2) : padT;

        const measureCaretOffset = (p, idx) => {
          const clamped = Math.max(0, Math.min(effectiveText.length, Math.floor(idx)));
          if (clamped <= 0 || !p) return 0;
          try {
            const rects = p.getRectsForRange(
              0,
              clamped,
              ck.RectHeightStyle.Max,
              ck.RectWidthStyle.Tight
            );
            if (Array.isArray(rects) && rects.length > 0) {
              const last = rects[rects.length - 1];
              const box = last && last.rect ? last.rect : last;
              if (box && typeof box[2] === 'number' && Number.isFinite(box[2])) {
                return Math.max(0, box[2]);
              }
            }
          } catch {
            // Fall back to longest line
          }
          return Math.max(0, p.getLongestLine());
        };

        try {
          if (display) {
            const pStyle = new ck.ParagraphStyle({
              textAlign: skiaTextAlign(ck, st.textAlign),
              maxLines: st.maxLines || undefined,
              ellipsis: st.ellipsis || (st.maxLines ? '…' : undefined),
              textStyle: {
                color: skiaColor(ck, isPlaceholder ? '#8E8E93' : st.color || '#1C1C1E', [0.11, 0.11, 0.118, 1]),
                fontFamilies: st.fontFamily ? [st.fontFamily, 'SF Pro', 'sans-serif'] : ['SF Pro', 'SF Pro Text', 'sans-serif'],
                fontSize,
                fontStyle: { weight: skiaFontWeight(ck, st.fontWeight) },
                ...layoutTextStyleExtras(st, fontSize),
                heightMultiplier: heightMult,
                halfLeading: heightMult !== undefined,
              },
            });
            builder = ck.ParagraphBuilder.MakeFromFontProvider(pStyle, skiaFontProvider);
            builder.addText(display);
            paragraph = builder.build();
            paragraph.layout(innerW);
            paraH = paragraph.getHeight() || paraH;
            yPos = node.type === 'TextInput' ? padT + Math.max(0, (innerH - paraH) / 2) : padT;

            if (isFocusedInput && !isPlaceholder && selEnd > selStart) {
              const sx = measureCaretOffset(paragraph, selStart);
              const ex = measureCaretOffset(paragraph, selEnd);
              if (ex > sx) {
                selPaint = new ck.Paint();
                selPaint.setAntiAlias(true);
                selPaint.setStyle(ck.PaintStyle.Fill);
                selPaint.setColor(ck.Color4f(10 / 255, 132 / 255, 1, 0.22));
                skCanvas.drawRect(
                  ck.LTRBRect(padL + sx, yPos, Math.min(padL + innerW, padL + ex), yPos + paraH),
                  selPaint
                );
              }
            }

            skCanvas.drawParagraph(paragraph, padL, yPos);
          }

          if (isFocusedInput && node.caretVisible !== false) {
            const caretIndex = composing.length > 0 ? selStart + composing.length : selEnd;
            const caretOffsetX =
              !isPlaceholder && paragraph && effectiveText.length > 0
                ? measureCaretOffset(paragraph, caretIndex)
                : 0;
            const caretW = 2;
            const caretX = Math.min(
              padL + innerW - caretW,
              padL + caretOffsetX + (caretOffsetX > 0 ? 1 : 0)
            );
            const caretH = Math.min(innerH, Math.max(fontSize * 1.15, paraH));
            const caretTop = padT + Math.max(0, (innerH - caretH) / 2);
            caretPaint = new ck.Paint();
            caretPaint.setAntiAlias(true);
            caretPaint.setStyle(ck.PaintStyle.Fill);
            caretPaint.setColor(ck.Color4f(10 / 255, 132 / 255, 1, 1));
            skCanvas.drawRRect(
              ck.RRectXY(ck.LTRBRect(caretX, caretTop, caretX + caretW, caretTop + caretH), 1, 1),
              caretPaint
            );
          }
        } finally {
          if (caretPaint) caretPaint.delete();
          if (selPaint) selPaint.delete();
          if (paragraph) paragraph.delete();
          if (builder) builder.delete();
        }
      }
    }

    // Hitbox overlay
    if (showHitboxes && node.testID) {
      const hp = new ck.Paint();
      try {
        hp.setAntiAlias(true);
        hp.setStyle(ck.PaintStyle.Stroke);
        hp.setStrokeWidth(1.25);
        hp.setColor(ck.Color4f(1, 0.32, 0.32, 0.88));
        skCanvas.drawRect(ck.LTRBRect(0.5, 0.5, Math.max(0.5, r.width - 0.5), Math.max(0.5, r.height - 0.5)), hp);
      } finally {
        hp.delete();
      }
    }

    // Children keep root-space rects but inherit this node's transform (about its anchor):
    // undo only the local origin shift so the canvas maps root space through the parent matrix.
    skCanvas.translate(-r.x, -r.y);

    const children = node.children || [];
    if (children.length > 0) {
      if (st.overflow === 'hidden' || st.overflow === 'scroll') {
        skCanvas.save();
        const clipRect = ck.LTRBRect(r.x, r.y, r.x + r.width, r.y + r.height);
        if (radius > 0) {
          const cr = Math.min(radius, r.width / 2, r.height / 2);
          skCanvas.clipRRect(ck.RRectXY(clipRect, cr, cr), ck.ClipOp.Intersect, true);
        } else {
          skCanvas.clipRect(clipRect, ck.ClipOp.Intersect, true);
        }
        for (let i = 0; i < children.length; i++) {
          paintNodeSkia(ck, skCanvas, children[i], false, `${path}.${i}`, dt);
        }
        skCanvas.restore();
      } else {
        for (let i = 0; i < children.length; i++) {
          paintNodeSkia(ck, skCanvas, children[i], false, `${path}.${i}`, dt);
        }
      }
    }

    skCanvas.restore();

    if (usedOpacityLayer) {
      skCanvas.restore();
    }
  } finally {
    if (opacityPaint) opacityPaint.delete();
  }
}

function renderFrameSkia(frameNumber, dt) {
  if (!CanvasKit || !skiaSurface || !currentScene) return;
  const t0 = performance.now();
  const ck = CanvasKit;
  const skCanvas = skiaSurface.getCanvas();

  skCanvas.clear(ck.Color4f(0.86, 0.91, 0.98, 1.0));
  skCanvas.save();
  skCanvas.scale(dpr, dpr);
  beginSpringFrame();
  paintNodeSkia(ck, skCanvas, currentScene, true, '0', dt);
  endSpringFrame();

  if (showDamage && currentDamageRects && currentDamageRects.length > 0) {
    const df = new ck.Paint();
    const ds = new ck.Paint();
    try {
      df.setStyle(ck.PaintStyle.Fill);
      df.setColor(ck.Color4f(0.96, 0.62, 0.04, 0.16));
      ds.setAntiAlias(true);
      ds.setStyle(ck.PaintStyle.Stroke);
      ds.setStrokeWidth(1.5);
      ds.setColor(ck.Color4f(0.96, 0.62, 0.04, 0.95));
      for (const rect of currentDamageRects) {
        const rr = ck.LTRBRect(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
        skCanvas.drawRect(rr, df);
        skCanvas.drawRect(rr, ds);
      }
    } finally {
      df.delete();
      ds.delete();
    }
  }

  skCanvas.restore();
  skiaSurface.flush();

  const renderTimeMs = Math.round((performance.now() - t0) * 100) / 100;
  self.postMessage({
    type: 'frame_rendered',
    frameNumber,
    renderTimeMs,
    damageCount: currentDamageRects.length,
    backend: backendName,
    skiaLoaded,
    fontLoaded: skiaFontLoaded,
    wasmLoaded,
  });
}

// ---------------------------------------------------------------------------
// 3. WebGPU WGSL Fallback Pipeline (Retained for Environments Without CanvasKit)
// ---------------------------------------------------------------------------
const WGSL_LIQUID_GLASS_SHADER = /* wgsl */ `
struct Quad {
  viewport_and_radius: vec4<f32>,
  rect: vec4<f32>,
  fill_color: vec4<f32>,
  border_color: vec4<f32>,
  glass_params: vec4<f32>,
};

@group(0) @binding(0) var<storage, read> quads: array<Quad>;

struct VsOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) quad_index: u32,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) inst: u32
) -> VsOut {
  let q = quads[inst];
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0)
  );
  let uv = corners[vid];
  let px = q.rect.x + uv.x * q.rect.z;
  let py = q.rect.y + uv.y * q.rect.w;
  let ndc_x = (px / max(1.0, q.viewport_and_radius.x)) * 2.0 - 1.0;
  let ndc_y = 1.0 - (py / max(1.0, q.viewport_and_radius.y)) * 2.0;
  var out: VsOut;
  out.position = vec4<f32>(ndc_x, ndc_y, 0.0, 1.0);
  out.uv = uv;
  out.quad_index = inst;
  return out;
}

fn sd_rounded_box(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
  let clamped_r = clamp(r, 0.0, min(b.x, b.y));
  let q = abs(p) - (b - vec2<f32>(clamped_r, clamped_r));
  return length(max(q, vec2<f32>(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - clamped_r;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let q = quads[in.quad_index];
  let size = q.rect.zw;
  let half_size = size * 0.5;
  let local_p = (in.uv - vec2<f32>(0.5, 0.5)) * size;
  let dist = sd_rounded_box(local_p, half_size, q.viewport_and_radius.z);
  let edge_alpha = 1.0 - smoothstep(-0.75, 0.75, dist);
  if (edge_alpha <= 0.001) { discard; }
  return vec4<f32>(q.fill_color.rgb, q.fill_color.a * edge_alpha * q.glass_params.z);
}
`;

let gpuDevice = null;
let gpuContext = null;
let gpuPipeline = null;

async function initWebGPU(targetCanvas) {
  try {
    if (typeof navigator === 'undefined' || !navigator.gpu || typeof navigator.gpu.requestAdapter !== 'function') {
      return false;
    }
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return false;
    const device = await adapter.requestDevice();
    if (!device) return false;
    const webgpuCtx = targetCanvas.getContext('webgpu');
    if (!webgpuCtx) return false;
    const format = typeof navigator.gpu.getPreferredCanvasFormat === 'function'
      ? navigator.gpu.getPreferredCanvasFormat()
      : 'bgra8unorm';
    webgpuCtx.configure({ device, format, alphaMode: 'premultiplied' });
    const shaderModule = device.createShaderModule({ label: 'openpeach-liquid-glass-wgsl', code: WGSL_LIQUID_GLASS_SHADER });
    const bindGroupLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } }],
    });
    gpuPipeline = device.createRenderPipeline({
      label: 'openpeach-liquid-glass-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
      vertex: { module: shaderModule, entryPoint: 'vs_main' },
      fragment: { module: shaderModule, entryPoint: 'fs_main', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    gpuDevice = device;
    gpuContext = webgpuCtx;
    webgpuAvailable = true;
    backendName = wasmLoaded ? 'WebGPU WGSL + WASM (Fallback)' : 'WebGPU WGSL (Fallback)';
    return true;
  } catch {
    webgpuAvailable = false;
    return false;
  }
}

// ---------------------------------------------------------------------------
// 4. Canvas2D Final Fallback Renderer
// ---------------------------------------------------------------------------
function paintNode2D(node, isRoot = false, path = '0', dt = 1 / 60) {
  if (!node || !ctx) return;
  const r = node.presentationRect || node.modelRect;
  if (!r) return;
  const tr = resolveNodeTransform(node, node.testID || path, dt);
  const st = node.style || {};

  ctx.save();
  ctx.globalAlpha *= tr.opacity ?? 1;
  // Row-major [a, b, c, d, e, f] -> Canvas2D transform(a, d, b, e, c, f)
  const m = computePresentationTransformMatrix(r, tr);
  ctx.transform(m[0], m[3], m[1], m[4], m[2], m[5]);
  if (st.backgroundColor) {
    ctx.fillStyle = st.backgroundColor;
    ctx.fillRect(0, 0, r.width, r.height);
  }
  if (node.type === 'Text' || node.type === 'TextInput') {
    const display = node.text || node.placeholder || '';
    ctx.font = `${st.fontWeight || '400'} ${st.fontSize || 16}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`;
    ctx.fillStyle = st.color || '#1C1C1E';
    ctx.textBaseline = 'middle';
    ctx.fillText(display, st.paddingLeft ?? st.padding ?? 0, r.height / 2);
  }

  // Children inherit this node's transform and opacity (their rects are in root space)
  ctx.translate(-r.x, -r.y);
  const children = node.children || [];
  for (let i = 0; i < children.length; i++) {
    paintNode2D(children[i], false, `${path}.${i}`, dt);
  }
  ctx.restore();
}

let lastFrameTimestamp = 0;

function renderFrame(frameNumber = 0) {
  if (!currentScene) return;
  const now = performance.now();
  const dt = lastFrameTimestamp > 0 ? Math.min(0.05, Math.max(0.001, (now - lastFrameTimestamp) / 1000)) : 1 / 60;
  lastFrameTimestamp = now;

  if (skiaLoaded && CanvasKit && skiaSurface) {
    renderFrameSkia(frameNumber, dt);
    return;
  }

  if (!ctx) return;
  const t0 = performance.now();
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, logicalWidth, logicalHeight);
  beginSpringFrame();
  paintNode2D(currentScene, true, '0', dt);
  endSpringFrame();
  ctx.restore();

  const renderTimeMs = Math.round((performance.now() - t0) * 100) / 100;
  self.postMessage({
    type: 'frame_rendered',
    frameNumber,
    renderTimeMs,
    damageCount: currentDamageRects.length,
    backend: backendName,
    skiaLoaded,
    fontLoaded: skiaFontLoaded,
    wasmLoaded,
  });
}

// ---------------------------------------------------------------------------
// 5. Worker Message Bus
// ---------------------------------------------------------------------------
self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'init') {
    canvas = msg.canvas;
    logicalWidth = msg.width || 393;
    logicalHeight = msg.height || 852;
    dpr = msg.dpr || 1;
    assetBaseUrl = normalizeBaseUrl(msg.baseUrl);
    assetOverrides = msg.assets && typeof msg.assets === 'object' ? msg.assets : null;
    canvas.width = Math.round(logicalWidth * dpr);
    canvas.height = Math.round(logicalHeight * dpr);

    // Load wasm32 spring physics engine first
    await loadWasmEngine();

    // Primary: Real Skia / CanvasKit WASM rendering pipeline
    const skiaReady = await initSkia(canvas);
    if (!skiaReady) {
      // Fallback: WebGPU -> OffscreenCanvas 2D
      const gpuReady = await initWebGPU(canvas);
      if (!gpuReady) {
        ctx = canvas.getContext('2d');
        if (typeof OffscreenCanvas !== 'undefined') {
          backdropCanvas = new OffscreenCanvas(canvas.width, canvas.height);
          backdropCtx = backdropCanvas.getContext('2d');
        }
        backendName = wasmLoaded
          ? 'OffscreenCanvas2D + WASM (Fallback)'
          : 'OffscreenCanvas2D (Fallback)';
      }
    }

    self.postMessage({
      type: 'ready',
      backend: backendName,
      skiaLoaded,
      fontLoaded: skiaFontLoaded,
      webgpuAvailable,
      wasmLoaded,
    });
    if (currentScene) renderFrame(0);
    return;
  }

  if (msg.type === 'resize') {
    if (typeof msg.width === 'number' && msg.width > 0) logicalWidth = msg.width;
    if (typeof msg.height === 'number' && msg.height > 0) logicalHeight = msg.height;
    if (typeof msg.dpr === 'number' && msg.dpr > 0) dpr = msg.dpr;
    if (canvas) {
      canvas.width = Math.round(logicalWidth * dpr);
      canvas.height = Math.round(logicalHeight * dpr);
      if (skiaLoaded && CanvasKit) {
        try {
          if (skiaSurface && typeof skiaSurface.delete === 'function') {
            skiaSurface.delete();
          }
        } catch {
          // Ignore prior surface disposal error
        }
        skiaSurface = null;
        if (typeof CanvasKit.MakeWebGLCanvasSurface === 'function') {
          try {
            skiaSurface = CanvasKit.MakeWebGLCanvasSurface(canvas);
          } catch {
            skiaSurface = null;
          }
        }
        if (!skiaSurface && typeof CanvasKit.MakeSWCanvasSurface === 'function') {
          try {
            skiaSurface = CanvasKit.MakeSWCanvasSurface(canvas);
          } catch {
            skiaSurface = null;
          }
        }
      } else if (typeof OffscreenCanvas !== 'undefined' && backdropCanvas) {
        backdropCanvas = new OffscreenCanvas(canvas.width, canvas.height);
        backdropCtx = backdropCanvas.getContext('2d');
      }
    }
    if (currentScene) renderFrame(msg.frameNumber || 0);
    return;
  }

  if (msg.type === 'render') {
    currentScene = msg.scene;
    currentDamageRects = Array.isArray(msg.damageRects) ? msg.damageRects : [];
    renderFrame(msg.frameNumber || 0);
    return;
  }

  if (msg.type === 'set_overlays') {
    if (typeof msg.showHitboxes === 'boolean') showHitboxes = msg.showHitboxes;
    if (typeof msg.showDamage === 'boolean') showDamage = msg.showDamage;
    renderFrame(msg.frameNumber || 0);
    return;
  }

  if (msg.type === 'capture_png') {
    const requestId = msg.requestId;
    try {
      if (canvas && typeof canvas.convertToBlob === 'function') {
        if (currentScene) renderFrame(msg.frameNumber || 0);
        const blob = await canvas.convertToBlob({ type: 'image/png' });
        self.postMessage({ type: 'capture_png_result', requestId, ok: true, blob });
      } else {
        self.postMessage({
          type: 'capture_png_result',
          requestId,
          ok: false,
          error: 'OffscreenCanvas.convertToBlob is unavailable',
        });
      }
    } catch (err) {
      self.postMessage({
        type: 'capture_png_result',
        requestId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === 'step_spring') {
    const next = stepSpringValue(
      msg.value ?? 0,
      msg.velocity ?? 0,
      msg.target ?? 0,
      msg.dt ?? 1 / 60,
      msg.config || DEFAULT_SPRING
    );
    self.postMessage({
      type: 'spring_stepped',
      id: msg.id,
      wasmLoaded,
      ...next,
    });
  }
};

if (typeof self !== 'undefined') {
  self.__OPENPEACH_COMPOSITOR_INTERNALS__ = {
    normalizeBaseUrl,
    resolveAssetUrl,
    computePresentationTransformMatrix,
    applyPresentationTransform,
    drawVectorDrawList,
    paintNodeSkia,
    setFontProviderForTest(provider) {
      skiaFontProvider = provider;
    },
  };
}
