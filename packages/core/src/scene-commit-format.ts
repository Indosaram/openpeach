/**
 * TypeScript mirror of swift/OpenPeachSDK/Sources/OpenPeachCommit/include/op_commit.h, the commit
 * contract between the Swift SDK and the engine (plan: .omo/plans/architecture-switch.md, track T0).
 * The header is the source of truth for the wire layout; test/scene-commit-format.test.ts fails when
 * a constant here drifts from it. The codec below is the reference encoder/decoder the golden
 * fixtures in test/fixtures/scene-commit/ are produced with.
 */
import type { DevicePreset } from './device-presets';

export const OP_COMMIT = {
  MAGIC: 0x4d43504f,
  VERSION_MAJOR: 2,
  VERSION_MINOR: 1,
  LITTLE_ENDIAN: 1,
  ALIGNMENT: 4,
  HEADER_SIZE: 24,
  HEADER_OFFSET_MAGIC: 0,
  HEADER_OFFSET_VERSION_MAJOR: 4,
  HEADER_OFFSET_VERSION_MINOR: 6,
  HEADER_OFFSET_HEADER_SIZE: 8,
  HEADER_OFFSET_BYTE_LENGTH: 12,
  HEADER_OFFSET_OP_COUNT: 16,
  HEADER_OFFSET_SEQUENCE: 20,
  RECORD_HEADER_SIZE: 8,
  RECORD_OFFSET_OPCODE: 0,
  RECORD_OFFSET_FLAGS: 2,
  RECORD_OFFSET_LENGTH: 4,
  FIELD_HEADER_SIZE: 4,
} as const;

export const OP_CODE = {
  CREATE: 1,
  DESTROY: 2,
  INSERT: 3,
  REMOVE: 4,
  SET_LAYER: 5,
  SET_CONTENT: 6,
  ADD_ANIMATION: 7,
  REMOVE_ANIMATION: 8,
} as const;

export const OP_VT = {
  U32: 1,
  F64: 2,
  VEC2: 3,
  RECT: 4,
  COLOR: 5,
  TRANSFORM3D: 6,
  BYTES: 7,
} as const;
export type OpValueType = (typeof OP_VT)[keyof typeof OP_VT];

/** Encoded size of each fixed-size value type (BYTES is 4 + length + padding). */
export const OP_VT_SIZE = {
  U32: 4,
  F64: 8,
  VEC2: 16,
  RECT: 32,
  COLOR: 32,
  TRANSFORM3D: 128,
} as const;

export const OP_KIND = { LAYER: 1, TEXT: 2, IMAGE: 3, SHAPE: 4, ROOT: 5 } as const;

export const OP_FIELD = {
  BOUNDS: { id: 1, type: OP_VT.RECT },
  POSITION: { id: 2, type: OP_VT.VEC2 },
  ANCHOR_POINT: { id: 3, type: OP_VT.VEC2 },
  Z_POSITION: { id: 4, type: OP_VT.F64 },
  TRANSFORM: { id: 5, type: OP_VT.TRANSFORM3D },
  SUBLAYER_TRANSFORM: { id: 6, type: OP_VT.TRANSFORM3D },
  OPACITY: { id: 7, type: OP_VT.F64 },
  HIDDEN: { id: 8, type: OP_VT.U32 },
  BACKGROUND_COLOR: { id: 9, type: OP_VT.COLOR },
  CORNER_RADIUS: { id: 10, type: OP_VT.F64 },
  CORNER_CURVE: { id: 11, type: OP_VT.U32 },
  MASKED_CORNERS: { id: 12, type: OP_VT.U32 },
  BORDER_WIDTH: { id: 13, type: OP_VT.F64 },
  BORDER_COLOR: { id: 14, type: OP_VT.COLOR },
  MASKS_TO_BOUNDS: { id: 15, type: OP_VT.U32 },
  SHADOW_COLOR: { id: 16, type: OP_VT.COLOR },
  SHADOW_OPACITY: { id: 17, type: OP_VT.F64 },
  SHADOW_RADIUS: { id: 18, type: OP_VT.F64 },
  SHADOW_OFFSET: { id: 19, type: OP_VT.VEC2 },
  SHADOW_PATH: { id: 20, type: OP_VT.BYTES },
  MASK_LAYER: { id: 21, type: OP_VT.U32 },
  CONTENTS_RECT: { id: 22, type: OP_VT.RECT },
  CONTENTS_GRAVITY: { id: 23, type: OP_VT.U32 },
  CONTENTS_SCALE: { id: 24, type: OP_VT.F64 },
  IS_DOUBLE_SIDED: { id: 25, type: OP_VT.U32 },
  BACKDROP_BLUR_SIGMA: { id: 26, type: OP_VT.F64 },
  BACKDROP_TINT: { id: 27, type: OP_VT.COLOR },
  GLASS_SPECULAR_OPACITY: { id: 28, type: OP_VT.F64 },
  SYMBOL_RENDERING_MODE: { id: 29, type: OP_VT.U32 },
  FOREGROUND_PALETTE: { id: 30, type: OP_VT.BYTES },
  LINEAR_GRADIENT: { id: 31, type: OP_VT.BYTES },
  SEMANTICS: { id: 32, type: OP_VT.BYTES },
} as const satisfies Record<string, { id: number; type: OpValueType }>;
export type OpFieldName = keyof typeof OP_FIELD;

export const OP_SEMANTICS = {
  VERSION: 1,
} as const;

export const OP_ROLE = {
  NONE: 0,
  NAVIGATION_SPLIT_VIEW: 1,
  NAVIGATION_STACK: 2,
  NAVIGATION_VIEW: 3,
  NAVIGATION_BAR: 4,
  BACK_BUTTON: 5,
  LIST: 6,
  LIST_ROW: 7,
  NAVIGATION_LINK: 8,
  TOGGLE: 9,
  SWITCH: 10,
  BUTTON: 11,
  HSTACK: 12,
  VSTACK: 13,
  ZSTACK: 14,
  SCROLL_VIEW: 15,
  TEXT: 16,
  IMAGE: 17,
  TEXT_FIELD: 18,
  SLIDER: 19,
  STEPPER: 20,
  PICKER: 21,
  TAB_VIEW: 22,
  SECTION: 23,
  FORM: 24,
  MAX: 24,
} as const;
export type OpRole = (typeof OP_ROLE)[keyof typeof OP_ROLE];

export const OP_SEM_FLAG = {
  HAS_BOOL_VALUE: 1,
  HAS_NUMBER_VALUE: 2,
  HAS_TEXT_VALUE: 4,
  HAS_TITLE: 8,
  HAS_IMAGE_NAME: 16,
  HAS_SYSTEM_IMAGE: 32,
  HAS_ACTION_TARGET: 64,
  DISABLED: 128,
  ALL: 255,
} as const;

export const OP_ROLE_NAME: Readonly<Record<number, string>> = {
  [OP_ROLE.NONE]: 'View',
  [OP_ROLE.NAVIGATION_SPLIT_VIEW]: 'NavigationSplitView',
  [OP_ROLE.NAVIGATION_STACK]: 'NavigationStack',
  [OP_ROLE.NAVIGATION_VIEW]: 'NavigationView',
  [OP_ROLE.NAVIGATION_BAR]: 'NavigationBar',
  [OP_ROLE.BACK_BUTTON]: 'BackButton',
  [OP_ROLE.LIST]: 'List',
  [OP_ROLE.LIST_ROW]: 'ListRow',
  [OP_ROLE.NAVIGATION_LINK]: 'NavigationLink',
  [OP_ROLE.TOGGLE]: 'Toggle',
  [OP_ROLE.SWITCH]: 'Switch',
  [OP_ROLE.BUTTON]: 'Button',
  [OP_ROLE.HSTACK]: 'HStack',
  [OP_ROLE.VSTACK]: 'VStack',
  [OP_ROLE.ZSTACK]: 'ZStack',
  [OP_ROLE.SCROLL_VIEW]: 'ScrollView',
  [OP_ROLE.TEXT]: 'Text',
  [OP_ROLE.IMAGE]: 'Image',
  [OP_ROLE.TEXT_FIELD]: 'TextField',
  [OP_ROLE.SLIDER]: 'Slider',
  [OP_ROLE.STEPPER]: 'Stepper',
  [OP_ROLE.PICKER]: 'Picker',
  [OP_ROLE.TAB_VIEW]: 'TabView',
  [OP_ROLE.SECTION]: 'Section',
  [OP_ROLE.FORM]: 'Form',
};

export interface CommitMapAnnotation {
  title?: string;
  subtitle?: string;
  latitude: number;
  longitude: number;
}

export interface CommitMapRegion {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
}

export interface CommitSemantics {
  role: number;
  roleName: string;
  boolValue?: boolean;
  numberValue?: number;
  textValue?: string;
  title?: string;
  imageName?: string;
  systemImage?: string;
  actionTarget?: string;
  disabled?: boolean;
  /** Optional BiDi layout direction (`'ltr'` or `'rtl'`), backwards-compatible on wire. */
  layoutDirection?: 'ltr' | 'rtl';
  /** Optional BCP-47 locale tag (e.g. `'ar-SA'`, `'he-IL'`, `'ja-JP'`), backwards-compatible on wire. */
  locale?: string;
  /** Optional MapKit region payload emitted by `Map` / `MKMapView`. */
  mapRegion?: CommitMapRegion;
  /** Optional MapKit annotations emitted by `Map` / `MKMapView`. */
  mapAnnotations?: CommitMapAnnotation[];
  /** Optional 3D scene descriptor emitted by `SceneKit` / `RealityKit` / `Metal`. */
  scene3dDescriptor?: Record<string, unknown>;
}

export const OP_CORNER_CURVE = { CIRCULAR: 0, CONTINUOUS: 1 } as const;
export const OP_CORNER = { MIN_X_MIN_Y: 1, MAX_X_MIN_Y: 2, MIN_X_MAX_Y: 4, MAX_X_MAX_Y: 8 } as const;
export const OP_GRAVITY = {
  CENTER: 0,
  TOP: 1,
  BOTTOM: 2,
  LEFT: 3,
  RIGHT: 4,
  TOP_LEFT: 5,
  TOP_RIGHT: 6,
  BOTTOM_LEFT: 7,
  BOTTOM_RIGHT: 8,
  RESIZE: 9,
  RESIZE_ASPECT: 10,
  RESIZE_ASPECT_FILL: 11,
} as const;
export const OP_CONTENT = { NONE: 0, TEXT: 1, IMAGE: 2, PATH: 3, VECTOR: 4, CANVAS: 5 } as const;
export const OP_VCMD = {
  SAVE: 1,
  RESTORE: 2,
  TRANSFORM: 3,
  CLIP_PATH: 4,
  SET_OPACITY: 5,
  SET_BLEND_MODE: 6,
  FILL_PATH: 7,
  STROKE_PATH: 8,
  DRAW_TEXT: 9,
  DRAW_IMAGE: 10,
  SAVE_LAYER: 11,
  FILL_GRADIENT: 12,
} as const;
export const OP_GRADIENT = { LINEAR: 0, RADIAL: 1 } as const;
export const OP_CLIP_FLAG = { INVERSE: 1 } as const;
export const OP_IMAGE_RENDERING = {
  ORIGINAL: 0,
  TEMPLATE: 1,
  HIERARCHICAL: 2,
  PALETTE: 3,
  MULTICOLOR: 4,
} as const;
export const OP_PATH = { MOVE: 0, LINE: 1, QUAD: 2, CUBIC: 3, CLOSE: 4 } as const;
export const OP_FILL_RULE = { NONZERO: 0, EVEN_ODD: 1 } as const;
export const OP_LINE_CAP = { BUTT: 0, ROUND: 1, SQUARE: 2 } as const;
export const OP_LINE_JOIN = { MITER: 0, ROUND: 1, BEVEL: 2 } as const;
export const OP_TEXT_ALIGN = { LEFT: 0, CENTER: 1, RIGHT: 2, JUSTIFIED: 3, NATURAL: 4 } as const;
export const OP_LINE_BREAK = {
  WORD_WRAP: 0,
  CHAR_WRAP: 1,
  CLIP: 2,
  TRUNCATE_HEAD: 3,
  TRUNCATE_TAIL: 4,
  TRUNCATE_MIDDLE: 5,
} as const;
export const OP_FONT_TRAIT = { ITALIC: 1, MONOSPACED_DIGIT: 2 } as const;
export const OP_ANIM = { BASIC: 1, SPRING: 2, KEYFRAME: 3 } as const;
export const OP_ANIM_FLAG = {
  HAS_FROM: 1,
  HAS_TO: 2,
  HAS_BY: 4,
  HAS_KEY_TIMES: 8,
  AUTOREVERSES: 16,
  ADDITIVE: 32,
  CUMULATIVE: 64,
  REMOVED_ON_COMPLETION: 128,
} as const;
export const OP_FILL_MODE = { REMOVED: 0, FORWARDS: 1, BACKWARDS: 2, BOTH: 3 } as const;
export const OP_CALCULATION = { LINEAR: 0, DISCRETE: 1, PACED: 2, CUBIC: 3, CUBIC_PACED: 4 } as const;
export const OP_COMPONENT = {
  ALL: 255,
  X: 0,
  Y: 1,
  WIDTH: 2,
  HEIGHT: 3,
  ROTATION_X: 32,
  ROTATION_Y: 33,
  ROTATION_Z: 34,
  SCALE: 35,
  SCALE_X: 36,
  SCALE_Y: 37,
  SCALE_Z: 38,
  TRANSLATION_X: 39,
  TRANSLATION_Y: 40,
  TRANSLATION_Z: 41,
} as const;
export const OP_TOUCH_PHASE = { BEGAN: 0, MOVED: 1, STATIONARY: 2, ENDED: 3, CANCELLED: 4 } as const;
export const OP_KEY_PHASE = { DOWN: 0, UP: 1 } as const;
export const OP_IDIOM = { PHONE: 0, PAD: 1 } as const;
export const OP_STYLE = { LIGHT: 1, DARK: 2 } as const;
export const OP_ORIENTATION = {
  PORTRAIT: 1,
  PORTRAIT_UPSIDE_DOWN: 2,
  LANDSCAPE_RIGHT: 3,
  LANDSCAPE_LEFT: 4,
} as const;
export const OP_STATUS = { OK: 0, UNAVAILABLE: -1, INVALID: -2, NOT_FOUND: -3, BUFFER_TOO_SMALL: -4 } as const;
export const OP_TICK = { NEEDS_FRAME: 1, COMMITTED: 2 } as const;

export const OP_SCREEN_METRICS = {
  SIZE: 96,
  OFFSET_WIDTH: 0,
  OFFSET_HEIGHT: 8,
  OFFSET_SCALE: 16,
  OFFSET_NATIVE_SCALE: 24,
  OFFSET_DISPLAY_CORNER_RADIUS: 32,
  OFFSET_SAFE_AREA_TOP: 40,
  OFFSET_SAFE_AREA_LEFT: 48,
  OFFSET_SAFE_AREA_BOTTOM: 56,
  OFFSET_SAFE_AREA_RIGHT: 64,
  OFFSET_STATUS_BAR_HEIGHT: 72,
  OFFSET_MAXIMUM_FRAMES_PER_SECOND: 80,
  OFFSET_IDIOM: 84,
  OFFSET_USER_INTERFACE_STYLE: 88,
  OFFSET_ORIENTATION: 92,
} as const;
export const OP_TEXT_METRICS = {
  SIZE: 40,
  OFFSET_WIDTH: 0,
  OFFSET_HEIGHT: 8,
  OFFSET_FIRST_BASELINE: 16,
  OFFSET_LAST_BASELINE: 24,
  OFFSET_LINE_COUNT: 32,
  OFFSET_TRUNCATED: 36,
} as const;
export const OP_IMAGE_INFO = { SIZE: 24, OFFSET_WIDTH: 0, OFFSET_HEIGHT: 8, OFFSET_SCALE: 16 } as const;
export const OP_FRAME_CLOCK = {
  SIZE: 32,
  OFFSET_TIMESTAMP: 0,
  OFFSET_TARGET_TIMESTAMP: 8,
  OFFSET_DURATION: 16,
  OFFSET_FRAME_INDEX: 24,
} as const;

export const OP_HOST_MODULE = 'openpeach_host';

export type WasmValType = 'i32' | 'f64';
export interface WasmSignature {
  params: readonly WasmValType[];
  result: WasmValType | null;
}

/** Synchronous host imports (SDK -> engine) in module OP_HOST_MODULE. Pointers are wasm32 i32. */
export const OP_HOST_IMPORTS = {
  op_commit: { params: ['i32', 'i32'], result: 'i32' },
  op_screen_metrics: { params: ['i32'], result: 'i32' },
  op_text_measure: { params: ['i32', 'i32', 'f64', 'i32'], result: 'i32' },
  op_image_info: { params: ['i32', 'i32', 'i32'], result: 'i32' },
  op_font_register: { params: ['i32', 'i32', 'i32', 'i32'], result: 'i32' },
  op_clock_now: { params: [], result: 'f64' },
  op_frame_clock: { params: ['i32'], result: 'i32' },
  op_presentation_value: { params: ['i32', 'i32', 'i32', 'i32'], result: 'i32' },
} as const satisfies Record<string, WasmSignature>;
export type OpHostImportName = keyof typeof OP_HOST_IMPORTS;

/** Wasm exports (engine -> SDK) every SDK app links. */
export const OP_WASM_EXPORTS = {
  op_alloc: { params: ['i32'], result: 'i32' },
  op_free: { params: ['i32'], result: null },
  op_run_loop_tick: { params: [], result: 'i32' },
  op_dispatch_touch: { params: ['i32', 'f64', 'f64', 'f64', 'i32'], result: 'i32' },
  op_dispatch_key: { params: ['i32', 'i32', 'i32', 'f64'], result: 'i32' },
  op_insert_text: { params: ['i32', 'i32'], result: null },
  op_delete_backward: { params: [], result: null },
  op_screen_did_change: { params: [], result: null },
} as const satisfies Record<string, WasmSignature>;
export type OpWasmExportName = keyof typeof OP_WASM_EXPORTS;

// ---------------------------------------------------------------------------------------------
// Decoded model
// ---------------------------------------------------------------------------------------------

export type Vec2 = [number, number];
export type Rect4 = [number, number, number, number];
export type Rgba = [number, number, number, number];

export type CommitValue =
  | { type: typeof OP_VT.U32; value: number }
  | { type: typeof OP_VT.F64; value: number }
  | { type: typeof OP_VT.VEC2; value: Vec2 }
  | { type: typeof OP_VT.RECT; value: Rect4 }
  | { type: typeof OP_VT.COLOR; value: Rgba }
  | { type: typeof OP_VT.TRANSFORM3D; value: number[] }
  | { type: typeof OP_VT.BYTES; value: Uint8Array };

export interface LayerFieldValue {
  field: number;
  value: CommitValue;
}

export interface PathElement {
  verb: number;
  points: Vec2[];
}

export interface CommitShape {
  path: PathElement[];
  fill: Rgba;
  stroke: Rgba;
  lineWidth: number;
  fillRule: number;
  lineCap: number;
  lineJoin: number;
  miterLimit: number;
  strokeStart: number;
  strokeEnd: number;
  dashPhase: number;
  dashes: number[];
}

export interface CommitTextRun {
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontTraits: number;
  color: Rgba;
  kern: number;
  underlineStyle: number;
  strikethroughStyle: number;
  baselineOffset: number;
}

export interface CommitText {
  alignment: number;
  lineBreakMode: number;
  numberOfLines: number;
  lineSpacing: number;
  minimumLineHeight: number;
  maximumLineHeight: number;
  lineHeightMultiple: number;
  runs: CommitTextRun[];
}

export type AffineMatrix6 = [number, number, number, number, number, number];

export interface CommitGradientStop {
  location: number;
  color: Rgba;
}

export type CommitVectorCommand =
  | { op: typeof OP_VCMD.SAVE }
  | { op: typeof OP_VCMD.RESTORE }
  | { op: typeof OP_VCMD.TRANSFORM; matrix: AffineMatrix6 }
  | { op: typeof OP_VCMD.CLIP_PATH; fillRule: number; clipFlags: number; path: PathElement[] }
  | { op: typeof OP_VCMD.SET_OPACITY; opacity: number }
  | { op: typeof OP_VCMD.SET_BLEND_MODE; blendMode: number }
  | { op: typeof OP_VCMD.FILL_PATH; fill: Rgba; fillRule: number; path: PathElement[] }
  | {
      op: typeof OP_VCMD.STROKE_PATH;
      stroke: Rgba;
      lineWidth: number;
      lineCap: number;
      lineJoin: number;
      miterLimit: number;
      dashPhase: number;
      dashes: number[];
      path: PathElement[];
    }
  | { op: typeof OP_VCMD.DRAW_TEXT; rect: Rect4; text: CommitText }
  | { op: typeof OP_VCMD.DRAW_IMAGE; imageId: number; renderingMode: number; tint: Rgba; rect: Rect4 }
  | { op: typeof OP_VCMD.SAVE_LAYER; opacity: number; blendMode: number }
  | {
      op: typeof OP_VCMD.FILL_GRADIENT;
      gradientKind: number;
      /** LINEAR: x0, y0, x1, y1. RADIAL: cx, cy, start radius, end radius. */
      geometry: Quad;
      fillRule: number;
      stops: CommitGradientStop[];
      path: PathElement[];
    };

export type CommitContent =
  | { kind: typeof OP_CONTENT.NONE }
  | { kind: typeof OP_CONTENT.TEXT; text: CommitText }
  | { kind: typeof OP_CONTENT.IMAGE; imageId: number; renderingMode: number; tint: Rgba }
  | { kind: typeof OP_CONTENT.PATH; shape: CommitShape }
  | { kind: typeof OP_CONTENT.VECTOR; shapes: CommitShape[] }
  | { kind: typeof OP_CONTENT.CANVAS; commands: CommitVectorCommand[] };

export type Quad = [number, number, number, number];

export interface CommitKeyframes {
  values: CommitValue[];
  keyTimes?: number[];
  timings: Quad[];
}

export interface CommitAnimation {
  op: 'addAnimation';
  id: number;
  key: string;
  field: number;
  component: number;
  kind: number;
  /** Behaviour bits only (AUTOREVERSES, ADDITIVE, CUMULATIVE, REMOVED_ON_COMPLETION); HAS_* bits follow from the values present. */
  flags: number;
  fillMode: number;
  calculationMode: number;
  beginTime: number;
  duration: number;
  speed: number;
  timeOffset: number;
  repeatCount: number;
  repeatDuration: number;
  timing: Quad;
  spring: Quad;
  from?: CommitValue;
  to?: CommitValue;
  by?: CommitValue;
  keyframes?: CommitKeyframes;
}

export type CommitOp =
  | { op: 'create'; id: number; kind: number }
  | { op: 'destroy'; id: number }
  | { op: 'insert'; parent: number; id: number; index: number }
  | { op: 'remove'; id: number }
  | { op: 'setLayer'; id: number; fields: LayerFieldValue[] }
  | { op: 'setContent'; id: number; content: CommitContent }
  | CommitAnimation
  | { op: 'removeAnimation'; id: number; key: string };

export interface Commit {
  sequence: number;
  ops: CommitOp[];
}

const FIELD_TYPE_BY_ID: ReadonlyMap<number, OpValueType> = new Map(
  Object.values(OP_FIELD).map((field) => [field.id, field.type])
);
const HAS_VALUE_FLAGS = OP_ANIM_FLAG.HAS_FROM | OP_ANIM_FLAG.HAS_TO | OP_ANIM_FLAG.HAS_BY | OP_ANIM_FLAG.HAS_KEY_TIMES;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export class CommitFormatError extends Error {
  constructor(message: string, readonly offset: number) {
    super(`${message} (byte ${offset})`);
    this.name = 'CommitFormatError';
  }
}

// ---------------------------------------------------------------------------------------------
// Encoder
// ---------------------------------------------------------------------------------------------

class ByteWriter {
  private bytes = new Uint8Array(256);
  private view = new DataView(this.bytes.buffer);
  length = 0;

  private reserve(size: number): number {
    const at = this.length;
    const needed = at + size;
    if (needed > this.bytes.length) {
      const grown = new Uint8Array(Math.max(needed, this.bytes.length * 2));
      grown.set(this.bytes.subarray(0, this.length));
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    this.length = needed;
    return at;
  }

  // reserve() may replace the buffer, so it runs before this.view/this.bytes are read.
  u8(value: number): void {
    const at = this.reserve(1);
    this.view.setUint8(at, value);
  }
  u16(value: number): void {
    const at = this.reserve(2);
    this.view.setUint16(at, value, true);
  }
  u32(value: number): void {
    const at = this.reserve(4);
    this.view.setUint32(at, value, true);
  }
  f64(value: number): void {
    const at = this.reserve(8);
    this.view.setFloat64(at, value, true);
  }
  raw(data: Uint8Array): void {
    const at = this.reserve(data.length);
    this.bytes.set(data, at);
  }
  pad(): void {
    while (this.length % OP_COMMIT.ALIGNMENT !== 0) this.u8(0);
  }
  patchU32(at: number, value: number): void {
    this.view.setUint32(at, value, true);
  }
  finish(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }
}

function writeString(w: ByteWriter, value: string): void {
  const utf8 = textEncoder.encode(value);
  w.u32(utf8.length);
  w.raw(utf8);
  w.pad();
}

const VALUE_COMPONENT_COUNT: Record<number, number> = {
  [OP_VT.VEC2]: 2,
  [OP_VT.RECT]: 4,
  [OP_VT.COLOR]: 4,
  [OP_VT.TRANSFORM3D]: 16,
};

function writeValue(w: ByteWriter, value: CommitValue): void {
  switch (value.type) {
    case OP_VT.U32:
      w.u32(value.value);
      return;
    case OP_VT.F64:
      w.f64(value.value);
      return;
    case OP_VT.VEC2:
    case OP_VT.RECT:
    case OP_VT.COLOR:
    case OP_VT.TRANSFORM3D: {
      const expected = VALUE_COMPONENT_COUNT[value.type]!;
      if (value.value.length !== expected) {
        throw new CommitFormatError(`value type ${value.type} needs ${expected} components`, w.length);
      }
      for (const component of value.value) w.f64(component);
      return;
    }
    case OP_VT.BYTES:
      w.u32(value.value.length);
      w.raw(value.value);
      w.pad();
      return;
  }
}

function writeTyped(w: ByteWriter, value: CommitValue): void {
  w.u32(value.type);
  writeValue(w, value);
}

function writeQuad(w: ByteWriter, quad: readonly number[]): void {
  for (const component of quad) w.f64(component);
}

function writePath(w: ByteWriter, path: readonly PathElement[]): void {
  w.u32(path.length);
  for (const element of path) {
    w.u32(element.verb);
    if (element.points.length !== pathPointCount(element.verb)) {
      throw new CommitFormatError(`path verb ${element.verb} has ${element.points.length} points`, w.length);
    }
    for (const [x, y] of element.points) {
      w.f64(x);
      w.f64(y);
    }
  }
}

function writeShape(w: ByteWriter, shape: CommitShape): void {
  writePath(w, shape.path);
  writeQuad(w, shape.fill);
  writeQuad(w, shape.stroke);
  w.f64(shape.lineWidth);
  w.u32(shape.fillRule);
  w.u32(shape.lineCap);
  w.u32(shape.lineJoin);
  w.f64(shape.miterLimit);
  w.f64(shape.strokeStart);
  w.f64(shape.strokeEnd);
  w.f64(shape.dashPhase);
  w.u32(shape.dashes.length);
  for (const dash of shape.dashes) w.f64(dash);
}

function writeText(w: ByteWriter, text: CommitText): void {
  w.u32(text.alignment);
  w.u32(text.lineBreakMode);
  w.u32(text.numberOfLines);
  w.u32(text.runs.length);
  w.f64(text.lineSpacing);
  w.f64(text.minimumLineHeight);
  w.f64(text.maximumLineHeight);
  w.f64(text.lineHeightMultiple);
  for (const run of text.runs) {
    writeString(w, run.text);
    writeString(w, run.fontFamily);
    w.f64(run.fontSize);
    w.f64(run.fontWeight);
    w.u32(run.fontTraits);
    writeQuad(w, run.color);
    w.f64(run.kern);
    w.u32(run.underlineStyle);
    w.u32(run.strikethroughStyle);
    w.f64(run.baselineOffset);
  }
}

function writeVectorCommand(w: ByteWriter, cmd: CommitVectorCommand): void {
  w.u32(cmd.op);
  switch (cmd.op) {
    case OP_VCMD.SAVE:
    case OP_VCMD.RESTORE:
      break;
    case OP_VCMD.TRANSFORM:
      for (let i = 0; i < 6; i++) w.f64(cmd.matrix[i]!);
      break;
    case OP_VCMD.CLIP_PATH:
      w.u32(cmd.fillRule);
      w.u32(cmd.clipFlags);
      writePath(w, cmd.path);
      break;
    case OP_VCMD.SET_OPACITY:
      w.f64(cmd.opacity);
      break;
    case OP_VCMD.SET_BLEND_MODE:
      w.u32(cmd.blendMode);
      break;
    case OP_VCMD.FILL_PATH:
      writeQuad(w, cmd.fill);
      w.u32(cmd.fillRule);
      writePath(w, cmd.path);
      break;
    case OP_VCMD.STROKE_PATH:
      writeQuad(w, cmd.stroke);
      w.f64(cmd.lineWidth);
      w.u32(cmd.lineCap);
      w.u32(cmd.lineJoin);
      w.f64(cmd.miterLimit);
      w.f64(cmd.dashPhase);
      w.u32(cmd.dashes.length);
      for (const d of cmd.dashes) w.f64(d);
      writePath(w, cmd.path);
      break;
    case OP_VCMD.DRAW_TEXT:
      writeQuad(w, cmd.rect);
      writeText(w, cmd.text);
      break;
    case OP_VCMD.DRAW_IMAGE:
      w.u32(cmd.imageId);
      w.u32(cmd.renderingMode);
      writeQuad(w, cmd.tint);
      writeQuad(w, cmd.rect);
      break;
    case OP_VCMD.SAVE_LAYER:
      w.f64(cmd.opacity);
      w.u32(cmd.blendMode);
      break;
    case OP_VCMD.FILL_GRADIENT:
      w.u32(cmd.gradientKind);
      writeQuad(w, cmd.geometry);
      w.u32(cmd.fillRule);
      w.u32(cmd.stops.length);
      for (const stop of cmd.stops) {
        w.f64(stop.location);
        writeQuad(w, stop.color);
      }
      writePath(w, cmd.path);
      break;
  }
}

function writeOpPayload(w: ByteWriter, op: CommitOp): number {
  switch (op.op) {
    case 'create':
      w.u32(op.id);
      w.u32(op.kind);
      return OP_CODE.CREATE;
    case 'destroy':
      w.u32(op.id);
      return OP_CODE.DESTROY;
    case 'insert':
      w.u32(op.parent);
      w.u32(op.id);
      w.u32(op.index);
      return OP_CODE.INSERT;
    case 'remove':
      w.u32(op.id);
      return OP_CODE.REMOVE;
    case 'setLayer':
      w.u32(op.id);
      w.u32(op.fields.length);
      for (const { field, value } of op.fields) {
        const declared = FIELD_TYPE_BY_ID.get(field);
        if (declared !== undefined && declared !== value.type) {
          throw new CommitFormatError(`field ${field} carries value type ${declared}, got ${value.type}`, w.length);
        }
        w.u16(field);
        w.u8(value.type);
        w.u8(0);
        writeValue(w, value);
      }
      return OP_CODE.SET_LAYER;
    case 'setContent': {
      w.u32(op.id);
      const content = op.content;
      w.u32(content.kind);
      switch (content.kind) {
        case OP_CONTENT.NONE:
          break;
        case OP_CONTENT.TEXT:
          writeText(w, content.text);
          break;
        case OP_CONTENT.IMAGE:
          w.u32(content.imageId);
          w.u32(content.renderingMode);
          writeQuad(w, content.tint);
          break;
        case OP_CONTENT.PATH:
          writeShape(w, content.shape);
          break;
        case OP_CONTENT.VECTOR:
          w.u32(content.shapes.length);
          for (const shape of content.shapes) writeShape(w, shape);
          break;
        case OP_CONTENT.CANVAS:
          w.u32(content.commands.length);
          for (const cmd of content.commands) writeVectorCommand(w, cmd);
          break;
      }
      return OP_CODE.SET_CONTENT;
    }
    case 'addAnimation': {
      if ((op.flags & HAS_VALUE_FLAGS) !== 0) {
        throw new CommitFormatError('animation flags must not carry HAS_* bits', w.length);
      }
      const keyframes = op.keyframes;
      if ((op.kind === OP_ANIM.KEYFRAME) !== (keyframes !== undefined)) {
        throw new CommitFormatError('keyframes are required for, and only for, OP_ANIM_KEYFRAME', w.length);
      }
      let flags = op.flags;
      if (op.from) flags |= OP_ANIM_FLAG.HAS_FROM;
      if (op.to) flags |= OP_ANIM_FLAG.HAS_TO;
      if (op.by) flags |= OP_ANIM_FLAG.HAS_BY;
      if (keyframes?.keyTimes) flags |= OP_ANIM_FLAG.HAS_KEY_TIMES;
      w.u32(op.id);
      writeString(w, op.key);
      w.u16(op.field);
      w.u8(op.component);
      w.u8(op.kind);
      w.u32(flags);
      w.u32(op.fillMode);
      w.u32(op.calculationMode);
      w.f64(op.beginTime);
      w.f64(op.duration);
      w.f64(op.speed);
      w.f64(op.timeOffset);
      w.f64(op.repeatCount);
      w.f64(op.repeatDuration);
      writeQuad(w, op.timing);
      writeQuad(w, op.spring);
      if (keyframes) {
        w.u32(keyframes.values.length);
        for (const value of keyframes.values) writeTyped(w, value);
        if (keyframes.keyTimes) {
          if (keyframes.keyTimes.length !== keyframes.values.length) {
            throw new CommitFormatError('keyTimes must match the keyframe count', w.length);
          }
          for (const time of keyframes.keyTimes) w.f64(time);
        }
        w.u32(keyframes.timings.length);
        for (const timing of keyframes.timings) writeQuad(w, timing);
      } else {
        if (op.from) writeTyped(w, op.from);
        if (op.to) writeTyped(w, op.to);
        if (op.by) writeTyped(w, op.by);
      }
      return OP_CODE.ADD_ANIMATION;
    }
    case 'removeAnimation':
      w.u32(op.id);
      writeString(w, op.key);
      return OP_CODE.REMOVE_ANIMATION;
  }
}

export function encodeCommit(commit: Commit): Uint8Array {
  const w = new ByteWriter();
  w.u32(OP_COMMIT.MAGIC);
  w.u16(OP_COMMIT.VERSION_MAJOR);
  w.u16(OP_COMMIT.VERSION_MINOR);
  w.u32(OP_COMMIT.HEADER_SIZE);
  w.u32(0);
  w.u32(commit.ops.length);
  w.u32(commit.sequence);
  for (const op of commit.ops) {
    const start = w.length;
    w.u32(0);
    w.u32(0);
    const opcode = writeOpPayload(w, op);
    w.pad();
    w.patchU32(start, opcode);
    w.patchU32(start + OP_COMMIT.RECORD_OFFSET_LENGTH, w.length - start);
  }
  w.patchU32(OP_COMMIT.HEADER_OFFSET_BYTE_LENGTH, w.length);
  return w.finish();
}

/** The `text` encoding on its own: the op_text_measure input and the TEXT content payload. */
export function encodeCommitText(text: CommitText): Uint8Array {
  const w = new ByteWriter();
  writeText(w, text);
  return w.finish();
}

export function encodeCommitPath(path: readonly PathElement[]): Uint8Array {
  const w = new ByteWriter();
  writePath(w, path);
  return w.finish();
}

// ---------------------------------------------------------------------------------------------
// Decoder
// ---------------------------------------------------------------------------------------------

class ByteReader {
  private readonly view: DataView;
  constructor(readonly bytes: Uint8Array, public offset: number, readonly end: number) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private take(size: number): number {
    const at = this.offset;
    if (at + size > this.end) throw new CommitFormatError(`truncated: need ${size} bytes`, at);
    this.offset = at + size;
    return at;
  }
  u8(): number {
    return this.view.getUint8(this.take(1));
  }
  u16(): number {
    return this.view.getUint16(this.take(2), true);
  }
  u32(): number {
    return this.view.getUint32(this.take(4), true);
  }
  f64(): number {
    return this.view.getFloat64(this.take(8), true);
  }
  raw(length: number): Uint8Array {
    const at = this.take(length);
    return this.bytes.slice(at, at + length);
  }
  pad(): void {
    const misalignment = this.offset % OP_COMMIT.ALIGNMENT;
    if (misalignment !== 0) this.take(OP_COMMIT.ALIGNMENT - misalignment);
  }
}

function readString(r: ByteReader): string {
  const length = r.u32();
  const value = textDecoder.decode(r.raw(length));
  r.pad();
  return value;
}

function readComponents(r: ByteReader, count: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(r.f64());
  return out;
}

function readQuad(r: ByteReader): Quad {
  return [r.f64(), r.f64(), r.f64(), r.f64()];
}

function readValue(r: ByteReader, type: number): CommitValue {
  switch (type) {
    case OP_VT.U32:
      return { type, value: r.u32() };
    case OP_VT.F64:
      return { type, value: r.f64() };
    case OP_VT.VEC2:
      return { type, value: [r.f64(), r.f64()] };
    case OP_VT.RECT:
      return { type, value: readQuad(r) };
    case OP_VT.COLOR:
      return { type, value: readQuad(r) };
    case OP_VT.TRANSFORM3D:
      return { type, value: readComponents(r, 16) };
    case OP_VT.BYTES: {
      const value = r.raw(r.u32());
      r.pad();
      return { type, value };
    }
    default:
      throw new CommitFormatError(`unknown value type ${type}`, r.offset);
  }
}

function pathPointCount(verb: number): number {
  switch (verb) {
    case OP_PATH.MOVE:
    case OP_PATH.LINE:
      return 1;
    case OP_PATH.QUAD:
      return 2;
    case OP_PATH.CUBIC:
      return 3;
    case OP_PATH.CLOSE:
      return 0;
    default:
      throw new CommitFormatError(`unknown path verb ${verb}`, 0);
  }
}

function readPath(r: ByteReader): PathElement[] {
  const count = r.u32();
  const path: PathElement[] = [];
  for (let i = 0; i < count; i++) {
    const verb = r.u32();
    const points: Vec2[] = [];
    for (let p = pathPointCount(verb); p > 0; p--) points.push([r.f64(), r.f64()]);
    path.push({ verb, points });
  }
  return path;
}

function readShape(r: ByteReader): CommitShape {
  const path = readPath(r);
  const fill = readQuad(r);
  const stroke = readQuad(r);
  const lineWidth = r.f64();
  const fillRule = r.u32();
  const lineCap = r.u32();
  const lineJoin = r.u32();
  const miterLimit = r.f64();
  const strokeStart = r.f64();
  const strokeEnd = r.f64();
  const dashPhase = r.f64();
  const dashes = readComponents(r, r.u32());
  return { path, fill, stroke, lineWidth, fillRule, lineCap, lineJoin, miterLimit, strokeStart, strokeEnd, dashPhase, dashes };
}

function readText(r: ByteReader): CommitText {
  const alignment = r.u32();
  const lineBreakMode = r.u32();
  const numberOfLines = r.u32();
  const runCount = r.u32();
  const lineSpacing = r.f64();
  const minimumLineHeight = r.f64();
  const maximumLineHeight = r.f64();
  const lineHeightMultiple = r.f64();
  const runs: CommitTextRun[] = [];
  for (let i = 0; i < runCount; i++) {
    runs.push({
      text: readString(r),
      fontFamily: readString(r),
      fontSize: r.f64(),
      fontWeight: r.f64(),
      fontTraits: r.u32(),
      color: readQuad(r),
      kern: r.f64(),
      underlineStyle: r.u32(),
      strikethroughStyle: r.u32(),
      baselineOffset: r.f64(),
    });
  }
  return { alignment, lineBreakMode, numberOfLines, lineSpacing, minimumLineHeight, maximumLineHeight, lineHeightMultiple, runs };
}

function readVectorCommand(r: ByteReader): CommitVectorCommand {
  const op = r.u32();
  switch (op) {
    case OP_VCMD.SAVE:
      return { op };
    case OP_VCMD.RESTORE:
      return { op };
    case OP_VCMD.TRANSFORM:
      return { op, matrix: [r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64()] };
    case OP_VCMD.CLIP_PATH: {
      const fillRule = r.u32();
      const clipFlags = r.u32();
      const path = readPath(r);
      return { op, fillRule, clipFlags, path };
    }
    case OP_VCMD.SET_OPACITY:
      return { op, opacity: r.f64() };
    case OP_VCMD.SET_BLEND_MODE:
      return { op, blendMode: r.u32() };
    case OP_VCMD.FILL_PATH: {
      const fill = readQuad(r);
      const fillRule = r.u32();
      const path = readPath(r);
      return { op, fill, fillRule, path };
    }
    case OP_VCMD.STROKE_PATH: {
      const stroke = readQuad(r);
      const lineWidth = r.f64();
      const lineCap = r.u32();
      const lineJoin = r.u32();
      const miterLimit = r.f64();
      const dashPhase = r.f64();
      const dashes = readComponents(r, r.u32());
      const path = readPath(r);
      return { op, stroke, lineWidth, lineCap, lineJoin, miterLimit, dashPhase, dashes, path };
    }
    case OP_VCMD.DRAW_TEXT: {
      const rect = readQuad(r);
      const text = readText(r);
      return { op, rect, text };
    }
    case OP_VCMD.DRAW_IMAGE: {
      const imageId = r.u32();
      const renderingMode = r.u32();
      const tint = readQuad(r);
      const rect = readQuad(r);
      return { op, imageId, renderingMode, tint, rect };
    }
    case OP_VCMD.SAVE_LAYER: {
      const opacity = r.f64();
      const blendMode = r.u32();
      return { op, opacity, blendMode };
    }
    case OP_VCMD.FILL_GRADIENT: {
      const gradientKind = r.u32();
      const geometry = readQuad(r);
      const fillRule = r.u32();
      const stops: CommitGradientStop[] = [];
      for (let count = r.u32(); count > 0; count--) stops.push({ location: r.f64(), color: readQuad(r) });
      const path = readPath(r);
      return { op, gradientKind, geometry, fillRule, stops, path };
    }
    default:
      throw new CommitFormatError(`unknown vector command op ${op}`, r.offset);
  }
}

function readContent(r: ByteReader): CommitContent {
  const kind = r.u32();
  switch (kind) {
    case OP_CONTENT.NONE:
      return { kind };
    case OP_CONTENT.TEXT:
      return { kind, text: readText(r) };
    case OP_CONTENT.IMAGE:
      return { kind, imageId: r.u32(), renderingMode: r.u32(), tint: readQuad(r) };
    case OP_CONTENT.PATH:
      return { kind, shape: readShape(r) };
    case OP_CONTENT.VECTOR: {
      const shapes: CommitShape[] = [];
      for (let count = r.u32(); count > 0; count--) shapes.push(readShape(r));
      return { kind, shapes };
    }
    case OP_CONTENT.CANVAS: {
      const commands: CommitVectorCommand[] = [];
      for (let count = r.u32(); count > 0; count--) commands.push(readVectorCommand(r));
      return { kind, commands };
    }
    default:
      throw new CommitFormatError(`unknown content kind ${kind}`, r.offset);
  }
}

function readAnimation(r: ByteReader): CommitAnimation {
  const id = r.u32();
  const key = readString(r);
  const field = r.u16();
  const component = r.u8();
  const kind = r.u8();
  const rawFlags = r.u32();
  const animation: CommitAnimation = {
    op: 'addAnimation',
    id,
    key,
    field,
    component,
    kind,
    flags: rawFlags & ~HAS_VALUE_FLAGS,
    fillMode: r.u32(),
    calculationMode: r.u32(),
    beginTime: r.f64(),
    duration: r.f64(),
    speed: r.f64(),
    timeOffset: r.f64(),
    repeatCount: r.f64(),
    repeatDuration: r.f64(),
    timing: readQuad(r),
    spring: readQuad(r),
  };
  const readTyped = () => readValue(r, r.u32());
  if (kind === OP_ANIM.KEYFRAME) {
    const count = r.u32();
    const values: CommitValue[] = [];
    for (let i = 0; i < count; i++) values.push(readTyped());
    const keyframes: CommitKeyframes = { values, timings: [] };
    if (rawFlags & OP_ANIM_FLAG.HAS_KEY_TIMES) keyframes.keyTimes = readComponents(r, count);
    for (let timings = r.u32(); timings > 0; timings--) keyframes.timings.push(readQuad(r));
    animation.keyframes = keyframes;
  } else {
    if (rawFlags & OP_ANIM_FLAG.HAS_FROM) animation.from = readTyped();
    if (rawFlags & OP_ANIM_FLAG.HAS_TO) animation.to = readTyped();
    if (rawFlags & OP_ANIM_FLAG.HAS_BY) animation.by = readTyped();
  }
  return animation;
}

function fixedValueSize(type: number): number | null {
  switch (type) {
    case OP_VT.U32:
      return OP_VT_SIZE.U32;
    case OP_VT.F64:
      return OP_VT_SIZE.F64;
    case OP_VT.VEC2:
      return OP_VT_SIZE.VEC2;
    case OP_VT.RECT:
      return OP_VT_SIZE.RECT;
    case OP_VT.COLOR:
      return OP_VT_SIZE.COLOR;
    case OP_VT.TRANSFORM3D:
      return OP_VT_SIZE.TRANSFORM3D;
    default:
      return null;
  }
}

function readSetLayer(r: ByteReader, minorVersion: number): CommitOp {
  const id = r.u32();
  const count = r.u32();
  const fields: LayerFieldValue[] = [];
  for (let i = 0; i < count; i++) {
    const at = r.offset;
    const field = r.u16();
    const type = r.u8();
    if (r.u8() !== 0) throw new CommitFormatError('non-zero field reserved byte', at + 3);
    const declared = FIELD_TYPE_BY_ID.get(field);
    if (declared === undefined) {
      // A newer minor version's field: skip it by its value type.
      const size = fixedValueSize(type);
      if (size !== null) r.raw(size);
      else readValue(r, type);
      continue;
    }
    if (declared !== type) throw new CommitFormatError(`field ${field} has value type ${type}, expected ${declared}`, at);
    const value = readValue(r, type);
    if (field === OP_FIELD.SEMANTICS.id && value.type === OP_VT.BYTES) {
      // Validate semantics payload version, role, flags, and framing loudly on decode.
      decodeSemantics(value.value);
    }
    fields.push({ field, value });
  }
  return { op: 'setLayer', id, fields };
}

export function decodeCommit(bytes: Uint8Array): Commit {
  const header = new ByteReader(bytes, 0, bytes.length);
  if (header.u32() !== OP_COMMIT.MAGIC) throw new CommitFormatError('bad magic', 0);
  const major = header.u16();
  const minor = header.u16();
  if (major !== OP_COMMIT.VERSION_MAJOR) {
    throw new CommitFormatError(
      `unsupported commit format version ${major}.${minor} (expected ${OP_COMMIT.VERSION_MAJOR}.x)`,
      4
    );
  }
  const headerSize = header.u32();
  const byteLength = header.u32();
  const opCount = header.u32();
  const sequence = header.u32();
  if (headerSize < OP_COMMIT.HEADER_SIZE || headerSize % OP_COMMIT.ALIGNMENT !== 0) {
    throw new CommitFormatError(`bad header size ${headerSize}`, 8);
  }
  if (byteLength !== bytes.length) throw new CommitFormatError(`byte_length ${byteLength} != ${bytes.length}`, 12);

  const ops: CommitOp[] = [];
  let offset = headerSize;
  for (let i = 0; i < opCount; i++) {
    const record = new ByteReader(bytes, offset, bytes.length);
    const opcode = record.u16();
    record.u16();
    const length = record.u32();
    if (length < OP_COMMIT.RECORD_HEADER_SIZE || length % OP_COMMIT.ALIGNMENT !== 0 || offset + length > bytes.length) {
      throw new CommitFormatError(`bad record length ${length}`, offset);
    }
    const r = new ByteReader(bytes, offset + OP_COMMIT.RECORD_HEADER_SIZE, offset + length);
    let op: CommitOp | null;
    switch (opcode) {
      case OP_CODE.CREATE:
        op = { op: 'create', id: r.u32(), kind: r.u32() };
        break;
      case OP_CODE.DESTROY:
        op = { op: 'destroy', id: r.u32() };
        break;
      case OP_CODE.INSERT:
        op = { op: 'insert', parent: r.u32(), id: r.u32(), index: r.u32() };
        break;
      case OP_CODE.REMOVE:
        op = { op: 'remove', id: r.u32() };
        break;
      case OP_CODE.SET_LAYER:
        op = readSetLayer(r, minor);
        break;
      case OP_CODE.SET_CONTENT:
        op = { op: 'setContent', id: r.u32(), content: readContent(r) };
        break;
      case OP_CODE.ADD_ANIMATION:
        op = readAnimation(r);
        break;
      case OP_CODE.REMOVE_ANIMATION:
        op = { op: 'removeAnimation', id: r.u32(), key: readString(r) };
        break;
      default:
        op = null;
    }
    if (op) {
      r.pad();
      if (r.offset !== offset + length) throw new CommitFormatError(`record ${i} has trailing bytes`, r.offset);
      ops.push(op);
    }
    offset += length;
  }
  if (offset !== bytes.length) throw new CommitFormatError('trailing bytes after the last record', offset);
  return { sequence, ops };
}

export function decodeCommitText(bytes: Uint8Array): CommitText {
  const r = new ByteReader(bytes, 0, bytes.length);
  const text = readText(r);
  if (r.offset !== bytes.length) throw new CommitFormatError('trailing bytes after text', r.offset);
  return text;
}

export function decodeCommitPath(bytes: Uint8Array): PathElement[] {
  const r = new ByteReader(bytes, 0, bytes.length);
  const path = readPath(r);
  if (r.offset !== bytes.length) throw new CommitFormatError('trailing bytes after path', r.offset);
  return path;
}

/** Encodes a foreground color palette for OP_FIELD.FOREGROUND_PALETTE (u32 count + count x COLOR). */
export function encodeColorPalette(colors: readonly Rgba[]): Uint8Array {
  const w = new ByteWriter();
  w.u32(colors.length);
  for (const color of colors) {
    if (color.length !== 4) {
      throw new CommitFormatError(`palette color needs 4 components, got ${color.length}`, w.length);
    }
    writeQuad(w, color);
  }
  return w.finish();
}

/** Decodes an OP_FIELD.FOREGROUND_PALETTE bytes payload back into RGBA colors. */
export function decodeColorPalette(bytes: Uint8Array): Rgba[] {
  const r = new ByteReader(bytes, 0, bytes.length);
  const count = r.u32();
  const colors: Rgba[] = [];
  for (let i = 0; i < count; i++) {
    colors.push(readQuad(r));
  }
  if (r.offset !== bytes.length) throw new CommitFormatError('trailing bytes after foreground palette', r.offset);
  return colors;
}

export interface CommitLinearGradient {
  start: [number, number];
  end: [number, number];
  colors: Rgba[];
  stops: number[];
}

/** Encodes a linear gradient payload for OP_FIELD.LINEAR_GRADIENT. */
export function encodeLinearGradient(grad: CommitLinearGradient): Uint8Array {
  const w = new ByteWriter();
  w.f64(grad.start[0]);
  w.f64(grad.start[1]);
  w.f64(grad.end[0]);
  w.f64(grad.end[1]);
  w.u32(grad.colors.length);
  for (let i = 0; i < grad.colors.length; i++) {
    w.f64(grad.stops[i] ?? (grad.colors.length > 1 ? i / (grad.colors.length - 1) : 0));
    writeQuad(w, grad.colors[i]!);
  }
  return w.finish();
}

/** Decodes an OP_FIELD.LINEAR_GRADIENT bytes payload. */
export function decodeLinearGradient(bytes: Uint8Array): CommitLinearGradient {
  const r = new ByteReader(bytes, 0, bytes.length);
  const x0 = r.f64();
  const y0 = r.f64();
  const x1 = r.f64();
  const y1 = r.f64();
  const count = r.u32();
  const colors: Rgba[] = [];
  const stops: number[] = [];
  for (let i = 0; i < count; i++) {
    stops.push(r.f64());
    colors.push(readQuad(r));
  }
  if (r.offset !== bytes.length) throw new CommitFormatError('trailing bytes after linear gradient', r.offset);
  return { start: [x0, y0], end: [x1, y1], colors, stops };
}

const SEMANTICS_META_SEP = '\x1f';

function encodeSemanticsActionTarget(
  actionTarget: string | undefined,
  layoutDirection: 'ltr' | 'rtl' | undefined,
  locale: string | undefined
): string | undefined {
  if (layoutDirection === undefined && locale === undefined) {
    return actionTarget;
  }
  const metaParts: string[] = [];
  if (layoutDirection !== undefined) metaParts.push(`dir=${layoutDirection}`);
  if (locale !== undefined && locale.length > 0) metaParts.push(`loc=${locale}`);
  if (metaParts.length === 0) return actionTarget;
  return `${actionTarget ?? ''}${SEMANTICS_META_SEP}${metaParts.join(';')}`;
}

function decodeSemanticsActionTarget(raw: string): {
  actionTarget?: string;
  layoutDirection?: 'ltr' | 'rtl';
  locale?: string;
} {
  const sepIdx = raw.indexOf(SEMANTICS_META_SEP);
  if (sepIdx === -1) {
    return { actionTarget: raw };
  }
  const base = raw.slice(0, sepIdx);
  const meta = raw.slice(sepIdx + 1);
  let layoutDirection: 'ltr' | 'rtl' | undefined;
  let locale: string | undefined;
  for (const part of meta.split(';')) {
    if (part === 'dir=rtl') layoutDirection = 'rtl';
    else if (part === 'dir=ltr') layoutDirection = 'ltr';
    else if (part.startsWith('loc=') && part.length > 4) locale = part.slice(4);
  }
  return {
    ...(base.length > 0 ? { actionTarget: base } : {}),
    ...(layoutDirection !== undefined ? { layoutDirection } : {}),
    ...(locale !== undefined ? { locale } : {}),
  };
}

/** Encodes a versioned OP_FIELD.SEMANTICS bytes payload. */
export function encodeSemantics(sem: Omit<CommitSemantics, 'roleName'> & { roleName?: string }): Uint8Array {
  if (!Number.isInteger(sem.role) || sem.role < 0 || sem.role > OP_ROLE.MAX) {
    throw new CommitFormatError(`unknown semantics role ${sem.role}`, 0);
  }
  let textValue = sem.textValue;
  let baseActionTarget = sem.actionTarget;
  if (sem.mapRegion !== undefined && baseActionTarget === undefined) {
    baseActionTarget = 'openpeach:map';
    if (textValue === undefined) {
      textValue = JSON.stringify({
        latitude: sem.mapRegion.latitude,
        longitude: sem.mapRegion.longitude,
        latitudeDelta: sem.mapRegion.latitudeDelta,
        longitudeDelta: sem.mapRegion.longitudeDelta,
        ...(sem.mapAnnotations && sem.mapAnnotations.length > 0 ? { annotations: sem.mapAnnotations } : {}),
      });
    }
  } else if (sem.scene3dDescriptor !== undefined && baseActionTarget === undefined) {
    baseActionTarget = 'openpeach:scene3d';
    if (textValue === undefined) {
      textValue = JSON.stringify(sem.scene3dDescriptor);
    }
  }
  const wireActionTarget = encodeSemanticsActionTarget(baseActionTarget, sem.layoutDirection, sem.locale);

  const w = new ByteWriter();
  w.u32(OP_SEMANTICS.VERSION);
  w.u32(sem.role);
  let flags = 0;
  if (sem.boolValue !== undefined) flags |= OP_SEM_FLAG.HAS_BOOL_VALUE;
  if (sem.numberValue !== undefined) flags |= OP_SEM_FLAG.HAS_NUMBER_VALUE;
  if (textValue !== undefined) flags |= OP_SEM_FLAG.HAS_TEXT_VALUE;
  if (sem.title !== undefined) flags |= OP_SEM_FLAG.HAS_TITLE;
  if (sem.imageName !== undefined) flags |= OP_SEM_FLAG.HAS_IMAGE_NAME;
  if (sem.systemImage !== undefined) flags |= OP_SEM_FLAG.HAS_SYSTEM_IMAGE;
  if (wireActionTarget !== undefined) flags |= OP_SEM_FLAG.HAS_ACTION_TARGET;
  if (sem.disabled === true) flags |= OP_SEM_FLAG.DISABLED;
  w.u32(flags);
  if (sem.boolValue !== undefined) w.u32(sem.boolValue ? 1 : 0);
  if (sem.numberValue !== undefined) w.f64(sem.numberValue);
  if (textValue !== undefined) writeString(w, textValue);
  if (sem.title !== undefined) writeString(w, sem.title);
  if (sem.imageName !== undefined) writeString(w, sem.imageName);
  if (sem.systemImage !== undefined) writeString(w, sem.systemImage);
  if (wireActionTarget !== undefined) writeString(w, wireActionTarget);
  return w.finish();
}

/** Decodes an OP_FIELD.SEMANTICS bytes payload; fails loudly on version/role/flag/framing mismatch. */
export function decodeSemantics(bytes: Uint8Array): CommitSemantics {
  const r = new ByteReader(bytes, 0, bytes.length);
  const version = r.u32();
  if (version !== OP_SEMANTICS.VERSION) {
    throw new CommitFormatError(
      `unsupported semantics payload version ${version} (expected ${OP_SEMANTICS.VERSION})`,
      0
    );
  }
  const role = r.u32();
  if (role > OP_ROLE.MAX) {
    throw new CommitFormatError(`unknown semantics role ${role}`, 4);
  }
  const flags = r.u32();
  if ((flags & ~OP_SEM_FLAG.ALL) !== 0) {
    throw new CommitFormatError(`unknown semantics flags 0x${flags.toString(16)}`, 8);
  }
  const result: CommitSemantics = {
    role,
    roleName: OP_ROLE_NAME[role] ?? 'View',
  };
  if (flags & OP_SEM_FLAG.HAS_BOOL_VALUE) {
    const rawBool = r.u32();
    if (rawBool !== 0 && rawBool !== 1) {
      throw new CommitFormatError(`invalid semantics bool_value ${rawBool}`, r.offset - 4);
    }
    result.boolValue = rawBool === 1;
  }
  if (flags & OP_SEM_FLAG.HAS_NUMBER_VALUE) {
    result.numberValue = r.f64();
  }
  if (flags & OP_SEM_FLAG.HAS_TEXT_VALUE) {
    result.textValue = readString(r);
  }
  if (flags & OP_SEM_FLAG.HAS_TITLE) {
    result.title = readString(r);
  }
  if (flags & OP_SEM_FLAG.HAS_IMAGE_NAME) {
    result.imageName = readString(r);
  }
  if (flags & OP_SEM_FLAG.HAS_SYSTEM_IMAGE) {
    result.systemImage = readString(r);
  }
  if (flags & OP_SEM_FLAG.HAS_ACTION_TARGET) {
    const parsedTarget = decodeSemanticsActionTarget(readString(r));
    if (parsedTarget.actionTarget !== undefined) result.actionTarget = parsedTarget.actionTarget;
    if (parsedTarget.layoutDirection !== undefined) result.layoutDirection = parsedTarget.layoutDirection;
    if (parsedTarget.locale !== undefined) result.locale = parsedTarget.locale;
  }
  if (flags & OP_SEM_FLAG.DISABLED) {
    result.disabled = true;
  }
  if (r.offset !== bytes.length) {
    throw new CommitFormatError('trailing bytes after semantics payload', r.offset);
  }
  if (result.actionTarget === 'openpeach:map' && typeof result.textValue === 'string') {
    try {
      const parsed = JSON.parse(result.textValue) as Record<string, unknown>;
      if (
        typeof parsed.latitude === 'number' &&
        typeof parsed.longitude === 'number' &&
        typeof parsed.latitudeDelta === 'number' &&
        typeof parsed.longitudeDelta === 'number'
      ) {
        result.mapRegion = {
          latitude: parsed.latitude,
          longitude: parsed.longitude,
          latitudeDelta: parsed.latitudeDelta,
          longitudeDelta: parsed.longitudeDelta,
        };
      }
      if (Array.isArray(parsed.annotations)) {
        const annots: CommitMapAnnotation[] = [];
        for (const item of parsed.annotations) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).latitude === 'number' &&
            typeof (item as Record<string, unknown>).longitude === 'number'
          ) {
            const a = item as Record<string, unknown>;
            annots.push({
              ...(typeof a.title === 'string' ? { title: a.title } : {}),
              ...(typeof a.subtitle === 'string' ? { subtitle: a.subtitle } : {}),
              latitude: a.latitude as number,
              longitude: a.longitude as number,
            });
          }
        }
        if (annots.length > 0) result.mapAnnotations = annots;
      }
    } catch {
      // ignore malformed JSON
    }
  } else if (result.actionTarget === 'openpeach:scene3d' && typeof result.textValue === 'string') {
    try {
      const parsed = JSON.parse(result.textValue);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        result.scene3dDescriptor = parsed as Record<string, unknown>;
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Screen metrics (op_screen_metrics), fed only by the device presets
// ---------------------------------------------------------------------------------------------

export interface ScreenMetrics {
  width: number;
  height: number;
  scale: number;
  nativeScale: number;
  displayCornerRadius: number;
  safeAreaTop: number;
  safeAreaLeft: number;
  safeAreaBottom: number;
  safeAreaRight: number;
  statusBarHeight: number;
  maximumFramesPerSecond: number;
  idiom: number;
  userInterfaceStyle: number;
  orientation: number;
}

export type ScreenOrientation = 'portrait' | 'landscapeLeft' | 'landscapeRight';

export function screenMetricsFromDevicePreset(
  preset: DevicePreset,
  options: { orientation: ScreenOrientation; userInterfaceStyle: (typeof OP_STYLE)[keyof typeof OP_STYLE] }
): ScreenMetrics {
  const portrait = options.orientation === 'portrait';
  const insets = portrait ? preset.safeArea : preset.safeAreaLandscape;
  const mirrored = options.orientation === 'landscapeRight';
  const idiom = preset.formFactor === 'tablet' ? OP_IDIOM.PAD : OP_IDIOM.PHONE;
  return {
    width: portrait ? preset.width : preset.height,
    height: portrait ? preset.height : preset.width,
    scale: preset.scale,
    nativeScale: preset.physicalWidth / preset.width,
    displayCornerRadius: preset.cornerRadius,
    safeAreaTop: insets.top,
    safeAreaLeft: mirrored ? insets.right : insets.left,
    safeAreaBottom: insets.bottom,
    safeAreaRight: mirrored ? insets.left : insets.right,
    // iPhone hides the status bar in landscape; iPad keeps it.
    statusBarHeight: portrait || idiom === OP_IDIOM.PAD ? preset.statusBarHeight : 0,
    maximumFramesPerSecond: preset.fps,
    idiom,
    userInterfaceStyle: options.userInterfaceStyle,
    orientation: portrait
      ? OP_ORIENTATION.PORTRAIT
      : mirrored
        ? OP_ORIENTATION.LANDSCAPE_RIGHT
        : OP_ORIENTATION.LANDSCAPE_LEFT,
  };
}

/** Writes op_screen_metrics_t at `byteOffset` (e.g. into wasm memory). */
export function writeScreenMetrics(view: DataView, byteOffset: number, metrics: ScreenMetrics): void {
  const m = OP_SCREEN_METRICS;
  view.setFloat64(byteOffset + m.OFFSET_WIDTH, metrics.width, true);
  view.setFloat64(byteOffset + m.OFFSET_HEIGHT, metrics.height, true);
  view.setFloat64(byteOffset + m.OFFSET_SCALE, metrics.scale, true);
  view.setFloat64(byteOffset + m.OFFSET_NATIVE_SCALE, metrics.nativeScale, true);
  view.setFloat64(byteOffset + m.OFFSET_DISPLAY_CORNER_RADIUS, metrics.displayCornerRadius, true);
  view.setFloat64(byteOffset + m.OFFSET_SAFE_AREA_TOP, metrics.safeAreaTop, true);
  view.setFloat64(byteOffset + m.OFFSET_SAFE_AREA_LEFT, metrics.safeAreaLeft, true);
  view.setFloat64(byteOffset + m.OFFSET_SAFE_AREA_BOTTOM, metrics.safeAreaBottom, true);
  view.setFloat64(byteOffset + m.OFFSET_SAFE_AREA_RIGHT, metrics.safeAreaRight, true);
  view.setFloat64(byteOffset + m.OFFSET_STATUS_BAR_HEIGHT, metrics.statusBarHeight, true);
  view.setUint32(byteOffset + m.OFFSET_MAXIMUM_FRAMES_PER_SECOND, metrics.maximumFramesPerSecond, true);
  view.setUint32(byteOffset + m.OFFSET_IDIOM, metrics.idiom, true);
  view.setUint32(byteOffset + m.OFFSET_USER_INTERFACE_STYLE, metrics.userInterfaceStyle, true);
  view.setUint32(byteOffset + m.OFFSET_ORIENTATION, metrics.orientation, true);
}
