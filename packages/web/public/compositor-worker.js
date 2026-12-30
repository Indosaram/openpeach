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
    st.borderWidth || 0,
    st.borderColor || '',
    st.shadowColor || '',
    st.shadowRadius ?? null,
    st.shadowOffsetX ?? null,
    st.shadowOffsetY ?? null,
    st.objectFit || '',
    st.color || '',
    st.fontFamily || '',
    st.fontSize || 0,
    st.fontWeight || '',
    st.textAlign || '',
    st.lineHeight || 0,
    st.letterSpacing ?? null,
    st.maxLines || 0,
    st.ellipsis || '',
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
    previous.set(rec.key, rec);
    for (let i = 0; i < rec.kids.length; i++) forget(rec.kids[i]);
  }

  function walk(node, isRoot, parentKey, path, ancestorMatrix, ancestorClip, prev, prevWasClippedOut) {
    if (!node || (node.style && node.style.hidden === true)) return;
    const r = node.presentationRect || node.modelRect;
    if (!r) return;

    if (
      prev &&
      prev.node === node &&
      prev.steady &&
      prev.isRoot === isRoot &&
      prev.parentKey === parentKey &&
      prev.path === path &&
      prev.hitboxes === showHitboxes &&
      sameMatrix(prev.ancestorMatrix, ancestorMatrix) &&
      sameRect(prev.ancestorClip, ancestorClip)
    ) {
      return prev;
    }

    const mv = movedSceneOrigins.get(node);
    const isMovedFromPrev =
      Boolean(
        mv &&
          prev &&
          mv.from === prev.node &&
          prev.isRoot === isRoot &&
          prev.parentKey === parentKey &&
          prev.path === path &&
          prev.hitboxes === showHitboxes &&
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
      if (prev.allClippedOut && clippedOutNow) {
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
          kids: prev.kids,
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
      (isMovedFromPrev ||
        (prev.width === r.width && prev.height === r.height && sharesContent(prev.node, node)));
    // Invariants 1 & 3: local visual outsets projected through ancestor transforms & clipped by ancestor clips
    const localVisual = sameContent ? prev.localVisual : computeLocalVisualBounds(node, r);
    const rawWorldBounds = transformRect2D(worldMatrix, localVisual);
    const clippedWorldBounds = ancestorClip ? intersectRects(rawWorldBounds, ancestorClip) : rawWorldBounds;
    const glassSigma = sameContent ? prev.glassSigma : getGlassBlurSigma(node);
    const vec = sameContent ? prev.vec : vectorOf(node);
    const vecPrev = prev || (vec && prevRoot ? findPrevRecordByKey(prevRoot, nodeKey) : null);
    const { vecKey, changing } = sameContent ? prev : vectorContentKey(vec, vecPrev);
    const localContentHash = sameContent ? prev.localContentHash : computeLocalContentKey(node, r, isRoot, vecKey);
    const textChanging =
      !sameContent &&
      !changing &&
      Boolean(prev && prev.node !== node && prev.node.type === 'Text' && node.type === 'Text' && prev.node.text !== node.text);
    const frameKey = { key: localContentHash, changing, skipPicture: textChanging, reach: null };
    frameContentKeys.set(node, frameKey);

    const st = node.style || {};
    const ownClips = st.overflow === 'hidden' || st.overflow === 'scroll' || Boolean(st.masksToBounds);
    const rec = {
      key: nodeKey,
      parentKey,
      isRoot,
      node,
      path,
      width: r.width,
      height: r.height,
      hitboxes: showHitboxes,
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
    current.set(nodeKey, rec);
    if (glassSigma > 0 && clippedWorldBounds) {
      glassLayers.push(rec);
    }

    const childAncestorMatrix = mulMatrix2D(worldMatrix, [1, 0, -r.x, 0, 1, -r.y]);
    let childClip = ancestorClip;
    if (ownClips) {
      const ownClipWorld = transformRect2D(worldMatrix, { x: 0, y: 0, width: r.width, height: r.height });
      childClip = childClip ? intersectRects(childClip, ownClipWorld) : ownClipWorld;
    }

    const children = ensureMovedChildren(node);
    const prevKids = prev ? prev.kids : [];
    const kidsWereClippedOut = prevWasClippedOut || Boolean(prev && prev.allClippedOut);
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
    // Where the subtree can paint; null when some of it is not a recorded picture, or steps a spring as it paints.
    let reach =
      isRoot || changing || node.spring || (sameContent ? !prev.steady : Boolean(getGlassConfig(node))) || hasPerspective ? null : rawWorldBounds;
    for (let i = 0; i < children.length; i++) {
      const childPath = `${path}.${i}`;
      const prevKid = prevKids.length > 0 ? prevKidOf(children[i], childPath, i) : undefined;
      const kid = walk(
        children[i],
        false,
        nodeKey,
        childPath,
        childAncestorMatrix,
        childClip,
        prevKid,
        kidsWereClippedOut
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
          previous.delete(pk.key);
          previous.set(pk.key, pk);
        }
        for (let i = 0; i < rec.kids.length; i++) {
          const ckRec = rec.kids[i];
          current.delete(ckRec.key);
          current.set(ckRec.key, ckRec);
        }
      } else {
        for (let i = 0; i < changedInPlace.length; i++) {
          const pk = changedInPlace[i];
          previous.set(pk.key, pk);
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

  const root = walk(rootNode, true, null, '0', IDENTITY_MATRIX_2D, viewportRect, prevRoot, false);
  if (root && root !== prevRoot) {
    if (prevRoot) previous.set(prevRoot.key, prevRoot);
    current.set(root.key, root);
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
  // A node painted on its own, outside a frame, has no collected key.
  const key = frameKey ? frameKey.key : computeLocalContentKey(node, r, isRoot, vectorContentKey(vectorOf(node), null).vecKey);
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

function layoutTextStyleExtras(st, fontSize) {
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

// On-demand OFL CJK font fallback (Noto Sans KR / Noto Sans JP) triggered lazily when
// CJK codepoints (U+3000-U+9FFF, U+AC00-U+D7AF) are encountered in browser CanvasKit.
const WORKER_CJK_FONT_SPECS = {
  kr: {
    filename: 'NotoSansKR-Variable.ttf',
    url: 'https://raw.githubusercontent.com/google/fonts/4efc2774c63917927efe769ca845def6bd6debae/ofl/notosanskr/NotoSansKR%5Bwght%5D.ttf',
    sha256: '194018e6b2b293a7964f037b25c0249ce1418bc9ab3c971060a03aa57861e252',
    families: ['Noto Sans KR', 'Apple SD Gothic Neo'],
  },
  jp: {
    filename: 'NotoSansJP-Variable.ttf',
    url: 'https://raw.githubusercontent.com/google/fonts/295d98a7a0c17c68f1341eaeea354e7960ea70d3/ofl/notosansjp/NotoSansJP%5Bwght%5D.ttf',
    sha256: 'c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f',
    families: ['Noto Sans JP', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN'],
  },
};
const workerLoadedCjkScripts = new Set();
const workerFailedCjkScripts = new Set();
const workerInflightCjkScripts = new Map();

function detectWorkerCjkScripts(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  let needsKr = false;
  let needsJp = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0xac00 && code <= 0xd7af) || (code >= 0x3130 && code <= 0x318f)) {
      needsKr = true;
    } else if (code >= 0x3000 && code <= 0x9fff) {
      needsJp = true;
    }
    if (needsKr && needsJp) break;
  }
  const scripts = [];
  if (needsKr) scripts.push('kr');
  if (needsJp) scripts.push('jp');
  return scripts;
}

async function verifyWorkerSha256(buf, expectedHex) {
  if (!expectedHex || !globalThis.crypto || !globalThis.crypto.subtle) return true;
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
    const actualHex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return actualHex === expectedHex.toLowerCase();
  } catch {
    return false;
  }
}

function ensureWorkerCjkFonts(text) {
  if (!skiaFontProvider) return;
  const scripts = detectWorkerCjkScripts(text);
  for (const script of scripts) {
    if (
      workerLoadedCjkScripts.has(script) ||
      workerFailedCjkScripts.has(script) ||
      workerInflightCjkScripts.has(script)
    ) {
      continue;
    }
    const spec = WORKER_CJK_FONT_SPECS[script];
    if (!spec) continue;
    const configuredCjk =
      assetOverrides && assetOverrides.cjkFonts && typeof assetOverrides.cjkFonts[script] === 'string'
        ? assetOverrides.cjkFonts[script]
        : null;
    const urls = configuredCjk
      ? [resolveAssetUrl(configuredCjk), spec.url]
      : [resolveAssetUrl('fonts/' + spec.filename), spec.url];
    const p = (async () => {
      try {
        for (const url of urls) {
          try {
            const resp = await fetch(url);
            if (!resp || !resp.ok) continue;
            const buf = await resp.arrayBuffer();
            if (!buf || buf.byteLength < 12) continue;
            if (url === spec.url) {
              const ok = await verifyWorkerSha256(buf, spec.sha256);
              if (!ok) continue;
            }
            if (skiaFontProvider) {
              for (const fam of spec.families) {
                skiaFontProvider.registerFont(buf, fam);
              }
              workerLoadedCjkScripts.add(script);
              return true;
            }
          } catch {
            // Try next candidate URL; gracefully fall back if offline
          }
        }
        workerFailedCjkScripts.add(script);
        return false;
      } catch {
        workerFailedCjkScripts.add(script);
        return false;
      } finally {
        workerInflightCjkScripts.delete(script);
      }
    })();
    workerInflightCjkScripts.set(script, p);
    p.catch(() => {});
  }
}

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
      const skImage = getRegisteredSkImage(ck, op.imageId);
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

function paintNodeLocalContentSkia(ck, skCanvas, node, r, isRoot) {
  const st = node.style || {};
  const radius = st.borderRadius || 0;
  const glassCfg = getGlassConfig(node);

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
          let dstRect = ck.LTRBRect(0, 0, r.width, r.height);
          const fitMode = node.contentMode || st.contentMode || st.objectFit || 'fill';
          if (fitMode === 'cover' && iw > 0 && ih > 0 && r.width > 0 && r.height > 0) {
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
          } else if (fitMode === 'contain' && iw > 0 && ih > 0 && r.width > 0 && r.height > 0) {
            const scale = Math.min(r.width / iw, r.height / ih);
            const drawW = iw * scale;
            const drawH = ih * scale;
            const dx = (r.width - drawW) / 2;
            const dy = (r.height - drawH) / 2;
            dstRect = ck.LTRBRect(dx, dy, dx + drawW, dy + drawH);
          }
          skCanvas.drawImageRect(
            skImg,
            srcRect,
            dstRect,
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
        let alignShift = 0;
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
            const hasNonAscii = /[^\x00-\x7f]/.test(display);
            let cjkOrder = ['Noto Sans KR', 'Noto Sans JP'];
            if (hasNonAscii) {
              ensureWorkerCjkFonts(display);
              const cjkInfo = detectWorkerCjkScripts(display);
              if (cjkInfo.needsJapanese && !cjkInfo.needsKorean) {
                cjkOrder = ['Noto Sans JP', 'Noto Sans KR'];
              }
            }
            const baseFamilies = st.fontFamily
              ? [st.fontFamily, 'SF Pro', 'sans-serif', ...cjkOrder]
              : ['SF Pro', 'SF Pro Text', 'sans-serif', ...cjkOrder];
            const textFeatures =
              typeof st.fontTraits === 'number' && (st.fontTraits & 2) !== 0
                ? [{ name: 'tnum', value: 1 }]
                : undefined;
            const styleExtras = layoutTextStyleExtras(st, fontSize);
            const pStyle = new ck.ParagraphStyle({
              textAlign: skiaTextAlign(ck, st.textAlign),
              maxLines: st.maxLines || undefined,
              ellipsis: st.ellipsis || (st.maxLines ? '…' : undefined),
              textStyle: {
                color: skiaColor(ck, isPlaceholder ? '#8E8E93' : st.color || '#1C1C1E', [0.11, 0.11, 0.118, 1]),
                fontFamilies: baseFamilies,
                fontSize,
                fontStyle: { weight: skiaFontWeight(ck, st.fontWeight) },
                ...styleExtras,
                ...(textFeatures ? { fontFeatures: textFeatures } : {}),
                heightMultiplier: heightMult,
                halfLeading: heightMult !== undefined,
              },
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
                  ? [runSt.fontFamily, 'SF Pro', 'sans-serif', ...cjkOrder]
                  : ['SF Pro', 'SF Pro Text', 'sans-serif', ...cjkOrder];
                builder.pushStyle(
                  new ck.TextStyle({
                    color: skiaColor(ck, run.color || st.color || '#1C1C1E', [0.11, 0.11, 0.118, 1]),
                    fontFamilies: runFamilies,
                    fontSize: runSize,
                    fontStyle: { weight: skiaFontWeight(ck, runSt.fontWeight) },
                    ...layoutTextStyleExtras(runSt, runSize),
                    ...(textFeatures ? { fontFeatures: textFeatures } : {}),
                    heightMultiplier: heightMult,
                    halfLeading: heightMult !== undefined,
                  })
                );
                builder.addText(run.text || '');
                builder.pop();
              }
            } else if (hasNonAscii && /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]/.test(display)) {
              const cjkRe = /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]+|[^\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]+/g;
              let m;
              while ((m = cjkRe.exec(display)) !== null) {
                const seg = m[0];
                if (/[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]/.test(seg[0])) {
                  const explicitKern =
                    typeof st.letterSpacing === 'number' && Number.isFinite(st.letterSpacing)
                      ? st.letterSpacing
                      : undefined;
                  builder.pushStyle(
                    new ck.TextStyle({
                      color: skiaColor(ck, isPlaceholder ? '#8E8E93' : st.color || '#1C1C1E', [0.11, 0.11, 0.118, 1]),
                      fontFamilies: baseFamilies,
                      fontSize,
                      fontStyle: { weight: skiaFontWeight(ck, st.fontWeight) },
                      fontVariations: styleExtras.fontVariations,
                      ...(explicitKern !== undefined ? { letterSpacing: explicitKern } : {}),
                      ...(textFeatures ? { fontFeatures: textFeatures } : {}),
                      heightMultiplier: heightMult,
                      halfLeading: heightMult !== undefined,
                    })
                  );
                  builder.addText(seg);
                  builder.pop();
                } else {
                  builder.addText(seg);
                }
              }
            } else {
              builder.addText(display);
            }
            paragraph = builder.build();
            paragraph.layout(innerW);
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
            const isVerticallyCentered =
              node.type === 'TextInput' || (node.props && node.props.textVerticalAlign === 'center');
            yPos = isVerticallyCentered ? padT + Math.max(0, (innerH - paraH) / 2) : padT;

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

function paintNodeSkia(ck, skCanvas, node, isRoot, path, dt, plainMatrix = true) {
  if (!node || (node.style && node.style.hidden === true)) return;
  if (isOutsideFramePaint(node)) return;
  const r = node.presentationRect || node.modelRect;
  if (!r) return;

  const tr = resolveNodeTransform(node, node.testID || path, dt);
  const opacity = tr.opacity ?? 1;
  if (opacity <= 0.001) return;

  const st = node.style || {};
  const radius = st.borderRadius || 0;

  let opacityPaint = null;
  const usedOpacityLayer = opacity < 0.999;

  try {
    if (usedOpacityLayer) {
      opacityPaint = new ck.Paint();
      opacityPaint.setAlphaf(Math.max(0, Math.min(1, opacity)));
      skCanvas.saveLayer(opacityPaint);
    }

    const children = ensureMovedChildren(node);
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

    if (nextPlain && children.length === 0) {
      const hasOffset = r.x !== 0 || r.y !== 0;
      if (hasOffset) skCanvas.translate(r.x, r.y);
      const cachedPicture = getOrRecordLocalSkPicture(ck, node, r, isRoot);
      if (cachedPicture && typeof skCanvas.drawPicture === 'function') {
        skCanvas.drawPicture(cachedPicture);
      } else {
        paintNodeLocalContentSkia(ck, skCanvas, node, r, isRoot);
      }
      if (hasOffset) skCanvas.translate(-r.x, -r.y);
    } else {
      skCanvas.save();
      applyPresentationTransform(skCanvas, r, tr);

      // Invariant 6: Replay cached local-space SkPicture when available (transform/opacity independent)
      const cachedPicture = getOrRecordLocalSkPicture(ck, node, r, isRoot);
      if (cachedPicture && typeof skCanvas.drawPicture === 'function') {
        skCanvas.drawPicture(cachedPicture);
      } else {
        paintNodeLocalContentSkia(ck, skCanvas, node, r, isRoot);
      }

      if (children.length > 0) {
        // Children keep root-space rects but inherit this node's transform (about its anchor):
        // undo only the local origin shift so the canvas maps root space through the parent matrix.
        skCanvas.translate(-r.x, -r.y);
        if (st.overflow === 'hidden' || st.overflow === 'scroll') {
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
            if (ch && !isOutsideFramePaint(ch)) paintNodeSkia(ck, skCanvas, ch, false, `${path}.${i}`, dt, nextPlain);
          }
          skCanvas.restore();
        } else {
          for (let i = 0; i < children.length; i++) {
            const ch = children[i];
            if (ch && !isOutsideFramePaint(ch)) paintNodeSkia(ck, skCanvas, ch, false, `${path}.${i}`, dt, nextPlain);
          }
        }
      }

      skCanvas.restore();
    }

    if (usedOpacityLayer) {
      skCanvas.restore();
    }
  } finally {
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
      skCanvas.clear(ck.Color4f(0.86, 0.91, 0.98, 1.0));
    } else {
      skCanvas.clear(ck.Color4f(0.86, 0.91, 0.98, 1.0));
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
      // Fallback: WebGPU -> OffscreenCanvas 2D
      const gpuReady = await initWebGPU(targetCanvas);
      if (myGen !== initGeneration) return;
      if (!gpuReady) {
        ctx = targetCanvas.getContext('2d');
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
