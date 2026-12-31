/**
 * @openpeach/android — Kotlin/Wasm Compose OPCM v2.1 Encoder, Decoder & Native Compositor Bridge
 *
 * Exact TypeScript mirror of `kotlin/OpenPeachCompose/src/OpenPeachWasmBridge.kt` and
 * `swift/OpenPeachSDK/Sources/OpenPeachCommit/include/op_commit.h`:
 *   - 24-byte header (`magic=0x4D43504F`, `major=2`, `minor=1`, `header_size=24`,
 *     `byte_length`, `op_count`, `sequence`)
 *   - 4-byte aligned records with 8-byte headers (`u16 opcode`, `u16 flags`, `u32 record_length`)
 *   - `OP_CODE_CREATE=1`, `OP_CODE_INSERT=3`, `OP_CODE_SET_LAYER=5` with IEEE-754 binary64
 *     (`f64`) `BOUNDS`, `POSITION`, and `BACKGROUND_COLOR` fields.
 *   - Direct E2E rendering through `NativeCompositorSession.commitAndRender()`.
 */

import {
  NativeCompositorSession,
  OP_COMP_FLAG,
  isNativeCompositorAvailable,
  type NativeCompositorBackendName,
  type NativeCompositorStats,
} from '../../core/src/compositor-ffi.ts';
import type { SceneNode } from '../../core/src/scene.ts';

// ============================================================================
// OPCM v2.1 Protocol Constants (matching op_commit.h & OpenPeachWasmBridge.kt)
// ============================================================================

export const OPCM_MAGIC = 0x4d43504f; // 'OPCM' little-endian
export const OPCM_VERSION_MAJOR = 2;
export const OPCM_VERSION_MINOR = 1;
export const OPCM_HEADER_SIZE = 24;
export const OPCM_RECORD_HEADER_SIZE = 8;

export const OP_CODE_CREATE = 1;
export const OP_CODE_DESTROY = 2;
export const OP_CODE_INSERT = 3;
export const OP_CODE_REMOVE = 4;
export const OP_CODE_SET_LAYER = 5;
export const OP_CODE_SET_CONTENT = 6;
export const OP_CODE_ADD_ANIMATION = 7;
export const OP_CODE_REMOVE_ANIMATION = 8;

export const OP_KIND_LAYER = 1;
export const OP_KIND_TEXT = 2;
export const OP_KIND_IMAGE = 3;
export const OP_KIND_SHAPE = 4;
export const OP_KIND_ROOT = 5;

export const OP_VT_U32 = 1;
export const OP_VT_F64 = 2;
export const OP_VT_VEC2 = 3;
export const OP_VT_RECT = 4;
export const OP_VT_COLOR = 5;
export const OP_VT_TRANSFORM3D = 6;
export const OP_VT_BYTES = 7;

export const OP_FIELD_BOUNDS = 1;
export const OP_FIELD_BOUNDS_TYPE = OP_VT_RECT;
export const OP_FIELD_POSITION = 2;
export const OP_FIELD_POSITION_TYPE = OP_VT_VEC2;
export const OP_FIELD_OPACITY = 7;
export const OP_FIELD_OPACITY_TYPE = OP_VT_F64;
export const OP_FIELD_HIDDEN = 8;
export const OP_FIELD_HIDDEN_TYPE = OP_VT_U32;
export const OP_FIELD_BACKGROUND_COLOR = 9;
export const OP_FIELD_BACKGROUND_COLOR_TYPE = OP_VT_COLOR;
export const OP_FIELD_CORNER_RADIUS = 10;
export const OP_FIELD_CORNER_RADIUS_TYPE = OP_VT_F64;

export class OpcmDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpcmDecodeError';
  }
}

// ============================================================================
// Types
// ============================================================================

export interface ComposeWasmNode {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly argbColor?: number;
  readonly text?: string | null;
}

export interface OpcmRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface OpcmVec2 {
  readonly x: number;
  readonly y: number;
}

export interface OpcmColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export type DecodedOpcmFieldValue =
  | { readonly valueType: typeof OP_VT_U32; readonly value: number }
  | { readonly valueType: typeof OP_VT_F64; readonly value: number }
  | { readonly valueType: typeof OP_VT_VEC2; readonly value: OpcmVec2 }
  | { readonly valueType: typeof OP_VT_RECT; readonly value: OpcmRect }
  | { readonly valueType: typeof OP_VT_COLOR; readonly value: OpcmColor }
  | { readonly valueType: typeof OP_VT_TRANSFORM3D; readonly value: readonly number[] }
  | { readonly valueType: typeof OP_VT_BYTES; readonly value: Uint8Array };

export interface DecodedOpcmLayerField {
  readonly fieldId: number;
  readonly valueType: number;
  readonly payload: DecodedOpcmFieldValue;
}

export type DecodedOpcmRecord =
  | {
      readonly opcode: typeof OP_CODE_CREATE;
      readonly flags: number;
      readonly recordLength: number;
      readonly layerId: number;
      readonly kind: number;
    }
  | {
      readonly opcode: typeof OP_CODE_DESTROY;
      readonly flags: number;
      readonly recordLength: number;
      readonly layerId: number;
    }
  | {
      readonly opcode: typeof OP_CODE_INSERT;
      readonly flags: number;
      readonly recordLength: number;
      readonly parentId: number;
      readonly layerId: number;
      readonly index: number;
    }
  | {
      readonly opcode: typeof OP_CODE_REMOVE;
      readonly flags: number;
      readonly recordLength: number;
      readonly layerId: number;
    }
  | {
      readonly opcode: typeof OP_CODE_SET_LAYER;
      readonly flags: number;
      readonly recordLength: number;
      readonly layerId: number;
      readonly fields: readonly DecodedOpcmLayerField[];
    }
  | {
      readonly opcode: number;
      readonly flags: number;
      readonly recordLength: number;
      readonly rawPayload: Uint8Array;
    };

export interface DecodedOpcmV21Header {
  readonly magic: number;
  readonly versionMajor: number;
  readonly versionMinor: number;
  readonly headerSize: number;
  readonly byteLength: number;
  readonly opCount: number;
  readonly sequence: number;
}

export interface DecodedOpcmV21Commit {
  readonly header: DecodedOpcmV21Header;
  readonly records: readonly DecodedOpcmRecord[];
}

export interface ComposeOpcmNativeRenderOptions {
  readonly scale?: number;
  readonly frameTimeSec?: number;
  readonly backend?: NativeCompositorBackendName | 'auto';
}

export interface ComposeOpcmNativeRenderResult {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly backend: NativeCompositorBackendName;
  readonly usedNativeCompositor: boolean;
  readonly rgba: Uint8Array;
  readonly nonZeroPixels: number;
  readonly totalPixels: number;
  readonly stats: NativeCompositorStats | null;
  readonly decoded: DecodedOpcmV21Commit;
}

// ============================================================================
// Binary Commit Writer (exact mirror of OpenPeachWasmBridge.CommitWriter)
// ============================================================================

class CommitWriter {
  private buf: Uint8Array;
  private view: DataView;
  private pos = 0;

  constructor(initialCapacity = 1024) {
    const cap = Math.max(64, initialCapacity);
    this.buf = new Uint8Array(cap);
    this.view = new DataView(this.buf.buffer);
  }

  get size(): number {
    return this.pos;
  }

  private ensure(extra: number): void {
    const needed = this.pos + extra;
    if (needed <= this.buf.byteLength) return;
    let next = this.buf.byteLength * 2;
    while (next < needed) {
      next *= 2;
    }
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.pos), 0);
    this.buf = grown;
    this.view = new DataView(this.buf.buffer);
  }

  writeUInt8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  writeUInt16LE(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.pos, v & 0xffff, true);
    this.pos += 2;
  }

  writeUInt32LE(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }

  patchUInt32LE(offset: number, v: number): void {
    this.view.setUint32(offset, v >>> 0, true);
  }

  writeFloat64LE(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.pos, v, true);
    this.pos += 8;
  }

  padTo4(): void {
    while ((this.pos & 3) !== 0) {
      this.writeUInt8(0);
    }
  }

  writeRecord(opcode: number, body: (w: CommitWriter) => void): void {
    const start = this.pos;
    this.writeUInt16LE(opcode);
    this.writeUInt16LE(0); // flags
    this.writeUInt32LE(0); // placeholder record_length
    body(this);
    this.padTo4();
    this.patchUInt32LE(start + 4, this.pos - start);
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

/**
 * Encodes a Compose frame into a binary OPCM v2.1 commit buffer, byte-for-byte
 * matching `OpenPeachWasmBridge.encodeFrameCommit` in `OpenPeachWasmBridge.kt`.
 */
export function encodeComposeOpcmV21Frame(
  frameNumber: number,
  width: number,
  height: number,
  nodes: readonly ComposeWasmNode[]
): Uint8Array {
  const w = new CommitWriter(256 + nodes.length * 160);

  // 24-byte OPCM v2.1 header
  w.writeUInt32LE(OPCM_MAGIC);
  w.writeUInt16LE(OPCM_VERSION_MAJOR);
  w.writeUInt16LE(OPCM_VERSION_MINOR);
  w.writeUInt32LE(OPCM_HEADER_SIZE);
  w.writeUInt32LE(0); // byte_length patched at end
  w.writeUInt32LE(0); // op_count patched at end
  w.writeUInt32LE(Math.max(1, Math.trunc(frameNumber)));

  let opCount = 0;

  // Root layer (id = 1)
  w.writeRecord(OP_CODE_CREATE, (r) => {
    r.writeUInt32LE(1);
    r.writeUInt32LE(OP_KIND_ROOT);
  });
  opCount += 1;

  w.writeRecord(OP_CODE_SET_LAYER, (r) => {
    r.writeUInt32LE(1);
    r.writeUInt32LE(2); // 2 fields: BOUNDS + POSITION (center so root origin is (0, 0))
    r.writeUInt16LE(OP_FIELD_BOUNDS);
    r.writeUInt8(OP_FIELD_BOUNDS_TYPE);
    r.writeUInt8(0);
    r.writeFloat64LE(0.0);
    r.writeFloat64LE(0.0);
    r.writeFloat64LE(width);
    r.writeFloat64LE(height);
    r.writeUInt16LE(OP_FIELD_POSITION);
    r.writeUInt8(OP_FIELD_POSITION_TYPE);
    r.writeUInt8(0);
    r.writeFloat64LE(width * 0.5);
    r.writeFloat64LE(height * 0.5);
  });
  opCount += 1;

  for (let idx = 0; idx < nodes.length; idx++) {
    const node = nodes[idx]!;
    const rawId = Math.trunc(node.id);
    const clampedId = Math.min(0x7ffffffe, Math.max(1, Number.isFinite(rawId) ? rawId : idx + 1));
    const layerId = Math.max(2, clampedId + 1);
    const argb = (node.argbColor ?? 0) | 0;

    w.writeRecord(OP_CODE_CREATE, (r) => {
      r.writeUInt32LE(layerId);
      r.writeUInt32LE(node.text != null ? OP_KIND_TEXT : OP_KIND_LAYER);
    });
    opCount += 1;

    w.writeRecord(OP_CODE_INSERT, (r) => {
      r.writeUInt32LE(1);
      r.writeUInt32LE(layerId);
      r.writeUInt32LE(idx);
    });
    opCount += 1;

    const fieldCount = argb !== 0 ? 3 : 2;
    w.writeRecord(OP_CODE_SET_LAYER, (r) => {
      r.writeUInt32LE(layerId);
      r.writeUInt32LE(fieldCount);

      // BOUNDS (OP_VT_RECT = 4 x f64)
      r.writeUInt16LE(OP_FIELD_BOUNDS);
      r.writeUInt8(OP_FIELD_BOUNDS_TYPE);
      r.writeUInt8(0);
      r.writeFloat64LE(0.0);
      r.writeFloat64LE(0.0);
      r.writeFloat64LE(node.width);
      r.writeFloat64LE(node.height);

      // POSITION (OP_VT_VEC2 = 2 x f64, layer center)
      r.writeUInt16LE(OP_FIELD_POSITION);
      r.writeUInt8(OP_FIELD_POSITION_TYPE);
      r.writeUInt8(0);
      r.writeFloat64LE(node.x + node.width * 0.5);
      r.writeFloat64LE(node.y + node.height * 0.5);

      // BACKGROUND_COLOR (OP_VT_COLOR = 4 x f64: r, g, b, a)
      if (argb !== 0) {
        const a = ((argb >>> 24) & 0xff) / 255.0;
        const red = ((argb >>> 16) & 0xff) / 255.0;
        const g = ((argb >>> 8) & 0xff) / 255.0;
        const b = (argb & 0xff) / 255.0;
        r.writeUInt16LE(OP_FIELD_BACKGROUND_COLOR);
        r.writeUInt8(OP_FIELD_BACKGROUND_COLOR_TYPE);
        r.writeUInt8(0);
        r.writeFloat64LE(red);
        r.writeFloat64LE(g);
        r.writeFloat64LE(b);
        r.writeFloat64LE(a);
      }
    });
    opCount += 1;
  }

  w.patchUInt32LE(12, w.size);
  w.patchUInt32LE(16, opCount);
  return w.toUint8Array();
}

// ============================================================================
// Strict OPCM v2.1 Decoder
// ============================================================================

function align4(n: number): number {
  const rem = n % 4;
  return rem === 0 ? n : n + (4 - rem);
}

function readTypedFieldValue(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  limit: number,
  valueType: number
): { payload: DecodedOpcmFieldValue; nextOffset: number } {
  switch (valueType) {
    case OP_VT_U32: {
      if (offset + 4 > limit) {
        throw new OpcmDecodeError(`Truncated OP_VT_U32 field at offset ${offset}`);
      }
      return {
        payload: { valueType: OP_VT_U32, value: view.getUint32(offset, true) },
        nextOffset: offset + 4,
      };
    }
    case OP_VT_F64: {
      if (offset + 8 > limit) {
        throw new OpcmDecodeError(`Truncated OP_VT_F64 field at offset ${offset}`);
      }
      return {
        payload: { valueType: OP_VT_F64, value: view.getFloat64(offset, true) },
        nextOffset: offset + 8,
      };
    }
    case OP_VT_VEC2: {
      if (offset + 16 > limit) {
        throw new OpcmDecodeError(`Truncated OP_VT_VEC2 field at offset ${offset}`);
      }
      return {
        payload: {
          valueType: OP_VT_VEC2,
          value: {
            x: view.getFloat64(offset, true),
            y: view.getFloat64(offset + 8, true),
          },
        },
        nextOffset: offset + 16,
      };
    }
    case OP_VT_RECT: {
      if (offset + 32 > limit) {
        throw new OpcmDecodeError(`Truncated OP_VT_RECT field at offset ${offset}`);
      }
      return {
        payload: {
          valueType: OP_VT_RECT,
          value: {
            x: view.getFloat64(offset, true),
            y: view.getFloat64(offset + 8, true),
            width: view.getFloat64(offset + 16, true),
            height: view.getFloat64(offset + 24, true),
          },
        },
        nextOffset: offset + 32,
      };
    }
    case OP_VT_COLOR: {
      if (offset + 32 > limit) {
        throw new OpcmDecodeError(`Truncated OP_VT_COLOR field at offset ${offset}`);
      }
      return {
        payload: {
          valueType: OP_VT_COLOR,
          value: {
            r: view.getFloat64(offset, true),
            g: view.getFloat64(offset + 8, true),
            b: view.getFloat64(offset + 16, true),
            a: view.getFloat64(offset + 24, true),
          },
        },
        nextOffset: offset + 32,
      };
    }
    case OP_VT_TRANSFORM3D: {
      if (offset + 128 > limit) {
        throw new OpcmDecodeError(`Truncated OP_VT_TRANSFORM3D field at offset ${offset}`);
      }
      const m: number[] = [];
      for (let i = 0; i < 16; i++) {
        m.push(view.getFloat64(offset + i * 8, true));
      }
      return {
        payload: { valueType: OP_VT_TRANSFORM3D, value: m },
        nextOffset: offset + 128,
      };
    }
    case OP_VT_BYTES: {
      if (offset + 4 > limit) {
        throw new OpcmDecodeError(`Truncated OP_VT_BYTES length at offset ${offset}`);
      }
      const len = view.getUint32(offset, true);
      const available = limit - (offset + 4);
      if (len > available) {
        throw new OpcmDecodeError(`Truncated OP_VT_BYTES payload (${len} bytes) at offset ${offset}`);
      }
      const padded = align4(len);
      if (padded > available) {
        throw new OpcmDecodeError(
          `Truncated OP_VT_BYTES padded payload (${padded} bytes) at offset ${offset}`
        );
      }
      return {
        payload: {
          valueType: OP_VT_BYTES,
          value: bytes.slice(offset + 4, offset + 4 + len),
        },
        nextOffset: offset + 4 + padded,
      };
    }
    default:
      throw new OpcmDecodeError(`Unsupported OPCM field value type ${valueType} at offset ${offset}`);
  }
}

/**
 * Decodes and strictly validates an OPCM v2.1 binary commit buffer.
 */
export function decodeOpcmV21Commit(bytes: Uint8Array): DecodedOpcmV21Commit {
  if (bytes.byteLength < OPCM_HEADER_SIZE) {
    throw new OpcmDecodeError(
      `OPCM buffer too small: expected at least ${OPCM_HEADER_SIZE} bytes, got ${bytes.byteLength}`
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== OPCM_MAGIC) {
    throw new OpcmDecodeError(
      `Invalid OPCM magic: expected 0x${OPCM_MAGIC.toString(16)}, got 0x${magic.toString(16)}`
    );
  }
  const versionMajor = view.getUint16(4, true);
  const versionMinor = view.getUint16(6, true);
  if (versionMajor !== OPCM_VERSION_MAJOR) {
    throw new OpcmDecodeError(
      `Unsupported OPCM major version ${versionMajor} (expected ${OPCM_VERSION_MAJOR})`
    );
  }
  const headerSize = view.getUint32(8, true);
  const byteLength = view.getUint32(12, true);
  const opCount = view.getUint32(16, true);
  const sequence = view.getUint32(20, true);

  if (headerSize < OPCM_HEADER_SIZE || headerSize > bytes.byteLength || (headerSize & 3) !== 0) {
    throw new OpcmDecodeError(`Invalid OPCM header_size ${headerSize}`);
  }
  if (byteLength < headerSize || byteLength > bytes.byteLength || (byteLength & 3) !== 0) {
    throw new OpcmDecodeError(
      `Invalid OPCM byte_length ${byteLength} for buffer of ${bytes.byteLength} bytes`
    );
  }
  const maxPossibleOps = Math.floor((byteLength - headerSize) / OPCM_RECORD_HEADER_SIZE);
  if (opCount > maxPossibleOps) {
    throw new OpcmDecodeError(
      `Invalid OPCM op_count ${opCount} exceeds maximum ${maxPossibleOps} records for ${byteLength - headerSize} payload bytes`
    );
  }

  const records: DecodedOpcmRecord[] = [];
  let pos = headerSize;

  for (let i = 0; i < opCount; i++) {
    if (pos + OPCM_RECORD_HEADER_SIZE > byteLength) {
      throw new OpcmDecodeError(
        `Truncated OPCM record header #${i} at offset ${pos} (byte_length=${byteLength})`
      );
    }
    const opcode = view.getUint16(pos, true);
    const flags = view.getUint16(pos + 2, true);
    const recordLength = view.getUint32(pos + 4, true);
    if (
      recordLength < OPCM_RECORD_HEADER_SIZE ||
      (recordLength & 3) !== 0 ||
      recordLength > byteLength - pos
    ) {
      throw new OpcmDecodeError(
        `Invalid OPCM record_length ${recordLength} at record #${i} (offset=${pos}, byte_length=${byteLength})`
      );
    }

    const payloadStart = pos + OPCM_RECORD_HEADER_SIZE;
    const recordEnd = pos + recordLength;

    switch (opcode) {
      case OP_CODE_CREATE: {
        if (payloadStart + 8 > recordEnd) {
          throw new OpcmDecodeError(`Truncated OP_CODE_CREATE payload at offset ${pos}`);
        }
        records.push({
          opcode: OP_CODE_CREATE,
          flags,
          recordLength,
          layerId: view.getUint32(payloadStart, true),
          kind: view.getUint32(payloadStart + 4, true),
        });
        break;
      }
      case OP_CODE_DESTROY: {
        if (payloadStart + 4 > recordEnd) {
          throw new OpcmDecodeError(`Truncated OP_CODE_DESTROY payload at offset ${pos}`);
        }
        records.push({
          opcode: OP_CODE_DESTROY,
          flags,
          recordLength,
          layerId: view.getUint32(payloadStart, true),
        });
        break;
      }
      case OP_CODE_INSERT: {
        if (payloadStart + 12 > recordEnd) {
          throw new OpcmDecodeError(`Truncated OP_CODE_INSERT payload at offset ${pos}`);
        }
        records.push({
          opcode: OP_CODE_INSERT,
          flags,
          recordLength,
          parentId: view.getUint32(payloadStart, true),
          layerId: view.getUint32(payloadStart + 4, true),
          index: view.getUint32(payloadStart + 8, true),
        });
        break;
      }
      case OP_CODE_REMOVE: {
        if (payloadStart + 4 > recordEnd) {
          throw new OpcmDecodeError(`Truncated OP_CODE_REMOVE payload at offset ${pos}`);
        }
        records.push({
          opcode: OP_CODE_REMOVE,
          flags,
          recordLength,
          layerId: view.getUint32(payloadStart, true),
        });
        break;
      }
      case OP_CODE_SET_LAYER: {
        if (payloadStart + 8 > recordEnd) {
          throw new OpcmDecodeError(`Truncated OP_CODE_SET_LAYER header at offset ${pos}`);
        }
        const layerId = view.getUint32(payloadStart, true);
        const fieldCount = view.getUint32(payloadStart + 4, true);
        const fields: DecodedOpcmLayerField[] = [];
        let fpos = payloadStart + 8;
        const maxPossibleFields = Math.floor((recordEnd - fpos) / 4);
        if (fieldCount > maxPossibleFields) {
          throw new OpcmDecodeError(
            `Invalid OP_CODE_SET_LAYER field_count ${fieldCount} at offset ${pos}`
          );
        }
        for (let f = 0; f < fieldCount; f++) {
          if (fpos + 4 > recordEnd) {
            throw new OpcmDecodeError(
              `Truncated OP_CODE_SET_LAYER field #${f} header at offset ${fpos}`
            );
          }
          const fieldId = view.getUint16(fpos, true);
          const valueType = bytes[fpos + 2]!;
          fpos += 4;
          const { payload, nextOffset } = readTypedFieldValue(bytes, view, fpos, recordEnd, valueType);
          fpos = nextOffset;
          fields.push({ fieldId, valueType, payload });
        }
        if (recordEnd - fpos >= 4) {
          throw new OpcmDecodeError(
            `Unexpected trailing bytes inside OP_CODE_SET_LAYER record at offset ${fpos} (recordEnd=${recordEnd})`
          );
        }
        records.push({
          opcode: OP_CODE_SET_LAYER,
          flags,
          recordLength,
          layerId,
          fields,
        });
        break;
      }
      default: {
        records.push({
          opcode,
          flags,
          recordLength,
          rawPayload: bytes.slice(payloadStart, recordEnd),
        });
        break;
      }
    }

    pos = recordEnd;
  }

  if (pos !== byteLength) {
    throw new OpcmDecodeError(
      `OPCM trailing bytes after ${opCount} records: decoded ${pos} of ${byteLength} declared bytes`
    );
  }

  return {
    header: {
      magic,
      versionMajor,
      versionMinor,
      headerSize,
      byteLength,
      opCount,
      sequence,
    },
    records,
  };
}

// ============================================================================
// Decoded OPCM v2.1 -> OpenPeach SceneNode Tree
// ============================================================================

interface MutableLayerState {
  id: number;
  kind: number;
  parentId: number | null;
  children: number[];
  bounds: OpcmRect;
  position: OpcmVec2 | null;
  backgroundColor: OpcmColor | null;
  opacity: number;
  cornerRadius: number;
  hidden: boolean;
}

function opcmColorToCss(color: OpcmColor): string {
  const r = Math.max(0, Math.min(255, Math.round(color.r * 255)));
  const g = Math.max(0, Math.min(255, Math.round(color.g * 255)));
  const b = Math.max(0, Math.min(255, Math.round(color.b * 255)));
  const a = Math.max(0, Math.min(1, Number(color.a.toFixed(4))));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function opcmKindToNodeType(kind: number): string {
  switch (kind) {
    case OP_KIND_TEXT:
      return 'Text';
    case OP_KIND_IMAGE:
      return 'Image';
    case OP_KIND_SHAPE:
      return 'Shape';
    case OP_KIND_ROOT:
    case OP_KIND_LAYER:
    default:
      return 'View';
  }
}

const MAX_OPCM_TREE_DEPTH = 256;

/**
 * Materializes a decoded OPCM v2.1 commit directly into an OpenPeach `SceneNode` tree.
 */
export function opcmV21ToSceneTree(decoded: DecodedOpcmV21Commit): SceneNode {
  const layers = new Map<number, MutableLayerState>();
  let rootLayerId: number | null = null;

  const detachLayer = (existing: MutableLayerState) => {
    if (existing.parentId != null) {
      const parent = layers.get(existing.parentId);
      if (parent) {
        parent.children = parent.children.filter((cid) => cid !== existing.id);
      }
      existing.parentId = null;
    }
    for (const cid of existing.children) {
      const child = layers.get(cid);
      if (child && child.parentId === existing.id) {
        child.parentId = null;
      }
    }
    existing.children = [];
  };

  for (const rec of decoded.records) {
    switch (rec.opcode) {
      case OP_CODE_CREATE: {
        const createRec = rec as Extract<DecodedOpcmRecord, { opcode: typeof OP_CODE_CREATE }>;
        const previous = layers.get(createRec.layerId);
        if (previous) {
          detachLayer(previous);
        }
        const state: MutableLayerState = {
          id: createRec.layerId,
          kind: createRec.kind,
          parentId: null,
          children: [],
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          position: null,
          backgroundColor: null,
          opacity: 1,
          cornerRadius: 0,
          hidden: false,
        };
        layers.set(createRec.layerId, state);
        if (createRec.kind === OP_KIND_ROOT || rootLayerId === null) {
          rootLayerId = createRec.layerId;
        }
        break;
      }
      case OP_CODE_DESTROY: {
        const destroyRec = rec as Extract<DecodedOpcmRecord, { opcode: typeof OP_CODE_DESTROY }>;
        const existing = layers.get(destroyRec.layerId);
        if (existing) {
          detachLayer(existing);
        }
        layers.delete(destroyRec.layerId);
        if (rootLayerId === destroyRec.layerId) {
          rootLayerId = null;
        }
        break;
      }
      case OP_CODE_REMOVE: {
        const removeRec = rec as Extract<DecodedOpcmRecord, { opcode: typeof OP_CODE_REMOVE }>;
        const existing = layers.get(removeRec.layerId);
        if (existing?.parentId != null) {
          const parent = layers.get(existing.parentId);
          if (parent) {
            parent.children = parent.children.filter((cid) => cid !== removeRec.layerId);
          }
          existing.parentId = null;
        }
        break;
      }
      case OP_CODE_INSERT: {
        const insertRec = rec as Extract<DecodedOpcmRecord, { opcode: typeof OP_CODE_INSERT }>;
        const parent = layers.get(insertRec.parentId);
        const child = layers.get(insertRec.layerId);
        if (parent && child) {
          if (parent.id === child.id) {
            throw new OpcmDecodeError(`Cyclic OPCM layer insert: layer ${child.id} cannot be its own parent`);
          }
          // Reject ancestor-into-descendant cycles
          let cursor: MutableLayerState | undefined = parent;
          let hops = 0;
          while (cursor && cursor.parentId != null && hops <= layers.size) {
            if (cursor.parentId === child.id) {
              throw new OpcmDecodeError(
                `Cyclic OPCM layer insert: layer ${child.id} is an ancestor of parent ${parent.id}`
              );
            }
            cursor = layers.get(cursor.parentId);
            hops += 1;
          }
          if (child.parentId != null) {
            const oldParent = layers.get(child.parentId);
            if (oldParent) {
              oldParent.children = oldParent.children.filter((cid) => cid !== child.id);
            }
          }
          // Deduplicate in case parent already referenced child
          parent.children = parent.children.filter((cid) => cid !== child.id);
          child.parentId = parent.id;
          const idx = Math.max(0, Math.min(parent.children.length, insertRec.index));
          parent.children.splice(idx, 0, child.id);
        }
        break;
      }
      case OP_CODE_SET_LAYER: {
        const setRec = rec as Extract<DecodedOpcmRecord, { opcode: typeof OP_CODE_SET_LAYER }>;
        const layer = layers.get(setRec.layerId);
        if (!layer) break;
        for (const field of setRec.fields) {
          if (field.fieldId === OP_FIELD_BOUNDS && field.payload.valueType === OP_VT_RECT) {
            layer.bounds = field.payload.value;
          } else if (field.fieldId === OP_FIELD_POSITION && field.payload.valueType === OP_VT_VEC2) {
            layer.position = field.payload.value;
          } else if (
            field.fieldId === OP_FIELD_BACKGROUND_COLOR &&
            field.payload.valueType === OP_VT_COLOR
          ) {
            layer.backgroundColor = field.payload.value;
          } else if (field.fieldId === OP_FIELD_OPACITY && field.payload.valueType === OP_VT_F64) {
            layer.opacity = field.payload.value;
          } else if (
            field.fieldId === OP_FIELD_CORNER_RADIUS &&
            field.payload.valueType === OP_VT_F64
          ) {
            layer.cornerRadius = field.payload.value;
          } else if (field.fieldId === OP_FIELD_HIDDEN && field.payload.valueType === OP_VT_U32) {
            layer.hidden = field.payload.value !== 0;
          }
        }
        break;
      }
      default:
        break;
    }
  }

  // Iterative tree materialization: enforces single-visit (blocks cycles & diamond DAG blowups)
  // and bounded depth without risking host call-stack overflow.
  const materialized = new Set<number>();
  const buildTree = (root: MutableLayerState): SceneNode => {
    interface Frame {
      layer: MutableLayerState;
      absX: number;
      absY: number;
      depth: number;
      node: SceneNode;
      nextChildIdx: number;
    }

    const makeNode = (layer: MutableLayerState, parentAbsX: number, parentAbsY: number) => {
      const localX =
        layer.position != null ? layer.position.x - layer.bounds.width * 0.5 : layer.bounds.x;
      const localY =
        layer.position != null ? layer.position.y - layer.bounds.height * 0.5 : layer.bounds.y;
      const absX = parentAbsX + localX;
      const absY = parentAbsY + localY;
      const rect = {
        x: absX,
        y: absY,
        width: layer.bounds.width,
        height: layer.bounds.height,
      };
      const effectiveOpacity = layer.hidden ? 0 : layer.opacity;
      const style: Record<string, unknown> = {
        width: layer.bounds.width,
        height: layer.bounds.height,
        opacity: effectiveOpacity,
      };
      if (layer.backgroundColor) {
        style.backgroundColor = opcmColorToCss(layer.backgroundColor);
      }
      if (layer.cornerRadius > 0) {
        style.borderRadius = layer.cornerRadius;
      }
      const node: SceneNode = {
        type: opcmKindToNodeType(layer.kind),
        testID: layer.kind === OP_KIND_ROOT ? 'opcm-root' : `opcm-layer-${layer.id}`,
        style,
        modelRect: rect,
        presentationRect: { ...rect },
        presentationTransform: {
          translateX: 0,
          translateY: 0,
          scale: 1,
          scaleX: 1,
          scaleY: 1,
          rotate: 0,
          anchorX: 0.5,
          anchorY: 0.5,
          opacity: effectiveOpacity,
        },
        children: [],
      };
      return { node, absX, absY };
    };

    materialized.add(root.id);
    const rootBuilt = makeNode(root, 0, 0);
    const stack: Frame[] = [
      {
        layer: root,
        absX: rootBuilt.absX,
        absY: rootBuilt.absY,
        depth: 0,
        node: rootBuilt.node,
        nextChildIdx: 0,
      },
    ];

    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      if (top.nextChildIdx >= top.layer.children.length) {
        stack.pop();
        continue;
      }
      const cid = top.layer.children[top.nextChildIdx++]!;
      const childLayer = layers.get(cid);
      if (!childLayer) continue;
      if (materialized.has(childLayer.id)) {
        throw new OpcmDecodeError(
          `Cyclic or duplicate OPCM layer reference detected at layer ${childLayer.id}`
        );
      }
      const nextDepth = top.depth + 1;
      if (nextDepth > MAX_OPCM_TREE_DEPTH) {
        throw new OpcmDecodeError(
          `OPCM layer tree exceeded maximum depth (${MAX_OPCM_TREE_DEPTH})`
        );
      }
      materialized.add(childLayer.id);
      const childBuilt = makeNode(childLayer, top.absX, top.absY);
      top.node.children.push(childBuilt.node);
      stack.push({
        layer: childLayer,
        absX: childBuilt.absX,
        absY: childBuilt.absY,
        depth: nextDepth,
        node: childBuilt.node,
        nextChildIdx: 0,
      });
    }

    return rootBuilt.node;
  };

  if (rootLayerId != null && layers.has(rootLayerId)) {
    return buildTree(layers.get(rootLayerId)!);
  }

  return {
    type: 'View',
    testID: 'opcm-root',
    style: { width: 0, height: 0 },
    modelRect: { x: 0, y: 0, width: 0, height: 0 },
    presentationRect: { x: 0, y: 0, width: 0, height: 0 },
    presentationTransform: {
      translateX: 0,
      translateY: 0,
      scale: 1,
      scaleX: 1,
      scaleY: 1,
      rotate: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      opacity: 1,
    },
    children: [],
  };
}

// ============================================================================
// Direct Native Skia Compositor E2E Renderer for OPCM v2.1 Buffers
// ============================================================================

function countNonZeroRgbaPixels(rgba: Uint8Array): number {
  let count = 0;
  for (let i = 0; i + 3 < rgba.byteLength; i += 4) {
    if (rgba[i]! !== 0 || rgba[i + 1]! !== 0 || rgba[i + 2]! !== 0 || rgba[i + 3]! !== 0) {
      count += 1;
    }
  }
  return count;
}

function rasterizeSceneFallbackRgba(scene: SceneNode, width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  const parseRgba = (css: unknown): [number, number, number, number] | null => {
    if (typeof css !== 'string') return null;
    const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(css.trim());
    if (!m) return null;
    return [
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      m[4] !== undefined ? Math.round(Number(m[4]) * 255) : 255,
    ];
  };

  const paintStack: SceneNode[] = [scene];
  while (paintStack.length > 0) {
    const node = paintStack.pop()!;
    const col = parseRgba(node.style?.backgroundColor);
    if (col && col[3] > 0) {
      const x0 = Math.max(0, Math.floor(node.modelRect.x));
      const y0 = Math.max(0, Math.floor(node.modelRect.y));
      const x1 = Math.min(width, Math.ceil(node.modelRect.x + node.modelRect.width));
      const y1 = Math.min(height, Math.ceil(node.modelRect.y + node.modelRect.height));
      const aNorm = col[3] / 255;
      const invA = 1 - aNorm;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * width + x) * 4;
          rgba[off] = Math.round(col[0] * aNorm + rgba[off]! * invA);
          rgba[off + 1] = Math.round(col[1] * aNorm + rgba[off + 1]! * invA);
          rgba[off + 2] = Math.round(col[2] * aNorm + rgba[off + 2]! * invA);
          rgba[off + 3] = Math.min(255, Math.round(col[3] + rgba[off + 3]! * invA));
        }
      }
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      paintStack.push(node.children[i]!);
    }
  }
  return rgba;
}

/**
 * Feeds a binary OPCM v2.1 commit buffer directly into OpenPeach's native C++ Skia
 * compositor (`NativeCompositorSession.commitAndRender()`) and reads back RGBA8888 pixels.
 */
export function renderComposeOpcmNative(
  bytes: Uint8Array,
  width: number,
  height: number,
  options: ComposeOpcmNativeRenderOptions = {}
): ComposeOpcmNativeRenderResult {
  const decoded = decodeOpcmV21Commit(bytes);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new OpcmDecodeError(`Invalid render viewport dimensions: ${width}x${height}`);
  }
  const w = Math.max(1, Math.trunc(width));
  const h = Math.max(1, Math.trunc(height));
  const scale = options.scale ?? 1.0;

  if (isNativeCompositorAvailable()) {
    const session = new NativeCompositorSession({
      width: w,
      height: h,
      scale,
      backend: options.backend ?? 'cpu',
    });
    try {
      session.commitAndRender(bytes, options.frameTimeSec ?? 0, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      const rgba = session.readPixels().slice();
      const stats = session.getStats();
      return {
        width: w,
        height: h,
        scale,
        backend: session.backend,
        usedNativeCompositor: true,
        rgba,
        nonZeroPixels: countNonZeroRgbaPixels(rgba),
        totalPixels: w * h,
        stats,
        decoded,
      };
    } finally {
      session.destroy();
    }
  }

  // Deterministic pure-TS fallback when native compositor binary is not present
  const scene = opcmV21ToSceneTree(decoded);
  const rgba = rasterizeSceneFallbackRgba(scene, w, h);
  return {
    width: w,
    height: h,
    scale,
    backend: 'cpu',
    usedNativeCompositor: false,
    rgba,
    nonZeroPixels: countNonZeroRgbaPixels(rgba),
    totalPixels: w * h,
    stats: null,
    decoded,
  };
}
