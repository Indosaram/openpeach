/**
 * @openpeach/web — SceneTree Layout Inspector, Live FPS/p95 HUD,
 * Device Toolbar Presets, and Pure-SVG QR Code Generator.
 *
 * 100% browser-safe, zero external dependencies, works identically in both
 * Live Simulator mode and Static (Offline) export mode.
 */

import {
  DEVICE_PRESETS,
  REFERENCE_DEVICE_METRICS,
  type DevicePreset,
  type DevicePresetId,
  type ReferenceDeviceMetrics,
  type SafeAreaInsets,
} from '../../core/src/device-presets.ts';

export type { SafeAreaInsets };

export type DeviceOrientation = 'portrait' | 'landscape';

export interface DeviceToolbarPreset {
  id: 'iphone-16-pro' | 'iphone-se' | 'ipad-air' | 'pixel-9';
  /** Closest core simulator preset ID for runtime layout sync. */
  runtimePresetId: DevicePresetId;
  /** The device a runtime lays the app out for: the core preset with this entry's own metrics. */
  device: DevicePreset;
  name: string;
  shortLabel: string;
  width: number;
  height: number;
  scale: number;
  safeArea: SafeAreaInsets;
  /** Safe-area insets of the same device rotated to landscape. */
  safeAreaLandscape: SafeAreaInsets;
  hasDynamicIsland: boolean;
  hasHomeIndicator: boolean;
  cornerRadius: number;
}

export type DesktopToolbarPresetId = 'macos-desktop' | 'windows-desktop';

export interface DesktopToolbarPreset {
  id: DesktopToolbarPresetId;
  runtimePresetId: DesktopToolbarPresetId;
  formFactor: 'desktop';
  name: string;
  shortLabel: string;
  width: number;
  height: number;
  scale: number;
  safeArea: SafeAreaInsets;
  safeAreaLandscape: SafeAreaInsets;
  hasDynamicIsland: false;
  hasHomeIndicator: false;
  cornerRadius: number;
  titleBarHeight: number;
}

export interface OrientedDevicePreset extends DeviceToolbarPreset {
  orientation: DeviceOrientation;
}

function toolbarPreset(
  id: DeviceToolbarPreset['id'],
  name: string,
  runtimePresetId: DevicePresetId,
  metrics: ReferenceDeviceMetrics,
  hasDynamicIsland: boolean
): DeviceToolbarPreset {
  const core = DEVICE_PRESETS[runtimePresetId];
  return {
    id,
    runtimePresetId,
    device: {
      ...core,
      ...metrics,
      cutout:
        core.cutout.kind === 'dynamic-island' && !hasDynamicIsland
          ? { kind: 'none', left: 0, width: 0, height: 0, top: 0, borderRadius: 0 }
          : core.cutout,
      homeIndicator:
        metrics.homeIndicatorHeight > 0
          ? core.homeIndicator
          : { kind: 'none', width: 0, height: 0, bottom: 0, borderRadius: 0 },
    },
    name,
    shortLabel: `${name} (${Math.round(metrics.width)}×${Math.round(metrics.height)} @${metrics.scale}x)`,
    width: metrics.width,
    height: metrics.height,
    scale: metrics.scale,
    safeArea: { ...metrics.safeArea },
    safeAreaLandscape: { ...metrics.safeAreaLandscape },
    hasDynamicIsland,
    hasHomeIndicator: metrics.homeIndicatorHeight > 0,
    cornerRadius: metrics.cornerRadius,
  };
}

/**
 * Toolbar devices. Metrics come from the core device presets (or, for devices without a runtime
 * preset, `REFERENCE_DEVICE_METRICS`); toolbar IDs are kept stable for dashboard URLs.
 */
export const DEVICE_TOOLBAR_PRESETS: readonly DeviceToolbarPreset[] = [
  // iPhone 16 Pro and 17 Pro share one Xcode display profile (1206x2622 @3x, corner radius 62); the
  // entry keeps its 'iphone-16-pro' ID for dashboard URLs but is the core iPhone 17 Pro preset.
  toolbarPreset(
    'iphone-16-pro',
    DEVICE_PRESETS['iphone-17-pro'].name,
    'iphone-17-pro',
    DEVICE_PRESETS['iphone-17-pro'],
    DEVICE_PRESETS['iphone-17-pro'].cutout.kind === 'dynamic-island'
  ),
  toolbarPreset('iphone-se', 'iPhone SE', 'iphone-17-pro', REFERENCE_DEVICE_METRICS['iphone-se-3'], false),
  toolbarPreset('ipad-air', 'iPad Air', 'ipad-pro-11', REFERENCE_DEVICE_METRICS['ipad-air-11'], false),
  toolbarPreset(
    'pixel-9',
    DEVICE_PRESETS['pixel-9'].name,
    'pixel-9',
    DEVICE_PRESETS['pixel-9'],
    DEVICE_PRESETS['pixel-9'].cutout.kind === 'dynamic-island'
  ),
];

function desktopToolbarPreset(id: DesktopToolbarPresetId): DesktopToolbarPreset {
  const preset = DEVICE_PRESETS[id];
  return {
    id,
    runtimePresetId: id,
    formFactor: 'desktop',
    name: preset.name,
    shortLabel: `${preset.name} (${Math.round(preset.width)}×${Math.round(preset.height)} @${preset.scale}x)`,
    width: preset.width,
    height: preset.height,
    scale: preset.scale,
    safeArea: { ...preset.safeArea },
    safeAreaLandscape: { ...preset.safeAreaLandscape },
    hasDynamicIsland: false,
    hasHomeIndicator: false,
    cornerRadius: preset.cornerRadius,
    titleBarHeight: preset.statusBarHeight,
  };
}

/**
 * Desktop window presets appended dynamically to `#device-selector` for Tauri
 * and other desktop-capable targets. Kept separate from `DEVICE_TOOLBAR_PRESETS`
 * so the 4-entry mobile toolbar contract stays unchanged.
 */
export const DESKTOP_TOOLBAR_PRESETS: readonly DesktopToolbarPreset[] = [
  desktopToolbarPreset('macos-desktop'),
  desktopToolbarPreset('windows-desktop'),
];

export function isDesktopDevicePreset(id?: string | null): boolean {
  if (!id) return false;
  const normalized = id.trim().toLowerCase();
  return DESKTOP_TOOLBAR_PRESETS.some((p) => p.id === normalized);
}

export function resolveDesktopToolbarPreset(id?: string | null): DesktopToolbarPreset | null {
  if (!id) return null;
  const normalized = id.trim().toLowerCase();
  return DESKTOP_TOOLBAR_PRESETS.find((p) => p.id === normalized) ?? null;
}

export function resolveToolbarPreset(id?: string | null): DeviceToolbarPreset {
  if (!id) return DEVICE_TOOLBAR_PRESETS[0]!;
  const normalized = id.trim().toLowerCase();
  const exact = DEVICE_TOOLBAR_PRESETS.find((p) => p.id === normalized);
  if (exact) return exact;
  if (normalized === 'iphone-17-pro') return DEVICE_TOOLBAR_PRESETS[0]!;
  if (normalized === 'ipad-pro-11') return DEVICE_TOOLBAR_PRESETS[2]!;
  return DEVICE_TOOLBAR_PRESETS[0]!;
}

export function getOrientedPreset(
  presetOrId: string | DeviceToolbarPreset,
  orientation: DeviceOrientation = 'portrait'
): OrientedDevicePreset {
  const base = typeof presetOrId === 'string' ? resolveToolbarPreset(presetOrId) : presetOrId;
  if (orientation !== 'landscape') {
    return {
      ...base,
      safeArea: { ...base.safeArea },
      safeAreaLandscape: { ...base.safeAreaLandscape },
      orientation: 'portrait',
    };
  }
  return {
    ...base,
    width: base.height,
    height: base.width,
    safeArea: { ...base.safeAreaLandscape },
    safeAreaLandscape: { ...base.safeAreaLandscape },
    orientation: 'landscape',
  };
}

// ============================================================================
// SceneTree Hit-Testing for Layout Inspector
// ============================================================================

export interface BoxEdges {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface InspectorStyleMetadata {
  backgroundColor?: string;
  color?: string;
  fontSize?: number;
  fontWeight?: string | number;
  borderRadius?: number;
  borderColor?: string;
  borderWidth?: number;
  opacity?: number;
}

export interface HitTestNodeResult {
  id: string;
  type: string;
  testID?: string | null;
  text: string | null;
  label: string | null;
  aria?: Record<string, unknown>;
  props?: Record<string, unknown>;
  frame: { x: number; y: number; width: number; height: number };
  padding: BoxEdges;
  margin: BoxEdges;
  style: InspectorStyleMetadata;
  ancestorPath: string[];
  depth: number;
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function extractFrame(
  node: Record<string, any>
): { x: number; y: number; width: number; height: number } | null {
  const f =
    node.presentationRect ??
    node.modelRect ??
    node.frame ??
    node.bounds ??
    node.rect ??
    node.layout;
  if (f && typeof f === 'object') {
    const x = asFiniteNumber(f.x ?? f.left, Number.NaN);
    const y = asFiniteNumber(f.y ?? f.top, Number.NaN);
    const width = asFiniteNumber(f.width ?? f.w, Number.NaN);
    const height = asFiniteNumber(f.height ?? f.h, Number.NaN);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height)) {
      return { x, y, width, height };
    }
  }
  if (
    typeof node.x === 'number' &&
    typeof node.y === 'number' &&
    typeof node.width === 'number' &&
    typeof node.height === 'number'
  ) {
    return {
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
    };
  }
  return null;
}

function extractEdges(style: Record<string, any>, prefix: 'padding' | 'margin'): BoxEdges {
  const base = asFiniteNumber(style[prefix], 0);
  const vertical = asFiniteNumber(style[`${prefix}Vertical`], base);
  const horizontal = asFiniteNumber(style[`${prefix}Horizontal`], base);
  return {
    top: asFiniteNumber(style[`${prefix}Top`], vertical),
    right: asFiniteNumber(style[`${prefix}Right`], horizontal),
    bottom: asFiniteNumber(style[`${prefix}Bottom`], vertical),
    left: asFiniteNumber(style[`${prefix}Left`], horizontal),
  };
}

function extractStyleMetadata(node: Record<string, any>): InspectorStyleMetadata {
  const s = (node.style && typeof node.style === 'object' ? node.style : {}) as Record<string, any>;
  const out: InspectorStyleMetadata = {};
  if (typeof s.backgroundColor === 'string') out.backgroundColor = s.backgroundColor;
  if (typeof s.color === 'string') out.color = s.color;
  if (typeof s.fontSize === 'number' && Number.isFinite(s.fontSize)) out.fontSize = s.fontSize;
  if (typeof s.fontWeight === 'string' || typeof s.fontWeight === 'number') {
    out.fontWeight = s.fontWeight;
  }
  if (typeof s.borderRadius === 'number' && Number.isFinite(s.borderRadius)) {
    out.borderRadius = s.borderRadius;
  }
  if (typeof s.borderColor === 'string') out.borderColor = s.borderColor;
  if (typeof s.borderWidth === 'number' && Number.isFinite(s.borderWidth)) {
    out.borderWidth = s.borderWidth;
  }
  if (typeof s.opacity === 'number' && Number.isFinite(s.opacity)) {
    out.opacity = s.opacity;
  }
  return out;
}

function formatAncestorSegment(node: Record<string, any>): string {
  const type = typeof node.type === 'string' && node.type.trim() ? node.type : 'Node';
  const id =
    (typeof node.id === 'string' && node.id.trim()) ||
    (typeof node.testID === 'string' && node.testID.trim()) ||
    '';
  const text = typeof node.text === 'string' && node.text.trim() ? node.text.trim() : '';
  if (id && id !== type) return `${type}#${id}`;
  if (text) {
    const short = text.length > 20 ? `${text.slice(0, 19)}…` : text;
    return `${type}("${short}")`;
  }
  return type;
}

/**
 * Hit-tests a SceneTree at logical canvas coordinates `(x, y)` and returns the
 * deepest matching node (preferring topmost z-order among siblings), or `null`
 * if `(x, y)` misses all nodes or the input is malformed.
 */
export function hitTestSceneTree(
  sceneTree: unknown,
  x: number,
  y: number
): HitTestNodeResult | null {
  if (!sceneTree || typeof sceneTree !== 'object') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  const root = sceneTree as Record<string, any>;
  // Support wrapper payloads `{ root: SceneNode }` or `{ scene: SceneNode }`
  const startNode =
    root.root && typeof root.root === 'object'
      ? (root.root as Record<string, any>)
      : root.scene && typeof root.scene === 'object'
        ? (root.scene as Record<string, any>)
        : root;

  const pathStack: Record<string, any>[] = [];

  function walk(
    node: Record<string, any>,
    depth: number,
    scrollOffsetX: number,
    scrollOffsetY: number
  ): HitTestNodeResult | null {
    if (!node || typeof node !== 'object') return null;

    const style = (node.style && typeof node.style === 'object' ? node.style : null) as Record<
      string,
      any
    > | null;
    if (style?.opacity === 0 || node.visible === false || node.hidden === true) {
      return null;
    }

    const rawFrame = extractFrame(node);
    let fx = 0;
    let fy = 0;
    let fw = 0;
    let fh = 0;
    let hasFrame = false;
    if (rawFrame) {
      fx = rawFrame.x - scrollOffsetX;
      fy = rawFrame.y - scrollOffsetY;
      fw = rawFrame.width;
      fh = rawFrame.height;
      hasFrame = true;
    }

    const insideSelf =
      hasFrame && fw > 0 && fh > 0 && x >= fx && x <= fx + fw && y >= fy && y <= fy + fh;

    const clipsChildren =
      style?.overflow === 'hidden' ||
      style?.overflow === 'scroll' ||
      style?.masksToBounds === true ||
      node.masksToBounds === true ||
      (node.type === 'ScrollView' && style?.overflow !== 'visible');
    if (clipsChildren && hasFrame && !insideSelf) {
      return null;
    }

    // Search children in reverse paint order so topmost sibling wins
    const children = Array.isArray(node.children) ? node.children : null;
    if (children && children.length > 0) {
      pathStack.push(node);
      const childScrollX = scrollOffsetX + asFiniteNumber(node.scrollOffsetX, 0);
      const childScrollY = scrollOffsetY + asFiniteNumber(node.scrollOffsetY, 0);
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i];
        if (!child || typeof child !== 'object') continue;
        const hit = walk(child as Record<string, any>, depth + 1, childScrollX, childScrollY);
        if (hit) {
          pathStack.pop();
          return hit;
        }
      }
      pathStack.pop();
    }

    if (!insideSelf || !hasFrame) {
      return null;
    }

    const ancestorPath = new Array<string>(pathStack.length + 1);
    for (let i = 0; i < pathStack.length; i++) {
      ancestorPath[i] = formatAncestorSegment(pathStack[i]!);
    }
    ancestorPath[pathStack.length] = formatAncestorSegment(node);

    const resolvedStyle = style ?? {};
    const aria: Record<string, unknown> = {};
    if (typeof node.accessibilityRole === 'string') aria.role = node.accessibilityRole;
    if (typeof node.accessibilityLabel === 'string') aria.label = node.accessibilityLabel;
    if (typeof node.accessibilityHint === 'string') aria.hint = node.accessibilityHint;
    if (node.accessibilityState && typeof node.accessibilityState === 'object') {
      aria.state = node.accessibilityState;
    }
    const props: Record<string, unknown> = {};
    if (typeof node.placeholder === 'string') props.placeholder = node.placeholder;
    if (typeof node.value === 'string' || typeof node.value === 'number' || typeof node.value === 'boolean') {
      props.value = node.value;
    }
    if (typeof node.disabled === 'boolean') props.disabled = node.disabled;
    if (typeof node.source === 'string') props.source = node.source;

    return {
      id:
        (typeof node.id === 'string' && node.id) ||
        (typeof node.testID === 'string' && node.testID) ||
        `node-${depth}`,
      type: typeof node.type === 'string' && node.type ? node.type : 'Node',
      testID: typeof node.testID === 'string' && node.testID ? node.testID : null,
      text: typeof node.text === 'string' ? node.text : null,
      label:
        typeof node.accessibilityLabel === 'string'
          ? node.accessibilityLabel
          : typeof node.label === 'string'
            ? node.label
            : null,
      aria,
      props,
      frame: { x: fx, y: fy, width: fw, height: fh },
      padding: extractEdges(resolvedStyle, 'padding'),
      margin: extractEdges(resolvedStyle, 'margin'),
      style: extractStyleMetadata(node),
      ancestorPath,
      depth,
    };
  }

  return walk(startNode, 0, 0, 0);
}

// ============================================================================
// Live FPS / Frame Time / p95 Tracker
// ============================================================================

export interface FrameTimeMetrics {
  fps: number;
  lastFrameMs: number;
  avgFrameMs: number;
  p95FrameMs: number;
  sampleCount: number;
}

export class FrameTimeTracker {
  private readonly maxSamples: number;
  private readonly frameDurations: number[] = [];
  private lastTimestampMs: number | null = null;

  constructor(maxSamples = 120) {
    this.maxSamples = Math.max(5, Math.floor(maxSamples));
  }

  /**
   * Records a `requestAnimationFrame` (or monotonic clock) timestamp in ms.
   * Ignores non-finite values and non-positive deltas.
   */
  recordTimestamp(timestampMs: number): FrameTimeMetrics {
    if (!Number.isFinite(timestampMs)) {
      return this.getMetrics();
    }
    if (this.lastTimestampMs !== null) {
      const delta = timestampMs - this.lastTimestampMs;
      if (delta > 0 && delta < 5000) {
        this.pushDuration(delta);
      }
    }
    this.lastTimestampMs = timestampMs;
    return this.getMetrics();
  }

  /**
   * Directly records a frame duration (e.g., compositor renderTimeMs) in ms.
   */
  recordFrameDuration(durationMs: number): FrameTimeMetrics {
    if (Number.isFinite(durationMs) && durationMs > 0) {
      this.pushDuration(durationMs);
    }
    return this.getMetrics();
  }

  private pushDuration(ms: number): void {
    this.frameDurations.push(ms);
    if (this.frameDurations.length > this.maxSamples) {
      this.frameDurations.shift();
    }
  }

  getMetrics(): FrameTimeMetrics {
    const count = this.frameDurations.length;
    if (count === 0) {
      return {
        fps: 0,
        lastFrameMs: 0,
        avgFrameMs: 0,
        p95FrameMs: 0,
        sampleCount: 0,
      };
    }

    const last = this.frameDurations[count - 1]!;
    let sum = 0;
    for (let i = 0; i < count; i++) {
      sum += this.frameDurations[i]!;
    }
    const avg = sum / count;
    const sorted = [...this.frameDurations].sort((a, b) => a - b);
    const p95Index = Math.max(0, Math.min(count - 1, Math.ceil(0.95 * count) - 1));
    const p95 = sorted[p95Index]!;
    const fps = avg > 0 ? Math.min(240, 1000 / avg) : 0;

    return {
      fps: Math.round(fps * 10) / 10,
      lastFrameMs: Math.round(last * 10) / 10,
      avgFrameMs: Math.round(avg * 10) / 10,
      p95FrameMs: Math.round(p95 * 10) / 10,
      sampleCount: count,
    };
  }

  reset(): void {
    this.frameDurations.length = 0;
    this.lastTimestampMs = null;
  }
}

// ============================================================================
// Pure-SVG QR Code Generator (Byte Mode, Error Correction Level L, V1–V6)
// ============================================================================

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecCodewords: number;
  alignmentCenters: number[];
}

// ISO/IEC 18004 Level-L specs for single-block versions 1–6 (up to 134 bytes)
const QR_VERSIONS_L: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewords: 7, alignmentCenters: [] },
  { version: 2, size: 25, dataCodewords: 34, ecCodewords: 10, alignmentCenters: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecCodewords: 15, alignmentCenters: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecCodewords: 20, alignmentCenters: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecCodewords: 26, alignmentCenters: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecCodewords: 18, alignmentCenters: [6, 34] },
];

// GF(256) multiply with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
function gfMul(a: number, b: number): number {
  let res = 0;
  let x = a;
  let y = b;
  for (let i = 0; i < 8; i++) {
    if ((y & 1) !== 0) res ^= x;
    const hi = x & 0x80;
    x = (x << 1) & 0xff;
    if (hi !== 0) x ^= 0x1d;
    y >>= 1;
  }
  return res;
}

function rsGeneratorPoly(degree: number): number[] {
  let poly = [1];
  let root = 1;
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root);
    }
    poly = next;
    root = gfMul(root, 2);
  }
  return poly;
}

function rsComputeRemainder(data: number[], ecLen: number): number[] {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Array<number>(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.shift();
    rem.push(0);
    for (let i = 0; i < ecLen; i++) {
      rem[i] = rem[i]! ^ gfMul(gen[i + 1]!, factor);
    }
  }
  return rem;
}

function buildQrMatrix(payloadBytes: Uint8Array): boolean[][] {
  // Choose smallest version that fits Byte mode header (4 + 8 bits) + payload
  let spec = QR_VERSIONS_L.find((v) => payloadBytes.length + 2 <= v.dataCodewords);
  let bytes = payloadBytes;
  if (!spec) {
    // Truncate deterministically to max V6 capacity if URL is unusually long
    spec = QR_VERSIONS_L[QR_VERSIONS_L.length - 1]!;
    bytes = payloadBytes.subarray(0, spec.dataCodewords - 2);
  }

  const size = spec.size;
  const modules: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false)
  );
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false)
  );

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r]![c] = dark;
    isFunction[r]![c] = true;
  };

  // 1. Finder patterns + separators (top-left, top-right, bottom-left)
  const drawFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = topR + dr;
        const c = leftC + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // 2. Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // 3. Alignment pattern (for versions >= 2)
  if (spec.alignmentCenters.length > 0) {
    for (const cr of spec.alignmentCenters) {
      for (const cc of spec.alignmentCenters) {
        if (isFunction[cr]![cc]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFn(cr + dr, cc + dc, dist !== 1);
          }
        }
      }
    }
  }

  // 4. Reserve format information bits + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  setFn(size - 8, 8, true);

  // 5. Encode Byte-mode bitstream + terminator + padding
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };
  pushBits(0b0100, 4); // Byte mode indicator
  pushBits(bytes.length, 8); // Character count (V1-V9)
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i]!, 8);
  }
  const maxDataBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, maxDataBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i + b]!;
    }
    dataCodewords.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataCodewords.length < spec.dataCodewords) {
    dataCodewords.push(padBytes[padIdx++ % 2]!);
  }

  // 6. Reed-Solomon ECC (Version 6 Level L has 2 blocks of 68 data + 18 ec; V1-V5 have 1 block)
  let allCodewords: number[];
  if (spec.version === 6) {
    const b1 = dataCodewords.slice(0, 68);
    const b2 = dataCodewords.slice(68, 136);
    const ec1 = rsComputeRemainder(b1, 18);
    const ec2 = rsComputeRemainder(b2, 18);
    allCodewords = [];
    for (let i = 0; i < 68; i++) {
      allCodewords.push(b1[i]!, b2[i]!);
    }
    for (let i = 0; i < 18; i++) {
      allCodewords.push(ec1[i]!, ec2[i]!);
    }
  } else {
    const ec = rsComputeRemainder(dataCodewords, spec.ecCodewords);
    allCodewords = [...dataCodewords, ...ec];
  }

  // 7. Place data bits in zigzag order with Mask 0 ((r + c) % 2 === 0)
  let bitIndex = 0;
  const totalBits = allCodewords.length * 8;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = rightCol - j;
        if (isFunction[r]![c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byte = allCodewords[bitIndex >> 3]!;
          dark = ((byte >> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
        // Apply mask pattern 0: invert when (r + c) % 2 === 0
        if ((r + c) % 2 === 0) {
          dark = !dark;
        }
        modules[r]![c] = dark;
      }
    }
    upward = !upward;
  }

  // 8. Write 15-bit format info for ECC Level L (01) + Mask 0 (000) -> 0x77c4
  const FORMAT_L_MASK0 = 0x77c4;
  for (let i = 0; i < 15; i++) {
    const dark = ((FORMAT_L_MASK0 >> i) & 1) === 1;
    // Copy 1 (around top-left finder)
    if (i < 6) {
      modules[8]![i] = dark;
    } else if (i < 8) {
      modules[8]![i + 1] = dark;
    } else if (i === 8) {
      modules[7]![8] = dark;
    } else {
      modules[14 - i]![8] = dark;
    }
    // Copy 2 (top-right + bottom-left)
    if (i < 8) {
      modules[size - 1 - i]![8] = dark;
    } else {
      modules[8]![size - 15 + i] = dark;
    }
  }

  return modules;
}

export interface QrSvgOptions {
  size?: number;
  quietZone?: number;
  fg?: string;
  bg?: string;
}

/**
 * Generates a self-contained, zero-dependency pure-SVG QR code for `url`.
 * Throws if `url` is empty or whitespace-only.
 */
export function generateQrSvg(url: string, options: QrSvgOptions = {}): string {
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('QR input URL must be a non-empty string.');
  }
  const trimmed = url.trim();
  const quietZone = Math.max(2, Math.floor(options.quietZone ?? 4));
  const pixelSize = Math.max(80, Math.floor(options.size ?? 184));
  const fg = options.fg ?? '#0f172a';
  const bg = options.bg ?? '#ffffff';

  const bytes = new TextEncoder().encode(trimmed);
  const matrix = buildQrMatrix(bytes);
  const moduleCount = matrix.length;
  const viewSize = moduleCount + quietZone * 2;

  const rects: string[] = [];
  for (let r = 0; r < moduleCount; r++) {
    const row = matrix[r]!;
    for (let c = 0; c < moduleCount; c++) {
      if (row[c]) {
        rects.push(`<rect x="${c + quietZone}" y="${r + quietZone}" width="1" height="1"/>`);
      }
    }
  }

  const escapedLabel = trimmed
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelSize}" height="${pixelSize}" ` +
    `viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges" role="img" ` +
    `aria-label="QR code for ${escapedLabel}">` +
    `<rect width="${viewSize}" height="${viewSize}" fill="${bg}"/>` +
    `<g fill="${fg}">${rects.join('')}</g>` +
    `</svg>`
  );
}

/**
 * Formats a clean PNG screenshot filename: `openpeach-<app>-<YYYYMMDD-HHmmss>.png`.
 */
export function buildCaptureFilename(appName?: string | null, now = new Date()): string {
  const safeApp = (appName || 'preview')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'preview';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `openpeach-${safeApp}-${stamp}.png`;
}
