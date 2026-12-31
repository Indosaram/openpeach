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
// Set by `init` for a canvas that lies over other content: nothing but the scene itself is painted.
let transparentSurface = false;

let currentScene = null;
// The scene the next `sceneDelta` builds on. A `render` with a whole `scene` does not change it.
let deltaScene = null;
let currentDamageRects = [];
let currentDamageCount = 0;
let showHitboxes = false;
let showDamage = false;
let backendName = 'Skia-CanvasKit-Wasm';
let skiaLoaded = false;
let skiaFontLoaded = false;
let webgpuAvailable = false;
let assetBaseUrl = null;
let assetOverrides = null;

// OPCM wire-format version lockstep (mirrors op_commit.h / scene-commit-format.ts / native/compositor)
const OP_COMMIT_VERSION_MAJOR = 2;
const OP_COMMIT_VERSION_MINOR = 1;
const OP_CONTENT_CANVAS = 5;
const OP_VCMD = {
  SAVE: 1,
  RESTORE: 2,
  TRANSFORM: 3,
  CLIP_PATH: 4,
  SET_OPACITY: 5,
  SET_BLEND_MODE: 6,
  FILL_PATH: 7,
  STROKE_PATH: 8,
  DRAW_TEXT: 9,
  DRAW_IMAGE: 10,
  SAVE_LAYER: 11,
};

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
  const str = String(relativePath || '');
  if (/^(?:https?:|data:|blob:)/.test(str)) return str;
  const base = normalizeBaseUrl(baseUrlOverride !== undefined ? baseUrlOverride : assetBaseUrl);
  if (str.startsWith('/')) return new URL(str, base).href;
  const clean = str.replace(/^\.\//, '');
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
      const resp = await fetch(wasmUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const clone = typeof resp.clone === 'function' ? resp.clone() : null;
      try {
        result = await WebAssembly.instantiateStreaming(Promise.resolve(resp), {});
      } catch {
        const bytes = clone ? await clone.arrayBuffer() : await (await fetch(wasmUrl)).arrayBuffer();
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
  const cache = parseColorToRGBA._cache || (parseColorToRGBA._cache = new Map());
  const cached = cache.get(colorStr);
  if (cached !== undefined) return cached === null ? fallback : cached;
  const s = colorStr.trim().toLowerCase();
  let parsed = null;
  if (NAMED_COLORS[s]) {
    parsed = NAMED_COLORS[s];
  } else if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      parsed = [
        parseInt(hex[0] + hex[0], 16) / 255,
        parseInt(hex[1] + hex[1], 16) / 255,
        parseInt(hex[2] + hex[2], 16) / 255,
        hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1,
      ];
    } else if (hex.length === 6 || hex.length === 8) {
      parsed = [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
        hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
      ];
    }
  } else {
    const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
    if (m) {
      parsed = [
        Math.min(255, Math.max(0, Number(m[1]))) / 255,
        Math.min(255, Math.max(0, Number(m[2]))) / 255,
        Math.min(255, Math.max(0, Number(m[3]))) / 255,
        m[4] !== undefined ? Math.min(1, Math.max(0, Number(m[4]))) : 1,
      ];
    }
  }
  if (cache.size >= 512) cache.clear();
  cache.set(colorStr, parsed);
  return parsed === null ? fallback : parsed;
}

// ---------------------------------------------------------------------------
// 2. Primary Skia / CanvasKit Rendering Pipeline
// ---------------------------------------------------------------------------
let CanvasKit = null;
let skiaSurface = null;
let skiaFontProvider = null;
let skiaSurfaceWidthPx = 0;
let skiaSurfaceHeightPx = 0;
let webglContextLost = false;
let forceFullRepaint = true;
// The previous frame's root layer record, or null when the next frame must be painted whole.
let prevRootRecord = null;
// Content key of each node of the frame being drawn, found while collecting the layer records.
let frameContentKeys = new WeakMap();
// Tracks subtrees produced by `moveScene(from, dx, dy)` so layer collection can translate them without re-walking.
const movedSceneOrigins = new WeakMap();
// Pending `(dx, dy)` shift lists for lazily-moved subtrees whose children have not yet been materialized.
const deferredChildMoves = new WeakMap();
let changingContentSeq = 0;
let isRecordingPicture = false;
// The part of the scene the frame being drawn can change, or null outside a frame.
let framePaintRegion = null;
let lastFrameNumber = 0;
let boundContextCanvas = null;
let boundContextLostHandler = null;
let boundContextRestoredHandler = null;

// Combined <= 128 MB (134,217,728 bytes) LRU budget across decoded SkImage & local-space SkPicture caches.
const SKIA_CACHE_MAX_BYTES = 128 * 1024 * 1024;
const SKIA_FAILED_IMAGE_LIMIT = 256;
let skiaCacheMaxBytes = SKIA_CACHE_MAX_BYTES;
let cacheTouchSeq = 0;
let skiaImageCacheBytes = 0;
let skiaPictureCacheBytes = 0;
// Map<key, { img, bytes, lastUsedSeq }>
const skiaImageCache = new Map();
// Map<key, { picture, bytes, width, height, lastUsedSeq }>
const skiaPictureCache = new Map();
const skiaFailedImageKeys = new Set();
const skiaNaturalLineMetricsCache = new Map();

const skiaLifecycleStats = {
  skImageAllocCount: 0,
  skImageDeleteCount: 0,
  skPictureAllocCount: 0,
  skPictureDeleteCount: 0,
  skSurfaceAllocCount: 0,
  skSurfaceDeleteCount: 0,
  surfaceReuseCount: 0,
  pictureCacheHits: 0,
  pictureCacheMisses: 0,
  contextLostCount: 0,
  contextRestoredCount: 0,
  pngEncodeCount: 0,
  lastDirtyRect: null,
  lastDirtyAreaRatio: 1,
  lastDirtyRectClipped: false,
};

function totalSkiaCacheBytes() {
  return skiaImageCacheBytes + skiaPictureCacheBytes;
}

function getLiveHandleCount() {
  return (
    (skiaLifecycleStats.skImageAllocCount - skiaLifecycleStats.skImageDeleteCount) +
    (skiaLifecycleStats.skPictureAllocCount - skiaLifecycleStats.skPictureDeleteCount) +
    (skiaLifecycleStats.skSurfaceAllocCount - skiaLifecycleStats.skSurfaceDeleteCount)
  );
}

function getSkiaLifecycleStats() {
  return {
    ...skiaLifecycleStats,
    cacheBytes: totalSkiaCacheBytes(),
    imageCacheBytes: skiaImageCacheBytes,
    pictureCacheBytes: skiaPictureCacheBytes,
    imageCacheEntries: skiaImageCache.size,
    pictureCacheEntries: skiaPictureCache.size,
    cacheMaxBytes: skiaCacheMaxBytes,
    liveHandleCount: getLiveHandleCount(),
    webglContextLost,
    surfaceReady: Boolean(skiaSurface),
  };
}

function deleteSkImageEntry(key, entry) {
  skiaImageCache.delete(key);
  skiaImageCacheBytes = Math.max(0, skiaImageCacheBytes - entry.bytes);
  try {
    if (entry.img && typeof entry.img.delete === 'function') {
      entry.img.delete();
    }
  } finally {
    skiaLifecycleStats.skImageDeleteCount += 1;
  }
}

function deleteSkPictureEntry(key, entry) {
  skiaPictureCache.delete(key);
  skiaPictureCacheBytes = Math.max(0, skiaPictureCacheBytes - entry.bytes);
  try {
    if (entry.picture && typeof entry.picture.delete === 'function') {
      entry.picture.delete();
    }
  } finally {
    skiaLifecycleStats.skPictureDeleteCount += 1;
  }
}

function evictSkiaCachesToBudget(maxBytes = skiaCacheMaxBytes) {
  while (totalSkiaCacheBytes() > maxBytes) {
    const oldestImgPair = skiaImageCache.entries().next().value;
    const oldestPicPair = skiaPictureCache.entries().next().value;
    if (!oldestImgPair && !oldestPicPair) break;

    if (oldestImgPair && oldestPicPair) {
      if (oldestImgPair[1].lastUsedSeq <= oldestPicPair[1].lastUsedSeq) {
        deleteSkImageEntry(oldestImgPair[0], oldestImgPair[1]);
      } else {
        deleteSkPictureEntry(oldestPicPair[0], oldestPicPair[1]);
      }
    } else if (oldestImgPair) {
      deleteSkImageEntry(oldestImgPair[0], oldestImgPair[1]);
    } else {
      deleteSkPictureEntry(oldestPicPair[0], oldestPicPair[1]);
    }
  }
}

function evictAllSkiaCaches() {
  for (const [key, entry] of Array.from(skiaImageCache.entries())) {
    deleteSkImageEntry(key, entry);
  }
  for (const [key, entry] of Array.from(skiaPictureCache.entries())) {
    deleteSkPictureEntry(key, entry);
  }
  skiaImageCacheBytes = 0;
  skiaPictureCacheBytes = 0;
  skiaFailedImageKeys.clear();
  skiaNaturalLineMetricsCache.clear();
}

function disposeSkiaSurface() {
  if (!skiaSurface) return;
  const oldSurface = skiaSurface;
  skiaSurface = null;
  skiaSurfaceWidthPx = 0;
  skiaSurfaceHeightPx = 0;
  try {
    if (typeof oldSurface.delete === 'function') {
      oldSurface.delete();
    }
  } finally {
    skiaLifecycleStats.skSurfaceDeleteCount += 1;
  }
}

function createSkiaSurface(ck, targetCanvas) {
  if (!ck || !targetCanvas) return null;
  let surface = null;
  let resolvedBackend = 'Skia-CanvasKit-Wasm';
  if (typeof ck.MakeWebGPUCanvasSurface === 'function' && typeof navigator !== 'undefined' && navigator.gpu) {
    try {
      const colorSpace = (ck.ColorSpace && ck.ColorSpace.SRGB) ? ck.ColorSpace.SRGB : null;
      surface = ck.MakeWebGPUCanvasSurface(targetCanvas, colorSpace);
      if (surface) {
        resolvedBackend = 'Skia-Graphite-WebGPU';
        webgpuAvailable = true;
      }
    } catch {
      surface = null;
    }
  }
  if (!surface && typeof ck.MakeWebGLCanvasSurface === 'function') {
    try {
      // Dirty-rect partial repaints require preserving the WebGL backbuffer between frames;
      // otherwise the browser clears untouched regions outside the dirty clip to solid black.
      const colorSpace = (ck.ColorSpace && ck.ColorSpace.SRGB) ? ck.ColorSpace.SRGB : null;
      surface = ck.MakeWebGLCanvasSurface(targetCanvas, colorSpace, { preserveDrawingBuffer: 1 });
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
  if (surface) {
    skiaSurface = surface;
    skiaSurfaceWidthPx = targetCanvas.width || Math.round(logicalWidth * dpr);
    skiaSurfaceHeightPx = targetCanvas.height || Math.round(logicalHeight * dpr);
    backendName = resolvedBackend;
    skiaLifecycleStats.skSurfaceAllocCount += 1;
    forceFullRepaint = true;
    prevRootRecord = null;
  }
  return surface;
}

function teardownSkiaResources(options = {}) {
  evictAllSkiaCaches();
  disposeSkiaSurface();
  prevRootRecord = null;
  forceFullRepaint = true;
  if (options.includeFontProvider && skiaFontProvider) {
    try {
      if (typeof skiaFontProvider.delete === 'function') {
        skiaFontProvider.delete();
      }
    } catch {
      // Ignore font provider disposal errors
    }
    skiaFontProvider = null;
    skiaFontLoaded = false;
  }
}

function handleWebGLContextLost(event) {
  if (event && typeof event.preventDefault === 'function') {
    event.preventDefault();
  }
  webglContextLost = true;
  skiaLifecycleStats.contextLostCount += 1;
  // Full SkImage / SkPicture / SkSurface teardown on context loss
  evictAllSkiaCaches();
  disposeSkiaSurface();
  prevRootRecord = null;
  forceFullRepaint = true;
  if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    self.postMessage({
      type: 'webgl_context_lost',
      liveHandleCount: getLiveHandleCount(),
      stats: getSkiaLifecycleStats(),
    });
  }
}

function handleWebGLContextRestored() {
  webglContextLost = false;
  skiaLifecycleStats.contextRestoredCount += 1;
  if (skiaLoaded && CanvasKit && canvas) {
    disposeSkiaSurface();
    createSkiaSurface(CanvasKit, canvas);
  }
  prevRootRecord = null;
  forceFullRepaint = true;
  if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    self.postMessage({
      type: 'webgl_context_restored',
      backend: backendName,
      surfaceReady: Boolean(skiaSurface),
      liveHandleCount: getLiveHandleCount(),
      stats: getSkiaLifecycleStats(),
    });
  }
  if (currentScene && skiaSurface) {
    renderFrame(lastFrameNumber, { encodePng: false });
  }
}

function detachWebGLContextListeners() {
  if (boundContextCanvas && typeof boundContextCanvas.removeEventListener === 'function') {
    if (boundContextLostHandler) {
      boundContextCanvas.removeEventListener('webglcontextlost', boundContextLostHandler);
    }
    if (boundContextRestoredHandler) {
      boundContextCanvas.removeEventListener('webglcontextrestored', boundContextRestoredHandler);
    }
  }
  boundContextCanvas = null;
  boundContextLostHandler = null;
  boundContextRestoredHandler = null;
}

function attachWebGLContextListeners(targetCanvas) {
  detachWebGLContextListeners();
  if (!targetCanvas || typeof targetCanvas.addEventListener !== 'function') return;
  boundContextCanvas = targetCanvas;
  boundContextLostHandler = (e) => handleWebGLContextLost(e);
  boundContextRestoredHandler = () => handleWebGLContextRestored();
  targetCanvas.addEventListener('webglcontextlost', boundContextLostHandler, false);
  targetCanvas.addEventListener('webglcontextrestored', boundContextRestoredHandler, false);
}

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

// Images a canvas draws by id (`GraphicsContext.draw(Image)`), registered once by the page.
const registeredImages = new Map();

function deleteRegisteredSkImage(entry) {
  if (entry && entry.skImage) entry.skImage.delete();
}

function getRegisteredSkImage(ck, imageId) {
  const entry = registeredImages.get(imageId);
  if (!entry) return null;
  if (!entry.skImage && !entry.failed) {
    const decoded = ck.MakeImageFromEncoded(entry.bytes);
    if (decoded) {
      // Sprites are usually drawn far below their pixel size; mipmaps keep them from shimmering.
      entry.skImage = typeof decoded.makeCopyWithDefaultMipmaps === 'function' ? decoded.makeCopyWithDefaultMipmaps() : decoded;
      if (entry.skImage !== decoded) decoded.delete();
    } else {
      entry.failed = true;
      console.warn('[OpenPeach] image ' + imageId + ' could not be decoded');
    }
  }
  return entry.skImage || null;
}

function estimateSkImageBytes(skImg, fallbackByteLen = 0) {
  try {
    const w = typeof skImg.width === 'function' ? skImg.width() : 0;
    const h = typeof skImg.height === 'function' ? skImg.height() : 0;
    if (w > 0 && h > 0) return Math.max(64, Math.ceil(w * h * 4));
  } catch {
    // Fall back to encoded size estimate
  }
  return Math.max(64, fallbackByteLen * 4);
}

function getCachedSkImage(ck, data) {
  if (webglContextLost || !ck || typeof data !== 'string' || data.length === 0) return null;
  const key = imageDataKey(data);
  const cached = skiaImageCache.get(key);
  if (cached) {
    cached.lastUsedSeq = ++cacheTouchSeq;
    skiaImageCache.delete(key);
    skiaImageCache.set(key, cached);
    return cached.img;
  }
  if (skiaFailedImageKeys.has(key)) return null;

  let skImg = null;
  let decodedByteLen = 0;
  try {
    const bin = atob(data.replace(/^data:[^;]+;base64,/, ''));
    decodedByteLen = bin.length;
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

  skiaLifecycleStats.skImageAllocCount += 1;
  const estimatedBytes = estimateSkImageBytes(skImg, decodedByteLen);
  const entry = { img: skImg, bytes: estimatedBytes, lastUsedSeq: ++cacheTouchSeq };
  skiaImageCache.set(key, entry);
  skiaImageCacheBytes += estimatedBytes;
  evictSkiaCachesToBudget(skiaCacheMaxBytes);
  // If a single image exceeded the entire budget and was immediately evicted, return null cleanly.
  return skiaImageCache.has(key) ? skImg : null;
}

// ---------------------------------------------------------------------------
// 2b. 6-Invariant Dirty-Rect Engine & Local-Space SkPicture Cache
// ---------------------------------------------------------------------------
const IDENTITY_MATRIX_2D = [1, 0, 0, 0, 1, 0];

function mulMatrix2D(p, c) {
  return [
    p[0] * c[0] + p[1] * c[3],
    p[0] * c[1] + p[1] * c[4],
    p[0] * c[2] + p[1] * c[5] + p[2],
    p[3] * c[0] + p[4] * c[3],
    p[3] * c[1] + p[4] * c[4],
    p[3] * c[2] + p[4] * c[5] + p[5],
  ];
}

function transformRect2D(m, rect) {
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.width;
  const y1 = rect.y + rect.height;
  const px0 = m[0] * x0 + m[1] * y0 + m[2];
  const py0 = m[3] * x0 + m[4] * y0 + m[5];
  const px1 = m[0] * x1 + m[1] * y0 + m[2];
  const py1 = m[3] * x1 + m[4] * y0 + m[5];
  const px2 = m[0] * x0 + m[1] * y1 + m[2];
  const py2 = m[3] * x0 + m[4] * y1 + m[5];
  const px3 = m[0] * x1 + m[1] * y1 + m[2];
  const py3 = m[3] * x1 + m[4] * y1 + m[5];
  const minX = Math.min(px0, px1, px2, px3);
  const minY = Math.min(py0, py1, py2, py3);
  const maxX = Math.max(px0, px1, px2, px3);
  const maxY = Math.max(py0, py1, py2, py3);
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

function intersectRects(a, b) {
  if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return null;
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function unionRects(a, b) {
  if (!a || a.width <= 0 || a.height <= 0) return b && b.width > 0 && b.height > 0 ? { ...b } : null;
  if (!b || b.width <= 0 || b.height <= 0) return { ...a };
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width);
  const y1 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function rectsIntersect(a, b) {
  if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function expandRect(rect, pad) {
  if (!rect || rect.width <= 0 || rect.height <= 0 || !pad || pad <= 0) return rect;
  return {
    x: rect.x - pad,
    y: rect.y - pad,
    width: rect.width + pad * 2,
    height: rect.height + pad * 2,
  };
}

function snapRectOutward(rect, viewport) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const x0 = Math.max(viewport.x, Math.floor(rect.x));
  const y0 = Math.max(viewport.y, Math.floor(rect.y));
  const x1 = Math.min(viewport.x + viewport.width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(viewport.y + viewport.height, Math.ceil(rect.y + rect.height));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// Invariant 1: Expand local bounds by shadowRadius + abs(shadowOffset) + borderWidth + focus halo / vector stroke outsets.
function computeLocalVisualBounds(node, r) {
  const st = node.style || {};
  let minX = 0;
  let minY = 0;
  let maxX = Math.max(0, finiteNumber(r.width, 0));
  let maxY = Math.max(0, finiteNumber(r.height, 0));

  if (st.shadowColor) {
    const sigma = Math.max(0.5, (st.shadowRadius ?? 12) * 0.5);
    const blurPad = Math.ceil(sigma * 3);
    const ox = finiteNumber(st.shadowOffsetX, 0);
    const oy = finiteNumber(st.shadowOffsetY, 4);
    minX = Math.min(minX, ox - blurPad);
    minY = Math.min(minY, oy - blurPad);
    maxX = Math.max(maxX, r.width + ox + blurPad);
    maxY = Math.max(maxY, r.height + oy + blurPad);
  }

  const borderW = finiteNumber(st.borderWidth, 0);
  if (borderW > 0) {
    const pad = Math.ceil(borderW);
    minX -= pad;
    minY -= pad;
    maxX += pad;
    maxY += pad;
  }

  if (node.type === 'TextInput' && node.focused) {
    minX -= 4;
    minY -= 4;
    maxX += 4;
    maxY += 4;
  }

  const vectorDrawList = node.vectorDrawList || (node.props && node.props.vectorDrawList);
  if (vectorDrawList && Array.isArray(vectorDrawList.ops) && vectorDrawList.ops.length > 0) {
    let maxStroke = 0;
    for (const op of vectorDrawList.ops) {
      const sw = op && op.paint ? finiteNumber(op.paint.strokeWidth, 0) : 0;
      if (sw > maxStroke) maxStroke = sw;
    }
    if (maxStroke > 0) {
      const pad = Math.ceil(maxStroke * 2);
      minX -= pad;
      minY -= pad;
      maxX += pad;
      maxY += pad;
    }
  }

  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

function getGlassBlurSigma(node) {
  const st = node && node.style ? node.style : null;
  if (st && typeof st.backdropBlurSigma === 'number') {
    return Number.isFinite(st.backdropBlurSigma) && st.backdropBlurSigma > 0 ? st.backdropBlurSigma : 0;
  }
  const glassCfg = node.glassEffect || node.glass || (st && st.backdropFilter ? st : null);
  if (!glassCfg) return 0;
  const cfg = typeof glassCfg === 'object' ? glassCfg : {};
  const raw = (cfg.blurRadius ?? 20) * 0.5;
  return Number.isFinite(raw) && raw > 0 ? Math.max(1.5, raw) : 0;
}

function sameData(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) if (!sameData(a[key], b[key])) return false;
  return true;
}

function vectorOf(node) {
  return node.vectorDrawList || (node.props && node.props.vectorDrawList);
}

// A drawing that differs from the previous frame's is still changing (a game canvas), so it gets a one-off key
// and no cached picture: writing it out as text and recording it would serve this frame only. Once it holds
// still for a frame it gets its content as the key.
function vectorContentKey(vec, prev) {
  if (!vec) return { vecKey: '', changing: false };
  if (!prev || !prev.vec) return { vecKey: JSON.stringify(vec), changing: false };
  if (!sameData(prev.vec, vec)) return { vecKey: `changing:${++changingContentSeq}`, changing: true };
  return { vecKey: prev.changing ? JSON.stringify(vec) : prev.vecKey, changing: false };
}

// Local-space content fingerprint: excludes presentationTransform, opacity, and world position (r.x, r.y)
// so transform & opacity animations replay cached local-space SkPictures without re-recording (Invariant 6).
function computeLocalContentKey(node, r, isRoot, vecKey) {
  const st = node.style || {};
  const imgKey = typeof node.imageBase64 === 'string' && node.imageBase64.length > 0 ? imageDataKey(node.imageBase64) : '';
  const svgStr = node.svgPath || (node.props && node.props.svgPath) || st.svgPath || '';
  const sfSym = node.sfSymbol || node.systemImage || (node.props && (node.props.sfSymbol || node.props.systemImage)) || st.sfSymbol || '';
  const symMode = st.symbolRenderingMode || (node.props && node.props.symbolRenderingMode) || '';
  const fgPalette = st.foregroundPalette || (node.props && node.props.foregroundPalette) || null;
  return JSON.stringify([
    node.type || '',
    isRoot ? 1 : 0,
    r.width,
    r.height,
    st.backgroundColor || '',
    st.linearGradient || null,
    st.borderRadius || 0,
    st.cornerCurve || '',
    st.maskedCorners ?? 15,
    st.borderOverSublayers ? 1 : 0,
    st.contentsGravity || '',
    st.contentsScale ?? null,
    st.contentsRect || null,
    st.borderWidth || 0,
    st.borderColor || '',
    st.shadowColor || '',
    st.shadowRadius ?? null,
    st.shadowOffsetX ?? null,
    st.shadowOffsetY ?? null,
    st.objectFit || '',
    st.color || '',
    st.contentsTintColor || '',
    st.fontFamily || '',
    st.fontSize || 0,
    st.fontWeight || '',
    st.textAlign || '',
    st.lineHeight || 0,
    st.lineSpacing || 0,
    st.textRuns || null,
    st.letterSpacing ?? null,
    st.maxLines || 0,
    st.ellipsis || '',
    st.lineBreakStrategy || '',
    st.padding ?? null,
    st.paddingHorizontal ?? null,
    st.paddingVertical ?? null,
    st.paddingLeft ?? null,
    st.paddingRight ?? null,
    st.paddingTop ?? null,
    st.paddingBottom ?? null,
    node.text ?? '',
    node.placeholder ?? '',
    node.focused ? 1 : 0,
    node.caretVisible === false ? 0 : 1,
    node.selectionStart ?? null,
    node.selectionEnd ?? null,
    node.composingText ?? '',
    node.glassEffect || node.glass || null,
    imgKey,
    svgStr,
    sfSym,
    symMode,
    fgPalette ? JSON.stringify(fgPalette) : '',
    vecKey,
    showHitboxes && node.testID ? node.testID : '',
  ]);
}

// Skia drops a recorded picture whose bounds miss the clip. A subtree made only of such pictures can be skipped
// before any canvas call when all of its bounds miss the painted region; the margin covers Skia's rounding.
const SKIP_MARGIN = 4;
function isOutsideFramePaint(node) {
  const frameKey = framePaintRegion && frameContentKeys.get(node);
  const reach = frameKey && frameKey.reach;
  if (!reach) return false;
  const region = framePaintRegion;
  return (
    reach.x > region.x + region.width + SKIP_MARGIN ||
    reach.y > region.y + region.height + SKIP_MARGIN ||
    reach.x + reach.width < region.x - SKIP_MARGIN ||
    reach.y + reach.height < region.y - SKIP_MARGIN
  );
}

/** What is painted inside a node. A text paints its own runs, so their nodes, which others read, are left out. */
function paintedChildren(node, rawChildren) {
  const children = rawChildren || node.children || [];
  if (node.type !== 'Text') return children;
  return children.filter((child) => !(typeof child.key === 'string' && child.key.startsWith('run:')));
}

function sameTransform(a, b) {
  if (a.opacity !== b.opacity) return false;
  for (let i = 0; i < 6; i++) if (a.worldMatrix[i] !== b.worldMatrix[i]) return false;
  return true;
}

function sameRect(a, b) {
  return a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

function sameMatrix(a, b) {
  for (let i = 0; i < 6; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Whether two versions of a node hold the very same values in everything its content key is made from.
function sharesContent(a, b) {
  for (const key in b) {
    if (key === 'children' || key === 'modelRect' || key === 'presentationRect' || key === 'presentationTransform') continue;
    if (a[key] !== b[key]) return false;
  }
  for (const key in a) if (!(key in b)) return false;
  return true;
}

function findPrevRecordByKey(rec, key) {
  if (!rec) return null;
  if (rec.key === key) return rec;
  for (let i = 0; i < rec.kids.length; i++) {
    const found = findPrevRecordByKey(rec.kids[i], key);
    if (found) return found;
  }
  return null;
}

/**
 * Records where and how every layer of the scene paints, as a tree. A subtree that is the same object as in
 * `prevRoot`'s frame, in the same place, keeps its records without being walked. `previous` and `current` hold the
 * records of the two frames outside such subtrees, which is all that can differ between them.
 */
function collectSceneLayerRecords(rootNode, viewportRect, dt, prevRoot) {
  const previous = new Map();
  const current = new Map();
  const glassLayers = [];

  function forget(rec) {
    if (rec.allClippedOut) return;
    if (rec.worldBounds !== null) previous.set(rec.key, rec);
    for (let i = 0; i < rec.kids.length; i++) forget(rec.kids[i]);
  }

  function walk(node, isRoot, parentKey, path, ancestorMatrix, ancestorClip, prev, prevWasClippedOut, inheritedDir = 'ltr') {
    if (!node || (node.style && node.style.hidden === true)) return;
    const r = node.presentationRect || node.modelRect;
    if (!r) return;

    const st = node.style || {};
    const effectiveDir =
      st.layoutDirection === 'rtl' || (node.semantics && node.semantics.layoutDirection === 'rtl')
        ? 'rtl'
        : st.layoutDirection === 'ltr' || (node.semantics && node.semantics.layoutDirection === 'ltr')
          ? 'ltr'
          : inheritedDir;

    const samePrevMeta =
      Boolean(
        prev &&
          prev.isRoot === isRoot &&
          prev.parentKey === parentKey &&
          prev.path === path &&
          prev.hitboxes === showHitboxes &&
          prev.effectiveDir === effectiveDir
      );

    if (
      samePrevMeta &&
      prev.node === node &&
      prev.steady &&
      sameMatrix(prev.ancestorMatrix, ancestorMatrix) &&
      sameRect(prev.ancestorClip, ancestorClip)
    ) {
      return prev;
    }

    // Fast subtree cull for unchanged steady subtrees under an ancestor transform animation (e.g., sheet slide,
    // swipe-back, drawer, scale): project prev.reach through the ancestor matrix delta; if the conservative
    // subtree bounds miss ancestorClip, skip walking all descendants (forgetting any previously visible ones).
    if (samePrevMeta && prev.node === node && prev.steady && prev.reach && ancestorClip) {
      const pm = prev.ancestorMatrix;
      let newReach = null;
      let newWorldMatrix = null;
      if (
        pm[0] === ancestorMatrix[0] &&
        pm[1] === ancestorMatrix[1] &&
        pm[3] === ancestorMatrix[3] &&
        pm[4] === ancestorMatrix[4]
      ) {
        const dx = ancestorMatrix[2] - pm[2];
        const dy = ancestorMatrix[5] - pm[5];
        newReach = {
          x: prev.reach.x + dx,
          y: prev.reach.y + dy,
          width: prev.reach.width,
          height: prev.reach.height,
        };
        newWorldMatrix = [
          prev.worldMatrix[0],
          prev.worldMatrix[1],
          prev.worldMatrix[2] + dx,
          prev.worldMatrix[3],
          prev.worldMatrix[4],
          prev.worldMatrix[5] + dy,
        ];
      } else {
        const det = pm[0] * pm[4] - pm[1] * pm[3];
        if (Math.abs(det) > 1e-9) {
          const invDet = 1 / det;
          const invPm = [
            pm[4] * invDet,
            -pm[1] * invDet,
            (pm[1] * pm[5] - pm[4] * pm[2]) * invDet,
            -pm[3] * invDet,
            pm[0] * invDet,
            (pm[3] * pm[2] - pm[0] * pm[5]) * invDet,
          ];
          const deltaM = mulMatrix2D(ancestorMatrix, invPm);
          newReach = transformRect2D(deltaM, prev.reach);
          newWorldMatrix = mulMatrix2D(deltaM, prev.worldMatrix);
        }
      }
      if (newReach) {
        const clippedOutNow =
          newReach.x >= ancestorClip.x + ancestorClip.width + SKIP_MARGIN ||
          newReach.y >= ancestorClip.y + ancestorClip.height + SKIP_MARGIN ||
          newReach.x + newReach.width <= ancestorClip.x - SKIP_MARGIN ||
          newReach.y + newReach.height <= ancestorClip.y - SKIP_MARGIN;
        if (clippedOutNow) {
          if (!prev.allClippedOut && !prevWasClippedOut) {
            forget(prev);
          }
          frameContentKeys.set(node, { key: prev.localContentHash, changing: false, reach: newReach });
          return {
            key: prev.key,
            parentKey: prev.parentKey,
            isRoot: prev.isRoot,
            node,
            path: prev.path,
            width: prev.width,
            height: prev.height,
            hitboxes: prev.hitboxes,
            effectiveDir,
            ancestorMatrix,
            ancestorClip,
            localVisual: prev.localVisual,
            worldBounds: null,
            localContentHash: prev.localContentHash,
            vec: prev.vec,
            vecKey: prev.vecKey,
            changing: false,
            worldMatrix: newWorldMatrix,
            opacity: prev.opacity,
            glassSigma: prev.glassSigma,
            reach: newReach,
            hasClip: prev.hasClip,
            allClippedOut: true,
            steady: true,
            kids: prev.allClippedOut ? prev.kids : [],
          };
        }
      }
    }

    const mv = movedSceneOrigins.get(node);
    const isMovedFromPrev =
      Boolean(
        mv &&
          samePrevMeta &&
          mv.from === prev.node &&
          sameMatrix(prev.ancestorMatrix, ancestorMatrix)
      );

    const wdx = isMovedFromPrev ? ancestorMatrix[0] * mv.dx + ancestorMatrix[1] * mv.dy : 0;
    const wdy = isMovedFromPrev ? ancestorMatrix[3] * mv.dx + ancestorMatrix[4] * mv.dy : 0;

    if (isMovedFromPrev && prev.steady && !prev.hasClip && prev.reach && ancestorClip) {
      const newReach = {
        x: prev.reach.x + wdx,
        y: prev.reach.y + wdy,
        width: prev.reach.width,
        height: prev.reach.height,
      };
      const clippedOutNow =
        newReach.x >= ancestorClip.x + ancestorClip.width + SKIP_MARGIN ||
        newReach.y >= ancestorClip.y + ancestorClip.height + SKIP_MARGIN ||
        newReach.x + newReach.width <= ancestorClip.x - SKIP_MARGIN ||
        newReach.y + newReach.height <= ancestorClip.y - SKIP_MARGIN;
      if (clippedOutNow) {
        if (!prev.allClippedOut && !prevWasClippedOut) {
          forget(prev);
        }
        frameContentKeys.set(node, { key: prev.localContentHash, changing: false, reach: newReach });
        const rec = {
          key: prev.key,
          parentKey: prev.parentKey,
          isRoot: prev.isRoot,
          node,
          path: prev.path,
          width: prev.width,
          height: prev.height,
          hitboxes: prev.hitboxes,
          effectiveDir,
          ancestorMatrix,
          ancestorClip,
          localVisual: prev.localVisual,
          worldBounds: null,
          localContentHash: prev.localContentHash,
          vec: prev.vec,
          vecKey: prev.vecKey,
          changing: false,
          worldMatrix: [
            prev.worldMatrix[0],
            prev.worldMatrix[1],
            prev.worldMatrix[2] + wdx,
            prev.worldMatrix[3],
            prev.worldMatrix[4],
            prev.worldMatrix[5] + wdy,
          ],
          opacity: prev.opacity,
          glassSigma: prev.glassSigma,
          reach: newReach,
          hasClip: false,
          allClippedOut: true,
          steady: true,
          kids: prev.allClippedOut ? prev.kids : [],
        };
        return rec;
      }
    }

    const nodeKey = node.testID ? `id:${node.testID}` : `path:${path}`;
    let opacity;
    let worldMatrix;
    let hasPerspective = false;
    if (isMovedFromPrev && prev.steady && !isRoot) {
      opacity = prev.opacity;
      worldMatrix = [
        prev.worldMatrix[0],
        prev.worldMatrix[1],
        prev.worldMatrix[2] + wdx,
        prev.worldMatrix[3],
        prev.worldMatrix[4],
        prev.worldMatrix[5] + wdy,
      ];
    } else {
      const tr = resolveNodeTransform(node, node.testID || path, dt);
      opacity = tr.opacity ?? 1;
      const localM9 = computePresentationTransformMatrix(r, tr);
      hasPerspective = localM9[6] !== 0 || localM9[7] !== 0;
      const localM6 = [localM9[0], localM9[1], localM9[2], localM9[3], localM9[4], localM9[5]];
      worldMatrix = mulMatrix2D(ancestorMatrix, localM6);
    }

    const sameContent =
      prev &&
      !prev.changing &&
      prev.isRoot === isRoot &&
      prev.hitboxes === showHitboxes &&
      prev.effectiveDir === effectiveDir &&
      (isMovedFromPrev ||
        (prev.width === r.width && prev.height === r.height && sharesContent(prev.node, node)));
    // Invariants 1 & 3: local visual outsets projected through ancestor transforms & clipped by ancestor clips
    const localVisual = sameContent ? prev.localVisual : computeLocalVisualBounds(node, r);
    const rawWorldBounds = transformRect2D(worldMatrix, localVisual);
    const clippedWorldBounds = ancestorClip ? intersectRects(rawWorldBounds, ancestorClip) : rawWorldBounds;
    let glassSigma = 0;
    let vec;
    let vecKey = '';
    let changing = false;
    let localContentHash = null;
    let textChanging = false;
    if (clippedWorldBounds !== null) {
      const canReuseHash = Boolean(sameContent && prev.localContentHash !== null);
      glassSigma = canReuseHash ? prev.glassSigma : getGlassBlurSigma(node);
      vec = canReuseHash ? prev.vec : vectorOf(node);
      const vecPrev = prev || (vec && prevRoot ? findPrevRecordByKey(prevRoot, nodeKey) : null);
      const vecRes = canReuseHash ? prev : vectorContentKey(vec, vecPrev);
      vecKey = vecRes.vecKey;
      changing = vecRes.changing;
      const mask = node.style && node.style.mask;
      localContentHash = canReuseHash
        ? prev.localContentHash
        : computeLocalContentKey(node, r, isRoot, vecKey) + (mask ? JSON.stringify(mask) : '');
      textChanging =
        !canReuseHash &&
        !changing &&
        Boolean(prev && prev.node !== node && prev.node.type === 'Text' && node.type === 'Text' && prev.node.text !== node.text);
    } else if (sameContent && prev.localContentHash !== null) {
      glassSigma = prev.glassSigma;
      vec = prev.vec;
      vecKey = prev.vecKey;
      localContentHash = prev.localContentHash;
    }
    const frameKey = { key: localContentHash, changing, skipPicture: textChanging, reach: null };
    frameContentKeys.set(node, frameKey);

    const ownClips = st.overflow === 'hidden' || st.overflow === 'scroll' || Boolean(st.masksToBounds);
    const mirrorRtlRow =
      effectiveDir === 'rtl' &&
      (st.flexDirection === 'row' || (node.semantics && node.semantics.role === 12));
    const rec = {
      key: nodeKey,
      parentKey,
      isRoot,
      node,
      path,
      width: r.width,
      height: r.height,
      hitboxes: showHitboxes,
      effectiveDir,
      ancestorMatrix,
      ancestorClip,
      localVisual,
      worldBounds: clippedWorldBounds,
      localContentHash,
      vec,
      vecKey,
      changing,
      worldMatrix,
      opacity,
      glassSigma,
      reach: null,
      hasClip: ownClips,
      allClippedOut: clippedWorldBounds === null,
      // No spring to step and no backdrop to resolve, here or below.
      steady: sameContent ? prev.steady : !changing && !node.spring && !getGlassConfig(node),
      kids: [],
    };
    if (clippedWorldBounds !== null) {
      current.set(nodeKey, rec);
      if (glassSigma > 0) {
        glassLayers.push(rec);
      }
    }

    const childAncestorMatrix = mulMatrix2D(worldMatrix, [1, 0, -r.x, 0, 1, -r.y]);
    let childClip = ancestorClip;
    if (ownClips) {
      const ownClipWorld = transformRect2D(worldMatrix, { x: 0, y: 0, width: r.width, height: r.height });
      childClip = childClip ? intersectRects(childClip, ownClipWorld) : ownClipWorld;
    }

    const prevKids = prev ? prev.kids : [];
    const kidsWereClippedOut = prevWasClippedOut || Boolean(prev && prev.allClippedOut);
    // Where the subtree can paint; null when some of it is not a recorded picture, or steps a spring as it paints.
    let reach =
      isRoot || changing || node.spring || (sameContent ? !prev.steady : Boolean(getGlassConfig(node))) || hasPerspective ? null : rawWorldBounds;

    // Prune child recursion when this clipping container's clip region is completely outside ancestorClip.
    // Invariant 4: forget any previously-visible descendants so computeDirtyUnionForFrame still dirties their old bounds.
    if (ownClips && childClip === null) {
      if (!kidsWereClippedOut) {
        for (let i = 0; i < prevKids.length; i++) forget(prevKids[i]);
      }
      frameKey.reach = reach;
      rec.reach = reach;
      return rec;
    }

    const children = paintedChildren(node, ensureMovedChildren(node));
    let prevByKey = null;
    let matched = null;
    let orderMayDiffer = !kidsWereClippedOut && prevKids.length !== children.length;
    const changedInPlace = [];
    const prevKidOf = (child, childPath, i) => {
      const key = child && child.testID ? `id:${child.testID}` : `path:${childPath}`;
      let kid = prevKids[i];
      if (!kid || kid.key !== key) {
        orderMayDiffer = true;
        if (!prevByKey) {
          prevByKey = new Map();
          for (let j = 0; j < prevKids.length; j++) prevByKey.set(prevKids[j].key, prevKids[j]);
        }
        kid = prevByKey.get(key);
        if (kid) {
          if (!matched) {
            matched = new Set();
            for (let j = 0; j < i; j++) if (j < prevKids.length) matched.add(prevKids[j]);
          }
          matched.add(kid);
        }
      } else if (matched) {
        matched.add(kid);
      }
      return kid;
    };
    for (let i = 0; i < children.length; i++) {
      const ch = children[i];
      const childPath = `${path}.${i}`;
      const prevKid = prevKids.length > 0 ? prevKidOf(ch, childPath, i) : undefined;
      let thisChildAncestorMatrix = childAncestorMatrix;
      if (mirrorRtlRow && ch && (ch.presentationRect || ch.modelRect)) {
        const cr = ch.presentationRect || ch.modelRect;
        const mirroredDx = r.x + r.width - (cr.x - r.x) - cr.width - cr.x;
        if (mirroredDx !== 0) {
          thisChildAncestorMatrix = mulMatrix2D(childAncestorMatrix, [1, 0, mirroredDx, 0, 1, 0]);
        }
      }
      const kid = walk(
        ch,
        false,
        nodeKey,
        childPath,
        thisChildAncestorMatrix,
        childClip,
        prevKid,
        kidsWereClippedOut,
        effectiveDir
      );
      if (!kid) {
        if (prevKid) {
          orderMayDiffer = true;
          if (!matched) {
            matched = new Set();
            for (let j = 0; j < i; j++) if (j < prevKids.length) matched.add(prevKids[j]);
          }
          matched.delete(prevKid);
        }
        continue;
      }
      const inPlaceSame =
        !orderMayDiffer &&
        prevKid === prevKids[i] &&
        (kid === prevKid || (kid.allClippedOut && prevKid && prevKid.allClippedOut));
      if (!inPlaceSame && !orderMayDiffer && !kidsWereClippedOut && prevKid) {
        changedInPlace.push(prevKid);
      }
      rec.kids.push(kid);
      if (!kid.steady) rec.steady = false;
      if (kid.hasClip) rec.hasClip = true;
      if (!kid.allClippedOut) rec.allClippedOut = false;
      reach = reach && kid.reach ? unionRects(reach, kid.reach) : null;
    }
    if (!kidsWereClippedOut) {
      if (orderMayDiffer) {
        for (let i = 0; i < prevKids.length; i++) {
          const pk = prevKids[i];
          if (pk.worldBounds !== null) {
            previous.delete(pk.key);
            previous.set(pk.key, pk);
          }
        }
        for (let i = 0; i < rec.kids.length; i++) {
          const ckRec = rec.kids[i];
          if (ckRec.worldBounds !== null) {
            current.delete(ckRec.key);
            current.set(ckRec.key, ckRec);
          }
        }
      } else {
        for (let i = 0; i < changedInPlace.length; i++) {
          const pk = changedInPlace[i];
          if (pk.worldBounds !== null) {
            previous.set(pk.key, pk);
          }
        }
      }
      if (matched) {
        if (matched.size !== prevKids.length) {
          for (let i = 0; i < prevKids.length; i++) if (!matched.has(prevKids[i])) forget(prevKids[i]);
        }
      } else if (prevKids.length > children.length) {
        for (let i = children.length; i < prevKids.length; i++) forget(prevKids[i]);
      }
    }
    frameKey.reach = reach;
    rec.reach = reach;
    return rec;
  }

  const root = walk(rootNode, true, null, '0', IDENTITY_MATRIX_2D, viewportRect, prevRoot, false, 'ltr');
  if (root && root !== prevRoot) {
    if (prevRoot && prevRoot.worldBounds !== null) previous.set(prevRoot.key, prevRoot);
    if (root.worldBounds !== null) current.set(root.key, root);
  }
  return { root: root || null, previous: prevRoot ? previous : null, current, glassLayers };
}

function computeDirtyUnionForFrame(prevRecords, currRecords, glassLayers, extraDamageRects, viewportRect) {
  if (!prevRecords || forceFullRepaint) {
    return { dirtyUnion: { ...viewportRect }, isFullRepaint: true, isEmpty: false };
  }

  const noGlass = glassLayers.length === 0;
  const vx = viewportRect.x;
  const vy = viewportRect.y;
  const vx2 = vx + viewportRect.width;
  const vy2 = vy + viewportRect.height;

  let hasDirty = false;
  let dMinX = Infinity;
  let dMinY = Infinity;
  let dMaxX = -Infinity;
  let dMaxY = -Infinity;

  const addRect = (r) => {
    if (!r || !(r.width > 0) || !(r.height > 0)) return false;
    const x0 = r.x;
    const y0 = r.y;
    const x1 = x0 + r.width;
    const y1 = y0 + r.height;
    if (!hasDirty) {
      dMinX = x0;
      dMinY = y0;
      dMaxX = x1;
      dMaxY = y1;
      hasDirty = true;
    } else {
      if (x0 < dMinX) dMinX = x0;
      if (y0 < dMinY) dMinY = y0;
      if (x1 > dMaxX) dMaxX = x1;
      if (y1 > dMaxY) dMaxY = y1;
    }
    return noGlass && dMinX <= vx && dMinY <= vy && dMaxX >= vx2 && dMaxY >= vy2;
  };

  const fullReturn = () => ({
    dirtyUnion: { x: vx, y: vy, width: vx2 - vx, height: vy2 - vy },
    isFullRepaint: true,
    isEmpty: false,
  });

  // Fast check on extraDamageRects first when no glass layers: if an already-known damage rect covers
  // the whole viewport (e.g. a scrolled full-height container), no further Map diffing can change the clamp.
  if (noGlass && Array.isArray(extraDamageRects)) {
    for (let i = 0; i < extraDamageRects.length; i++) {
      if (addRect(extraDamageRects[i])) return fullReturn();
    }
  }

  // Invariant 4: deleted layers dirty their old world bounds
  for (const [key, prev] of prevRecords.entries()) {
    if (!currRecords.has(key) && prev.worldBounds) {
      if (addRect(prev.worldBounds)) return fullReturn();
    }
  }

  // Added, reparented, or mutated layers dirty both old and new world bounds
  const survivingByParentPrev = new Map();
  const survivingByParentCurr = new Map();

  for (const [key, prev] of prevRecords.entries()) {
    const curr = currRecords.get(key);
    if (curr && prev.parentKey === curr.parentKey) {
      const pKey = prev.parentKey ?? '__root__';
      let list = survivingByParentPrev.get(pKey);
      if (!list) {
        list = [];
        survivingByParentPrev.set(pKey, list);
      }
      list.push(key);
    }
  }

  for (const [key, curr] of currRecords.entries()) {
    const prev = prevRecords.get(key);
    if (!prev) {
      if (curr.worldBounds && addRect(curr.worldBounds)) return fullReturn();
      continue;
    }
    if (prev.parentKey === curr.parentKey) {
      const pKey = curr.parentKey ?? '__root__';
      let list = survivingByParentCurr.get(pKey);
      if (!list) {
        list = [];
        survivingByParentCurr.set(pKey, list);
      }
      list.push(key);
    }
    if (
      prev.parentKey !== curr.parentKey ||
      prev.localContentHash !== curr.localContentHash ||
      prev.effectiveDir !== curr.effectiveDir ||
      !sameTransform(prev, curr)
    ) {
      if (prev.worldBounds && addRect(prev.worldBounds)) return fullReturn();
      if (curr.worldBounds && addRect(curr.worldBounds)) return fullReturn();
    }
  }

  // Invariant 4 (z-reorder): surviving siblings under the same parent whose relative order changed
  for (const [pKey, prevOrder] of survivingByParentPrev.entries()) {
    const currOrder = survivingByParentCurr.get(pKey);
    if (!currOrder || currOrder.length !== prevOrder.length) continue;
    for (let i = 0; i < prevOrder.length; i++) {
      if (prevOrder[i] !== currOrder[i]) {
        const key = currOrder[i];
        const prev = prevRecords.get(key);
        const curr = currRecords.get(key);
        if (prev && prev.worldBounds && addRect(prev.worldBounds)) return fullReturn();
        if (curr && curr.worldBounds && addRect(curr.worldBounds)) return fullReturn();
      }
    }
  }

  if (!noGlass && Array.isArray(extraDamageRects)) {
    for (let i = 0; i < extraDamageRects.length; i++) {
      addRect(extraDamageRects[i]);
    }
  }

  if (!hasDirty) {
    return { dirtyUnion: null, isFullRepaint: false, isEmpty: true };
  }

  let dirtyUnion = { x: dMinX, y: dMinY, width: dMaxX - dMinX, height: dMaxY - dMinY };

  // Invariant 2: Liquid Glass / backdropFilter dependency propagation (3 * sigma)
  if (!noGlass) {
    const expandedGlass = new Set();
    let changed = true;
    while (changed) {
      changed = false;
      for (const gl of glassLayers) {
        if (expandedGlass.has(gl.key) || !gl.worldBounds) continue;
        const pad = Math.ceil(gl.glassSigma * 3);
        const glassReach = expandRect(gl.worldBounds, pad);
        if (rectsIntersect(dirtyUnion, glassReach)) {
          dirtyUnion = unionRects(dirtyUnion, glassReach);
          expandedGlass.add(gl.key);
          changed = true;
        }
      }
    }
  }

  const snapped = snapRectOutward(dirtyUnion, viewportRect);
  if (!snapped) {
    return { dirtyUnion: null, isFullRepaint: false, isEmpty: true };
  }
  const fullArea = Math.max(1, viewportRect.width * viewportRect.height);
  const dirtyArea = snapped.width * snapped.height;
  const isFullRepaint = dirtyArea >= fullArea * 0.999;
  return { dirtyUnion: snapped, isFullRepaint, isEmpty: false };
}

function estimateSkPictureBytes(picture, r) {
  try {
    if (picture && typeof picture.approximateBytesUsed === 'function') {
      const b = picture.approximateBytesUsed();
      if (typeof b === 'number' && Number.isFinite(b) && b > 0) return Math.max(256, Math.ceil(b));
    }
  } catch {
    // Fall back to area-based estimate
  }
  const area = Math.max(1, finiteNumber(r.width, 1) * finiteNumber(r.height, 1));
  return Math.max(512, Math.min(262144, Math.ceil(area * 2)));
}

function getGlassConfig(node) {
  if (!node) return null;
  if (node.glassEffect || node.glass) return node.glassEffect || node.glass;
  const st = node.style;
  if (
    st &&
    ((typeof st.backdropBlurSigma === 'number' && Number.isFinite(st.backdropBlurSigma) && st.backdropBlurSigma > 0) ||
      Boolean(st.backdropTint) ||
      (typeof st.glassSpecularOpacity === 'number' && Number.isFinite(st.glassSpecularOpacity) && st.glassSpecularOpacity > 0))
  ) {
    return {
      material: (st.glassSpecularOpacity ?? 0) > 0 ? 'regular' : 'clear',
      blurRadius: st.backdropBlurSigma ?? 0,
      tintColor: st.backdropTint ?? 'rgba(0, 0, 0, 0)',
      specularOpacity: st.glassSpecularOpacity ?? 0,
    };
  }
  return null;
}

function getOrRecordLocalSkPicture(ck, node, r, isRoot) {
  if (webglContextLost || !ck || typeof ck.PictureRecorder !== 'function') return null;
  const glassCfg = getGlassConfig(node);
  const st = node.style || {};
  // Backdrop-dependent glass layers and root ambient wallpaper are painted directly against the live surface.
  if (glassCfg || (isRoot && !st.linearGradient && !st.backgroundColor)) return null;

  const frameKey = frameContentKeys.get(node);
  if (frameKey && (frameKey.changing || frameKey.skipPicture)) return null;
  // A node painted on its own, outside a frame, or whose hash was deferred off-screen has no collected key.
  const key =
    frameKey && frameKey.key !== null
      ? frameKey.key
      : computeLocalContentKey(node, r, isRoot, vectorContentKey(vectorOf(node), null).vecKey);
  const cached = skiaPictureCache.get(key);
  if (cached) {
    cached.lastUsedSeq = ++cacheTouchSeq;
    skiaPictureCache.delete(key);
    skiaPictureCache.set(key, cached);
    skiaLifecycleStats.pictureCacheHits += 1;
    return cached.picture;
  }

  skiaLifecycleStats.pictureCacheMisses += 1;
  const localVisual = computeLocalVisualBounds(node, r);
  const cullRect = ck.LTRBRect(
    localVisual.x,
    localVisual.y,
    localVisual.x + Math.max(1, localVisual.width),
    localVisual.y + Math.max(1, localVisual.height)
  );
  const recorder = new ck.PictureRecorder();
  let picture = null;
  try {
    const recCanvas = recorder.beginRecording(cullRect);
    isRecordingPicture = true;
    paintNodeLocalContentSkia(ck, recCanvas, node, r, isRoot);
    picture = recorder.finishRecordingAsPicture();
  } finally {
    isRecordingPicture = false;
    if (typeof recorder.delete === 'function') {
      recorder.delete();
    }
  }
  if (!picture) return null;

  skiaLifecycleStats.skPictureAllocCount += 1;
  const bytes = estimateSkPictureBytes(picture, r);
  const entry = {
    picture,
    bytes,
    width: r.width,
    height: r.height,
    lastUsedSeq: ++cacheTouchSeq,
  };
  skiaPictureCache.set(key, entry);
  skiaPictureCacheBytes += bytes;
  evictSkiaCachesToBudget(skiaCacheMaxBytes);
  return skiaPictureCache.has(key) ? picture : null;
}

async function initSkia(targetCanvas) {
  try {
    if (typeof importScripts !== 'function') return false;
    const configuredFonts = Array.isArray(assetOverrides && assetOverrides.fonts)
      ? assetOverrides.fonts
      : [];
    const resolveFontUrl = (fallbackRel) => {
      const baseName = fallbackRel.split('/').pop() || fallbackRel;
      const matched = configuredFonts.find(
        (f) => typeof f === 'string' && (f.endsWith('/' + baseName) || f === baseName)
      );
      return resolveAssetUrl(matched || fallbackRel);
    };
    const fontGroups = [
      {
        urls: [resolveFontUrl('fonts/Inter-Variable.ttf'), resolveFontUrl('fonts/SFNS.ttf')],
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
        urls: [resolveFontUrl('fonts/JetBrainsMono-Variable.ttf'), resolveFontUrl('fonts/SFNSMono.ttf')],
        families: ['SF Mono', 'SFMono-Regular', 'JetBrains Mono', 'ui-monospace', 'monospace'],
      },
    ];

    const loadFontGroup = async (group) => {
      for (const url of group.urls) {
        try {
          const resp = await fetch(url);
          if (resp && resp.ok) {
            const buf = await resp.arrayBuffer();
            if (buf && buf.byteLength > 0) return buf;
          }
        } catch {
          // Ignore missing font candidate and try next fallback
        }
      }
      return null;
    };

    const ckJsPath = (assetOverrides && assetOverrides.canvaskitJsUrl) || 'canvaskit/canvaskit.js';
    const ckWasmOverride = assetOverrides && assetOverrides.canvaskitWasmUrl;
    const fontsPromise = Promise.all(fontGroups.map(loadFontGroup));
    importScripts(resolveAssetUrl(ckJsPath));
    if (typeof self.CanvasKitInit !== 'function') return false;

    const [ck, fontBuffers] = await Promise.all([
      self.CanvasKitInit({
        locateFile: (file) => {
          if (ckWasmOverride && file === 'canvaskit.wasm') {
            return resolveAssetUrl(ckWasmOverride);
          }
          return resolveAssetUrl('canvaskit/' + file);
        },
      }),
      fontsPromise,
    ]);
    if (!ck) return false;

    const provider = ck.TypefaceFontProvider.Make();
    let loadedFont = false;
    for (let i = 0; i < fontGroups.length; i++) {
      const buf = fontBuffers[i];
      if (!buf) continue;
      for (const fam of fontGroups[i].families) {
        provider.registerFont(buf, fam);
      }
      loadedFont = true;
    }

    if (!assetOverrides) await registerProjectFonts(provider);

    const surface = createSkiaSurface(ck, targetCanvas);
    if (!surface) {
      provider.delete();
      return false;
    }

    CanvasKit = ck;
    skiaFontProvider = provider;
    skiaLoaded = true;
    skiaFontLoaded = loadedFont;
    webglContextLost = false;
    attachWebGLContextListeners(targetCanvas);
    return true;
  } catch {
    CanvasKit = null;
    disposeSkiaSurface();
    skiaLoaded = false;
    skiaFontLoaded = false;
    return false;
  }
}

// Fonts the running app bundles, registered under the names browser-runtime.ts measures them with.
async function registerProjectFonts(provider) {
  try {
    const manifest = await fetch(resolveAssetUrl('assets/project/manifest.json'));
    if (!manifest.ok) return;
    for (const font of (await manifest.json()).fonts) {
      const resp = await fetch(resolveAssetUrl(font.url));
      if (!resp.ok) {
        console.warn('[OpenPeach] project font ' + font.url + ' failed to load (HTTP ' + resp.status + ')');
        continue;
      }
      const buf = await resp.arrayBuffer();
      for (const name of font.names) provider.registerFont(buf, name);
      skiaNaturalLineMetricsCache.clear();
    }
  } catch (err) {
    console.warn('[OpenPeach] project fonts failed to load:', err);
  }
}

// Template images keep their alpha and take the tint's colour (skia-renderer.ts drawRasterImage).
function applyTemplateTint(ck, paint, tint) {
  if (!tint) return;
  const filter = ck.ColorFilter.MakeBlend(skiaColor(ck, tint, [0, 0, 0, 1]), ck.BlendMode.SrcIn);
  paint.setColorFilter(filter);
  filter.delete();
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
  return Number.isFinite(n) && n > 0 ? Math.min(900, Math.max(100, n)) : 400;
}

function textTracking(st, fontSize) {
  const primaryFamily =
    typeof st.fontFamily === 'string' && st.fontFamily.trim().length > 0
      ? st.fontFamily.split(',')[0].trim().replace(/^['"]|['"]$/g, '')
      : '';
  const usesSystemSF =
    !primaryFamily || primaryFamily === 'System' || SYSTEM_SF_FAMILIES.includes(primaryFamily);
  const opticalTracking = usesSystemSF
    ? APPLE_SYSTEM_TRACKING.find(([maxSize]) => fontSize <= maxSize)[1]
    : undefined;
  const explicitKern =
    typeof st.letterSpacing === 'number' &&
    Number.isFinite(st.letterSpacing) &&
    !(opticalTracking !== undefined && Math.abs(st.letterSpacing - opticalTracking) <= 0.12)
      ? st.letterSpacing
      : undefined;
  return { opticalTracking, explicitKern };
}

function layoutTextStyleExtras(st, fontSize) {
  const { opticalTracking, explicitKern } = textTracking(st, fontSize);
  const letterSpacing =
    opticalTracking === undefined && explicitKern === undefined
      ? undefined
      : (opticalTracking ?? 0) + (explicitKern ?? 0);
  return {
    letterSpacing,
    fontVariations: [
      { axis: 'wght', value: numericFontWeight(st.fontWeight) },
      { axis: 'opsz', value: fontSize },
    ],
  };
}
// </worker-text-style>

// <worker-system-glyphs>
// Text the registered fonts have no glyphs for: a copy of packages/core/src/system-glyphs.ts, which
// measures it. compositor-system-glyphs.test.ts compares the two.
const SYSTEM_FONT_STACK =
  'system-ui, -apple-system, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
const EMOJI = /\p{Emoji_Presentation}|\uFE0F|\u20E3/u;
const WRAPS_ANYWHERE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\u3000-\u303f\uff00-\uffef]/u;
const CLOSING = /^[\p{Pe}\p{Pf}\p{Po}\u30fc]$/u;
const OPENING = /^[\p{Ps}\p{Pi}]+$/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function splitSystemGlyphs(text, isCovered) {
  const pieces = [];
  for (const { segment } of graphemes.segment(text)) {
    const system = EMOJI.test(segment) || [...segment].some((char) => !isCovered(char.codePointAt(0)));
    const last = pieces.at(-1);
    const joins =
      last?.system === system &&
      (!system ||
        CLOSING.test(segment) ||
        OPENING.test(last.text) ||
        ![last.text, segment].some((part) => EMOJI.test(part) || WRAPS_ANYWHERE.test(part)));
    if (joins) last.text += segment;
    else pieces.push({ text: segment, system });
  }
  return pieces;
}

const systemGlyphCoverage = new WeakMap();

function layoutProbe(ck, provider, textStyle, text) {
  const builder = ck.ParagraphBuilder.MakeFromFontProvider(new ck.ParagraphStyle({ textStyle }), provider);
  builder.addText(text);
  const paragraph = builder.build();
  paragraph.layout(1e6);
  const missing = new Set(paragraph.unresolvedCodepoints());
  const { ascent, descent } = paragraph.getLineMetrics()[0];
  paragraph.delete();
  builder.delete();
  return { missing, ascent, descent };
}

function coveredCodePoints(ck, provider, families, text) {
  const byFamilies = systemGlyphCoverage.get(provider) ?? new Map();
  systemGlyphCoverage.set(provider, byFamilies);
  const key = families.join();
  const known = byFamilies.get(key) ?? new Map();
  byFamilies.set(key, known);
  const unknown = [...new Set(text)].filter((char) => !known.has(char.codePointAt(0)));
  if (unknown.length > 0) {
    const { missing } = layoutProbe(ck, provider, { fontFamilies: families, fontSize: 16 }, unknown.join(''));
    for (const char of unknown) known.set(char.codePointAt(0), !missing.has(char.codePointAt(0)));
  }
  return (codePoint) => known.get(codePoint) ?? true;
}

// `builder.addText` that leaves a placeholder for each piece a system font draws. `glyphs` holds its
// fontSize, fontWeight, letterSpacing, lineWidth and color, an [r, g, b, a] of 0 to 1.
function addTextWithSystemGlyphs(ck, provider, builder, text, textStyle, glyphs) {
  if (!/[^\u0000-\u024f]/.test(text)) {
    builder.addText(text);
    return [{ text, system: false }];
  }
  let pieces = splitSystemGlyphs(text, coveredCodePoints(ck, provider, textStyle.fontFamilies, text));
  if (!pieces.some((piece) => piece.system)) {
    builder.addText(text);
    return pieces;
  }
  const { ascent, descent } = layoutProbe(ck, provider, textStyle, 'x');
  const context = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d');
  const { fontSize, fontWeight, letterSpacing = 0, lineWidth = Infinity } = glyphs;
  const font = `${fontWeight} ${fontSize}px ${SYSTEM_FONT_STACK}`;
  if (context) context.font = font;
  const widthOf = (piece) => {
    const characters = [...graphemes.segment(piece)].length;
    return (context ? context.measureText(piece).width : characters * fontSize) + characters * letterSpacing;
  };
  pieces = pieces.flatMap((piece) =>
    piece.system && widthOf(piece.text) > lineWidth
      ? [...graphemes.segment(piece.text)].map(({ segment }) => ({ text: segment, system: true }))
      : [piece]
  );
  for (const piece of pieces) {
    if (!piece.system) {
      builder.addText(piece.text);
      continue;
    }
    const width = widthOf(piece.text);
    Object.assign(piece, { ascent, font, fontSize, letterSpacing, width, color: glyphs.color });
    builder.addPlaceholder(width, ascent + descent, ck.PlaceholderAlignment.Baseline, ck.TextBaseline.Alphabetic, ascent);
  }
  return pieces;
}

// An index into the text as an index into its paragraph, where a placeholder is one unit long.
function paragraphIndexFromText(pieces, index) {
  let inParagraph = 0;
  let inText = 0;
  for (const { text, system } of pieces) {
    if (index < inText + text.length) return inParagraph + (system ? 0 : index - inText);
    inText += text.length;
    inParagraph += system ? 1 : text.length;
  }
  return inParagraph;
}

const systemGlyphImages = new Map();
const SYSTEM_GLYPH_IMAGES_MAX = 1024;

function systemGlyphImage(ck, piece, scale) {
  const [r, g, b, a] = piece.color;
  const color = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
  const key = [piece.font, piece.letterSpacing, color, scale, piece.text].join('|');
  const known = systemGlyphImages.get(key);
  if (known) return known;
  // Room for what a glyph draws outside its advance and line.
  const pad = piece.fontSize / 2;
  const width = Math.ceil((piece.width + pad * 2) * scale);
  const height = Math.ceil((piece.fontSize * 2 + pad) * scale);
  const context = new OffscreenCanvas(width, height).getContext('2d');
  context.scale(scale, scale);
  context.font = piece.font;
  if (piece.letterSpacing) context.letterSpacing = `${piece.letterSpacing}px`;
  context.fillStyle = color;
  const baseline = piece.fontSize * 1.5;
  context.fillText(piece.text, pad, baseline);
  const info = { width, height, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB };
  const image = ck.MakeImage(info, context.getImageData(0, 0, width, height).data, width * 4);
  if (systemGlyphImages.size >= SYSTEM_GLYPH_IMAGES_MAX) {
    for (const { image: old } of systemGlyphImages.values()) old.delete();
    systemGlyphImages.clear();
  }
  const made = { image, pad, baseline, width, height };
  systemGlyphImages.set(key, made);
  return made;
}

// Draws the pieces a paragraph drawn at x, y left room for, on whole pixels so they stay sharp.
function drawSystemGlyphs(skCanvas, ck, paragraph, pieces, x, y) {
  const system = pieces.filter((piece) => piece.system);
  if (system.length === 0 || typeof OffscreenCanvas === 'undefined') return;
  const [scaleX, skewX, translateX, skewY, scaleY, translateY] = skCanvas.getTotalMatrix();
  const scale = Math.hypot(scaleX, skewY) || 1;
  const upright = skewX === 0 && skewY === 0 && scaleX > 0 && scaleY > 0;
  const snap = (at, by, offset) => (upright ? (Math.round(at * by + offset) - offset) / by : at);
  // A line cut short leaves out its last placeholders, so the rects are the first pieces'.
  paragraph.getRectsForPlaceholders().forEach((found, index) => {
    const rect = found.rect ?? found;
    const { image, pad, baseline, width, height } = systemGlyphImage(ck, system[index], scale);
    const left = snap(x + rect[0] - pad, scaleX, translateX);
    const top = snap(y + rect[1] + system[index].ascent - baseline, scaleY, translateY);
    skCanvas.drawImageRectOptions(
      image,
      ck.LTRBRect(0, 0, width, height),
      ck.LTRBRect(left, top, left + width / scale, top + height / scale),
      ck.FilterMode.Linear,
      ck.MipmapMode.None,
      null
    );
  });
}
// </worker-system-glyphs>

function skiaFontWeight(ck, weight) {
  if (weight == null) return ck.FontWeight.Normal;
  const w = typeof weight === 'string' ? weight.trim().toLowerCase() : weight;
  if (w === 'thin' || w === 100 || w === '100') return ck.FontWeight.Thin;
  if (w === 'extralight' || w === 'ultralight' || w === 200 || w === '200') return ck.FontWeight.ExtraLight;
  if (w === 'light' || w === 300 || w === '300') return ck.FontWeight.Light;
  if (w === 'normal' || w === 'regular' || w === 400 || w === '400') return ck.FontWeight.Normal;
  if (w === 'medium' || w === 500 || w === '500') return ck.FontWeight.Medium;
  if (w === 'semibold' || w === 'demibold' || w === 600 || w === '600') return ck.FontWeight.SemiBold;
  if (w === 'bold' || w === 700 || w === '700') return ck.FontWeight.Bold;
  if (w === 'extrabold' || w === 'ultrabold' || w === 'heavy' || w === 800 || w === '800') return ck.FontWeight.ExtraBold;
  if (w === 'black' || w === 900 || w === '900') return ck.FontWeight.Black;
  const num = Number(w);
  if (Number.isFinite(num)) {
    if (num <= 150) return ck.FontWeight.Thin;
    if (num <= 250) return ck.FontWeight.ExtraLight;
    if (num <= 350) return ck.FontWeight.Light;
    if (num <= 450) return ck.FontWeight.Normal;
    if (num <= 550) return ck.FontWeight.Medium;
    if (num <= 650) return ck.FontWeight.SemiBold;
    if (num <= 750) return ck.FontWeight.Bold;
    if (num <= 850) return ck.FontWeight.ExtraBold;
    return ck.FontWeight.Black;
  }
  return ck.FontWeight.Normal;
}

function skiaTextAlign(ck, align, isRtl = false) {
  switch (align) {
    case 'center':
      return ck.TextAlign.Center;
    case 'right':
      return ck.TextAlign.Right;
    case 'justify':
      return ck.TextAlign.Justify;
    case 'start':
      return ck.TextAlign.Start;
    case 'end':
      return ck.TextAlign.End;
    case 'left':
      return ck.TextAlign.Left;
    default:
      return isRtl ? ck.TextAlign.Start : ck.TextAlign.Left;
  }
}

/**
 * Software 3D descriptor rasterizer for the browser Web Worker (`SceneKit`/`RealityKit`/`Metal`).
 * Projects cubes/spheres/planes with perspective + Blinn-Phong shading into RGBA8 pixels.
 */
function rasterize3DDescriptorWorker(desc, width, height) {
  const w = Math.max(1, Math.min(1024, Math.round(width)));
  const h = Math.max(1, Math.min(1024, Math.round(height)));
  const rgba = new Uint8Array(w * h * 4);
  const depth = new Float32Array(w * h);
  depth.fill(Infinity);
  const bg = Array.isArray(desc.backgroundColor) ? desc.backgroundColor : [0.07, 0.08, 0.12, 1];
  const br = Math.round(Math.max(0, Math.min(1, bg[0] ?? 0.07)) * 255);
  const bgc = Math.round(Math.max(0, Math.min(1, bg[1] ?? 0.08)) * 255);
  const bb = Math.round(Math.max(0, Math.min(1, bg[2] ?? 0.12)) * 255);
  const ba = Math.round(Math.max(0, Math.min(1, bg[3] ?? 1)) * 255);
  for (let i = 0; i < w * h * 4; i += 4) {
    rgba[i] = br;
    rgba[i + 1] = bgc;
    rgba[i + 2] = bb;
    rgba[i + 3] = ba;
  }
  const nodes = Array.isArray(desc.nodes) ? desc.nodes : Array.isArray(desc.entities) ? desc.entities : [];
  const cam = desc.camera || {};
  const eye = Array.isArray(cam.eye) && cam.eye.length >= 3 ? cam.eye : [0, 1.5, 4.0];
  const rawFovDeg = typeof cam.fovDeg === 'number' && Number.isFinite(cam.fovDeg) ? cam.fovDeg : 45;
  const fovDeg = Math.max(10, Math.min(150, rawFovDeg));
  const focal = (0.5 * h) / Math.tan(((fovDeg * Math.PI) / 180) * 0.5);
  const lx = 0.5, ly = 0.75, lz = 0.43;

  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue;
    const pos = Array.isArray(n.position) && n.position.length >= 3 ? n.position : [0, 0, 0];
    const sz = typeof n.size === 'number' && n.size > 0 ? n.size : 1.0;
    const mat = n.material || {};
    const mr = typeof mat.r === 'number' ? mat.r : 0.85;
    const mg = typeof mat.g === 'number' ? mat.g : 0.45;
    const mb = typeof mat.b === 'number' ? mat.b : 0.25;
    const dz = Math.max(0.25, eye[2] - pos[2]);
    const sx = w * 0.5 + ((pos[0] - eye[0]) / dz) * focal;
    const sy = h * 0.5 - ((pos[1] - eye[1]) / dz) * focal;
    const rad = Math.max(4, (sz * 0.5 / dz) * focal);
    const x0 = Math.max(0, Math.floor(sx - rad));
    const x1 = Math.min(w - 1, Math.ceil(sx + rad));
    const y0 = Math.max(0, Math.floor(sy - rad));
    const y1 = Math.min(h - 1, Math.ceil(sy + rad));
    const isSphere = n.kind === 'sphere';
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const u = (px - sx) / rad;
        const v = (sy - py) / rad;
        if (isSphere && u * u + v * v > 1) continue;
        const nz = isSphere ? Math.sqrt(Math.max(0, 1 - u * u - v * v)) : 0.85;
        const nx = isSphere ? u : u * 0.35;
        const ny = isSphere ? v : v * 0.35;
        const nl = Math.max(0, nx * lx + ny * ly + nz * lz);
        const shade = 0.25 + 0.75 * nl;
        const z = dz - nz * sz * 0.5;
        const idx = py * w + px;
        if (z < depth[idx]) {
          depth[idx] = z;
          const p = idx * 4;
          rgba[p] = Math.min(255, Math.round(mr * shade * 255));
          rgba[p + 1] = Math.min(255, Math.round(mg * shade * 255));
          rgba[p + 2] = Math.min(255, Math.round(mb * shade * 255));
          rgba[p + 3] = 255;
        }
      }
    }
  }
  return { width: w, height: h, rgba };
}

// iOS continuous corners as they reach the screen, mirrored from packages/core/src/skia-renderer.ts
// (continuousRoundedRectCommands); see the on-screen measurement and its source there.
const CONTINUOUS_CORNER_EDGE = Math.fround(1.528665);
const CONTINUOUS_CORNER_FULL_LEAD = [Math.fround(1.08849), Math.fround(0.868407)];
const CONTINUOUS_CORNER_SHORT_LEAD = [Math.fround(0.96), Math.fround(0.82)];
const CONTINUOUS_CORNER_MIDDLE = [Math.fround(0.631494), Math.fround(0.0749114), Math.fround(0.372824), Math.fround(0.16906)];

function makeContinuousRoundedRectPath(ck, x, y, w, h, radius, maskedCorners = 15) {
  const r = Math.min(radius, w / 2, h / 2);
  const [ax, ay, bx, by] = CONTINUOUS_CORNER_MIDDLE;
  // Bitmask matches CACornerMask: 1=TL, 2=TR, 4=BL, 8=BR
  const corners = [
    [x + w, y + h, 0, 1, -1, 0, h, w, 8],
    [x, y + h, -1, 0, 0, -1, w, h, 4],
    [x, y, 0, -1, 1, 0, h, w, 1],
    [x + w, y, 1, 0, 0, 1, w, h, 2],
  ];
  const lead = (side) => {
    const e = Math.min(CONTINUOUS_CORNER_EDGE * r, side / 2) / r;
    const t = (e - 1) / (CONTINUOUS_CORNER_EDGE - 1);
    return [
      e,
      CONTINUOUS_CORNER_SHORT_LEAD[0] + t * (CONTINUOUS_CORNER_FULL_LEAD[0] - CONTINUOUS_CORNER_SHORT_LEAD[0]),
      CONTINUOUS_CORNER_SHORT_LEAD[1] + t * (CONTINUOUS_CORNER_FULL_LEAD[1] - CONTINUOUS_CORNER_SHORT_LEAD[1]),
    ];
  };
  const at = (c, a, b) => [c[0] - a * r * c[2] + b * r * c[4], c[1] - a * r * c[3] + b * r * c[5]];
  const cmds = [['M', x + w, y + h / 2]];
  for (const c of corners) {
    if ((maskedCorners & c[8]) === 0) {
      cmds.push(['L', c[0], c[1]]);
      continue;
    }
    const [ei, c1i, c2i] = lead(c[6]);
    const [eo, c1o, c2o] = lead(c[7]);
    cmds.push(['L', ...at(c, ei, 0)]);
    cmds.push(['C', ...at(c, c1i, 0), ...at(c, c2i, 0), ...at(c, ax, ay)]);
    cmds.push(['C', ...at(c, bx, by), ...at(c, by, bx), ...at(c, ay, ax)]);
    cmds.push(['C', ...at(c, 0, c2o), ...at(c, 0, c1o), ...at(c, 0, eo)]);
  }
  cmds.push(['Z']);
  return ck.Path.MakeFromSVGString(cmds.map((cmd) => cmd.join(' ')).join(' '));
}

function makeCircularRRect(ck, x, y, w, h, r, maskedCorners = 15) {
  const mask = maskedCorners & 15;
  if (mask === 15) {
    return ck.RRectXY(ck.LTRBRect(x, y, x + w, y + h), r, r);
  }
  const tl = mask & 1 ? r : 0;
  const tr = mask & 2 ? r : 0;
  const bl = mask & 4 ? r : 0;
  const br = mask & 8 ? r : 0;
  return new Float32Array([x, y, x + w, y + h, tl, tl, tr, tr, br, br, bl, bl]);
}

function shouldUseContinuousCorner(radius, cornerCurve) {
  if (radius <= 0) return false;
  if (cornerCurve !== undefined) return cornerCurve === 'continuous';
  return radius >= 6;
}

function skiaDrawRRectOrRect(ck, skCanvas, x, y, w, h, radius, paint, cornerCurve, maskedCorners = 15) {
  const rect = ck.LTRBRect(x, y, x + w, y + h);
  const mask = maskedCorners & 15;
  if (radius > 0 && mask !== 0) {
    if (shouldUseContinuousCorner(radius, cornerCurve)) {
      const path = makeContinuousRoundedRectPath(ck, x, y, w, h, radius, mask);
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
    skCanvas.drawRRect(makeCircularRRect(ck, x, y, w, h, r, mask), paint);
  } else {
    skCanvas.drawRect(rect, paint);
  }
}

function skiaClipRRectOrRect(ck, skCanvas, x, y, w, h, radius, cornerCurve, maskedCorners = 15, clipOp = null) {
  const op = clipOp ?? ck.ClipOp.Intersect;
  const rect = ck.LTRBRect(x, y, x + w, y + h);
  const mask = maskedCorners & 15;
  if (radius > 0 && mask !== 0) {
    if (shouldUseContinuousCorner(radius, cornerCurve)) {
      const path = makeContinuousRoundedRectPath(ck, x, y, w, h, radius, mask);
      if (path) {
        try {
          skCanvas.clipPath(path, op, true);
          return;
        } finally {
          path.delete();
        }
      }
    }
    const r = Math.min(radius, w / 2, h / 2);
    skCanvas.clipRRect(makeCircularRRect(ck, x, y, w, h, r, mask), op, true);
  } else {
    skCanvas.clipRect(rect, op, true);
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

// <backdrop-materials> Generated from packages/core/src/backdrop-materials.ts, which has the sources of the numbers.
const SMALL_GLASS = 60;
const LARGE_GLASS = 118;
const NONE = [0, 0];
const LIGHT_CONTACT = [0.9, 0.59];
const DARK_CONTACT = [0.6, 0];
const LIGHT_RIM = { light: [57, 40, 10], white: 0.34, shade: 0.32, shadow: 0.11, contact: LIGHT_CONTACT };
const DARK_RIM = { light: [62, 39, 24], white: 0.34, shade: 0, shadow: 0.17, contact: DARK_CONTACT };
const SMALL_LIGHT_GLASS = [133, 141, 149, 157, 164, 172, 180, 188, 195, 202, 210, 217, 225, 232, 239, 246, 253];
const LARGE_DARK_GLASS = {
  tone: [32, 45, 58, 70, 82, 92, 102, 109, 116, 121, 125, 127, 129, 129, 128, 125, 122],
  sharp: [0, 0.22]
};
const ROWS = [
  {
    match: [235, 0.38],
    specular: false,
    inBounds: true,
    chroma: 0.55,
    sharp: NONE,
    tone: [88, 99, 109, 120, 130, 140, 150, 160, 170, 180, 190, 199, 209, 218, 227, 236, 245]
  },
  {
    match: [243, 0.61],
    specular: false,
    inBounds: true,
    chroma: 0.54,
    sharp: NONE,
    tone: [142, 151, 159, 167, 175, 182, 189, 195, 201, 206, 212, 218, 223, 228, 234, 239, 245]
  },
  {
    match: [248, 0.79],
    specular: false,
    inBounds: true,
    chroma: 0.37,
    sharp: NONE,
    tone: [197, 199, 201, 204, 208, 212, 216, 220, 224, 228, 231, 235, 238, 241, 243, 244, 245]
  },
  {
    match: [247, 0.94],
    specular: false,
    inBounds: true,
    chroma: 0.18,
    sharp: NONE,
    tone: [233, 234, 234, 235, 236, 238, 239, 241, 242, 243, 244, 245, 246, 246, 246, 246, 245]
  },
  {
    match: [255, 0.8],
    specular: false,
    inBounds: true,
    chroma: 0.27,
    sharp: NONE,
    tone: [178, 186, 194, 202, 210, 218, 226, 233, 239, 245, 249, 253, 255, 255, 254, 251, 247]
  },
  {
    match: [66, 0.43],
    specular: false,
    inBounds: true,
    chroma: 0.55,
    sharp: NONE,
    tone: [31, 39, 47, 55, 64, 73, 82, 91, 100, 109, 118, 128, 137, 147, 157, 167, 177]
  },
  {
    match: [48, 0.64],
    specular: false,
    inBounds: true,
    chroma: 0.54,
    sharp: NONE,
    tone: [31, 37, 43, 49, 55, 60, 65, 70, 76, 81, 86, 92, 98, 104, 110, 117, 125]
  },
  {
    match: [47, 0.82],
    specular: false,
    inBounds: true,
    chroma: 0.38,
    sharp: NONE,
    tone: [31, 38, 44, 49, 53, 56, 59, 62, 64, 66, 68, 69, 71, 74, 76, 79, 83]
  },
  {
    match: [37, 0.98],
    specular: false,
    inBounds: true,
    chroma: 0.18,
    sharp: NONE,
    tone: [31, 34, 36, 38, 39, 40, 41, 42, 42, 42, 42, 41, 41, 40, 39, 38, 37]
  },
  {
    match: [49, 0.78],
    specular: false,
    inBounds: true,
    chroma: 0.5,
    sharp: NONE,
    tone: [18, 31, 42, 51, 59, 64, 69, 72, 74, 76, 77, 78, 79, 80, 81, 84, 87]
  },
  {
    match: [0, 0.07],
    specular: false,
    inBounds: true,
    chroma: 1.1,
    sharp: NONE,
    tone: [0, 0, 0, 1, 19, 37, 55, 73, 91, 109, 128, 146, 164, 182, 200, 218, 237]
  },
  {
    match: [0, 0.26],
    specular: false,
    inBounds: true,
    chroma: 1.1,
    sharp: NONE,
    tone: [0, 0, 10, 24, 38, 52, 66, 80, 94, 108, 122, 136, 150, 164, 178, 192, 206]
  },
  {
    match: [254, 0.53],
    specular: true,
    inBounds: false,
    rim: LIGHT_RIM,
    chroma: 0.95,
    sharp: [0.56, 0.06],
    tone: SMALL_LIGHT_GLASS,
    large: {
      tone: [135, 144, 152, 161, 169, 178, 186, 194, 202, 209, 216, 223, 230, 237, 243, 249, 254],
      sharp: [0.34, 0.08]
    }
  },
  {
    match: [255, 0.52],
    specular: true,
    inBounds: false,
    rim: { ...LIGHT_RIM, white: 0 },
    chroma: 0.95,
    sharp: [0.56, 0.06],
    tone: SMALL_LIGHT_GLASS
  },
  {
    match: [119, 0.4],
    specular: true,
    inBounds: false,
    rim: DARK_RIM,
    chroma: 1.13,
    sharp: [0.1, 0.46],
    tone: [32, 47, 62, 76, 89, 102, 113, 124, 134, 143, 151, 159, 166, 172, 177, 181, 185],
    large: LARGE_DARK_GLASS
  },
  {
    match: [255, 0.2],
    specular: true,
    inBounds: false,
    rim: { light: [85, 153, 0], white: 1, shade: 0, shadow: 0, contact: DARK_CONTACT },
    chroma: 1.06,
    sharp: NONE,
    tone: [32, 47, 62, 78, 93, 108, 124, 139, 154, 168, 184, 199, 214, 230, 245, 255, 255]
  }
];
const TINTED = [
  { alpha: 0.9, a: 0.932, b: 0.053, c: 0.088, d: -0.091, rim: { light: [98, 98, 0], white: 0.14, shade: 0.32, shadow: 0.11, contact: LIGHT_CONTACT }, sharp: [0.56, 0.06] },
  { alpha: 0.95, a: 0.991, b: -0.167, c: 0.152, d: 0.005, rim: { light: [82, 82, 0], white: 0.14, shade: 0, shadow: 0.17, contact: DARK_CONTACT }, sharp: [0.1, 0.46] }
];
const NO_TONE = new Array(17).fill(0);
const same = (alpha, other) => Math.abs(alpha - other) < 0.004;
function backdropMaterialFor(tint, specular, width, height) {
  const color = [tint[0], tint[1], tint[2]];
  if (specular && Math.max(...color) - Math.min(...color) > 0.15) {
    const law = TINTED.find((candidate) => same(tint[3], candidate.alpha));
    if (!law)
      return null;
    const { a, b, c, d, sharp, rim } = law;
    return { tone: NO_TONE, chroma: 0, sharp, inBounds: false, rim, tint: { base: color.map((t) => t * a + d), byLuma: color.map((t) => t * b + c) } };
  }
  const row = ROWS.find(({ match, ...candidate }) => candidate.specular === specular && same(tint[3], match[1]) && color.every((channel) => Math.abs(channel * 255 - match[0]) < 0.6));
  if (!row?.large)
    return row ?? null;
  const { tone, sharp, large, chroma, inBounds, rim } = row;
  const share = Math.min(1, Math.max(0, (Math.min(width, height) - SMALL_GLASS) / (LARGE_GLASS - SMALL_GLASS)));
  const between = (small, big) => small + (big - small) * share;
  return {
    chroma,
    inBounds,
    rim,
    tone: tone.map((value, i) => between(value, large.tone[i])),
    sharp: [between(sharp[0], large.sharp[0]), between(sharp[1], large.sharp[1])]
  };
}
const BACKDROP_BOUNDS_SHADER = `
uniform float2 size;
half4 main(float2 at) {
  return half4(at.x >= 0 && at.y >= 0 && at.x <= size.x && at.y <= size.y ? 1 : 0);
}`;
const BACKDROP_MATERIAL_BLENDER = `
uniform float tone[17];
uniform float chroma;
uniform float2 sharp;
uniform float3 base;
uniform float3 byLuma;
float3 shown(float3 ground) {
  float luma = dot(ground, float3(0.2126, 0.7152, 0.0722));
  float value = tone[0];
  for (int i = 0; i < 16; i++) {
    value += (tone[i + 1] - tone[i]) * clamp(luma * 16 - float(i), 0, 1);
  }
  return clamp(value + chroma * (ground - luma) + base + byLuma * luma, 0, 1);
}
half4 main(half4 src, half4 dst) {
  if (src.a <= 0) return dst;
  float3 blurred = shown(float3(src.rgb / src.a));
  float3 step = dst.a > 0 ? shown(float3(dst.rgb / dst.a)) - blurred : float3(0);
  return half4(half3(blurred + max(step, 0) * sharp.x + min(step, 0) * sharp.y), 1);
}`;
const ZEROS = [0, 0, 0];
const backdropMaterialUniforms = ({ tone, chroma, sharp, tint }) => [
  ...tone.map((value) => value / 255),
  chroma,
  ...sharp,
  ...tint?.base ?? ZEROS,
  ...tint?.byLuma ?? ZEROS
];
const GLASS_SHADOW = { sigma: 16, offsetY: 8 };
const SHADOW_NONE = 62;
const SHADOW_FULL = 156;
const glassShadowOpacity = (rim, width, height) => rim.shadow * Math.min(1, Math.max(0, (Math.min(width, height) - SHADOW_NONE) / (SHADOW_FULL - SHADOW_NONE)));
const GLASS_RIM_POINTS = 18;
const GLASS_RIM_SHADER = `
uniform float2 size;
uniform float shade;
uniform float2 square;
uniform float2 corner[${GLASS_RIM_POINTS}];
half4 main(float2 at) {
  float2 inset = size * 0.5 - abs(at - size * 0.5);
  float inside = 1e6;
  float2 facing = float2(0, 1);
  float cut = at.y < size.y * 0.5 ? square.x : square.y;
  if (cut > 0) {
    inside = min(inset.x, inset.y);
    facing = inset.x < inset.y ? float2(1, 0) : float2(0, 1);
  } else for (int i = 0; i < ${GLASS_RIM_POINTS - 1}; i++) {
    float2 edge = corner[i + 1] - corner[i];
    float2 from = inset - corner[i];
    float2 away = from - edge * clamp(dot(from, edge) / dot(edge, edge), 0, 1);
    float distance = length(away);
    if (distance < abs(inside)) {
      inside = from.y * edge.x - from.x * edge.y < 0 ? -distance : distance;
      facing = abs(normalize(float2(-edge.y, edge.x)));
    }
  }
  // The contact line is darkest a sixth of a point outside, and the light ends where it begins. Both fade over a pixel.
  float covered = clamp(inside * 3 + 0.5, 0, 1);
  float dark = min(1 - covered, clamp(1.25 + inside * 1.5, 0, 1)) * mix(shade, 1, facing.x);
  float depth = max(inside, 0);
  float light = 0.82 * max(0, 1 - depth / 1.15) + 0.33 * exp(-0.468 * depth);
  // Measured around a corner: half of the light is left a few degrees from the straight edge, an eighth on the side.
  light *= 0.13 + 0.4 * sqrt(facing.y) + 0.47 * max(0, 1 - facing.x / 0.052);
  // The top of a sheet, whose corners are cut by the view around it, has about half the light in the outermost third.
  light *= 1 - 0.45 * cut * clamp(1.5 - depth * 3, 0, 1);
  return half4(light * covered, dark, 0, 1);
}`;
const GLASS_RIM_BLENDER = `
uniform float3 light;
uniform float white;
uniform float2 contact;
uniform float tinted;
half4 main(half4 src, half4 dst) {
  if (dst.a <= 0) return dst;
  float3 glass = float3(dst.rgb / dst.a);
  float luma = dot(glass, float3(0.2126, 0.7152, 0.0722));
  float whole = max(mix(luma, max(max(glass.r, glass.g), glass.b), tinted), 0.001);
  float3 level = mix(float3(luma), glass, white);
  float3 strength = mix(float3(light.x), float3(light.y), min(level / 0.6, 1));
  strength = mix(strength, float3(light.z), max((level - 0.6) / 0.4, 0));
  float3 lit = glass + float(src.r) * strength * mix(glass / whole, float3(1), white);
  float shade = float(src.g) * (contact.x - contact.y * luma);
  lit = lit * (1 - shade) + (glass - luma) * shade * 0.5;
  return half4(half3(clamp(lit, 0, 1)) * dst.a, dst.a);
}`;
let materialEffects;
function backdropMaterialEffects(ck) {
  if (materialEffects === undefined) {
    const make = ck.rt_effect ? ck.RuntimeEffect : null;
    const bounds = make?.Make(BACKDROP_BOUNDS_SHADER);
    const blender = make?.MakeForBlender(BACKDROP_MATERIAL_BLENDER);
    const rim = make?.Make(GLASS_RIM_SHADER);
    const rimBlender = make?.MakeForBlender(GLASS_RIM_BLENDER);
    materialEffects = bounds && blender && rim && rimBlender ? { bounds, blender, rim, rimBlender } : null;
  }
  return materialEffects;
}
function glassCornerOutline({ w, h, radius, corners }) {
  const far = Math.max(w, h) + 2;
  const steps = GLASS_RIM_POINTS - 3;
  const points = [0, far];
  const add = (x, y) => points.push(w - x, h - y);
  if (corners) {
    const cmds = corners.toCmds();
    let [x, y] = [cmds[4], cmds[5]];
    add(x, y);
    for (let at = 6;at < 6 + 3 * 7; at += 7) {
      const [ax, ay, bx, by, ex, ey] = cmds.slice(at + 1, at + 7);
      for (let i = 3;i <= steps; i += 3) {
        const t = i / steps;
        const [p, q, r, s] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
        add(p * x + q * ax + r * bx + s * ex, p * y + q * ay + r * by + s * ey);
      }
      [x, y] = [ex, ey];
    }
  } else {
    for (let i = 0;i <= steps; i++) {
      const angle = i / steps * Math.PI / 2;
      add(w - radius * (1 - Math.cos(angle)), h - radius * (1 - Math.sin(angle)));
    }
  }
  points.push(far, 0);
  return points;
}
function drawShadow(ck, canvas, { w, h, radius, corners }, paint) {
  const path = corners ?? new ck.PathBuilder().addRRect(ck.RRectXY(ck.LTRBRect(0, 0, w, h), radius, radius)).detachAndDelete();
  const reach = 3 * GLASS_SHADOW.sigma;
  const blurred = keptShadow(ck, [w, h, radius, corners !== null].join(), Math.ceil(w) + 2 * reach, Math.ceil(h) + 2 * reach, (to) => {
    const blur = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, GLASS_SHADOW.sigma, true);
    const black = new ck.Paint;
    black.setAntiAlias(true);
    black.setMaskFilter(blur);
    to.translate(reach, reach);
    to.drawPath(path, black);
    black.delete();
    blur.delete();
  });
  canvas.save();
  canvas.clipPath(path, ck.ClipOp.Difference, true);
  if (blurred)
    canvas.drawImageOptions(blurred, -reach, GLASS_SHADOW.offsetY - reach, ck.FilterMode.Linear, ck.MipmapMode.None, paint);
  canvas.restore();
  if (path !== corners)
    path.delete();
}
const shadowImages = new Map;
const SHADOWS_KEPT = 24;
function keptShadow(ck, key, width, height, draw) {
  let image = shadowImages.get(key);
  if (!image) {
    const surface = ck.MakeSurface(width, height);
    if (!surface)
      return null;
    draw(surface.getCanvas());
    image = surface.makeImageSnapshot();
    surface.delete();
    const oldest = shadowImages.keys().next().value;
    if (shadowImages.size >= SHADOWS_KEPT && oldest !== undefined) {
      shadowImages.get(oldest).delete();
      shadowImages.delete(oldest);
    }
  }
  shadowImages.delete(key);
  shadowImages.set(key, image);
  return image;
}
function shadowOnBitmap(ck, { device, scale }, shape) {
  const [x, y] = [device.left - Math.floor(device.left), device.top - Math.floor(device.top)];
  const reach = Math.ceil((3 * GLASS_SHADOW.sigma + GLASS_SHADOW.offsetY) * scale);
  const key = ["bitmap", scale, x, y, shape.w, shape.h, shape.radius, shape.corners !== null].join();
  const image = keptShadow(ck, key, Math.ceil(shape.w * scale) + 1 + 2 * reach, Math.ceil(shape.h * scale) + 1 + 2 * reach, (canvas) => {
    canvas.translate(x + reach, y + reach);
    canvas.scale(scale, scale);
    const black = new ck.Paint;
    drawShadow(ck, canvas, shape, black);
    black.delete();
  });
  return image && { image, reach };
}
const RIM_REACH = 14;
const overlap = (a, b) => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom)
});
function bitmapUnder(canvas, { w, h, sigma, bitmapSize }) {
  if (!bitmapSize)
    return null;
  const [scale, skewX, x, skewY, scaleY, y] = canvas.getTotalMatrix();
  if (skewX || skewY || !(scale > 0) || Math.abs(scale - scaleY) > 0.0001 || sigma * scale < CELLS_PER_BLUR)
    return null;
  const device = { left: x, top: y, right: x + w * scale, bottom: y + h * scale };
  const whole = { left: 0, top: 0, right: bitmapSize.width, bottom: bitmapSize.height };
  const out = overlap({ left: Math.floor(device.left), top: Math.floor(device.top), right: Math.ceil(device.right), bottom: Math.ceil(device.bottom) }, whole);
  return out.right > out.left && out.bottom > out.top ? { canvas, scale, device, out, whole } : null;
}
const pixelInfo = (ck, { left, top, right, bottom }) => ({
  width: right - left,
  height: bottom - top,
  colorType: ck.ColorType.RGBA_8888,
  alphaType: ck.AlphaType.Premul,
  colorSpace: ck.ColorSpace.SRGB
});
function readPixels(ck, canvas, rect) {
  const pixels = canvas.readPixels(rect.left, rect.top, pixelInfo(ck, rect));
  if (!(pixels instanceof Uint8Array))
    throw new Error("a bitmap canvas could not be read");
  return pixels;
}
function drawPixels(canvas, { scale, device }, image, at, clip) {
  canvas.save();
  clip?.();
  canvas.scale(1 / scale, 1 / scale);
  canvas.drawImage(image, at.left - device.left, at.top - device.top);
  canvas.restore();
}
const CELLS_PER_BLUR = 8;
const TONE_STEPS = 2048;
function showLine(pixels, to, ground, at, line, firsts, parts, tone, { chroma, sharp, tint }) {
  const [baseR, baseG, baseB] = tint?.base ?? ZEROS;
  const [lumaR, lumaG, lumaB] = tint?.byLuma ?? ZEROS;
  const [lighter, darker] = sharp;
  const hasSharp = lighter > 0 || darker > 0;
  const unit = (value) => value < 0 ? 0 : value > 1 ? 1 : value;
  const wide = firsts.length;
  for (let x = 0;x < wide; x++, to += 4, at += 4) {
    const i = firsts[x];
    const along = parts[x];
    let r = line[i] + (line[i + 4] - line[i]) * along;
    let g = line[i + 1] + (line[i + 5] - line[i + 1]) * along;
    let b = line[i + 2] + (line[i + 6] - line[i + 2]) * along;
    let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let value = tone[unit(luma) * TONE_STEPS + 0.5 | 0] - chroma * luma;
    r = unit(value + chroma * r + baseR + lumaR * luma);
    g = unit(value + chroma * g + baseG + lumaG * luma);
    b = unit(value + chroma * b + baseB + lumaB * luma);
    if (hasSharp) {
      const groundR = ground[at] / 255;
      const groundG = ground[at + 1] / 255;
      const groundB = ground[at + 2] / 255;
      luma = 0.2126 * groundR + 0.7152 * groundG + 0.0722 * groundB;
      value = tone[unit(luma) * TONE_STEPS + 0.5 | 0] - chroma * luma;
      const stepR = unit(value + chroma * groundR + baseR + lumaR * luma) - r;
      const stepG = unit(value + chroma * groundG + baseG + lumaG * luma) - g;
      const stepB = unit(value + chroma * groundB + baseB + lumaB * luma) - b;
      r += stepR * (stepR > 0 ? lighter : darker);
      g += stepG * (stepG > 0 ? lighter : darker);
      b += stepB * (stepB > 0 ? lighter : darker);
    }
    pixels[to] = r * 255 + 0.5;
    pixels[to + 1] = g * 255 + 0.5;
    pixels[to + 2] = b * 255 + 0.5;
    pixels[to + 3] = 255;
  }
}
function materialImage(ck, bitmap, material, blur) {
  const { out, whole, device } = bitmap;
  const sigma = blur * bitmap.scale;
  const cell = Math.floor(sigma / CELLS_PER_BLUR);
  const reach = Math.ceil(3 * sigma);
  let source = { left: Math.round(device.left), top: Math.round(device.top), right: Math.round(device.right), bottom: Math.round(device.bottom) };
  if (material.inBounds)
    source = overlap(source, whole);
  else
    source = { left: source.left - reach, top: source.top - reach, right: source.right + reach, bottom: source.bottom + reach };
  const seen = overlap({ left: Math.min(source.left, out.left), top: Math.min(source.top, out.top), right: Math.max(source.right, out.right), bottom: Math.max(source.bottom, out.bottom) }, whole);
  const ground = readPixels(ck, bitmap.canvas, seen);
  const stride = (seen.right - seen.left) * 4;
  const index = (x, y) => (y - seen.top) * stride + (x - seen.left) * 4;
  const margin = Math.floor(reach / cell) + 1;
  const [originX, originY] = [source.left - margin * cell, source.top - margin * cell];
  const cols = Math.ceil((source.right - source.left) / cell) + 2 * margin;
  const rows = Math.ceil((source.bottom - source.top) / cell) + 2 * margin;
  const cells = new Float32Array(cols * rows * 4);
  for (let row = margin;row < rows - margin; row++) {
    const top = originY + row * cell;
    const cellH = Math.min(cell, source.bottom - top);
    const y0 = Math.min(Math.max(top, 0), whole.bottom - 1);
    const y1 = Math.min(Math.max(top + cellH, y0 + 1), whole.bottom);
    for (let col = margin;col < cols - margin; col++) {
      const left = originX + col * cell;
      const cellW = Math.min(cell, source.right - left);
      const x0 = Math.min(Math.max(left, 0), whole.right - 1);
      const x1 = Math.min(Math.max(left + cellW, x0 + 1), whole.right);
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = y0;y < y1; y++) {
        const end = index(x1, y);
        for (let i = index(x0, y);i < end; i += 4) {
          r += ground[i];
          g += ground[i + 1];
          b += ground[i + 2];
        }
      }
      const covered = cellW * cellH / (cell * cell);
      const share = covered / (255 * (x1 - x0) * (y1 - y0));
      cells.set([r * share, g * share, b * share, covered], (row * cols + col) * 4);
    }
  }
  const width = Math.floor(sigma * 3 * Math.sqrt(2 * Math.PI) / 4 + 0.5) / cell;
  const half = Math.sqrt(width * width - 1) / 2;
  const average = (lines, length, lineStep, step) => {
    const sums = new Float64Array((length + 1) * 4);
    for (let line = 0;line < lines; line++) {
      for (let pass = 0;pass < 3; pass++) {
        for (let at = 0;at < length * 4; at++)
          sums[at + 4] = sums[at] + cells[line * lineStep + (at >> 2) * step + (at & 3)];
        for (let at = 0;at < length; at++) {
          const a = Math.min(Math.max(at + 0.5 - half, 0), length);
          const b = Math.min(Math.max(at + 0.5 + half, 0), length);
          const low = Math.min(Math.floor(a), length - 1);
          const high = Math.min(Math.floor(b), length - 1);
          for (let i = 0;i < 4; i++) {
            const from = low * 4 + i;
            const to = high * 4 + i;
            const sum = sums[to] + (sums[to + 4] - sums[to]) * (b - high) - sums[from] - (sums[from + 4] - sums[from]) * (a - low);
            cells[line * lineStep + at * step + i] = sum / (2 * half);
          }
        }
      }
    }
  };
  average(rows, cols, cols * 4, 4);
  average(cols, rows, 4, cols * 4);
  for (let i = 0;i < cells.length; i += 4) {
    const share = cells[i + 3] > 0.0001 ? 1 / cells[i + 3] : 0;
    for (let c = 0;c < 3; c++)
      cells[i + c] *= share;
  }
  const tone = Float32Array.from({ length: TONE_STEPS + 1 }, (_, i) => {
    const at = i * 16 / TONE_STEPS;
    const from = Math.min(Math.floor(at), 15);
    return (material.tone[from] + (material.tone[from + 1] - material.tone[from]) * (at - from)) / 255;
  });
  const place = (at, origin, count) => {
    const f = Math.min(Math.max((at - origin + 0.5) / cell - 0.5, 0), count - 1);
    const low = Math.min(Math.floor(f), count - 2);
    return [low, f - low];
  };
  const wide = out.right - out.left;
  const firsts = new Int32Array(wide);
  const parts = new Float32Array(wide);
  for (let i = 0;i < wide; i++) {
    const [first, part] = place(out.left + i, originX, cols);
    firsts[i] = first * 4;
    parts[i] = part;
  }
  const pixels = new Uint8Array(wide * (out.bottom - out.top) * 4);
  const line = new Float32Array(cols * 4);
  for (let y = out.top;y < out.bottom; y++) {
    const [row, down] = place(y, originY, rows);
    for (let i = 0;i < line.length; i++) {
      const above = cells[row * line.length + i];
      line[i] = above + (cells[(row + 1) * line.length + i] - above) * down;
    }
    showLine(pixels, (y - out.top) * wide * 4, ground, index(out.left, y), line, firsts, parts, tone, material);
  }
  return imageOf(ck, pixels, out);
}
function imageOf(ck, pixels, rect) {
  const image = ck.MakeImage(pixelInfo(ck, rect), pixels, (rect.right - rect.left) * 4);
  if (!image)
    throw new Error("no image for the pixels of a material");
  return image;
}
function rimStrips({ device, scale, whole }, { radius }) {
  const all = { left: Math.floor(device.left - scale), top: Math.floor(device.top - scale), right: Math.ceil(device.right + scale), bottom: Math.ceil(device.bottom + scale) };
  const corner = Math.min(Math.ceil((RIM_REACH + 1 + 1.528665 * radius) * scale), Math.ceil((all.bottom - all.top) / 2));
  const side = Math.min(Math.ceil((RIM_REACH + 1) * scale), Math.ceil((all.right - all.left) / 2));
  const [low, high] = [all.top + corner, Math.max(all.bottom - corner, all.top + corner)];
  return [
    { ...all, bottom: low },
    { ...all, top: high },
    { ...all, top: low, bottom: high, right: all.left + side },
    { ...all, top: low, bottom: high, left: all.right - side }
  ].map((strip) => overlap(strip, whole)).filter((strip) => strip.right > strip.left && strip.bottom > strip.top);
}
const RIM_SHARE = 0.85;
const rimShares = new Map;
const RIM_STRIPS_KEPT = 48;
function rimSharesOf(ck, { device, scale }, edge, outline, strip) {
  const [x, y, width, height] = [device.left - strip.left, device.top - strip.top, strip.right - strip.left, strip.bottom - strip.top];
  const key = [scale, x, y, width, height, ...outline].join();
  let shares = rimShares.get(key);
  if (!shares) {
    const surface = ck.MakeSurface(width, height);
    if (!surface)
      return null;
    const canvas = surface.getCanvas();
    canvas.translate(x, y);
    canvas.scale(scale, scale);
    const paint = edge.copy();
    const fit = ck.ColorFilter.MakeMatrix([RIM_SHARE, 0, 0, 0, 0, 0, RIM_SHARE, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]);
    paint.setColorFilter(fit);
    canvas.drawRect(ck.LTRBRect(-1, -1, outline[0] + 1, outline[1] + 1), paint);
    const pixels = readPixels(ck, canvas, { left: 0, top: 0, right: width, bottom: height });
    shares = Float32Array.from({ length: width * height * 2 }, (_, i) => pixels[(i >> 1) * 4 + (i & 1)] / (255 * RIM_SHARE));
    fit.delete();
    paint.delete();
    surface.delete();
    if (rimShares.size >= RIM_STRIPS_KEPT)
      rimShares.delete(rimShares.keys().next().value);
  } else {
    rimShares.delete(key);
  }
  rimShares.set(key, shares);
  return shares;
}
function rimImage(ck, bitmap, edge, outline, light, strip) {
  const shares = rimSharesOf(ck, bitmap, edge, outline, strip);
  if (!shares)
    return null;
  const pixels = readPixels(ck, bitmap.canvas, strip);
  const [onBlack, onGrey, onWhite, white, contact, lessOnWhite, tinted] = light;
  for (let i = 0, at = 0;i < pixels.length; i += 4, at += 2) {
    const [lit, dark] = [shares[at], shares[at + 1]];
    if (lit === 0 && dark === 0)
      continue;
    const [r, g, b] = [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255];
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const whole = Math.max(tinted ? Math.max(r, g, b) : luma, 0.001);
    const shade = dark * (contact - lessOnWhite * luma);
    for (let c = 0;c < 3; c++) {
      const glass = pixels[i + c] / 255;
      const level = luma + (glass - luma) * white;
      let strength = onBlack + (onGrey - onBlack) * Math.min(level / 0.6, 1);
      strength += (onWhite - strength) * Math.max((level - 0.6) / 0.4, 0);
      const hue = glass / whole;
      const bright = glass + lit * strength * (hue + (1 - hue) * white);
      pixels[i + c] = Math.min(Math.max(bright * (1 - shade) + (glass - luma) * shade * 0.5, 0), 1) * 255 + 0.5;
    }
  }
  return imageOf(ck, pixels, strip);
}
function paintBackdropMaterial(ck, canvas, material, shape) {
  const effects = backdropMaterialEffects(ck);
  if (!effects)
    return false;
  const { w, h, radius, sigma, corners } = shape;
  const { rim } = material;
  const rect = ck.LTRBRect(0, 0, w, h);
  const owned = [];
  const own = (object) => {
    owned.push(object);
    return object;
  };
  try {
    let ground = null;
    if (material.inBounds) {
      const mask = own(ck.ImageFilter.MakeShader(own(effects.bounds.makeShader([w, h]))));
      ground = own(ck.ImageFilter.MakeBlend(ck.BlendMode.DstIn, null, mask));
    }
    const bitmap = bitmapUnder(canvas, shape);
    if (bitmap) {
      const image = own(materialImage(ck, bitmap, material, sigma));
      drawPixels(canvas, bitmap, image, bitmap.out, shape.clip);
    } else {
      const blur = own(ck.ImageFilter.MakeBlur(sigma, sigma, ck.TileMode.Decal, ground));
      const surface = own(new ck.Paint);
      surface.setBlender(own(effects.blender.makeBlender(backdropMaterialUniforms(material))));
      canvas.save();
      shape.clip();
      canvas.saveLayer(surface, rect, blur, 0);
      canvas.restore();
      canvas.restore();
    }
    const [top, bottom] = [shape.maskedCorners & 3, shape.maskedCorners >> 2 & 3];
    if (!rim || top % 3 || bottom % 3)
      return true;
    const isWhole = top + bottom === 6;
    const opacity = isWhole ? glassShadowOpacity(rim, w, h) : 0;
    const clipToEdges = () => {
      const besideCorner = RIM_REACH + 1.528665 * radius;
      for (const [x, y] of [[RIM_REACH, besideCorner], [besideCorner, RIM_REACH]]) {
        if (w > 2 * x && h > 2 * y)
          canvas.clipRect(ck.LTRBRect(x, y, w - x, h - y), ck.ClipOp.Difference, false);
      }
    };
    if (opacity > 0) {
      const shadow = own(new ck.Paint);
      shadow.setAntiAlias(true);
      shadow.setColor(ck.Color4f(0, 0, 0, opacity));
      const kept = bitmap ? shadowOnBitmap(ck, bitmap, shape) : null;
      if (kept && bitmap) {
        const { device, scale } = bitmap;
        canvas.save();
        clipToEdges();
        canvas.scale(1 / scale, 1 / scale);
        canvas.drawImage(kept.image, Math.floor(device.left) - device.left - kept.reach, Math.floor(device.top) - device.top - kept.reach, shadow);
        canvas.restore();
      } else {
        drawShadow(ck, canvas, shape, shadow);
      }
    }
    const edge = own(new ck.Paint);
    const outline = [w, h, rim.shade, +!top, +!bottom, ...glassCornerOutline(shape)];
    edge.setShader(own(effects.rim.makeShader(outline)));
    const light = [...rim.light.map((value) => value / 255), rim.white, ...isWhole ? rim.contact : [0, 0], +!!material.tint];
    if (bitmap) {
      for (const strip of rimStrips(bitmap, shape)) {
        const image = rimImage(ck, bitmap, edge, outline, light, strip);
        if (image)
          drawPixels(canvas, bitmap, own(image), strip);
      }
      return true;
    }
    edge.setBlender(own(effects.rimBlender.makeBlender(light)));
    canvas.save();
    clipToEdges();
    canvas.drawRect(ck.LTRBRect(-1, -1, w + 1, h + 1), edge);
    canvas.restore();
    return true;
  } finally {
    for (const object of owned.reverse())
      object.delete();
  }
}
const textSurfaceOf = (tint, isGlass) => isGlass ? "glass" : tint[3] < 0.7 ? "thin" : "material";
const SECONDARY_TEXT = {
  light: { glass: [1, 0, -102], thin: [1.11, -0.555, 11.4], material: [2, -1.485, 8.5] },
  dark: { glass: [1, 0, 77], thin: [1.005, -0.577, 136], material: [1.5, -1.113, 142] }
};
const SECONDARY_TEXT_BLENDER = `
uniform float3 law;
uniform float alpha;
half4 main(half4 src, half4 dst) {
  if (src.a <= 0) return dst;
  if (dst.a <= 0) return src;
  float3 ground = float3(dst.rgb / dst.a);
  float3 text = clamp(law.x * ground + law.y * dot(ground, float3(0.2126, 0.7152, 0.0722)) + law.z, 0, 1);
  return half4(half3(mix(ground, text, min(float(src.a) / alpha, 1)) * dst.a), dst.a);
}`;
function beginSecondaryText(ck, canvas, surface, color) {
  const [r, g, b, a] = [color[0], color[1], color[2], color[3]];
  const isDark = Math.min(r, g, b) > 0.85;
  if (Math.abs(a - 0.6) > 0.01 || !isDark && Math.max(r, g, b) > 0.3)
    return false;
  const effect = secondaryTextEffect(ck);
  if (!effect)
    return false;
  const [own, luma, add] = SECONDARY_TEXT[isDark ? "dark" : "light"][surface];
  const paint = new ck.Paint;
  const blender = effect.makeBlender([own, luma, add / 255, a]);
  paint.setBlender(blender);
  canvas.saveLayer(paint);
  blender.delete();
  paint.delete();
  return true;
}
let secondaryTextProgram;
function secondaryTextEffect(ck) {
  if (secondaryTextProgram === undefined) {
    secondaryTextProgram = ck.rt_effect ? ck.RuntimeEffect.MakeForBlender(SECONDARY_TEXT_BLENDER) : null;
  }
  return secondaryTextProgram;
}
// </backdrop-materials>

/** Layers that `paintNodeSkia` has open. Without one, the pixels of the canvas are what the next node is drawn on. */
let openSkiaLayers = 0;

/** Paints a surface whose tint names a measured material. Returns false for any other. */
function paintMeasuredBackdropSkia(ck, skCanvas, w, h, radius, st) {
  const sigma = finiteNumber(st.backdropBlurSigma, 0);
  if (!st.backdropTint || !(sigma > 0) || w <= 0 || h <= 0) return false;
  const tint = parseColorToRGBA(st.backdropTint, [0, 0, 0, 0]);
  const material = backdropMaterialFor(tint, finiteNumber(st.glassSpecularOpacity, 0) > 0, w, h);
  if (!material) return false;
  const r = Math.min(Math.max(0, radius), w / 2, h / 2);
  const corners = shouldUseContinuousCorner(r, st.cornerCurve) ? makeContinuousRoundedRectPath(ck, 0, 0, w, h, r) : null;
  const clip = () => skiaClipRRectOrRect(ck, skCanvas, 0, 0, w, h, r, st.cornerCurve, st.maskedCorners);
  const maskedCorners = st.maskedCorners ?? 15;
  const isBitmap = backendName === 'Skia-CanvasKit-Wasm' && openSkiaLayers === 0;
  const bitmapSize = isBitmap ? { width: skiaSurfaceWidthPx, height: skiaSurfaceHeightPx } : null;
  try {
    return paintBackdropMaterial(ck, skCanvas, material, { w, h, radius: r, sigma, corners, maskedCorners, clip, bitmapSize });
  } finally {
    if (corners) corners.delete();
  }
}

function paintLiquidGlassSkia(ck, skCanvas, w, h, radius, st, glassCfg) {
  if (w <= 0 || h <= 0) return;
  const cfg = typeof glassCfg === 'object' && glassCfg !== null ? glassCfg : {};
  const rect = ck.LTRBRect(0, 0, w, h);
  const hasWireFields =
    st.backdropBlurSigma !== undefined ||
    st.backdropTint !== undefined ||
    st.glassSpecularOpacity !== undefined;
  const rawR =
    hasWireFields || st.borderRadius !== undefined
      ? Math.max(0, radius)
      : radius > 0
        ? radius
        : 16;
  const clampedR = Math.min(rawR, w / 2, h / 2);
  const rrect = ck.RRectXY(rect, clampedR, clampedR);
  let sigma = 0;
  if (typeof st.backdropBlurSigma === 'number') {
    sigma = Number.isFinite(st.backdropBlurSigma) && st.backdropBlurSigma > 0 ? st.backdropBlurSigma : 0;
  } else {
    const raw = (cfg.blurRadius ?? 20) * 0.5;
    sigma = Number.isFinite(raw) && raw > 0 ? Math.max(1.5, raw) : 0;
  }

  const rawSpec =
    typeof st.glassSpecularOpacity === 'number'
      ? st.glassSpecularOpacity
      : typeof cfg.specularOpacity === 'number'
        ? cfg.specularOpacity
        : hasWireFields
          ? 0
          : 0.42;
  const specTop = Number.isFinite(rawSpec) ? Math.min(1, Math.max(0, rawSpec)) : 0;

  let blurFilter = null;
  let satColorFilter = null;
  let backdropFilter = null;
  let tintPaint = null;
  let specShader = null;
  let specPaint = null;
  let rimPaint = null;
  try {
    skCanvas.save();
    const hasPartialMask =
      st.maskedCorners !== undefined && (st.maskedCorners & 15) !== 15;
    if (clampedR > 0) {
      if (hasPartialMask) {
        skiaClipRRectOrRect(ck, skCanvas, 0, 0, w, h, clampedR, st.cornerCurve, st.maskedCorners);
      } else {
        skCanvas.clipRRect(rrect, ck.ClipOp.Intersect, true);
      }
    } else {
      skCanvas.clipRect(rect, ck.ClipOp.Intersect, true);
    }

    const tintSource =
      st.backdropTint ??
      cfg.tintColor ??
      (hasWireFields ? undefined : st.backgroundColor ?? 'rgba(255, 255, 255, 0.35)');
    const tintRgba = tintSource ? parseColorToRGBA(tintSource, [1, 1, 1, 0.35]) : null;
    const isColoredTint = Boolean(
      tintRgba &&
        Math.max(tintRgba[0], tintRgba[1], tintRgba[2]) -
          Math.min(tintRgba[0], tintRgba[1], tintRgba[2]) >
          0.15
    );
    const isClearGlass = specTop > 0 && specTop <= 0.32 && (!tintRgba || tintRgba[3] < 0.25);
    const isDarkVibrantGlass = Boolean(
      hasWireFields &&
        specTop === 0 &&
        tintRgba &&
        tintRgba[0] >= 0.95 &&
        tintRgba[1] >= 0.95 &&
        tintRgba[2] >= 0.95 &&
        tintRgba[3] > 0 &&
        tintRgba[3] <= 0.25
    );
    const isLightGlassTint = Boolean(
      !isColoredTint &&
        tintRgba &&
        tintRgba[0] > 0.9 &&
        tintRgba[1] > 0.9 &&
        tintRgba[2] > 0.9 &&
        tintRgba[3] >= 0.4
    );
    if (sigma > 0) {
      blurFilter = ck.ImageFilter.MakeBlur(sigma, sigma, ck.TileMode.Clamp, null);
      const satAmount = isDarkVibrantGlass
        ? 1.1
        : specTop >= 0.35 && !isColoredTint
          ? 1.8
          : specTop === 0 && sigma >= 20
            ? 1.5
            : 1.0;
      if (satAmount > 1.001) {
        const s = satAmount;
        const lr = 0.2126;
        const lg = 0.7152;
        const lb = 0.0722;
        const inv = 1 - s;
        satColorFilter = ck.ColorFilter.MakeMatrix([
          inv * lr + s, inv * lg, inv * lb, 0, 0,
          inv * lr, inv * lg + s, inv * lb, 0, 0,
          inv * lr, inv * lg, inv * lb + s, 0, 0,
          0, 0, 0, 1, 0,
        ]);
        backdropFilter = ck.ImageFilter.MakeColorFilter(satColorFilter, blurFilter);
      }
      skCanvas.saveLayer(undefined, rect, backdropFilter || blurFilter, 0);
      skCanvas.restore();
    }

    if (tintSource && tintRgba && tintRgba[3] > 0) {
      if (isDarkVibrantGlass) {
        const dodge = Math.min(0.2, tintRgba[3] * 0.95);
        const dodgePaint = new ck.Paint();
        try {
          dodgePaint.setAntiAlias(true);
          dodgePaint.setStyle(ck.PaintStyle.Fill);
          dodgePaint.setBlendMode(ck.BlendMode.ColorDodge);
          dodgePaint.setColor(ck.Color4f(dodge, dodge, dodge, 1));
          if (clampedR > 0 && !hasPartialMask) {
            skCanvas.drawRRect(rrect, dodgePaint);
          } else {
            skCanvas.drawRect(rect, dodgePaint);
          }
        } finally {
          dodgePaint.delete();
        }
        const frostAlpha = tintRgba[3] * 0.42;
        tintPaint = new ck.Paint();
        tintPaint.setAntiAlias(true);
        tintPaint.setStyle(ck.PaintStyle.Fill);
        tintPaint.setColor(ck.Color4f(1, 1, 1, frostAlpha));
        if (clampedR > 0 && !hasPartialMask) {
          skCanvas.drawRRect(rrect, tintPaint);
        } else {
          skCanvas.drawRect(rect, tintPaint);
        }
      } else {
        tintPaint = new ck.Paint();
        tintPaint.setAntiAlias(true);
        tintPaint.setStyle(ck.PaintStyle.Fill);
        tintPaint.setColor(skiaColor(ck, tintSource, [1, 1, 1, 0.35]));
        const isClearWhiteGlass =
          isClearGlass &&
          tintRgba[0] >= 0.98 &&
          tintRgba[1] >= 0.98 &&
          tintRgba[2] >= 0.98;
        if (isClearWhiteGlass) {
          tintPaint.setBlendMode(ck.BlendMode.Plus);
        }
        if (clampedR > 0 && !hasPartialMask) {
          skCanvas.drawRRect(rrect, tintPaint);
        } else {
          skCanvas.drawRect(rect, tintPaint);
        }
      }
    }

    if (specTop > 0) {
      const edgeTop = isLightGlassTint
        ? 0.13
        : isClearGlass
          ? Math.min(0.45, Math.max(0, specTop * 0.38))
          : isColoredTint
            ? Math.min(0.45, Math.max(0, specTop * 0.36))
            : Math.min(0.45, Math.max(0, specTop * 0.42));
      const innerTop = isLightGlassTint ? 0.05 : Math.min(0.15, Math.max(0, specTop * 0.08));
      const innerBot = isLightGlassTint ? 0.05 : Math.min(0.15, Math.max(0, specTop * 0.04));
      const edgeBot = isLightGlassTint
        ? 0.13
        : isClearGlass
          ? Math.min(0.45, Math.max(0, specTop * 0.38))
          : isColoredTint
            ? Math.min(0.45, Math.max(0, specTop * 0.34))
            : Math.min(0.45, Math.max(0, specTop * 0.35));
      const topStop = isLightGlassTint
        ? Math.min(0.12, 1.6 / Math.max(1, h))
        : Math.min(0.16, 3.0 / Math.max(1, h));
      const botStop = 1 - topStop;
      specShader = ck.Shader.MakeLinearGradient(
        [0, 0],
        [0, h],
        [
          ck.Color4f(edgeTop, edgeTop, edgeTop, 1),
          ck.Color4f(innerTop, innerTop, innerTop, 1),
          ck.Color4f(0, 0, 0, 1),
          ck.Color4f(innerBot, innerBot, innerBot, 1),
          ck.Color4f(edgeBot, edgeBot, edgeBot, 1),
        ],
        [0, topStop, 0.45, botStop, 1],
        ck.TileMode.Clamp
      );
      specPaint = new ck.Paint();
      specPaint.setAntiAlias(true);
      specPaint.setStyle(ck.PaintStyle.Fill);
      specPaint.setShader(specShader);
      specPaint.setBlendMode(ck.BlendMode.ColorDodge);
      if (clampedR > 0) {
        skCanvas.drawRRect(rrect, specPaint);
      } else {
        skCanvas.drawRect(rect, specPaint);
      }
    }

    if (isDarkVibrantGlass && h > 4) {
      const rimDepthPt = 1.45;
      const topStop = Math.min(0.25, rimDepthPt / h);
      const botStop = Math.max(0.75, 1 - rimDepthPt / h);
      const darkRimShader = ck.Shader.MakeLinearGradient(
        [0, 0],
        [0, h],
        [
          ck.Color4f(0.18, 0.19, 0.2, 1),
          ck.Color4f(0, 0, 0, 1),
          ck.Color4f(0, 0, 0, 1),
          ck.Color4f(0.18, 0.19, 0.2, 1),
        ],
        [0, topStop, botStop, 1],
        ck.TileMode.Clamp
      );
      rimPaint = new ck.Paint();
      try {
        rimPaint.setAntiAlias(true);
        rimPaint.setStyle(ck.PaintStyle.Fill);
        rimPaint.setBlendMode(ck.BlendMode.Plus);
        rimPaint.setShader(darkRimShader);
        if (clampedR > 0 && !hasPartialMask) {
          skCanvas.drawRRect(rrect, rimPaint);
        } else {
          skCanvas.drawRect(rect, rimPaint);
        }
      } finally {
        darkRimShader.delete();
      }
    } else if (specTop > 0 || Boolean(cfg.borderHighlight)) {
      const rimW =
        st.borderWidth && st.borderWidth > 0 ? st.borderWidth : isClearGlass ? 0.93 : 0.75;
      const inset = rimW / 2;
      const rimRect = ck.LTRBRect(inset, inset, Math.max(inset, w - inset), Math.max(inset, h - inset));
      rimPaint = new ck.Paint();
      rimPaint.setAntiAlias(true);
      rimPaint.setStyle(ck.PaintStyle.Stroke);
      rimPaint.setStrokeWidth(rimW);
      const explicitBorder =
        st.borderColor && parseColorToRGBA(st.borderColor, [0, 0, 0, 0])[3] > 0 ? st.borderColor : undefined;
      let rimShader = null;
      if (!cfg.borderHighlight && !explicitBorder) {
        const rimDodge = isClearGlass
          ? 0.46
          : isLightGlassTint
            ? 0.06
            : isColoredTint
              ? 0.14
              : specTop >= 0.35
                ? 0.16
                : 0.08;
        const edgeBand = isClearGlass
          ? Math.min(0.28, Math.max(0.06, (Math.max(clampedR, 12) * 0.45) / Math.max(1, h)))
          : Math.min(0.22, Math.max(0.03, (Math.max(clampedR, 12) * 0.35) / Math.max(1, h)));
        rimShader = ck.Shader.MakeLinearGradient(
          [0, 0],
          [0, h],
          [
            ck.Color4f(rimDodge, rimDodge, rimDodge, 1),
            ck.Color4f(0, 0, 0, 0),
            ck.Color4f(0, 0, 0, 0),
            ck.Color4f(rimDodge, rimDodge, rimDodge, 1),
          ],
          [0, edgeBand, 1 - edgeBand, 1],
          ck.TileMode.Clamp
        );
        rimPaint.setShader(rimShader);
        rimPaint.setBlendMode(ck.BlendMode.ColorDodge);
      } else {
        rimPaint.setColor(
          skiaColor(
            ck,
            cfg.borderHighlight ?? explicitBorder ?? 'rgba(255, 255, 255, 0.08)',
            [1, 1, 1, 0.08]
          )
        );
      }
      try {
        if (clampedR > 0) {
          const rimRRect = ck.RRectXY(rimRect, Math.max(0, clampedR - inset), Math.max(0, clampedR - inset));
          skCanvas.drawRRect(rimRRect, rimPaint);
        } else {
          skCanvas.drawRect(rimRect, rimPaint);
        }
      } finally {
        if (rimShader) rimShader.delete();
      }
    }

    skCanvas.restore();

    if (specTop > 0 && !isLightGlassTint && clampedR > 0) {
      const outerStrokeWidth = 0.67;
      const outset = outerStrokeWidth * 0.5;
      const outerPaint = new ck.Paint();
      outerPaint.setAntiAlias(true);
      outerPaint.setStyle(ck.PaintStyle.Stroke);
      outerPaint.setStrokeWidth(outerStrokeWidth);
      const outerShader = ck.Shader.MakeLinearGradient(
        [0, 0],
        [0, h],
        [
          ck.Color4f(0, 0, 0, 0),
          ck.Color4f(0, 0, 0, 0.58),
          ck.Color4f(0, 0, 0, 0.58),
          ck.Color4f(0, 0, 0, 0),
        ],
        [0, 0.18, 0.82, 1],
        ck.TileMode.Clamp
      );
      outerPaint.setShader(outerShader);
      try {
        skCanvas.save();
        skCanvas.clipRRect(rrect, ck.ClipOp.Difference, true);
        const outerRect = ck.LTRBRect(-outset, -outset, w + outset, h + outset);
        skCanvas.drawRRect(ck.RRectXY(outerRect, clampedR + outset, clampedR + outset), outerPaint);
        skCanvas.restore();
      } finally {
        outerShader.delete();
        outerPaint.delete();
      }
    }
  } finally {
    if (backdropFilter) backdropFilter.delete();
    if (satColorFilter) satColorFilter.delete();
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

const SIMPLE_SVG_BUF = [];
let lastBuiltPathSmall = false;

function tryBuildSimpleSvgPath(d, pb) {
  let i = 0;
  const len = d.length;
  let n = 0;
  let pts = 0;
  let hasMove = false;
  while (i < len) {
    while (i < len && (d.charCodeAt(i) <= 32 || d.charCodeAt(i) === 44)) i++;
    if (i >= len) break;
    const ch = d.charCodeAt(i);
    if (ch === 77 || ch === 76) {
      const verb = ch === 77 ? 0 : 1;
      if (verb === 0) hasMove = true;
      else if (!hasMove) return null;
      i++;
      while (i < len && (d.charCodeAt(i) <= 32 || d.charCodeAt(i) === 44)) i++;
      let s0 = i;
      if (i < len && (d.charCodeAt(i) === 45 || d.charCodeAt(i) === 43)) i++;
      let digits = 0;
      while (i < len && d.charCodeAt(i) >= 48 && d.charCodeAt(i) <= 57) {
        i++;
        digits++;
      }
      if (i < len && d.charCodeAt(i) === 46) {
        i++;
        while (i < len && d.charCodeAt(i) >= 48 && d.charCodeAt(i) <= 57) {
          i++;
          digits++;
        }
      }
      if (digits === 0) return null;
      let nextCh = i < len ? d.charCodeAt(i) : 32;
      if (nextCh === 101 || nextCh === 69) return null;
      const x = +d.slice(s0, i);
      while (i < len && (d.charCodeAt(i) <= 32 || d.charCodeAt(i) === 44)) i++;
      let s1 = i;
      if (i < len && (d.charCodeAt(i) === 45 || d.charCodeAt(i) === 43)) i++;
      digits = 0;
      while (i < len && d.charCodeAt(i) >= 48 && d.charCodeAt(i) <= 57) {
        i++;
        digits++;
      }
      if (i < len && d.charCodeAt(i) === 46) {
        i++;
        while (i < len && d.charCodeAt(i) >= 48 && d.charCodeAt(i) <= 57) {
          i++;
          digits++;
        }
      }
      if (digits === 0) return null;
      nextCh = i < len ? d.charCodeAt(i) : 32;
      if (nextCh === 101 || nextCh === 69) return null;
      const y = +d.slice(s1, i);
      SIMPLE_SVG_BUF[n++] = verb;
      SIMPLE_SVG_BUF[n++] = x;
      SIMPLE_SVG_BUF[n++] = y;
      pts++;
    } else if (ch === 90 || ch === 122) {
      if (!hasMove) return null;
      i++;
      SIMPLE_SVG_BUF[n++] = 2;
    } else {
      return null;
    }
  }
  if (n === 0) return null;
  for (let j = 0; j < n; ) {
    const v = SIMPLE_SVG_BUF[j++];
    if (v === 0) pb.moveTo(SIMPLE_SVG_BUF[j++], SIMPLE_SVG_BUF[j++]);
    else if (v === 1) pb.lineTo(SIMPLE_SVG_BUF[j++], SIMPLE_SVG_BUF[j++]);
    else pb.close();
  }
  lastBuiltPathSmall = pts <= 12;
  return pb.detach();
}

function buildWorkerSkPathForOp(ck, op, scratchPathBuilder) {
  lastBuiltPathSmall = false;
  try {
    switch (op.type) {
      case 'path': {
        if (!op.d || op.d.length === 0) return null;
        let skPath = null;
        if (typeof op.d === 'string') {
          if (scratchPathBuilder) {
            skPath = tryBuildSimpleSvgPath(op.d, scratchPathBuilder);
          }
          if (!skPath) {
            skPath = ck.Path.MakeFromSVGString(op.d);
          }
        } else {
          skPath = ck.Path.MakeFromCmds(op.d);
        }
        if (!skPath) {
          console.warn(`[OpenPeach VectorDrawList] Skipping malformed SVG path: "${op.d.slice(0, 80)}"`);
          return null;
        }
        const fillRule = op.fillRule || (op.paint && op.paint.fillRule);
        if (fillRule === 'evenodd') {
          skPath.setFillType(ck.FillType.EvenOdd);
        }
        if (op.trimStart != null || op.trimEnd != null) {
          lastBuiltPathSmall = false;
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

function resolveWorkerBlendMode(ck, mode) {
  if (!ck || !ck.BlendMode || mode == null || mode === 0) return null;
  const bm = ck.BlendMode;
  switch (mode) {
    case 1: return bm.Multiply;
    case 2: return bm.Screen;
    case 3: return bm.Overlay;
    case 4: return bm.Darken;
    case 5: return bm.Lighten;
    case 6: return bm.ColorDodge;
    case 7: return bm.ColorBurn;
    case 8: return bm.SoftLight;
    case 9: return bm.HardLight;
    case 10: return bm.Difference;
    case 11: return bm.Exclusion;
    case 12: return bm.Hue;
    case 13: return bm.Saturation;
    case 14: return bm.Color;
    case 15: return bm.Luminosity;
    case 16: return bm.Clear;
    case 17: return bm.Src;
    case 18: return bm.SrcIn;
    case 19: return bm.SrcOut;
    case 20: return bm.SrcATop;
    case 21: return bm.DstOver;
    case 22: return bm.DstIn;
    case 23: return bm.DstOut;
    case 24: return bm.DstATop;
    case 25: return bm.Xor;
    case 26: return bm.Darken;
    case 27: return bm.Plus;
    default: return bm.SrcOver;
  }
}

// Side of the squares a large path is split into, in device pixels.
// 192 was the fastest of 64, 128, 192 and 256 for the Powderline game on a Galaxy Note20 (Adreno 650).
const PATH_CELL_PX = 192;

// Ganesh draws a many-point path by building a coverage mask on the CPU, as large as the path's visible part, and
// uploading it. Only pixels on the outline need that mask. So split a large fill into pixel-aligned cells: cells the
// outline cannot reach are plain rectangles, and the rest draw the path clipped to them. The clips are not
// antialiased and share no pixel, so every pixel is painted once with the coverage it had before.
// Strokes are left whole: Skia picks another way to antialias a clipped stroke, and its edge pixels change.
function drawPathByCells(skCanvas, ck, path, paint) {
  // Inside a picture the canvas matrix is not the one that decides device pixels.
  if (isRecordingPicture || path.countPoints() <= 12) return false;
  const m = skCanvas.getTotalMatrix();
  if (m[1] !== 0 || m[3] !== 0 || m[6] !== 0 || m[7] !== 0 || !(m[0] > 0) || !(m[4] > 0)) return false;
  const b = path.getBounds();
  const left = Math.max(0, Math.floor(b[0] * m[0] + m[2] - 1));
  const top = Math.max(0, Math.floor(b[1] * m[4] + m[5] - 1));
  const right = Math.min(skiaSurfaceWidthPx, Math.ceil(b[2] * m[0] + m[2] + 1));
  const bottom = Math.min(skiaSurfaceHeightPx, Math.ceil(b[3] * m[4] + m[5] + 1));
  const cols = Math.ceil((right - left) / PATH_CELL_PX);
  const rows = Math.ceil((bottom - top) / PATH_CELL_PX);
  if (!(cols > 0 && rows > 0) || cols * rows < 6) return false;

  const OUTLINE = 1;
  const INSIDE = 2;
  const cells = new Uint8Array(cols * rows);
  // Marks the cells a box reaches, with a pixel to spare.
  const mark = (x0, y0, x1, y1) => {
    const c0 = Math.max(0, Math.floor((Math.min(x0, x1) - 1 - left) / PATH_CELL_PX));
    const c1 = Math.min(cols - 1, Math.floor((Math.max(x0, x1) + 1 - left) / PATH_CELL_PX));
    const r0 = Math.max(0, Math.floor((Math.min(y0, y1) - 1 - top) / PATH_CELL_PX));
    const r1 = Math.min(rows - 1, Math.floor((Math.max(y0, y1) + 1 - top) / PATH_CELL_PX));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cells[r * cols + c] = OUTLINE;
  };
  const markLine = (x0, y0, x1, y1) => {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / PATH_CELL_PX));
    // A line entirely off screen reaches no cell, however long it is.
    if (Math.max(x0, x1) < left - 1 || Math.min(x0, x1) > right + 1) return;
    if (Math.max(y0, y1) < top - 1 || Math.min(y0, y1) > bottom + 1) return;
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps;
      const t1 = (i + 1) / steps;
      mark(x0 + (x1 - x0) * t0, y0 + (y1 - y0) * t0, x0 + (x1 - x0) * t1, y0 + (y1 - y0) * t1);
    }
  };
  const cmds = path.toCmds();
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  for (let i = 0; i < cmds.length; ) {
    const verb = cmds[i++];
    if (verb === ck.MOVE_VERB) {
      markLine(x, y, startX, startY); // a fill closes the contour it leaves
      x = startX = cmds[i++] * m[0] + m[2];
      y = startY = cmds[i++] * m[4] + m[5];
    } else if (verb === ck.LINE_VERB) {
      const nx = cmds[i++] * m[0] + m[2];
      const ny = cmds[i++] * m[4] + m[5];
      markLine(x, y, nx, ny);
      x = nx;
      y = ny;
    } else if (verb === ck.QUAD_VERB || verb === ck.CUBIC_VERB) {
      // A curve stays inside the box around its end and control points.
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      for (let n = verb === ck.QUAD_VERB ? 2 : 3; n > 0; n--) {
        x = cmds[i++] * m[0] + m[2];
        y = cmds[i++] * m[4] + m[5];
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
      mark(minX, minY, maxX, maxY);
    } else if (verb === ck.CLOSE_VERB) {
      markLine(x, y, startX, startY);
      x = startX;
      y = startY;
    } else {
      return false;
    }
  }
  markLine(x, y, startX, startY);

  // Runs of equal cells along each row, joined with the same run in the row above.
  const runs = [];
  let above = [];
  let outlineCells = 0;
  for (let r = 0; r < rows; r++) {
    const current = [];
    for (let c = 0; c < cols; ) {
      const kindAt = (col) => {
        const at = r * cols + col;
        if (cells[at] === OUTLINE) return OUTLINE;
        // The middle of the cell's visible part: the outline is not tracked past the edge of the surface.
        const cx = (left + col * PATH_CELL_PX + Math.min(right, left + (col + 1) * PATH_CELL_PX)) / 2;
        const cy = (top + r * PATH_CELL_PX + Math.min(bottom, top + (r + 1) * PATH_CELL_PX)) / 2;
        return path.contains((cx - m[2]) / m[0], (cy - m[5]) / m[4]) ? INSIDE : 0;
      };
      const kind = kindAt(c);
      let end = c + 1;
      // Between two outline cells every cell of a run lies on the same side of the outline.
      while (end < cols && (cells[r * cols + end] === OUTLINE) === (kind === OUTLINE)) end++;
      if (kind === OUTLINE) outlineCells += end - c;
      if (kind !== 0) {
        const joined = above.find((run) => run.kind === kind && run.c0 === c && run.c1 === end);
        if (joined) joined.r1 = r + 1;
        const run = joined || { kind, c0: c, c1: end, r0: r, r1: r + 1 };
        if (!joined) runs.push(run);
        current.push(run);
      }
      c = end;
    }
    above = current;
  }
  if (outlineCells * 2 > cols * rows || runs.length > 24) return false;

  for (const run of runs) {
    const rect = ck.LTRBRect(
      (left + run.c0 * PATH_CELL_PX - m[2]) / m[0],
      (top + run.r0 * PATH_CELL_PX - m[5]) / m[4],
      (Math.min(right, left + run.c1 * PATH_CELL_PX) - m[2]) / m[0],
      (Math.min(bottom, top + run.r1 * PATH_CELL_PX) - m[5]) / m[4]
    );
    skCanvas.save();
    skCanvas.clipRect(rect, ck.ClipOp.Intersect, false);
    if (run.kind === INSIDE) skCanvas.drawPaint(paint);
    else skCanvas.drawPath(path, paint);
    skCanvas.restore();
  }
  return true;
}

function drawWorkerVectorOp(skCanvas, ck, op, coordBounds, provider, inheritedPaint, scratchCtx) {
  if (!op || typeof op !== 'object') return;
  const opOpacity = op.opacity != null ? clampUnit(op.opacity, 1) : 1;
  if (opOpacity <= 0.001) return;

  if (op.type === 'group') {
    const mergedPaint =
      inheritedPaint || op.paint ? { ...(inheritedPaint || {}), ...(op.paint || {}) } : undefined;
    let layerPaint = null;
    const skBlend = resolveWorkerBlendMode(ck, op.blendMode);
    const useLayer = opOpacity < 0.999 || skBlend != null;
    try {
      if (useLayer) {
        layerPaint = new ck.Paint();
        layerPaint.setAlphaf(opOpacity);
        if (skBlend != null) layerPaint.setBlendMode(skBlend);
        skCanvas.saveLayer(layerPaint);
      }
      skCanvas.save();
      applyVectorTransformToCanvas(skCanvas, op.transform, coordBounds);
      const children = Array.isArray(op.children) ? op.children : [];
      for (const child of children) {
        drawWorkerVectorOp(skCanvas, ck, child, coordBounds, provider, mergedPaint, scratchCtx);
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
    const skBlend = resolveWorkerBlendMode(ck, op.blendMode);
    const useLayer = opOpacity < 0.999 || skBlend != null;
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
        if (skBlend != null) layerPaint.setBlendMode(skBlend);
        skCanvas.saveLayer(layerPaint);
      }
      skCanvas.save();
      applyVectorTransformToCanvas(skCanvas, op.transform, coordBounds);
      const clipOp = op.inverse && ck.ClipOp.Difference ? ck.ClipOp.Difference : ck.ClipOp.Intersect;
      skCanvas.clipPath(combinedClip, clipOp, true);
      const children = Array.isArray(op.children) ? op.children : [];
      for (const child of children) {
        drawWorkerVectorOp(skCanvas, ck, child, coordBounds, provider, inheritedPaint, scratchCtx);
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

  if (op.type === 'image') {
    const w = finiteNumber(op.width, 0);
    const h = finiteNumber(op.height, 0);
    if (w <= 0 || h <= 0) return;
    const x = finiteNumber(op.x, 0);
    const y = finiteNumber(op.y, 0);
    let paint = null;
    try {
      paint = new ck.Paint();
      paint.setAntiAlias(true);
      paint.setAlphaf(opOpacity);
      const skBlend = resolveWorkerBlendMode(ck, op.blendMode);
      if (skBlend != null) paint.setBlendMode(skBlend);
      applyTemplateTint(ck, paint, op.tint);
      // svg-rasterizer.ts gives vector images their own bytes, because CanvasKit cannot decode SVG.
      const skImage = op.imageBase64 ? getCachedSkImage(ck, op.imageBase64) : getRegisteredSkImage(ck, op.imageId);
      skCanvas.save();
      applyVectorTransformToCanvas(skCanvas, op.transform, { x, y, width: w, height: h });
      if (skImage) {
        const srcRect = ck.XYWHRect(0, 0, skImage.width(), skImage.height());
        const dstRect = ck.XYWHRect(x, y, w, h);
        if (typeof skCanvas.drawImageRectOptions === 'function') {
          skCanvas.drawImageRectOptions(skImage, srcRect, dstRect, ck.FilterMode.Linear, ck.MipmapMode.Linear, paint);
        } else {
          skCanvas.drawImageRect(skImage, srcRect, dstRect, paint, false);
        }
      }
      skCanvas.restore();
    } finally {
      if (paint) paint.delete();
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
      const textStyle = {
        color: ck.Color4f(r, g, b, finalA),
        fontFamilies: op.fontFamily
          ? [op.fontFamily, 'Inter', 'SF Pro', 'sans-serif']
          : ['Inter', 'SF Pro', 'sans-serif'],
        fontSize,
        fontStyle: { weight: skiaFontWeight(ck, op.fontWeight) },
        ...layoutTextStyleExtras(op, fontSize),
      };
      const pStyle = new ck.ParagraphStyle({
        applyRoundingHack: false,
        textAlign:
          op.textAnchor === 'middle'
            ? ck.TextAlign.Center
            : op.textAnchor === 'end'
              ? ck.TextAlign.Right
              : ck.TextAlign.Left,
        textStyle,
      });
      builder = ck.ParagraphBuilder.MakeFromFontProvider(pStyle, provider);
      const pieces = addTextWithSystemGlyphs(ck, provider, builder, op.text, textStyle, {
        fontSize,
        fontWeight: numericFontWeight(op.fontWeight),
        letterSpacing: textTracking(op, fontSize).explicitKern,
        color: [r, g, b, finalA],
      });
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
      drawSystemGlyphs(skCanvas, ck, paragraph, pieces, drawX, y - fontSize);
      skCanvas.restore();
    } finally {
      if (paragraph) paragraph.delete();
      if (builder) builder.delete();
    }
    return;
  }

  const skPath = buildWorkerSkPathForOp(ck, op, scratchCtx ? scratchCtx.pb : null);
  if (!skPath) return;
  const skipCellSplit = lastBuiltPathSmall;

  const mergedPaint = inheritedPaint ? { ...inheritedPaint, ...(op.paint || {}) } : op.paint || {};
  const fillVal = mergedPaint.fill;
  const strokeVal = mergedPaint.stroke;
  const hasTransform = Boolean(op.transform);
  const fillNeedsBounds = Boolean(fillVal && typeof fillVal === 'object' && fillVal.kind !== 'solid');
  const strokeNeedsBounds = Boolean(strokeVal && typeof strokeVal === 'object' && strokeVal.kind !== 'solid');

  let fillBundle = null;
  let strokeBundle = null;
  let usedScratchFill = false;
  try {
    let objBounds = coordBounds;
    if (hasTransform || fillNeedsBounds || strokeNeedsBounds) {
      const tight = skPath.computeTightBounds();
      objBounds = {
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
    }

    if (
      scratchCtx &&
      scratchCtx.paint &&
      fillVal != null &&
      fillVal !== 'none' &&
      fillVal !== 'transparent' &&
      (typeof fillVal === 'string' || fillVal.kind === 'solid')
    ) {
      const baseAlpha =
        clampUnit(opOpacity, 1) * clampUnit(mergedPaint.opacity, 1) * clampUnit(mergedPaint.fillOpacity, 1);
      if (baseAlpha > 0.001) {
        const colorStr = typeof fillVal === 'string' ? fillVal : fillVal.color;
        if (scratchCtx.lastColorStr === colorStr && scratchCtx.lastBaseAlpha === baseAlpha) {
          usedScratchFill = scratchCtx.lastVisible;
        } else {
          const [cr, cg, cb, ca] = parseColorToRGBA(colorStr, [0, 0, 0, 1]);
          scratchCtx.lastColorStr = colorStr;
          scratchCtx.lastBaseAlpha = baseAlpha;
          if (ca * baseAlpha > 0.001) {
            scratchCtx.paint.setColor(ck.Color4f(cr, cg, cb, ca * baseAlpha));
            scratchCtx.lastVisible = true;
            usedScratchFill = true;
          } else {
            scratchCtx.lastVisible = false;
          }
        }
      }
    } else {
      fillBundle = createWorkerVectorPaint(ck, fillVal, 'fill', mergedPaint, opOpacity, objBounds);
    }

    if (strokeVal != null && strokeVal !== 'none' && strokeVal !== 'transparent') {
      strokeBundle = createWorkerVectorPaint(ck, strokeVal, 'stroke', mergedPaint, opOpacity, objBounds);
    }

    if (usedScratchFill || fillBundle || strokeBundle) {
      if (hasTransform) {
        skCanvas.save();
        applyVectorTransformToCanvas(skCanvas, op.transform, objBounds);
      }
      if (usedScratchFill) {
        if (skipCellSplit || !drawPathByCells(skCanvas, ck, skPath, scratchCtx.paint)) {
          skCanvas.drawPath(skPath, scratchCtx.paint);
        }
      } else if (fillBundle) {
        if (skipCellSplit || !drawPathByCells(skCanvas, ck, skPath, fillBundle.paint)) {
          skCanvas.drawPath(skPath, fillBundle.paint);
        }
      }
      if (strokeBundle) {
        skCanvas.drawPath(skPath, strokeBundle.paint);
      }
      if (hasTransform) {
        skCanvas.restore();
      }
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

// Clean-room multi-layer SF Symbols table for browser CanvasKit worker rendering
const WORKER_SF_CLOUD_UPPER =
  'M6.6 14.4 H17.8 C19.8 14.4 21.4 12.9 21.4 10.9 C21.4 9.1 20.1 7.6 18.3 7.4 C17.9 4.5 15.4 2.4 12.3 2.4 C9.4 2.4 7 4.4 6.4 7.1 C4.6 7.4 3.2 8.9 3.2 10.8 C3.2 12.8 4.7 14.4 6.6 14.4 Z';
const WORKER_SF_CLOUD_FULL =
  'M6.8 18.8 H18.2 C20.4 18.8 22 17.1 22 15 C22 13 20.5 11.4 18.6 11.2 C18.2 7.8 15.3 5.2 11.8 5.2 C8.5 5.2 5.8 7.5 5.2 10.7 C3.3 11.2 2 12.9 2 15 C2 17.1 3.7 18.8 6.8 18.8 Z';
const WORKER_SF_SUN_PEEK =
  'M15.8 5.4 C14.1 5.4 12.7 6.8 12.7 8.5 C12.7 10.2 14.1 11.6 15.8 11.6 C17.5 11.6 18.9 10.2 18.9 8.5 C18.9 6.8 17.5 5.4 15.8 5.4 Z M15.2 2.2 H16.4 V4.2 H15.2 Z M20.2 7.9 H22.2 V9.1 H20.2 Z M18.9 4.5 L20.3 3.1 L21.2 4.0 L19.8 5.4 Z';
const WORKER_SF_RAIN_3 =
  'M7.4 16.0 L6.0 20.2 C5.8 20.8 6.2 21.4 6.8 21.5 C7.4 21.6 7.9 21.2 8.1 20.6 L9.4 16.4 C9.6 15.8 9.2 15.3 8.6 15.2 C8.0 15.1 7.6 15.4 7.4 16.0 Z M11.6 16.4 L10.2 21.2 C10.0 21.8 10.4 22.4 11.0 22.5 C11.6 22.6 12.1 22.2 12.3 21.6 L13.6 16.8 C13.8 16.2 13.4 15.7 12.8 15.6 C12.2 15.5 11.8 15.8 11.6 16.4 Z M15.8 16.0 L14.4 20.2 C14.2 20.8 14.6 21.4 15.2 21.5 C15.8 21.6 16.3 21.2 16.5 20.6 L17.8 16.4 C18.0 15.8 17.6 15.3 17.0 15.2 C16.4 15.1 16.0 15.4 15.8 16.0 Z';
const WORKER_SF_BOLT =
  'M12.4 14.6 L8.6 19.6 H11.6 L10.6 23.2 L15.8 17.6 H12.7 L13.8 14.6 Z';
const WORKER_SF_SNOW =
  'M7.6 16.4 C6.8 16.4 6.2 17.0 6.2 17.8 C6.2 18.6 6.8 19.2 7.6 19.2 C8.4 19.2 9.0 18.6 9.0 17.8 C9.0 17.0 8.4 16.4 7.6 16.4 Z M12.0 18.6 C11.2 18.6 10.6 19.2 10.6 20.0 C10.6 20.8 11.2 21.4 12.0 21.4 C12.8 21.4 13.4 20.8 13.4 20.0 C13.4 19.2 12.8 18.6 12.0 18.6 Z M16.4 16.4 C15.6 16.4 15.0 17.0 15.0 17.8 C15.0 18.6 15.6 19.2 16.4 19.2 C17.2 19.2 17.8 18.6 17.8 17.8 C17.8 17.0 17.2 16.4 16.4 16.4 Z';
const WORKER_SF_CIRCLE =
  'M12 2 C6.48 2 2 6.48 2 12 C2 17.52 6.48 22 12 22 C17.52 22 22 17.52 22 12 C22 6.48 17.52 2 12 2 Z';

const WORKER_SF_SYMBOL_LAYERS = {
  'cloud.fill': [{ path: WORKER_SF_CLOUD_FULL, role: 'primary', multicolorDefault: '#FFFFFF' }],
  'cloud.sun.fill': [
    { path: WORKER_SF_SUN_PEEK, role: 'secondary', multicolorDefault: '#FFD60A' },
    { path: WORKER_SF_CLOUD_FULL, role: 'primary', multicolorDefault: '#FFFFFF' },
  ],
  'cloud.rain.fill': [
    { path: WORKER_SF_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: WORKER_SF_RAIN_3, role: 'secondary', multicolorDefault: '#0A84FF' },
  ],
  'cloud.sun.rain.fill': [
    { path: WORKER_SF_SUN_PEEK, role: 'tertiary', multicolorDefault: '#FFD60A' },
    { path: WORKER_SF_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: WORKER_SF_RAIN_3, role: 'secondary', multicolorDefault: '#0A84FF' },
  ],
  'cloud.bolt.fill': [
    { path: WORKER_SF_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: WORKER_SF_BOLT, role: 'secondary', multicolorDefault: '#FFD60A' },
  ],
  'cloud.bolt.rain.fill': [
    { path: WORKER_SF_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: WORKER_SF_BOLT, role: 'secondary', multicolorDefault: '#FFD60A' },
    { path: WORKER_SF_RAIN_3, role: 'tertiary', multicolorDefault: '#0A84FF' },
  ],
  'cloud.snow.fill': [
    { path: WORKER_SF_CLOUD_UPPER, role: 'primary', multicolorDefault: '#FFFFFF' },
    { path: WORKER_SF_SNOW, role: 'secondary', multicolorDefault: '#64D2FF' },
  ],
  'sun.max.fill': [
    { path: 'M12 7 C9.24 7 7 9.24 7 12 C7 14.76 9.24 17 12 17 C14.76 17 17 14.76 17 12 C17 9.24 14.76 7 12 7 Z', role: 'primary', multicolorDefault: '#FFD60A' },
    { path: 'M11 1.5 H13 V5 H11 Z M11 19 H13 V22.5 H11 Z M1.5 11 H5 V13 H1.5 Z M19 11 H22.5 V13 H19 Z M4.2 5.6 L5.6 4.2 L8.1 6.7 L6.7 8.1 Z M15.9 17.3 L17.3 15.9 L19.8 18.4 L18.4 19.8 Z M18.4 4.2 L19.8 5.6 L17.3 8.1 L15.9 6.7 Z M6.7 15.9 L8.1 17.3 L5.6 19.8 L4.2 18.4 Z', role: 'secondary', multicolorDefault: '#FFD60A' },
  ],
  'drop.fill': [
    { path: 'M12 2.4 C12 2.4 5 10.2 5 15.2 C5 19.1 8.1 22 12 22 C15.9 22 19 19.1 19 15.2 C19 10.2 12 2.4 12 2.4 Z', role: 'primary', multicolorDefault: '#0A84FF' },
  ],
  'checkmark.circle.fill': [
    { path: WORKER_SF_CIRCLE, role: 'secondary', multicolorDefault: '#34C759' },
    { path: 'M10.2 16.2 L6.6 12.6 L8.0 11.2 L10.2 13.4 L16.0 7.6 L17.4 9.0 Z', role: 'primary', multicolorDefault: '#FFFFFF' },
  ],
  'xmark.circle.fill': [
    { path: WORKER_SF_CIRCLE, role: 'secondary', multicolorDefault: '#FF3B30' },
    { path: 'M8.7 7.3 L12 10.6 L15.3 7.3 L16.7 8.7 L13.4 12 L16.7 15.3 L15.3 16.7 L12 13.4 L8.7 16.7 L7.3 15.3 L10.6 12 L7.3 8.7 Z', role: 'primary', multicolorDefault: '#FFFFFF' },
  ],
  'exclamationmark.triangle.fill': [
    { path: 'M12 2.5 L22 20.5 H2 Z', role: 'secondary', multicolorDefault: '#FFCC00' },
    { path: 'M11 9 H13 V14.5 H11 Z M11 16.2 H13 V18.2 H11 Z', role: 'primary', multicolorDefault: '#1C1C1E' },
  ],
  'bell.badge.fill': [
    { path: 'M12 2.5 C11.2 2.5 10.6 3.1 10.6 3.9 V4.5 C7.6 5.1 5.6 7.7 5.6 10.8 V15.4 L3.8 17.4 V18.6 H20.2 V17.4 L18.4 15.4 V10.8 C16.0 10.6 14.0 8.8 13.6 6.4 V4.5 C13.5 3.4 12.8 2.5 12 2.5 Z M9.6 19.6 C9.9 20.9 10.9 21.8 12 21.8 C13.1 21.8 14.1 20.9 14.4 19.6 Z', role: 'secondary', multicolorDefault: '#FFFFFF' },
    { path: 'M17.5 3.0 C15.7 3.0 14.3 4.4 14.3 6.2 C14.3 8.0 15.7 9.4 17.5 9.4 C19.3 9.4 20.7 8.0 20.7 6.2 C20.7 4.4 19.3 3.0 17.5 3.0 Z', role: 'primary', multicolorDefault: '#FF3B30' },
  ],
};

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

    let scratchFillPaint = null;
    let scratchPathBuilder = null;
    try {
      scratchFillPaint = new ck.Paint();
      scratchFillPaint.setAntiAlias(true);
      scratchFillPaint.setStyle(ck.PaintStyle.Fill);
      if (typeof ck.PathBuilder === 'function') {
        scratchPathBuilder = new ck.PathBuilder();
      }
      const scratchCtx = {
        paint: scratchFillPaint,
        pb: scratchPathBuilder,
        lastColorStr: undefined,
        lastBaseAlpha: -1,
        lastVisible: false,
      };
      for (const op of drawList.ops) {
        drawWorkerVectorOp(skCanvas, ck, op, coordBounds, provider, undefined, scratchCtx);
      }
    } finally {
      if (scratchPathBuilder) scratchPathBuilder.delete();
      if (scratchFillPaint) scratchFillPaint.delete();
    }
  } finally {
    skCanvas.restore();
  }
}

function paintBorderSkia(ck, skCanvas, r, st) {
  if (!st.borderWidth || !st.borderColor) return;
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
      Math.max(0, (st.borderRadius || 0) - inset),
      bp,
      st.cornerCurve,
      st.maskedCorners ?? 15
    );
  } finally {
    bp.delete();
  }
}

/** A mask with rects of its own: it has only the layout its styles say, relative to the layer it masks. */
function placeMask(node, originX, originY) {
  const st = node.style || {};
  const x = originX + finiteNumber(st.left, 0);
  const y = originY + finiteNumber(st.top, 0);
  const rect = { x, y, width: finiteNumber(st.width, 0), height: finiteNumber(st.height, 0) };
  return {
    ...node,
    modelRect: rect,
    presentationRect: rect,
    presentationTransform: st,
    children: (node.children || []).map((child) => placeMask(child, x, y)),
  };
}

/** Keeps what the layer below shows where the mask is opaque (CALayer.mask). */
function applyMaskSkia(ck, skCanvas, mask, r, path, dt) {
  const paint = new ck.Paint();
  try {
    paint.setBlendMode(ck.BlendMode.DstIn);
    skCanvas.saveLayer(paint);
    paintNodeSkia(ck, skCanvas, placeMask(mask, r.x, r.y), false, `${path}.mask`, dt);
    skCanvas.restore();
  } finally {
    paint.delete();
  }
}

function getNaturalLineMetricsSkia(ck, provider, families, fontSize, fontWeight) {
  const w = numericFontWeight(fontWeight);
  const key = `${families.join(',')}|${fontSize}|${w}`;
  const cached = skiaNaturalLineMetricsCache.get(key);
  if (cached !== undefined) return cached;
  let b = null;
  let p = null;
  try {
    const ps = new ck.ParagraphStyle({
      applyRoundingHack: false,
      textStyle: {
        fontFamilies: families,
        fontSize,
        fontStyle: { weight: skiaFontWeight(ck, fontWeight) },
        fontVariations: [
          { axis: 'wght', value: w },
          { axis: 'opsz', value: fontSize },
        ],
      },
    });
    b = ck.ParagraphBuilder.MakeFromFontProvider(ps, provider);
    b.addText(' ');
    p = b.build();
    p.layout(1e6);
    const lm = p.getLineMetrics()[0];
    const res = lm ? { height: lm.height, descent: lm.descent } : null;
    if (skiaNaturalLineMetricsCache.size > 256) skiaNaturalLineMetricsCache.clear();
    skiaNaturalLineMetricsCache.set(key, res);
    return res;
  } catch {
    return null;
  } finally {
    if (p) p.delete();
    if (b) b.delete();
  }
}

function paintNodeLocalContentSkia(
  ck,
  skCanvas,
  node,
  r,
  isRoot,
  skipCornerClip = false,
  layoutDirection = 'ltr',
  locale = undefined
) {
  const st = node.style || {};
  const radius = skipCornerClip ? 0 : (st.borderRadius || 0);
  const glassCfg = getGlassConfig(node);
  const effectiveDir =
    st.layoutDirection === 'rtl' || (node.semantics && node.semantics.layoutDirection === 'rtl')
      ? 'rtl'
      : st.layoutDirection === 'ltr' || (node.semantics && node.semantics.layoutDirection === 'ltr')
        ? 'ltr'
        : layoutDirection;
  const effectiveLocale =
    st.locale || (node.semantics && node.semantics.locale) || locale;

    // Drop shadow (matches skia-renderer.ts drawDropShadow including __caLayerShadow & BlurStyle.Outer)
    if (st.shadowColor) {
      const caLayerShadow = Boolean(st.__caLayerShadow);
      const rawShadowRadius = st.shadowRadius ?? 12;
      const bgAlpha = st.backgroundColor ? parseColorToRGBA(st.backgroundColor, [0, 0, 0, 0])[3] : 0;
      const useOuterOnly = caLayerShadow && bgAlpha === 0;
      const clipOut = !st.backgroundColor && !st.linearGradient && !glassCfg && !useOuterOnly;
      const offsetX = st.shadowOffsetX ?? 0;
      const offsetY = st.shadowOffsetY ?? 4;
      const sp = new ck.Paint();
      const sigma = Math.max(0.5, caLayerShadow ? rawShadowRadius : rawShadowRadius * 0.5);
      const mf = ck.MaskFilter.MakeBlur(
        useOuterOnly ? ck.BlurStyle.Outer : ck.BlurStyle.Normal,
        sigma,
        true
      );
      if (clipOut) {
        skCanvas.save();
        skiaClipRRectOrRect(
          ck,
          skCanvas,
          0,
          0,
          r.width,
          r.height,
          radius,
          st.cornerCurve,
          st.maskedCorners ?? 15,
          ck.ClipOp.Difference
        );
      }
      try {
        sp.setAntiAlias(true);
        sp.setStyle(ck.PaintStyle.Fill);
        sp.setColor(skiaColor(ck, st.shadowColor, [0, 0, 0, 0.22]));
        sp.setMaskFilter(mf);
        if (st.shadowPath) {
          const spath = ck.Path.MakeFromSVGString(st.shadowPath);
          if (spath) {
            try {
              skCanvas.save();
              skCanvas.translate(offsetX, offsetY);
              skCanvas.drawPath(spath, sp);
              skCanvas.restore();
            } finally {
              spath.delete();
            }
          }
        } else {
          skiaDrawRRectOrRect(
            ck,
            skCanvas,
            offsetX,
            offsetY,
            r.width,
            r.height,
            radius,
            sp,
            st.cornerCurve,
            st.maskedCorners ?? 15
          );
        }
      } finally {
        mf.delete();
        sp.delete();
        if (clipOut) {
          skCanvas.restore();
        }
      }
    }

    if (isRoot && !transparentSurface && !st.linearGradient && !st.backgroundColor) {
      paintAmbientWallpaperSkia(ck, skCanvas, r.width, r.height);
    } else if (glassCfg) {
      if (!paintMeasuredBackdropSkia(ck, skCanvas, r.width, r.height, radius, st)) {
        paintLiquidGlassSkia(ck, skCanvas, r.width, r.height, radius, st, glassCfg);
      }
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
          skiaDrawRRectOrRect(ck, skCanvas, 0, 0, r.width, r.height, radius, gp, st.cornerCurve, st.maskedCorners ?? 15);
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
            skiaDrawRRectOrRect(ck, skCanvas, 0, 0, r.width, r.height, radius, fp, st.cornerCurve, st.maskedCorners ?? 15);
          } finally {
            fp.delete();
          }
        }
      }

      if (!st.borderOverSublayers) paintBorderSkia(ck, skCanvas, r, st);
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
          applyTemplateTint(ck, ip, st.contentsTintColor);
          skCanvas.save();
          if (radius > 0) {
            skiaClipRRectOrRect(ck, skCanvas, 0, 0, r.width, r.height, radius, st.cornerCurve, st.maskedCorners ?? 15);
          }
          const [partX, partY, partW, partH] = st.contentsRect || [0, 0, 1, 1];
          const ix = partX * skImg.width();
          const iy = partY * skImg.height();
          const iw = partW * skImg.width();
          const ih = partH * skImg.height();
          let srcRect = ck.LTRBRect(ix, iy, ix + iw, iy + ih);
          let dstRect = ck.LTRBRect(0, 0, r.width, r.height);
          const fitMode = node.contentMode || st.contentMode || st.objectFit || 'fill';
          if (st.contentsGravity) {
            // CALayer.contentsGravity other than the resizing ones: natural size, against the named edges.
            const scale = st.contentsScale > 0 ? st.contentsScale : 1;
            const [drawW, drawH] = [iw / scale, ih / scale];
            const gravity = st.contentsGravity.toLowerCase();
            const dx = gravity.endsWith('left') ? 0 : gravity.endsWith('right') ? r.width - drawW : (r.width - drawW) / 2;
            const dy = gravity.startsWith('top') ? 0 : gravity.startsWith('bottom') ? r.height - drawH : (r.height - drawH) / 2;
            dstRect = ck.LTRBRect(dx, dy, dx + drawW, dy + drawH);
          } else if (fitMode === 'cover' && iw > 0 && ih > 0 && r.width > 0 && r.height > 0) {
            const imgAspect = iw / ih;
            const dstAspect = r.width / r.height;
            if (imgAspect > dstAspect) {
              const cropW = ih * dstAspect;
              const sx = (iw - cropW) / 2;
              srcRect = ck.LTRBRect(ix + sx, iy, ix + sx + cropW, iy + ih);
            } else {
              const cropH = iw / dstAspect;
              const sy = (ih - cropH) / 2;
              srcRect = ck.LTRBRect(ix, iy + sy, ix + iw, iy + sy + cropH);
            }
          } else if (fitMode === 'contain' && iw > 0 && ih > 0 && r.width > 0 && r.height > 0) {
            const scale = Math.min(r.width / iw, r.height / ih);
            const drawW = iw * scale;
            const drawH = ih * scale;
            const dx = (r.width - drawW) / 2;
            const dy = (r.height - drawH) / 2;
            dstRect = ck.LTRBRect(dx, dy, dx + drawW, dy + drawH);
          }
          if (typeof skCanvas.drawImageRectOptions === 'function') {
            skCanvas.drawImageRectOptions(
              skImg,
              srcRect,
              dstRect,
              ck.FilterMode.Linear,
              ck.MipmapMode.None,
              ip
            );
          } else {
            skCanvas.drawImageRect(
              skImg,
              srcRect,
              dstRect,
              ip
            );
          }
          skCanvas.restore();
        } finally {
          ip.delete();
        }
      }
    }

    // 3D scene descriptor rendering (SceneKit / RealityKit / Metal)
    const scene3dDesc =
      node.scene3dDescriptor ||
      (node.props && node.props.scene3dDescriptor) ||
      (node.semantics && node.semantics.scene3dDescriptor);
    if (scene3dDesc && typeof scene3dDesc === 'object' && r.width > 0 && r.height > 0 && typeof ck.MakeImage === 'function') {
      let sk3dImg = null;
      let p3d = null;
      try {
        const rendered3d = rasterize3DDescriptorWorker(scene3dDesc, r.width, r.height);
        sk3dImg = ck.MakeImage(
          {
            width: rendered3d.width,
            height: rendered3d.height,
            colorType: ck.ColorType.RGBA_8888,
            alphaType: ck.AlphaType.Unpremul,
            colorSpace: ck.ColorSpace.SRGB,
          },
          rendered3d.rgba,
          rendered3d.width * 4
        );
        if (sk3dImg) {
          p3d = new ck.Paint();
          p3d.setAntiAlias(true);
          skCanvas.save();
          if (radius > 0) {
            skiaClipRRectOrRect(ck, skCanvas, 0, 0, r.width, r.height, radius, st.cornerCurve, st.maskedCorners ?? 15);
          }
          skCanvas.drawImageRect(
            sk3dImg,
            ck.LTRBRect(0, 0, rendered3d.width, rendered3d.height),
            ck.LTRBRect(0, 0, r.width, r.height),
            p3d
          );
          skCanvas.restore();
        }
      } catch {
        // ignore invalid 3D descriptor
      } finally {
        if (p3d) p3d.delete();
        if (sk3dImg) sk3dImg.delete();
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
      const padL = st.paddingLeft ?? st.paddingHorizontal ?? st.padding ?? 0;
      const padR = st.paddingRight ?? st.paddingHorizontal ?? st.padding ?? 0;
      const padT = st.paddingTop ?? st.paddingVertical ?? st.padding ?? 0;
      const padB = st.paddingBottom ?? st.paddingVertical ?? st.padding ?? 0;
      const innerW = Math.max(1, r.width - padL - padR);
      const innerH = Math.max(1, r.height - padT - padB);
      const sfSymName =
        node.sfSymbol ||
        node.systemImage ||
        (node.props && (node.props.sfSymbol || node.props.systemImage)) ||
        st.sfSymbol;
      const symMode =
        st.symbolRenderingMode ||
        (node.props && node.props.symbolRenderingMode) ||
        'monochrome';
      const fgPalette =
        (Array.isArray(st.foregroundPalette) ? st.foregroundPalette : null) ||
        (node.props && Array.isArray(node.props.foregroundPalette) ? node.props.foregroundPalette : null);
      const rawLayers =
        (Array.isArray(node.sfSymbolLayers) ? node.sfSymbolLayers : null) ||
        (node.props && Array.isArray(node.props.sfSymbolLayers) ? node.props.sfSymbolLayers : null) ||
        (sfSymName ? WORKER_SF_SYMBOL_LAYERS[sfSymName] || null : null);

      if (rawLayers && rawLayers.length > 0 && symMode !== 'monochrome') {
        const roleAlpha = { primary: 1.0, secondary: 0.5, tertiary: 0.25 };
        const primaryColor = st.color || '#1C1C1E';
        const built = [];
        const vp = new ck.Paint();
        try {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const layer of rawLayers) {
            if (!layer || typeof layer.path !== 'string') continue;
            const skPath = ck.Path.MakeFromSVGString(layer.path);
            if (!skPath) continue;
            if (layer.fillRule === 'evenodd') {
              skPath.setFillType(ck.FillType.EvenOdd);
            }
            const b = skPath.computeTightBounds();
            if (b[2] > b[0] || b[3] > b[1]) {
              if (b[0] < minX) minX = b[0];
              if (b[1] < minY) minY = b[1];
              if (b[2] > maxX) maxX = b[2];
              if (b[3] > maxY) maxY = b[3];
            }
            const role = layer.role || 'primary';
            const baseOp = typeof layer.opacity === 'number' ? layer.opacity : 1;
            let layerColor = primaryColor;
            let layerAlpha = baseOp;
            if (symMode === 'hierarchical') {
              layerAlpha = baseOp * (roleAlpha[role] ?? 1.0);
            } else if (symMode === 'palette') {
              const p0 = (fgPalette && fgPalette[0]) || primaryColor;
              const p1 = (fgPalette && fgPalette[1]) || p0;
              const p2 = (fgPalette && fgPalette[2]) || p1;
              layerColor = role === 'primary' ? p0 : role === 'secondary' ? p1 : p2;
              if (!fgPalette || fgPalette.length <= 1) {
                layerAlpha = baseOp * (roleAlpha[role] ?? 1.0);
              }
            } else if (symMode === 'multicolor') {
              layerColor = layer.multicolorDefault || primaryColor;
            }
            built.push({ skPath, color: layerColor, alpha: Math.max(0, Math.min(1, layerAlpha)) });
          }
          if (built.length > 0 && Number.isFinite(minX)) {
            const bw = Math.max(0.001, maxX - minX);
            const bh = Math.max(0.001, maxY - minY);
            const sc = Math.min(innerW / bw, innerH / bh);
            vp.setAntiAlias(true);
            vp.setStyle(ck.PaintStyle.Fill);
            skCanvas.save();
            skCanvas.translate(
              padL + (innerW - bw * sc) / 2 - minX * sc,
              padT + (innerH - bh * sc) / 2 - minY * sc
            );
            skCanvas.scale(sc, sc);
            for (const item of built) {
              const c = skiaColor(ck, item.color, [0.11, 0.11, 0.118, 1]);
              vp.setColor(ck.Color4f(c[0], c[1], c[2], Math.max(0, Math.min(1, c[3] * item.alpha))));
              skCanvas.drawPath(item.skPath, vp);
            }
            skCanvas.restore();
          }
        } finally {
          vp.delete();
          for (const item of built) {
            item.skPath.delete();
          }
        }
      } else {
        const svgStr =
          node.svgPath ||
          (node.props && node.props.svgPath) ||
          st.svgPath ||
          (rawLayers ? rawLayers.map((l) => l.path).join(' ') : '');
        if (svgStr) {
          const skPath = ck.Path.MakeFromSVGString(svgStr);
          if (skPath) {
            if (node.sfSymbolFillRule === 'evenodd') {
              skPath.setFillType(ck.FillType.EvenOdd);
            }
            const vp = new ck.Paint();
            try {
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
        const isRtlText = effectiveDir === 'rtl';
        const rawPadL = st.paddingLeft ?? st.paddingHorizontal ?? st.padding ?? 0;
        const rawPadR = st.paddingRight ?? st.paddingHorizontal ?? st.padding ?? 0;
        const padL = isRtlText ? rawPadR : rawPadL;
        const padR = isRtlText ? rawPadL : rawPadR;
        const padT = st.paddingTop ?? st.paddingVertical ?? st.padding ?? 0;
        const padB = st.paddingBottom ?? st.paddingVertical ?? st.padding ?? 0;
        const innerW = Math.max(1, r.width - padL - padR);
        const innerH = Math.max(1, r.height - padT - padB);
        const heightMult = st.lineHeight && st.lineHeight > 0 ? st.lineHeight / fontSize : undefined;

        let builder = null;
        let paragraph = null;
        let pieces = [];
        let selPaint = null;
        let caretPaint = null;
        let paraH = Math.round(fontSize * 1.25);
        let alignShift = 0;
        let yPos = node.type === 'TextInput' ? padT + Math.max(0, (innerH - paraH) / 2) : padT;

        const measureCaretOffset = (p, idx) => {
          const clamped = paragraphIndexFromText(pieces, Math.max(0, Math.min(effectiveText.length, Math.floor(idx))));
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
            const baseFamilies = st.fontFamily
              ? [st.fontFamily, 'SF Pro', 'sans-serif']
              : ['SF Pro', 'SF Pro Text', 'sans-serif'];
            const baseColor = isPlaceholder ? '#8E8E93' : st.color || '#1C1C1E';
            const addText = (text, textStyle, runSt, size, color) => {
              pieces.push(
                ...addTextWithSystemGlyphs(ck, skiaFontProvider, builder, text, textStyle, {
                  fontSize: size,
                  fontWeight: numericFontWeight(runSt.fontWeight),
                  letterSpacing: textTracking(runSt, size).explicitKern,
                  lineWidth: innerW,
                  color: parseColorToRGBA(color, [0.11, 0.11, 0.118, 1]),
                })
              );
            };
            const textFeatures =
              typeof st.fontTraits === 'number' && (st.fontTraits & 2) !== 0
                ? [{ name: 'tnum', value: 1 }]
                : undefined;
            const buildParagraph = (heightMultiplier, halfLeading, textOverride = display) => {
              const styleExtras = layoutTextStyleExtras(st, fontSize);
              const textStyle = {
                color: skiaColor(ck, baseColor, [0.11, 0.11, 0.118, 1]),
                fontFamilies: baseFamilies,
                fontSize,
                fontStyle: { weight: skiaFontWeight(ck, st.fontWeight) },
                ...styleExtras,
                ...(textFeatures ? { fontFeatures: textFeatures } : {}),
                ...(effectiveLocale ? { locale: effectiveLocale } : {}),
                heightMultiplier,
                halfLeading,
              };
              const textDir = ck.TextDirection
                ? isRtlText
                  ? ck.TextDirection.RTL
                  : ck.TextDirection.LTR
                : undefined;
              const pStyle = new ck.ParagraphStyle({
                // The rounding hack floors the layout width to a whole point (skia-text-measurer.ts).
                applyRoundingHack: false,
                textAlign: skiaTextAlign(ck, st.textAlign, isRtlText),
                ...(textDir !== undefined ? { textDirection: textDir } : {}),
                maxLines: st.maxLines || undefined,
                ellipsis: st.ellipsis || (st.maxLines ? '…' : undefined),
                textStyle,
              });
              builder = ck.ParagraphBuilder.MakeFromFontProvider(pStyle, skiaFontProvider);
              if (!isPlaceholder && Array.isArray(st.textRuns) && st.textRuns.length > 1) {
                for (const run of st.textRuns) {
                  const runSize = run.fontSize || fontSize;
                  const runSt = {
                    fontFamily: run.fontFamily || st.fontFamily,
                    fontWeight: run.fontWeight != null ? run.fontWeight : st.fontWeight,
                    letterSpacing: run.letterSpacing != null ? run.letterSpacing : st.letterSpacing,
                  };
                  const runFamilies = runSt.fontFamily
                    ? [runSt.fontFamily, 'SF Pro', 'sans-serif']
                    : ['SF Pro', 'SF Pro Text', 'sans-serif'];
                  const runColor = run.color || st.color || '#1C1C1E';
                  const runTextStyle = {
                    color: skiaColor(ck, runColor, [0.11, 0.11, 0.118, 1]),
                    fontFamilies: runFamilies,
                    fontSize: runSize,
                    fontStyle: { weight: skiaFontWeight(ck, runSt.fontWeight) },
                    ...layoutTextStyleExtras(runSt, runSize),
                    ...(textFeatures ? { fontFeatures: textFeatures } : {}),
                    heightMultiplier,
                    halfLeading,
                  };
                  builder.pushStyle(new ck.TextStyle(runTextStyle));
                  addText(run.text || '', runTextStyle, runSt, runSize, runColor);
                  builder.pop();
                }
              } else if (/[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]/.test(textOverride)) {
                const cjkRe = /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]+|[^\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]+/g;
                let m;
                while ((m = cjkRe.exec(textOverride)) !== null) {
                  const seg = m[0];
                  if (/[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]/.test(seg[0])) {
                    const cjkTextStyle = { ...textStyle, letterSpacing: textTracking(st, fontSize).explicitKern };
                    builder.pushStyle(new ck.TextStyle(cjkTextStyle));
                    addText(seg, cjkTextStyle, st, fontSize, baseColor);
                    builder.pop();
                  } else {
                    addText(seg, textStyle, st, fontSize, baseColor);
                  }
                }
              } else {
                addText(textOverride, textStyle, st, fontSize, baseColor);
              }
              return builder.build();
            };
            let activeDisplay = display;
            paragraph = buildParagraph(heightMult, heightMult !== undefined, activeDisplay);
            paragraph.layout(innerW);
            if (
              st.lineBreakStrategy === 'standard' &&
              Number.isFinite(innerW) &&
              st.maxLines !== 1 &&
              !(Array.isArray(st.textRuns) && st.textRuns.length > 1)
            ) {
              const rawLm = paragraph.getLineMetrics();
              if (rawLm.length >= 2) {
                let chars = null;
                let pStart = 0;
                const truncated = st.maxLines > 0 && rawLm.length >= st.maxLines && rawLm[rawLm.length - 1].endIndex < display.length;
                if (!truncated) {
                  for (let li = 0; li < rawLm.length; li++) {
                    const lm = rawLm[li];
                    if (!lm.isHardBreak && li !== rawLm.length - 1) continue;
                    if (li - pStart + 1 >= 2) {
                      const ls = lm.startIndex;
                      const le = typeof lm.endExcludingWhitespaces === 'number' && lm.endExcludingWhitespaces >= ls ? lm.endExcludingWhitespaces : lm.endIndex;
                      const lt = display.slice(ls, le);
                      if (lt.length > 0 && !/\s/.test(lt)) {
                        const prev = rawLm[li - 1];
                        const pe = typeof prev.endExcludingWhitespaces === 'number' && prev.endExcludingWhitespaces >= prev.startIndex ? prev.endExcludingWhitespaces : prev.endIndex;
                        if (/\s/.test(display.slice(prev.startIndex, pe)) && ls > 0 && display[ls - 1] === ' ') {
                          if (!chars) chars = Array.from(display);
                          if (chars.length === display.length && chars[ls - 1] === ' ') chars[ls - 1] = '\u00A0';
                        }
                      }
                    }
                    pStart = li + 1;
                  }
                }
                if (chars) {
                  const candText = chars.join('');
                  const prevPara = paragraph;
                  const prevBuilder = builder;
                  const prevPieces = pieces;
                  pieces = [];
                  const candPara = buildParagraph(heightMult, heightMult !== undefined, candText);
                  candPara.layout(innerW);
                  if (candPara.getLineMetrics().length === rawLm.length && candPara.getLongestLine() <= innerW + 0.01) {
                    prevPara.delete();
                    prevBuilder.delete();
                    paragraph = candPara;
                    activeDisplay = candText;
                  } else {
                    candPara.delete();
                    builder.delete();
                    paragraph = prevPara;
                    builder = prevBuilder;
                    pieces = prevPieces;
                  }
                }
              }
            }
            // SkParagraph's line breaker sums unkerned clusters, so text whose shaped width fits the
            // box can still wrap by a fraction of a point. Give the breaker that fraction back.
            if (
              !display.includes('\n') &&
              paragraph.getMaxIntrinsicWidth() <= innerW &&
              (typeof paragraph.getNumberOfLines === 'function'
                ? paragraph.getNumberOfLines() > 1
                : paragraph.getLineMetrics().length > 1)
            ) {
              const breakerSlack = fontSize / 4;
              paragraph.layout(innerW + breakerSlack);
              const align = st.textAlign;
              alignShift = align === 'center' ? -breakerSlack / 2 : align === 'right' ? -breakerSlack : 0;
            }
            paraH = paragraph.getHeight() || paraH;
            // Skia has no line spacing: make the lines that much higher, and put the first one back.
            let firstLineShift = 0;
            const [firstLine, secondLine] = paragraph.getLineMetrics();
            if (st.lineSpacing > 0 && heightMult === undefined && secondLine) {
              const layoutWidth = paragraph.getMaxWidth();
              paragraph.delete();
              builder.delete();
              pieces = [];
              paragraph = buildParagraph((firstLine.height + st.lineSpacing) / fontSize, false, activeDisplay);
              paragraph.layout(layoutWidth);
              firstLineShift = firstLine.baseline - paragraph.getLineMetrics()[0].baseline;
              paraH = paragraph.getHeight() - st.lineSpacing;
            } else if (heightMult !== undefined && firstLine) {
              // When an explicit lineHeight is smaller than the font's natural height, Apple
              // TextKit / SwiftUI pins the baseline to lineHeight - descent so descenders stay
              // inside the line box instead of Skia's halfLeading shifting glyphs downward.
              const nat = getNaturalLineMetricsSkia(ck, skiaFontProvider, baseFamilies, fontSize, st.fontWeight);
              if (nat && st.lineHeight < nat.height - 0.01) {
                firstLineShift += (st.lineHeight - nat.descent) - firstLine.baseline;
              }
            }
            const isVerticallyCentered =
              node.type === 'TextInput' || (node.props && node.props.textVerticalAlign === 'center');
            yPos = (isVerticallyCentered ? padT + Math.max(0, (innerH - paraH) / 2) : padT) + firstLineShift;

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

            skCanvas.drawParagraph(paragraph, padL + alignShift, yPos);
            drawSystemGlyphs(skCanvas, ck, paragraph, pieces, padL + alignShift, yPos);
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
}

/** The kind of surface a node lays under what is painted after it, or `under` where it lays none. */
function textSurfaceAfter(node, under) {
  const st = node.style || {};
  const glassCfg = getGlassConfig(node);
  if (glassCfg) {
    const tint = st.backdropTint ?? glassCfg.tintColor;
    return tint ? textSurfaceOf(parseColorToRGBA(tint, [0, 0, 0, 0]), finiteNumber(st.glassSpecularOpacity ?? glassCfg.specularOpacity, 0) > 0) : under;
  }
  return st.backgroundColor && parseColorToRGBA(st.backgroundColor, [0, 0, 0, 0])[3] >= 0.95 ? null : under;
}

/** `under`, or the surface a child just painted lays under its later siblings: one that covers its parent, as a background does. */
function textSurfaceBehindSiblings(child, parentRect, under) {
  let view = child;
  while (view.children?.length === 1 && !getGlassConfig(view)) view = view.children[0];
  const r = view.presentationRect || view.modelRect;
  const covers = r && r.width >= parentRect.width * 0.9 && r.height >= parentRect.height * 0.9;
  return covers && getGlassConfig(view) ? textSurfaceAfter(view, under) : under;
}

function paintNodeSkia(
  ck,
  skCanvas,
  node,
  isRoot,
  path,
  dt,
  plainMatrix = true,
  textSurface = null,
  inheritedDir = 'ltr',
  inheritedLocale = undefined
) {
  if (!node || (node.style && node.style.hidden === true)) return;
  if (isOutsideFramePaint(node)) return;
  const r = node.presentationRect || node.modelRect;
  if (!r) return;

  const tr = resolveNodeTransform(node, node.testID || path, dt);
  const opacity = tr.opacity ?? 1;
  if (opacity <= 0.001) return;

  const st = node.style || {};
  const effectiveDir =
    st.layoutDirection === 'rtl' || (node.semantics && node.semantics.layoutDirection === 'rtl')
      ? 'rtl'
      : st.layoutDirection === 'ltr' || (node.semantics && node.semantics.layoutDirection === 'ltr')
        ? 'ltr'
        : inheritedDir;
  const effectiveLocale = st.locale || (node.semantics && node.semantics.locale) || inheritedLocale;
  const radius = st.borderRadius || 0;
  const children = paintedChildren(node, ensureMovedChildren(node));
  const mirrorRtlRow =
    effectiveDir === 'rtl' &&
    (st.flexDirection === 'row' || (node.semantics && node.semantics.role === 12));
  const isolateRoundedClip =
    (st.overflow === 'hidden' || st.overflow === 'scroll') &&
    radius > 0 &&
    children.length > 0 &&
    !st.mask &&
    !getGlassConfig(node) &&
    !st.shadowColor &&
    !st.borderWidth;

  let opacityPaint = null;
  const usedOpacityLayer = opacity < 0.999;
  const opensLayer = usedOpacityLayer || Boolean(st.mask) || isolateRoundedClip;

  if (opensLayer) openSkiaLayers++;
  try {
    if (usedOpacityLayer) {
      opacityPaint = new ck.Paint();
      opacityPaint.setAlphaf(Math.max(0, Math.min(1, opacity)));
      skCanvas.saveLayer(opacityPaint);
    }

    const isIntIdentityNode =
      (!tr ||
        ((!tr.translateX || tr.translateX === 0) &&
          (!tr.translateY || tr.translateY === 0) &&
          (tr.scale === undefined || tr.scale === 1) &&
          (tr.scaleX === undefined || tr.scaleX === 1) &&
          (tr.scaleY === undefined || tr.scaleY === 1) &&
          (!tr.rotate || Math.abs(tr.rotate) <= 1e-9) &&
          (tr.anchorX === undefined || tr.anchorX === 0.5 || tr.anchorX === 0 || tr.anchorX === 1) &&
          (tr.anchorY === undefined || tr.anchorY === 0.5 || tr.anchorY === 0 || tr.anchorY === 1))) &&
      (r.x | 0) === r.x &&
      (r.y | 0) === r.y &&
      (r.width | 0) === r.width &&
      (r.height | 0) === r.height;
    const nextPlain = plainMatrix && isIntIdentityNode;

    if (
      nextPlain &&
      children.length === 0 &&
      !st.mask &&
      !st.borderOverSublayers &&
      !isolateRoundedClip &&
      textSurface === null
    ) {
      const hasOffset = r.x !== 0 || r.y !== 0;
      if (hasOffset) skCanvas.translate(r.x, r.y);
      const useLocalCache = effectiveDir === 'ltr' && !effectiveLocale && !node.scene3dDescriptor && !(node.semantics && node.semantics.scene3dDescriptor);
      const cachedPicture = useLocalCache ? getOrRecordLocalSkPicture(ck, node, r, isRoot) : null;
      if (cachedPicture && typeof skCanvas.drawPicture === 'function') {
        skCanvas.drawPicture(cachedPicture);
      } else {
        paintNodeLocalContentSkia(ck, skCanvas, node, r, isRoot, false, effectiveDir, effectiveLocale);
      }
      if (hasOffset) skCanvas.translate(-r.x, -r.y);
    } else {
      skCanvas.save();
      applyPresentationTransform(skCanvas, r, tr);
      if (st.mask) skCanvas.saveLayer();
      if (isolateRoundedClip) {
        skCanvas.saveLayer(null, ck.LTRBRect(0, 0, r.width, r.height));
      }

      // Invariant 6: Replay cached local-space SkPicture when available (transform/opacity independent)
      const useLocalCache =
        !isolateRoundedClip &&
        effectiveDir === 'ltr' &&
        !effectiveLocale &&
        !node.scene3dDescriptor &&
        !(node.semantics && node.semantics.scene3dDescriptor);
      const cachedPicture = useLocalCache ? getOrRecordLocalSkPicture(ck, node, r, isRoot) : null;
      const isVibrantText =
        textSurface !== null &&
        Boolean(node.text) &&
        !st.backgroundColor &&
        !st.borderWidth &&
        !getGlassConfig(node) &&
        beginSecondaryText(ck, skCanvas, textSurface, parseColorToRGBA(st.color, [0, 0, 0, 1]));
      if (cachedPicture && typeof skCanvas.drawPicture === 'function') {
        skCanvas.drawPicture(cachedPicture);
      } else {
        paintNodeLocalContentSkia(ck, skCanvas, node, r, isRoot, isolateRoundedClip, effectiveDir, effectiveLocale);
      }
      if (isVibrantText) skCanvas.restore();

      // Children keep root-space rects but inherit this node's transform (about its anchor):
      // undo only the local origin shift so the canvas maps root space through the parent matrix.
      skCanvas.translate(-r.x, -r.y);

      if (children.length > 0) {
        let surface = textSurfaceAfter(node, textSurface);
        const paintChild = (ch, idx) => {
          if (!ch) return;
          if (isOutsideFramePaint(ch)) return;
          if (mirrorRtlRow && (ch.presentationRect || ch.modelRect)) {
            const cr = ch.presentationRect || ch.modelRect;
            const mirroredDx = r.x + r.width - (cr.x - r.x) - cr.width - cr.x;
            skCanvas.save();
            skCanvas.translate(mirroredDx, 0);
            paintNodeSkia(ck, skCanvas, ch, false, `${path}.${idx}`, dt, nextPlain, surface, effectiveDir, effectiveLocale);
            skCanvas.restore();
          } else {
            paintNodeSkia(ck, skCanvas, ch, false, `${path}.${idx}`, dt, nextPlain, surface, effectiveDir, effectiveLocale);
          }
        };
        if (isolateRoundedClip) {
          skCanvas.save();
          skCanvas.clipRect(ck.LTRBRect(r.x, r.y, r.x + r.width, r.y + r.height), ck.ClipOp.Intersect, false);
          for (let i = 0; i < children.length; i++) {
            const ch = children[i];
            paintChild(ch, i);
            if (ch) surface = textSurfaceBehindSiblings(ch, r, surface);
          }
          skCanvas.restore();
        } else if (st.overflow === 'hidden' || st.overflow === 'scroll') {
          skCanvas.save();
          skiaClipRRectOrRect(
            ck,
            skCanvas,
            r.x,
            r.y,
            r.width,
            r.height,
            radius,
            st.cornerCurve,
            st.maskedCorners ?? 15
          );
          for (let i = 0; i < children.length; i++) {
            const ch = children[i];
            paintChild(ch, i);
            if (ch) surface = textSurfaceBehindSiblings(ch, r, surface);
          }
          skCanvas.restore();
        } else {
          for (let i = 0; i < children.length; i++) {
            const ch = children[i];
            paintChild(ch, i);
            if (ch) surface = textSurfaceBehindSiblings(ch, r, surface);
          }
        }
      }

      if (isolateRoundedClip) {
        const maskLayerPaint = new ck.Paint();
        const maskFillPaint = new ck.Paint();
        try {
          maskLayerPaint.setBlendMode(ck.BlendMode.DstIn);
          maskFillPaint.setAntiAlias(true);
          maskFillPaint.setStyle(ck.PaintStyle.Fill);
          maskFillPaint.setColor(ck.Color4f(1, 1, 1, 1));
          skCanvas.save();
          skCanvas.translate(r.x, r.y);
          skCanvas.saveLayer(maskLayerPaint, ck.LTRBRect(0, 0, r.width, r.height));
          skiaDrawRRectOrRect(
            ck,
            skCanvas,
            0,
            0,
            r.width,
            r.height,
            radius,
            maskFillPaint,
            st.cornerCurve,
            st.maskedCorners ?? 15
          );
          skCanvas.restore();
          skCanvas.restore();
        } finally {
          maskFillPaint.delete();
          maskLayerPaint.delete();
        }
        skCanvas.restore();
      }

      if (st.borderOverSublayers && !getGlassConfig(node)) {
        skCanvas.save();
        skCanvas.translate(r.x, r.y);
        paintBorderSkia(ck, skCanvas, r, st);
        skCanvas.restore();
      }
      if (st.mask) {
        applyMaskSkia(ck, skCanvas, st.mask, r, path, dt);
        skCanvas.restore();
      }
      skCanvas.restore();
    }

    if (usedOpacityLayer) {
      skCanvas.restore();
    }
  } finally {
    if (opensLayer) openSkiaLayers--;
    if (opacityPaint) opacityPaint.delete();
  }
}

function renderFrameSkia(frameNumber, dt, options = {}) {
  if (webglContextLost || !CanvasKit || !skiaSurface || !currentScene) return null;
  const t0 = performance.now();
  const ck = CanvasKit;
  const encodePng = options.encodePng === true;
  const skCanvas = skiaSurface.getCanvas();
  const viewportRect = { x: 0, y: 0, width: logicalWidth, height: logicalHeight };
  const viewportArea = Math.max(1, viewportRect.width * viewportRect.height);

  // Persistent surface reuse accounting
  skiaLifecycleStats.surfaceReuseCount += 1;

  // Collect current layer world bounds & compute 6-invariant dirty union
  const { root, previous, current, glassLayers } = collectSceneLayerRecords(currentScene, viewportRect, dt, prevRootRecord);
  const { dirtyUnion, isFullRepaint, isEmpty } = computeDirtyUnionForFrame(
    previous,
    current,
    glassLayers,
    currentDamageRects,
    viewportRect
  );
  prevRootRecord = root;
  forceFullRepaint = false;

  const dirtyAreaRatio = isEmpty
    ? 0
    : Math.min(1, ((dirtyUnion.width * dirtyUnion.height) / viewportArea));
  const dirtyRectClipped = !isFullRepaint;

  skiaLifecycleStats.lastDirtyRect = dirtyUnion ? { ...dirtyUnion } : null;
  skiaLifecycleStats.lastDirtyAreaRatio = dirtyAreaRatio;
  skiaLifecycleStats.lastDirtyRectClipped = dirtyRectClipped;

  if (!isEmpty) {
    const clearColor = transparentSurface ? ck.Color4f(0, 0, 0, 0) : ck.Color4f(0.86, 0.91, 0.98, 1.0);
    skCanvas.save();
    skCanvas.scale(dpr, dpr);

    // Invariant 5: Clip persistent surface to dirty union and clear ONLY the clipped dirty region before repaint
    if (dirtyRectClipped && dirtyUnion) {
      const clipSkRect = ck.LTRBRect(
        dirtyUnion.x,
        dirtyUnion.y,
        dirtyUnion.x + dirtyUnion.width,
        dirtyUnion.y + dirtyUnion.height
      );
      skCanvas.clipRect(clipSkRect, ck.ClipOp.Intersect, false);
      if (ck.BlendMode && ck.BlendMode.Clear !== undefined) {
        const clearPaint = new ck.Paint();
        try {
          clearPaint.setStyle(ck.PaintStyle.Fill);
          clearPaint.setBlendMode(ck.BlendMode.Clear);
          skCanvas.drawRect(clipSkRect, clearPaint);
        } finally {
          clearPaint.delete();
        }
      }
      skCanvas.clear(clearColor);
    } else {
      skCanvas.clear(clearColor);
    }

    beginSpringFrame();
    framePaintRegion = isFullRepaint ? viewportRect : dirtyUnion;
    try {
      paintNodeSkia(ck, skCanvas, currentScene, true, '0', dt);
    } finally {
      framePaintRegion = null;
    }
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
  }

  let pngBytes = null;
  if (encodePng && typeof skiaSurface.makeImageSnapshot === 'function') {
    const snapshot = skiaSurface.makeImageSnapshot();
    if (snapshot) {
      try {
        pngBytes = typeof snapshot.encodeToBytes === 'function' ? snapshot.encodeToBytes() : null;
        skiaLifecycleStats.pngEncodeCount += 1;
      } finally {
        if (typeof snapshot.delete === 'function') {
          snapshot.delete();
        }
      }
    }
  }

  const renderTimeMs = Math.round((performance.now() - t0) * 100) / 100;
  const payload = {
    type: 'frame_rendered',
    frameNumber,
    renderTimeMs,
    damageCount: currentDamageCount,
    dirtyRectClipped,
    dirtyAreaRatio,
    dirtyRect: dirtyUnion,
    surfaceReused: skiaLifecycleStats.surfaceReuseCount > 1,
    encodePng,
    pngBytes,
    cacheBytes: totalSkiaCacheBytes(),
    pictureCacheHits: skiaLifecycleStats.pictureCacheHits,
    pictureCacheMisses: skiaLifecycleStats.pictureCacheMisses,
    liveHandleCount: getLiveHandleCount(),
    backend: backendName,
    skiaLoaded,
    fontLoaded: skiaFontLoaded,
    wasmLoaded,
  };
  if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    self.postMessage(payload);
  }
  return payload;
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
  if (!node || !ctx || (node.style && node.style.hidden === true)) return;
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
  const children = ensureMovedChildren(node);
  for (let i = 0; i < children.length; i++) {
    paintNode2D(children[i], false, `${path}.${i}`, dt);
  }
  ctx.restore();
}

let lastFrameTimestamp = 0;

function renderFrame(frameNumber = 0, options = {}) {
  lastFrameNumber = frameNumber;
  if (!currentScene) return null;
  const now = performance.now();
  const dt = lastFrameTimestamp > 0 ? Math.min(0.05, Math.max(0.001, (now - lastFrameTimestamp) / 1000)) : 1 / 120;
  lastFrameTimestamp = now;

  if (skiaLoaded && CanvasKit) {
    if (webglContextLost || !skiaSurface) return null;
    return renderFrameSkia(frameNumber, dt, options);
  }

  if (!ctx) return null;
  const t0 = performance.now();
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, logicalWidth, logicalHeight);
  beginSpringFrame();
  paintNode2D(currentScene, true, '0', dt);
  endSpringFrame();
  ctx.restore();

  const renderTimeMs = Math.round((performance.now() - t0) * 100) / 100;
  const payload = {
    type: 'frame_rendered',
    frameNumber,
    renderTimeMs,
    damageCount: currentDamageCount,
    encodePng: options.encodePng === true,
    backend: backendName,
    skiaLoaded,
    fontLoaded: skiaFontLoaded,
    wasmLoaded,
  };
  if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    self.postMessage(payload);
  }
  return payload;
}

// ---------------------------------------------------------------------------
// 5. Worker Message Bus
// ---------------------------------------------------------------------------
let initGeneration = 0;
let shellPort = null;

function bindShellPort(port) {
  if (shellPort && typeof shellPort.close === 'function') {
    try {
      shellPort.onmessage = null;
      shellPort.close();
    } catch {
      // Ignore close errors
    }
  }
  shellPort = port || null;
  if (shellPort) {
    shellPort.onmessage = (portEvent) => {
      void handleCompositorMessage(
        portEvent ? portEvent.data : null,
        portEvent ? portEvent.ports : null
      );
    };
    if (typeof shellPort.start === 'function') {
      shellPort.start();
    }
  }
}

function applyShiftList(node, shifts) {
  let mx = node.modelRect.x;
  let my = node.modelRect.y;
  let px = node.presentationRect.x;
  let py = node.presentationRect.y;
  for (let i = 0; i < shifts.length; i++) {
    const s = shifts[i];
    mx += s[0];
    my += s[1];
    px += s[0];
    py += s[1];
  }
  const moved = {
    ...node,
    modelRect: { x: mx, y: my, width: node.modelRect.width, height: node.modelRect.height },
    presentationRect: { x: px, y: py, width: node.presentationRect.width, height: node.presentationRect.height },
  };
  const prevPending = deferredChildMoves.get(node);
  if (node.children && node.children.length > 0) {
    if (prevPending) {
      const combined = prevPending.concat(shifts);
      if (combined.length > 32) {
        const kids = node.children;
        const nextKids = new Array(kids.length);
        for (let i = 0; i < kids.length; i++) nextKids[i] = applyShiftList(kids[i], combined);
        moved.children = nextKids;
      } else {
        deferredChildMoves.set(moved, combined);
      }
    } else {
      deferredChildMoves.set(moved, shifts);
    }
  }
  if (shifts.length === 1) {
    movedSceneOrigins.delete(node);
    movedSceneOrigins.set(moved, { from: node, dx: shifts[0][0], dy: shifts[0][1] });
  }
  return moved;
}

function ensureMovedChildren(node) {
  const pending = deferredChildMoves.get(node);
  if (!pending) return node.children || [];
  const oldKids = node.children || [];
  const nextKids = new Array(oldKids.length);
  for (let i = 0; i < oldKids.length; i++) {
    nextKids[i] = applyShiftList(oldKids[i], pending);
  }
  node.children = nextKids;
  deferredChildMoves.delete(node);
  return nextKids;
}

function moveScene(node, dx, dy, sharedSingleShift) {
  // Break any prior frame's origin link so continuous scrolling never chains old frames.
  movedSceneOrigins.delete(node);
  const m = node.modelRect;
  const p = node.presentationRect;
  const moved = {
    ...node,
    modelRect: { x: m.x + dx, y: m.y + dy, width: m.width, height: m.height },
    presentationRect: { x: p.x + dx, y: p.y + dy, width: p.width, height: p.height },
  };
  const oldKids = node.children;
  if (oldKids && oldKids.length > 0) {
    const prevPending = deferredChildMoves.get(node);
    if (prevPending) {
      const combined = prevPending.concat([[dx, dy]]);
      if (combined.length > 32) {
        const nextKids = new Array(oldKids.length);
        for (let i = 0; i < oldKids.length; i++) nextKids[i] = applyShiftList(oldKids[i], combined);
        moved.children = nextKids;
      } else {
        deferredChildMoves.set(moved, combined);
      }
    } else {
      deferredChildMoves.set(moved, sharedSingleShift || [[dx, dy]]);
    }
  }
  movedSceneOrigins.set(moved, { from: node, dx, dy });
  return moved;
}

// Applies a SceneDelta (packages/web/src/scene-delta.ts) without changing `before`: a node that did not change,
// in itself or below, stays the same object.
function applySceneDelta(before, delta) {
  if (delta === 0) return before;
  if (delta.node) return delta.node;
  if (delta.move) return moveScene(before, delta.move[0], delta.move[1]);
  const prevChildren = ensureMovedChildren(before);
  let children = prevChildren;
  if (delta.kidsMove) {
    const dx = delta.kidsMove[0];
    const dy = delta.kidsMove[1];
    const sharedShift = [[dx, dy]];
    children = new Array(prevChildren.length);
    for (let i = 0; i < prevChildren.length; i++) children[i] = moveScene(prevChildren[i], dx, dy, sharedShift);
  } else {
    if (delta.order) children = delta.order.map((source) => (source === -1 ? null : prevChildren[source]));
    else if (delta.kids) children = prevChildren.slice();
    if (delta.kids) for (const [i, kid] of delta.kids) children[i] = applySceneDelta(children[i], kid);
  }
  const node = { ...before, ...delta.own, children };
  if (delta.gone) for (const key of delta.gone) delete node[key];
  return node;
}

async function handleCompositorMessage(msg, ports) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'bind_shell_port') {
    const port = (ports && ports[0]) || msg.port || null;
    bindShellPort(port);
    if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
      self.postMessage({ type: 'compositor_shell_bound', ok: Boolean(shellPort) });
    }
    return;
  }

  if (msg.type === 'init') {
    const myGen = ++initGeneration;
    const targetCanvas = msg.canvas;
    canvas = targetCanvas;
    logicalWidth = msg.width || 393;
    logicalHeight = msg.height || 852;
    dpr = msg.dpr || 1;
    transparentSurface = msg.transparent === true;
    assetBaseUrl = normalizeBaseUrl(msg.baseUrl);
    assetOverrides = msg.assets && typeof msg.assets === 'object' ? msg.assets : null;
    targetCanvas.width = Math.round(logicalWidth * dpr);
    targetCanvas.height = Math.round(logicalHeight * dpr);

    // Load wasm32 spring physics engine and Skia / CanvasKit WASM pipeline in parallel
    const [, skiaReady] = await Promise.all([loadWasmEngine(), initSkia(targetCanvas)]);
    if (myGen !== initGeneration) {
      if (skiaReady) {
        detachWebGLContextListeners();
        teardownSkiaResources({ includeFontProvider: false });
      }
      return;
    }
    if (!skiaReady) {
      // Fallback: Canvas2D, which paints the scene. A canvas gives one kind of context only and nothing draws with
      // WebGPU yet, so WebGPU gets the canvas only where there is no 2D context.
      ctx = targetCanvas.getContext('2d');
      if (!ctx) {
        await initWebGPU(targetCanvas);
        if (myGen !== initGeneration) return;
      } else {
        if (typeof OffscreenCanvas !== 'undefined') {
          backdropCanvas = new OffscreenCanvas(targetCanvas.width, targetCanvas.height);
          backdropCtx = backdropCanvas.getContext('2d');
        }
        backendName = wasmLoaded
          ? 'OffscreenCanvas2D + WASM (Fallback)'
          : 'OffscreenCanvas2D (Fallback)';
      }
    }

    if (myGen !== initGeneration) return;
    self.postMessage({
      type: 'ready',
      backend: backendName,
      skiaLoaded,
      fontLoaded: skiaFontLoaded,
      webgpuAvailable,
      wasmLoaded,
    });
    if (currentScene) renderFrame(0, { encodePng: false });
    return;
  }

  if (msg.type === 'resize') {
    if (typeof msg.width === 'number' && msg.width > 0) logicalWidth = msg.width;
    if (typeof msg.height === 'number' && msg.height > 0) logicalHeight = msg.height;
    if (typeof msg.dpr === 'number' && msg.dpr > 0) dpr = msg.dpr;
    if (canvas) {
      const nextWidthPx = Math.round(logicalWidth * dpr);
      const nextHeightPx = Math.round(logicalHeight * dpr);
      const dimsChanged =
        nextWidthPx !== skiaSurfaceWidthPx || nextHeightPx !== skiaSurfaceHeightPx || !skiaSurface;
      canvas.width = nextWidthPx;
      canvas.height = nextHeightPx;
      if (skiaLoaded && CanvasKit && !webglContextLost) {
        if (dimsChanged) {
          disposeSkiaSurface();
          createSkiaSurface(CanvasKit, canvas);
        }
        forceFullRepaint = true;
      } else if (typeof OffscreenCanvas !== 'undefined' && backdropCanvas) {
        backdropCanvas = new OffscreenCanvas(canvas.width, canvas.height);
        backdropCtx = backdropCanvas.getContext('2d');
      }
    }
    if (currentScene) renderFrame(msg.frameNumber || 0, { encodePng: false });
    return;
  }

  if (msg.type === 'render') {
    if (msg.sceneDelta !== undefined) deltaScene = applySceneDelta(deltaScene, msg.sceneDelta);
    currentScene = msg.sceneDelta !== undefined ? deltaScene : msg.scene;
    currentDamageRects = Array.isArray(msg.damageRects) ? msg.damageRects : [];
    currentDamageCount = typeof msg.damageCount === 'number' ? msg.damageCount : currentDamageRects.length;
    try {
      renderFrame(msg.frameNumber || 0, { encodePng: msg.encodePng === true });
    } finally {
      self.postMessage({ type: 'render_done' });
    }
    return;
  }

  if (msg.type === 'set_overlays') {
    if (typeof msg.showHitboxes === 'boolean') showHitboxes = msg.showHitboxes;
    if (typeof msg.showDamage === 'boolean') showDamage = msg.showDamage;
    forceFullRepaint = true;
    renderFrame(msg.frameNumber || 0, { encodePng: false });
    return;
  }

  if (msg.type === 'webglcontextlost') {
    handleWebGLContextLost(null);
    return;
  }

  if (msg.type === 'webglcontextrestored') {
    handleWebGLContextRestored();
    return;
  }

  if (msg.type === 'dispose') {
    initGeneration += 1;
    bindShellPort(null);
    detachWebGLContextListeners();
    teardownSkiaResources({ includeFontProvider: msg.includeFontProvider === true });
    canvas = null;
    ctx = null;
    backdropCanvas = null;
    backdropCtx = null;
    self.postMessage({
      type: 'disposed',
      liveHandleCount: getLiveHandleCount(),
      stats: getSkiaLifecycleStats(),
    });
    return;
  }

  if (msg.type === 'get_stats') {
    self.postMessage({
      type: 'stats',
      stats: getSkiaLifecycleStats(),
    });
    return;
  }

  if (msg.type === 'register_image') {
    deleteRegisteredSkImage(registeredImages.get(msg.imageId));
    registeredImages.set(msg.imageId, { bytes: msg.bytes, skImage: null, failed: false });
    return;
  }

  if (msg.type === 'capture_png') {
    const requestId = msg.requestId;
    try {
      if (webglContextLost) throw new Error('The browser took away the graphics context; the app is not drawn');
      if (canvas && typeof canvas.convertToBlob === 'function') {
        if (currentScene) renderFrame(msg.frameNumber || 0, { encodePng: false });
        const blob = await canvas.convertToBlob({ type: 'image/png' });
        skiaLifecycleStats.pngEncodeCount += 1;
        self.postMessage({ type: 'capture_png_result', requestId, ok: true, blob });
      } else if (skiaLoaded && CanvasKit && skiaSurface && !webglContextLost) {
        const rendered = currentScene
          ? renderFrame(msg.frameNumber || 0, { encodePng: true })
          : null;
        if (rendered && rendered.pngBytes) {
          self.postMessage({
            type: 'capture_png_result',
            requestId,
            ok: true,
            pngBytes: rendered.pngBytes,
          });
        } else {
          self.postMessage({
            type: 'capture_png_result',
            requestId,
            ok: false,
            error: 'OffscreenCanvas.convertToBlob is unavailable',
          });
        }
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
      msg.dt ?? 1 / 120,
      msg.config || DEFAULT_SPRING
    );
    self.postMessage({
      type: 'spring_stepped',
      id: msg.id,
      wasmLoaded,
      ...next,
    });
  }
}

self.onmessage = (event) => {
  return handleCompositorMessage(event ? event.data : null, event ? event.ports : null);
};

if (typeof self !== 'undefined') {
  self.__OPENPEACH_COMPOSITOR_INTERNALS__ = {
    SKIA_CACHE_MAX_BYTES,
    normalizeBaseUrl,
    resolveAssetUrl,
    computePresentationTransformMatrix,
    applyPresentationTransform,
    drawVectorDrawList,
    splitSystemGlyphs,
    paintNodeSkia,
    paintNodeLocalContentSkia,
    computeLocalVisualBounds,
    computeLocalContentKey,
    collectSceneLayerRecords,
    computeDirtyUnionForFrame,
    getCachedSkImage,
    getOrRecordLocalSkPicture,
    evictSkiaCachesToBudget,
    evictAllSkiaCaches,
    disposeSkiaSurface,
    createSkiaSurface,
    teardownSkiaResources,
    attachWebGLContextListeners,
    detachWebGLContextListeners,
    handleWebGLContextLost,
    handleWebGLContextRestored,
    renderFrame,
    renderFrameSkia,
    getLiveHandleCount,
    getSkiaLifecycleStats,
    setFontProviderForTest(provider) {
      skiaFontProvider = provider;
    },
    setCacheMaxBytesForTest(maxBytes) {
      skiaCacheMaxBytes = typeof maxBytes === 'number' && maxBytes > 0 ? maxBytes : SKIA_CACHE_MAX_BYTES;
      evictSkiaCachesToBudget(skiaCacheMaxBytes);
    },
    initForTest({ ck, targetCanvas, width = 402, height = 874, devicePixelRatio = 1, fontProvider = null }) {
      detachWebGLContextListeners();
      teardownSkiaResources({ includeFontProvider: false });
      skiaLifecycleStats.skImageAllocCount = 0;
      skiaLifecycleStats.skImageDeleteCount = 0;
      skiaLifecycleStats.skPictureAllocCount = 0;
      skiaLifecycleStats.skPictureDeleteCount = 0;
      skiaLifecycleStats.skSurfaceAllocCount = 0;
      skiaLifecycleStats.skSurfaceDeleteCount = 0;
      skiaLifecycleStats.surfaceReuseCount = 0;
      skiaLifecycleStats.pictureCacheHits = 0;
      skiaLifecycleStats.pictureCacheMisses = 0;
      skiaLifecycleStats.contextLostCount = 0;
      skiaLifecycleStats.contextRestoredCount = 0;
      skiaLifecycleStats.pngEncodeCount = 0;
      skiaLifecycleStats.lastDirtyRect = null;
      skiaLifecycleStats.lastDirtyAreaRatio = 1;
      skiaLifecycleStats.lastDirtyRectClipped = false;
      skiaCacheMaxBytes = SKIA_CACHE_MAX_BYTES;
      canvas = targetCanvas;
      logicalWidth = width;
      logicalHeight = height;
      dpr = devicePixelRatio;
      if (canvas) {
        canvas.width = Math.round(logicalWidth * dpr);
        canvas.height = Math.round(logicalHeight * dpr);
      }
      CanvasKit = ck;
      skiaFontProvider = fontProvider;
      skiaLoaded = Boolean(ck);
      webglContextLost = false;
      currentScene = null;
      deltaScene = null;
      currentDamageRects = [];
      currentDamageCount = 0;
      prevRootRecord = null;
      forceFullRepaint = true;
      createSkiaSurface(ck, targetCanvas);
      attachWebGLContextListeners(targetCanvas);
      return getSkiaLifecycleStats();
    },
    renderSceneForTest(scene, options = {}) {
      currentScene = scene;
      currentDamageRects = Array.isArray(options.damageRects) ? options.damageRects : [];
      currentDamageCount = typeof options.damageCount === 'number' ? options.damageCount : currentDamageRects.length;
      return renderFrame(options.frameNumber ?? 0, { encodePng: options.encodePng === true });
    },
    renderDeltaForTest(sceneDelta, options = {}) {
      deltaScene = applySceneDelta(deltaScene, sceneDelta);
      currentScene = deltaScene;
      currentDamageRects = Array.isArray(options.damageRects) ? options.damageRects : [];
      currentDamageCount = typeof options.damageCount === 'number' ? options.damageCount : currentDamageRects.length;
      return renderFrame(options.frameNumber ?? 0, { encodePng: options.encodePng === true });
    },
  };
}
