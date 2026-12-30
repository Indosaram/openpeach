import { describe, expect, test } from 'bun:test';
import {
  formatPosixTzFromOffsetMinutes,
  instantiateSwiftWasmApp,
} from '../src/swiftwasm-runtime.ts';

/**
 * Minimal valid WebAssembly module importing WASI `environ_sizes_get`, `environ_get`,
 * and `fd_write`, and exporting `memory` + `openpeach_init() -> i32` which writes the
 * raw null-delimited WASI environ buffer to stdout.
 */
function buildWasiEnvPrinterWasm(): Uint8Array {
  const bytes: number[] = [
    0x00, 0x61, 0x73, 0x6d, // \0asm
    0x01, 0x00, 0x00, 0x00, // version 1
  ];
  const pushSection = (id: number, payload: number[]) => {
    bytes.push(id, payload.length, ...payload);
  };
  const encStr = (s: string) => [s.length, ...Array.from(new TextEncoder().encode(s))];
  // Type section (1):
  //   type 0: (i32, i32) -> i32
  //   type 1: (i32, i32, i32, i32) -> i32
  //   type 2: () -> i32
  pushSection(1, [
    3,
    0x60, 2, 0x7f, 0x7f, 1, 0x7f,
    0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
    0x60, 0, 1, 0x7f,
  ]);
  // Import section (2):
  //   func 0: environ_sizes_get(i32, i32) -> i32
  //   func 1: environ_get(i32, i32) -> i32
  //   func 2: fd_write(i32, i32, i32, i32) -> i32
  pushSection(2, [
    3,
    ...encStr('wasi_snapshot_preview1'), ...encStr('environ_sizes_get'), 0x00, 0,
    ...encStr('wasi_snapshot_preview1'), ...encStr('environ_get'), 0x00, 0,
    ...encStr('wasi_snapshot_preview1'), ...encStr('fd_write'), 0x00, 1,
  ]);
  // Function section (3): func 3 has type 2
  pushSection(3, [1, 2]);
  // Memory section (5): 1 page (64 KiB)
  pushSection(5, [1, 0x00, 1]);
  // Export section (7): memory (0), openpeach_init (func 3)
  pushSection(7, [
    2,
    ...encStr('memory'), 0x02, 0,
    ...encStr('op_app_init'), 0x00, 3,
  ]);
  // LEB128 for 256 = [0x80, 0x02], 64 = [0xc0, 0x00] (signed i32.const!)
  // Code section (10):
  //   environ_sizes_get(0, 4); drop
  //   environ_get(64, 256); drop
  //   i32.store(16, 256)              // iov.buf = 256
  //   i32.store(20, i32.load(4))      // iov.len = bufSize
  //   fd_write(1, 16, 1, 32)          // returns errno (0)
  const body = [
    0, // 0 locals
    0x41, 0x00, 0x41, 0x04, 0x10, 0x00, 0x1a,
    0x41, 0xc0, 0x00, 0x41, 0x80, 0x02, 0x10, 0x01, 0x1a,
    0x41, 0x10, 0x41, 0x80, 0x02, 0x36, 0x02, 0x00,
    0x41, 0x14, 0x41, 0x04, 0x28, 0x02, 0x00, 0x36, 0x02, 0x00,
    0x41, 0x01, 0x41, 0x10, 0x41, 0x01, 0x41, 0x20, 0x10, 0x02,
    0x0b,
  ];
  pushSection(10, [1, body.length, ...body]);
  return new Uint8Array(bytes);
}

describe('SwiftWasm WASI local timezone (TZ)', () => {
  test('formatPosixTzFromOffsetMinutes converts JS getTimezoneOffset() to POSIX TZ strings', () => {
    expect(formatPosixTzFromOffsetMinutes(0)).toBe('UTC+0:00');
    expect(formatPosixTzFromOffsetMinutes(-540)).toBe('UTC-9:00'); // Asia/Seoul (UTC+9)
    expect(formatPosixTzFromOffsetMinutes(420)).toBe('UTC+7:00'); // America/Los_Angeles PDT (UTC-7)
    expect(formatPosixTzFromOffsetMinutes(-330)).toBe('UTC-5:30'); // Asia/Kolkata (UTC+5:30)
    expect(formatPosixTzFromOffsetMinutes(210)).toBe('UTC+3:30'); // America/St_Johns (UTC-3:30)
  });

  test('instantiateSwiftWasmApp passes TZ via WASI environ_sizes_get and environ_get', async () => {
    const wasmBytes = buildWasiEnvPrinterWasm();
    const handle = await instantiateSwiftWasmApp({
      wasmBytes,
      timeZoneOffsetMinutes: -540,
    });
    expect(handle.init()).toBe(0);
    const envStrings = handle.getStdout().split('\0').filter(Boolean);
    expect(envStrings).toContain('OPENPEACH_RUNTIME=swiftwasm');
    expect(envStrings).toContain('TZ=UTC-9:00');
  });
});
