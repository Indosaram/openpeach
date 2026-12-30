/**
 * Commit applier: the engine side of the commit channel (plan: .omo/plans/architecture-switch.md,
 * track T1). It applies commit buffers written by the Swift SDK's `CATransaction.commit()` to a
 * layer store keyed by layer id, materializes that store as a `SceneNodeInput` tree (one CALayer =
 * one absolutely positioned node) for `computeLayout` and the Skia renderer, evaluates
 * `addAnimation` records with Core Animation's timing model to produce presentation values for
 * drawing and hit-testing (`op_presentation_value`), and maps them onto the frame loop's
 * `spring`/`timing` descriptors.
 *
 * Wire format: scene-commit-format.ts (mirror of op_commit.h). The per-frame hot ops (CREATE,
 * DESTROY, INSERT, REMOVE, SET_LAYER) are read straight from the buffer with the same validation the
 * reference decoder applies; the reference `decodeCommit` decodes every other record (contents and
 * animations), so there is one decoder of record for those payloads. scene-commit.test.ts checks
 * that both paths produce the same tree.
 */
import { resolveSfSymbolPath } from './sf-symbols.ts';
import {
  CommitFormatError,
  decodeColorPalette,
  decodeCommit,
  decodeLinearGradient,
  decodeSemantics,
  encodeColorPalette,
  encodeLinearGradient,
  encodeSemantics,
  OP_ANIM,
  OP_ANIM_FLAG,
  OP_CALCULATION,
  OP_CLIP_FLAG,
  OP_CODE,
  OP_COMMIT,
  OP_COMPONENT,
  OP_CONTENT,
  OP_CORNER_CURVE,
  OP_FIELD,
  OP_FILL_MODE,
  OP_FILL_RULE,
  OP_GRADIENT,
  OP_GRAVITY,
  OP_IMAGE_RENDERING,
  OP_KIND,
  OP_LINE_BREAK,
  OP_LINE_CAP,
  OP_LINE_JOIN,
  OP_PATH,
  OP_STATUS,
  OP_TEXT_ALIGN,
  OP_VCMD,
  OP_VT,
  OP_VT_SIZE,
  type Commit,
  type CommitAnimation,
  type CommitContent,
  type CommitLinearGradient,
  type CommitOp,
  type CommitSemantics,
  type CommitShape,
  type CommitText,
  type CommitValue,
  type CommitVectorCommand,
  type OpValueType,
  type PathElement,
  type Quad,
  type Rgba,
} from './scene-commit-format.ts';
import { runFont } from './swift-host-text.ts';
import type { SpringConfig } from './ffi.ts';
import { VECTOR_PATH_VERB } from './scene.ts';
import type {
  NodeStyle,
  Rect,
  SceneNodeInput,
  StrokeLineCap,
  StrokeLineJoin,
  TimingAnimationConfig,
  TimingEasing,
  VectorDrawOp,
  VectorLinearGradient,
  VectorPathOp,
  VectorRadialGradient,
} from './scene.ts';

// ---------------------------------------------------------------------------------------------
// Layer model storage: every fixed-size field lives at a fixed offset of one Float64Array per layer
// ---------------------------------------------------------------------------------------------

const COMPONENTS_BY_TYPE: Readonly<Record<number, number>> = {
  [OP_VT.U32]: 1,
  [OP_VT.F64]: 1,
  [OP_VT.VEC2]: 2,
  [OP_VT.RECT]: 4,
  [OP_VT.COLOR]: 4,
  [OP_VT.TRANSFORM3D]: 16,
};

const MAX_FIELD_ID = Math.max(...Object.values(OP_FIELD).map((f) => f.id));
/** Slot offset of each field id (-1: not stored in the slot array, i.e. BYTES or unknown). */
const FIELD_SLOT = new Int16Array(MAX_FIELD_ID + 1).fill(-1);
const FIELD_COUNT = new Uint8Array(MAX_FIELD_ID + 1);
const FIELD_TYPE = new Uint8Array(MAX_FIELD_ID + 1);
let slotCount = 0;
for (const { id, type } of Object.values(OP_FIELD)) {
  FIELD_TYPE[id] = type;
  const count = COMPONENTS_BY_TYPE[type];
  if (count === undefined) continue;
  FIELD_SLOT[id] = slotCount;
  FIELD_COUNT[id] = count;
  slotCount += count;
}
const SLOT_COUNT = slotCount;
const slot = (field: { id: number }): number => FIELD_SLOT[field.id]!;

const S_BOUNDS = slot(OP_FIELD.BOUNDS);
const S_POSITION = slot(OP_FIELD.POSITION);
const S_ANCHOR = slot(OP_FIELD.ANCHOR_POINT);
const S_Z = slot(OP_FIELD.Z_POSITION);
const S_TRANSFORM = slot(OP_FIELD.TRANSFORM);
const S_SUBLAYER_TRANSFORM = slot(OP_FIELD.SUBLAYER_TRANSFORM);
const S_OPACITY = slot(OP_FIELD.OPACITY);
const S_HIDDEN = slot(OP_FIELD.HIDDEN);
const S_BACKGROUND = slot(OP_FIELD.BACKGROUND_COLOR);
const S_CORNER_RADIUS = slot(OP_FIELD.CORNER_RADIUS);
const S_CORNER_CURVE = slot(OP_FIELD.CORNER_CURVE);
const S_MASKED_CORNERS = slot(OP_FIELD.MASKED_CORNERS);
const S_BORDER_WIDTH = slot(OP_FIELD.BORDER_WIDTH);
const S_BORDER_COLOR = slot(OP_FIELD.BORDER_COLOR);
const S_MASKS_TO_BOUNDS = slot(OP_FIELD.MASKS_TO_BOUNDS);
const S_SHADOW_COLOR = slot(OP_FIELD.SHADOW_COLOR);
const S_SHADOW_OPACITY = slot(OP_FIELD.SHADOW_OPACITY);
const S_SHADOW_RADIUS = slot(OP_FIELD.SHADOW_RADIUS);
const S_SHADOW_OFFSET = slot(OP_FIELD.SHADOW_OFFSET);
const S_MASK_LAYER = slot(OP_FIELD.MASK_LAYER);
const S_CONTENTS_RECT = slot(OP_FIELD.CONTENTS_RECT);
const S_CONTENTS_GRAVITY = slot(OP_FIELD.CONTENTS_GRAVITY);
const S_CONTENTS_SCALE = slot(OP_FIELD.CONTENTS_SCALE);
const S_DOUBLE_SIDED = slot(OP_FIELD.IS_DOUBLE_SIDED);
const S_BACKDROP_BLUR_SIGMA = slot(OP_FIELD.BACKDROP_BLUR_SIGMA);
const S_BACKDROP_TINT = slot(OP_FIELD.BACKDROP_TINT);
const S_GLASS_SPECULAR_OPACITY = slot(OP_FIELD.GLASS_SPECULAR_OPACITY);
const S_SYMBOL_RENDERING_MODE = slot(OP_FIELD.SYMBOL_RENDERING_MODE);

const IDENTITY_3D: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const ALL_CORNERS = 15;

/**
 * A freshly created CALayer. The SDK writes only dirty fields, so these must equal the SDK's
 * initial layer state. Defaults as documented in QuartzCore's CALayer.h: anchorPoint (0.5, 0.5),
 * opacity 1, borderColor and shadowColor opaque black, shadowOpacity 0, shadowRadius 3,
 * shadowOffset (0, -3), contentsRect [0 0 1 1], contentsGravity `resize`, contentsScale 1,
 * doubleSided true, masksToBounds false, zPosition 0, transforms identity, backgroundColor nil.
 * cornerCurve `.circular` and maskedCorners all four corners are the CALayer defaults documented
 * for iOS 13 and iOS 11.
 */
const LAYER_DEFAULTS = (() => {
  const d = new Float64Array(SLOT_COUNT);
  d.set([0.5, 0.5], S_ANCHOR);
  d.set(IDENTITY_3D, S_TRANSFORM);
  d.set(IDENTITY_3D, S_SUBLAYER_TRANSFORM);
  d[S_OPACITY] = 1;
  d[S_CORNER_CURVE] = OP_CORNER_CURVE.CIRCULAR;
  d[S_MASKED_CORNERS] = ALL_CORNERS;
  d.set([0, 0, 0, 1], S_BORDER_COLOR);
  d.set([0, 0, 0, 1], S_SHADOW_COLOR);
  d[S_SHADOW_RADIUS] = 3;
  d.set([0, -3], S_SHADOW_OFFSET);
  d.set([0, 0, 1, 1], S_CONTENTS_RECT);
  d[S_CONTENTS_GRAVITY] = OP_GRAVITY.RESIZE;
  d[S_CONTENTS_SCALE] = 1;
  d[S_DOUBLE_SIDED] = 1;
  return d;
})();

interface LayerState {
  readonly id: number;
  readonly kind: number;
  readonly model: Float64Array;
  shadowPath: PathElement[] | null;
  foregroundPalette: Rgba[] | null;
  linearGradient: CommitLinearGradient | null;
  semantics: CommitSemantics | null;
  content: CommitContent | null;
  parent: LayerState | null;
  /** Set while this layer is another layer's `mask` (a mask has no superlayer). */
  maskHost: LayerState | null;
  readonly children: LayerState[];
  /** Insertion-ordered; adding an existing key replaces that animation (CALayer.add(_:forKey:)). */
  readonly animations: Map<string, CommitAnimation>;
  /** Node object must be rebuilt (this layer or something below it changed). */
  dirty: boolean;
  /** Style/content must be recomputed (this layer's own state changed). */
  selfDirty: boolean;
  node: SceneNodeInput | null;
  /** Bounds origin of the parent the node was positioned against. */
  builtOriginX: number;
  builtOriginY: number;
}

export class CommitApplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommitApplyError';
  }
}

export interface ResolvedImage {
  imagePath?: string;
  imageBytes?: Uint8Array;
  imageBase64?: string;
  svgPath?: string;
  sfSymbol?: string;
}

export interface SceneCommitApplierOptions {
  /** Maps an image id handed out by `op_image_info` to its source. */
  resolveImage?: (imageId: number) => ResolvedImage | null | undefined;
}

export interface SceneInputOptions {
  /** Layer to materialize; default: the first created ROOT layer that has no superlayer. */
  rootId?: number;
  /**
   * Host clock seconds (`op_clock_now`). When given, active animations are evaluated at this time and
   * baked into the tree (presentation tree, no `spring`/`timing` descriptors). When omitted, the tree
   * carries model values plus the frame loop's `spring`/`timing` descriptor for animated layers.
   */
  time?: number;
}

// ---------------------------------------------------------------------------------------------
// Applier
// ---------------------------------------------------------------------------------------------

export class SceneCommitApplier {
  private readonly layers = new Map<number, LayerState>();
  private readonly animating = new Set<LayerState>();
  private readonly resolveImage: SceneCommitApplierOptions['resolveImage'];
  private lastSequence = 0;
  private lastBuildPresented: boolean | null = null;
  /** The node that holds several windows, kept while none of them changes. */
  private screen: SceneNodeInput | null = null;

  constructor(options: SceneCommitApplierOptions = {}) {
    this.resolveImage = options.resolveImage;
  }

  /** Sequence number of the last applied commit (0 before the first). */
  get sequence(): number {
    return this.lastSequence;
  }

  get layerCount(): number {
    return this.layers.size;
  }

  has(id: number): boolean {
    return this.layers.has(id);
  }

  /** Superlayer id, or null for a detached or root layer. */
  parentOf(id: number): number | null {
    return this.requireLayer(id).parent?.id ?? null;
  }

  /** Sublayer ids in order. */
  childrenOf(id: number): number[] {
    return this.requireLayer(id).children.map((child) => child.id);
  }

  /** Sublayer count without allocating a copy array (0 if missing). */
  childCountOf(id: number): number {
    return this.layers.get(id)?.children.length ?? 0;
  }

  /** Sublayer id at `index` without allocating an array. */
  childIdAt(parentId: number, index: number): number {
    return this.layers.get(parentId)!.children[index]!.id;
  }

  /** Presentation zPosition at `time` without allocating wrapper objects. */
  presentationZPosition(id: number, time: number): number {
    const layer = this.layers.get(id);
    if (!layer) return 0;
    const values = this.presentationValues(layer, time);
    return values[S_Z]!;
  }

  /**
   * Zero-allocation read of a layer's presentation hit-test geometry at `time`.
   * Returns `-1` if missing, hidden, or effectively transparent (`opacity <= 0.001`).
   * Otherwise writes `[bx, by, w, h, posX, posY, anchorX, anchorY, masksToBounds, m0, m1, m4, m5, m12, m13]`
   * into `out` and returns the layer's child count.
   */
  readHitTestLayer(id: number, time: number, out: Float64Array): number {
    const layer = this.layers.get(id);
    if (!layer) return -1;
    const v = this.presentationValues(layer, time);
    if (v[S_HIDDEN]! !== 0 || v[S_OPACITY]! <= 0.001) return -1;
    out[0] = v[S_BOUNDS]!;
    out[1] = v[S_BOUNDS + 1]!;
    out[2] = v[S_BOUNDS + 2]!;
    out[3] = v[S_BOUNDS + 3]!;
    out[4] = v[S_POSITION]!;
    out[5] = v[S_POSITION + 1]!;
    out[6] = v[S_ANCHOR]!;
    out[7] = v[S_ANCHOR + 1]!;
    out[8] = v[S_MASKS_TO_BOUNDS]!;
    out[9] = v[S_TRANSFORM]!;
    out[10] = v[S_TRANSFORM + 1]!;
    out[11] = v[S_TRANSFORM + 4]!;
    out[12] = v[S_TRANSFORM + 5]!;
    out[13] = v[S_TRANSFORM + 12]!;
    out[14] = v[S_TRANSFORM + 13]!;
    return layer.children.length;
  }

  /** Model value of a field (what Swift last committed, or the CALayer default). */
  modelValue(id: number, field: number): CommitValue | null {
    const layer = this.requireLayer(id);
    return fieldValue(layer, layer.model, field);
  }

  /** Keys of the layer's animations in insertion order. */
  animationKeys(id: number): string[] {
    return [...this.requireLayer(id).animations.keys()];
  }

  /**
   * Applies one encoded commit (the `op_commit` host import). Records apply in order; the
   * hot ops are read in place, contents and animations through the reference decoder.
   */
  applyBytes(bytes: Uint8Array): number {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = bytes.byteLength;
    if (length < OP_COMMIT.HEADER_SIZE) throw new CommitFormatError('truncated: need header', 0);
    if (view.getUint32(OP_COMMIT.HEADER_OFFSET_MAGIC, true) !== OP_COMMIT.MAGIC) {
      throw new CommitFormatError('bad magic', 0);
    }
    const major = view.getUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MAJOR, true);
    const minor = view.getUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MINOR, true);
    if (major !== OP_COMMIT.VERSION_MAJOR) {
      throw new CommitFormatError(
        `unsupported commit format version ${major}.${minor} (expected ${OP_COMMIT.VERSION_MAJOR}.x)`,
        4
      );
    }
    const headerSize = view.getUint32(OP_COMMIT.HEADER_OFFSET_HEADER_SIZE, true);
    if (headerSize < OP_COMMIT.HEADER_SIZE || headerSize % OP_COMMIT.ALIGNMENT !== 0) {
      throw new CommitFormatError(`bad header size ${headerSize}`, 8);
    }
    const byteLength = view.getUint32(OP_COMMIT.HEADER_OFFSET_BYTE_LENGTH, true);
    if (byteLength !== length) throw new CommitFormatError(`byte_length ${byteLength} != ${length}`, 12);
    const opCount = view.getUint32(OP_COMMIT.HEADER_OFFSET_OP_COUNT, true);
    const sequence = view.getUint32(OP_COMMIT.HEADER_OFFSET_SEQUENCE, true);

    let offset = headerSize;
    for (let i = 0; i < opCount; i++) {
      if (offset + OP_COMMIT.RECORD_HEADER_SIZE > length) {
        throw new CommitFormatError(`truncated: need ${OP_COMMIT.RECORD_HEADER_SIZE} bytes`, offset);
      }
      const opcode = view.getUint16(offset + OP_COMMIT.RECORD_OFFSET_OPCODE, true);
      const recordLength = view.getUint32(offset + OP_COMMIT.RECORD_OFFSET_LENGTH, true);
      if (
        recordLength < OP_COMMIT.RECORD_HEADER_SIZE ||
        recordLength % OP_COMMIT.ALIGNMENT !== 0 ||
        offset + recordLength > length
      ) {
        throw new CommitFormatError(`bad record length ${recordLength}`, offset);
      }
      const p = offset + OP_COMMIT.RECORD_HEADER_SIZE;
      const payload = recordLength - OP_COMMIT.RECORD_HEADER_SIZE;
      switch (opcode) {
        case OP_CODE.CREATE:
          expectPayload(payload, 8, i, p);
          this.create(view.getUint32(p, true), view.getUint32(p + 4, true));
          break;
        case OP_CODE.DESTROY:
          expectPayload(payload, 4, i, p);
          this.destroy(view.getUint32(p, true));
          break;
        case OP_CODE.INSERT:
          expectPayload(payload, 12, i, p);
          this.insert(view.getUint32(p, true), view.getUint32(p + 4, true), view.getUint32(p + 8, true));
          break;
        case OP_CODE.REMOVE:
          expectPayload(payload, 4, i, p);
          this.remove(view.getUint32(p, true));
          break;
        case OP_CODE.SET_LAYER:
          this.setLayerInPlace(bytes, view, p, offset + recordLength, i, minor);
          break;
        case OP_CODE.SET_CONTENT:
        case OP_CODE.ADD_ANIMATION:
        case OP_CODE.REMOVE_ANIMATION:
          this.applyOp(decodeRecord(bytes, offset, recordLength, sequence));
          break;
        default:
          // A newer minor version's opcode: skipped by its record length, as the reference decoder does.
          break;
      }
      offset += recordLength;
    }
    if (offset !== length) throw new CommitFormatError('trailing bytes after the last record', offset);
    this.lastSequence = sequence;
    return sequence;
  }

  /** Applies a decoded commit (reference path; same semantics as `applyBytes`). */
  applyCommit(commit: Commit): void {
    for (const op of commit.ops) this.applyOp(op);
    this.lastSequence = commit.sequence;
  }

  applyOp(op: CommitOp): void {
    switch (op.op) {
      case 'create':
        this.create(op.id, op.kind);
        return;
      case 'destroy':
        this.destroy(op.id);
        return;
      case 'insert':
        this.insert(op.parent, op.id, op.index);
        return;
      case 'remove':
        this.remove(op.id);
        return;
      case 'setLayer': {
        const layer = this.requireLayer(op.id);
        for (const { field, value } of op.fields) {
          if (value.type === OP_VT.BYTES) this.setBytesField(layer, field, value.value);
          else this.setSlots(layer, field, valueComponents(value));
        }
        return;
      }
      case 'setContent': {
        const layer = this.requireLayer(op.id);
        layer.content = op.content.kind === OP_CONTENT.NONE ? null : op.content;
        markSelf(layer);
        return;
      }
      case 'addAnimation': {
        const layer = this.requireLayer(op.id);
        // CALayer.add(_:forKey:) replaces an animation with the same key; it then runs last.
        layer.animations.delete(op.key);
        layer.animations.set(op.key, op);
        this.animating.add(layer);
        markSelf(layer);
        return;
      }
      case 'removeAnimation': {
        const layer = this.requireLayer(op.id);
        if (op.key === '') layer.animations.clear();
        else layer.animations.delete(op.key);
        if (layer.animations.size === 0) this.animating.delete(layer);
        markSelf(layer);
        return;
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Tree ops
  // -------------------------------------------------------------------------------------------

  private requireLayer(id: number): LayerState {
    const layer = this.layers.get(id);
    if (!layer) throw new CommitApplyError(`layer ${id} does not exist`);
    return layer;
  }

  private create(id: number, kind: number): void {
    if (this.layers.has(id)) throw new CommitApplyError(`layer ${id} already exists`);
    if (kind < OP_KIND.LAYER || kind > OP_KIND.ROOT) throw new CommitApplyError(`layer ${id} has unknown kind ${kind}`);
    this.layers.set(id, {
      id,
      kind,
      model: new Float64Array(LAYER_DEFAULTS),
      shadowPath: null,
      foregroundPalette: null,
      linearGradient: null,
      semantics: null,
      content: null,
      parent: null,
      maskHost: null,
      children: [],
      animations: new Map(),
      dirty: true,
      selfDirty: true,
      node: null,
      builtOriginX: 0,
      builtOriginY: 0,
    });
  }

  private destroy(id: number): void {
    const layer = this.requireLayer(id);
    this.detach(layer);
    for (const child of layer.children) {
      child.parent = null;
      markSelf(child);
    }
    layer.children.length = 0;
    const hostedMask = this.maskOf(layer);
    if (hostedMask) hostedMask.maskHost = null;
    if (layer.maskHost) {
      markSelf(layer.maskHost);
      layer.maskHost = null;
    }
    this.animating.delete(layer);
    this.layers.delete(id);
  }

  private detach(layer: LayerState): void {
    const parent = layer.parent;
    if (!parent) return;
    const index = parent.children.indexOf(layer);
    if (index >= 0) parent.children.splice(index, 1);
    layer.parent = null;
    markTree(parent);
  }

  private insert(parentId: number, id: number, index: number): void {
    const parent = this.requireLayer(parentId);
    const layer = this.requireLayer(id);
    if (
      layer.parent === parent &&
      layer.maskHost === null &&
      (parent.children[index] === layer ||
        (index >= parent.children.length &&
          parent.children.length > 0 &&
          parent.children[parent.children.length - 1] === layer))
    ) {
      return;
    }
    for (let p: LayerState | null = parent; p; p = p.parent ?? p.maskHost) {
      if (p === layer) throw new CommitApplyError(`inserting layer ${id} into ${parentId} would create a cycle`);
    }
    // A layer that becomes a sublayer stops being a mask (CALayer: a mask has no superlayer).
    this.releaseMask(layer);
    this.detach(layer);
    const children = parent.children;
    children.splice(Math.min(index, children.length), 0, layer);
    layer.parent = parent;
    markSelf(layer);
    markTree(parent);
  }

  private remove(id: number): void {
    this.detach(this.requireLayer(id));
  }

  private releaseMask(layer: LayerState): void {
    const host = layer.maskHost;
    if (!host) return;
    if (host.model[S_MASK_LAYER] === layer.id) host.model[S_MASK_LAYER] = 0;
    layer.maskHost = null;
    markSelf(host);
  }

  // -------------------------------------------------------------------------------------------
  // Fields
  // -------------------------------------------------------------------------------------------

  private setLayerInPlace(bytes: Uint8Array, view: DataView, p: number, end: number, record: number, minorVersion: number): void {
    if (p + 8 > end) throw new CommitFormatError('truncated: need 4 bytes', p);
    const layer = this.requireLayer(view.getUint32(p, true));
    const count = view.getUint32(p + 4, true);
    let at = p + 8;
    let changed = false;
    for (let i = 0; i < count; i++) {
      if (at + OP_COMMIT.FIELD_HEADER_SIZE > end) throw new CommitFormatError('truncated: need field header', at);
      const field = view.getUint16(at, true);
      const type = view.getUint8(at + 2);
      if (view.getUint8(at + 3) !== 0) throw new CommitFormatError('non-zero field reserved byte', at + 3);
      const v = at + OP_COMMIT.FIELD_HEADER_SIZE;
      const declared = field <= MAX_FIELD_ID ? FIELD_TYPE[field]! : 0;
      if (declared === 0) {
        // A newer minor version's field: skip it by its value type.
        at = v + encodedValueSize(view, type, v, end);
        continue;
      }
      if (declared !== type) throw new CommitFormatError(`field ${field} has value type ${type}, expected ${declared}`, at);
      if (type === OP_VT.BYTES) {
        const size = encodedValueSize(view, type, v, end);
        const byteLength = view.getUint32(v, true);
        this.setBytesField(layer, field, bytes.subarray(v + 4, v + 4 + byteLength));
        at = v + size;
        continue;
      }
      const components = FIELD_COUNT[field]!;
      const size = type === OP_VT.U32 ? OP_VT_SIZE.U32 : components * 8;
      if (v + size > end) throw new CommitFormatError(`truncated: need ${size} bytes`, v);
      const base = FIELD_SLOT[field]!;
      const model = layer.model;
      if (type === OP_VT.U32) {
        const value = view.getUint32(v, true);
        if (model[base] !== value) {
          this.beforeSlotChange(layer, field, model[base]!, value);
          model[base] = value;
          changed = true;
        }
      } else {
        for (let c = 0; c < components; c++) {
          const value = view.getFloat64(v + c * 8, true);
          if (!Object.is(model[base + c], value)) {
            model[base + c] = value;
            changed = true;
          }
        }
      }
      at = v + size;
    }
    if (at !== end) throw new CommitFormatError(`record ${record} has trailing bytes`, at);
    if (changed) markSelf(layer);
  }

  /** Reference path for one fixed-size field. */
  private setSlots(layer: LayerState, field: number, components: readonly number[]): void {
    const base = field <= MAX_FIELD_ID ? FIELD_SLOT[field]! : -1;
    if (base < 0) return;
    const model = layer.model;
    let changed = false;
    for (let c = 0; c < components.length; c++) {
      const value = components[c]!;
      if (Object.is(model[base + c], value)) continue;
      if (field === OP_FIELD.MASK_LAYER.id) this.beforeSlotChange(layer, field, model[base]!, value);
      model[base + c] = value;
      changed = true;
    }
    if (changed) markSelf(layer);
  }

  private setBytesField(layer: LayerState, field: number, value: Uint8Array): void {
    if (field === OP_FIELD.SHADOW_PATH.id) {
      layer.shadowPath = value.length === 0 ? null : decodePathBytes(value);
      markSelf(layer);
    } else if (field === OP_FIELD.FOREGROUND_PALETTE.id) {
      layer.foregroundPalette = value.length === 0 ? null : decodeColorPalette(value);
      markSelf(layer);
    } else if (field === OP_FIELD.LINEAR_GRADIENT.id) {
      layer.linearGradient = value.length === 0 ? null : decodeLinearGradient(value);
      markSelf(layer);
    } else if (field === OP_FIELD.SEMANTICS.id) {
      layer.semantics = value.length === 0 ? null : decodeSemantics(value);
      markSelf(layer);
    }
  }

  /** Bookkeeping for U32 fields whose value refers to another layer. */
  private beforeSlotChange(layer: LayerState, field: number, previous: number, next: number): void {
    if (field !== OP_FIELD.MASK_LAYER.id) return;
    if (previous !== 0) {
      const old = this.layers.get(previous);
      if (old && old.maskHost === layer) old.maskHost = null;
    }
    if (next !== 0) {
      const mask = this.requireLayer(next);
      if (mask === layer) throw new CommitApplyError(`layer ${layer.id} cannot be its own mask`);
      // A mask has no superlayer and belongs to one host (CALayer.mask).
      this.detach(mask);
      if (mask.maskHost && mask.maskHost !== layer) this.releaseMask(mask);
      mask.maskHost = layer;
      markSelf(mask);
    }
  }

  private maskOf(layer: LayerState, values: Float64Array = layer.model): LayerState | null {
    const id = values[S_MASK_LAYER]!;
    if (id === 0) return null;
    const mask = this.layers.get(id);
    return mask && mask.maskHost === layer ? mask : null;
  }

  // -------------------------------------------------------------------------------------------
  // Presentation (CAMediaTiming evaluation)
  // -------------------------------------------------------------------------------------------

  /**
   * Field values as the render server shows them at `time`: the model with every active animation
   * applied in insertion order. Finished animations that are removed on completion are dropped.
   */
  private presentationValues(layer: LayerState, time: number): Float64Array {
    if (layer.animations.size === 0) return layer.model;
    const out = new Float64Array(layer.model);
    for (const [key, animation] of layer.animations) {
      const state = animationState(animation, time);
      if (state === FINISHED) {
        if (animation.flags & OP_ANIM_FLAG.REMOVED_ON_COMPLETION) {
          layer.animations.delete(key);
          if (layer.animations.size === 0) this.animating.delete(layer);
        }
        continue;
      }
      if (state === INACTIVE) continue;
      applyAnimation(animation, state, layer.model, out);
    }
    return out;
  }

  /** Presentation value of one field at host time `time` (seconds), or null for an unknown layer/field. */
  presentationValue(id: number, field: number, time: number): CommitValue | null {
    const layer = this.layers.get(id);
    if (!layer) return null;
    if (field === OP_FIELD.SHADOW_PATH.id) {
      return { type: OP_VT.BYTES, value: layer.shadowPath ? encodePathBytes(layer.shadowPath) : new Uint8Array(0) };
    }
    if (field === OP_FIELD.FOREGROUND_PALETTE.id) {
      return {
        type: OP_VT.BYTES,
        value: layer.foregroundPalette ? encodeColorPalette(layer.foregroundPalette) : new Uint8Array(0),
      };
    }
    if (field === OP_FIELD.LINEAR_GRADIENT.id) {
      return {
        type: OP_VT.BYTES,
        value: layer.linearGradient ? encodeLinearGradient(layer.linearGradient) : new Uint8Array(0),
      };
    }
    if (field === OP_FIELD.SEMANTICS.id) {
      return {
        type: OP_VT.BYTES,
        value: layer.semantics ? encodeSemantics(layer.semantics) : new Uint8Array(0),
      };
    }
    return fieldValue(layer, this.presentationValues(layer, time), field);
  }

  /**
   * `op_presentation_value(layer_id, field_id, out, capacity)`: writes the field's value encoding
   * (op_commit.h "value") at `byteOffset` and returns its byte size, or a negative OP_STATUS_*.
   */
  writePresentationValue(
    id: number,
    field: number,
    time: number,
    out: DataView,
    byteOffset: number,
    capacity: number
  ): number {
    if (!this.layers.has(id)) return OP_STATUS.NOT_FOUND;
    const value = this.presentationValue(id, field, time);
    if (!value) return OP_STATUS.INVALID;
    if (value.type === OP_VT.BYTES) {
      const size = 4 + value.value.length;
      if (size > capacity) return OP_STATUS.BUFFER_TOO_SMALL;
      out.setUint32(byteOffset, value.value.length, true);
      new Uint8Array(out.buffer, out.byteOffset + byteOffset + 4, value.value.length).set(value.value);
      return size;
    }
    if (value.type === OP_VT.U32) {
      if (OP_VT_SIZE.U32 > capacity) return OP_STATUS.BUFFER_TOO_SMALL;
      out.setUint32(byteOffset, value.value, true);
      return OP_VT_SIZE.U32;
    }
    const components = valueComponents(value);
    const size = components.length * 8;
    if (size > capacity) return OP_STATUS.BUFFER_TOO_SMALL;
    for (let c = 0; c < components.length; c++) out.setFloat64(byteOffset + c * 8, components[c]!, true);
    return size;
  }

  /**
   * `layer.presentation().frame` at `time`: the axis-aligned box of the presented bounds after the
   * presented transform about the anchor point, in the superlayer's coordinate space.
   */
  presentationFrame(id: number, time: number): Rect | null {
    const layer = this.layers.get(id);
    if (!layer) return null;
    return layerFrame(this.presentationValues(layer, time));
  }

  /** Model `frame` (CALayer.frame) in the superlayer's coordinate space. */
  modelFrame(id: number): Rect | null {
    const layer = this.layers.get(id);
    return layer ? layerFrame(layer.model) : null;
  }

  /** True while any layer has an animation that has not finished (the engine keeps ticking). */
  hasActiveAnimations(time: number): boolean {
    for (const layer of this.animating) {
      for (const animation of layer.animations.values()) {
        if (animationState(animation, time) !== FINISHED) return true;
      }
    }
    return false;
  }

  // -------------------------------------------------------------------------------------------
  // Scene materialization
  // -------------------------------------------------------------------------------------------

  /** Id of the first created ROOT layer without a superlayer. */
  rootId(): number | null {
    return this.windows()[0]?.id ?? null;
  }

  /** ROOT layers without a superlayer, one for each window, in the order they were created. */
  private windows(): LayerState[] {
    return [...this.layers.values()].filter((layer) => layer.kind === OP_KIND.ROOT && !layer.parent && !layer.maskHost);
  }

  /**
   * The layer tree as scene input. Unchanged subtrees keep their node objects between calls, so
   * consumers can diff by identity; a changed layer gets a new node and so do its ancestors.
   * Without a `rootId`, visible windows made after the first one lie over it by their z position.
   */
  toSceneInput(options: SceneInputOptions = {}): SceneNodeInput | null {
    const rootId = options.rootId ?? this.rootId();
    if (rootId == null) return null;
    const root = this.requireLayer(rootId);
    const presented = options.time !== undefined;
    if (this.lastBuildPresented !== presented) {
      // Switching between model and presentation trees: every animated layer differs.
      for (const layer of this.animating) markSelf(layer);
      this.lastBuildPresented = presented;
    }
    // Animated layers change every frame. Sublayers of a layer whose bounds origin moved are
    // re-positioned by buildNode's origin check.
    for (const layer of this.animating) markSelf(layer);
    const first = this.buildNode(root, 0, 0, options.time);
    const others = options.rootId === undefined
      ? this.windows().filter((window) => window !== root && window.model[S_HIDDEN] === 0)
      : [];
    if (others.length === 0) return first;
    const children = [root, ...others]
      .sort((a, b) => a.model[S_Z]! - b.model[S_Z]!)
      .map((window) => this.buildNode(window, 0, 0, options.time));
    const shown = this.screen?.children;
    if (!shown || shown.length !== children.length || children.some((window, index) => window !== shown[index])) {
      const { position, left, top, width, height } = first.style ?? {};
      this.screen = { type: 'View', key: 'screen', style: { position, left, top, width, height }, children };
    }
    return this.screen;
  }

  private buildNode(layer: LayerState, originX: number, originY: number, time: number | undefined): SceneNodeInput {
    if (!layer.dirty && layer.node && layer.builtOriginX === originX && layer.builtOriginY === originY) {
      return layer.node;
    }
    const values = time === undefined ? layer.model : this.presentationValues(layer, time);
    let base: SceneNodeInput;
    if (layer.selfDirty || !layer.node || layer.builtOriginX !== originX || layer.builtOriginY !== originY) {
      base = this.buildSelf(layer, values, originX, originY, time);
    } else {
      base = layer.node;
    }
    const childOriginX = values[S_BOUNDS]!;
    const childOriginY = values[S_BOUNDS + 1]!;
    const node: SceneNodeInput = { ...base, children: [] };
    const textRuns = base.children?.filter(isTextRunNode) ?? [];
    const children: SceneNodeInput[] = [...textRuns];
    for (const child of layer.children) children.push(this.buildNode(child, childOriginX, childOriginY, time));
    node.children = children;
    const mask = this.maskOf(layer, values);
    if (mask) {
      node.style = { ...node.style, mask: this.buildNode(mask, childOriginX, childOriginY, time) };
    }
    layer.node = node;
    layer.builtOriginX = originX;
    layer.builtOriginY = originY;
    layer.dirty = false;
    layer.selfDirty = false;
    return node;
  }

  private buildSelf(
    layer: LayerState,
    v: Float64Array,
    originX: number,
    originY: number,
    time: number | undefined
  ): SceneNodeInput {
    const style = layerStyle(v, originX, originY, layer.shadowPath, layer.foregroundPalette, layer.linearGradient);
    const node: SceneNodeInput = { type: 'View', key: `layer:${layer.id}`, style };
    if (layer.semantics) {
      node.semantics = layer.semantics;
    }
    const blurSigma = v[S_BACKDROP_BLUR_SIGMA]!;
    const backdropTint = colorAt(v, S_BACKDROP_TINT);
    const specularOpacity = v[S_GLASS_SPECULAR_OPACITY]!;
    if (blurSigma > 0 || backdropTint !== undefined || specularOpacity > 0) {
      node.glassEffect = {
        material: specularOpacity > 0 ? 'regular' : 'clear',
        blurRadius: blurSigma,
        tintColor: backdropTint ?? 'rgba(0, 0, 0, 0)',
        refraction: specularOpacity,
      };
    }
    const content = layer.content;
    if (content) this.applyContent(node, style, content, v);
    if (time === undefined) {
      const animation = lastValue(layer.animations);
      if (animation) {
        const descriptor = animationDescriptor(animation);
        if ('spring' in descriptor) node.spring = descriptor.spring;
        else node.timing = descriptor.timing;
      }
    }
    return node;
  }

  private applyContent(node: SceneNodeInput, style: NodeStyle, content: CommitContent, v: Float64Array): void {
    switch (content.kind) {
      case OP_CONTENT.NONE:
        return;
      case OP_CONTENT.TEXT:
        applyText(node, style, content.text);
        return;
      case OP_CONTENT.IMAGE: {
        const source = this.resolveImage?.(content.imageId);
        if (source?.svgPath !== undefined || source?.sfSymbol !== undefined) {
          node.type = 'View';
          if (source.svgPath !== undefined) node.svgPath = source.svgPath;
          if (source.sfSymbol !== undefined) {
            node.sfSymbol = source.sfSymbol;
            const resolvedSf = resolveSfSymbolPath(source.sfSymbol);
            if (resolvedSf?.layers && resolvedSf.layers.length > 0) {
              (node as Record<string, unknown>).sfSymbolLayers = resolvedSf.layers;
            }
            if (resolvedSf?.fillRule) {
              (node as Record<string, unknown>).sfSymbolFillRule = resolvedSf.fillRule;
            }
          }
          if (!style.symbolRenderingMode) {
            const contentMode = SYMBOL_RENDERING_MODE_NAME[content.renderingMode];
            if (contentMode) style.symbolRenderingMode = contentMode;
          }
          if (
            content.renderingMode === OP_IMAGE_RENDERING.TEMPLATE ||
            (content.tint[3] > 0 && !style.color)
          ) {
            style.color = cssColor(content.tint);
          }
          return;
        }
        node.type = 'Image';
        if (source?.imagePath !== undefined) node.imagePath = source.imagePath;
        if (source?.imageBytes !== undefined) node.imageBytes = source.imageBytes;
        if (source?.imageBase64 !== undefined) node.imageBase64 = source.imageBase64;
        applyContentsGeometry(style, v);
        if (content.renderingMode === OP_IMAGE_RENDERING.TEMPLATE) style.contentsTintColor = cssColor(content.tint);
        return;
      }
      case OP_CONTENT.PATH:
        node.vectorDrawList = { ops: [shapeOp(content.shape, v)] };
        return;
      case OP_CONTENT.VECTOR:
        node.vectorDrawList = { ops: content.shapes.map((shape) => shapeOp(shape, v)) };
        return;
      case OP_CONTENT.CANVAS: {
        node.vectorDrawList = { ops: canvasCommandsToVectorOps(content.commands, v) };
        // The compositor has no SVG decoder, so the page rasterizes these (svg-rasterizer.ts).
        const canvasSvgImages: Record<number, string> = {};
        for (const command of content.commands) {
          if (command.op !== OP_VCMD.DRAW_IMAGE) continue;
          const source = this.resolveImage?.(command.imageId)?.imageBase64;
          if (source?.startsWith('data:image/svg+xml')) canvasSvgImages[command.imageId] = source;
        }
        if (Object.keys(canvasSvgImages).length > 0) node.props = { ...node.props, canvasSvgImages };
        return;
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Dirty tracking
// ---------------------------------------------------------------------------------------------

function markSelf(layer: LayerState): void {
  layer.selfDirty = true;
  markTree(layer);
}

/**
 * Marks `layer` and every ancestor (through superlayers and mask hosts) for rebuild. The walk does
 * not stop at an already dirty layer: a subtree that was dirty while detached has clean ancestors
 * after it is attached.
 */
function markTree(start: LayerState): void {
  for (let layer: LayerState | null = start; layer; layer = layer.parent ?? layer.maskHost) layer.dirty = true;
}

function lastValue<K, V>(map: Map<K, V>): V | undefined {
  let last: V | undefined;
  for (const value of map.values()) last = value;
  return last;
}

function isTextRunNode(node: SceneNodeInput): boolean {
  return node.type === 'Text' && typeof node.key === 'string' && node.key.startsWith('run:');
}

// ---------------------------------------------------------------------------------------------
// Record decoding helpers
// ---------------------------------------------------------------------------------------------

function expectPayload(actual: number, expected: number, record: number, at: number): void {
  if (actual < expected) throw new CommitFormatError(`truncated: need ${expected} bytes`, at);
  if (actual !== expected) throw new CommitFormatError(`record ${record} has trailing bytes`, at + expected);
}

function encodedValueSize(view: DataView, type: number, at: number, end: number): number {
  let size: number;
  switch (type) {
    case OP_VT.U32:
      size = OP_VT_SIZE.U32;
      break;
    case OP_VT.F64:
      size = OP_VT_SIZE.F64;
      break;
    case OP_VT.VEC2:
      size = OP_VT_SIZE.VEC2;
      break;
    case OP_VT.RECT:
      size = OP_VT_SIZE.RECT;
      break;
    case OP_VT.COLOR:
      size = OP_VT_SIZE.COLOR;
      break;
    case OP_VT.TRANSFORM3D:
      size = OP_VT_SIZE.TRANSFORM3D;
      break;
    case OP_VT.BYTES: {
      if (at + 4 > end) throw new CommitFormatError('truncated: need 4 bytes', at);
      const length = view.getUint32(at, true);
      size = 4 + length + ((OP_COMMIT.ALIGNMENT - (length % OP_COMMIT.ALIGNMENT)) % OP_COMMIT.ALIGNMENT);
      break;
    }
    default:
      throw new CommitFormatError(`unknown value type ${type}`, at);
  }
  if (at + size > end) throw new CommitFormatError(`truncated: need ${size} bytes`, at);
  return size;
}

/** Decodes one record with the reference decoder by framing it as a one-op commit. */
function decodeRecord(bytes: Uint8Array, offset: number, recordLength: number, sequence: number): CommitOp {
  const framed = new Uint8Array(OP_COMMIT.HEADER_SIZE + recordLength);
  const view = new DataView(framed.buffer);
  view.setUint32(OP_COMMIT.HEADER_OFFSET_MAGIC, OP_COMMIT.MAGIC, true);
  view.setUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MAJOR, OP_COMMIT.VERSION_MAJOR, true);
  view.setUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MINOR, OP_COMMIT.VERSION_MINOR, true);
  view.setUint32(OP_COMMIT.HEADER_OFFSET_HEADER_SIZE, OP_COMMIT.HEADER_SIZE, true);
  view.setUint32(OP_COMMIT.HEADER_OFFSET_BYTE_LENGTH, framed.length, true);
  view.setUint32(OP_COMMIT.HEADER_OFFSET_OP_COUNT, 1, true);
  view.setUint32(OP_COMMIT.HEADER_OFFSET_SEQUENCE, sequence, true);
  framed.set(bytes.subarray(offset, offset + recordLength), OP_COMMIT.HEADER_SIZE);
  const op = decodeCommit(framed).ops[0];
  if (!op) throw new CommitFormatError('record did not decode', offset);
  return op;
}

/** SHADOW_PATH bytes: the op_commit.h `path` encoding. */
function decodePathBytes(bytes: Uint8Array): PathElement[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, true);
  const path: PathElement[] = [];
  let at = 4;
  for (let i = 0; i < count; i++) {
    const verb = view.getUint32(at, true);
    at += 4;
    const points: [number, number][] = [];
    for (let n = pathVerbPoints(verb); n > 0; n--) {
      points.push([view.getFloat64(at, true), view.getFloat64(at + 8, true)]);
      at += 16;
    }
    path.push({ verb, points });
  }
  if (at !== bytes.length) throw new CommitFormatError('trailing bytes after shadow path', at);
  return path;
}

function encodePathBytes(path: readonly PathElement[]): Uint8Array {
  let size = 4;
  for (const element of path) size += 4 + element.points.length * 16;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, path.length, true);
  let at = 4;
  for (const element of path) {
    view.setUint32(at, element.verb, true);
    at += 4;
    for (const [x, y] of element.points) {
      view.setFloat64(at, x, true);
      view.setFloat64(at + 8, y, true);
      at += 16;
    }
  }
  return out;
}

function pathVerbPoints(verb: number): number {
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

function valueComponents(value: CommitValue): number[] {
  switch (value.type) {
    case OP_VT.U32:
    case OP_VT.F64:
      return [value.value];
    case OP_VT.VEC2:
    case OP_VT.RECT:
    case OP_VT.COLOR:
    case OP_VT.TRANSFORM3D:
      return [...value.value];
    case OP_VT.BYTES:
      throw new CommitApplyError('a BYTES value has no numeric components');
  }
}

function fieldValue(layer: LayerState, values: Float64Array, field: number): CommitValue | null {
  if (field === OP_FIELD.SHADOW_PATH.id) {
    return { type: OP_VT.BYTES, value: layer.shadowPath ? encodePathBytes(layer.shadowPath) : new Uint8Array(0) };
  }
  if (field === OP_FIELD.FOREGROUND_PALETTE.id) {
    return {
      type: OP_VT.BYTES,
      value: layer.foregroundPalette ? encodeColorPalette(layer.foregroundPalette) : new Uint8Array(0),
    };
  }
  if (field === OP_FIELD.LINEAR_GRADIENT.id) {
    return {
      type: OP_VT.BYTES,
      value: layer.linearGradient ? encodeLinearGradient(layer.linearGradient) : new Uint8Array(0),
    };
  }
  if (field === OP_FIELD.SEMANTICS.id) {
    return {
      type: OP_VT.BYTES,
      value: layer.semantics ? encodeSemantics(layer.semantics) : new Uint8Array(0),
    };
  }
  const base = field <= MAX_FIELD_ID ? FIELD_SLOT[field]! : -1;
  if (base < 0) return null;
  const type = FIELD_TYPE[field]! as OpValueType;
  const read = (n: number) => Array.from(values.subarray(base, base + n));
  switch (type) {
    case OP_VT.U32:
      return { type, value: values[base]! };
    case OP_VT.F64:
      return { type, value: values[base]! };
    case OP_VT.VEC2:
      return { type, value: read(2) as [number, number] };
    case OP_VT.RECT:
      return { type, value: read(4) as [number, number, number, number] };
    case OP_VT.COLOR:
      return { type, value: read(4) as [number, number, number, number] };
    case OP_VT.TRANSFORM3D:
      return { type, value: read(16) };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Layer -> node style
// ---------------------------------------------------------------------------------------------

/** `rgba()` with 0..255 channels, which parseColorRGBA reads back; extended-sRGB values clamp to sRGB. */
function cssColor(color: ArrayLike<number>): string {
  const channel = (c: number) => Math.round(Math.min(1, Math.max(0, c)) * 255 * 1000) / 1000;
  const alpha = Math.round(Math.min(1, Math.max(0, color[3]!)) * 1e6) / 1e6;
  return `rgba(${channel(color[0]!)}, ${channel(color[1]!)}, ${channel(color[2]!)}, ${alpha})`;
}

function gradientPaint(
  cmd: Extract<CommitVectorCommand, { op: typeof OP_VCMD.FILL_GRADIENT }>,
  ox: number,
  oy: number
): VectorLinearGradient | VectorRadialGradient {
  const [a, b, c, d] = cmd.geometry;
  if (cmd.gradientKind === OP_GRADIENT.LINEAR) {
    return {
      kind: 'linearGradient',
      units: 'userSpaceOnUse',
      x1: a - ox,
      y1: b - oy,
      x2: c - ox,
      y2: d - oy,
      stops: cmd.stops.map((stop) => ({ offset: stop.location, color: cssColor(stop.color) })),
    };
  }
  // The paint's stops run from the center, so a start radius becomes an offset for the first stop.
  const inner = Math.max(0, c);
  const outer = Math.max(inner + 1e-6, d);
  return {
    kind: 'radialGradient',
    units: 'userSpaceOnUse',
    cx: a - ox,
    cy: b - oy,
    r: outer,
    stops: cmd.stops.map((stop) => ({
      offset: (inner + (outer - inner) * stop.location) / outer,
      color: cssColor(stop.color),
    })),
  };
}

function colorAt(values: Float64Array, base: number, alphaScale = 1): string | undefined {
  const alpha = values[base + 3]! * alphaScale;
  if (!(alpha > 0)) return undefined;
  return cssColor([values[base]!, values[base + 1]!, values[base + 2]!, alpha]);
}

function isIdentity(values: Float64Array, base: number): boolean {
  for (let i = 0; i < 16; i++) if (values[base + i] !== IDENTITY_3D[i]) return false;
  return true;
}

/**
 * Splits a CATransform3D into the renderer's 2D fields when it is a skew-free affine transform:
 * CA's row-vector matrix [m11 m12; m21 m22] = S * R, i.e. m11 = sx cos, m12 = sx sin,
 * m21 = -sy sin, m22 = sy cos (rotation positive clockwise on the y-down screen, as the renderer's
 * `rotate`), with the translation in m41/m42. Anything else stays a full matrix.
 */
function decomposeAffine(
  t: ArrayLike<number>,
  base = 0
): { translateX: number; translateY: number; rotate: number; scaleX: number; scaleY: number } | null {
  const m = (i: number) => t[base + i]!;
  const flat =
    m(2) === 0 && m(3) === 0 && m(6) === 0 && m(7) === 0 && m(8) === 0 && m(9) === 0 &&
    m(10) === 1 && m(11) === 0 && m(14) === 0 && m(15) === 1;
  if (!flat) return null;
  const a = m(0);
  const b = m(1);
  const c = m(4);
  const d = m(5);
  const scaleX = Math.hypot(a, b);
  if (scaleX === 0) return null;
  // Skew-free: the two rows are orthogonal.
  if (Math.abs(a * c + b * d) > 1e-12 * Math.max(1, scaleX * Math.hypot(c, d))) return null;
  return { translateX: m(12), translateY: m(13), rotate: Math.atan2(b, a), scaleX, scaleY: (a * d - b * c) / scaleX };
}

const SYMBOL_RENDERING_MODE_NAME: Readonly<Record<number, NonNullable<NodeStyle['symbolRenderingMode']>>> = {
  [OP_IMAGE_RENDERING.TEMPLATE]: 'monochrome',
  [OP_IMAGE_RENDERING.HIERARCHICAL]: 'hierarchical',
  [OP_IMAGE_RENDERING.PALETTE]: 'palette',
  [OP_IMAGE_RENDERING.MULTICOLOR]: 'multicolor',
};

function layerStyle(
  v: Float64Array,
  originX: number,
  originY: number,
  shadowPath: PathElement[] | null,
  foregroundPalette: Rgba[] | null,
  linearGradient: CommitLinearGradient | null
): NodeStyle {
  const width = v[S_BOUNDS + 2]!;
  const height = v[S_BOUNDS + 3]!;
  const anchorX = v[S_ANCHOR]!;
  const anchorY = v[S_ANCHOR + 1]!;
  const style: NodeStyle = {
    position: 'absolute',
    left: v[S_POSITION]! - anchorX * width - originX,
    top: v[S_POSITION + 1]! - anchorY * height - originY,
    width,
    height,
    anchorX,
    anchorY,
    // CALayer's default curve is circular; the renderer's unset curve is not, so always say which.
    cornerCurve: v[S_CORNER_CURVE] === OP_CORNER_CURVE.CONTINUOUS ? 'continuous' : 'circular',
  };
  if (!isIdentity(v, S_TRANSFORM)) {
    const affine = decomposeAffine(v, S_TRANSFORM);
    if (affine) {
      if (affine.translateX !== 0) style.translateX = affine.translateX;
      if (affine.translateY !== 0) style.translateY = affine.translateY;
      if (affine.rotate !== 0) style.rotate = affine.rotate;
      if (affine.scaleX !== 1) style.scaleX = affine.scaleX;
      if (affine.scaleY !== 1) style.scaleY = affine.scaleY;
    } else {
      style.transform3d = Array.from(v.subarray(S_TRANSFORM, S_TRANSFORM + 16));
    }
  }
  if (!isIdentity(v, S_SUBLAYER_TRANSFORM)) {
    style.sublayerTransform = Array.from(v.subarray(S_SUBLAYER_TRANSFORM, S_SUBLAYER_TRANSFORM + 16));
  }
  if (v[S_Z] !== 0) style.zIndex = v[S_Z];
  if (v[S_OPACITY] !== 1) style.opacity = v[S_OPACITY];
  if (v[S_HIDDEN] !== 0) style.hidden = true;
  if (v[S_DOUBLE_SIDED] === 0) style.doubleSided = false;
  const background = colorAt(v, S_BACKGROUND);
  if (background) style.backgroundColor = background;
  if (v[S_CORNER_RADIUS]! > 0) style.borderRadius = v[S_CORNER_RADIUS];
  if (v[S_MASKED_CORNERS] !== ALL_CORNERS) style.maskedCorners = v[S_MASKED_CORNERS];
  if (v[S_BORDER_WIDTH]! > 0) {
    style.borderWidth = v[S_BORDER_WIDTH];
    style.borderColor = colorAt(v, S_BORDER_COLOR) ?? cssColor([0, 0, 0, 0]);
    // CALayer composites its border above its contents and sublayers.
    style.borderOverSublayers = true;
  }
  if (v[S_MASKS_TO_BOUNDS] !== 0) style.overflow = 'hidden';
  const shadowColor = colorAt(v, S_SHADOW_COLOR, v[S_SHADOW_OPACITY]!);
  if (shadowColor) {
    style.shadowColor = shadowColor;
    style.shadowRadius = v[S_SHADOW_RADIUS];
    style.shadowOffsetX = v[S_SHADOW_OFFSET];
    style.shadowOffsetY = v[S_SHADOW_OFFSET + 1];
    (style as Record<string, unknown>).__caLayerShadow = true;
    if (shadowPath) style.shadowPath = svgPathData(shadowPath, v[S_BOUNDS]!, v[S_BOUNDS + 1]!);
  }
  if (v[S_BACKDROP_BLUR_SIGMA]! > 0) style.backdropBlurSigma = v[S_BACKDROP_BLUR_SIGMA];
  const backdropTint = colorAt(v, S_BACKDROP_TINT);
  if (backdropTint) style.backdropTint = backdropTint;
  if (v[S_GLASS_SPECULAR_OPACITY]! > 0) style.glassSpecularOpacity = v[S_GLASS_SPECULAR_OPACITY];
  const symbolMode = SYMBOL_RENDERING_MODE_NAME[v[S_SYMBOL_RENDERING_MODE]!];
  if (symbolMode) style.symbolRenderingMode = symbolMode;
  if (foregroundPalette && foregroundPalette.length > 0) {
    style.foregroundPalette = foregroundPalette.map(cssColor);
  }
  if (linearGradient && linearGradient.colors.length >= 2) {
    style.linearGradient = {
      start: linearGradient.start,
      end: linearGradient.end,
      colors: linearGradient.colors.map(cssColor),
      stops: linearGradient.stops.length === linearGradient.colors.length ? [...linearGradient.stops] : undefined,
    };
  }
  return style;
}

/**
 * Contents placement. Gravity names are CA's, in the layer's own coordinate space: on iOS that space
 * is y-down with an unflipped geometry, so CA's `top` (the max-y edge) is the visual bottom. The
 * NodeStyle field is visual, hence the swap of top and bottom here.
 */
const GRAVITY_TO_VISUAL: Readonly<Record<number, NonNullable<NodeStyle['contentsGravity']>>> = {
  [OP_GRAVITY.CENTER]: 'center',
  [OP_GRAVITY.TOP]: 'bottom',
  [OP_GRAVITY.BOTTOM]: 'top',
  [OP_GRAVITY.LEFT]: 'left',
  [OP_GRAVITY.RIGHT]: 'right',
  [OP_GRAVITY.TOP_LEFT]: 'bottomLeft',
  [OP_GRAVITY.TOP_RIGHT]: 'bottomRight',
  [OP_GRAVITY.BOTTOM_LEFT]: 'topLeft',
  [OP_GRAVITY.BOTTOM_RIGHT]: 'topRight',
};

function applyContentsGeometry(style: NodeStyle, v: Float64Array): void {
  const gravity = v[S_CONTENTS_GRAVITY]!;
  if (gravity === OP_GRAVITY.RESIZE) style.contentMode = 'fill';
  else if (gravity === OP_GRAVITY.RESIZE_ASPECT) style.contentMode = 'contain';
  else if (gravity === OP_GRAVITY.RESIZE_ASPECT_FILL) style.contentMode = 'cover';
  else {
    const visual = GRAVITY_TO_VISUAL[gravity];
    if (!visual) throw new CommitApplyError(`unknown contents gravity ${gravity}`);
    style.contentsGravity = visual;
    style.contentsScale = v[S_CONTENTS_SCALE];
  }
  const rect = [v[S_CONTENTS_RECT]!, v[S_CONTENTS_RECT + 1]!, v[S_CONTENTS_RECT + 2]!, v[S_CONTENTS_RECT + 3]!] as const;
  if (rect[0] !== 0 || rect[1] !== 0 || rect[2] !== 1 || rect[3] !== 1) style.contentsRect = [...rect];
}

const PATH_COMMAND: Readonly<Record<number, string>> = {
  [OP_PATH.MOVE]: 'M',
  [OP_PATH.LINE]: 'L',
  [OP_PATH.QUAD]: 'Q',
  [OP_PATH.CUBIC]: 'C',
  [OP_PATH.CLOSE]: 'Z',
};

const PATH_VERB: Readonly<Record<number, number>> = {
  [OP_PATH.MOVE]: VECTOR_PATH_VERB.MOVE,
  [OP_PATH.LINE]: VECTOR_PATH_VERB.LINE,
  [OP_PATH.QUAD]: VECTOR_PATH_VERB.QUAD,
  [OP_PATH.CUBIC]: VECTOR_PATH_VERB.CUBIC,
  [OP_PATH.CLOSE]: VECTOR_PATH_VERB.CLOSE,
};

/** A vector op's path commands in the node's local space (layer coordinates minus the bounds origin). */
function pathCommands(path: readonly PathElement[], originX: number, originY: number): number[] {
  const out: number[] = [];
  for (const element of path) {
    out.push(PATH_VERB[element.verb]!);
    for (const [x, y] of element.points) out.push(x - originX, y - originY);
  }
  return out;
}

/** SVG path data in the node's local space (layer coordinates minus the bounds origin). */
function svgPathData(path: readonly PathElement[], originX: number, originY: number): string {
  const parts: string[] = [];
  for (const element of path) {
    let part = PATH_COMMAND[element.verb]!;
    for (const [x, y] of element.points) part += ` ${x - originX} ${y - originY}`;
    parts.push(part);
  }
  return parts.join(' ');
}

const LINE_CAP: Readonly<Record<number, StrokeLineCap>> = {
  [OP_LINE_CAP.BUTT]: 'butt',
  [OP_LINE_CAP.ROUND]: 'round',
  [OP_LINE_CAP.SQUARE]: 'square',
};
const LINE_JOIN: Readonly<Record<number, StrokeLineJoin>> = {
  [OP_LINE_JOIN.MITER]: 'miter',
  [OP_LINE_JOIN.ROUND]: 'round',
  [OP_LINE_JOIN.BEVEL]: 'bevel',
};

/** CAShapeLayer contents as a vector path op in the layer's local space. */
function shapeOp(shape: CommitShape, v: Float64Array): VectorDrawOp {
  const fill = shape.fill[3] > 0 ? cssColor(shape.fill) : 'none';
  const op: VectorPathOp = {
    type: 'path',
    d: pathCommands(shape.path, v[S_BOUNDS]!, v[S_BOUNDS + 1]!),
    fillRule: shape.fillRule === OP_FILL_RULE.EVEN_ODD ? 'evenodd' : 'nonzero',
    paint: { fill },
  };
  if (shape.stroke[3] > 0 && shape.lineWidth > 0) {
    op.paint = {
      fill,
      stroke: cssColor(shape.stroke),
      strokeWidth: shape.lineWidth,
      strokeLineCap: LINE_CAP[shape.lineCap] ?? 'butt',
      strokeLineJoin: LINE_JOIN[shape.lineJoin] ?? 'miter',
      strokeMiterLimit: shape.miterLimit,
      ...(shape.dashes.length > 0 ? { strokeDashArray: [...shape.dashes], strokeDashOffset: shape.dashPhase } : {}),
    };
    if (shape.strokeStart !== 0) op.trimStart = shape.strokeStart;
    if (shape.strokeEnd !== 1) op.trimEnd = shape.strokeEnd;
  }
  return op;
}

function multiplyAffine6(
  m1: readonly [number, number, number, number, number, number],
  m2: readonly [number, number, number, number, number, number]
): [number, number, number, number, number, number] {
  // Post-multiply: m1 * m2 in standard 2D affine [a, b, c, d, tx, ty]
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function isIdentityAffine6(m: readonly [number, number, number, number, number, number]): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
}

/** Converts an OP_CONTENT_CANVAS command stream into nested VectorDrawOps for the web/worker renderer. */
function canvasCommandsToVectorOps(commands: CommitVectorCommand[], v: Float64Array): VectorDrawOp[] {
  const ox = v[S_BOUNDS]!;
  const oy = v[S_BOUNDS + 1]!;
  interface Frame {
    ops: VectorDrawOp[];
    opacity: number;
    blendMode: number;
    matrix: [number, number, number, number, number, number];
    layerOpacity?: number;
    layerBlendMode?: number;
    clipStack: Array<{ d: number[]; fillRule: 'nonzero' | 'evenodd'; inverse: boolean }>;
  }
  const root: Frame = {
    ops: [],
    opacity: 1,
    blendMode: 0,
    matrix: [1, 0, 0, 1, 0, 0],
    clipStack: [],
  };
  const stack: Frame[] = [root];

  const wrapWithState = (frame: Frame, leaf: VectorDrawOp): VectorDrawOp => {
    let wrapped: VectorDrawOp = leaf;
    for (let i = frame.clipStack.length - 1; i >= 0; i--) {
      const c = frame.clipStack[i]!;
      wrapped = {
        type: 'clipPath',
        clipOps: [{ type: 'path', d: c.d, fillRule: c.fillRule }],
        clipRule: c.fillRule,
        ...(c.inverse ? { inverse: true } : {}),
        children: [wrapped],
      };
    }
    if (!isIdentityAffine6(frame.matrix)) {
      wrapped = {
        type: 'group',
        transform: { matrix: [...frame.matrix] as [number, number, number, number, number, number] },
        children: [wrapped],
      };
    }
    return wrapped;
  };

  for (const cmd of commands) {
    const cur = stack[stack.length - 1]!;
    switch (cmd.op) {
      case OP_VCMD.SAVE:
        stack.push({
          ops: [],
          opacity: cur.opacity,
          blendMode: cur.blendMode,
          matrix: [...cur.matrix] as [number, number, number, number, number, number],
          clipStack: [...cur.clipStack],
        });
        break;
      case OP_VCMD.SAVE_LAYER:
        stack.push({
          ops: [],
          opacity: 1,
          blendMode: 0,
          matrix: [...cur.matrix] as [number, number, number, number, number, number],
          layerOpacity: cmd.opacity,
          layerBlendMode: cmd.blendMode,
          clipStack: [...cur.clipStack],
        });
        break;
      case OP_VCMD.RESTORE: {
        if (stack.length <= 1) break;
        const popped = stack.pop()!;
        const parent = stack[stack.length - 1]!;
        if (popped.ops.length === 0) break;
        if (popped.layerOpacity !== undefined || (popped.layerBlendMode !== undefined && popped.layerBlendMode !== 0)) {
          parent.ops.push({
            type: 'group',
            ...(popped.layerOpacity !== undefined ? { opacity: popped.layerOpacity } : {}),
            ...(popped.layerBlendMode !== undefined ? { blendMode: popped.layerBlendMode } : {}),
            children: popped.ops,
          });
        } else {
          parent.ops.push(...popped.ops);
        }
        break;
      }
      case OP_VCMD.TRANSFORM:
        cur.matrix = multiplyAffine6(cur.matrix, cmd.matrix);
        break;
      case OP_VCMD.CLIP_PATH: {
        const d = pathCommands(cmd.path, ox, oy);
        if (d.length > 0) {
          cur.clipStack.push({
            d,
            fillRule: cmd.fillRule === OP_FILL_RULE.EVEN_ODD ? 'evenodd' : 'nonzero',
            inverse: (cmd.clipFlags & OP_CLIP_FLAG.INVERSE) !== 0,
          });
        }
        break;
      }
      case OP_VCMD.SET_OPACITY:
        cur.opacity = cmd.opacity;
        break;
      case OP_VCMD.SET_BLEND_MODE:
        cur.blendMode = cmd.blendMode;
        break;
      case OP_VCMD.FILL_PATH: {
        const d = pathCommands(cmd.path, ox, oy);
        if (d.length === 0 || cur.opacity <= 0 || cmd.fill[3] <= 0) break;
        const op: VectorPathOp = {
          type: 'path',
          d,
          fillRule: cmd.fillRule === OP_FILL_RULE.EVEN_ODD ? 'evenodd' : 'nonzero',
          opacity: cur.opacity,
          paint: { fill: cssColor(cmd.fill) },
        };
        const wrapped =
          cur.blendMode !== 0 ? ({ type: 'group', blendMode: cur.blendMode, children: [op] } as VectorDrawOp) : op;
        cur.ops.push(wrapWithState(cur, wrapped));
        break;
      }
      case OP_VCMD.FILL_GRADIENT: {
        const d = pathCommands(cmd.path, ox, oy);
        if (d.length === 0 || cur.opacity <= 0) break;
        const op: VectorPathOp = {
          type: 'path',
          d,
          fillRule: cmd.fillRule === OP_FILL_RULE.EVEN_ODD ? 'evenodd' : 'nonzero',
          opacity: cur.opacity,
          paint: { fill: gradientPaint(cmd, ox, oy) },
        };
        const wrapped =
          cur.blendMode !== 0 ? ({ type: 'group', blendMode: cur.blendMode, children: [op] } as VectorDrawOp) : op;
        cur.ops.push(wrapWithState(cur, wrapped));
        break;
      }
      case OP_VCMD.STROKE_PATH: {
        const d = pathCommands(cmd.path, ox, oy);
        if (d.length === 0 || cur.opacity <= 0 || cmd.stroke[3] <= 0 || cmd.lineWidth <= 0) break;
        const op: VectorPathOp = {
          type: 'path',
          d,
          opacity: cur.opacity,
          paint: {
            fill: 'none',
            stroke: cssColor(cmd.stroke),
            strokeWidth: cmd.lineWidth,
            strokeLineCap: LINE_CAP[cmd.lineCap] ?? 'butt',
            strokeLineJoin: LINE_JOIN[cmd.lineJoin] ?? 'miter',
            strokeMiterLimit: cmd.miterLimit,
            ...(cmd.dashes.length > 0 ? { strokeDashArray: [...cmd.dashes], strokeDashOffset: cmd.dashPhase } : {}),
          },
        };
        const wrapped =
          cur.blendMode !== 0 ? ({ type: 'group', blendMode: cur.blendMode, children: [op] } as VectorDrawOp) : op;
        cur.ops.push(wrapWithState(cur, wrapped));
        break;
      }
      case OP_VCMD.DRAW_TEXT: {
        const firstRun = cmd.text.runs[0];
        if (!firstRun || cur.opacity <= 0) break;
        const fullText = cmd.text.runs.map((r) => r.text).join('');
        const op: VectorDrawOp = {
          type: 'text',
          x: cmd.rect[0] - ox,
          y: cmd.rect[1] - oy + (firstRun.fontSize || 17),
          text: fullText,
          fontSize: firstRun.fontSize || 17,
          ...runFont(firstRun),
          textAnchor:
            cmd.text.alignment === OP_TEXT_ALIGN.CENTER
              ? 'middle'
              : cmd.text.alignment === OP_TEXT_ALIGN.RIGHT
                ? 'end'
                : 'start',
          opacity: cur.opacity,
          paint: { fill: cssColor(firstRun.color) },
        };
        cur.ops.push(wrapWithState(cur, op));
        break;
      }
      case OP_VCMD.DRAW_IMAGE: {
        if (cur.opacity <= 0 || cmd.rect[2] <= 0 || cmd.rect[3] <= 0) break;
        const op: VectorDrawOp = {
          type: 'image',
          imageId: cmd.imageId,
          x: cmd.rect[0] - ox,
          y: cmd.rect[1] - oy,
          width: cmd.rect[2],
          height: cmd.rect[3],
          renderingMode: cmd.renderingMode,
          ...(cmd.renderingMode === OP_IMAGE_RENDERING.TEMPLATE ? { tint: cssColor(cmd.tint) } : {}),
          ...(cur.blendMode !== 0 ? { blendMode: cur.blendMode } : {}),
          opacity: cur.opacity,
        };
        cur.ops.push(wrapWithState(cur, op));
        break;
      }
    }
  }

  while (stack.length > 1) {
    const popped = stack.pop()!;
    stack[stack.length - 1]!.ops.push(...popped.ops);
  }
  return root.ops;
}

export { cssWeightFromUIFontWeight as cssFontWeight } from './swift-host-text.ts';

const TEXT_ALIGN: Readonly<Record<number, NonNullable<NodeStyle['textAlign']>>> = {
  [OP_TEXT_ALIGN.LEFT]: 'left',
  [OP_TEXT_ALIGN.CENTER]: 'center',
  [OP_TEXT_ALIGN.RIGHT]: 'right',
  [OP_TEXT_ALIGN.JUSTIFIED]: 'justify',
  [OP_TEXT_ALIGN.NATURAL]: 'start',
};

function applyText(node: SceneNodeInput, style: NodeStyle, text: CommitText): void {
  node.type = 'Text';
  node.text = text.runs.map((run) => run.text).join('');
  const first = text.runs[0];
  if (first) {
    Object.assign(style, runFont(first));
    style.fontSize = first.fontSize;
    style.color = cssColor(first.color);
    if (first.kern !== 0) style.letterSpacing = first.kern;
    if (first.fontTraits !== 0) style.fontTraits = first.fontTraits;
  }
  style.textAlign = TEXT_ALIGN[text.alignment] ?? 'start';
  if (text.numberOfLines > 0) {
    style.maxLines = text.numberOfLines;
    const truncates =
      text.lineBreakMode === OP_LINE_BREAK.TRUNCATE_TAIL ||
      text.lineBreakMode === OP_LINE_BREAK.TRUNCATE_HEAD ||
      text.lineBreakMode === OP_LINE_BREAK.TRUNCATE_MIDDLE;
    style.ellipsis = truncates ? '\u2026' : '';
  }
  if (text.numberOfLines !== 1) {
    style.lineBreakStrategy = 'standard';
  }
  node.props = {
    ...(node.props ?? {}),
    textVerticalAlign: 'center',
    lineBreakMode: text.lineBreakMode,
  };
  if (text.minimumLineHeight > 0 && text.minimumLineHeight === text.maximumLineHeight) {
    style.lineHeight = text.minimumLineHeight;
  }
  if (text.lineSpacing > 0) {
    style.lineSpacing = text.lineSpacing;
  }
  // Preserve multi-run rich styles (per-run font, weight, color, kern) in both
  // `style.textRuns` (for Skia multi-run paragraphs) and inline `run:*` child nodes.
  if (text.runs.length > 1 && first) {
    const hasRichDiff = text.runs.some(
      (run) =>
        run.fontWeight !== first.fontWeight ||
        run.fontSize !== first.fontSize ||
        run.fontFamily !== first.fontFamily ||
        run.kern !== first.kern ||
        run.fontTraits !== first.fontTraits ||
        run.color[0] !== first.color[0] ||
        run.color[1] !== first.color[1] ||
        run.color[2] !== first.color[2] ||
        run.color[3] !== first.color[3]
    );
    if (hasRichDiff) {
      style.textRuns = text.runs.map((run) => {
        const mapped: NonNullable<NodeStyle['textRuns']>[number] = {
          text: run.text,
          fontSize: run.fontSize,
          ...runFont(run),
          color: cssColor(run.color),
        };
        if (run.kern !== 0) mapped.letterSpacing = run.kern;
        if (run.fontTraits !== 0) mapped.fontTraits = run.fontTraits;
        if (run.underlineStyle !== 0) mapped.underlineStyle = run.underlineStyle;
        if (run.strikethroughStyle !== 0) mapped.strikethroughStyle = run.strikethroughStyle;
        if (run.baselineOffset !== 0) mapped.baselineOffset = run.baselineOffset;
        return mapped;
      });
      node.children = text.runs.map((run, index) => ({
        type: 'Text',
        key: `run:${index}`,
        text: run.text,
        style: {
          ...runFont(run),
          fontSize: run.fontSize,
          color: cssColor(run.color),
          ...(run.kern !== 0 ? { letterSpacing: run.kern } : {}),
        },
      }));
    }
  }
}

function layerFrame(v: Float64Array): Rect {
  const width = v[S_BOUNDS + 2]!;
  const height = v[S_BOUNDS + 3]!;
  const ax = v[S_ANCHOR]! * width;
  const ay = v[S_ANCHOR + 1]! * height;
  const px = v[S_POSITION]!;
  const py = v[S_POSITION + 1]!;
  if (isIdentity(v, S_TRANSFORM)) return { x: px - ax, y: py - ay, width, height };
  const m = (i: number) => v[S_TRANSFORM + i]!;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [cx, cy] of [
    [-ax, -ay],
    [width - ax, -ay],
    [-ax, height - ay],
    [width - ax, height - ay],
  ] as const) {
    // Row vector (x, y, 0, 1) times the CATransform3D, then the perspective divide.
    const w = cx * m(3) + cy * m(7) + m(15);
    const x = (cx * m(0) + cy * m(4) + m(12)) / w + px;
    const y = (cx * m(1) + cy * m(5) + m(13)) / w + py;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// ---------------------------------------------------------------------------------------------
// Animation descriptors for the frame loop
// ---------------------------------------------------------------------------------------------

/**
 * CAMediaTimingFunction control points of the named functions (Apple's CAMediaTimingFunction
 * documentation): linear (0,0,1,1), easeIn (0.42,0,1,1), easeOut (0,0,0.58,1),
 * easeInEaseOut (0.42,0,0.58,1).
 */
const NAMED_TIMING: ReadonlyArray<readonly [TimingEasing, Quad]> = [
  ['linear', [0, 0, 1, 1]],
  ['easeIn', [0.42, 0, 1, 1]],
  ['easeOut', [0, 0, 0.58, 1]],
  ['easeInOut', [0.42, 0, 0.58, 1]],
];

export type AnimationDescriptor =
  | { spring: Partial<SpringConfig> }
  | { timing: TimingAnimationConfig };

/**
 * The frame loop's descriptor for a CA animation: CASpringAnimation's mass/stiffness/damping are the
 * same physical parameters `nativeStepSpring` integrates; basic and keyframe animations become a
 * timing track of the active duration with the named easing closest to the timing curve (the
 * frame loop has no cubic-bezier easing; the presentation tree evaluates the exact curve).
 */
export function animationDescriptor(animation: CommitAnimation): AnimationDescriptor {
  if (animation.kind === OP_ANIM.SPRING) {
    const [mass, stiffness, damping] = animation.spring;
    return { spring: { mass, stiffness, damping } };
  }
  const speed = animation.speed === 0 ? 1 : Math.abs(animation.speed);
  let easing: TimingEasing = 'linear';
  if (animation.kind === OP_ANIM.BASIC) {
    let best = Infinity;
    for (const [name, points] of NAMED_TIMING) {
      let distance = 0;
      for (let i = 0; i < 4; i++) distance += (points[i]! - animation.timing[i]!) ** 2;
      if (distance < best) {
        best = distance;
        easing = name;
      }
    }
  }
  return { timing: { durationMs: (activeDuration(animation) * 1000) / speed, easing } };
}

// ---------------------------------------------------------------------------------------------
// Animation evaluation (CAMediaTiming, CABasicAnimation, CASpringAnimation, CAKeyframeAnimation)
// ---------------------------------------------------------------------------------------------

const INACTIVE = 0;
const FINISHED = 1;
interface ActiveState {
  /** Progress through the current iteration, 0..1 before the timing curve. */
  fraction: number;
  /** Seconds into the current iteration (spring physics time). */
  iterationTime: number;
  iteration: number;
}
type AnimationState = typeof INACTIVE | typeof FINISHED | ActiveState;

function iterationDuration(a: CommitAnimation): number {
  return a.duration * (a.flags & OP_ANIM_FLAG.AUTOREVERSES ? 2 : 1);
}

/** CAMediaTiming active duration: repeatDuration, else repeatCount iterations (0 counts as 1). */
function activeDuration(a: CommitAnimation): number {
  if (a.repeatDuration > 0) return a.repeatDuration;
  return iterationDuration(a) * (a.repeatCount > 0 ? a.repeatCount : 1);
}

/**
 * Local time per CAMediaTiming: (t - beginTime) * speed + timeOffset. Before the active duration the
 * animation has no effect unless its fill mode is backwards/both; after it, it is removed if
 * `removedOnCompletion`, otherwise it holds its end value under forwards/both.
 */
function animationState(a: CommitAnimation, time: number): AnimationState {
  const local = (time - a.beginTime) * a.speed + a.timeOffset;
  const active = activeDuration(a);
  const fillsBackwards = a.fillMode === OP_FILL_MODE.BACKWARDS || a.fillMode === OP_FILL_MODE.BOTH;
  const fillsForwards = a.fillMode === OP_FILL_MODE.FORWARDS || a.fillMode === OP_FILL_MODE.BOTH;
  let t: number;
  if (local < 0) {
    if (!fillsBackwards) return INACTIVE;
    t = 0;
  } else if (local >= active) {
    if ((a.flags & OP_ANIM_FLAG.REMOVED_ON_COMPLETION) || !fillsForwards) return FINISHED;
    t = active;
  } else {
    t = local;
  }
  const duration = a.duration;
  if (!(duration > 0)) return { fraction: 1, iterationTime: 0, iteration: 0 };
  const iterDuration = iterationDuration(a);
  let iteration = Math.floor(t / iterDuration);
  let within = t - iteration * iterDuration;
  if (t >= active && t > 0 && within === 0) {
    // The end of the active duration is the end of the last iteration, not the start of the next.
    iteration -= 1;
    within = iterDuration;
  }
  if ((a.flags & OP_ANIM_FLAG.AUTOREVERSES) && within > duration) within = iterDuration - within;
  return { fraction: within / duration, iterationTime: within, iteration };
}

/** WebKit UnitBezier (Source/WebCore/platform/graphics/UnitBezier.h): CAMediaTimingFunction's curve. */
export function cubicBezierEase(x: number, [x1, y1, x2, y2]: Quad): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  const epsilon = 1e-7;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const error = sampleX(t) - x;
    if (Math.abs(error) < epsilon) return sampleY(t);
    const slope = slopeX(t);
    if (Math.abs(slope) < 1e-6) break;
    t -= error / slope;
  }
  let lo = 0;
  let hi = 1;
  t = x;
  while (lo < hi) {
    const value = sampleX(t);
    if (Math.abs(value - x) < epsilon) break;
    if (x > value) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
    if (hi - lo < epsilon) break;
  }
  return sampleY(t);
}

/**
 * CASpringAnimation's damped harmonic oscillator, as WebKit's SpringSolver
 * (Source/WebCore/platform/graphics/SpringSolver.h) solves it: progress 0 -> 1 at `t` seconds for
 * mass, stiffness, damping and initial velocity (in units of the whole distance per second).
 */
export function springProgress(t: number, mass: number, stiffness: number, damping: number, initialVelocity: number): number {
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const b = (zeta * w0 - initialVelocity) / wd;
    return 1 - Math.exp(-t * zeta * w0) * (Math.cos(wd * t) + b * Math.sin(wd * t));
  }
  const b = w0 - initialVelocity;
  return 1 - (1 + b * t) * Math.exp(-t * w0);
}

/** Component slot within a field: index for VEC2/RECT components, or null for transform functions. */
function componentIndex(field: number, component: number): number | null {
  const type = FIELD_TYPE[field];
  if (type === OP_VT.VEC2) {
    if (component === OP_COMPONENT.X || component === OP_COMPONENT.WIDTH) return 0;
    if (component === OP_COMPONENT.Y || component === OP_COMPONENT.HEIGHT) return 1;
  }
  if (type === OP_VT.RECT && component <= OP_COMPONENT.HEIGHT) return component;
  return null;
}

function applyAnimation(a: CommitAnimation, state: ActiveState, model: Float64Array, out: Float64Array): void {
  const base = a.field <= MAX_FIELD_ID ? FIELD_SLOT[a.field]! : -1;
  if (base < 0) return;
  const count = FIELD_COUNT[a.field]!;
  const isTransform = FIELD_TYPE[a.field] === OP_VT.TRANSFORM3D;
  const additive = (a.flags & OP_ANIM_FLAG.ADDITIVE) !== 0;

  if (a.component !== OP_COMPONENT.ALL) {
    const index = componentIndex(a.field, a.component);
    const value = scalarAt(a, state, index === null ? transformFunctionValue(model, base, a.component) : model[base + index]!);
    if (index !== null) {
      out[base + index] = additive ? out[base + index]! + value : value;
      return;
    }
    if (!isTransform) return;
    // Transform-function key paths (transform.rotation.z, ...) animate through a CAValueFunction:
    // the function's matrix replaces the transform, or is concatenated onto it when additive.
    const matrix = transformFunctionMatrix(a.component, value);
    const current = Array.from(out.subarray(base, base + 16));
    out.set(additive ? concat3D(matrix, current) : matrix, base);
    return;
  }

  const current = Array.from(out.subarray(base, base + count));
  const value = vectorAt(a, state, Array.from(model.subarray(base, base + count)), isTransform);
  if (!additive) {
    out.set(value, base);
  } else if (isTransform) {
    out.set(concat3D(value, current), base);
  } else {
    for (let i = 0; i < count; i++) out[base + i] = current[i]! + value[i]!;
  }
}

function timedFraction(a: CommitAnimation, state: ActiveState): number {
  if (a.kind === OP_ANIM.SPRING) {
    const [mass, stiffness, damping, velocity] = a.spring;
    return springProgress(state.iterationTime, mass, stiffness, damping, velocity);
  }
  return cubicBezierEase(state.fraction, a.timing);
}

/** from/to per CABasicAnimation's rules for which of fromValue, toValue and byValue are set. */
function endpoints(a: CommitAnimation, modelValue: number[]): [number[], number[]] {
  const from = a.from ? valueComponents(a.from) : null;
  const to = a.to ? valueComponents(a.to) : null;
  const by = a.by ? valueComponents(a.by) : null;
  const add = (x: number[], y: number[]) => x.map((value, i) => value + y[i]!);
  const sub = (x: number[], y: number[]) => x.map((value, i) => value - y[i]!);
  if (from && to) return [from, to];
  if (from && by) return [from, add(from, by)];
  if (by && to) return [sub(to, by), to];
  if (from) return [from, modelValue];
  if (to) return [modelValue, to];
  if (by) return [modelValue, add(modelValue, by)];
  return [modelValue, modelValue];
}

function scalarAt(a: CommitAnimation, state: ActiveState, modelValue: number): number {
  return vectorAt(a, state, [modelValue], false)[0]!;
}

function vectorAt(a: CommitAnimation, state: ActiveState, modelValue: number[], isTransform: boolean): number[] {
  const interpolate = isTransform && modelValue.length === 16 ? interpolateTransform : lerpVector;
  if (a.kind === OP_ANIM.KEYFRAME && a.keyframes) {
    const values = a.keyframes.values.map(valueComponents);
    const result = keyframeValue(a, state, values, interpolate);
    if (a.flags & OP_ANIM_FLAG.CUMULATIVE && values.length > 1) {
      return accumulate(result, values[0]!, values[values.length - 1]!, state.iteration, isTransform);
    }
    return result;
  }
  const [from, to] = endpoints(a, modelValue);
  const result = interpolate(from, to, timedFraction(a, state));
  if (a.flags & OP_ANIM_FLAG.CUMULATIVE) return accumulate(result, from, to, state.iteration, isTransform);
  return result;
}

/** `cumulative`: each repeat starts from the previous repeat's end value. */
function accumulate(value: number[], from: number[], to: number[], iteration: number, isTransform: boolean): number[] {
  if (iteration <= 0) return value;
  if (isTransform) {
    let step = value;
    const delta = concat3D(to, invert2DOrIdentity(from));
    for (let i = 0; i < iteration; i++) step = concat3D(step, delta);
    return step;
  }
  return value.map((component, i) => component + iteration * (to[i]! - from[i]!));
}

function keyframeValue(
  a: CommitAnimation,
  state: ActiveState,
  values: number[][],
  interpolate: (x: number[], y: number[], t: number) => number[]
): number[] {
  const keyframes = a.keyframes!;
  const n = values.length;
  if (n === 0) return [];
  if (n === 1) return values[0]!;
  const progress = cubicBezierEase(state.fraction, a.timing);
  const discrete = a.calculationMode === OP_CALCULATION.DISCRETE;
  let times = keyframes.keyTimes;
  if (a.calculationMode === OP_CALCULATION.PACED || a.calculationMode === OP_CALCULATION.CUBIC_PACED) {
    // Paced: keyTimes follow the cumulative distance between values (keyTimes are ignored).
    const lengths = [0];
    for (let i = 1; i < n; i++) lengths.push(lengths[i - 1]! + distance(values[i - 1]!, values[i]!));
    const total = lengths[n - 1]!;
    times = total > 0 ? lengths.map((length) => length / total) : undefined;
  }
  if (discrete) {
    // Discrete: n values occupy n equal intervals unless keyTimes say otherwise.
    const steps = times ?? values.map((_, i) => i / n);
    let index = 0;
    for (let i = 0; i < n; i++) if (progress >= steps[i]!) index = i;
    return values[index]!;
  }
  const keyTimes = times ?? values.map((_, i) => i / (n - 1));
  let segment = 0;
  while (segment < n - 2 && progress > keyTimes[segment + 1]!) segment++;
  const start = keyTimes[segment]!;
  const end = keyTimes[segment + 1]!;
  let local = end > start ? (progress - start) / (end - start) : 1;
  local = Math.min(1, Math.max(0, local));
  const timing = keyframes.timings[segment];
  if (timing) local = cubicBezierEase(local, timing);
  if (a.calculationMode === OP_CALCULATION.CUBIC || a.calculationMode === OP_CALCULATION.CUBIC_PACED) {
    // Kochanek-Bartels with zero tension/continuity/bias (CAKeyframeAnimation defaults): Catmull-Rom.
    const p0 = values[Math.max(0, segment - 1)]!;
    const p1 = values[segment]!;
    const p2 = values[segment + 1]!;
    const p3 = values[Math.min(n - 1, segment + 2)]!;
    const t = local;
    return p1.map((_, i) => {
      const m1 = (p2[i]! - p0[i]!) / 2;
      const m2 = (p3[i]! - p1[i]!) / 2;
      const t2 = t * t;
      const t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * p1[i]! + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2[i]! + (t3 - t2) * m2;
    });
  }
  return interpolate(values[segment]!, values[segment + 1]!, local);
}

function distance(x: number[], y: number[]): number {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += (y[i]! - x[i]!) ** 2;
  return Math.sqrt(sum);
}

function lerpVector(from: number[], to: number[], t: number): number[] {
  return from.map((value, i) => value + (to[i]! - value) * t);
}

/**
 * Transform interpolation: skew-free 2D affine endpoints interpolate their decomposition
 * (translation, scale, and rotation along the shorter arc, as CA's decomposed interpolation does);
 * any other pair interpolates matrix elements.
 */
function interpolateTransform(from: number[], to: number[], t: number): number[] {
  const a = decomposeAffine(from);
  const b = decomposeAffine(to);
  if (!a || !b) return lerpVector(from, to, t);
  let delta = b.rotate - a.rotate;
  if (delta > Math.PI) delta -= 2 * Math.PI;
  if (delta < -Math.PI) delta += 2 * Math.PI;
  const rotate = a.rotate + delta * t;
  const sx = a.scaleX + (b.scaleX - a.scaleX) * t;
  const sy = a.scaleY + (b.scaleY - a.scaleY) * t;
  const tx = a.translateX + (b.translateX - a.translateX) * t;
  const ty = a.translateY + (b.translateY - a.translateY) * t;
  const cos = Math.cos(rotate);
  const sin = Math.sin(rotate);
  return [sx * cos, sx * sin, 0, 0, -sy * sin, sy * cos, 0, 0, 0, 0, 1, 0, tx, ty, 0, 1];
}

/** CATransform3DConcat(a, b): a then b (row vectors). */
function concat3D(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[r * 4 + k]! * b[k * 4 + c]!;
      out[r * 4 + c] = sum;
    }
  }
  return out;
}

function invert2DOrIdentity(m: readonly number[]): number[] {
  const affine = decomposeAffine(m);
  if (!affine) return [...IDENTITY_3D];
  const det = m[0]! * m[5]! - m[1]! * m[4]!;
  if (det === 0) return [...IDENTITY_3D];
  const a = m[5]! / det;
  const b = -m[1]! / det;
  const c = -m[4]! / det;
  const d = m[0]! / det;
  return [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, -(m[12]! * a + m[13]! * c), -(m[12]! * b + m[13]! * d), 0, 1];
}

/** CAValueFunction matrices (CATransform3DMake*) for the transform key-path components. */
function transformFunctionMatrix(component: number, value: number): number[] {
  const m = [...IDENTITY_3D];
  const cos = Math.cos(value);
  const sin = Math.sin(value);
  switch (component) {
    case OP_COMPONENT.ROTATION_X:
      m[5] = cos;
      m[6] = sin;
      m[9] = -sin;
      m[10] = cos;
      break;
    case OP_COMPONENT.ROTATION_Y:
      m[0] = cos;
      m[2] = -sin;
      m[8] = sin;
      m[10] = cos;
      break;
    case OP_COMPONENT.ROTATION_Z:
      m[0] = cos;
      m[1] = sin;
      m[4] = -sin;
      m[5] = cos;
      break;
    case OP_COMPONENT.SCALE:
      m[0] = value;
      m[5] = value;
      m[10] = value;
      break;
    case OP_COMPONENT.SCALE_X:
      m[0] = value;
      break;
    case OP_COMPONENT.SCALE_Y:
      m[5] = value;
      break;
    case OP_COMPONENT.SCALE_Z:
      m[10] = value;
      break;
    case OP_COMPONENT.TRANSLATION_X:
      m[12] = value;
      break;
    case OP_COMPONENT.TRANSLATION_Y:
      m[13] = value;
      break;
    case OP_COMPONENT.TRANSLATION_Z:
      m[14] = value;
      break;
    default:
      throw new CommitApplyError(`unknown transform component ${component}`);
  }
  return m;
}

/** The model's value of a transform function, used when an animation has only from or to. */
function transformFunctionValue(model: Float64Array, base: number, component: number): number {
  const m = (i: number) => model[base + i]!;
  switch (component) {
    case OP_COMPONENT.ROTATION_Z:
      return Math.atan2(m(1), m(0));
    case OP_COMPONENT.SCALE:
    case OP_COMPONENT.SCALE_X:
      return Math.hypot(m(0), m(1), m(2));
    case OP_COMPONENT.SCALE_Y:
      return Math.hypot(m(4), m(5), m(6));
    case OP_COMPONENT.SCALE_Z:
      return Math.hypot(m(8), m(9), m(10));
    case OP_COMPONENT.TRANSLATION_X:
      return m(12);
    case OP_COMPONENT.TRANSLATION_Y:
      return m(13);
    case OP_COMPONENT.TRANSLATION_Z:
      return m(14);
    default:
      return 0;
  }
}

