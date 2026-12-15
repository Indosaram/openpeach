/**
 * OpenPeach Native Engine FFI Bridge (Bun FFI -> C++20 libopenpeach_engine)
 *
 * Loads `native/engine/build/libopenpeach_engine.<dylib|so|dll>` via `bun:ffi`
 * with clean, deterministic TypeScript fallback when the native library is not built.
 */

import fs from 'node:fs';
import path from 'node:path';
import { dlopen, FFIType, ptr, suffix } from 'bun:ffi';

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

export const DEFAULT_SPRING: SpringConfig = {
  stiffness: 260,
  damping: 26,
  mass: 1,
  precision: 0.01,
};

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
    outValue: ReturnType<typeof ptr>,
    outVelocity: ReturnType<typeof ptr>
  ) => number;
  op_fnv1a_hash: (data: ReturnType<typeof ptr>, len: number) => number;
  op_rgba_diff_count: (
    a: ReturnType<typeof ptr>,
    b: ReturnType<typeof ptr>,
    pixelCount: number,
    threshold: number,
    outHeatmap: ReturnType<typeof ptr> | null
  ) => number | bigint;
  op_engine_version: () => { toString(): string } | string;
}

const textEncoder = new TextEncoder();
const springOutValue = new Float64Array(1);
const springOutVelocity = new Float64Array(1);

let nativeSymbols: NativeSymbols | null = null;
let loadedLibPath: string | null = null;

function resolveNativeLibraryPath(): string {
  if (process.env.OPENPEACH_NATIVE_LIB) {
    return path.resolve(process.env.OPENPEACH_NATIVE_LIB);
  }
  const libFile =
    process.platform === 'win32'
      ? `openpeach_engine.${suffix}`
      : `libopenpeach_engine.${suffix}`;
  return path.resolve(import.meta.dir, '../../../native/engine/build', libFile);
}

function loadNativeEngine(): void {
  const candidatePath = resolveNativeLibraryPath();
  if (!fs.existsSync(candidatePath)) {
    return;
  }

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

/**
 * Pure TypeScript fallback for damped harmonic oscillator spring step.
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

  const clampedDt = Math.min(Math.max(dtSec, 0.001), 0.05);
  const displacement = state.value - target;
  const springForce = -stiffness * displacement;
  const dampingForce = -damping * state.velocity;
  const acceleration = (springForce + dampingForce) / mass;

  const nextVelocity = state.velocity + acceleration * clampedDt;
  const nextValue = state.value + nextVelocity * clampedDt;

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
  if (!nativeSymbols) {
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
    ptr(springOutValue),
    ptr(springOutVelocity)
  );

  return {
    value: springOutValue[0]!,
    velocity: springOutVelocity[0]!,
    settled: settledInt === 1,
  };
}

/**
 * Computes a deterministic 32-bit FNV-1a hash as an unsigned 32-bit integer.
 */
export function nativeHashU32(input: string | Uint8Array): number {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  if (bytes.byteLength === 0) {
    return 2166136261;
  }

  if (nativeSymbols) {
    return nativeSymbols.op_fnv1a_hash(ptr(bytes), bytes.byteLength) >>> 0;
  }

  let h = 2166136261;
  for (let i = 0; i < bytes.byteLength; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Computes a deterministic 32-bit FNV-1a hash as an 8-character lowercase hex string.
 */
export function nativeHash(input: string | Uint8Array): string {
  return nativeHashU32(input).toString(16).padStart(8, '0');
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

  if (nativeSymbols) {
    const count = nativeSymbols.op_rgba_diff_count(
      ptr(a),
      ptr(b),
      pixelCount,
      clampedThreshold,
      outHeatmap ? ptr(outHeatmap) : null
    );
    return Number(count);
  }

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
