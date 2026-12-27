/**
 * OpenPeach Native Engine FFI Bridge (Bun FFI -> C++20 libopenpeach_engine)
 *
 * Lazily loads `native/engine/build/libopenpeach_engine.<dylib|so|dll>` via `bun:ffi`
 * ONLY under the Bun runtime, with a browser-safe, deterministic pure-TypeScript
 * fallback (`createPureTsEngine()`) so browser bundles never import `bun:ffi`.
 */

import { IOS_SYSTEM_FONT_VERTICAL_METRICS } from './ios-system-font.ts';
import { isValidFontPayload, onCustomFontRegistryChange } from './font-registry.ts';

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
    void: unknown;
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
  colorR?: number;
  colorG?: number;
  colorB?: number;
  colorA?: number;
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
  lineSpacing?: number;
  letterSpacing?: number;
  maxLines?: number;
  isMonospace?: boolean;
  isRounded?: boolean;
  isMonospacedDigit?: boolean;
  /** Optional custom TTF/OTF family name registered via `registerCustomFontWithCoreText`. */
  customFontFamily?: string;
  spans?: CoreTextSpan[];
}

export interface CoreTextMeasureParams {
  text: string;
  maxWidthPt: number;
  fontSize: number;
  fontWeight: number;
  letterSpacing?: number;
  maxLines?: number;
  isMonospace?: boolean;
  isRounded?: boolean;
  isMonospacedDigit?: boolean;
  spans?: CoreTextSpan[];
}

export interface CoreTextMeasuredResult {
  width: number;
  lineCount: number;
}

export interface CoreTextRasterizedBitmap {
  widthPx: number;
  heightPx: number;
  rgba: Uint8Array;
  /** True when rasterized with an in-memory registered custom CTFontRef; false when system font was used. */
  usedCustomFont?: boolean;
}

export { IOS_SYSTEM_FONT_VERTICAL_METRICS };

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

static NSMutableDictionary<NSString *, id> *opCustomCGFonts(void) {
    static NSMutableDictionary<NSString *, id> *dict = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        dict = [[NSMutableDictionary alloc] init];
    });
    return dict;
}

static NSString *opNormalizeFamilyKey(const char *familyName, int familyLen) {
    if (!familyName || familyLen <= 0) return nil;
    NSString *raw = [[NSString alloc] initWithBytes:familyName length:(NSUInteger)familyLen encoding:NSUTF8StringEncoding];
    if (!raw) return nil;
    NSString *trimmed = [[raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString];
    return trimmed.length > 0 ? trimmed : nil;
}

static int opHasValidSfntHeader(const uint8_t *bytes, int len) {
    if (!bytes || len < 12) return 0;
    uint32_t tag = ((uint32_t)bytes[0] << 24) | ((uint32_t)bytes[1] << 16) | ((uint32_t)bytes[2] << 8) | (uint32_t)bytes[3];
    if (tag != 0x00010000u && tag != 0x4F54544Fu && tag != 0x74727565u && tag != 0x74746366u && tag != 0x74797031u) {
        return 0;
    }
    if (tag != 0x74746366u) {
        uint16_t numTables = (uint16_t)(((uint16_t)bytes[4] << 8) | (uint16_t)bytes[5]);
        if (numTables == 0 || len < 12 + (int)numTables * 16) {
            return 0;
        }
    }
    return 1;
}

int op_register_coretext_font(
    const char *familyName,
    int familyLen,
    const uint8_t *fontBytes,
    int fontLen
) {
    @autoreleasepool {
        NSString *key = opNormalizeFamilyKey(familyName, familyLen);
        if (!key || !opHasValidSfntHeader(fontBytes, fontLen)) {
            return -1;
        }
        CFDataRef cfData = CFDataCreate(kCFAllocatorDefault, fontBytes, (CFIndex)fontLen);
        if (!cfData) return -2;
        CGDataProviderRef provider = CGDataProviderCreateWithCFData(cfData);
        CFRelease(cfData);
        if (!provider) return -3;
        CGFontRef cgFont = CGFontCreateWithDataProvider(provider);
        CGDataProviderRelease(provider);
        if (!cgFont) return -4;

        // Validate that CoreText can instantiate a CTFontRef from the CGFontRef.
        CTFontRef probeFont = CTFontCreateWithGraphicsFont(cgFont, 16.0, NULL, NULL);
        if (!probeFont) {
            CGFontRelease(cgFont);
            return -5;
        }
        CFRelease(probeFont);

        NSMutableDictionary<NSString *, id> *dict = opCustomCGFonts();
        @synchronized(dict) {
            dict[key] = CFBridgingRelease(cgFont);
        }
        return 0;
    }
}

int op_has_coretext_font(const char *familyName, int familyLen) {
    @autoreleasepool {
        NSString *key = opNormalizeFamilyKey(familyName, familyLen);
        if (!key) return 0;
        NSMutableDictionary<NSString *, id> *dict = opCustomCGFonts();
        @synchronized(dict) {
            return dict[key] != nil ? 1 : 0;
        }
    }
}

void op_clear_coretext_fonts(void) {
    @autoreleasepool {
        NSMutableDictionary<NSString *, id> *dict = opCustomCGFonts();
        @synchronized(dict) {
            [dict removeAllObjects];
        }
    }
}

static CTFontRef opCreateCustomCTFont(NSString *familyKey, double fontSize, int fontWeight) {
    if (!familyKey) return NULL;
    CGFontRef cgFont = NULL;
    NSMutableDictionary<NSString *, id> *dict = opCustomCGFonts();
    @synchronized(dict) {
        id entry = dict[familyKey];
        if (entry) {
            cgFont = (__bridge CGFontRef)entry;
            CGFontRetain(cgFont);
        }
    }
    if (!cgFont) return NULL;
    CTFontRef baseFont = CTFontCreateWithGraphicsFont(cgFont, (CGFloat)fontSize, NULL, NULL);
    CGFontRelease(cgFont);
    if (!baseFont) return NULL;

    // If this is a variable font with a 'wght' axis, apply the requested numeric weight.
    CFArrayRef axes = CTFontCopyVariationAxes(baseFont);
    if (axes) {
        BOOL hasWeightAxis = NO;
        CFIndex count = CFArrayGetCount(axes);
        for (CFIndex i = 0; i < count; i++) {
            CFDictionaryRef axisDict = (CFDictionaryRef)CFArrayGetValueAtIndex(axes, i);
            CFNumberRef axisId = (CFNumberRef)CFDictionaryGetValue(axisDict, kCTFontVariationAxisIdentifierKey);
            int32_t tag = 0;
            if (axisId && CFNumberGetValue(axisId, kCFNumberSInt32Type, &tag) && tag == 0x77676874) {
                hasWeightAxis = YES;
                break;
            }
        }
        CFRelease(axes);
        if (hasWeightAxis && fontWeight >= 100 && fontWeight <= 900) {
            int32_t wghtTag = 0x77676874;
            double wghtVal = (double)fontWeight;
            CFNumberRef keyNum = CFNumberCreate(kCFAllocatorDefault, kCFNumberSInt32Type, &wghtTag);
            CFNumberRef valNum = CFNumberCreate(kCFAllocatorDefault, kCFNumberDoubleType, &wghtVal);
            if (keyNum && valNum) {
                const void *vKeys[] = { keyNum };
                const void *vVals[] = { valNum };
                CFDictionaryRef varDict = CFDictionaryCreate(
                    kCFAllocatorDefault, vKeys, vVals, 1,
                    &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks
                );
                if (varDict) {
                    const void *aKeys[] = { kCTFontVariationAttribute };
                    const void *aVals[] = { varDict };
                    CFDictionaryRef attrDict = CFDictionaryCreate(
                        kCFAllocatorDefault, aKeys, aVals, 1,
                        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks
                    );
                    if (attrDict) {
                        CTFontDescriptorRef varDesc = CTFontDescriptorCreateWithAttributes(attrDict);
                        if (varDesc) {
                            CTFontRef varied = CTFontCreateCopyWithAttributes(baseFont, (CGFloat)fontSize, NULL, varDesc);
                            if (varied) {
                                CFRelease(baseFont);
                                baseFont = varied;
                            }
                            CFRelease(varDesc);
                        }
                        CFRelease(attrDict);
                    }
                    CFRelease(varDict);
                }
            }
            if (keyNum) CFRelease(keyNum);
            if (valNum) CFRelease(valNum);
        }
    }
    return baseFont;
}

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

static NSFont *opCreateSystemFont(double fontSize, int fontWeight, int isMonospace, int fontFlags) {
    NSFontWeight nsWeight = opMapFontWeight(fontWeight);
    int isRounded = (fontFlags & 1) != 0;
    int isMonospacedDigit = (fontFlags & 2) != 0;
    if (isMonospace) {
        return [NSFont monospacedSystemFontOfSize:(CGFloat)fontSize weight:nsWeight];
    }
    if (isMonospacedDigit) {
        return [NSFont monospacedDigitSystemFontOfSize:(CGFloat)fontSize weight:nsWeight];
    }
    NSFont *sysFont = [NSFont systemFontOfSize:(CGFloat)fontSize weight:nsWeight];
    if (isRounded && sysFont) {
        NSFontDescriptor *desc = [sysFont.fontDescriptor fontDescriptorWithDesign:NSFontDescriptorSystemDesignRounded];
        if (desc) {
            NSFont *rounded = [NSFont fontWithDescriptor:desc size:(CGFloat)fontSize];
            if (rounded) sysFont = rounded;
        }
    }
    return sysFont;
}

int op_measure_coretext(
    const char *utf8Text,
    int textLen,
    double maxWidthPt,
    double fontSize,
    int fontWeight,
    double letterSpacing,
    int useCustomTracking,
    int maxLines,
    int isMonospace,
    int fontFlags,
    const int *spanTriples,
    int spanCount,
    double *outWidthPt,
    int *outLineCount
) {
    @autoreleasepool {
        if (!utf8Text || textLen <= 0 || !outWidthPt || !outLineCount) return -1;
        NSString *str = [[NSString alloc] initWithBytes:utf8Text length:(NSUInteger)textLen encoding:NSUTF8StringEncoding];
        if (!str) return -2;
        NSFont *sysFont = opCreateSystemFont(fontSize, fontWeight, isMonospace, fontFlags);
        if (!sysFont) return -3;
        NSMutableDictionary *attrs = [NSMutableDictionary dictionaryWithObjectsAndKeys:
            (id)sysFont, (id)kCTFontAttributeName,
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
                NSFont *spanFont = opCreateSystemFont(fontSize, sWeight, isMonospace, fontFlags);
                if (spanFont) {
                    [attrStr addAttribute:(id)kCTFontAttributeName value:spanFont range:NSMakeRange((NSUInteger)sStart, (NSUInteger)sLen)];
                }
            }
        }
        CTFramesetterRef framesetter = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)attrStr);
        double wrapW = (maxWidthPt > 0.0 && maxWidthPt < 1e5) ? maxWidthPt : 1e5;
        CGPathRef path = CGPathCreateWithRect(CGRectMake(0, 0, (CGFloat)wrapW, 1e5), NULL);
        CTFrameRef frame = CTFramesetterCreateFrame(framesetter, CFRangeMake(0, 0), path, NULL);
        CFArrayRef lines = CTFrameGetLines(frame);
        CFIndex lineCount = CFArrayGetCount(lines);
        CFIndex effectiveCount = (maxLines > 0 && lineCount > maxLines) ? maxLines : lineCount;
        NSMutableArray *measLines = [NSMutableArray arrayWithCapacity:(NSUInteger)effectiveCount];
        for (CFIndex i = 0; i < effectiveCount; i++) {
            [measLines addObject:(__bridge id)CFArrayGetValueAtIndex(lines, i)];
        }
        if (effectiveCount == 2 && maxLines != 1 && effectiveCount == lineCount) {
            CTLineRef prevLine = (__bridge CTLineRef)measLines[(NSUInteger)(effectiveCount - 2)];
            CTLineRef lastLine = (__bridge CTLineRef)measLines[(NSUInteger)(effectiveCount - 1)];
            CFRange prevRange = CTLineGetStringRange(prevLine);
            CFRange lastRange = CTLineGetStringRange(lastLine);
            NSString *prevStr = [str substringWithRange:NSMakeRange((NSUInteger)prevRange.location, (NSUInteger)prevRange.length)];
            NSString *lastStr = [[str substringWithRange:NSMakeRange((NSUInteger)lastRange.location, (NSUInteger)lastRange.length)]
                stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
            BOOL prevEndsNewline = [prevStr hasSuffix:@"\\n"];
            BOOL lastIsSingleWord = ([lastStr length] > 0) && ([lastStr rangeOfCharacterFromSet:[NSCharacterSet whitespaceCharacterSet]].location == NSNotFound);
            if (!prevEndsNewline && lastIsSingleWord) {
                NSString *prevTrim = [prevStr stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
                NSRange lastSpace = [prevTrim rangeOfCharacterFromSet:[NSCharacterSet whitespaceCharacterSet] options:NSBackwardsSearch];
                if (lastSpace.location != NSNotFound && lastSpace.location > 0) {
                    NSUInteger splitOffset = (NSUInteger)prevRange.location + lastSpace.location + 1;
                    NSUInteger newPrevLen = lastSpace.location;
                    NSUInteger newLastLen = (NSUInteger)(lastRange.location + lastRange.length) - splitOffset;
                    NSAttributedString *candLastAttr = [attrStr attributedSubstringFromRange:NSMakeRange(splitOffset, newLastLen)];
                    CTLineRef candLast = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)candLastAttr);
                    if (candLast) {
                        CGFloat cAsc = 0, cDesc = 0, cLead = 0;
                        double candLastW = CTLineGetTypographicBounds(candLast, &cAsc, &cDesc, &cLead) - CTLineGetTrailingWhitespaceWidth(candLast);
                        if (candLastW <= wrapW + 0.5) {
                            NSAttributedString *candPrevAttr = [attrStr attributedSubstringFromRange:NSMakeRange((NSUInteger)prevRange.location, newPrevLen)];
                            CTLineRef candPrev = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)candPrevAttr);
                            if (candPrev) {
                                measLines[(NSUInteger)(effectiveCount - 2)] = (__bridge_transfer id)candPrev;
                                measLines[(NSUInteger)(effectiveCount - 1)] = (__bridge_transfer id)candLast;
                                candLast = NULL;
                            }
                        }
                        if (candLast) CFRelease(candLast);
                    }
                }
            }
        }
        double maxLineW = 0.0;
        for (CFIndex i = 0; i < effectiveCount; i++) {
            CTLineRef line = (__bridge CTLineRef)measLines[(NSUInteger)i];
            CGFloat asc = 0, desc = 0, lead = 0;
            double lw = CTLineGetTypographicBounds(line, &asc, &desc, &lead) - CTLineGetTrailingWhitespaceWidth(line);
            if (lw > maxLineW) maxLineW = lw;
        }
        *outWidthPt = maxLineW;
        *outLineCount = (int)(effectiveCount > 0 ? effectiveCount : 1);
        CFRelease(frame);
        CGPathRelease(path);
        CFRelease(framesetter);
        return 0;
    }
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
    double lineSpacing,
    double letterSpacing,
    int useCustomTracking,
    int maxLines,
    int isMonospace,
    int isRounded,
    const char *customFontFamily,
    int customFontFamilyLen,
    const int *spanTriples,
    const double *spanColors,
    int spanCount,
    int *outUsedCustomFont,
    uint8_t *outRgba,
    int outBufBytes
) {
    @autoreleasepool {
        if (outUsedCustomFont) *outUsedCustomFont = 0;
        int pxW = (int)ceil(widthPt * scale);
        int pxH = (int)ceil(heightPt * scale);
        if (pxW <= 0 || pxH <= 0 || outBufBytes < pxW * pxH * 4) return -1;
        memset(outRgba, 0, (size_t)pxW * (size_t)pxH * 4);

        NSString *str = [[NSString alloc] initWithBytes:utf8Text length:(NSUInteger)textLen encoding:NSUTF8StringEncoding];
        if (!str) return -2;

        NSString *customKey = opNormalizeFamilyKey(customFontFamily, customFontFamilyLen);
        CTFontRef customCtFont = customKey ? opCreateCustomCTFont(customKey, fontSize, fontWeight) : NULL;
        BOOL usedCustom = (customCtFont != NULL);
        if (outUsedCustomFont) *outUsedCustomFont = usedCustom ? 1 : 0;

        NSFont *sysFont = nil;
        if (!usedCustom) {
            sysFont = opCreateSystemFont(fontSize, fontWeight, isMonospace, isRounded);
            if (!sysFont) return -3;
        }

        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGFloat comps[4] = { (CGFloat)r, (CGFloat)g, (CGFloat)b, (CGFloat)a };
        CGColorRef cgColor = CGColorCreate(cs, comps);

        id primaryFontObj = usedCustom ? (__bridge id)customCtFont : (id)sysFont;
        NSMutableDictionary *attrs = [NSMutableDictionary dictionaryWithObjectsAndKeys:
            primaryFontObj, (id)kCTFontAttributeName,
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
                NSRange sRange = NSMakeRange((NSUInteger)sStart, (NSUInteger)sLen);
                if (sWeight != fontWeight) {
                    if (usedCustom) {
                        CTFontRef spanCustom = opCreateCustomCTFont(customKey, fontSize, sWeight);
                        if (spanCustom) {
                            [attrStr addAttribute:(id)kCTFontAttributeName value:(__bridge id)spanCustom range:sRange];
                            CFRelease(spanCustom);
                        }
                    } else {
                        NSFont *spanFont = opCreateSystemFont(fontSize, sWeight, isMonospace, isRounded);
                        if (spanFont) {
                            [attrStr addAttribute:(id)kCTFontAttributeName value:spanFont range:sRange];
                        }
                    }
                }
                if (spanColors && spanColors[si * 4] >= 0.0) {
                    CGFloat sComps[4] = {
                        (CGFloat)spanColors[si * 4],
                        (CGFloat)spanColors[si * 4 + 1],
                        (CGFloat)spanColors[si * 4 + 2],
                        (CGFloat)spanColors[si * 4 + 3]
                    };
                    CGColorRef sCgColor = CGColorCreate(cs, sComps);
                    if (sCgColor) {
                        [attrStr addAttribute:(id)kCTForegroundColorAttributeName value:(__bridge id)sCgColor range:sRange];
                        CGColorRelease(sCgColor);
                    }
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
            CGContextSetAllowsFontSubpixelPositioning(ctx, true);
            CGContextSetShouldSubpixelPositionFonts(ctx, true);
            CGContextSetAllowsFontSubpixelQuantization(ctx, true);
            CGContextSetShouldSubpixelQuantizeFonts(ctx, true);
            CGContextScaleCTM(ctx, (CGFloat)scale, (CGFloat)scale);

            CFArrayRef lines = CTFrameGetLines(frame);
            CFIndex lineCount = CFArrayGetCount(lines);
            CFIndex drawCount = (maxLines > 0 && lineCount > maxLines) ? maxLines : lineCount;

            // iOS 14+ SwiftUI uses NSLineBreakStrategyPushOut by default: if the final line is a single
            // orphan word (no internal spaces), pull the last word from the previous line when it fits.
            NSMutableArray *drawLines = [NSMutableArray arrayWithCapacity:(NSUInteger)drawCount];
            for (CFIndex i = 0; i < drawCount; i++) {
                [drawLines addObject:(__bridge id)CFArrayGetValueAtIndex(lines, i)];
            }
            if (drawCount == 2 && maxLines != 1 && drawCount == lineCount) {
                CTLineRef prevLine = (__bridge CTLineRef)drawLines[(NSUInteger)(drawCount - 2)];
                CTLineRef lastLine = (__bridge CTLineRef)drawLines[(NSUInteger)(drawCount - 1)];
                CFRange prevRange = CTLineGetStringRange(prevLine);
                CFRange lastRange = CTLineGetStringRange(lastLine);
                NSString *prevStr = [str substringWithRange:NSMakeRange((NSUInteger)prevRange.location, (NSUInteger)prevRange.length)];
                NSString *lastStr = [[str substringWithRange:NSMakeRange((NSUInteger)lastRange.location, (NSUInteger)lastRange.length)]
                    stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                BOOL prevEndsNewline = [prevStr hasSuffix:@"\\n"];
                BOOL lastIsSingleWord = ([lastStr length] > 0) && ([lastStr rangeOfCharacterFromSet:[NSCharacterSet whitespaceCharacterSet]].location == NSNotFound);
                if (!prevEndsNewline && lastIsSingleWord) {
                    NSString *prevTrim = [prevStr stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
                    NSRange lastSpace = [prevTrim rangeOfCharacterFromSet:[NSCharacterSet whitespaceCharacterSet] options:NSBackwardsSearch];
                    if (lastSpace.location != NSNotFound && lastSpace.location > 0) {
                        NSUInteger splitOffset = (NSUInteger)prevRange.location + lastSpace.location + 1;
                        NSUInteger newPrevLen = lastSpace.location;
                        NSUInteger newLastLen = (NSUInteger)(lastRange.location + lastRange.length) - splitOffset;
                        NSAttributedString *candLastAttr = [attrStr attributedSubstringFromRange:NSMakeRange(splitOffset, newLastLen)];
                        CTLineRef candLast = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)candLastAttr);
                        if (candLast) {
                            CGFloat cAsc = 0, cDesc = 0, cLead = 0;
                            double candLastW = CTLineGetTypographicBounds(candLast, &cAsc, &cDesc, &cLead) - CTLineGetTrailingWhitespaceWidth(candLast);
                            if (candLastW <= frameW + 0.5) {
                                NSAttributedString *candPrevAttr = [attrStr attributedSubstringFromRange:NSMakeRange((NSUInteger)prevRange.location, newPrevLen)];
                                CTLineRef candPrev = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)candPrevAttr);
                                if (candPrev) {
                                    drawLines[(NSUInteger)(drawCount - 2)] = (__bridge_transfer id)candPrev;
                                    drawLines[(NSUInteger)(drawCount - 1)] = (__bridge_transfer id)candLast;
                                    candLast = NULL;
                                }
                            }
                            if (candLast) CFRelease(candLast);
                        }
                    }
                }
            }

            double topY = (double)pxH / scale;
            double fontAscent = usedCustom ? (double)CTFontGetAscent(customCtFont) : (double)sysFont.ascender;
            double fontDescent = usedCustom ? (double)CTFontGetDescent(customCtFont) : (double)(-sysFont.descender);
            double fontLeading = usedCustom ? (double)CTFontGetLeading(customCtFont) : 0.0;
            double natLineH = usedCustom ? (fontAscent + fontDescent + fontLeading) : round(fontAscent + fontDescent);

            double metricAscent = usedCustom ? fontAscent : (fontSize * OP_IOS_SF_ASCENDER / OP_IOS_SF_UNITS_PER_EM);
            double metricDescent = usedCustom ? fontDescent : (fontSize * OP_IOS_SF_DESCENDER / OP_IOS_SF_UNITS_PER_EM);
            double metricLineH = usedCustom ? natLineH : (metricAscent + metricDescent);
            double iosBoxLineH = usedCustom ? natLineH : (ceil(metricLineH * scale) / scale);
            double explicitLineH = (lineHeight > 0.0) ? lineHeight : 0.0;
            double extraLineSpacing = (lineSpacing > 0.0) ? lineSpacing : ((lineHeight < 0.0) ? (-lineHeight) : 0.0);
            BOOL isSyntheticDefaultLH = (!usedCustom && explicitLineH > 0.0 && fabs(explicitLineH - fontSize * 1.19) < 0.05);
            double defaultMultiStep = (!usedCustom && extraLineSpacing > 0.0)
                ? (metricLineH + extraLineSpacing)
                : ((!usedCustom && fabs(fontSize - 12.0) < 0.1) ? 16.0 : iosBoxLineH);
            double step = (explicitLineH > 0.0)
                ? (isSyntheticDefaultLH ? defaultMultiStep : explicitLineH)
                : (extraLineSpacing > 0.0 ? (metricLineH + extraLineSpacing) : natLineH);
            double lineHeightBaseline = isSyntheticDefaultLH
                ? metricAscent
                : ((explicitLineH >= metricLineH)
                    ? (explicitLineH + metricAscent - metricDescent) / 2.0
                    : explicitLineH - metricDescent);

            for (CFIndex i = 0; i < drawCount; i++) {
                CTLineRef line = (__bridge CTLineRef)drawLines[(NSUInteger)i];
                CGFloat lAsc = 0, lDesc = 0, lLead = 0;
                double lineW = CTLineGetTypographicBounds(line, &lAsc, &lDesc, &lLead);
                double useAsc = lAsc > fontAscent ? (double)lAsc : fontAscent;
                double firstBaseline = (explicitLineH > 0.0)
                    ? ((!usedCustom && !isSyntheticDefaultLH && fontSize >= 12.0 && fontSize <= 14.0 && explicitLineH <= metricLineH) ? (lineHeightBaseline - 1.0 / scale) : lineHeightBaseline)
                    : ((!usedCustom && fontSize >= 11.0 && fontSize <= 33.0) ? (useAsc - 1.0 / scale) : useAsc);
                double baselineFromTop = round((firstBaseline + (double)i * step) * scale) / scale;
                double cgY = topY - baselineFromTop;
                double cgX = 0.0;
                if (textAlign == 1) cgX = fmax(0.0, (widthPt - lineW) / 2.0);
                else if (textAlign == 2) cgX = fmax(0.0, widthPt - lineW);

                CGContextSetTextPosition(ctx, (CGFloat)cgX, (CGFloat)cgY);
                CTLineDraw(line, ctx);
            }
            CGContextRelease(ctx);
        }

        if (customCtFont) CFRelease(customCtFont);
        CFRelease(frame);
        CGPathRelease(path);
        CFRelease(framesetter);
        CGColorRelease(cgColor);
        CGColorSpaceRelease(cs);
        return 0;
    }
}
`;

type CoreTextMeasureFn = (
  utf8Text: FfiPtr,
  textLen: number,
  maxWidthPt: number,
  fontSize: number,
  fontWeight: number,
  letterSpacing: number,
  useCustomTracking: number,
  maxLines: number,
  isMonospace: number,
  fontFlags: number,
  spanTriples: FfiPtr,
  spanCount: number,
  outWidthPt: FfiPtr,
  outLineCount: FfiPtr
) => number;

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
  lineSpacing: number,
  letterSpacing: number,
  useCustomTracking: number,
  maxLines: number,
  isMonospace: number,
  isRounded: number,
  customFontFamily: FfiPtr,
  customFontFamilyLen: number,
  spanTriples: FfiPtr,
  spanColors: FfiPtr,
  spanCount: number,
  outUsedCustomFont: FfiPtr,
  outRgba: FfiPtr,
  outBufBytes: number
) => number;

type CoreTextRegisterFontFn = (
  familyName: FfiPtr,
  familyLen: number,
  fontBytes: FfiPtr,
  fontLen: number
) => number;

type CoreTextHasFontFn = (familyName: FfiPtr, familyLen: number) => number;
type CoreTextClearFontsFn = () => void;

interface CoreTextLibrarySymbols {
  measure: CoreTextMeasureFn;
  rasterize: CoreTextFn;
  registerFont: CoreTextRegisterFontFn;
  hasFont: CoreTextHasFontFn;
  clearFonts: CoreTextClearFontsFn;
}

let coreTextSyms: CoreTextLibrarySymbols | null = null;
let coreTextInitAttempted = false;
const registeredCoreTextFontSignatures = new Map<string, string>();
let coreTextRegistryListenerInstalled = false;

function ensureCoreTextSyms(): CoreTextLibrarySymbols | null {
  if (coreTextInitAttempted) return coreTextSyms;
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
      op_register_coretext_font: {
        args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.i32],
        returns: FFIType.i32,
      },
      op_has_coretext_font: {
        args: [FFIType.ptr, FFIType.i32],
        returns: FFIType.i32,
      },
      op_clear_coretext_fonts: {
        args: [],
        returns: FFIType.void,
      },
      op_measure_coretext: {
        args: [
          FFIType.ptr,
          FFIType.i32,
          FFIType.f64,
          FFIType.f64,
          FFIType.i32,
          FFIType.f64,
          FFIType.i32,
          FFIType.i32,
          FFIType.i32,
          FFIType.i32,
          FFIType.ptr,
          FFIType.i32,
          FFIType.ptr,
          FFIType.ptr,
        ],
        returns: FFIType.i32,
      },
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
          FFIType.f64,
          FFIType.i32,
          FFIType.i32,
          FFIType.i32,
          FFIType.i32,
          FFIType.ptr,
          FFIType.i32,
          FFIType.ptr,
          FFIType.ptr,
          FFIType.i32,
          FFIType.ptr,
          FFIType.ptr,
          FFIType.i32,
        ],
        returns: FFIType.i32,
      },
    });
    coreTextSyms = {
      measure: lib.symbols.op_measure_coretext as unknown as CoreTextMeasureFn,
      rasterize: lib.symbols.op_rasterize_coretext as unknown as CoreTextFn,
      registerFont: lib.symbols.op_register_coretext_font as unknown as CoreTextRegisterFontFn,
      hasFont: lib.symbols.op_has_coretext_font as unknown as CoreTextHasFontFn,
      clearFonts: lib.symbols.op_clear_coretext_fonts as unknown as CoreTextClearFontsFn,
    };
    if (!coreTextRegistryListenerInstalled) {
      coreTextRegistryListenerInstalled = true;
      onCustomFontRegistryChange((event) => {
        if (event.type === 'clear') {
          clearCoreTextCustomFonts();
        }
      });
    }
    return coreTextSyms;
  } catch {
    return null;
  }
}

function fontPayloadSignature(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  let h = 2166136261 >>> 0;
  const step = Math.max(1, Math.floor(len / 64));
  for (let i = 0; i < len; i += step) {
    h ^= bytes[i]!;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${len}:${h.toString(16)}`;
}

/**
 * Registers in-memory custom TTF/OTF font bytes with macOS CoreText via
 * `CGFontCreateWithDataProvider` + `CTFontCreateWithGraphicsFont`.
 * Returns `false` gracefully (without throwing/crashing) on non-macOS or malformed payloads.
 */
export function registerCustomFontWithCoreText(
  family: string,
  data: ArrayBuffer | Uint8Array
): boolean {
  const syms = ensureCoreTextSyms();
  if (!syms || !bunFfiModule || !family) return false;
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (!isValidFontPayload(bytes)) return false;
  const normKey = family.trim().toLowerCase();
  if (!normKey) return false;
  const sig = fontPayloadSignature(bytes);
  if (registeredCoreTextFontSignatures.get(normKey) === sig) {
    return true;
  }
  const familyUtf8 = textEncoder.encode(normKey);
  const rc = syms.registerFont(
    bunFfiModule.ptr(familyUtf8),
    familyUtf8.byteLength,
    bunFfiModule.ptr(bytes),
    bytes.byteLength
  );
  if (rc === 0) {
    registeredCoreTextFontSignatures.set(normKey, sig);
    return true;
  }
  return false;
}

/** Returns true if `family` is currently registered in macOS CoreText. */
export function hasCoreTextCustomFont(family: string): boolean {
  const syms = ensureCoreTextSyms();
  if (!syms || !bunFfiModule || !family) return false;
  const normKey = family.trim().toLowerCase();
  if (!normKey) return false;
  const familyUtf8 = textEncoder.encode(normKey);
  return syms.hasFont(bunFfiModule.ptr(familyUtf8), familyUtf8.byteLength) === 1;
}

/** Clears all custom TTF/OTF fonts registered with macOS CoreText. */
export function clearCoreTextCustomFonts(): void {
  registeredCoreTextFontSignatures.clear();
  if (coreTextSyms) {
    coreTextSyms.clearFonts();
  }
}

export function measureTextWithCoreText(
  params: CoreTextMeasureParams
): CoreTextMeasuredResult | null {
  const syms = ensureCoreTextSyms();
  if (!syms || !bunFfiModule || !params.text || params.fontSize <= 0) {
    return null;
  }
  const utf8 = textEncoder.encode(params.text);
  if (utf8.byteLength === 0) return null;
  const useCustomTracking =
    typeof params.letterSpacing === 'number' && Number.isFinite(params.letterSpacing) ? 1 : 0;
  const validSpans = Array.isArray(params.spans) && params.spans.length > 0 ? params.spans : [];
  const spanTriples = new Int32Array(Math.max(1, validSpans.length * 3));
  for (let i = 0; i < validSpans.length; i++) {
    const sp = validSpans[i]!;
    spanTriples[i * 3] = Math.max(0, Math.floor(sp.start));
    spanTriples[i * 3 + 1] = Math.max(0, Math.floor(sp.length));
    spanTriples[i * 3 + 2] = Math.round(sp.fontWeight);
  }
  const fontFlags = (params.isRounded ? 1 : 0) | (params.isMonospacedDigit ? 2 : 0);
  const outWidth = new Float64Array(1);
  const outLineCount = new Int32Array(1);
  const rc = syms.measure(
    bunFfiModule.ptr(utf8),
    utf8.byteLength,
    Number.isFinite(params.maxWidthPt) && params.maxWidthPt > 0 ? params.maxWidthPt : 1e5,
    params.fontSize,
    Math.round(params.fontWeight),
    useCustomTracking ? params.letterSpacing! : 0,
    useCustomTracking,
    typeof params.maxLines === 'number' && params.maxLines > 0 ? Math.floor(params.maxLines) : 0,
    params.isMonospace ? 1 : 0,
    fontFlags,
    bunFfiModule.ptr(spanTriples),
    validSpans.length,
    bunFfiModule.ptr(outWidth),
    bunFfiModule.ptr(outLineCount)
  );
  if (rc !== 0) return null;
  return {
    width: outWidth[0] ?? 0,
    lineCount: Math.max(1, outLineCount[0] ?? 1),
  };
}

export function rasterizeTextWithCoreText(
  params: CoreTextRasterizeParams
): CoreTextRasterizedBitmap | null {
  const syms = ensureCoreTextSyms();
  if (
    !syms ||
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
  const spanColors = new Float64Array(Math.max(4, validSpans.length * 4));
  spanColors.fill(-1);
  for (let i = 0; i < validSpans.length; i++) {
    const sp = validSpans[i]!;
    spanTriples[i * 3] = Math.max(0, Math.floor(sp.start));
    spanTriples[i * 3 + 1] = Math.max(0, Math.floor(sp.length));
    spanTriples[i * 3 + 2] = Math.round(sp.fontWeight);
    if (
      typeof sp.colorR === 'number' &&
      typeof sp.colorG === 'number' &&
      typeof sp.colorB === 'number' &&
      typeof sp.colorA === 'number'
    ) {
      spanColors[i * 4] = sp.colorR;
      spanColors[i * 4 + 1] = sp.colorG;
      spanColors[i * 4 + 2] = sp.colorB;
      spanColors[i * 4 + 3] = sp.colorA;
    }
  }
  const customFamilyBytes =
    params.customFontFamily && params.customFontFamily.trim().length > 0
      ? textEncoder.encode(params.customFontFamily.trim())
      : new Uint8Array(1);
  const customFamilyLen =
    params.customFontFamily && params.customFontFamily.trim().length > 0
      ? customFamilyBytes.byteLength
      : 0;
  const fontFlags = (params.isRounded ? 1 : 0) | (params.isMonospacedDigit ? 2 : 0);
  const outUsedCustom = new Int32Array(1);
  const rc = syms.rasterize(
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
    typeof params.lineHeight === 'number' && Number.isFinite(params.lineHeight) && params.lineHeight > 0
      ? params.lineHeight
      : 0,
    typeof params.lineSpacing === 'number' && Number.isFinite(params.lineSpacing)
      ? params.lineSpacing
      : 0,
    useCustomTracking ? params.letterSpacing! : 0,
    useCustomTracking,
    typeof params.maxLines === 'number' && params.maxLines > 0 ? Math.floor(params.maxLines) : 0,
    params.isMonospace ? 1 : 0,
    fontFlags,
    bunFfiModule.ptr(customFamilyBytes),
    customFamilyLen,
    bunFfiModule.ptr(spanTriples),
    bunFfiModule.ptr(spanColors),
    validSpans.length,
    bunFfiModule.ptr(outUsedCustom),
    bunFfiModule.ptr(rgba),
    rgba.byteLength
  );
  if (rc !== 0) return null;
  return { widthPx, heightPx, rgba, usedCustomFont: outUsedCustom[0] === 1 };
}
