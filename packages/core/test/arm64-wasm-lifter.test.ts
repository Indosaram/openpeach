import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createArm64HostImports,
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

  test('Phase 5: lifts REAL clang-compiled 64-bit i64 arithmetic, shifts, bitmasks, and loops with exact BigInt parity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-arm64-i64-'));
    try {
      const cSrc = join(dir, 'math64.c');
      const objPath = join(dir, 'math64.o');
      writeFileSync(
        cSrc,
        `
        #include <stdint.h>
        int64_t mul_add_64(int64_t a, int64_t b, int64_t c) {
          return a * b + c;
        }
        uint64_t shift_mask_64(uint64_t x) {
          return ((x << 20) | (x >> 4)) ^ 0x100000000ULL;
        }
        int64_t sum_range_64(int64_t start, int64_t count) {
          int64_t acc = 0;
          for (int64_t i = 0; i < count; i++) {
            acc += start + i;
          }
          return acc;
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

      const bytes = new Uint8Array(await Bun.file(objPath).arrayBuffer());
      const lifted = liftArm64BinaryToWasm(bytes, { frameworkName: 'Math64' });
      expect(lifted.fallbackSymbols).toEqual([]);
      expect(lifted.memoryPages).toBeGreaterThanOrEqual(4);

      const { instance } = await WebAssembly.instantiate(lifted.wasmBytes);
      const ex = instance.exports as {
        mul_add_64_i64: (a: bigint, b: bigint, c: bigint, d: bigint) => bigint;
        shift_mask_64_i64: (x: bigint, b: bigint, c: bigint, d: bigint) => bigint;
        sum_range_64_i64: (start: bigint, count: bigint, c: bigint, d: bigint) => bigint;
      };

      // Exceeds 32-bit signed/unsigned range!
      expect(ex.mul_add_64_i64(0x1_0000_0000n, 7n, 123456789012n, 0n)).toBe(
        0x1_0000_0000n * 7n + 123456789012n
      );
      const x = 0x1234_5678n;
      expect(ex.shift_mask_64_i64(x, 0n, 0n, 0n)).toBe(((x << 20n) | (x >> 4n)) ^ 0x1_0000_0000n);
      expect(ex.sum_range_64_i64(5_000_000_000n, 10n, 0n, 0n)).toBe(50_000_000_045n);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Phase 5: resolves ADRP + ADD PC-relative __TEXT,__cstring & __DATA,__const data segments and host import thunks (malloc/memcpy/strlen/free/objc_msgSend)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-arm64-adrp-'));
    try {
      const cSrc = join(dir, 'strings_and_thunks.c');
      const objPath = join(dir, 'strings_and_thunks.o');
      writeFileSync(
        cSrc,
        `
        #include <stddef.h>
        extern void* malloc(size_t n);
        extern void free(void* p);
        extern void* memcpy(void* dst, const void* src, size_t n);
        extern size_t strlen(const char* s);
        extern int objc_msgSend(void* obj, void* sel, int arg);

        static const int WEIGHTS[4] = { 11, 22, 33, 44 };

        int read_const_table(int idx) {
          return WEIGHTS[idx & 3];
        }

        int measure_greeting_and_copy(void) {
          const char* msg = "OpenPeachARM64";
          int len = (int)strlen(msg);
          char* buf = (char*)malloc((size_t)(len + 1));
          memcpy(buf, msg, (size_t)(len + 1));
          int copiedLen = (int)strlen(buf);
          int firstChar = (int)(unsigned char)buf[0];
          free(buf);
          return copiedLen * 1000 + firstChar;
        }

        int invoke_objc_thunk(int obj, int sel, int arg) {
          return objc_msgSend((void*)(long)obj, (void*)(long)sel, arg);
        }
        `
      );
      const cc = Bun.spawnSync([
        'clang',
        '--target=arm64-apple-ios17.0',
        '-O1',
        '-fno-builtin',
        '-fno-vectorize',
        '-fno-slp-vectorize',
        '-c',
        cSrc,
        '-o',
        objPath,
      ]);
      expect(cc.exitCode).toBe(0);

      const bytes = new Uint8Array(await Bun.file(objPath).arrayBuffer());
      const lifted = liftArm64BinaryToWasm(bytes, { frameworkName: 'DataAndThunks' });
      expect(lifted.fallbackSymbols).toEqual([]);
      expect(lifted.dataSegmentCount).toBeGreaterThanOrEqual(2);
      expect(lifted.importedSymbols).toContain('malloc');
      expect(lifted.importedSymbols).toContain('memcpy');
      expect(lifted.importedSymbols).toContain('strlen');
      expect(lifted.importedSymbols).toContain('free');
      expect(lifted.importedSymbols).toContain('objc_msgSend');

      let wasmMemory!: WebAssembly.Memory;
      const imports = createArm64HostImports(() => wasmMemory, {
        objc_msgSend: (obj, sel, arg) => (obj + sel + arg) | 0,
      });
      const { instance } = await WebAssembly.instantiate(lifted.wasmBytes, imports);
      wasmMemory = instance.exports.memory as WebAssembly.Memory;
      const ex = instance.exports as {
        read_const_table: (idx: number, b: number, c: number, d: number) => number;
        measure_greeting_and_copy: (a: number, b: number, c: number, d: number) => number;
        invoke_objc_thunk: (obj: number, sel: number, arg: number, d: number) => number;
      };

      expect(ex.read_const_table(0, 0, 0, 0)).toBe(11);
      expect(ex.read_const_table(1, 0, 0, 0)).toBe(22);
      expect(ex.read_const_table(2, 0, 0, 0)).toBe(33);
      expect(ex.read_const_table(3, 0, 0, 0)).toBe(44);
      // "OpenPeachARM64" -> len = 14, firstChar = 'O' (79) -> 14079
      expect(ex.measure_greeting_and_copy(0, 0, 0, 0)).toBe(14079);
      expect(ex.invoke_objc_thunk(100, 20, 7, 0)).toBe(127);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
