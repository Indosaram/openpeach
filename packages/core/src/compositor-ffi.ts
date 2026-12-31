/**
 * OpenPeach Native Skia C++ Compositor FFI Bridge (`bun:ffi` -> `libopenpeach_compositor.{dylib,so}`)
 *
 * Zero-copy C ABI binding for `native/compositor/op_compositor.h`:
 * - `op_comp_commit_and_render` consumes binary `OPCM` buffers directly via `ptr(commitBuf)`
 * - `op_comp_read_pixels` writes RGBA_8888 into a reusable caller-owned `Uint8Array`
 * - `op_comp_encode_png` + `op_comp_free_buf` performs opt-in PNG encoding for snapshot/QA
 * - `op_comp_get_stats` writes fixed-layout `op_comp_stats_t` (136 bytes) directly into
 *   pre-allocated typed arrays (zero per-frame JSON serialization)
 *
 * Browser-safe: lazily loads `bun:ffi` only under the Bun runtime.
 */

import {
  getAllRegisteredSkiaFonts,
  isValidFontPayload,
  onCustomFontRegistryChange,
} from './font-registry.ts';
import { resolveBundledFontsDir } from './package-paths.ts';

export const OP_COMP_STATUS = {
  OK: 0,
  ERR_INVALID_ARG: -1,
  ERR_INVALID_VIEWPORT: -2,
  ERR_INVALID_COMMIT: -3,
  ERR_BUFFER_TOO_SMALL: -4,
  ERR_BACKEND_UNAVAILABLE: -5,
  ERR_RENDER_FAILED: -6,
  ERR_ENCODE_FAILED: -7,
} as const;

export const OP_COMP_BACKEND = {
  AUTO: 0,
  METAL: 1,
  VULKAN: 2,
  EGL: 3,
  CPU: 4,
} as const;
export type OpCompBackendHint = (typeof OP_COMP_BACKEND)[keyof typeof OP_COMP_BACKEND];

export const OP_COMP_FLAG = {
  NONE: 0,
  FORCE_FULL_REPAINT: 1 << 0,
  ENCODE_PNG: 1 << 1,
} as const;

export const OP_COMP_DEFAULT_CACHE_BUDGET_BYTES = 134_217_728; // 128 MB
export const OP_COMP_STATS_BYTE_LENGTH = 136;
export const OP_COMP_PRESENTATION_BYTE_LENGTH = 192;

export const OP_COMP_SV_MAGIC = 0x5653504f; // 'OPSV'
export const OP_COMP_SV_VERSION = 1;
export const OP_COMP_SV_HEADER_BYTES = 32;

export const OP_COMP_SV_OP = {
  IDENTITY: 0,
  AFFINE: 1,
  INTERPOLATE: 2,
} as const;

export const OP_COMP_EXTRAPOLATE = {
  EXTEND: 0,
  CLAMP: 1,
  IDENTITY: 2,
} as const;

export interface NativeLayerPresentation {
  layerId: number;
  activeAnimCount: number;
  opacity: number;
  posX: number;
  posY: number;
  boundsX: number;
  boundsY: number;
  boundsW: number;
  boundsH: number;
  transform: number[];
}

export interface NativeSharedValueBindOptions {
  layerId: number;
  fieldId: number;
  component?: number;
  slotIndex: number;
  opKind?: number;
  scale?: number;
  bias?: number;
  inputRange?: readonly number[];
  outputRange?: readonly number[];
  extrapolateLeft?: number;
  extrapolateRight?: number;
}

export type NativeCompositorBackendName = 'metal' | 'vulkan' | 'egl' | 'cpu' | 'unknown';

export interface NativeCompositorStats {
  structSize: number;
  backendKind: number;
  backendName: NativeCompositorBackendName;
  viewportWidth: number;
  viewportHeight: number;
  surfaceAllocCount: number;
  frameCount: number;
  layerCount: number;
  activeAnimCount: number;
  dirtyRectCount: number;
  fullRepaintCount: number;
  dirtyPixelArea: number;
  viewportPixelArea: number;
  cacheBytes: number;
  cacheBudgetBytes: number;
  pictureCacheHits: number;
  pictureCacheMisses: number;
  lastFrameMs: number;
  lastFrameTimeSec: number;
  commitCount: number;
  lastCommitSeq: number;
  cacheEvictions: number;
  dirtyAreaRatio: number;
}

export interface NativeCompositorCreateOptions {
  width: number;
  height: number;
  scale?: number;
  backend?: NativeCompositorBackendName | 'auto' | OpCompBackendHint;
  cacheBudgetBytes?: number;
}

type FfiPtr = number | bigint;

interface BunFfiModule {
  dlopen: (
    path: string,
    symbols: Record<string, { args: unknown[]; returns: unknown }>
  ) => { symbols: Record<string, unknown> };
  FFIType: {
    void: unknown;
    f32: unknown;
    f64: unknown;
    i32: unknown;
    u32: unknown;
    u64: unknown;
    u8: unknown;
    ptr: unknown;
    cstring: unknown;
  };
  ptr: (buf: ArrayBufferView) => FfiPtr;
  toArrayBuffer: (ptr: FfiPtr, byteOffset?: number, byteLength?: number) => ArrayBuffer;
  suffix: string;
}

interface NodeFsModule {
  existsSync(path: string): boolean;
}

interface NodePathModule {
  resolve(...paths: string[]): string;
  join(...paths: string[]): string;
}

interface NativeCompositorSymbols {
  op_comp_create: (
    width: number,
    height: number,
    scale: number,
    backendHint: number,
    outStatus: FfiPtr
  ) => FfiPtr | null;
  op_comp_destroy: (handle: FfiPtr) => void;
  op_comp_resize: (handle: FfiPtr, width: number, height: number, scale: number) => number;
  op_comp_commit_and_render: (
    handle: FfiPtr,
    commitPtr: FfiPtr | null,
    commitLen: number,
    frameTimeSec: number,
    flags: number
  ) => number;
  op_comp_tick_and_render: (handle: FfiPtr, frameTimeSec: number, flags: number) => number;
  op_comp_read_pixels: (handle: FfiPtr, outPtr: FfiPtr, outCap: number) => number;
  op_comp_encode_png: (handle: FfiPtr, outPngPtrPtr: FfiPtr, outPngLenPtr: FfiPtr) => number;
  op_comp_free_buf: (bufPtr: FfiPtr) => void;
  op_comp_get_stats: (handle: FfiPtr, statsOutPtr: FfiPtr) => number;
  op_comp_backend_name: (backendKind: number) => { toString(): string } | string;
  op_comp_register_image: (
    handle: FfiPtr,
    imageId: number,
    dataPtr: FfiPtr,
    dataLen: number
  ) => number;
  op_comp_register_image_rgba: (
    handle: FfiPtr,
    imageId: number,
    width: number,
    height: number,
    rgbaPtr: FfiPtr,
    rgbaLen: number
  ) => number;
  op_comp_set_layer_backdrop_blur: (
    handle: FfiPtr,
    layerId: number,
    sigma: number,
    tintR: number,
    tintG: number,
    tintB: number,
    tintA: number
  ) => number;
  op_comp_set_layer_gradient: (
    handle: FfiPtr,
    layerId: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    argbColorsPtr: FfiPtr | null,
    positionsPtr: FfiPtr | null,
    count: number
  ) => number;
  op_comp_set_cache_budget: (handle: FfiPtr, budgetBytes: number | bigint) => number;
  op_comp_attach_shared_values: (handle: FfiPtr, sabPtr: FfiPtr, sabByteLen: number) => number;
  op_comp_detach_shared_values: (handle: FfiPtr) => number;
  op_comp_bind_shared_value: (
    handle: FfiPtr,
    layerId: number,
    fieldId: number,
    component: number,
    slotIndex: number,
    opKind: number,
    scale: number,
    bias: number,
    inputRangePtr: FfiPtr | null,
    outputRangePtr: FfiPtr | null,
    rangeCount: number,
    extrapolateLeft: number,
    extrapolateRight: number
  ) => number;
  op_comp_unbind_layer_shared_values: (handle: FfiPtr, layerId: number) => number;
  op_comp_get_presentation_layer: (
    handle: FfiPtr,
    layerId: number,
    frameTimeSec: number,
    outPresPtr: FfiPtr
  ) => number;
  op_comp_cancel_animation: (
    handle: FfiPtr,
    layerId: number,
    keyPtr: FfiPtr | null,
    frameTimeSec: number,
    outPresPtr: FfiPtr | null
  ) => number;
  op_comp_register_font: (
    handle: FfiPtr,
    familyNamePtr: FfiPtr,
    dataPtr: FfiPtr,
    dataLen: number
  ) => number;
  op_comp_clear_fonts: (handle: FfiPtr) => number;
}

let bunFfiModule: BunFfiModule | null = null;
let nodeFsModule: NodeFsModule | null = null;
let nodePathModule: NodePathModule | null = null;
let nativeSymbols: NativeCompositorSymbols | null = null;
let loadedLibPath: string | null = null;
let loadAttempted = false;

function isBunRuntime(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as Record<string, unknown>).Bun !== 'undefined' &&
    typeof (globalThis as Record<string, unknown>).window === 'undefined'
  );
}

function loadBuiltinSync<T>(specifier: string): T | null {
  if (!isBunRuntime()) return null;
  try {
    const req = typeof require === 'function' ? require : null;
    if (req) {
      return req(specifier) as T;
    }
  } catch {
    // Not in Bun/Node environment
  }
  return null;
}

function ensureBunModules(): boolean {
  if (!isBunRuntime()) return false;
  if (!bunFfiModule) {
    bunFfiModule = loadBuiltinSync<BunFfiModule>('bun:' + 'ffi');
  }
  if (!nodeFsModule) {
    nodeFsModule = loadBuiltinSync<NodeFsModule>('node:' + 'fs');
  }
  if (!nodePathModule) {
    nodePathModule = loadBuiltinSync<NodePathModule>('node:' + 'path');
  }
  return Boolean(bunFfiModule && nodeFsModule && nodePathModule);
}

function resolveCandidateLibraryPaths(): string[] {
  if (!ensureBunModules() || !bunFfiModule || !nodePathModule) return [];
  const ext = bunFfiModule.suffix; // 'dylib' on macOS, 'so' on Linux, 'dll' on Windows
  const isWin = typeof process !== 'undefined' && process.platform === 'win32';
  const fileNames = isWin
    ? [`openpeach_compositor.${ext}`, `libopenpeach_compositor.${ext}`]
    : [`libopenpeach_compositor.${ext}`];
  const buildSubdirs = isWin ? ['', 'Release', 'Debug'] : [''];
  const candidates: string[] = [];

  const envPath =
    typeof process !== 'undefined' && process.env ? process.env.OPENPEACH_COMPOSITOR_LIB : undefined;
  if (envPath && envPath.trim().length > 0) {
    candidates.push(envPath.trim());
  }

  const pushBuildCandidates = (baseDir: string) => {
    for (const sub of buildSubdirs) {
      for (const fileName of fileNames) {
        candidates.push(
          sub ? nodePathModule!.join(baseDir, sub, fileName) : nodePathModule!.join(baseDir, fileName)
        );
      }
    }
  };

  try {
    const moduleDir = typeof import.meta?.dir === 'string' ? import.meta.dir : '';
    if (moduleDir) {
      pushBuildCandidates(nodePathModule.resolve(moduleDir, '../../../native/compositor/build'));
      pushBuildCandidates(nodePathModule.resolve(moduleDir, '../../native/compositor/build'));
    }
  } catch {
    // Ignore import.meta.dir unavailable
  }

  try {
    const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '';
    if (cwd) {
      pushBuildCandidates(nodePathModule.resolve(cwd, 'native/compositor/build'));
    }
  } catch {
    // Ignore cwd unavailable
  }

  return Array.from(new Set(candidates));
}

function ensureNativeCompositorLoaded(): NativeCompositorSymbols | null {
  if (nativeSymbols) return nativeSymbols;
  if (loadAttempted) return null;
  loadAttempted = true;

  if (!ensureBunModules() || !bunFfiModule || !nodeFsModule) {
    return null;
  }

  const candidates = resolveCandidateLibraryPaths();
  const libPath = candidates.find((p) => nodeFsModule!.existsSync(p));
  if (!libPath) {
    return null;
  }

  const { dlopen, FFIType } = bunFfiModule;
  try {
    const lib = dlopen(libPath, {
      op_comp_create: {
        args: [FFIType.u32, FFIType.u32, FFIType.f32, FFIType.u32, FFIType.ptr],
        returns: FFIType.ptr,
      },
      op_comp_destroy: {
        args: [FFIType.ptr],
        returns: FFIType.void,
      },
      op_comp_resize: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.f32],
        returns: FFIType.i32,
      },
      op_comp_commit_and_render: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.f64, FFIType.u32],
        returns: FFIType.i32,
      },
      op_comp_tick_and_render: {
        args: [FFIType.ptr, FFIType.f64, FFIType.u32],
        returns: FFIType.i32,
      },
      op_comp_read_pixels: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u64],
        returns: FFIType.i32,
      },
      op_comp_encode_png: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      op_comp_free_buf: {
        args: [FFIType.ptr],
        returns: FFIType.void,
      },
      op_comp_get_stats: {
        args: [FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      op_comp_backend_name: {
        args: [FFIType.u32],
        returns: FFIType.cstring,
      },
      op_comp_register_image: {
        args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u64],
        returns: FFIType.i32,
      },
      op_comp_register_image_rgba: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64],
        returns: FFIType.i32,
      },
      op_comp_set_layer_backdrop_blur: {
        args: [
          FFIType.ptr,
          FFIType.u32,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
        ],
        returns: FFIType.i32,
      },
      op_comp_set_layer_gradient: {
        args: [
          FFIType.ptr,
          FFIType.u32,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.ptr,
          FFIType.ptr,
          FFIType.u32,
        ],
        returns: FFIType.i32,
      },
      op_comp_set_cache_budget: {
        args: [FFIType.ptr, FFIType.u64],
        returns: FFIType.i32,
      },
      op_comp_attach_shared_values: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u64],
        returns: FFIType.i32,
      },
      op_comp_detach_shared_values: {
        args: [FFIType.ptr],
        returns: FFIType.i32,
      },
      op_comp_bind_shared_value: {
        args: [
          FFIType.ptr,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
          FFIType.f64,
          FFIType.f64,
          FFIType.ptr,
          FFIType.ptr,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
        ],
        returns: FFIType.i32,
      },
      op_comp_unbind_layer_shared_values: {
        args: [FFIType.ptr, FFIType.u32],
        returns: FFIType.i32,
      },
      op_comp_get_presentation_layer: {
        args: [FFIType.ptr, FFIType.u32, FFIType.f64, FFIType.ptr],
        returns: FFIType.i32,
      },
      op_comp_cancel_animation: {
        args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.f64, FFIType.ptr],
        returns: FFIType.i32,
      },
      op_comp_register_font: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
        returns: FFIType.i32,
      },
      op_comp_clear_fonts: {
        args: [FFIType.ptr],
        returns: FFIType.i32,
      },
    });
    nativeSymbols = lib.symbols as unknown as NativeCompositorSymbols;
    loadedLibPath = libPath;
    return nativeSymbols;
  } catch {
    nativeSymbols = null;
    loadedLibPath = null;
    return null;
  }
}

function backendHintFromOption(
  backend?: NativeCompositorBackendName | 'auto' | OpCompBackendHint
): OpCompBackendHint {
  if (typeof backend === 'number') return backend;
  switch (backend) {
    case 'metal':
      return OP_COMP_BACKEND.METAL;
    case 'vulkan':
      return OP_COMP_BACKEND.VULKAN;
    case 'egl':
      return OP_COMP_BACKEND.EGL;
    case 'cpu':
      return OP_COMP_BACKEND.CPU;
    default:
      return OP_COMP_BACKEND.AUTO;
  }
}

function backendNameFromKind(kind: number): NativeCompositorBackendName {
  switch (kind) {
    case OP_COMP_BACKEND.METAL:
      return 'metal';
    case OP_COMP_BACKEND.VULKAN:
      return 'vulkan';
    case OP_COMP_BACKEND.EGL:
      return 'egl';
    case OP_COMP_BACKEND.CPU:
      return 'cpu';
    default:
      return 'unknown';
  }
}

function statusName(status: number): string {
  switch (status) {
    case OP_COMP_STATUS.OK:
      return 'OP_COMP_OK';
    case OP_COMP_STATUS.ERR_INVALID_ARG:
      return 'OP_COMP_ERR_INVALID_ARG';
    case OP_COMP_STATUS.ERR_INVALID_VIEWPORT:
      return 'OP_COMP_ERR_INVALID_VIEWPORT';
    case OP_COMP_STATUS.ERR_INVALID_COMMIT:
      return 'OP_COMP_ERR_INVALID_COMMIT';
    case OP_COMP_STATUS.ERR_BUFFER_TOO_SMALL:
      return 'OP_COMP_ERR_BUFFER_TOO_SMALL';
    case OP_COMP_STATUS.ERR_BACKEND_UNAVAILABLE:
      return 'OP_COMP_ERR_BACKEND_UNAVAILABLE';
    case OP_COMP_STATUS.ERR_RENDER_FAILED:
      return 'OP_COMP_ERR_RENDER_FAILED';
    case OP_COMP_STATUS.ERR_ENCODE_FAILED:
      return 'OP_COMP_ERR_ENCODE_FAILED';
    default:
      return `OP_COMP_ERR(${status})`;
  }
}

export function isNativeCompositorAvailable(): boolean {
  return ensureNativeCompositorLoaded() !== null;
}

export function getNativeCompositorLibraryPath(): string | null {
  ensureNativeCompositorLoaded();
  return loadedLibPath;
}

/**
 * Clean lifecycle wrapper around a persistent native Skia compositor session.
 * Owns pre-allocated typed-array FFI scratch buffers (zero per-frame JSON or
 * RGBA heap churn). Always call `destroy()` when done.
 */
const sharedTextEncoder = new TextEncoder();

export class NativeCompositorSession {
  private readonly syms: NativeCompositorSymbols;
  private readonly ffi: BunFfiModule;
  private handle: FfiPtr | null;

  private _width: number;
  private _height: number;
  private _scale: number;
  private _backend: NativeCompositorBackendName = 'unknown';

  // Reusable RGBA pixel buffer for zero-churn readPixels
  private pixelBuf: Uint8Array;
  // Pre-allocated 136-byte aligned buffer for op_comp_stats_t
  private readonly statsBuf: ArrayBuffer;
  private readonly statsU32: Uint32Array;
  private readonly statsF64: Float64Array;
  // Pre-allocated out-pointer scratch for op_comp_encode_png
  private readonly outPngPtrBuf = new BigUint64Array(1);
  private readonly outPngLenBuf = new BigUint64Array(1);
  // Pre-allocated 192-byte buffer for op_comp_presentation_t
  private readonly presBuf = new ArrayBuffer(OP_COMP_PRESENTATION_BYTE_LENGTH);
  private readonly presU32 = new Uint32Array(this.presBuf);
  private readonly presF64 = new Float64Array(this.presBuf);
  // Keep strong reference to attached SharedArrayBuffer view while bound
  private attachedSabView: Uint8Array | null = null;

  private unsubscribeFontListener: (() => void) | null = null;

  constructor(options: NativeCompositorCreateOptions) {
    const syms = ensureNativeCompositorLoaded();
    if (!syms || !bunFfiModule) {
      throw new Error(
        'Native Skia compositor library (libopenpeach_compositor) is unavailable. Run `bun run build:compositor`.'
      );
    }
    this.syms = syms;
    this.ffi = bunFfiModule;

    // Ensure the native Linux FontConfig backend can find OpenPeach's bundled OFL fonts
    // even when invoked from a user project directory outside the repo root.
    if (typeof process !== 'undefined' && process.env && !process.env.OPENPEACH_BUNDLED_FONT_DIR) {
      try {
        const bundledDir = resolveBundledFontsDir();
        if (bundledDir) {
          process.env.OPENPEACH_BUNDLED_FONT_DIR = bundledDir;
        }
      } catch {
        // Ignore bundled font dir resolution failure
      }
    }

    const width = Math.trunc(options.width);
    const height = Math.trunc(options.height);
    const scale = options.scale ?? 1.0;
    const backendHint = backendHintFromOption(options.backend);

    const statusOut = new Int32Array(1);
    const handle = syms.op_comp_create(width, height, scale, backendHint, this.ffi.ptr(statusOut));
    const status = statusOut[0] ?? OP_COMP_STATUS.ERR_RENDER_FAILED;
    if (!handle || status !== OP_COMP_STATUS.OK) {
      throw new Error(
        `op_comp_create(${width}x${height}@${scale}) failed with ${statusName(status)}`
      );
    }

    this.handle = handle;
    this._width = width;
    this._height = height;
    this._scale = scale;
    this.pixelBuf = new Uint8Array(width * height * 4);

    this.statsBuf = new ArrayBuffer(OP_COMP_STATS_BYTE_LENGTH);
    this.statsU32 = new Uint32Array(this.statsBuf);
    this.statsF64 = new Float64Array(this.statsBuf);

    if (options.cacheBudgetBytes !== undefined) {
      this.setCacheBudget(options.cacheBudgetBytes);
    }

    const initialStats = this.getStats();
    this._backend = initialStats.backendName;

    // Sync any custom TTF/OTF fonts already registered in font-registry.ts
    for (const { family, bytes } of getAllRegisteredSkiaFonts()) {
      if (isValidFontPayload(bytes)) {
        this.registerFont(family, bytes);
      }
    }
    this.unsubscribeFontListener = onCustomFontRegistryChange((event) => {
      if (this.handle === null) return;
      if (event.type === 'register' && event.family && event.bytes) {
        if (isValidFontPayload(event.bytes)) {
          this.registerFont(event.family, event.bytes);
        }
      } else if (event.type === 'clear') {
        this.clearFonts();
      }
    });
  }

  get width(): number {
    return this._width;
  }

  get height(): number {
    return this._height;
  }

  get scale(): number {
    return this._scale;
  }

  get backend(): NativeCompositorBackendName {
    return this._backend;
  }

  get isDestroyed(): boolean {
    return this.handle === null;
  }

  private requireHandle(): FfiPtr {
    if (this.handle === null) {
      throw new Error('NativeCompositorSession has already been destroyed');
    }
    return this.handle;
  }

  /**
   * Zero-copy OPCM commit + render directly from `commitBuf` via `ptr(commitBuf)`.
   * Returns `OP_COMP_STATUS.OK` (0) on success; throws on invalid commit/render failure
   * unless `throwOnError` is false.
   */
  commitAndRender(
    commitBuf: Uint8Array,
    frameTimeSec = 0,
    flags: number = OP_COMP_FLAG.NONE,
    throwOnError = true
  ): number {
    const h = this.requireHandle();
    const bufPtr = commitBuf.byteLength > 0 ? this.ffi.ptr(commitBuf) : null;
    const rc = this.syms.op_comp_commit_and_render(
      h,
      bufPtr,
      commitBuf.byteLength,
      frameTimeSec,
      flags
    );
    if (rc !== OP_COMP_STATUS.OK && throwOnError) {
      throw new Error(`op_comp_commit_and_render failed with ${statusName(rc)}`);
    }
    return rc;
  }

  /**
   * Zero-commit animation tick + render at monotonic `frameTimeSec`.
   */
  tickAndRender(
    frameTimeSec: number,
    flags: number = OP_COMP_FLAG.NONE,
    throwOnError = true
  ): number {
    const h = this.requireHandle();
    const rc = this.syms.op_comp_tick_and_render(h, frameTimeSec, flags);
    if (rc !== OP_COMP_STATUS.OK && throwOnError) {
      throw new Error(`op_comp_tick_and_render failed with ${statusName(rc)}`);
    }
    return rc;
  }

  /**
   * Reads tightly-packed RGBA_8888 pixels into `target` (or the session's reusable
   * RGBA `Uint8Array` when `target` is omitted).
   */
  readPixels(target?: Uint8Array): Uint8Array {
    const h = this.requireHandle();
    const out = target ?? this.pixelBuf;
    const rc = this.syms.op_comp_read_pixels(h, this.ffi.ptr(out), out.byteLength);
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_read_pixels failed with ${statusName(rc)}`);
    }
    return out;
  }

  /**
   * Opt-in PNG encoding for snapshots / QA / pixel-diff. Always frees native buffer
   * via `op_comp_free_buf` in `finally`.
   */
  encodePng(): Uint8Array {
    const h = this.requireHandle();
    this.outPngPtrBuf[0] = 0n;
    this.outPngLenBuf[0] = 0n;
    const rc = this.syms.op_comp_encode_png(
      h,
      this.ffi.ptr(this.outPngPtrBuf),
      this.ffi.ptr(this.outPngLenBuf)
    );
    const nativePtr = this.outPngPtrBuf[0] ?? 0n;
    const nativeLen = Number(this.outPngLenBuf[0] ?? 0n);
    try {
      if (rc !== OP_COMP_STATUS.OK || nativePtr === 0n || nativeLen <= 0) {
        throw new Error(`op_comp_encode_png failed with ${statusName(rc)}`);
      }
      const view = this.ffi.toArrayBuffer(nativePtr, 0, nativeLen);
      return new Uint8Array(view).slice();
    } finally {
      if (nativePtr !== 0n) {
        this.syms.op_comp_free_buf(nativePtr);
      }
    }
  }

  /**
   * Reads fixed-layout `op_comp_stats_t` directly into pre-allocated typed arrays.
   */
  getStats(): NativeCompositorStats {
    const h = this.requireHandle();
    const rc = this.syms.op_comp_get_stats(h, this.ffi.ptr(this.statsU32));
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_get_stats failed with ${statusName(rc)}`);
    }
    const u32 = this.statsU32;
    const f64 = this.statsF64;
    const backendKind = u32[1]!;
    return {
      structSize: u32[0]!,
      backendKind,
      backendName: backendNameFromKind(backendKind),
      viewportWidth: u32[2]!,
      viewportHeight: u32[3]!,
      surfaceAllocCount: u32[4]!,
      frameCount: u32[5]!,
      layerCount: u32[6]!,
      activeAnimCount: u32[7]!,
      dirtyRectCount: u32[8]!,
      fullRepaintCount: u32[9]!,
      dirtyPixelArea: u32[10]! + u32[11]! * 4294967296, // offset 40
      viewportPixelArea: u32[12]! + u32[13]! * 4294967296, // offset 48
      cacheBytes: u32[14]! + u32[15]! * 4294967296, // offset 56
      cacheBudgetBytes: u32[16]! + u32[17]! * 4294967296, // offset 64
      pictureCacheHits: u32[18]! + u32[19]! * 4294967296, // offset 72
      pictureCacheMisses: u32[20]! + u32[21]! * 4294967296, // offset 80
      lastFrameMs: f64[11]!, // offset 88
      lastFrameTimeSec: f64[12]!, // offset 96
      commitCount: u32[26]! + u32[27]! * 4294967296, // offset 104
      lastCommitSeq: u32[28]! + u32[29]! * 4294967296, // offset 112
      cacheEvictions: u32[30]! + u32[31]! * 4294967296, // offset 120
      dirtyAreaRatio: f64[16]!, // offset 128
    };
  }

  /**
   * Resizes the persistent SkSurface (no-op if dimensions are unchanged).
   */
  resize(width: number, height: number, scale: number = this._scale): void {
    const h = this.requireHandle();
    const w = Math.trunc(width);
    const ht = Math.trunc(height);
    const rc = this.syms.op_comp_resize(h, w, ht, scale);
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_resize(${w}x${ht}@${scale}) failed with ${statusName(rc)}`);
    }
    if (w !== this._width || ht !== this._height) {
      this._width = w;
      this._height = ht;
      this.pixelBuf = new Uint8Array(w * ht * 4);
    }
    this._scale = scale;
  }

  /**
   * Registers an in-memory custom TTF/OTF font on the native Skia compositor.
   * Returns `true` on success, `false` cleanly for malformed/truncated payloads.
   */
  registerFont(family: string, data: ArrayBuffer | Uint8Array): boolean {
    const h = this.requireHandle();
    if (!family || !family.trim()) return false;
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (!isValidFontPayload(bytes)) return false;
    const familyNullTerm = sharedTextEncoder.encode(`${family.trim()}\0`);
    const rc = this.syms.op_comp_register_font(
      h,
      this.ffi.ptr(familyNullTerm),
      this.ffi.ptr(bytes),
      bytes.byteLength
    );
    return rc === OP_COMP_STATUS.OK;
  }

  /**
   * Clears all custom fonts registered on this native compositor session.
   */
  clearFonts(): void {
    const h = this.requireHandle();
    const rc = this.syms.op_comp_clear_fonts(h);
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_clear_fonts failed with ${statusName(rc)}`);
    }
  }

  registerImage(imageId: number, encodedBytes: Uint8Array): void {
    const h = this.requireHandle();
    if (encodedBytes.byteLength === 0) {
      throw new Error('registerImage requires non-empty image bytes');
    }
    const rc = this.syms.op_comp_register_image(
      h,
      imageId >>> 0,
      this.ffi.ptr(encodedBytes),
      encodedBytes.byteLength
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_register_image(${imageId}) failed with ${statusName(rc)}`);
    }
  }

  registerImageRgba(imageId: number, width: number, height: number, rgba: Uint8Array): void {
    const h = this.requireHandle();
    const rc = this.syms.op_comp_register_image_rgba(
      h,
      imageId >>> 0,
      width >>> 0,
      height >>> 0,
      this.ffi.ptr(rgba),
      rgba.byteLength
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_register_image_rgba(${imageId}) failed with ${statusName(rc)}`);
    }
  }

  setLayerBackdropBlur(
    layerId: number,
    sigma: number,
    tint: readonly [number, number, number, number] = [0, 0, 0, 0]
  ): void {
    const h = this.requireHandle();
    const rc = this.syms.op_comp_set_layer_backdrop_blur(
      h,
      layerId >>> 0,
      sigma,
      tint[0],
      tint[1],
      tint[2],
      tint[3]
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_set_layer_backdrop_blur(${layerId}) failed with ${statusName(rc)}`);
    }
  }

  setLayerGradient(
    layerId: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    argbColors: Uint32Array | readonly number[],
    positions?: Float32Array | readonly number[]
  ): void {
    const h = this.requireHandle();
    const colorArr =
      argbColors instanceof Uint32Array ? argbColors : new Uint32Array(argbColors);
    const posArr =
      positions === undefined
        ? null
        : positions instanceof Float32Array
          ? positions
          : new Float32Array(positions);
    const rc = this.syms.op_comp_set_layer_gradient(
      h,
      layerId >>> 0,
      x0,
      y0,
      x1,
      y1,
      colorArr.length > 0 ? this.ffi.ptr(colorArr) : null,
      posArr && posArr.length > 0 ? this.ffi.ptr(posArr) : null,
      colorArr.length
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_set_layer_gradient(${layerId}) failed with ${statusName(rc)}`);
    }
  }

  setCacheBudget(budgetBytes: number): void {
    const h = this.requireHandle();
    const rc = this.syms.op_comp_set_cache_budget(h, BigInt(Math.max(1, Math.trunc(budgetBytes))));
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_set_cache_budget(${budgetBytes}) failed with ${statusName(rc)}`);
    }
  }

  private readPresentationScratch(): NativeLayerPresentation {
    const u32 = this.presU32;
    const f64 = this.presF64;
    const transform = new Array<number>(16);
    for (let i = 0; i < 16; i++) {
      transform[i] = f64[8 + i] ?? 0;
    }
    return {
      layerId: u32[0] ?? 0,
      activeAnimCount: u32[1] ?? 0,
      opacity: f64[1] ?? 1,
      posX: f64[2] ?? 0,
      posY: f64[3] ?? 0,
      boundsX: f64[4] ?? 0,
      boundsY: f64[5] ?? 0,
      boundsW: f64[6] ?? 0,
      boundsH: f64[7] ?? 0,
      transform,
    };
  }

  /**
   * Attaches a lock-free OPSV SharedArrayBuffer so `tickAndRender` polls
   * worker-updated shared values directly from shared memory at 120Hz.
   */
  attachSharedValues(sabOrView: SharedArrayBuffer | Uint8Array): void {
    const h = this.requireHandle();
    const view = sabOrView instanceof Uint8Array ? sabOrView : new Uint8Array(sabOrView);
    const rc = this.syms.op_comp_attach_shared_values(h, this.ffi.ptr(view), view.byteLength);
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_attach_shared_values failed with ${statusName(rc)}`);
    }
    this.attachedSabView = view;
  }

  detachSharedValues(): void {
    const h = this.requireHandle();
    this.syms.op_comp_detach_shared_values(h);
    this.attachedSabView = null;
  }

  bindSharedValue(options: NativeSharedValueBindOptions): void {
    const h = this.requireHandle();
    const opKind = options.opKind ?? OP_COMP_SV_OP.IDENTITY;
    const inArr =
      options.inputRange && options.inputRange.length > 0
        ? new Float64Array(options.inputRange)
        : null;
    const outArr =
      options.outputRange && options.outputRange.length > 0
        ? new Float64Array(options.outputRange)
        : null;
    const rangeCount = inArr && outArr ? Math.min(inArr.length, outArr.length) : 0;
    const rc = this.syms.op_comp_bind_shared_value(
      h,
      options.layerId >>> 0,
      options.fieldId >>> 0,
      (options.component ?? 255) >>> 0,
      options.slotIndex >>> 0,
      opKind >>> 0,
      options.scale ?? 1.0,
      options.bias ?? 0.0,
      inArr ? this.ffi.ptr(inArr) : null,
      outArr ? this.ffi.ptr(outArr) : null,
      rangeCount >>> 0,
      (options.extrapolateLeft ?? OP_COMP_EXTRAPOLATE.EXTEND) >>> 0,
      (options.extrapolateRight ?? OP_COMP_EXTRAPOLATE.EXTEND) >>> 0
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(
        `op_comp_bind_shared_value(layer=${options.layerId}, slot=${options.slotIndex}) failed with ${statusName(rc)}`
      );
    }
  }

  unbindLayerSharedValues(layerId: number): void {
    const h = this.requireHandle();
    const rc = this.syms.op_comp_unbind_layer_shared_values(h, layerId >>> 0);
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_comp_unbind_layer_shared_values(${layerId}) failed with ${statusName(rc)}`);
    }
  }

  getPresentationLayer(layerId: number, frameTimeSec: number): NativeLayerPresentation {
    const h = this.requireHandle();
    const rc = this.syms.op_comp_get_presentation_layer(
      h,
      layerId >>> 0,
      frameTimeSec,
      this.ffi.ptr(this.presU32)
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(
        `op_comp_get_presentation_layer(layer=${layerId}) failed with ${statusName(rc)}`
      );
    }
    return this.readPresentationScratch();
  }

  cancelAnimation(
    layerId: number,
    key: string | null,
    frameTimeSec: number
  ): NativeLayerPresentation {
    const h = this.requireHandle();
    const keyBytes =
      key && key.length > 0 ? sharedTextEncoder.encode(`${key}\0`) : null;
    const rc = this.syms.op_comp_cancel_animation(
      h,
      layerId >>> 0,
      keyBytes ? this.ffi.ptr(keyBytes) : null,
      frameTimeSec,
      this.ffi.ptr(this.presU32)
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(
        `op_comp_cancel_animation(layer=${layerId}, key=${key ?? ''}) failed with ${statusName(rc)}`
      );
    }
    return this.readPresentationScratch();
  }

  getNativeHandle(): FfiPtr | null {
    return this.handle;
  }

  destroy(): void {
    if (this.unsubscribeFontListener) {
      this.unsubscribeFontListener();
      this.unsubscribeFontListener = null;
    }
    if (this.handle !== null) {
      this.syms.op_comp_destroy(this.handle);
      this.handle = null;
      this.attachedSabView = null;
    }
  }
}

// ============================================================================
// Epic 4.3: Native C++20 Single Frame Loop Bridge (Zero-TS Frame Path)
// ============================================================================

export const OP_TOUCH_PHASE = {
  BEGAN: 0,
  MOVED: 1,
  ENDED: 2,
  CANCELLED: 3,
} as const;

export const OP_GESTURE_STATE = {
  IDLE: 0,
  TAP: 1,
  PAN_SCROLL: 2,
  EDGE_BACK: 3,
  MOMENTUM: 4,
} as const;

export const OP_FLEX_FLAG = {
  NONE: 0,
  ROW: 1 << 0,
  SCROLLABLE: 1 << 1,
  SHEET: 1 << 2,
  HIT_TESTABLE: 1 << 3,
} as const;

export interface NativeFlexNodeInput {
  nodeId: number;
  parentId: number;
  flags?: number;
  width?: number;
  height?: number;
  flexGrow?: number;
  padding?: number;
  gap?: number;
  cornerRadius?: number;
}

export interface NativeLayoutRect {
  nodeId: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeFrameTelemetry {
  structSize: number;
  tsBoundaryCalls: number;
  frameNumber: number;
  displayTimestampMs: number;
  frameDurationUs: number;
  scrollOffsetY: number;
  scrollVelocityY: number;
  sheetDetentY: number;
  keyboardHeight: number;
  activeSprings: number;
  gestureState: number;
  caretVisible: boolean;
  caretPos: number;
  hitNodeId: number;
  layoutNodeCount: number;
  presented: boolean;
  edgeBackTriggered: boolean;
}

export interface NativeFrameBatchSummary {
  structSize: number;
  framesExecuted: number;
  framesUnderBudget: number;
  tsBoundaryCallsTotal: number;
  avgFrameUs: number;
  maxFrameUs: number;
  p99FrameUs: number;
  finalScrollOffsetY: number;
  finalSheetDetentY: number;
  finalKeyboardHeight: number;
}

interface NativeFrameLoopSymbols {
  op_frame_loop_create: (compositor: FfiPtr | null, w: number, h: number) => FfiPtr | null;
  op_frame_loop_destroy: (handle: FfiPtr) => void;
  op_frame_loop_set_layout_nodes: (handle: FfiPtr, nodesPtr: FfiPtr | null, count: number) => number;
  op_frame_loop_set_scroll_bounds: (handle: FfiPtr, contentH: number, viewportH: number) => number;
  op_frame_loop_set_sheet_detent: (handle: FfiPtr, targetY: number) => number;
  op_frame_loop_set_keyboard_visible: (handle: FfiPtr, visible: number, targetH: number) => number;
  op_frame_loop_push_touch: (
    handle: FfiPtr,
    phase: number,
    x: number,
    y: number,
    tsMs: number
  ) => number;
  op_frame_loop_push_key: (handle: FfiPtr, codepoint: number, isBackspace: number) => number;
  op_frame_loop_step: (
    handle: FfiPtr,
    frameNumber: bigint,
    displayTimestampMs: number,
    outTelemetry: FfiPtr
  ) => number;
  op_frame_loop_run_batch: (
    handle: FfiPtr,
    frameCount: number,
    startTimestampMs: number,
    frameIntervalMs: number,
    outSummary: FfiPtr
  ) => number;
  op_frame_loop_hit_test: (handle: FfiPtr, x: number, y: number) => number;
  op_frame_loop_get_layout_rects: (
    handle: FfiPtr,
    outRects: FfiPtr,
    maxCount: number,
    outActualCount: FfiPtr
  ) => number;
  op_frame_loop_get_text: (
    handle: FfiPtr,
    outBuf: FfiPtr,
    outCap: bigint,
    outLen: FfiPtr
  ) => number;
}

let frameLoopSymbols: NativeFrameLoopSymbols | null = null;
let frameLoopLoadAttempted = false;

function ensureNativeFrameLoopLoaded(): NativeFrameLoopSymbols | null {
  if (frameLoopSymbols) return frameLoopSymbols;
  if (frameLoopLoadAttempted) return null;
  frameLoopLoadAttempted = true;

  if (!ensureBunModules() || !bunFfiModule || !nodeFsModule) return null;
  const libPath = getNativeCompositorLibraryPath() ?? resolveCandidateLibraryPaths().find((p) => nodeFsModule!.existsSync(p));
  if (!libPath) return null;

  const { dlopen, FFIType } = bunFfiModule;
  try {
    const lib = dlopen(libPath, {
      op_frame_loop_create: {
        args: [FFIType.ptr, FFIType.f32, FFIType.f32],
        returns: FFIType.ptr,
      },
      op_frame_loop_destroy: {
        args: [FFIType.ptr],
        returns: FFIType.void,
      },
      op_frame_loop_set_layout_nodes: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u32],
        returns: FFIType.i32,
      },
      op_frame_loop_set_scroll_bounds: {
        args: [FFIType.ptr, FFIType.f64, FFIType.f64],
        returns: FFIType.i32,
      },
      op_frame_loop_set_sheet_detent: {
        args: [FFIType.ptr, FFIType.f64],
        returns: FFIType.i32,
      },
      op_frame_loop_set_keyboard_visible: {
        args: [FFIType.ptr, FFIType.u32, FFIType.f64],
        returns: FFIType.i32,
      },
      op_frame_loop_push_touch: {
        args: [FFIType.ptr, FFIType.u32, FFIType.f32, FFIType.f32, FFIType.f64],
        returns: FFIType.i32,
      },
      op_frame_loop_push_key: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u32],
        returns: FFIType.i32,
      },
      op_frame_loop_step: {
        args: [FFIType.ptr, FFIType.u64, FFIType.f64, FFIType.ptr],
        returns: FFIType.i32,
      },
      op_frame_loop_run_batch: {
        args: [FFIType.ptr, FFIType.u32, FFIType.f64, FFIType.f64, FFIType.ptr],
        returns: FFIType.i32,
      },
      op_frame_loop_hit_test: {
        args: [FFIType.ptr, FFIType.f32, FFIType.f32],
        returns: FFIType.u32,
      },
      op_frame_loop_get_layout_rects: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.ptr],
        returns: FFIType.i32,
      },
      op_frame_loop_get_text: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.ptr],
        returns: FFIType.i32,
      },
    });
    frameLoopSymbols = lib.symbols as unknown as NativeFrameLoopSymbols;
    return frameLoopSymbols;
  } catch {
    frameLoopSymbols = null;
    return null;
  }
}

export function isNativeFrameLoopAvailable(): boolean {
  return ensureNativeFrameLoopLoaded() !== null;
}

/**
 * Typed FFI wrapper for `native/compositor/op_frame_loop.h` (C++20 Zero-TS single frame loop).
 * Runs input drain, gestures, keyboard/caret, scroll/spring physics, C++ flexbox layout,
 * presentation hit-testing, and compositor presentation inside a single native C++ call.
 */
export class NativeFrameLoopSession {
  private readonly syms: NativeFrameLoopSymbols;
  private readonly ffi: BunFfiModule;
  private readonly compositor: NativeCompositorSession | null;
  private handle: FfiPtr | null;
  private readonly telemetryBuf = new ArrayBuffer(96);
  private readonly telemetryView = new DataView(this.telemetryBuf);
  private readonly telemetryU8 = new Uint8Array(this.telemetryBuf);
  private readonly summaryBuf = new ArrayBuffer(64);
  private readonly summaryView = new DataView(this.summaryBuf);
  private readonly summaryU8 = new Uint8Array(this.summaryBuf);

  constructor(options: {
    viewportWidth: number;
    viewportHeight: number;
    compositor?: NativeCompositorSession | null;
  }) {
    const syms = ensureNativeFrameLoopLoaded();
    if (!syms || !bunFfiModule) {
      throw new Error(
        'Native C++20 frame loop symbols (op_frame_loop_*) unavailable. Run `bun run build:compositor`.'
      );
    }
    this.syms = syms;
    this.ffi = bunFfiModule;
    this.compositor = options.compositor ?? null;
    const compPtr = this.compositor ? this.compositor.getNativeHandle() : null;
    if (this.compositor && compPtr === null) {
      throw new Error('Cannot attach NativeFrameLoopSession to a destroyed NativeCompositorSession');
    }
    const h = this.syms.op_frame_loop_create(
      compPtr,
      options.viewportWidth,
      options.viewportHeight
    );
    if (!h) {
      throw new Error('op_frame_loop_create failed');
    }
    this.handle = h;
  }

  private requireHandle(): FfiPtr {
    if (!this.handle) throw new Error('NativeFrameLoopSession has been destroyed');
    if (this.compositor && this.compositor.getNativeHandle() === null) {
      throw new Error(
        'Attached NativeCompositorSession was destroyed before NativeFrameLoopSession; destroy frame loop first'
      );
    }
    return this.handle;
  }

  setLayoutNodes(nodes: readonly NativeFlexNodeInput[]): void {
    const h = this.requireHandle();
    const buf = new ArrayBuffer(Math.max(1, nodes.length) * 40);
    const dv = new DataView(buf);
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      const off = i * 40;
      dv.setUint32(off + 0, n.nodeId >>> 0, true);
      dv.setUint32(off + 4, n.parentId >>> 0, true);
      dv.setUint32(off + 8, (n.flags ?? 0) >>> 0, true);
      dv.setUint32(off + 12, 0, true);
      dv.setFloat32(off + 16, n.width ?? 0, true);
      dv.setFloat32(off + 20, n.height ?? 0, true);
      dv.setFloat32(off + 24, n.flexGrow ?? 0, true);
      dv.setFloat32(off + 28, n.padding ?? 0, true);
      dv.setFloat32(off + 32, n.gap ?? 0, true);
      dv.setFloat32(off + 36, n.cornerRadius ?? 0, true);
    }
    const u8 = new Uint8Array(buf);
    const rc = this.syms.op_frame_loop_set_layout_nodes(
      h,
      nodes.length > 0 ? this.ffi.ptr(u8) : null,
      nodes.length
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_set_layout_nodes failed with ${statusName(rc)}`);
    }
  }

  setScrollBounds(contentHeight: number, viewportHeight: number): void {
    const rc = this.syms.op_frame_loop_set_scroll_bounds(
      this.requireHandle(),
      contentHeight,
      viewportHeight
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_set_scroll_bounds failed with ${statusName(rc)}`);
    }
  }

  setSheetDetent(targetY: number): void {
    const rc = this.syms.op_frame_loop_set_sheet_detent(this.requireHandle(), targetY);
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_set_sheet_detent failed with ${statusName(rc)}`);
    }
  }

  setKeyboardVisible(visible: boolean, targetHeight = 291): void {
    const rc = this.syms.op_frame_loop_set_keyboard_visible(
      this.requireHandle(),
      visible ? 1 : 0,
      targetHeight
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_set_keyboard_visible failed with ${statusName(rc)}`);
    }
  }

  pushTouch(phase: number, x: number, y: number, timestampMs: number): void {
    const rc = this.syms.op_frame_loop_push_touch(this.requireHandle(), phase >>> 0, x, y, timestampMs);
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_push_touch failed with ${statusName(rc)}`);
    }
  }

  pushKey(codepoint: number, isBackspace = false): void {
    const rc = this.syms.op_frame_loop_push_key(
      this.requireHandle(),
      codepoint >>> 0,
      isBackspace ? 1 : 0
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_push_key failed with ${statusName(rc)}`);
    }
  }

  step(frameNumber: number, displayTimestampMs: number): NativeFrameTelemetry {
    const rc = this.syms.op_frame_loop_step(
      this.requireHandle(),
      BigInt(Math.max(0, Math.trunc(frameNumber))),
      displayTimestampMs,
      this.ffi.ptr(this.telemetryU8)
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_step failed with ${statusName(rc)}`);
    }
    const dv = this.telemetryView;
    return {
      structSize: dv.getUint32(0, true),
      tsBoundaryCalls: dv.getUint32(4, true),
      frameNumber: Number(dv.getBigUint64(8, true)),
      displayTimestampMs: dv.getFloat64(16, true),
      frameDurationUs: dv.getFloat64(24, true),
      scrollOffsetY: dv.getFloat64(32, true),
      scrollVelocityY: dv.getFloat64(40, true),
      sheetDetentY: dv.getFloat64(48, true),
      keyboardHeight: dv.getFloat64(56, true),
      activeSprings: dv.getUint32(64, true),
      gestureState: dv.getUint32(68, true),
      caretVisible: dv.getUint32(72, true) !== 0,
      caretPos: dv.getUint32(76, true),
      hitNodeId: dv.getUint32(80, true),
      layoutNodeCount: dv.getUint32(84, true),
      presented: dv.getUint32(88, true) !== 0,
      edgeBackTriggered: dv.getUint32(92, true) !== 0,
    };
  }

  runBatch(
    frameCount: number,
    startTimestampMs = 0,
    frameIntervalMs = 1000 / 120
  ): NativeFrameBatchSummary {
    const rc = this.syms.op_frame_loop_run_batch(
      this.requireHandle(),
      frameCount >>> 0,
      startTimestampMs,
      frameIntervalMs,
      this.ffi.ptr(this.summaryU8)
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_run_batch failed with ${statusName(rc)}`);
    }
    const dv = this.summaryView;
    return {
      structSize: dv.getUint32(0, true),
      framesExecuted: dv.getUint32(4, true),
      framesUnderBudget: dv.getUint32(8, true),
      tsBoundaryCallsTotal: dv.getUint32(12, true),
      avgFrameUs: dv.getFloat64(16, true),
      maxFrameUs: dv.getFloat64(24, true),
      p99FrameUs: dv.getFloat64(32, true),
      finalScrollOffsetY: dv.getFloat64(40, true),
      finalSheetDetentY: dv.getFloat64(48, true),
      finalKeyboardHeight: dv.getFloat64(56, true),
    };
  }

  hitTest(x: number, y: number): number {
    return this.syms.op_frame_loop_hit_test(this.requireHandle(), x, y) >>> 0;
  }

  getLayoutRects(maxCount = 256): NativeLayoutRect[] {
    const safeMax = Math.trunc(maxCount);
    if (safeMax <= 0) return [];
    const buf = new ArrayBuffer(safeMax * 24);
    const u8 = new Uint8Array(buf);
    const actualArr = new Uint32Array(1);
    const rc = this.syms.op_frame_loop_get_layout_rects(
      this.requireHandle(),
      this.ffi.ptr(u8),
      safeMax >>> 0,
      this.ffi.ptr(actualArr)
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_get_layout_rects failed with ${statusName(rc)}`);
    }
    const count = Math.min(safeMax, actualArr[0] ?? 0);
    const dv = new DataView(buf);
    const out: NativeLayoutRect[] = [];
    for (let i = 0; i < count; i++) {
      const off = i * 24;
      out.push({
        nodeId: dv.getUint32(off + 0, true),
        x: dv.getFloat32(off + 8, true),
        y: dv.getFloat32(off + 12, true),
        width: dv.getFloat32(off + 16, true),
        height: dv.getFloat32(off + 20, true),
      });
    }
    return out;
  }

  getText(maxBytes = 4096): string {
    const safeCap = Math.trunc(maxBytes);
    if (safeCap <= 1) return '';
    const buf = new Uint8Array(safeCap);
    const lenArr = new BigUint64Array(1);
    const rc = this.syms.op_frame_loop_get_text(
      this.requireHandle(),
      this.ffi.ptr(buf),
      BigInt(safeCap),
      this.ffi.ptr(lenArr)
    );
    if (rc !== OP_COMP_STATUS.OK) {
      throw new Error(`op_frame_loop_get_text failed with ${statusName(rc)}`);
    }
    const n = Math.min(safeCap - 1, Number(lenArr[0] ?? 0n));
    return new TextDecoder().decode(buf.subarray(0, n));
  }

  destroy(): void {
    if (this.handle !== null) {
      this.syms.op_frame_loop_destroy(this.handle);
      this.handle = null;
    }
  }
}
