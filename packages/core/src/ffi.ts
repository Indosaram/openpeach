/**
 * OpenPeach Native Engine FFI Bridge (Bun FFI -> C++20 libopenpeach_engine)
 *
 * Lazily loads `native/engine/build/libopenpeach_engine.<dylib|so|dll>` via `bun:ffi`
 * ONLY under the Bun runtime, with a browser-safe, deterministic pure-TypeScript
 * fallback (`createPureTsEngine()`) so browser bundles never import `bun:ffi`.
 */

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
  precision: number;
}

export interface SpringState {
  value: number;
  velocity: number;
  settled?: boolean;
}

export interface OpenPeachEngine {
  readonly isNative: boolean;
  readonly libraryPath: string | null;
  engineVersion(): string;
  stepSpring(
    state: SpringState,
    target: number,
    dtSec: number,
    config?: Partial<SpringConfig>
  ): Required<SpringState>;
  hashU32(input: string | Uint8Array): number;
  hash(input: string | Uint8Array): string;
  rgbaDiffCount(
    a: Uint8Array,
    b: Uint8Array,
    threshold?: number,
    outHeatmap?: Uint8Array | null
  ): number;
}

export const DEFAULT_SPRING: SpringConfig = {
  stiffness: 260,
  damping: 26,
  mass: 1,
  precision: 0.01,
};

type FfiPtr = number | bigint;

interface BunFfiModule {
  dlopen: (
    path: string,
    symbols: Record<string, { args: unknown[]; returns: unknown }>
  ) => { symbols: Record<string, unknown> };
  FFIType: {
    f64: unknown;
    i32: unknown;
    u32: unknown;
    u64: unknown;
    u8: unknown;
    ptr: unknown;
    cstring: unknown;
  };
  ptr: (buf: ArrayBufferView) => FfiPtr;
  suffix: string;
}

interface NodeFsModule {
  existsSync(path: string): boolean;
  mkdirSync(path: string, opts?: { recursive?: boolean }): void;
  readFileSync(path: string, encoding: 'utf8'): string;
  writeFileSync(path: string, data: string, encoding: 'utf8'): void;
}

interface NodePathModule {
  resolve(...paths: string[]): string;
  join(...paths: string[]): string;
}

interface NativeSymbols {
  op_step_spring: (
    value: number,
    velocity: number,
    target: number,
    dt: number,
    stiffness: number,
    damping: number,
    mass: number,
    precision: number,
    outValue: FfiPtr,
    outVelocity: FfiPtr
  ) => number;
  op_fnv1a_hash: (data: FfiPtr, len: number) => number;
  op_rgba_diff_count: (
    a: FfiPtr,
    b: FfiPtr,
    pixelCount: number,
    threshold: number,
    outHeatmap: FfiPtr | null
  ) => number | bigint;
  op_engine_version: () => { toString(): string } | string;
}

const textEncoder = new TextEncoder();
const springOutValue = new Float64Array(1);
const springOutVelocity = new Float64Array(1);

let bunFfiModule: BunFfiModule | null = null;
let nodeFsModule: NodeFsModule | null = null;
let nodePathModule: NodePathModule | null = null;
let nativeSymbols: NativeSymbols | null = null;
let loadedLibPath: string | null = null;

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
    // Fall back cleanly to pure-TS engine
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

function resolveNativeLibraryPath(): string | null {
  if (!ensureBunModules() || !bunFfiModule || !nodePathModule) {
    return null;
  }
  const proc = typeof process !== 'undefined' ? process : undefined;
  if (proc?.env?.OPENPEACH_NATIVE_LIB) {
    return nodePathModule.resolve(proc.env.OPENPEACH_NATIVE_LIB);
  }
  const suffix = bunFfiModule.suffix;
  const libFile =
    proc?.platform === 'win32'
      ? `openpeach_engine.${suffix}`
      : `libopenpeach_engine.${suffix}`;
  const metaDir = (import.meta as { dir?: string }).dir;
  if (!metaDir) return null;
  return nodePathModule.resolve(metaDir, '../../../native/engine/build', libFile);
}

function loadNativeEngine(): void {
  if (!ensureBunModules() || !bunFfiModule || !nodeFsModule) {
    return;
  }
  const candidatePath = resolveNativeLibraryPath();
  if (!candidatePath || !nodeFsModule.existsSync(candidatePath)) {
    return;
  }

  const { dlopen, FFIType } = bunFfiModule;
  try {
    const lib = dlopen(candidatePath, {
      op_step_spring: {
        args: [
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.ptr,
          FFIType.ptr,
        ],
        returns: FFIType.i32,
      },
      op_fnv1a_hash: {
        args: [FFIType.ptr, FFIType.u64],
        returns: FFIType.u32,
      },
      op_rgba_diff_count: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.u8, FFIType.ptr],
        returns: FFIType.u64,
      },
      op_engine_version: {
        args: [],
        returns: FFIType.cstring,
      },
    });
    nativeSymbols = lib.symbols as unknown as NativeSymbols;
    loadedLibPath = candidatePath;
  } catch {
    nativeSymbols = null;
    loadedLibPath = null;
  }
}

loadNativeEngine();

/**
 * Returns true if the native C++20 shared library was loaded via `bun:ffi`.
 */
export function isNativeLoaded(): boolean {
  return nativeSymbols !== null;
}

/**
 * Returns the path of the loaded native library, or null when using JS fallback.
 */
export function getNativeLibraryPath(): string | null {
  return loadedLibPath;
}

/**
 * Returns the C++ engine version string (or fallback identifier).
 */
export function nativeEngineVersion(): string {
  if (nativeSymbols) {
    return String(nativeSymbols.op_engine_version());
  }
  return 'openpeach-engine/fallback-ts';
}

/** Longest fixed integration substep (seconds); mirrors kSpringMaxSubstepSec in openpeach_engine.cpp. */
const SPRING_MAX_SUBSTEP_SEC = 1 / 120;
/** Longest elapsed time integrated per call (seconds); mirrors kSpringMaxFrameDtSec. */
const SPRING_MAX_FRAME_DT_SEC = 0.25;

/**
 * Pure TypeScript fallback for damped harmonic oscillator spring step.
 *
 * `dtSec` is split into equal semi-implicit Euler substeps of at most 1/120s, so
 * 30/60/120Hz frame loops trace the same trajectory. Elapsed time is capped at
 * 0.25s per call; `dtSec <= 0` (or NaN) leaves the state unchanged.
 */
export function fallbackStepSpring(
  state: SpringState,
  target: number,
  dtSec: number,
  config: Partial<SpringConfig> = DEFAULT_SPRING
): Required<SpringState> {
  const stiffness = config.stiffness ?? DEFAULT_SPRING.stiffness;
  const damping = config.damping ?? DEFAULT_SPRING.damping;
  const rawMass = config.mass ?? DEFAULT_SPRING.mass;
  const mass = Number.isFinite(rawMass) && rawMass > 0 ? rawMass : 1;
  const rawPrecision = config.precision ?? DEFAULT_SPRING.precision;
  const precision = Number.isFinite(rawPrecision) && rawPrecision >= 0 ? rawPrecision : 0.01;

  if (!(dtSec > 0)) {
    return {
      value: state.value,
      velocity: state.velocity,
      settled:
        Math.abs(state.value - target) <= precision && Math.abs(state.velocity) <= precision,
    };
  }

  const totalDt = Math.min(dtSec, SPRING_MAX_FRAME_DT_SEC);
  // The 1e-3 slack absorbs timestamp rounding jitter (16.667ms vs 1/60s) so a frame
  // never gains an extra substep from it, keeping replayed frames on the live trajectory.
  const substeps = Math.max(1, Math.ceil(totalDt / SPRING_MAX_SUBSTEP_SEC - 1e-3));
  const h = totalDt / substeps;

  let nextValue = state.value;
  let nextVelocity = state.velocity;
  for (let i = 0; i < substeps; i++) {
    const displacement = nextValue - target;
    const springForce = -stiffness * displacement;
    const dampingForce = -damping * nextVelocity;
    const acceleration = (springForce + dampingForce) / mass;
    nextVelocity = nextVelocity + acceleration * h;
    nextValue = nextValue + nextVelocity * h;
  }

  const settled =
    Math.abs(nextValue - target) <= precision &&
    Math.abs(nextVelocity) <= precision;

  return {
    value: settled ? target : nextValue,
    velocity: settled ? 0 : nextVelocity,
    settled,
  };
}

/**
 * Steps a damped harmonic oscillator via the C++20 native engine (or TS fallback).
 */
export function nativeStepSpring(
  state: SpringState,
  target: number,
  dtSec: number,
  config: Partial<SpringConfig> = DEFAULT_SPRING
): Required<SpringState> {
  if (!nativeSymbols || !bunFfiModule) {
    return fallbackStepSpring(state, target, dtSec, config);
  }

  const stiffness = config.stiffness ?? DEFAULT_SPRING.stiffness;
  const damping = config.damping ?? DEFAULT_SPRING.damping;
  const mass = config.mass ?? DEFAULT_SPRING.mass;
  const precision = config.precision ?? DEFAULT_SPRING.precision;

  const settledInt = nativeSymbols.op_step_spring(
    state.value,
    state.velocity,
    target,
    dtSec,
    stiffness,
    damping,
    mass,
    precision,
    bunFfiModule.ptr(springOutValue),
    bunFfiModule.ptr(springOutVelocity)
  );

  return {
    value: springOutValue[0]!,
    velocity: springOutVelocity[0]!,
    settled: settledInt === 1,
  };
}

/**
 * Pure TypeScript fallback for deterministic 32-bit FNV-1a hash (unsigned u32).
 */
export function fallbackHashU32(input: string | Uint8Array): number {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  if (bytes.byteLength === 0) {
    return 2166136261;
  }

  let h = 2166136261;
  for (let i = 0; i < bytes.byteLength; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Pure TypeScript fallback for deterministic 32-bit FNV-1a hash (8-char lowercase hex).
 */
export function fallbackHash(input: string | Uint8Array): string {
  return fallbackHashU32(input).toString(16).padStart(8, '0');
}

/**
 * Computes a deterministic 32-bit FNV-1a hash as an unsigned 32-bit integer.
 */
export function nativeHashU32(input: string | Uint8Array): number {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  if (bytes.byteLength === 0) {
    return 2166136261;
  }

  if (nativeSymbols && bunFfiModule) {
    return nativeSymbols.op_fnv1a_hash(bunFfiModule.ptr(bytes), bytes.byteLength) >>> 0;
  }

  return fallbackHashU32(bytes);
}

/**
 * Computes a deterministic 32-bit FNV-1a hash as an 8-character lowercase hex string.
 */
export function nativeHash(input: string | Uint8Array): string {
  return nativeHashU32(input).toString(16).padStart(8, '0');
}

/**
 * Pure TypeScript fallback for RGBA8 pixel buffer diffing and heatmap generation.
 */
export function fallbackRgbaDiffCount(
  a: Uint8Array,
  b: Uint8Array,
  threshold = 0,
  outHeatmap: Uint8Array | null = null
): number {
  if (a.byteLength !== b.byteLength) {
    throw new RangeError(
      `nativeRgbaDiffCount: buffer length mismatch (${a.byteLength} vs ${b.byteLength})`
    );
  }
  if (a.byteLength % 4 !== 0) {
    throw new RangeError(
      `nativeRgbaDiffCount: RGBA buffer length must be a multiple of 4 (got ${a.byteLength})`
    );
  }
  if (outHeatmap && outHeatmap.byteLength < a.byteLength) {
    throw new RangeError(
      `nativeRgbaDiffCount: outHeatmap length (${outHeatmap.byteLength}) is smaller than input (${a.byteLength})`
    );
  }

  const pixelCount = a.byteLength / 4;
  if (pixelCount === 0) {
    return 0;
  }

  const clampedThreshold = Math.max(0, Math.min(255, Math.floor(threshold)));
  let diffCount = 0;
  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 4;
    const dr = Math.abs(a[idx]! - b[idx]!);
    const dg = Math.abs(a[idx + 1]! - b[idx + 1]!);
    const db = Math.abs(a[idx + 2]! - b[idx + 2]!);
    const da = Math.abs(a[idx + 3]! - b[idx + 3]!);

    if (Math.max(dr, dg, db, da) > clampedThreshold) {
      diffCount += 1;
      if (outHeatmap) {
        outHeatmap[idx] = 255;
        outHeatmap[idx + 1] = 45;
        outHeatmap[idx + 2] = 85;
        outHeatmap[idx + 3] = 255;
      }
    } else if (outHeatmap) {
      const luma = (77 * a[idx]! + 150 * a[idx + 1]! + 29 * a[idx + 2]!) >> 8;
      const dimmed = Math.floor(luma / 3);
      outHeatmap[idx] = dimmed;
      outHeatmap[idx + 1] = dimmed;
      outHeatmap[idx + 2] = dimmed;
      outHeatmap[idx + 3] = 255;
    }
  }
  return diffCount;
}

/**
 * Compares two RGBA8 pixel buffers via C++20 native engine (or TS fallback).
 * Returns the number of differing pixels exceeding `threshold`.
 * If `outHeatmap` is provided, writes an RGBA8 visual diff heatmap into it.
 */
export function nativeRgbaDiffCount(
  a: Uint8Array,
  b: Uint8Array,
  threshold = 0,
  outHeatmap: Uint8Array | null = null
): number {
  if (a.byteLength !== b.byteLength) {
    throw new RangeError(
      `nativeRgbaDiffCount: buffer length mismatch (${a.byteLength} vs ${b.byteLength})`
    );
  }
  if (a.byteLength % 4 !== 0) {
    throw new RangeError(
      `nativeRgbaDiffCount: RGBA buffer length must be a multiple of 4 (got ${a.byteLength})`
    );
  }
  if (outHeatmap && outHeatmap.byteLength < a.byteLength) {
    throw new RangeError(
      `nativeRgbaDiffCount: outHeatmap length (${outHeatmap.byteLength}) is smaller than input (${a.byteLength})`
    );
  }

  const pixelCount = a.byteLength / 4;
  if (pixelCount === 0) {
    return 0;
  }

  const clampedThreshold = Math.max(0, Math.min(255, Math.floor(threshold)));

  if (nativeSymbols && bunFfiModule) {
    const count = nativeSymbols.op_rgba_diff_count(
      bunFfiModule.ptr(a),
      bunFfiModule.ptr(b),
      pixelCount,
      clampedThreshold,
      outHeatmap ? bunFfiModule.ptr(outHeatmap) : null
    );
    return Number(count);
  }

  return fallbackRgbaDiffCount(a, b, clampedThreshold, outHeatmap);
}

/**
 * Creates a browser-safe, zero-FFI pure TypeScript OpenPeach engine instance
 * with deterministic spring physics, FNV-1a hashing, and RGBA pixel diffing.
 */
export function createPureTsEngine(): OpenPeachEngine {
  return {
    isNative: false,
    libraryPath: null,
    engineVersion: () => 'openpeach-engine/fallback-ts',
    stepSpring: fallbackStepSpring,
    hashU32: fallbackHashU32,
    hash: fallbackHash,
    rgbaDiffCount: fallbackRgbaDiffCount,
  };
}

// ---------------------------------------------------------------------------
// macOS CoreText Glyph Rasterizer (for pixel-accurate Apple SF Pro / Emoji
// compositing onto the CanvasKit/Skia surface; returns null on non-macOS).
// ---------------------------------------------------------------------------

export interface CoreTextSpan {
  start: number;
  length: number;
  fontWeight: number;
}

export interface CoreTextRasterizeParams {
  text: string;
  widthPt: number;
  heightPt: number;
  scale: number;
  fontSize: number;
  fontWeight: number;
  colorR: number;
  colorG: number;
  colorB: number;
  colorA: number;
  textAlign: 'left' | 'center' | 'right';
  lineHeight?: number;
  letterSpacing?: number;
  maxLines?: number;
  isMonospace?: boolean;
  isRounded?: boolean;
  spans?: CoreTextSpan[];
}

export interface CoreTextRasterizedBitmap {
  widthPx: number;
  heightPx: number;
  rgba: Uint8Array;
}

/**
 * Vertical metrics (`hhea`, font units) of the iOS system font, read from the iOS 27.2 simulator
 * runtime's `System/Library/Fonts/Core/SFUI.ttf` (`SFUIRounded.ttf` and `SFUIMono.ttf` carry the
 * same values). They define `UIFont.ascender` / `descender` / `lineHeight` on iOS. The host's
 * macOS `SFNS.ttf` uses different metrics (1980 / -432), so the rasterizer cannot read them from
 * `NSFont`.
 */
export const IOS_SYSTEM_FONT_VERTICAL_METRICS = Object.freeze({
  unitsPerEm: 2048,
  ascender: 1950,
  descender: 494,
});

const CORETEXT_OBJC_SOURCE = `
#import <CoreText/CoreText.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreFoundation/CoreFoundation.h>
#import <AppKit/AppKit.h>
#include <stdint.h>
#include <string.h>
#include <math.h>

static const double OP_IOS_SF_UNITS_PER_EM = ${IOS_SYSTEM_FONT_VERTICAL_METRICS.unitsPerEm};
static const double OP_IOS_SF_ASCENDER = ${IOS_SYSTEM_FONT_VERTICAL_METRICS.ascender};
static const double OP_IOS_SF_DESCENDER = ${IOS_SYSTEM_FONT_VERTICAL_METRICS.descender};

static NSFontWeight opMapFontWeight(int w) {
    if (w <= 150) return NSFontWeightUltraLight;
    if (w <= 250) return NSFontWeightThin;
    if (w <= 350) return NSFontWeightLight;
    if (w <= 450) return NSFontWeightRegular;
    if (w <= 550) return NSFontWeightMedium;
    if (w <= 650) return NSFontWeightSemibold;
    if (w <= 750) return NSFontWeightBold;
    if (w <= 850) return NSFontWeightHeavy;
    return NSFontWeightBlack;
}

int op_rasterize_coretext(
    const char *utf8Text,
    int textLen,
    double widthPt,
    double heightPt,
    double scale,
    double fontSize,
    int fontWeight,
    double r, double g, double b, double a,
    int textAlign,
    double lineHeight,
    double letterSpacing,
    int useCustomTracking,
    int maxLines,
    int isMonospace,
    int isRounded,
    const int *spanTriples,
    int spanCount,
    uint8_t *outRgba,
    int outBufBytes
) {
    @autoreleasepool {
        int pxW = (int)ceil(widthPt * scale);
        int pxH = (int)ceil(heightPt * scale);
        if (pxW <= 0 || pxH <= 0 || outBufBytes < pxW * pxH * 4) return -1;
        memset(outRgba, 0, (size_t)pxW * (size_t)pxH * 4);

        NSString *str = [[NSString alloc] initWithBytes:utf8Text length:(NSUInteger)textLen encoding:NSUTF8StringEncoding];
        if (!str) return -2;

        NSFontWeight nsWeight = opMapFontWeight(fontWeight);
        NSFont *font = nil;
        if (isMonospace) {
            font = [NSFont monospacedSystemFontOfSize:(CGFloat)fontSize weight:nsWeight];
        } else {
            font = [NSFont systemFontOfSize:(CGFloat)fontSize weight:nsWeight];
            if (isRounded && font) {
                NSFontDescriptor *desc = [font.fontDescriptor fontDescriptorWithDesign:NSFontDescriptorSystemDesignRounded];
                if (desc) {
                    NSFont *rounded = [NSFont fontWithDescriptor:desc size:(CGFloat)fontSize];
                    if (rounded) font = rounded;
                }
            }
        }
        if (!font) return -3;

        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGFloat comps[4] = { (CGFloat)r, (CGFloat)g, (CGFloat)b, (CGFloat)a };
        CGColorRef cgColor = CGColorCreate(cs, comps);

        NSMutableDictionary *attrs = [NSMutableDictionary dictionaryWithObjectsAndKeys:
            font, NSFontAttributeName,
            (__bridge id)cgColor, (id)kCTForegroundColorAttributeName,
            nil];
        if (useCustomTracking) {
            attrs[NSKernAttributeName] = @(letterSpacing);
        }

        NSMutableAttributedString *attrStr = [[NSMutableAttributedString alloc] initWithString:str attributes:attrs];
        if (spanTriples && spanCount > 0) {
            NSUInteger strLen = [str length];
            for (int si = 0; si < spanCount; si++) {
                int sStart = spanTriples[si * 3];
                int sLen = spanTriples[si * 3 + 1];
                int sWeight = spanTriples[si * 3 + 2];
                if (sStart < 0 || sLen <= 0 || (NSUInteger)(sStart + sLen) > strLen) continue;
                if (sWeight == fontWeight) continue;
                NSFontWeight spanNsWeight = opMapFontWeight(sWeight);
                NSFont *spanFont = nil;
                if (isMonospace) {
                    spanFont = [NSFont monospacedSystemFontOfSize:(CGFloat)fontSize weight:spanNsWeight];
                } else {
                    spanFont = [NSFont systemFontOfSize:(CGFloat)fontSize weight:spanNsWeight];
                    if (isRounded && spanFont) {
                        NSFontDescriptor *desc = [spanFont.fontDescriptor fontDescriptorWithDesign:NSFontDescriptorSystemDesignRounded];
                        if (desc) {
                            NSFont *rounded = [NSFont fontWithDescriptor:desc size:(CGFloat)fontSize];
                            if (rounded) spanFont = rounded;
                        }
                    }
                }
                if (spanFont) {
                    [attrStr addAttribute:NSFontAttributeName value:spanFont range:NSMakeRange((NSUInteger)sStart, (NSUInteger)sLen)];
                }
            }
        }
        CTFramesetterRef framesetter = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)attrStr);
        // When maxLines == 1, avoid spurious wrapping from tiny Skia-vs-CoreText width differences.
        // Otherwise wrap at exactly the laid-out width, as TextKit does (lineFragmentPadding 0);
        // intrinsic widths already carry the measurer's ceil(width + 0.5) slack.
        double frameW = (maxLines == 1) ? (widthPt + 32.0) : widthPt;
        CGPathRef path = CGPathCreateWithRect(CGRectMake(0, 0, (CGFloat)frameW, (CGFloat)(heightPt + 2000.0)), NULL);
        CTFrameRef frame = CTFramesetterCreateFrame(framesetter, CFRangeMake(0, 0), path, NULL);

        CGContextRef ctx = CGBitmapContextCreate(
            outRgba, (size_t)pxW, (size_t)pxH, 8, (size_t)pxW * 4,
            cs, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
        );
        if (ctx) {
            CGContextSetAllowsAntialiasing(ctx, true);
            CGContextSetShouldAntialias(ctx, true);
            CGContextSetAllowsFontSmoothing(ctx, false);
            CGContextSetShouldSmoothFonts(ctx, false);
            CGContextScaleCTM(ctx, (CGFloat)scale, (CGFloat)scale);

            CFArrayRef lines = CTFrameGetLines(frame);
            CFIndex lineCount = CFArrayGetCount(lines);
            CFIndex drawCount = (maxLines > 0 && lineCount > maxLines) ? maxLines : lineCount;

            double topY = (double)pxH / scale;
            double fontAscent = (double)font.ascender;
            double fontDescent = (double)(-font.descender);
            double natLineH = round(fontAscent + fontDescent);
            // RN iOS sets minimumLineHeight = maximumLineHeight = lineHeight, measured against
            // UIFont metrics. At or above UIFont.lineHeight the glyphs are centred
            // (RCTApplyBaselineOffset); below it TextKit clamps the line to lineHeight and the
            // ascent is cut, so the baseline sits at lineHeight - descent.
            double iosAscent = fontSize * OP_IOS_SF_ASCENDER / OP_IOS_SF_UNITS_PER_EM;
            double iosDescent = fontSize * OP_IOS_SF_DESCENDER / OP_IOS_SF_UNITS_PER_EM;
            double iosLineH = iosAscent + iosDescent;
            double step = (lineHeight > 0.0) ? lineHeight : natLineH;
            double lineHeightBaseline = (lineHeight >= iosLineH)
                ? (lineHeight + iosAscent - iosDescent) / 2.0
                : lineHeight - iosDescent;

            for (CFIndex i = 0; i < drawCount; i++) {
                CTLineRef line = (CTLineRef)CFArrayGetValueAtIndex(lines, i);
                CGFloat lAsc = 0, lDesc = 0, lLead = 0;
                double lineW = CTLineGetTypographicBounds(line, &lAsc, &lDesc, &lLead);
                double useAsc = lAsc > fontAscent ? (double)lAsc : fontAscent;
                double firstBaseline = (lineHeight > 0.0)
                    ? lineHeightBaseline
                    : (fontSize >= 17.0 && fontSize <= 33.0 ? (useAsc - 1.0 / scale) : useAsc);
                double baselineFromTop = firstBaseline + (double)i * step;
                double cgY = topY - baselineFromTop;
                double cgX = 0.0;
                if (textAlign == 1) cgX = fmax(0.0, (widthPt - lineW) / 2.0);
                else if (textAlign == 2) cgX = fmax(0.0, widthPt - lineW);

                CGContextSetTextPosition(ctx, (CGFloat)cgX, (CGFloat)cgY);
                CTLineDraw(line, ctx);
            }
            CGContextRelease(ctx);
        }

        CFRelease(frame);
        CGPathRelease(path);
        CFRelease(framesetter);
        CGColorRelease(cgColor);
        CGColorSpaceRelease(cs);
        return 0;
    }
}
`;

type CoreTextFn = (
  utf8Text: FfiPtr,
  textLen: number,
  widthPt: number,
  heightPt: number,
  scale: number,
  fontSize: number,
  fontWeight: number,
  r: number,
  g: number,
  b: number,
  a: number,
  textAlign: number,
  lineHeight: number,
  letterSpacing: number,
  useCustomTracking: number,
  maxLines: number,
  isMonospace: number,
  isRounded: number,
  spanTriples: FfiPtr,
  spanCount: number,
  outRgba: FfiPtr,
  outBufBytes: number
) => number;

let coreTextFn: CoreTextFn | null = null;
let coreTextInitAttempted = false;

function ensureCoreTextFn(): CoreTextFn | null {
  if (coreTextInitAttempted) return coreTextFn;
  coreTextInitAttempted = true;
  if (
    !ensureBunModules() ||
    !bunFfiModule ||
    !nodeFsModule ||
    !nodePathModule ||
    typeof process === 'undefined' ||
    process.platform !== 'darwin'
  ) {
    return null;
  }
  const metaDir = (import.meta as { dir?: string }).dir;
  if (!metaDir) return null;
  try {
    const repoRoot = nodePathModule.resolve(metaDir, '../../..');
    const buildDir = nodePathModule.join(repoRoot, '.build');
    nodeFsModule.mkdirSync(buildDir, { recursive: true });
    const srcPath = nodePathModule.join(buildDir, 'openpeach_coretext.m');
    const dylibPath = nodePathModule.join(buildDir, 'libopenpeach_coretext.dylib');
    const needCompile =
      !nodeFsModule.existsSync(dylibPath) ||
      !nodeFsModule.existsSync(srcPath) ||
      nodeFsModule.readFileSync(srcPath, 'utf8') !== CORETEXT_OBJC_SOURCE;
    if (needCompile) {
      nodeFsModule.writeFileSync(srcPath, CORETEXT_OBJC_SOURCE, 'utf8');
      const bunRuntime = (globalThis as Record<string, unknown>).Bun as
        | {
            spawnSync: (
              cmd: string[],
              opts: { stdout: string; stderr: string }
            ) => { exitCode: number };
          }
        | undefined;
      if (!bunRuntime?.spawnSync) return null;
      const res = bunRuntime.spawnSync(
        [
          'clang',
          '-shared',
          '-fobjc-arc',
          '-O2',
          '-framework',
          'CoreText',
          '-framework',
          'CoreGraphics',
          '-framework',
          'CoreFoundation',
          '-framework',
          'AppKit',
          srcPath,
          '-o',
          dylibPath,
        ],
        { stdout: 'pipe', stderr: 'pipe' }
      );
      if (res.exitCode !== 0) {
        return null;
      }
    }
    const { dlopen, FFIType } = bunFfiModule;
    const lib = dlopen(dylibPath, {
      op_rasterize_coretext: {
        args: [
          FFIType.ptr,
          FFIType.i32,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.i32,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.f64,
          FFIType.i32,
          FFIType.f64,
          FFIType.f64,
          FFIType.i32,
          FFIType.i32,
          FFIType.i32,
          FFIType.i32,
          FFIType.ptr,
          FFIType.i32,
          FFIType.ptr,
          FFIType.i32,
        ],
        returns: FFIType.i32,
      },
    });
    coreTextFn = lib.symbols.op_rasterize_coretext as unknown as CoreTextFn;
    return coreTextFn;
  } catch {
    return null;
  }
}

export function rasterizeTextWithCoreText(
  params: CoreTextRasterizeParams
): CoreTextRasterizedBitmap | null {
  const fn = ensureCoreTextFn();
  if (
    !fn ||
    !bunFfiModule ||
    !params.text ||
    params.widthPt <= 0 ||
    params.heightPt <= 0 ||
    params.scale <= 0
  ) {
    return null;
  }
  const widthPx = Math.ceil(params.widthPt * params.scale);
  const heightPx = Math.ceil(params.heightPt * params.scale);
  if (widthPx <= 0 || heightPx <= 0 || widthPx > 4096 || heightPx > 4096) {
    return null;
  }
  const utf8 = textEncoder.encode(params.text);
  if (utf8.byteLength === 0) return null;
  const rgba = new Uint8Array(widthPx * heightPx * 4);
  const alignCode = params.textAlign === 'center' ? 1 : params.textAlign === 'right' ? 2 : 0;
  const useCustomTracking =
    typeof params.letterSpacing === 'number' && Number.isFinite(params.letterSpacing) ? 1 : 0;
  const validSpans =
    Array.isArray(params.spans) && params.spans.length > 0 ? params.spans : [];
  const spanTriples = new Int32Array(Math.max(1, validSpans.length * 3));
  for (let i = 0; i < validSpans.length; i++) {
    const sp = validSpans[i]!;
    spanTriples[i * 3] = Math.max(0, Math.floor(sp.start));
    spanTriples[i * 3 + 1] = Math.max(0, Math.floor(sp.length));
    spanTriples[i * 3 + 2] = Math.round(sp.fontWeight);
  }
  const rc = fn(
    bunFfiModule.ptr(utf8),
    utf8.byteLength,
    params.widthPt,
    params.heightPt,
    params.scale,
    params.fontSize,
    Math.round(params.fontWeight),
    params.colorR,
    params.colorG,
    params.colorB,
    params.colorA,
    alignCode,
    typeof params.lineHeight === 'number' && Number.isFinite(params.lineHeight)
      ? params.lineHeight
      : 0,
    useCustomTracking ? params.letterSpacing! : 0,
    useCustomTracking,
    typeof params.maxLines === 'number' && params.maxLines > 0 ? Math.floor(params.maxLines) : 0,
    params.isMonospace ? 1 : 0,
    params.isRounded ? 1 : 0,
    bunFfiModule.ptr(spanTriples),
    validSpans.length,
    bunFfiModule.ptr(rgba),
    rgba.byteLength
  );
  if (rc !== 0) return null;
  return { widthPx, heightPx, rgba };
}
