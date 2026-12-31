import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeAArch64Instruction, liftArm64BinaryToWasm } from '../src/arm64-wasm-lifter.ts';

describe('ARM64 → Wasm Lifter: Stack Frames, Linear Memory, and Direct Calls (BL)', () => {
  test('decodes LDR/STR (offset, pre/post-index, register), LDP/STP, and BL instructions accurately', () => {
    // str w0, [sp, #0xc] -> 0xb9000fe0
    expect(decodeAArch64Instruction(0xb9000fe0)).toEqual({
      op: 'str_imm',
      rt: 0,
      rn: 31,
      offset: 12,
      bytes: 4,
      mode: 'offset',
    });
    // ldr w10, [x0], #0x4 -> 0xb840440a (post-index)
    expect(decodeAArch64Instruction(0xb840440a)).toEqual({
      op: 'ldr_imm',
      rt: 10,
      rn: 0,
      offset: 4,
      bytes: 4,
      signed: false,
      mode: 'post',
    });
    // stp x29, x30, [sp, #0x10] -> 0xa9017bfd
    expect(decodeAArch64Instruction(0xa9017bfd)).toEqual({
      op: 'stp',
      rt: 29,
      rt2: 30,
      rn: 31,
      offset: 16,
      stride: 8,
      mode: 'offset',
    });
    // ldp x29, x30, [sp, #0x10] -> 0xa9417bfd
    expect(decodeAArch64Instruction(0xa9417bfd)).toEqual({
      op: 'ldp',
      rt: 29,
      rt2: 30,
      rn: 31,
      offset: 16,
      stride: 8,
      mode: 'offset',
    });
    // bl +4 instructions -> 0x94000004
    expect(decodeAArch64Instruction(0x94000004)).toEqual({
      op: 'bl',
      offsetInsns: 4,
    });
    // PRFM pldl1keep, [x0] -> 0xf9800000 (size=3, opc=2 must decode as nop, NOT ldr_imm)
    expect(decodeAArch64Instruction(0xf9800000)).toEqual({ op: 'nop' });
    // PRFUM pldl1keep, [x0, #0] -> 0xf8800000 (unscaled prefetch hint must decode as nop)
    expect(decodeAArch64Instruction(0xf8800000)).toEqual({ op: 'nop' });
    // PRFM register -> 0xf8a16800 (size=3, opc=2, option=011 register offset must decode as nop)
    expect(decodeAArch64Instruction(0xf8a16800)).toEqual({ op: 'nop' });
    // Unallocated LDR (register) with option<1> == 0 (0xb8610800) must decode as unsupported
    expect(decodeAArch64Instruction(0xb8610800).op).toBe('unsupported');
    // Reserved ADD shifted register with shiftKind == 3 (0x0bc20020) or shiftAmt >= 32 (0x0b028020) must be unsupported
    expect(decodeAArch64Instruction(0x0bc20020).op).toBe('unsupported');
    expect(decodeAArch64Instruction(0x0b028020).op).toBe('unsupported');
    // Unallocated CSEL with S == 1 (0x3a820020) must be unsupported
    expect(decodeAArch64Instruction(0x3a820020).op).toBe('unsupported');
  });

  test('lifts REAL clang -O0 ARM64 Mach-O with stack frames (STP/LDP/STR/LDR), linear memory arrays, and BL calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-arm64-o0-'));
    try {
      const cSrc = join(dir, 'mem_and_calls.c');
      const objPath = join(dir, 'mem_and_calls.o');

      writeFileSync(
        cSrc,
        `
        int helper_mul_add(int a, int b) {
          int tmp = a * b;
          return tmp + 7;
        }

        int stack_and_call(int x, int y) {
          int local1 = x + 3;
          int local2 = helper_mul_add(local1, y);
          int local3 = helper_mul_add(y, 2);
          return local2 + local3 - local1;
        }

        int fact_recursive(int n) {
          if (n <= 1) return 1;
          return n * fact_recursive(n - 1);
        }

        int sum_array(int *arr, int n) {
          int total = 0;
          for (int i = 0; i < n; i++) {
            total += arr[i];
          }
          return total;
        }

        int fill_and_sum(int *arr, int n, int scale) {
          for (int i = 0; i < n; i++) {
            arr[i] = (i + 1) * scale;
          }
          return sum_array(arr, n);
        }
        `
      );

      const cc = Bun.spawnSync([
        'clang',
        '--target=arm64-apple-ios17.0',
        '-O0',
        '-c',
        cSrc,
        '-o',
        objPath,
      ]);
      expect(cc.exitCode).toBe(0);

      const objBytes = new Uint8Array(await Bun.file(objPath).arrayBuffer());
      const lifted = liftArm64BinaryToWasm(objBytes, { frameworkName: 'NativeMemO0' });

      expect(lifted.fallbackSymbols).toEqual([]);
      expect(lifted.liftedSymbols).toContain('helper_mul_add');
      expect(lifted.liftedSymbols).toContain('stack_and_call');
      expect(lifted.liftedSymbols).toContain('fact_recursive');
      expect(lifted.liftedSymbols).toContain('sum_array');
      expect(lifted.liftedSymbols).toContain('fill_and_sum');

      const { instance } = await WebAssembly.instantiate(lifted.wasmBytes);
      const exports = instance.exports as {
        memory: WebAssembly.Memory;
        helper_mul_add: (a: number, b: number, c: number, d: number) => number;
        stack_and_call: (x: number, y: number, c: number, d: number) => number;
        fact_recursive: (n: number, b: number, c: number, d: number) => number;
        sum_array: (ptr: number, n: number, c: number, d: number) => number;
        fill_and_sum: (ptr: number, n: number, scale: number, d: number) => number;
      };

      // Stack locals + direct BL helper calls
      expect(exports.helper_mul_add(4, 5, 0, 0)).toBe(27);
      // local1 = 5 + 3 = 8; local2 = 8*4+7 = 39; local3 = 4*2+7 = 15; result = 39 + 15 - 8 = 46
      expect(exports.stack_and_call(5, 4, 0, 0)).toBe(46);

      // Recursive BL calls with isolated per-frame stack pointers
      expect(exports.fact_recursive(1, 0, 0, 0)).toBe(1);
      expect(exports.fact_recursive(5, 0, 0, 0)).toBe(120);
      expect(exports.fact_recursive(7, 0, 0, 0)).toBe(5040);

      // Linear memory array writes & reads via pointer args
      const basePtr = 1024;
      const sum = exports.fill_and_sum(basePtr, 5, 10, 0);
      expect(sum).toBe(150); // (1+2+3+4+5) * 10

      const memView = new Int32Array(exports.memory.buffer, basePtr, 5);
      expect(Array.from(memView)).toEqual([10, 20, 30, 40, 50]);

      // Mutate linear memory from JS and re-read in lifted ARM64 function
      memView[2] = 100; // replaces 30 -> delta +70
      expect(exports.sum_array(basePtr, 5, 0, 0)).toBe(220);

      // Verify global[0] stack pointer is restored on return (5,000 repeated BL calls must never underflow stack)
      for (let i = 0; i < 5000; i++) {
        expect(exports.stack_and_call(5, 4, 0, 0)).toBe(46);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('lifts REAL clang -O1 ARM64 Mach-O with post-index array loops and noinline BL calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-arm64-o1-'));
    try {
      const cSrc = join(dir, 'mem_o1.c');
      const objPath = join(dir, 'mem_o1.o');

      writeFileSync(
        cSrc,
        `
        __attribute__((noinline))
        int leaf_mix(int a, int b) {
          return (a * 3) + (b * 5);
        }

        int dot_and_mix(int *a, int *b, int n) {
          int acc = 0;
          for (int i = 0; i < n; i++) {
            acc += a[i] * b[i];
          }
          return leaf_mix(acc, n);
        }

        void write_squares(int *out, int n) {
          for (int i = 0; i < n; i++) {
            out[i] = (i + 1) * (i + 1);
          }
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

      const objBytes = new Uint8Array(await Bun.file(objPath).arrayBuffer());
      const lifted = liftArm64BinaryToWasm(objBytes, { frameworkName: 'NativeMemO1' });

      expect(lifted.fallbackSymbols).toEqual([]);
      expect(lifted.liftedSymbols).toContain('leaf_mix');
      expect(lifted.liftedSymbols).toContain('dot_and_mix');
      expect(lifted.liftedSymbols).toContain('write_squares');

      const { instance } = await WebAssembly.instantiate(lifted.wasmBytes);
      const exports = instance.exports as {
        memory: WebAssembly.Memory;
        write_squares: (outPtr: number, n: number, c: number, d: number) => number;
        dot_and_mix: (aPtr: number, bPtr: number, n: number, d: number) => number;
      };

      const ptrA = 2048;
      const ptrB = 3072;
      exports.write_squares(ptrA, 4, 0, 0); // [1, 4, 9, 16]
      const viewA = new Int32Array(exports.memory.buffer, ptrA, 4);
      expect(Array.from(viewA)).toEqual([1, 4, 9, 16]);

      const viewB = new Int32Array(exports.memory.buffer, ptrB, 4);
      viewB.set([2, 3, 4, 5]);
      // dot = 1*2 + 4*3 + 9*4 + 16*5 = 2 + 12 + 36 + 80 = 130
      // leaf_mix(130, 4) = 130*3 + 4*5 = 390 + 20 = 410
      expect(exports.dot_and_mix(ptrA, ptrB, 4, 0)).toBe(410);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
