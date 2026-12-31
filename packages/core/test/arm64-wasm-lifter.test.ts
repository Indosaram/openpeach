import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  generateSwiftInterfaceStandIn,
  liftArm64BinaryToWasm,
  liftXcframeworkArm64ToWasm,
} from '../src/arm64-wasm-lifter.ts';

describe('Epic 4.2: Closed-Source ARM64 XCFramework → WebAssembly Binary Lifter', () => {
  test('lifts REAL clang-compiled ARM64 Mach-O static archive (.xcframework) to executable Wasm with exact output parity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-arm64-lift-'));
    try {
      const cSrc = join(dir, 'kmp_math.c');
      const objPath = join(dir, 'kmp_math.o');
      const xcfSliceDir = join(dir, 'SharedKMP.xcframework', 'ios-arm64', 'SharedKMP.framework');
      mkdirSync(xcfSliceDir, { recursive: true });
      const archivePath = join(xcfSliceDir, 'SharedKMP');

      // Real C functions exercising ALU, multiply, bitwise ops, and counted loops
      writeFileSync(
        cSrc,
        `
        int add_and_scale(int a, int b) {
          return (a + b) * 3 - 5;
        }
        int bitwise_mix(int x, int y) {
          return (x ^ y) | 7;
        }
        int sum_to_n(int n) {
          int acc = 0;
          for (int i = 1; i <= n; i++) {
            acc += i;
          }
          return acc;
        }
        int fib_iter(int n) {
          int a = 0, b = 1;
          for (int i = 0; i < n; i++) {
            int next = a + b;
            a = b;
            b = next;
          }
          return a;
        }
        `
      );

      const cc = Bun.spawnSync([
        'clang',
        '--target=arm64-apple-ios17.0',
        '-O1',
        '-fno-vectorize',
        '-fno-slp-vectorize',
        '-c',
        cSrc,
        '-o',
        objPath,
      ]);
      expect(cc.exitCode).toBe(0);

      // Pack into a real BSD static archive inside the XCFramework slice
      const ar = Bun.spawnSync(['ar', 'rcs', archivePath, objPath]);
      expect(ar.exitCode).toBe(0);

      const lifted = liftXcframeworkArm64ToWasm(join(dir, 'SharedKMP.xcframework'));
      expect(lifted.sliceBinaryPath).toBe(archivePath);
      expect(lifted.liftedSymbols).toContain('add_and_scale');
      expect(lifted.liftedSymbols).toContain('bitwise_mix');
      expect(lifted.liftedSymbols).toContain('sum_to_n');
      expect(lifted.liftedSymbols).toContain('fib_iter');
      expect(lifted.fallbackSymbols).toEqual([]);

      // Instantiate and execute the REAL lifted WebAssembly module!
      const { instance } = await WebAssembly.instantiate(lifted.wasmBytes);
      const exports = instance.exports as {
        add_and_scale: (a: number, b: number, c: number, d: number) => number;
        bitwise_mix: (a: number, b: number, c: number, d: number) => number;
        sum_to_n: (n: number, b: number, c: number, d: number) => number;
        fib_iter: (n: number, b: number, c: number, d: number) => number;
      };

      expect(exports.add_and_scale(10, 4, 0, 0)).toBe(37);
      expect(exports.add_and_scale(-2, 5, 0, 0)).toBe(4);
      expect(exports.bitwise_mix(0b10100, 0b01100, 0, 0)).toBe((0b10100 ^ 0b01100) | 7);
      expect(exports.sum_to_n(0, 0, 0, 0)).toBe(0);
      expect(exports.sum_to_n(10, 0, 0, 0)).toBe(55);
      expect(exports.sum_to_n(100, 0, 0, 0)).toBe(5050);
      expect(exports.fib_iter(0, 0, 0, 0)).toBe(0);
      expect(exports.fib_iter(10, 0, 0, 0)).toBe(55);
      expect(exports.fib_iter(15, 0, 0, 0)).toBe(610);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('falls back to explicit stand-in trap stub when encountering unsupported ARM64 instruction', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-arm64-trap-'));
    try {
      const cSrc = join(dir, 'syscall_stub.c');
      const objPath = join(dir, 'syscall_stub.o');
      // Inline `svc #0` is intentionally unsupported in Wasm lifting -> must trigger stand-in fallback!
      writeFileSync(
        cSrc,
        `int priv_trap(int x) { __asm__ volatile("svc #0"); return x; }\n`
      );
      const cc = Bun.spawnSync(['clang', '--target=arm64-apple-ios17.0', '-O0', '-c', cSrc, '-o', objPath]);
      expect(cc.exitCode).toBe(0);

      const bytes = new Uint8Array(await Bun.file(objPath).arrayBuffer());
      const res = liftArm64BinaryToWasm(bytes, { frameworkName: 'VendorCrypto' });
      expect(res.fallbackSymbols.some((s) => s.name === 'priv_trap')).toBe(true);
      expect(res.standInSwiftSource).toContain('VendorCrypto.priv_trap');

      // Calling the trapped Wasm export throws WebAssembly.RuntimeError (unreachable)
      const { instance } = await WebAssembly.instantiate(res.wasmBytes);
      const fn = instance.exports.priv_trap as (x: number, b: number, c: number, d: number) => number;
      expect(() => fn(1, 0, 0, 0)).toThrow();

      const stub = generateSwiftInterfaceStandIn('AcmeSDK', ['doSecret']);
      expect(stub).toContain('AcmeSDK.doSecret');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
