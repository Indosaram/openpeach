import { describe, expect, test } from 'bun:test';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_SPRING, fallbackStepSpring } from '../src/index.ts';

interface OpenPeachWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  op_wasm_spring_step(
    value: number,
    velocity: number,
    target: number,
    dt: number,
    stiffness: number,
    damping: number,
    mass: number
  ): number;
  op_wasm_spring_velocity(
    value: number,
    velocity: number,
    target: number,
    dt: number,
    stiffness: number,
    damping: number,
    mass: number
  ): number;
  op_wasm_fnv1a(ptr: number, len: number): number;
  op_wasm_alloc(size: number): number;
  op_wasm_dealloc(ptr: number, size: number): void;
  op_wasm_rgba_diff(aPtr: number, bPtr: number, pixelCount: number, threshold: number): number;
}

const WASM_PATH = resolve(import.meta.dir, '../../web/public/openpeach_engine.wasm');
const WORKER_PATH = resolve(import.meta.dir, '../../web/public/compositor-worker.js');

async function loadWasm(): Promise<OpenPeachWasmExports> {
  const bytes = readFileSync(WASM_PATH);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return instance.exports as OpenPeachWasmExports;
}

function hashStringWasm(wasm: OpenPeachWasmExports, input: string): string {
  const encoded = new TextEncoder().encode(input);
  if (encoded.length === 0) {
    return (wasm.op_wasm_fnv1a(0, 0) >>> 0).toString(16).padStart(8, '0');
  }
  const ptr = wasm.op_wasm_alloc(encoded.length);
  expect(ptr).toBeGreaterThan(0);
  try {
    new Uint8Array(wasm.memory.buffer, ptr, encoded.length).set(encoded);
    const hash = wasm.op_wasm_fnv1a(ptr, encoded.length) >>> 0;
    return hash.toString(16).padStart(8, '0');
  } finally {
    wasm.op_wasm_dealloc(ptr, encoded.length);
  }
}

describe('OpenPeach wasm32-unknown-unknown Engine Binary', () => {
  test('packages/web/public/openpeach_engine.wasm exists, is compact KB-scale, and exports C ABI', async () => {
    const stat = statSync(WASM_PATH);
    expect(stat.size).toBeGreaterThan(256);
    expect(stat.size).toBeLessThan(65536);

    const wasm = await loadWasm();
    expect(wasm.memory).toBeInstanceOf(WebAssembly.Memory);
    expect(typeof wasm.op_wasm_spring_step).toBe('function');
    expect(typeof wasm.op_wasm_spring_velocity).toBe('function');
    expect(typeof wasm.op_wasm_fnv1a).toBe('function');
    expect(typeof wasm.op_wasm_alloc).toBe('function');
    expect(typeof wasm.op_wasm_dealloc).toBe('function');
    expect(typeof wasm.op_wasm_rgba_diff).toBe('function');
  });

  test('op_wasm_spring_step & op_wasm_spring_velocity match the TS fallbackStepSpring integrator', async () => {
    const wasm = await loadWasm();
    const { stiffness, damping, mass, precision } = DEFAULT_SPRING;
    const dt = 1 / 60;

    // Single step from rest equals the TS integrator (no settle snap applies this far from target)
    const tsFirst = fallbackStepSpring({ value: 0, velocity: 0 }, 100, dt, DEFAULT_SPRING);
    expect(tsFirst.settled).toBe(false);
    expect(wasm.op_wasm_spring_step(0, 0, 100, dt, stiffness, damping, mass)).toBe(tsFirst.value);
    expect(wasm.op_wasm_spring_velocity(0, 0, 100, dt, stiffness, damping, mass)).toBe(
      tsFirst.velocity
    );

    // 120-frame trajectory matches TS fallbackStepSpring identically
    let wasmVal = 0;
    let wasmVel = 0;
    let tsState = { value: 0, velocity: 0, settled: false };

    for (let i = 0; i < 120; i++) {
      const nextVal = wasm.op_wasm_spring_step(wasmVal, wasmVel, 100, dt, stiffness, damping, mass);
      const nextVel = wasm.op_wasm_spring_velocity(wasmVal, wasmVel, 100, dt, stiffness, damping, mass);
      const settled = Math.abs(nextVal - 100) <= precision && Math.abs(nextVel) <= precision;
      wasmVal = settled ? 100 : nextVal;
      wasmVel = settled ? 0 : nextVel;

      tsState = fallbackStepSpring(tsState, 100, dt, DEFAULT_SPRING);
      expect(wasmVal).toBe(tsState.value);
      expect(wasmVel).toBe(tsState.velocity);
    }

    expect(wasmVal).toBe(100);
    expect(wasmVel).toBe(0);

    // Long frames are capped (not clamped to one step) and invalid mass falls back like TS
    const tsCapped = fallbackStepSpring({ value: 0, velocity: 0 }, 100, 10.0, {
      ...DEFAULT_SPRING,
      mass: 0,
    });
    expect(wasm.op_wasm_spring_step(0, 0, 100, 10.0, stiffness, damping, 0)).toBe(tsCapped.value);
    expect(wasm.op_wasm_spring_velocity(0, 0, 100, 10.0, stiffness, damping, 0)).toBe(
      tsCapped.velocity
    );
  });

  test('op_wasm spring is bit-identical to fallbackStepSpring across frame lengths', async () => {
    const wasm = await loadWasm();
    const { stiffness, damping, mass, precision } = DEFAULT_SPRING;

    for (const dt of [0, 1 / 240, 1 / 120, 1 / 60, 0.016667, 1 / 30, 0.1, 1, Number.NaN]) {
      let wasmVal = -20;
      let wasmVel = 35;
      let tsState = { value: wasmVal, velocity: wasmVel, settled: false };
      for (let i = 0; i < 30; i++) {
        const nextVal = wasm.op_wasm_spring_step(wasmVal, wasmVel, 100, dt, stiffness, damping, mass);
        const nextVel = wasm.op_wasm_spring_velocity(wasmVal, wasmVel, 100, dt, stiffness, damping, mass);
        // Mirror the TS settle snap; dt <= 0 / NaN leaves the state untouched in both.
        const settled =
          dt > 0 && Math.abs(nextVal - 100) <= precision && Math.abs(nextVel) <= precision;
        wasmVal = settled ? 100 : nextVal;
        wasmVel = settled ? 0 : nextVel;

        tsState = fallbackStepSpring(tsState, 100, dt, DEFAULT_SPRING);
        expect(wasmVal).toBe(tsState.value);
        expect(wasmVel).toBe(tsState.velocity);
      }
    }
  });

  test('op_wasm_fnv1a matches standard 32-bit FNV-1a vectors and reuses freed allocations', async () => {
    const wasm = await loadWasm();

    expect(hashStringWasm(wasm, '')).toBe('811c9dc5');
    expect(hashStringWasm(wasm, 'a')).toBe('e40c292c');
    expect(hashStringWasm(wasm, 'foobar')).toBe('bf9cf968');

    // Verify allocator reclaims freed blocks
    const ptr1 = wasm.op_wasm_alloc(64);
    expect(ptr1).toBeGreaterThan(0);
    wasm.op_wasm_dealloc(ptr1, 64);
    const ptr2 = wasm.op_wasm_alloc(64);
    expect(ptr2).toBe(ptr1);
    wasm.op_wasm_dealloc(ptr2, 64);
  });

  test('op_wasm_rgba_diff counts differing pixels accurately across thresholds', async () => {
    const wasm = await loadWasm();

    const frameA = new Uint8Array([
      100, 100, 100, 255, // pixel 0: identical (max diff = 0)
      10, 20, 30, 255,    // pixel 1: differs by 3 in R
      50, 60, 70, 255,    // pixel 2: differs by 80 in G
      200, 200, 200, 255, // pixel 3: differs by 120 in B
    ]);
    const frameB = new Uint8Array([
      100, 100, 100, 255,
      13, 20, 30, 255,
      50, 140, 70, 255,
      200, 200, 80, 255,
    ]);

    const aPtr = wasm.op_wasm_alloc(frameA.byteLength);
    const bPtr = wasm.op_wasm_alloc(frameB.byteLength);
    expect(aPtr).toBeGreaterThan(0);
    expect(bPtr).toBeGreaterThan(0);
    expect(aPtr).not.toBe(bPtr);

    try {
      new Uint8Array(wasm.memory.buffer, aPtr, frameA.byteLength).set(frameA);
      new Uint8Array(wasm.memory.buffer, bPtr, frameB.byteLength).set(frameB);

      expect(wasm.op_wasm_rgba_diff(aPtr, bPtr, 4, 0)).toBe(3);
      expect(wasm.op_wasm_rgba_diff(aPtr, bPtr, 4, 3)).toBe(2);
      expect(wasm.op_wasm_rgba_diff(aPtr, bPtr, 4, 5)).toBe(2);
      expect(wasm.op_wasm_rgba_diff(aPtr, bPtr, 4, 80)).toBe(1);
      expect(wasm.op_wasm_rgba_diff(aPtr, bPtr, 4, 120)).toBe(0);
      expect(wasm.op_wasm_rgba_diff(aPtr, aPtr, 4, 0)).toBe(0);
    } finally {
      wasm.op_wasm_dealloc(aPtr, frameA.byteLength);
      wasm.op_wasm_dealloc(bPtr, frameB.byteLength);
    }
  });

  test('compositor-worker.js integrates WASM loader and WebGPU WGSL Liquid Glass pipeline', () => {
    const src = readFileSync(WORKER_PATH, 'utf8');
    expect(src).toContain('./openpeach_engine.wasm');
    expect(src).toContain('WebAssembly.instantiateStreaming');
    expect(src).toContain('op_wasm_spring_step');
    expect(src).toContain('op_wasm_spring_velocity');
    expect(src).toContain("getContext('webgpu')");
    expect(src).toContain('@vertex');
    expect(src).toContain('@fragment');
    expect(src).toContain('sd_rounded_box');
    expect(src).toContain("getContext('2d')");
  });
});
