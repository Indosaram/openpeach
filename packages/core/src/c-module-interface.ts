/**
 * What a C module's functions take and return, and the frames that carry their calls between a
 * SwiftWasm app and a library running in another process.
 *
 * The build derives a `CModuleInterface` from the module's headers (`c-module-header.ts`), embeds
 * it in the app's `.wasm`, and generates the matching host program (`c-module-host-source.ts`).
 * This file has no Node or Bun imports, because the browser runtime reads it too.
 */

export const C_MODULE_INTERFACE_SECTION = 'openpeach.c-modules';

/** `long` and `ulong` are as wide as a pointer: 4 bytes in wasm32, 8 in the 64-bit host process. */
export type CScalar =
  | 'bool'
  | 'char'
  | 'i8'
  | 'u8'
  | 'i16'
  | 'u16'
  | 'i32'
  | 'u32'
  | 'i64'
  | 'u64'
  | 'long'
  | 'ulong'
  | 'f32'
  | 'f64';

/** Size of each scalar in wasm32 linear memory, which is also its alignment (wasm C ABI). */
export const C_SCALAR_WASM_SIZE: Readonly<Record<CScalar, number>> = {
  bool: 1,
  char: 1,
  i8: 1,
  u8: 1,
  i16: 2,
  u16: 2,
  i32: 4,
  u32: 4,
  i64: 8,
  u64: 8,
  long: 4,
  ulong: 4,
  f32: 4,
  f64: 8,
};

export const WASM_POINTER_SIZE = 4;

export type CValue =
  | { kind: 'scalar'; scalar: CScalar }
  /** `const char *` without a length: NUL-terminated, copied. */
  | { kind: 'text' }
  /** Pointer with the position of its element count, which is a scalar or, for a capacity, an `inout`. */
  | { kind: 'array'; element: CScalar; countIndex: number; writable: boolean }
  /** Pointer declared as an array of `length` elements. */
  | { kind: 'array'; element: CScalar; length: number; writable: boolean }
  /** Writable pointer to one count: a buffer's capacity, or how much of it was used. */
  | { kind: 'inout'; scalar: CScalar }
  | CHandle
  /** Writable `char *` without a length: only a string the library returned, on its way back. */
  | { kind: 'returned-text' }
  | { kind: 'record'; record: number }
  | { kind: 'callback'; callback: number }
  /** `void *` that a callback gets back untouched. */
  | { kind: 'context' };

/**
 * Pointer the app can't look inside: an incomplete struct or a bare `void *`. Its address stays in
 * the library's process, which gives out a number for it.
 */
export interface CHandle {
  kind: 'handle';
  /** What it points to. A `void` parameter takes any handle. */
  type: string;
}

export type CResult =
  | { kind: 'void' }
  | { kind: 'scalar'; scalar: CScalar }
  | { kind: 'text' }
  | CHandle;

export type CFunction =
  | { name: string; params: CValue[]; result: CResult }
  /** Imported all the same, so the app links; calling it reports why it can't work. */
  | { name: string; unsupported: string };

export interface CCallback {
  params: CValue[];
  result: Exclude<CResult, { kind: 'text' }>;
}

export interface CRecord {
  /** wasm32 layout. */
  size: number;
  fields: Array<{ offset: number; value: CValue }>;
}

export interface CModuleInterface {
  functions: CFunction[];
  callbacks: CCallback[];
  records: CRecord[];
}

/** First cell of every frame. `Posted` is a callback from one of the library's own threads. */
export const C_FRAME = { result: 0, callback: 1, posted: 2, call: 3 } as const;

/** Count cell of a null pointer. */
const NULL_COUNT = 0xffff_ffff_ffff_ffffn;
const CELL = 8;

/** Writes 8-byte little-endian cells; the host program reads the same ones with plain C loads. */
export class CFrameWriter {
  private bytes = new Uint8Array(256);
  private view = new DataView(this.bytes.buffer);
  private length = 0;

  private reserve(count: number): number {
    const at = this.length;
    this.length += count;
    if (this.length > this.bytes.length) {
      const grown = new Uint8Array(Math.max(this.length, this.bytes.length * 2));
      grown.set(this.bytes);
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    return at;
  }

  integer(value: number | bigint): void {
    const at = this.reserve(CELL);
    this.view.setBigInt64(at, BigInt.asIntN(64, BigInt(value)), true);
  }

  float(value: number): void {
    const at = this.reserve(CELL);
    this.view.setFloat64(at, value, true);
  }

  /** Bytes with their count in front and at least one NUL behind, so C can read text in place. */
  data(bytes: Uint8Array | null): void {
    if (!bytes) {
      this.integer(NULL_COUNT);
      return;
    }
    this.integer(bytes.length);
    const at = this.reserve(paddedLength(bytes.length));
    this.bytes.set(bytes, at);
  }

  finish(): Uint8Array<ArrayBuffer> {
    return this.bytes.slice(0, this.length);
  }
}

export class CFrameReader {
  private readonly view: DataView;
  private at = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private take(count: number): number {
    const at = this.at;
    this.at += count;
    return at;
  }

  integer(): bigint {
    return this.view.getBigUint64(this.take(CELL), true);
  }

  float(): number {
    return this.view.getFloat64(this.take(CELL), true);
  }

  data(): Uint8Array | null {
    const count = this.integer();
    if (count === NULL_COUNT) return null;
    const length = Number(count);
    const at = this.take(paddedLength(length));
    return this.bytes.subarray(at, at + length);
  }
}

function paddedLength(count: number): number {
  return Math.ceil((count + 1) / CELL) * CELL;
}
