/**
 * @openpeach/android — Kotlin/Wasm Compose OPCM v2.1 Encoder, Decoder & Native Compositor Bridge
 *
 * Exact TypeScript mirror of `kotlin/OpenPeachCompose/src/OpenPeachWasmBridge.kt`,
 * `packages/core/src/scene-commit-format.ts`, and `native/compositor/op_compositor.cpp`:
 *   - 24-byte header (`magic=0x4D43504F`, `major=2`, `minor=1`, `header_size=24`,
 *     `byte_length`, `op_count`, `sequence`)
 *   - 4-byte aligned records with 8-byte headers (`u16 opcode`, `u16 flags`, `u32 record_length`)
 *   - `OP_CODE_CREATE=1`, `OP_CODE_DESTROY=2`, `OP_CODE_INSERT=3`, `OP_CODE_REMOVE=4`,
 *     `OP_CODE_SET_LAYER=5` (BOUNDS, POSITION, ANCHOR_POINT, Z_POSITION, TRANSFORM, OPACITY,
 *     HIDDEN, BACKGROUND_COLOR, CORNER_RADIUS, BORDER_WIDTH, BORDER_COLOR, CLIPS_TO_BOUNDS /
 *     MASKS_TO_BOUNDS, SHADOW_*, CONTENTS_GRAVITY, SEMANTICS), and `OP_CODE_SET_CONTENT=6`
 *     (`OP_CONTENT_TEXT`, `OP_CONTENT_IMAGE`, `OP_CONTENT_PATH`, `OP_CONTENT_VECTOR`, `OP_CONTENT_CANVAS`).
 *   - Direct E2E rendering through `NativeCompositorSession.commitAndRender()`.
 */

import {
  NativeCompositorSession,
  OP_COMP_FLAG,
  isNativeCompositorAvailable,
  type NativeCompositorBackendName,
  type NativeCompositorStats,
} from '../../core/src/compositor-ffi.ts';
import type {
  NodeStyle,
  PaintStyle,
  SceneNode,
  StrokeLineCap,
  StrokeLineJoin,
  TextRunStyle,
  VectorDrawOp,
  VectorPathOp,
} from '../../core/src/scene.ts';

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
export const OP_FIELD_ANCHOR_POINT = 3;
export const OP_FIELD_ANCHOR_POINT_TYPE = OP_VT_VEC2;
export const OP_FIELD_Z_POSITION = 4;
export const OP_FIELD_Z_POSITION_TYPE = OP_VT_F64;
export const OP_FIELD_TRANSFORM = 5;
export const OP_FIELD_TRANSFORM_TYPE = OP_VT_TRANSFORM3D;
export const OP_FIELD_SUBLAYER_TRANSFORM = 6;
export const OP_FIELD_SUBLAYER_TRANSFORM_TYPE = OP_VT_TRANSFORM3D;
export const OP_FIELD_OPACITY = 7;
export const OP_FIELD_OPACITY_TYPE = OP_VT_F64;
export const OP_FIELD_HIDDEN = 8;
export const OP_FIELD_HIDDEN_TYPE = OP_VT_U32;
export const OP_FIELD_BACKGROUND_COLOR = 9;
export const OP_FIELD_BACKGROUND_COLOR_TYPE = OP_VT_COLOR;
export const OP_FIELD_CORNER_RADIUS = 10;
export const OP_FIELD_CORNER_RADIUS_TYPE = OP_VT_F64;
export const OP_FIELD_BORDER_WIDTH = 13;
export const OP_FIELD_BORDER_WIDTH_TYPE = OP_VT_F64;
export const OP_FIELD_BORDER_COLOR = 14;
export const OP_FIELD_BORDER_COLOR_TYPE = OP_VT_COLOR;
export const OP_FIELD_MASKS_TO_BOUNDS = 15;
export const OP_FIELD_CLIPS_TO_BOUNDS = OP_FIELD_MASKS_TO_BOUNDS;
export const OP_FIELD_CLIPS_TO_BOUNDS_TYPE = OP_VT_U32;
export const OP_FIELD_SHADOW_COLOR = 16;
export const OP_FIELD_SHADOW_COLOR_TYPE = OP_VT_COLOR;
export const OP_FIELD_SHADOW_OPACITY = 17;
export const OP_FIELD_SHADOW_OPACITY_TYPE = OP_VT_F64;
export const OP_FIELD_SHADOW_RADIUS = 18;
export const OP_FIELD_SHADOW_RADIUS_TYPE = OP_VT_F64;
export const OP_FIELD_SHADOW_OFFSET = 19;
export const OP_FIELD_SHADOW_OFFSET_TYPE = OP_VT_VEC2;
export const OP_FIELD_CONTENTS_GRAVITY = 23;
export const OP_FIELD_CONTENTS_GRAVITY_TYPE = OP_VT_U32;
export const OP_FIELD_SEMANTICS = 32;
export const OP_FIELD_SEMANTICS_TYPE = OP_VT_BYTES;

export const OP_CONTENT_NONE = 0;
export const OP_CONTENT_TEXT = 1;
export const OP_CONTENT_IMAGE = 2;
export const OP_CONTENT_PATH = 3;
export const OP_CONTENT_VECTOR = 4;
export const OP_CONTENT_CANVAS = 5;

export const OP_TEXT_ALIGN_LEFT = 0;
export const OP_TEXT_ALIGN_CENTER = 1;
export const OP_TEXT_ALIGN_RIGHT = 2;
export const OP_TEXT_ALIGN_JUSTIFIED = 3;
export const OP_TEXT_ALIGN_NATURAL = 4;

export const OP_LINE_BREAK_WORD_WRAP = 0;

export const OP_GRAVITY_CENTER = 0;
export const OP_GRAVITY_RESIZE = 9;
export const OP_GRAVITY_RESIZE_ASPECT = 10;
export const OP_GRAVITY_RESIZE_ASPECT_FILL = 11;

export const OP_IMAGE_RENDERING_ORIGINAL = 0;
export const OP_IMAGE_RENDERING_TEMPLATE = 1;

export const OP_PATH_MOVE = 0;
export const OP_PATH_LINE = 1;
export const OP_PATH_QUAD = 2;
export const OP_PATH_CUBIC = 3;
export const OP_PATH_CLOSE = 4;

export const OP_FILL_RULE_NONZERO = 0;
export const OP_FILL_RULE_EVEN_ODD = 1;

export const OP_VCMD_SAVE = 1;
export const OP_VCMD_RESTORE = 2;
export const OP_VCMD_TRANSFORM = 3;
export const OP_VCMD_CLIP_PATH = 4;
export const OP_VCMD_SET_OPACITY = 5;
export const OP_VCMD_SET_BLEND_MODE = 6;
export const OP_VCMD_FILL_PATH = 7;
export const OP_VCMD_STROKE_PATH = 8;
export const OP_VCMD_DRAW_TEXT = 9;
export const OP_VCMD_DRAW_IMAGE = 10;
export const OP_VCMD_SAVE_LAYER = 11;
export const OP_VCMD_FILL_GRADIENT = 12;

export const OP_SEMANTICS_VERSION = 1;
export const OP_ROLE_IMAGE = 17;
export const OP_SEM_FLAG_HAS_IMAGE_NAME = 16;

const DEFAULT_TEXT_COLOR_ARGB = 0xff111827;
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export class OpcmDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpcmDecodeError';
  }
}

// ============================================================================
// Types
// ============================================================================

export type ComposeTextAlignInput =
  | number
  | 'left'
  | 'center'
  | 'right'
  | 'justify'
  | 'justified'
  | 'natural'
  | 'start'
  | 'end';

export type ComposeContentModeInput = number | 'cover' | 'contain' | 'fill' | 'center';

export interface ComposePathCommand {
  readonly verb: number;
  /** Flat [x0, y0, ...] coordinates matching verb arity (MOVE/LINE: 2, QUAD: 4, CUBIC: 6, CLOSE: 0). */
  readonly points?: readonly number[];
}

export interface ComposeWasmShape {
  readonly path: readonly ComposePathCommand[];
  readonly fillColor?: number;
  readonly strokeColor?: number;
  readonly strokeWidth?: number;
  readonly fillRule?: number;
  readonly lineCap?: number;
  readonly lineJoin?: number;
  readonly miterLimit?: number;
  readonly strokeStart?: number;
  readonly strokeEnd?: number;
  readonly dashPhase?: number;
  readonly dashes?: readonly number[];
}

export interface ComposeWasmNode {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly argbColor?: number;
  readonly text?: string | null;
  readonly fontSize?: number;
  readonly fontWeight?: number;
  readonly fontFamily?: string;
  readonly textColor?: number;
  readonly textAlign?: ComposeTextAlignInput;
  readonly lineHeight?: number;
  readonly maxLines?: number;
  readonly imageUri?: string | null;
  readonly imageId?: number;
  readonly imageBytes?: Uint8Array | null;
  readonly contentMode?: ComposeContentModeInput;
  readonly imageTintColor?: number;
  readonly shape?: ComposeWasmShape | null;
  readonly cornerRadius?: number;
  readonly borderWidth?: number;
  readonly borderColor?: number;
  readonly opacity?: number;
  readonly clipsToBounds?: boolean;
  readonly shadowColor?: number;
  readonly shadowOpacity?: number;
  readonly shadowRadius?: number;
  readonly shadowOffsetX?: number;
  readonly shadowOffsetY?: number;
  readonly transform?: readonly number[] | null;
  readonly hidden?: boolean;
  readonly zPosition?: number;
  readonly parentId?: number;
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

export interface DecodedOpcmTextRun {
  readonly text: string;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly fontTraits: number;
  readonly color: OpcmColor;
  readonly kern: number;
  readonly underlineStyle: number;
  readonly strikethroughStyle: number;
  readonly baselineOffset: number;
}

export interface DecodedOpcmText {
  readonly alignment: number;
  readonly lineBreakMode: number;
  readonly numberOfLines: number;
  readonly lineSpacing: number;
  readonly minimumLineHeight: number;
  readonly maximumLineHeight: number;
  readonly lineHeightMultiple: number;
  readonly runs: readonly DecodedOpcmTextRun[];
}

export interface DecodedOpcmPathElement {
  readonly verb: number;
  readonly points: readonly (readonly [number, number])[];
}

export interface DecodedOpcmShape {
  readonly path: readonly DecodedOpcmPathElement[];
  readonly fill: OpcmColor;
  readonly stroke: OpcmColor;
  readonly lineWidth: number;
  readonly fillRule: number;
  readonly lineCap: number;
  readonly lineJoin: number;
  readonly miterLimit: number;
  readonly strokeStart: number;
  readonly strokeEnd: number;
  readonly dashPhase: number;
  readonly dashes: readonly number[];
}

export type DecodedOpcmContent =
  | { readonly contentKind: typeof OP_CONTENT_NONE }
  | { readonly contentKind: typeof OP_CONTENT_TEXT; readonly text: DecodedOpcmText }
  | {
      readonly contentKind: typeof OP_CONTENT_IMAGE;
      readonly imageId: number;
      readonly renderingMode: number;
      readonly tint: OpcmColor;
    }
  | { readonly contentKind: typeof OP_CONTENT_PATH; readonly shape: DecodedOpcmShape }
  | { readonly contentKind: typeof OP_CONTENT_VECTOR; readonly shapes: readonly DecodedOpcmShape[] }
  | { readonly contentKind: typeof OP_CONTENT_CANVAS; readonly commandCount: number };

export interface DecodedOpcmSemantics {
  readonly version: number;
  readonly role: number;
  readonly flags: number;
  readonly imageName?: string;
  readonly title?: string;
  readonly textValue?: string;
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
      readonly opcode: typeof OP_CODE_SET_CONTENT;
      readonly flags: number;
      readonly recordLength: number;
      readonly layerId: number;
      readonly content: DecodedOpcmContent;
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

export interface DecodedComposeOpcmV21Frame extends DecodedOpcmV21Commit {
  readonly scene: SceneNode;
}

export interface ComposeOpcmNativeRenderOptions {
  readonly scale?: number;
  readonly frameTimeSec?: number;
  readonly backend?: NativeCompositorBackendName | 'auto';
  /** Optional encoded image payloads (PNG/JPEG/WebP) keyed by OPCM `imageId`. */
  readonly images?: ReadonlyMap<number, Uint8Array> | Readonly<Record<number, Uint8Array>>;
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
// Deterministic Helpers (matching OpenPeachWasmBridge.kt)
// ============================================================================

export function hashImageUriToId(uri: string): number {
  const bytes = utf8Encoder.encode(uri);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const res = hash & 0x7fffffff;
  return res === 0 ? 1 : res;
}

function normalizeTextAlignCode(align: ComposeTextAlignInput | undefined): number {
  if (typeof align === 'number' && Number.isFinite(align)) return Math.trunc(align);
  switch (align) {
    case 'center':
      return OP_TEXT_ALIGN_CENTER;
    case 'right':
    case 'end':
      return OP_TEXT_ALIGN_RIGHT;
    case 'justify':
    case 'justified':
      return OP_TEXT_ALIGN_JUSTIFIED;
    case 'natural':
      return OP_TEXT_ALIGN_NATURAL;
    case 'left':
    case 'start':
    default:
      return OP_TEXT_ALIGN_LEFT;
  }
}

function textAlignCodeToCss(code: number): NodeStyle['textAlign'] {
  switch (code) {
    case OP_TEXT_ALIGN_CENTER:
      return 'center';
    case OP_TEXT_ALIGN_RIGHT:
      return 'right';
    case OP_TEXT_ALIGN_JUSTIFIED:
      return 'justify';
    case OP_TEXT_ALIGN_LEFT:
    case OP_TEXT_ALIGN_NATURAL:
    default:
      return 'left';
  }
}

function normalizeContentModeGravity(mode: ComposeContentModeInput | undefined): number {
  if (typeof mode === 'number' && Number.isFinite(mode)) return Math.trunc(mode);
  switch (mode) {
    case 'fill':
      return OP_GRAVITY_RESIZE;
    case 'contain':
      return OP_GRAVITY_RESIZE_ASPECT;
    case 'center':
      return OP_GRAVITY_CENTER;
    case 'cover':
    default:
      return OP_GRAVITY_RESIZE_ASPECT_FILL;
  }
}

function gravityToContentMode(gravity: number): 'cover' | 'contain' | 'fill' {
  switch (gravity) {
    case OP_GRAVITY_RESIZE:
      return 'fill';
    case OP_GRAVITY_RESIZE_ASPECT:
    case OP_GRAVITY_CENTER:
      return 'contain';
    case OP_GRAVITY_RESIZE_ASPECT_FILL:
    default:
      return 'cover';
  }
}

function pathPointCount(verb: number): number {
  switch (verb) {
    case OP_PATH_MOVE:
    case OP_PATH_LINE:
      return 1;
    case OP_PATH_QUAD:
      return 2;
    case OP_PATH_CUBIC:
      return 3;
    case OP_PATH_CLOSE:
      return 0;
    default:
      throw new OpcmDecodeError(`Unsupported OPCM path verb ${verb}`);
  }
}

/**
 * Extracts inline image bytes from `ComposeWasmNode`s keyed by the exact OPCM `imageId`
 * emitted by `encodeComposeOpcmV21Frame`.
 */
export function collectComposeNodeImages(nodes: readonly ComposeWasmNode[]): Map<number, Uint8Array> {
  const images = new Map<number, Uint8Array>();
  for (let idx = 0; idx < nodes.length; idx++) {
    const node = nodes[idx]!;
    if (!node.imageBytes || node.imageBytes.byteLength === 0) continue;
    const rawId = Math.trunc(node.id);
    const clampedId = Math.min(0x7ffffffe, Math.max(1, Number.isFinite(rawId) ? rawId : idx + 1));
    const layerId = Math.max(2, clampedId + 1);
    const resolvedImageId =
      node.imageId && node.imageId !== 0
        ? node.imageId >>> 0
        : hashImageUriToId(node.imageUri ?? `image-${layerId}`);
    images.set(resolvedImageId, node.imageBytes);
  }
  return images;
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

  writeRawBytes(data: Uint8Array): void {
    if (data.byteLength === 0) return;
    this.ensure(data.byteLength);
    this.buf.set(data, this.pos);
    this.pos += data.byteLength;
  }

  writeBytesPayload(data: Uint8Array): void {
    this.writeUInt32LE(data.byteLength);
    this.writeRawBytes(data);
    this.padTo4();
  }

  writeString(value: string): void {
    this.writeBytesPayload(utf8Encoder.encode(value));
  }

  writeArgbColor(argb: number): void {
    const a = ((argb >>> 24) & 0xff) / 255.0;
    const red = ((argb >>> 16) & 0xff) / 255.0;
    const g = ((argb >>> 8) & 0xff) / 255.0;
    const b = (argb & 0xff) / 255.0;
    this.writeFloat64LE(red);
    this.writeFloat64LE(g);
    this.writeFloat64LE(b);
    this.writeFloat64LE(a);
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

function encodeImageSemanticsBytes(imageUri: string): Uint8Array {
  const sw = new CommitWriter(32 + imageUri.length);
  sw.writeUInt32LE(OP_SEMANTICS_VERSION);
  sw.writeUInt32LE(OP_ROLE_IMAGE);
  sw.writeUInt32LE(OP_SEM_FLAG_HAS_IMAGE_NAME);
  sw.writeString(imageUri);
  return sw.toUint8Array();
}

/**
 * Encodes a Compose frame into a binary OPCM v2.1 commit buffer, byte-for-byte
 * matching `OpenPeachWasmBridge.encodeFrameCommit` in `OpenPeachWasmBridge.kt`
 * and `native/compositor/op_compositor.cpp`.
 */
export function encodeComposeOpcmV21Frame(
  frameNumber: number,
  width: number,
  height: number,
  nodes: readonly ComposeWasmNode[]
): Uint8Array {
  const w = new CommitWriter(256 + nodes.length * 224);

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

  const parentChildCounts = new Map<number, number>();

  for (let idx = 0; idx < nodes.length; idx++) {
    const node = nodes[idx]!;
    const rawId = Math.trunc(node.id);
    const clampedId = Math.min(0x7ffffffe, Math.max(1, Number.isFinite(rawId) ? rawId : idx + 1));
    const layerId = Math.max(2, clampedId + 1);
    const argb = (node.argbColor ?? 0) | 0;

    const hasShape = node.shape != null;
    const hasImage =
      !hasShape &&
      ((typeof node.imageUri === 'string' && node.imageUri.length > 0) ||
        (node.imageId != null && node.imageId !== 0) ||
        (node.imageBytes != null && node.imageBytes.byteLength > 0));
    const hasText = !hasShape && !hasImage && node.text != null;

    const kind = hasShape
      ? OP_KIND_SHAPE
      : hasImage
        ? OP_KIND_IMAGE
        : hasText
          ? OP_KIND_TEXT
          : OP_KIND_LAYER;

    const rawParent = node.parentId != null ? Math.trunc(node.parentId) : 0;
    const parentLayerId =
      rawParent > 0 ? Math.max(2, Math.min(0x7ffffffe, rawParent) + 1) : 1;
    const insertIndex = parentChildCounts.get(parentLayerId) ?? 0;
    parentChildCounts.set(parentLayerId, insertIndex + 1);

    w.writeRecord(OP_CODE_CREATE, (r) => {
      r.writeUInt32LE(layerId);
      r.writeUInt32LE(kind);
    });
    opCount += 1;

    w.writeRecord(OP_CODE_INSERT, (r) => {
      r.writeUInt32LE(parentLayerId);
      r.writeUInt32LE(layerId);
      r.writeUInt32LE(insertIndex);
    });
    opCount += 1;

    const zPos = node.zPosition ?? 0;
    const hasZ = zPos !== 0;
    const hasTransform = node.transform != null && node.transform.length === 16;
    const opacity = node.opacity ?? 1;
    const hasOpacity = opacity !== 1;
    const hasHidden = node.hidden === true;
    const hasBg = argb !== 0;
    const cornerRadius = node.cornerRadius ?? 0;
    const hasCornerRadius = cornerRadius > 0;
    const borderWidth = node.borderWidth ?? 0;
    const hasBorderWidth = borderWidth > 0;
    const borderColor = (node.borderColor ?? 0) | 0;
    const hasBorderColor = borderColor !== 0;
    const hasClips = node.clipsToBounds === true;
    const shadowColor = (node.shadowColor ?? 0) | 0;
    const hasShadowColor = shadowColor !== 0;
    const shadowOpacity = node.shadowOpacity ?? 0;
    const hasShadowOpacity = shadowOpacity > 0;
    const shadowRadius = node.shadowRadius ?? 0;
    const hasShadowRadius = shadowRadius > 0;
    const shadowOffsetX = node.shadowOffsetX ?? 0;
    const shadowOffsetY = node.shadowOffsetY ?? 0;
    const hasShadowOffset = shadowOffsetX !== 0 || shadowOffsetY !== 0;
    const hasImageSemantics = hasImage && typeof node.imageUri === 'string' && node.imageUri.length > 0;

    let fieldCount = 2;
    if (hasZ) fieldCount += 1;
    if (hasTransform) fieldCount += 1;
    if (hasOpacity) fieldCount += 1;
    if (hasHidden) fieldCount += 1;
    if (hasBg) fieldCount += 1;
    if (hasCornerRadius) fieldCount += 1;
    if (hasBorderWidth) fieldCount += 1;
    if (hasBorderColor) fieldCount += 1;
    if (hasClips) fieldCount += 1;
    if (hasShadowColor) fieldCount += 1;
    if (hasShadowOpacity) fieldCount += 1;
    if (hasShadowRadius) fieldCount += 1;
    if (hasShadowOffset) fieldCount += 1;
    if (hasImage) fieldCount += 1;
    if (hasImageSemantics) fieldCount += 1;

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

      if (hasZ) {
        r.writeUInt16LE(OP_FIELD_Z_POSITION);
        r.writeUInt8(OP_FIELD_Z_POSITION_TYPE);
        r.writeUInt8(0);
        r.writeFloat64LE(zPos);
      }

      if (hasTransform) {
        r.writeUInt16LE(OP_FIELD_TRANSFORM);
        r.writeUInt8(OP_FIELD_TRANSFORM_TYPE);
        r.writeUInt8(0);
        for (let i = 0; i < 16; i++) r.writeFloat64LE(node.transform![i]!);
      }

      if (hasOpacity) {
        r.writeUInt16LE(OP_FIELD_OPACITY);
        r.writeUInt8(OP_FIELD_OPACITY_TYPE);
        r.writeUInt8(0);
        r.writeFloat64LE(opacity);
      }

      if (hasHidden) {
        r.writeUInt16LE(OP_FIELD_HIDDEN);
        r.writeUInt8(OP_FIELD_HIDDEN_TYPE);
        r.writeUInt8(0);
        r.writeUInt32LE(1);
      }

      if (hasBg) {
        r.writeUInt16LE(OP_FIELD_BACKGROUND_COLOR);
        r.writeUInt8(OP_FIELD_BACKGROUND_COLOR_TYPE);
        r.writeUInt8(0);
        r.writeArgbColor(argb);
      }

      if (hasCornerRadius) {
        r.writeUInt16LE(OP_FIELD_CORNER_RADIUS);
        r.writeUInt8(OP_FIELD_CORNER_RADIUS_TYPE);
        r.writeUInt8(0);
        r.writeFloat64LE(cornerRadius);
      }

      if (hasBorderWidth) {
        r.writeUInt16LE(OP_FIELD_BORDER_WIDTH);
        r.writeUInt8(OP_FIELD_BORDER_WIDTH_TYPE);
        r.writeUInt8(0);
        r.writeFloat64LE(borderWidth);
      }

      if (hasBorderColor) {
        r.writeUInt16LE(OP_FIELD_BORDER_COLOR);
        r.writeUInt8(OP_FIELD_BORDER_COLOR_TYPE);
        r.writeUInt8(0);
        r.writeArgbColor(borderColor);
      }

      if (hasClips) {
        r.writeUInt16LE(OP_FIELD_CLIPS_TO_BOUNDS);
        r.writeUInt8(OP_FIELD_CLIPS_TO_BOUNDS_TYPE);
        r.writeUInt8(0);
        r.writeUInt32LE(1);
      }

      if (hasShadowColor) {
        r.writeUInt16LE(OP_FIELD_SHADOW_COLOR);
        r.writeUInt8(OP_FIELD_SHADOW_COLOR_TYPE);
        r.writeUInt8(0);
        r.writeArgbColor(shadowColor);
      }

      if (hasShadowOpacity) {
        r.writeUInt16LE(OP_FIELD_SHADOW_OPACITY);
        r.writeUInt8(OP_FIELD_SHADOW_OPACITY_TYPE);
        r.writeUInt8(0);
        r.writeFloat64LE(shadowOpacity);
      }

      if (hasShadowRadius) {
        r.writeUInt16LE(OP_FIELD_SHADOW_RADIUS);
        r.writeUInt8(OP_FIELD_SHADOW_RADIUS_TYPE);
        r.writeUInt8(0);
        r.writeFloat64LE(shadowRadius);
      }

      if (hasShadowOffset) {
        r.writeUInt16LE(OP_FIELD_SHADOW_OFFSET);
        r.writeUInt8(OP_FIELD_SHADOW_OFFSET_TYPE);
        r.writeUInt8(0);
        r.writeFloat64LE(shadowOffsetX);
        r.writeFloat64LE(shadowOffsetY);
      }

      if (hasImage) {
        r.writeUInt16LE(OP_FIELD_CONTENTS_GRAVITY);
        r.writeUInt8(OP_FIELD_CONTENTS_GRAVITY_TYPE);
        r.writeUInt8(0);
        r.writeUInt32LE(normalizeContentModeGravity(node.contentMode));
      }

      if (hasImageSemantics) {
        r.writeUInt16LE(OP_FIELD_SEMANTICS);
        r.writeUInt8(OP_FIELD_SEMANTICS_TYPE);
        r.writeUInt8(0);
        r.writeBytesPayload(encodeImageSemanticsBytes(node.imageUri!));
      }
    });
    opCount += 1;

    // Emit OP_CODE_SET_CONTENT for TEXT, IMAGE, and SHAPE nodes
    if (hasText) {
      const textStr = node.text!;
      const lineHeightVal = node.lineHeight != null && node.lineHeight > 0 ? node.lineHeight : 0.0;
      const fgColor =
        node.textColor != null && node.textColor !== 0 ? node.textColor | 0 : DEFAULT_TEXT_COLOR_ARGB;
      const fontSize = node.fontSize != null && node.fontSize > 0 ? node.fontSize : 16.0;
      const fontWeight = node.fontWeight != null && node.fontWeight > 0 ? node.fontWeight : 400.0;
      w.writeRecord(OP_CODE_SET_CONTENT, (r) => {
        r.writeUInt32LE(layerId);
        r.writeUInt32LE(OP_CONTENT_TEXT);
        r.writeUInt32LE(normalizeTextAlignCode(node.textAlign));
        r.writeUInt32LE(OP_LINE_BREAK_WORD_WRAP);
        r.writeUInt32LE(Math.max(0, Math.trunc(node.maxLines ?? 0)));
        r.writeUInt32LE(1); // runCount
        r.writeFloat64LE(0.0); // lineSpacing
        r.writeFloat64LE(lineHeightVal); // minimumLineHeight
        r.writeFloat64LE(lineHeightVal); // maximumLineHeight
        r.writeFloat64LE(0.0); // lineHeightMultiple
        // Run 0
        r.writeString(textStr);
        r.writeString(node.fontFamily ?? '');
        r.writeFloat64LE(fontSize);
        r.writeFloat64LE(fontWeight);
        r.writeUInt32LE(0); // fontTraits
        r.writeArgbColor(fgColor);
        r.writeFloat64LE(0.0); // kern
        r.writeUInt32LE(0); // underlineStyle
        r.writeUInt32LE(0); // strikethroughStyle
        r.writeFloat64LE(0.0); // baselineOffset
      });
      opCount += 1;
    } else if (hasImage) {
      const resolvedImageId =
        node.imageId && node.imageId !== 0
          ? node.imageId >>> 0
          : hashImageUriToId(node.imageUri ?? `image-${layerId}`);
      const tint = (node.imageTintColor ?? 0) | 0;
      const renderingMode = tint !== 0 ? OP_IMAGE_RENDERING_TEMPLATE : OP_IMAGE_RENDERING_ORIGINAL;
      w.writeRecord(OP_CODE_SET_CONTENT, (r) => {
        r.writeUInt32LE(layerId);
        r.writeUInt32LE(OP_CONTENT_IMAGE);
        r.writeUInt32LE(resolvedImageId);
        r.writeUInt32LE(renderingMode);
        r.writeArgbColor(tint);
      });
      opCount += 1;
    } else if (hasShape) {
      const shape = node.shape!;
      w.writeRecord(OP_CODE_SET_CONTENT, (r) => {
        r.writeUInt32LE(layerId);
        r.writeUInt32LE(OP_CONTENT_PATH);
        r.writeUInt32LE(shape.path.length);
        for (const cmd of shape.path) {
          r.writeUInt32LE(cmd.verb);
          const coordCount = pathPointCount(cmd.verb) * 2;
          const pts = cmd.points ?? [];
          for (let i = 0; i < coordCount; i++) {
            r.writeFloat64LE(i < pts.length ? pts[i]! : 0.0);
          }
        }
        r.writeArgbColor((shape.fillColor ?? 0) | 0);
        r.writeArgbColor((shape.strokeColor ?? 0) | 0);
        r.writeFloat64LE(shape.strokeWidth ?? 0);
        r.writeUInt32LE(shape.fillRule ?? OP_FILL_RULE_NONZERO);
        r.writeUInt32LE(shape.lineCap ?? 0);
        r.writeUInt32LE(shape.lineJoin ?? 0);
        r.writeFloat64LE(shape.miterLimit ?? 10.0);
        r.writeFloat64LE(shape.strokeStart ?? 0.0);
        r.writeFloat64LE(shape.strokeEnd ?? 1.0);
        r.writeFloat64LE(shape.dashPhase ?? 0.0);
        const dashes = shape.dashes ?? [];
        r.writeUInt32LE(dashes.length);
        for (const d of dashes) r.writeFloat64LE(d);
      });
      opCount += 1;
    }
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

class BinarySliceReader {
  constructor(
    private readonly bytes: Uint8Array,
    private readonly view: DataView,
    public offset: number,
    private readonly limit: number
  ) {}

  get remaining(): number {
    return this.limit - this.offset;
  }

  readU32(): number {
    if (this.offset + 4 > this.limit) {
      throw new OpcmDecodeError(`Truncated u32 at offset ${this.offset}`);
    }
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readF64(): number {
    if (this.offset + 8 > this.limit) {
      throw new OpcmDecodeError(`Truncated f64 at offset ${this.offset}`);
    }
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }

  readColor(): OpcmColor {
    return {
      r: this.readF64(),
      g: this.readF64(),
      b: this.readF64(),
      a: this.readF64(),
    };
  }

  readString(): string {
    const len = this.readU32();
    const available = this.limit - this.offset;
    if (len > available) {
      throw new OpcmDecodeError(`Truncated UTF-8 string (${len} bytes) at offset ${this.offset}`);
    }
    const padded = align4(len);
    if (padded > available) {
      throw new OpcmDecodeError(`Truncated padded string (${padded} bytes) at offset ${this.offset}`);
    }
    let decoded: string;
    try {
      decoded = utf8Decoder.decode(this.bytes.subarray(this.offset, this.offset + len));
    } catch {
      throw new OpcmDecodeError(`Invalid UTF-8 string in OPCM record at offset ${this.offset}`);
    }
    this.offset += padded;
    return decoded;
  }

  readPath(): DecodedOpcmPathElement[] {
    const count = this.readU32();
    const maxElems = Math.floor(this.remaining / 4);
    if (count > maxElems) {
      throw new OpcmDecodeError(`Invalid OPCM path element count ${count} at offset ${this.offset}`);
    }
    const path: DecodedOpcmPathElement[] = [];
    for (let i = 0; i < count; i++) {
      const verb = this.readU32();
      const ptCount = pathPointCount(verb);
      const pts: Array<readonly [number, number]> = [];
      for (let p = 0; p < ptCount; p++) {
        pts.push([this.readF64(), this.readF64()]);
      }
      path.push({ verb, points: pts });
    }
    return path;
  }

  readShape(): DecodedOpcmShape {
    const path = this.readPath();
    const fill = this.readColor();
    const stroke = this.readColor();
    const lineWidth = this.readF64();
    const fillRule = this.readU32();
    const lineCap = this.readU32();
    const lineJoin = this.readU32();
    const miterLimit = this.readF64();
    const strokeStart = this.readF64();
    const strokeEnd = this.readF64();
    const dashPhase = this.readF64();
    const dashCount = this.readU32();
    const maxDashes = Math.floor(this.remaining / 8);
    if (dashCount > maxDashes) {
      throw new OpcmDecodeError(`Invalid OPCM dash count ${dashCount} at offset ${this.offset}`);
    }
    const dashes: number[] = [];
    for (let i = 0; i < dashCount; i++) {
      dashes.push(this.readF64());
    }
    return {
      path,
      fill,
      stroke,
      lineWidth,
      fillRule,
      lineCap,
      lineJoin,
      miterLimit,
      strokeStart,
      strokeEnd,
      dashPhase,
      dashes,
    };
  }

  readText(): DecodedOpcmText {
    const alignment = this.readU32();
    const lineBreakMode = this.readU32();
    const numberOfLines = this.readU32();
    const runCount = this.readU32();
    const lineSpacing = this.readF64();
    const minimumLineHeight = this.readF64();
    const maximumLineHeight = this.readF64();
    const lineHeightMultiple = this.readF64();
    const maxRuns = Math.floor(this.remaining / 16);
    if (runCount > maxRuns) {
      throw new OpcmDecodeError(`Invalid OPCM text run count ${runCount} at offset ${this.offset}`);
    }
    const runs: DecodedOpcmTextRun[] = [];
    for (let i = 0; i < runCount; i++) {
      const text = this.readString();
      const fontFamily = this.readString();
      const fontSize = this.readF64();
      const fontWeight = this.readF64();
      const fontTraits = this.readU32();
      const color = this.readColor();
      const kern = this.readF64();
      const underlineStyle = this.readU32();
      const strikethroughStyle = this.readU32();
      const baselineOffset = this.readF64();
      runs.push({
        text,
        fontFamily,
        fontSize,
        fontWeight,
        fontTraits,
        color,
        kern,
        underlineStyle,
        strikethroughStyle,
        baselineOffset,
      });
    }
    return {
      alignment,
      lineBreakMode,
      numberOfLines,
      lineSpacing,
      minimumLineHeight,
      maximumLineHeight,
      lineHeightMultiple,
      runs,
    };
  }

  skipCanvasCommand(): void {
    const op = this.readU32();
    switch (op) {
      case OP_VCMD_SAVE:
      case OP_VCMD_RESTORE:
        return;
      case OP_VCMD_TRANSFORM:
        for (let i = 0; i < 6; i++) this.readF64();
        return;
      case OP_VCMD_CLIP_PATH:
        this.readU32();
        this.readU32();
        this.readPath();
        return;
      case OP_VCMD_SET_OPACITY:
        this.readF64();
        return;
      case OP_VCMD_SET_BLEND_MODE:
        this.readU32();
        return;
      case OP_VCMD_FILL_PATH:
        this.readColor();
        this.readU32();
        this.readPath();
        return;
      case OP_VCMD_STROKE_PATH: {
        this.readColor();
        this.readF64();
        this.readU32();
        this.readU32();
        this.readF64();
        this.readF64();
        const dashCount = this.readU32();
        const maxDashes = Math.floor(this.remaining / 8);
        if (dashCount > maxDashes) {
          throw new OpcmDecodeError(`Invalid OPCM canvas dash count ${dashCount}`);
        }
        for (let i = 0; i < dashCount; i++) this.readF64();
        this.readPath();
        return;
      }
      case OP_VCMD_DRAW_TEXT:
        for (let i = 0; i < 4; i++) this.readF64();
        this.readText();
        return;
      case OP_VCMD_DRAW_IMAGE:
        this.readU32();
        this.readU32();
        this.readColor();
        for (let i = 0; i < 4; i++) this.readF64();
        return;
      case OP_VCMD_SAVE_LAYER:
        this.readF64();
        this.readU32();
        return;
      case OP_VCMD_FILL_GRADIENT: {
        this.readU32();
        for (let i = 0; i < 4; i++) this.readF64();
        this.readU32();
        const stopCount = this.readU32();
        const maxStops = Math.floor(this.remaining / 40);
        if (stopCount > maxStops) {
          throw new OpcmDecodeError(`Invalid OPCM gradient stop count ${stopCount}`);
        }
        for (let i = 0; i < stopCount; i++) {
          this.readF64();
          this.readColor();
        }
        this.readPath();
        return;
      }
      default:
        throw new OpcmDecodeError(`Unsupported OPCM canvas vector command op ${op}`);
    }
  }
}

function decodeOpcmSemanticsBytes(bytes: Uint8Array): DecodedOpcmSemantics | null {
  if (bytes.byteLength === 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r = new BinarySliceReader(bytes, view, 0, bytes.byteLength);
  const version = r.readU32();
  if (version !== OP_SEMANTICS_VERSION) {
    throw new OpcmDecodeError(
      `Unsupported OPCM semantics payload version ${version} (expected ${OP_SEMANTICS_VERSION})`
    );
  }
  const role = r.readU32();
  if (role > 24) {
    throw new OpcmDecodeError(`Invalid OPCM semantics role ${role} (max 24)`);
  }
  const flags = r.readU32();
  if ((flags & ~0xff) !== 0) {
    throw new OpcmDecodeError(`Unknown OPCM semantics flags 0x${flags.toString(16)}`);
  }
  if (flags & 1) {
    const boolValue = r.readU32();
    if (boolValue > 1) {
      throw new OpcmDecodeError(`Invalid OPCM semantics boolValue ${boolValue}`);
    }
  }
  if (flags & 2) r.readF64(); // numberValue
  const textValue = flags & 4 ? r.readString() : undefined;
  const title = flags & 8 ? r.readString() : undefined;
  const imageName = flags & 16 ? r.readString() : undefined;
  if (flags & 32) r.readString(); // systemImage
  if (flags & 64) r.readString(); // actionTarget
  if (r.remaining !== 0) {
    throw new OpcmDecodeError(
      `Unexpected trailing bytes (${r.remaining}) in OPCM semantics payload`
    );
  }
  return { version, role, flags, imageName, title, textValue };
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
      case OP_CODE_SET_CONTENT: {
        const reader = new BinarySliceReader(bytes, view, payloadStart, recordEnd);
        const layerId = reader.readU32();
        const contentKind = reader.readU32();
        let content: DecodedOpcmContent;
        switch (contentKind) {
          case OP_CONTENT_NONE:
            content = { contentKind: OP_CONTENT_NONE };
            break;
          case OP_CONTENT_TEXT:
            content = { contentKind: OP_CONTENT_TEXT, text: reader.readText() };
            break;
          case OP_CONTENT_IMAGE: {
            const imageId = reader.readU32();
            const renderingMode = reader.readU32();
            const tint = reader.readColor();
            content = { contentKind: OP_CONTENT_IMAGE, imageId, renderingMode, tint };
            break;
          }
          case OP_CONTENT_PATH:
            content = { contentKind: OP_CONTENT_PATH, shape: reader.readShape() };
            break;
          case OP_CONTENT_VECTOR: {
            const shapeCount = reader.readU32();
            const maxShapes = Math.floor(reader.remaining / 16);
            if (shapeCount > maxShapes) {
              throw new OpcmDecodeError(`Invalid OP_CONTENT_VECTOR shape count ${shapeCount}`);
            }
            const shapes: DecodedOpcmShape[] = [];
            for (let s = 0; s < shapeCount; s++) {
              shapes.push(reader.readShape());
            }
            content = { contentKind: OP_CONTENT_VECTOR, shapes };
            break;
          }
          case OP_CONTENT_CANVAS: {
            const commandCount = reader.readU32();
            const maxCmds = Math.floor(reader.remaining / 4);
            if (commandCount > maxCmds) {
              throw new OpcmDecodeError(`Invalid OP_CONTENT_CANVAS command count ${commandCount}`);
            }
            for (let c = 0; c < commandCount; c++) {
              reader.skipCanvasCommand();
            }
            content = { contentKind: OP_CONTENT_CANVAS, commandCount };
            break;
          }
          default:
            throw new OpcmDecodeError(
              `Unsupported OP_CODE_SET_CONTENT kind ${contentKind} at offset ${pos}`
            );
        }
        if (recordEnd - reader.offset >= 4) {
          throw new OpcmDecodeError(
            `Unexpected trailing bytes inside OP_CODE_SET_CONTENT record at offset ${reader.offset}`
          );
        }
        records.push({
          opcode: OP_CODE_SET_CONTENT,
          flags,
          recordLength,
          layerId,
          content,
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

/**
 * Decodes an OPCM v2.1 binary frame AND materializes its full `SceneNode` tree.
 */
export function decodeComposeOpcmV21Frame(bytes: Uint8Array): DecodedComposeOpcmV21Frame {
  const decoded = decodeOpcmV21Commit(bytes);
  return {
    ...decoded,
    scene: opcmV21ToSceneTree(decoded),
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
  anchorPoint: OpcmVec2 | null;
  zPosition: number;
  transform: readonly number[] | null;
  backgroundColor: OpcmColor | null;
  opacity: number;
  cornerRadius: number;
  borderWidth: number;
  borderColor: OpcmColor | null;
  clipsToBounds: boolean;
  shadowColor: OpcmColor | null;
  shadowOpacity: number;
  shadowRadius: number;
  shadowOffset: OpcmVec2 | null;
  contentsGravity: number | null;
  semantics: DecodedOpcmSemantics | null;
  content: DecodedOpcmContent | null;
  hidden: boolean;
}

function opcmColorToCss(color: OpcmColor): string {
  const r = Math.max(0, Math.min(255, Math.round(color.r * 255)));
  const g = Math.max(0, Math.min(255, Math.round(color.g * 255)));
  const b = Math.max(0, Math.min(255, Math.round(color.b * 255)));
  const a = Math.max(0, Math.min(1, Number(color.a.toFixed(4))));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function opcmPathToSvgData(path: readonly DecodedOpcmPathElement[]): string {
  const parts: string[] = [];
  for (const el of path) {
    switch (el.verb) {
      case OP_PATH_MOVE:
        parts.push(`M ${el.points[0]![0]} ${el.points[0]![1]}`);
        break;
      case OP_PATH_LINE:
        parts.push(`L ${el.points[0]![0]} ${el.points[0]![1]}`);
        break;
      case OP_PATH_QUAD:
        parts.push(
          `Q ${el.points[0]![0]} ${el.points[0]![1]} ${el.points[1]![0]} ${el.points[1]![1]}`
        );
        break;
      case OP_PATH_CUBIC:
        parts.push(
          `C ${el.points[0]![0]} ${el.points[0]![1]} ${el.points[1]![0]} ${el.points[1]![1]} ${el.points[2]![0]} ${el.points[2]![1]}`
        );
        break;
      case OP_PATH_CLOSE:
        parts.push('Z');
        break;
    }
  }
  return parts.join(' ');
}

function opcmLineCapToCss(cap: number): StrokeLineCap {
  if (cap === 1) return 'round';
  if (cap === 2) return 'square';
  return 'butt';
}

function opcmLineJoinToCss(join: number): StrokeLineJoin {
  if (join === 1) return 'round';
  if (join === 2) return 'bevel';
  return 'miter';
}

function opcmShapeToVectorPathOp(shape: DecodedOpcmShape): VectorPathOp {
  const paint: PaintStyle = {};
  if (shape.fill.a > 0) {
    paint.fill = opcmColorToCss(shape.fill);
    paint.fillRule = shape.fillRule === OP_FILL_RULE_EVEN_ODD ? 'evenodd' : 'nonzero';
  }
  if (shape.stroke.a > 0 && shape.lineWidth > 0) {
    paint.stroke = opcmColorToCss(shape.stroke);
    paint.strokeWidth = shape.lineWidth;
    paint.strokeLineCap = opcmLineCapToCss(shape.lineCap);
    paint.strokeLineJoin = opcmLineJoinToCss(shape.lineJoin);
    paint.strokeMiterLimit = shape.miterLimit;
    if (shape.dashes.length > 0) {
      paint.strokeDashArray = [...shape.dashes];
      paint.strokeDashOffset = shape.dashPhase;
    }
  }
  return {
    type: 'path',
    d: opcmPathToSvgData(shape.path),
    fillRule: shape.fillRule === OP_FILL_RULE_EVEN_ODD ? 'evenodd' : 'nonzero',
    trimStart: shape.strokeStart,
    trimEnd: shape.strokeEnd,
    paint,
  };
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
 * Materializes a decoded OPCM v2.1 commit directly into an OpenPeach `SceneNode` tree,
 * preserving full text runs, images, vector paths, borders, cornerRadius, opacity,
 * clipsToBounds, shadows, and 2D/3D transforms.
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
          anchorPoint: null,
          zPosition: 0,
          transform: null,
          backgroundColor: null,
          opacity: 1,
          cornerRadius: 0,
          borderWidth: 0,
          borderColor: null,
          clipsToBounds: false,
          shadowColor: null,
          shadowOpacity: 0,
          shadowRadius: 0,
          shadowOffset: null,
          contentsGravity: null,
          semantics: null,
          content: null,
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
          } else if (field.fieldId === OP_FIELD_ANCHOR_POINT && field.payload.valueType === OP_VT_VEC2) {
            layer.anchorPoint = field.payload.value;
          } else if (field.fieldId === OP_FIELD_Z_POSITION && field.payload.valueType === OP_VT_F64) {
            layer.zPosition = field.payload.value;
          } else if (field.fieldId === OP_FIELD_TRANSFORM && field.payload.valueType === OP_VT_TRANSFORM3D) {
            layer.transform = field.payload.value;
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
          } else if (
            field.fieldId === OP_FIELD_BORDER_WIDTH &&
            field.payload.valueType === OP_VT_F64
          ) {
            layer.borderWidth = field.payload.value;
          } else if (
            field.fieldId === OP_FIELD_BORDER_COLOR &&
            field.payload.valueType === OP_VT_COLOR
          ) {
            layer.borderColor = field.payload.value;
          } else if (
            field.fieldId === OP_FIELD_CLIPS_TO_BOUNDS &&
            field.payload.valueType === OP_VT_U32
          ) {
            layer.clipsToBounds = field.payload.value !== 0;
          } else if (
            field.fieldId === OP_FIELD_SHADOW_COLOR &&
            field.payload.valueType === OP_VT_COLOR
          ) {
            layer.shadowColor = field.payload.value;
          } else if (
            field.fieldId === OP_FIELD_SHADOW_OPACITY &&
            field.payload.valueType === OP_VT_F64
          ) {
            layer.shadowOpacity = field.payload.value;
          } else if (
            field.fieldId === OP_FIELD_SHADOW_RADIUS &&
            field.payload.valueType === OP_VT_F64
          ) {
            layer.shadowRadius = field.payload.value;
          } else if (
            field.fieldId === OP_FIELD_SHADOW_OFFSET &&
            field.payload.valueType === OP_VT_VEC2
          ) {
            layer.shadowOffset = field.payload.value;
          } else if (
            field.fieldId === OP_FIELD_CONTENTS_GRAVITY &&
            field.payload.valueType === OP_VT_U32
          ) {
            layer.contentsGravity = field.payload.value;
          } else if (
            field.fieldId === OP_FIELD_SEMANTICS &&
            field.payload.valueType === OP_VT_BYTES
          ) {
            layer.semantics = decodeOpcmSemanticsBytes(field.payload.value);
          } else if (field.fieldId === OP_FIELD_HIDDEN && field.payload.valueType === OP_VT_U32) {
            layer.hidden = field.payload.value !== 0;
          }
        }
        break;
      }
      case OP_CODE_SET_CONTENT: {
        const contentRec = rec as Extract<DecodedOpcmRecord, { opcode: typeof OP_CODE_SET_CONTENT }>;
        const layer = layers.get(contentRec.layerId);
        if (!layer) break;
        layer.content = contentRec.content;
        break;
      }
      default:
        break;
    }
  }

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
      const anchorX = layer.anchorPoint?.x ?? 0.5;
      const anchorY = layer.anchorPoint?.y ?? 0.5;
      const localX =
        layer.position != null ? layer.position.x - layer.bounds.width * anchorX : layer.bounds.x;
      const localY =
        layer.position != null ? layer.position.y - layer.bounds.height * anchorY : layer.bounds.y;
      const absX = parentAbsX + localX;
      const absY = parentAbsY + localY;
      const rect = {
        x: absX,
        y: absY,
        width: layer.bounds.width,
        height: layer.bounds.height,
      };
      const effectiveOpacity = layer.hidden ? 0 : layer.opacity;
      const style: NodeStyle = {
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
      if (layer.borderWidth > 0) {
        style.borderWidth = layer.borderWidth;
      }
      if (layer.borderColor) {
        style.borderColor = opcmColorToCss(layer.borderColor);
      }
      if (layer.clipsToBounds) {
        style.overflow = 'hidden';
      }
      if (layer.zPosition !== 0) {
        style.zIndex = layer.zPosition;
      }
      if (layer.hidden) {
        style.hidden = true;
      }
      if (layer.shadowColor) {
        const sc =
          layer.shadowOpacity > 0 && layer.shadowColor.a >= 0.999
            ? { ...layer.shadowColor, a: layer.shadowOpacity }
            : layer.shadowColor;
        style.shadowColor = opcmColorToCss(sc);
      }
      if (layer.shadowOpacity > 0) {
        style.shadowOpacity = layer.shadowOpacity;
      }
      if (layer.shadowRadius > 0) {
        style.shadowRadius = layer.shadowRadius;
      }
      if (layer.shadowOffset) {
        style.shadowOffsetX = layer.shadowOffset.x;
        style.shadowOffsetY = layer.shadowOffset.y;
      }

      let translateX = 0;
      let translateY = 0;
      let scaleX = 1;
      let scaleY = 1;
      let rotate = 0;
      if (layer.transform && layer.transform.length === 16) {
        const m = layer.transform;
        style.transform3d = [...m];
        translateX = m[12]!;
        translateY = m[13]!;
        scaleX = Math.hypot(m[0]!, m[1]!);
        scaleY = Math.hypot(m[4]!, m[5]!);
        rotate = (Math.atan2(m[1]!, m[0]!) * 180) / Math.PI;
        if (translateX !== 0) style.translateX = translateX;
        if (translateY !== 0) style.translateY = translateY;
        if (Math.abs(scaleX - 1) > 1e-6) style.scaleX = scaleX;
        if (Math.abs(scaleY - 1) > 1e-6) style.scaleY = scaleY;
        if (Math.abs(rotate) > 1e-6) style.rotate = rotate;
      }

      const node: SceneNode = {
        type: opcmKindToNodeType(layer.kind),
        testID: layer.kind === OP_KIND_ROOT ? 'opcm-root' : `opcm-layer-${layer.id}`,
        style,
        modelRect: rect,
        presentationRect: { ...rect },
        presentationTransform: {
          translateX,
          translateY,
          scale: Math.abs(scaleX - scaleY) < 1e-6 ? scaleX : 1,
          scaleX,
          scaleY,
          rotate,
          anchorX,
          anchorY,
          opacity: effectiveOpacity,
        },
        children: [],
      };

      // Materialize OP_CODE_SET_CONTENT payloads
      if (layer.content) {
        switch (layer.content.contentKind) {
          case OP_CONTENT_TEXT: {
            const t = layer.content.text;
            node.type = 'Text';
            node.text = t.runs.map((run) => run.text).join('');
            style.textAlign = textAlignCodeToCss(t.alignment);
            if (t.numberOfLines > 0) style.maxLines = t.numberOfLines;
            if (t.lineSpacing !== 0) style.lineSpacing = t.lineSpacing;
            if (t.minimumLineHeight > 0) style.lineHeight = t.minimumLineHeight;
            else if (t.maximumLineHeight > 0) style.lineHeight = t.maximumLineHeight;
            const firstRun = t.runs[0];
            if (firstRun) {
              style.fontSize = firstRun.fontSize;
              style.fontWeight = firstRun.fontWeight;
              if (firstRun.fontFamily) style.fontFamily = firstRun.fontFamily;
              style.color = opcmColorToCss(firstRun.color);
            }
            if (t.runs.length > 0) {
              style.textRuns = t.runs.map(
                (run): TextRunStyle => ({
                  text: run.text,
                  fontFamily: run.fontFamily || undefined,
                  fontSize: run.fontSize,
                  fontWeight: run.fontWeight,
                  color: opcmColorToCss(run.color),
                  letterSpacing: run.kern || undefined,
                  fontTraits: run.fontTraits || undefined,
                  underlineStyle: run.underlineStyle || undefined,
                  strikethroughStyle: run.strikethroughStyle || undefined,
                  baselineOffset: run.baselineOffset || undefined,
                })
              );
            }
            break;
          }
          case OP_CONTENT_IMAGE: {
            node.type = 'Image';
            node.imagePath = layer.semantics?.imageName ?? `image://${layer.content.imageId}`;
            node.contentMode = gravityToContentMode(
              layer.contentsGravity ?? OP_GRAVITY_RESIZE_ASPECT_FILL
            );
            style.contentMode = node.contentMode;
            if (layer.content.renderingMode === OP_IMAGE_RENDERING_TEMPLATE) {
              style.contentsTintColor = opcmColorToCss(layer.content.tint);
            }
            node.props = {
              ...(node.props ?? {}),
              imageId: layer.content.imageId,
              renderingMode: layer.content.renderingMode,
            };
            break;
          }
          case OP_CONTENT_PATH: {
            node.type = 'Shape';
            const op = opcmShapeToVectorPathOp(layer.content.shape);
            node.svgPath = typeof op.d === 'string' ? op.d : undefined;
            node.vectorDrawList = {
              viewBox: { x: 0, y: 0, width: layer.bounds.width, height: layer.bounds.height },
              ops: [op],
            };
            break;
          }
          case OP_CONTENT_VECTOR: {
            node.type = 'Shape';
            const ops: VectorDrawOp[] = layer.content.shapes.map(opcmShapeToVectorPathOp);
            const firstPath = ops[0];
            if (firstPath && firstPath.type === 'path' && typeof firstPath.d === 'string') {
              node.svgPath = firstPath.d;
            }
            node.vectorDrawList = {
              viewBox: { x: 0, y: 0, width: layer.bounds.width, height: layer.bounds.height },
              ops,
            };
            break;
          }
          default:
            break;
        }
      }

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
    const col = parseRgba(node.style?.backgroundColor) ?? parseRgba(node.style?.color);
    if (col && col[3] > 0) {
      const x0 = Math.max(0, Math.floor(node.modelRect.x));
      const y0 = Math.max(0, Math.floor(node.modelRect.y));
      const x1 = Math.min(width, Math.ceil(node.modelRect.x + node.modelRect.width));
      const y1 = Math.min(height, Math.ceil(node.modelRect.y + node.modelRect.height));
      const aNorm = (col[3] / 255) * (typeof node.style?.opacity === 'number' ? node.style.opacity : 1);
      const invA = 1 - aNorm;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * width + x) * 4;
          rgba[off] = Math.round(col[0] * aNorm + rgba[off]! * invA);
          rgba[off + 1] = Math.round(col[1] * aNorm + rgba[off + 1]! * invA);
          rgba[off + 2] = Math.round(col[2] * aNorm + rgba[off + 2]! * invA);
          rgba[off + 3] = Math.min(255, Math.round(col[3] * aNorm + rgba[off + 3]! * invA));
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
      if (options.images) {
        const entries =
          options.images instanceof Map
            ? Array.from(options.images.entries())
            : Object.entries(options.images).map(([k, v]) => [Number(k), v] as const);
        for (const [imageId, imgBytes] of entries) {
          if (Number.isFinite(imageId) && imgBytes && imgBytes.byteLength > 0) {
            try {
              session.registerImage(imageId >>> 0, imgBytes);
            } catch {
              // Non-decodable placeholder bytes should not crash the full frame render
            }
          }
        }
      }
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
