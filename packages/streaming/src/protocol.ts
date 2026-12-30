/**
 * OpenPeach CPU-Only Scene Streaming Protocol
 *
 * Streams compact scene graph diffs, native spring animation descriptors,
 * and damage rectangles instead of video frames. Enforces single-controller
 * input locking with unlimited spectator viewers.
 */

import {
  composeNodeTransform,
  getVisualRectWithAncestors,
  type AffineMatrix2D,
} from '../../core/src/scene.ts';

export type ClientRole = 'controller' | 'spectator';

export interface TapInputEvent {
  type: 'tap';
  x: number;
  y: number;
  timestampMs?: number;
  clientId?: string;
}

export interface TextInputEvent {
  type: 'text';
  testID?: string;
  value: string;
  timestampMs?: number;
  clientId?: string;
}

export interface ScrollInputEvent {
  type: 'scroll';
  testID?: string;
  x?: number;
  y?: number;
  deltaY: number;
  timestampMs?: number;
  clientId?: string;
}

export interface KeyInputEvent {
  type: 'key';
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  timestampMs?: number;
  clientId?: string;
}

export interface CompositionUpdateInputEvent {
  type: 'compositionupdate';
  value: string;
  timestampMs?: number;
  clientId?: string;
}

export interface CompositionEndInputEvent {
  type: 'compositionend';
  value: string;
  timestampMs?: number;
  clientId?: string;
}

export interface SelectionInputEvent {
  type: 'selection';
  selectionStart: number;
  selectionEnd?: number;
  timestampMs?: number;
  clientId?: string;
}

export interface BlurInputEvent {
  type: 'blur';
  timestampMs?: number;
  clientId?: string;
}

export type InputEvent =
  | TapInputEvent
  | TextInputEvent
  | KeyInputEvent
  | CompositionUpdateInputEvent
  | CompositionEndInputEvent
  | SelectionInputEvent
  | BlurInputEvent
  | ScrollInputEvent;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PresentationTransform {
  translateX: number;
  translateY: number;
  scale: number;
  opacity: number;
}

export interface SpringConfig {
  stiffness?: number;
  damping?: number;
  mass?: number;
  precision?: number;
}

export interface GlassMaterial {
  blurRadius?: number;
  tintColor?: string;
  borderHighlight?: string;
  saturation?: number;
  specularOpacity?: number;
}

export interface SerializableSceneNode {
  type: string;
  testID?: string;
  text?: string;
  placeholder?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  scrollOffset?: number;
  focused?: boolean;
  selectionStart?: number;
  selectionEnd?: number;
  caretVisible?: boolean;
  composingText?: string;
  style?: Record<string, unknown>;
  spring?: boolean | SpringConfig;
  glass?: boolean | GlassMaterial;
  modelRect?: Rect;
  presentationRect?: Rect;
  presentationTransform?: PresentationTransform;
  children: SerializableSceneNode[];
}

export interface SpringDescriptor {
  nodeKey: string;
  property: 'translateX' | 'translateY' | 'scale' | 'opacity';
  from: number;
  to: number;
  velocity: number;
  stiffness: number;
  damping: number;
  mass: number;
  precision: number;
}

export interface SceneNodePatch {
  op: 'upsert' | 'remove';
  path: string;
  /**
   * Shallow node payload without children array (children are addressed by path).
   * Under the 'keyed' path scheme, `childKeys` lists the child path segments in order.
   */
  node?: Omit<SerializableSceneNode, 'children'> & { childCount: number; childKeys?: string[] };
}

/**
 * How patch paths address children:
 * - 'positional': dot-joined child indexes ("0.2.1"); the legacy wire format.
 * - 'keyed': a child with a sibling-unique testID uses the segment `~<encoded testID>`,
 *   others fall back to their index, so inserting into a keyed list only re-sends
 *   the new child plus the parent's shallow record.
 */
export type ScenePathScheme = 'positional' | 'keyed';

export interface SceneDiffPacket {
  type: 'scene_diff';
  seq: number;
  frameNumber: number;
  displayTimestampMs: number;
  sentAtMs: number;
  sceneHash: string;
  isKeyframe: boolean;
  inMotion: boolean;
  /** Absent on legacy packets, which are positional. */
  pathScheme?: ScenePathScheme;
  patches: SceneNodePatch[];
  springs: SpringDescriptor[];
  damageRects: Rect[];
  fullScene?: SerializableSceneNode | null;
  accessibilityTree?: unknown;
}

export interface RoleAssignedMessage {
  type: 'role_assigned';
  clientId: string;
  role: ClientRole;
  controllerId: string | null;
  spectatorCount: number;
}

export interface ControllerUpdateMessage {
  type: 'controller_update';
  controllerId: string | null;
  spectatorCount: number;
}

export type HmrErrorPhase = 'resolve' | 'bundle' | 'compile' | 'evaluate' | 'render' | 'ipc';

export interface HmrUpdateMessage {
  type: 'hmr_update';
  version: number;
  changedFile: string;
  rebuildMs: number;
  bundleMs: number;
  timestampMs: number;
  statePreserved: boolean;
  diff: SceneDiffPacket;
}

export interface HmrErrorMessage {
  type: 'hmr_error';
  version: number;
  changedFile: string;
  phase: HmrErrorPhase;
  error: string;
  rebuildMs: number;
  timestampMs: number;
}

export interface TauriReloadMessage {
  type: 'tauri_reload';
  version: number;
  scope: 'rust' | 'config' | 'frontend';
  changedFile: string;
  rebuildMs: number;
  commands: string[];
  timestampMs: number;
}

export interface TauriIpcEventMessage {
  type: 'tauri_ipc_event';
  event: string;
  payload: unknown;
  windowLabel?: string;
  timestampMs: number;
}

export type ServerStreamMessage =
  | SceneDiffPacket
  | RoleAssignedMessage
  | ControllerUpdateMessage
  | HmrUpdateMessage
  | HmrErrorMessage
  | TauriReloadMessage
  | TauriIpcEventMessage
  | { type: 'input_rejected'; reason: string; controllerId: string | null }
  | { type: 'error'; message: string };

export type ClientStreamMessage =
  | { type: 'hello'; encoding?: 'json' | 'binary'; binary?: boolean }
  | { type: 'input'; event: InputEvent }
  | { type: 'claim_control'; force?: boolean }
  | { type: 'release_control' }
  | { type: 'request_keyframe' }
  | { type: 'qa_run' }
  | { type: 'reset' }
  | { type: 'go_live'; timestampMs?: number; frameNumber?: number };

const DEFAULT_SPRING_VALUES = {
  stiffness: 260,
  damping: 26,
  mass: 1,
  precision: 0.01,
};

const ANIM_PROPS: Array<keyof PresentationTransform> = [
  'translateX',
  'translateY',
  'scale',
  'opacity',
];

/**
 * Strips non-serializable callbacks (onPress, onChangeText, onScroll)
 * from a scene node tree so it can be diffed, streamed, or recorded.
 */
export function stripSceneCallbacks(node: any): SerializableSceneNode | null {
  if (!node || typeof node !== 'object') return null;
  const rawChildren = Array.isArray(node.children) ? node.children : null;
  const children: SerializableSceneNode[] = [];
  if (rawChildren) {
    for (let i = 0; i < rawChildren.length; i++) {
      const stripped = stripSceneCallbacks(rawChildren[i]);
      if (stripped !== null) children.push(stripped);
    }
  }
  const out: SerializableSceneNode = {
    type: String(node.type ?? 'View'),
    children,
  };

  if (node.testID !== undefined) out.testID = node.testID;
  if (node.text !== undefined) out.text = node.text;
  if (node.placeholder !== undefined) out.placeholder = node.placeholder;
  if (node.accessibilityLabel !== undefined) out.accessibilityLabel = node.accessibilityLabel;
  if (node.accessibilityRole !== undefined) out.accessibilityRole = node.accessibilityRole;
  if (node.scrollOffset !== undefined) out.scrollOffset = node.scrollOffset;
  if (node.focused !== undefined) out.focused = Boolean(node.focused);
  if (node.selectionStart !== undefined) out.selectionStart = node.selectionStart;
  if (node.selectionEnd !== undefined) out.selectionEnd = node.selectionEnd;
  if (node.caretVisible !== undefined) out.caretVisible = Boolean(node.caretVisible);
  if (node.composingText !== undefined) out.composingText = node.composingText;
  if (node.style !== undefined) out.style = { ...node.style };
  if (node.spring !== undefined) {
    out.spring = typeof node.spring === 'object' ? { ...node.spring } : Boolean(node.spring);
  }
  if (node.glass !== undefined) {
    out.glass = typeof node.glass === 'object' ? { ...node.glass } : Boolean(node.glass);
  }
  if (node.modelRect) {
    const r = node.modelRect;
    out.modelRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (node.presentationRect) {
    const r = node.presentationRect;
    out.presentationRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (node.presentationTransform) {
    const t = node.presentationTransform;
    out.presentationTransform = {
      translateX: t.translateX,
      translateY: t.translateY,
      scale: t.scale,
      opacity: t.opacity,
    };
  }

  return out;
}

type FlatNode = Omit<SerializableSceneNode, 'children'> & { childCount: number; childKeys?: string[] };

interface CachedSceneSnapshot {
  scene: SerializableSceneNode;
  flat: Map<string, FlatNode>;
  positions: Map<string, string>;
  visualRects: Map<string, Rect | null>;
}

const strippedNodeCache = new WeakMap<object, SerializableSceneNode>();
const keyedFlatNodeCache = new WeakMap<object, FlatNode>();
const positionalFlatNodeCache = new WeakMap<object, FlatNode>();
const selfVisualRectCache = new WeakMap<object, Rect | null>();
const subtreeHasSpringCache = new WeakMap<object, boolean>();
const keyedSnapshotCache = new WeakMap<object, CachedSceneSnapshot>();
const positionalSnapshotCache = new WeakMap<object, CachedSceneSnapshot>();
const EMPTY_CHILDREN: any[] = [];

function stripSceneCallbacksCached(node: any): SerializableSceneNode | null {
  if (!node || typeof node !== 'object') return null;
  const cached = strippedNodeCache.get(node);
  if (cached !== undefined) return cached;

  const rawChildren = Array.isArray(node.children) ? node.children : null;
  const children: SerializableSceneNode[] = [];
  let hasSpring = Boolean(node.spring);
  if (rawChildren) {
    for (let i = 0; i < rawChildren.length; i++) {
      const stripped = stripSceneCallbacksCached(rawChildren[i]);
      if (stripped !== null) {
        children.push(stripped);
        if (!hasSpring && subtreeHasSpringCache.get(stripped)) {
          hasSpring = true;
        }
      }
    }
  }

  const out: SerializableSceneNode = {
    type: String(node.type ?? 'View'),
    children,
  };

  if (node.testID !== undefined) out.testID = node.testID;
  if (node.text !== undefined) out.text = node.text;
  if (node.placeholder !== undefined) out.placeholder = node.placeholder;
  if (node.accessibilityLabel !== undefined) out.accessibilityLabel = node.accessibilityLabel;
  if (node.accessibilityRole !== undefined) out.accessibilityRole = node.accessibilityRole;
  if (node.scrollOffset !== undefined) out.scrollOffset = node.scrollOffset;
  if (node.focused !== undefined) out.focused = Boolean(node.focused);
  if (node.selectionStart !== undefined) out.selectionStart = node.selectionStart;
  if (node.selectionEnd !== undefined) out.selectionEnd = node.selectionEnd;
  if (node.caretVisible !== undefined) out.caretVisible = Boolean(node.caretVisible);
  if (node.composingText !== undefined) out.composingText = node.composingText;
  if (node.style !== undefined) out.style = { ...node.style };
  if (node.spring !== undefined) {
    out.spring = typeof node.spring === 'object' ? { ...node.spring } : Boolean(node.spring);
  }
  if (node.glass !== undefined) {
    out.glass = typeof node.glass === 'object' ? { ...node.glass } : Boolean(node.glass);
  }
  if (node.modelRect) {
    const r = node.modelRect;
    out.modelRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (node.presentationRect) {
    const r = node.presentationRect;
    out.presentationRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (node.presentationTransform) {
    const t = node.presentationTransform;
    out.presentationTransform = {
      translateX: t.translateX,
      translateY: t.translateY,
      scale: t.scale,
      opacity: t.opacity,
    };
  }

  strippedNodeCache.set(node, out);
  strippedNodeCache.set(out, out);
  subtreeHasSpringCache.set(node, hasSpring);
  subtreeHasSpringCache.set(out, hasSpring);
  return out;
}

function encodeTestIdSegment(testID: string): string {
  for (let i = 0; i < testID.length; i++) {
    const c = testID.charCodeAt(i);
    const safe =
      (c >= 48 && c <= 57) || // 0-9
      (c >= 65 && c <= 90) || // A-Z
      (c >= 97 && c <= 122) || // a-z
      c === 45 || // -
      c === 95; // _
    if (!safe) {
      return `~${encodeURIComponent(testID).replace(/\./g, '%2E')}`;
    }
  }
  return `~${testID}`;
}

function childSegments(children: ArrayLike<{ testID?: string }>, scheme: ScenePathScheme): string[] {
  const len = children.length;
  if (len === 0) return [];
  if (scheme === 'positional') {
    const out = new Array<string>(len);
    for (let i = 0; i < len; i++) out[i] = String(i);
    return out;
  }
  if (len === 1) {
    const tid = children[0].testID;
    return [tid !== undefined ? encodeTestIdSegment(tid) : '0'];
  }
  if (len === 2) {
    const t0 = children[0].testID;
    const t1 = children[1].testID;
    if (t0 !== undefined && t0 === t1) return ['0', '1'];
    return [
      t0 !== undefined ? encodeTestIdSegment(t0) : '0',
      t1 !== undefined ? encodeTestIdSegment(t1) : '1',
    ];
  }
  let counts: Map<string, number> | null = null;
  for (let i = 0; i < len; i++) {
    const tid = children[i].testID;
    if (tid !== undefined) {
      if (!counts) counts = new Map<string, number>();
      counts.set(tid, (counts.get(tid) ?? 0) + 1);
    }
  }
  const out = new Array<string>(len);
  if (!counts) {
    for (let i = 0; i < len; i++) out[i] = String(i);
    return out;
  }
  for (let i = 0; i < len; i++) {
    const tid = children[i].testID;
    out[i] = tid !== undefined && counts.get(tid) === 1 ? encodeTestIdSegment(tid) : String(i);
  }
  return out;
}

function toFlatNode(node: SerializableSceneNode, scheme: ScenePathScheme): FlatNode {
  const cache = scheme === 'keyed' ? keyedFlatNodeCache : positionalFlatNodeCache;
  const cached = cache.get(node);
  if (cached !== undefined) return cached;

  const flat: FlatNode = {
    type: node.type,
    childCount: node.children.length,
  };
  if (scheme === 'keyed') {
    flat.childKeys = childSegments(node.children, 'keyed');
  }
  if (node.testID !== undefined) flat.testID = node.testID;
  if (node.text !== undefined) flat.text = node.text;
  if (node.placeholder !== undefined) flat.placeholder = node.placeholder;
  if (node.accessibilityLabel !== undefined) flat.accessibilityLabel = node.accessibilityLabel;
  if (node.accessibilityRole !== undefined) flat.accessibilityRole = node.accessibilityRole;
  if (node.scrollOffset !== undefined) flat.scrollOffset = node.scrollOffset;
  if (node.focused !== undefined) flat.focused = node.focused;
  if (node.selectionStart !== undefined) flat.selectionStart = node.selectionStart;
  if (node.selectionEnd !== undefined) flat.selectionEnd = node.selectionEnd;
  if (node.caretVisible !== undefined) flat.caretVisible = node.caretVisible;
  if (node.composingText !== undefined) flat.composingText = node.composingText;
  if (node.style !== undefined) flat.style = node.style;
  if (node.spring !== undefined) flat.spring = node.spring;
  if (node.glass !== undefined) flat.glass = node.glass;
  if (node.modelRect !== undefined) flat.modelRect = node.modelRect;
  if (node.presentationRect !== undefined) flat.presentationRect = node.presentationRect;
  if (node.presentationTransform !== undefined) flat.presentationTransform = node.presentationTransform;

  cache.set(node, flat);
  return flat;
}

/**
 * Flattens a scene into path -> shallow node records. When `positions` is given it
 * receives path -> positional path, the key FrameLoop uses for testID-less springs.
 * When `visualRects` is given it receives path -> on-screen AABB, which includes every
 * ancestor's presentation transform (children are laid out in root space but drawn under it).
 */
function flattenScene(
  node: SerializableSceneNode | null,
  scheme: ScenePathScheme,
  path = '0',
  out = new Map<string, FlatNode>(),
  positions?: Map<string, string>,
  positionalPath = '0',
  visualRects?: Map<string, Rect | null>,
  parentMatrix: AffineMatrix2D | null = null
): Map<string, FlatNode> {
  if (!node) return out;
  if (positions && node.spring && node.testID === undefined) {
    positions.set(path, positionalPath);
  }
  if (visualRects) {
    if (node.presentationRect || node.modelRect) {
      if (parentMatrix === null) {
        let vr = selfVisualRectCache.get(node);
        if (vr === undefined) {
          vr = getVisualRectWithAncestors(node, null);
          selfVisualRectCache.set(node, vr);
        }
        visualRects.set(path, vr);
      } else {
        visualRects.set(path, getVisualRectWithAncestors(node, parentMatrix));
      }
    } else {
      visualRects.set(path, null);
    }
  }
  const flat = toFlatNode(node, scheme);
  out.set(path, flat);
  const children = node.children;
  const len = children.length;
  if (len === 0) return out;
  const childMatrix = visualRects ? composeNodeTransform(node, parentMatrix) : null;
  const childKeys = flat.childKeys;
  const trackPos = Boolean(positions && scheme === 'keyed');
  for (let i = 0; i < len; i++) {
    const seg = childKeys ? childKeys[i] : String(i);
    const childPath = `${path}.${seg}`;
    flattenScene(
      children[i],
      scheme,
      childPath,
      out,
      positions,
      trackPos ? `${positionalPath}.${i}` : childPath,
      visualRects,
      childMatrix
    );
  }
  return out;
}

function getOrBuildSnapshot(raw: any, scheme: ScenePathScheme): CachedSceneSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const snapshotCache = scheme === 'keyed' ? keyedSnapshotCache : positionalSnapshotCache;
  const cached = snapshotCache.get(raw);
  if (cached !== undefined) return cached;

  const scene = stripSceneCallbacksCached(raw);
  if (!scene) return null;

  const flat = new Map<string, FlatNode>();
  const positions = new Map<string, string>();
  const visualRects = new Map<string, Rect | null>();
  flattenScene(scene, scheme, '0', flat, positions, '0', visualRects, null);

  const snapshot: CachedSceneSnapshot = { scene, flat, positions, visualRects };
  snapshotCache.set(raw, snapshot);
  snapshotCache.set(scene, snapshot);
  return snapshot;
}

/** Fast recursive structural equality with reference-identity short-circuiting and zero string allocation. */
function fastEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!fastEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  let aCount = 0;
  for (const key in ao) {
    const av = ao[key];
    if (av === undefined) continue;
    aCount += 1;
    if (!fastEqual(av, bo[key])) return false;
  }
  let bCount = 0;
  for (const key in bo) {
    if (bo[key] !== undefined) bCount += 1;
  }
  return aCount === bCount;
}

function rectEqual(a: Rect | null | undefined, b: Rect | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function transformEqual(
  a: PresentationTransform | undefined,
  b: PresentationTransform | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.translateX === b.translateX &&
    a.translateY === b.translateY &&
    a.scale === b.scale &&
    a.opacity === b.opacity
  );
}

function stringArrayEqual(a: string[] | undefined, b: string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function flatNodeEqual(a: FlatNode, b: FlatNode): boolean {
  if (a === b) return true;
  return (
    a.type === b.type &&
    a.childCount === b.childCount &&
    a.testID === b.testID &&
    a.text === b.text &&
    a.placeholder === b.placeholder &&
    a.accessibilityLabel === b.accessibilityLabel &&
    a.accessibilityRole === b.accessibilityRole &&
    a.scrollOffset === b.scrollOffset &&
    a.focused === b.focused &&
    a.selectionStart === b.selectionStart &&
    a.selectionEnd === b.selectionEnd &&
    a.caretVisible === b.caretVisible &&
    a.composingText === b.composingText &&
    rectEqual(a.modelRect, b.modelRect) &&
    rectEqual(a.presentationRect, b.presentationRect) &&
    transformEqual(a.presentationTransform, b.presentationTransform) &&
    stringArrayEqual(a.childKeys, b.childKeys) &&
    fastEqual(a.spring, b.spring) &&
    fastEqual(a.glass, b.glass) &&
    fastEqual(a.style, b.style)
  );
}

const MERGE_DAMAGE_SMALL_THRESHOLD = 16;

interface WorkRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  area: number;
}

function mergeDamageRectsSmall(rects: Rect[]): Rect[] {
  const len = rects.length;
  const out: Rect[] = [];
  for (let rIdx = 0; rIdx < len; rIdx++) {
    const r = rects[rIdx];
    if (r.width <= 0 || r.height <= 0) continue;
    let cx1 = r.x;
    let cy1 = r.y;
    let cx2 = cx1 + r.width;
    let cy2 = cy1 + r.height;
    let cArea = r.width * r.height;
    let contained = false;
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < out.length; i++) {
        const other = out[i];
        const ox1 = other.x;
        const oy1 = other.y;
        const ox2 = ox1 + other.width;
        const oy2 = oy1 + other.height;
        // Fast non-overlap reject
        if (cx2 <= ox1 || ox2 <= cx1 || cy2 <= oy1 || oy2 <= cy1) continue;
        // Current fully contained in other -> discard current
        if (cx1 >= ox1 && cy1 >= oy1 && cx2 <= ox2 && cy2 <= oy2) {
          contained = true;
          merged = false;
          break;
        }
        // Other fully contained in current -> drop other without expanding current
        if (ox1 >= cx1 && oy1 >= cy1 && ox2 <= cx2 && oy2 <= cy2) {
          const last = out.length - 1;
          if (i !== last) out[i] = out[last];
          out.pop();
          i--;
          continue;
        }
        const ux1 = cx1 < ox1 ? cx1 : ox1;
        const uy1 = cy1 < oy1 ? cy1 : oy1;
        const ux2 = cx2 > ox2 ? cx2 : ox2;
        const uy2 = cy2 > oy2 ? cy2 : oy2;
        const uArea = (ux2 - ux1) * (uy2 - uy1);
        const oArea = other.width * other.height;
        if (uArea <= cArea + oArea) {
          const last = out.length - 1;
          if (i !== last) out[i] = out[last];
          out.pop();
          cx1 = ux1;
          cy1 = uy1;
          cx2 = ux2;
          cy2 = uy2;
          cArea = uArea;
          merged = true;
          break;
        }
      }
    }
    if (!contained) {
      out.push({ x: cx1, y: cy1, width: cx2 - cx1, height: cy2 - cy1 });
    }
  }
  return out;
}

/**
 * Merges contained and overlapping damage rects. Two overlapping rects are
 * replaced by their union only when the union repaints no more area than the
 * two rects painted separately (so L-shaped neighbours are kept apart).
 *
 * Uses a fast direct path for small arrays (<= 16 rects) and a y-sorted
 * sweep-line active-window merger in O(N log N) for larger frames.
 */
export function mergeDamageRects(rects: Rect[]): Rect[] {
  const len = rects.length;
  if (len === 0) return [];
  if (len <= MERGE_DAMAGE_SMALL_THRESHOLD) {
    return mergeDamageRectsSmall(rects);
  }

  const sorted: WorkRect[] = [];
  for (let i = 0; i < len; i++) {
    const r = rects[i];
    if (r.width <= 0 || r.height <= 0) continue;
    sorted.push({
      x1: r.x,
      y1: r.y,
      x2: r.x + r.width,
      y2: r.y + r.height,
      area: r.width * r.height,
    });
  }
  const n = sorted.length;
  if (n === 0) return [];
  if (n <= MERGE_DAMAGE_SMALL_THRESHOLD) {
    return mergeDamageRectsSmall(rects);
  }

  sorted.sort((a, b) => (a.y1 !== b.y1 ? a.y1 - b.y1 : a.x1 - b.x1));

  const out: Rect[] = [];
  const active: WorkRect[] = [];
  let maxRetiredY2 = -Infinity;

  for (let rIdx = 0; rIdx < n; rIdx++) {
    const cur = sorted[rIdx];
    let cx1 = cur.x1;
    let cy1 = cur.y1;
    let cx2 = cur.x2;
    let cy2 = cur.y2;
    let cArea = cur.area;
    const origY1 = cy1;

    // Retire active rects strictly above cur.y1 (a.y2 <= cur.y1)
    let write = 0;
    for (let i = 0; i < active.length; i++) {
      const a = active[i];
      if (a.y2 <= cy1) {
        out.push({ x: a.x1, y: a.y1, width: a.x2 - a.x1, height: a.y2 - a.y1 });
        if (a.y2 > maxRetiredY2) maxRetiredY2 = a.y2;
      } else {
        active[write++] = a;
      }
    }
    active.length = write;

    let contained = false;
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < active.length; i++) {
        const other = active[i];
        const ox1 = other.x1;
        const oy1 = other.y1;
        const ox2 = other.x2;
        const oy2 = other.y2;
        // Fast non-overlap reject
        if (cx2 <= ox1 || ox2 <= cx1 || cy2 <= oy1 || oy2 <= cy1) continue;
        // Current fully contained in other -> discard current
        if (cx1 >= ox1 && cy1 >= oy1 && cx2 <= ox2 && cy2 <= oy2) {
          contained = true;
          merged = false;
          break;
        }
        // Other fully contained in current -> drop other without expanding current
        if (ox1 >= cx1 && oy1 >= cy1 && ox2 <= cx2 && oy2 <= cy2) {
          const last = active.length - 1;
          if (i !== last) active[i] = active[last];
          active.pop();
          i--;
          continue;
        }
        const ux1 = cx1 < ox1 ? cx1 : ox1;
        const uy1 = cy1 < oy1 ? cy1 : oy1;
        const ux2 = cx2 > ox2 ? cx2 : ox2;
        const uy2 = cy2 > oy2 ? cy2 : oy2;
        const uArea = (ux2 - ux1) * (uy2 - uy1);
        if (uArea <= cArea + other.area) {
          const last = active.length - 1;
          if (i !== last) active[i] = active[last];
          active.pop();
          cx1 = ux1;
          cy1 = uy1;
          cx2 = ux2;
          cy2 = uy2;
          cArea = uArea;
          merged = true;
          break;
        }
      }

      // Corner case: if a merge with a tall active rect lowered cy1 below origY1
      // and into retired y-range, check retired rects so no merge/containment is missed.
      if (!merged && !contained && cy1 < origY1 && cy1 < maxRetiredY2) {
        for (let i = out.length - 1; i >= 0; i--) {
          const other = out[i];
          const ox1 = other.x;
          const oy1 = other.y;
          const ox2 = ox1 + other.width;
          const oy2 = oy1 + other.height;
          if (cx2 <= ox1 || ox2 <= cx1 || cy2 <= oy1 || oy2 <= cy1) continue;
          if (cx1 >= ox1 && cy1 >= oy1 && cx2 <= ox2 && cy2 <= oy2) {
            contained = true;
            merged = false;
            break;
          }
          if (ox1 >= cx1 && oy1 >= cy1 && ox2 <= cx2 && oy2 <= cy2) {
            const last = out.length - 1;
            if (i !== last) out[i] = out[last];
            out.pop();
            continue;
          }
          const ux1 = cx1 < ox1 ? cx1 : ox1;
          const uy1 = cy1 < oy1 ? cy1 : oy1;
          const ux2 = cx2 > ox2 ? cx2 : ox2;
          const uy2 = cy2 > oy2 ? cy2 : oy2;
          const uArea = (ux2 - ux1) * (uy2 - uy1);
          const oArea = other.width * other.height;
          if (uArea <= cArea + oArea) {
            const last = out.length - 1;
            if (i !== last) out[i] = out[last];
            out.pop();
            cx1 = ux1;
            cy1 = uy1;
            cx2 = ux2;
            cy2 = uy2;
            cArea = uArea;
            merged = true;
            break;
          }
        }
      }
    }

    if (!contained) {
      cur.x1 = cx1;
      cur.y1 = cy1;
      cur.x2 = cx2;
      cur.y2 = cy2;
      cur.area = cArea;
      active.push(cur);
    }
  }

  for (let i = 0; i < active.length; i++) {
    const a = active[i];
    out.push({ x: a.x1, y: a.y1, width: a.x2 - a.x1, height: a.y2 - a.y1 });
  }
  return out;
}

function isIdentityMatrix(m: AffineMatrix2D): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 0 && m[4] === 1 && m[5] === 0;
}

function affineMatricesEqual(a: AffineMatrix2D | null, b: AffineMatrix2D | null): boolean {
  if (a === b) return true;
  if (a === null) return isIdentityMatrix(b!);
  if (b === null) return isIdentityMatrix(a);
  return (
    a[0] === b[0] &&
    a[1] === b[1] &&
    a[2] === b[2] &&
    a[3] === b[3] &&
    a[4] === b[4] &&
    a[5] === b[5]
  );
}

function subtreeHasSpring(node: any): boolean {
  if (!node || typeof node !== 'object') return false;
  if (node.spring) return true;
  const rawChildren = node.children;
  if (!Array.isArray(rawChildren) || rawChildren.length === 0) return false;
  const cached = subtreeHasSpringCache.get(node);
  if (cached !== undefined) return cached;
  let has = false;
  for (let i = 0; i < rawChildren.length; i++) {
    if (subtreeHasSpring(rawChildren[i])) {
      has = true;
      break;
    }
  }
  subtreeHasSpringCache.set(node, has);
  return has;
}

function getValidChildren(raw: any): any[] {
  const rawChildren = raw.children;
  if (!Array.isArray(rawChildren) || rawChildren.length === 0) return EMPTY_CHILDREN;
  for (let i = 0; i < rawChildren.length; i++) {
    const c = rawChildren[i];
    if (!c || typeof c !== 'object') {
      const filtered: any[] = [];
      for (let j = 0; j < rawChildren.length; j++) {
        const item = rawChildren[j];
        if (item && typeof item === 'object') filtered.push(item);
      }
      return filtered;
    }
  }
  return rawChildren;
}

function toFlatNodeFromRaw(
  raw: any,
  validChildren: any[],
  scheme: ScenePathScheme,
  reusableChildKeys?: string[]
): FlatNode {
  const cache = scheme === 'keyed' ? keyedFlatNodeCache : positionalFlatNodeCache;
  const cached = cache.get(raw);
  if (cached !== undefined) return cached;

  const stripped = strippedNodeCache.get(raw);
  if (stripped !== undefined) {
    const flat = toFlatNode(stripped, scheme);
    cache.set(raw, flat);
    return flat;
  }

  const flat: FlatNode = {
    type: String(raw.type ?? 'View'),
    childCount: validChildren.length,
  };
  if (scheme === 'keyed') {
    flat.childKeys = reusableChildKeys ?? childSegments(validChildren, 'keyed');
  }
  if (raw.testID !== undefined) flat.testID = raw.testID;
  if (raw.text !== undefined) flat.text = raw.text;
  if (raw.placeholder !== undefined) flat.placeholder = raw.placeholder;
  if (raw.accessibilityLabel !== undefined) flat.accessibilityLabel = raw.accessibilityLabel;
  if (raw.accessibilityRole !== undefined) flat.accessibilityRole = raw.accessibilityRole;
  if (raw.scrollOffset !== undefined) flat.scrollOffset = raw.scrollOffset;
  if (raw.focused !== undefined) flat.focused = Boolean(raw.focused);
  if (raw.selectionStart !== undefined) flat.selectionStart = raw.selectionStart;
  if (raw.selectionEnd !== undefined) flat.selectionEnd = raw.selectionEnd;
  if (raw.caretVisible !== undefined) flat.caretVisible = Boolean(raw.caretVisible);
  if (raw.composingText !== undefined) flat.composingText = raw.composingText;
  if (raw.style !== undefined) flat.style = { ...raw.style };
  if (raw.spring !== undefined) {
    flat.spring = typeof raw.spring === 'object' ? { ...raw.spring } : Boolean(raw.spring);
  }
  if (raw.glass !== undefined) {
    flat.glass = typeof raw.glass === 'object' ? { ...raw.glass } : Boolean(raw.glass);
  }
  if (raw.modelRect) {
    const r = raw.modelRect;
    flat.modelRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (raw.presentationRect) {
    const r = raw.presentationRect;
    flat.presentationRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (raw.presentationTransform) {
    const t = raw.presentationTransform;
    flat.presentationTransform = {
      translateX: t.translateX,
      translateY: t.translateY,
      scale: t.scale,
      opacity: t.opacity,
    };
  }

  cache.set(raw, flat);
  return flat;
}

function getVisualRectFast(raw: any, parentMatrix: AffineMatrix2D | null): Rect | null {
  if (!raw.presentationRect && !raw.modelRect) return null;
  if (parentMatrix === null) {
    let vr = selfVisualRectCache.get(raw);
    if (vr === undefined) {
      vr = getVisualRectWithAncestors(raw, null);
      selfVisualRectCache.set(raw, vr);
    }
    return vr;
  }
  return getVisualRectWithAncestors(raw, parentMatrix);
}

function collectSpringsForNode(
  prevFlat: FlatNode | undefined,
  nextFlat: FlatNode,
  positionalPath: string,
  springs: SpringDescriptor[],
  springStates: EncodeDiffOptions['springStates']
): boolean {
  let movingAny = false;
  const cfg =
    typeof nextFlat.spring === 'object'
      ? { ...DEFAULT_SPRING_VALUES, ...nextFlat.spring }
      : DEFAULT_SPRING_VALUES;
  const keyBase = nextFlat.testID ?? positionalPath;

  for (let pIdx = 0; pIdx < ANIM_PROPS.length; pIdx++) {
    const prop = ANIM_PROPS[pIdx];
    const prevVal = prevFlat?.presentationTransform?.[prop];
    const nextVal = nextFlat.presentationTransform?.[prop];
    const targetStyleVal =
      (nextFlat.style?.[prop] as number | undefined) ??
      (prop === 'scale' || prop === 'opacity' ? 1 : 0);

    const springState = springStates?.get(`${keyBase}:${prop}`);
    const velocity = springState?.velocity ?? 0;
    const moving =
      (prevVal !== undefined && nextVal !== undefined && Math.abs(nextVal - prevVal) > 0.0005) ||
      (nextVal !== undefined && Math.abs(nextVal - targetStyleVal) > cfg.precision) ||
      Math.abs(velocity) > cfg.precision;

    if (moving) {
      movingAny = true;
      springs.push({
        nodeKey: keyBase,
        property: prop,
        from: prevVal ?? nextVal ?? targetStyleVal,
        to: targetStyleVal,
        velocity: Math.round(velocity * 1000) / 1000,
        stiffness: cfg.stiffness,
        damping: cfg.damping,
        mass: cfg.mass,
        precision: cfg.precision,
      });
    }
  }
  return movingAny;
}

function walkSpringsOnly(
  node: any,
  scheme: ScenePathScheme,
  positionalPath: string,
  springs: SpringDescriptor[],
  springStates: EncodeDiffOptions['springStates']
): boolean {
  let inMotion = false;
  const children = getValidChildren(node);
  if (node.spring) {
    const flat = toFlatNodeFromRaw(node, children, scheme);
    if (collectSpringsForNode(flat, flat, positionalPath, springs, springStates)) {
      inMotion = true;
    }
  }
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (subtreeHasSpring(child)) {
      if (walkSpringsOnly(child, scheme, `${positionalPath}.${i}`, springs, springStates)) {
        inMotion = true;
      }
    }
  }
  return inMotion;
}

function emitAddedSubtree(
  nextRaw: any,
  scheme: ScenePathScheme,
  path: string,
  positionalPath: string,
  nextParentMatrix: AffineMatrix2D | null,
  upserts: SceneNodePatch[],
  springs: SpringDescriptor[],
  rawDamage: Rect[],
  springStates: EncodeDiffOptions['springStates']
): boolean {
  let inMotion = false;
  const nextChildren = getValidChildren(nextRaw);
  const nextFlat = toFlatNodeFromRaw(nextRaw, nextChildren, scheme);
  upserts.push({ op: 'upsert', path, node: nextFlat });

  const nextRect = getVisualRectFast(nextRaw, nextParentMatrix);
  if (nextRect) rawDamage.push(nextRect);

  if (nextFlat.spring) {
    if (collectSpringsForNode(undefined, nextFlat, positionalPath, springs, springStates)) {
      inMotion = true;
    }
  }

  const len = nextChildren.length;
  if (len === 0) return inMotion;

  const nextChildMatrix = composeNodeTransform(nextRaw, nextParentMatrix);
  const childKeys = nextFlat.childKeys;
  const trackPos = scheme === 'keyed';
  for (let i = 0; i < len; i++) {
    const seg = childKeys ? childKeys[i] : String(i);
    const childPath = `${path}.${seg}`;
    const childPos = trackPos ? `${positionalPath}.${i}` : childPath;
    if (
      emitAddedSubtree(
        nextChildren[i],
        scheme,
        childPath,
        childPos,
        nextChildMatrix,
        upserts,
        springs,
        rawDamage,
        springStates
      )
    ) {
      inMotion = true;
    }
  }
  return inMotion;
}

function emitRemovedSubtree(
  prevRaw: any,
  scheme: ScenePathScheme,
  path: string,
  prevParentMatrix: AffineMatrix2D | null,
  removals: SceneNodePatch[],
  rawDamage: Rect[]
): void {
  removals.push({ op: 'remove', path });
  const prevRect = getVisualRectFast(prevRaw, prevParentMatrix);
  if (prevRect) rawDamage.push(prevRect);

  const prevChildren = getValidChildren(prevRaw);
  const len = prevChildren.length;
  if (len === 0) return;

  const prevChildMatrix = composeNodeTransform(prevRaw, prevParentMatrix);
  const childKeys =
    scheme === 'keyed' ? toFlatNodeFromRaw(prevRaw, prevChildren, scheme).childKeys : undefined;
  for (let i = 0; i < len; i++) {
    const seg = childKeys ? childKeys[i] : String(i);
    emitRemovedSubtree(
      prevChildren[i],
      scheme,
      `${path}.${seg}`,
      prevChildMatrix,
      removals,
      rawDamage
    );
  }
}

function diffNodes(
  prevRaw: any,
  nextRaw: any,
  scheme: ScenePathScheme,
  path: string,
  positionalPath: string,
  prevParentMatrix: AffineMatrix2D | null,
  nextParentMatrix: AffineMatrix2D | null,
  upserts: SceneNodePatch[],
  removals: SceneNodePatch[],
  springs: SpringDescriptor[],
  rawDamage: Rect[],
  springStates: EncodeDiffOptions['springStates']
): boolean {
  // Fast reference-pruned short-circuit for structurally shared subtrees
  if (prevRaw === nextRaw) {
    if (affineMatricesEqual(prevParentMatrix, nextParentMatrix)) {
      if (!subtreeHasSpring(nextRaw)) return false;
      return walkSpringsOnly(nextRaw, scheme, positionalPath, springs, springStates);
    }

    // Same node reference, but an ancestor transform changed -> emit damage rects (no upsert patch)
    let inMotion = false;
    const prevRect = getVisualRectFast(prevRaw, prevParentMatrix);
    const nextRect = getVisualRectFast(nextRaw, nextParentMatrix);
    if (!rectEqual(prevRect, nextRect)) {
      if (nextRect) rawDamage.push(nextRect);
      if (prevRect) rawDamage.push(prevRect);
    }
    const children = getValidChildren(nextRaw);
    if (nextRaw.spring) {
      const flat = toFlatNodeFromRaw(nextRaw, children, scheme);
      if (collectSpringsForNode(flat, flat, positionalPath, springs, springStates)) {
        inMotion = true;
      }
    }
    if (children.length > 0) {
      const prevChildMatrix = composeNodeTransform(prevRaw, prevParentMatrix);
      const nextChildMatrix = composeNodeTransform(nextRaw, nextParentMatrix);
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        const childPos = subtreeHasSpring(child) ? `${positionalPath}.${i}` : positionalPath;
        if (
          diffNodes(
            child,
            child,
            scheme,
            path,
            childPos,
            prevChildMatrix,
            nextChildMatrix,
            upserts,
            removals,
            springs,
            rawDamage,
            springStates
          )
        ) {
          inMotion = true;
        }
      }
    }
    return inMotion;
  }

  let inMotion = false;
  const prevChildren = getValidChildren(prevRaw);
  const nextChildren = getValidChildren(nextRaw);
  const prevFlat = toFlatNodeFromRaw(prevRaw, prevChildren, scheme);

  // Reuse prevFlat.childKeys when all direct children have identical testIDs in order
  let reusableChildKeys: string[] | undefined;
  if (
    scheme === 'keyed' &&
    prevFlat.childKeys !== undefined &&
    !keyedFlatNodeCache.has(nextRaw) &&
    prevChildren.length === nextChildren.length
  ) {
    if (prevChildren === nextChildren) {
      reusableChildKeys = prevFlat.childKeys;
    } else {
      let allSameTestId = true;
      for (let i = 0; i < prevChildren.length; i++) {
        const pc = prevChildren[i];
        const nc = nextChildren[i];
        if (pc !== nc && pc.testID !== nc.testID) {
          allSameTestId = false;
          break;
        }
      }
      if (allSameTestId) {
        reusableChildKeys = prevFlat.childKeys;
      }
    }
  }

  const nextFlat = toFlatNodeFromRaw(nextRaw, nextChildren, scheme, reusableChildKeys);
  const changed = !flatNodeEqual(prevFlat, nextFlat);
  const prevRect = getVisualRectFast(prevRaw, prevParentMatrix);
  const nextRect = getVisualRectFast(nextRaw, nextParentMatrix);
  const movedByAncestor = !changed && !rectEqual(prevRect, nextRect);

  if (changed) {
    upserts.push({ op: 'upsert', path, node: nextFlat });
    if (prevFlat.scrollOffset !== nextFlat.scrollOffset) {
      inMotion = true;
    }
  }
  if (changed || movedByAncestor) {
    if (nextRect) rawDamage.push(nextRect);
    if (prevRect && !rectEqual(prevRect, nextRect)) rawDamage.push(prevRect);
  }
  if (nextFlat.spring) {
    if (collectSpringsForNode(prevFlat, nextFlat, positionalPath, springs, springStates)) {
      inMotion = true;
    }
  }

  const prevLen = prevChildren.length;
  const nextLen = nextChildren.length;
  if (prevLen === 0 && nextLen === 0) return inMotion;

  const prevChildMatrix = composeNodeTransform(prevRaw, prevParentMatrix);
  const nextChildMatrix = composeNodeTransform(nextRaw, nextParentMatrix);
  const sameChildMatrix = affineMatricesEqual(prevChildMatrix, nextChildMatrix);

  if (prevChildren === nextChildren) {
    if (sameChildMatrix) {
      for (let i = 0; i < nextLen; i++) {
        const child = nextChildren[i];
        if (subtreeHasSpring(child)) {
          if (walkSpringsOnly(child, scheme, `${positionalPath}.${i}`, springs, springStates)) {
            inMotion = true;
          }
        }
      }
      return inMotion;
    }
    for (let i = 0; i < nextLen; i++) {
      const child = nextChildren[i];
      const childPos = subtreeHasSpring(child) ? `${positionalPath}.${i}` : positionalPath;
      if (
        diffNodes(
          child,
          child,
          scheme,
          path,
          childPos,
          prevChildMatrix,
          nextChildMatrix,
          upserts,
          removals,
          springs,
          rawDamage,
          springStates
        )
      ) {
        inMotion = true;
      }
    }
    return inMotion;
  }

  if (scheme === 'positional') {
    const minLen = prevLen < nextLen ? prevLen : nextLen;
    for (let i = 0; i < minLen; i++) {
      const pc = prevChildren[i];
      const nc = nextChildren[i];
      if (pc === nc && sameChildMatrix && !subtreeHasSpring(nc)) continue;
      const childPath = `${path}.${i}`;
      if (
        diffNodes(
          pc,
          nc,
          scheme,
          childPath,
          childPath,
          prevChildMatrix,
          nextChildMatrix,
          upserts,
          removals,
          springs,
          rawDamage,
          springStates
        )
      ) {
        inMotion = true;
      }
    }
    for (let i = minLen; i < nextLen; i++) {
      const childPath = `${path}.${i}`;
      if (
        emitAddedSubtree(
          nextChildren[i],
          scheme,
          childPath,
          childPath,
          nextChildMatrix,
          upserts,
          springs,
          rawDamage,
          springStates
        )
      ) {
        inMotion = true;
      }
    }
    for (let i = minLen; i < prevLen; i++) {
      emitRemovedSubtree(
        prevChildren[i],
        scheme,
        `${path}.${i}`,
        prevChildMatrix,
        removals,
        rawDamage
      );
    }
    return inMotion;
  }

  // Keyed path scheme
  const prevKeys = prevFlat.childKeys!;
  const nextKeys = nextFlat.childKeys!;

  if (prevKeys === nextKeys) {
    for (let i = 0; i < nextLen; i++) {
      const pc = prevChildren[i];
      const nc = nextChildren[i];
      if (pc === nc && sameChildMatrix && !subtreeHasSpring(nc)) continue;
      const childPath = `${path}.${nextKeys[i]}`;
      const childPos = `${positionalPath}.${i}`;
      if (
        diffNodes(
          pc,
          nc,
          scheme,
          childPath,
          childPos,
          prevChildMatrix,
          nextChildMatrix,
          upserts,
          removals,
          springs,
          rawDamage,
          springStates
        )
      ) {
        inMotion = true;
      }
    }
    return inMotion;
  }

  const prevByKey = new Map<string, any>();
  for (let i = 0; i < prevLen; i++) {
    prevByKey.set(prevKeys[i], prevChildren[i]);
  }

  for (let i = 0; i < nextLen; i++) {
    const seg = nextKeys[i];
    const nc = nextChildren[i];
    const pc = prevByKey.get(seg);
    if (pc !== undefined) {
      prevByKey.delete(seg);
      if (pc === nc && sameChildMatrix && !subtreeHasSpring(nc)) continue;
      const childPath = `${path}.${seg}`;
      const childPos = `${positionalPath}.${i}`;
      if (
        diffNodes(
          pc,
          nc,
          scheme,
          childPath,
          childPos,
          prevChildMatrix,
          nextChildMatrix,
          upserts,
          removals,
          springs,
          rawDamage,
          springStates
        )
      ) {
        inMotion = true;
      }
    } else {
      const childPath = `${path}.${seg}`;
      const childPos = `${positionalPath}.${i}`;
      if (
        emitAddedSubtree(
          nc,
          scheme,
          childPath,
          childPos,
          nextChildMatrix,
          upserts,
          springs,
          rawDamage,
          springStates
        )
      ) {
        inMotion = true;
      }
    }
  }

  if (prevByKey.size > 0) {
    for (const [seg, pc] of prevByKey.entries()) {
      emitRemovedSubtree(pc, scheme, `${path}.${seg}`, prevChildMatrix, removals, rawDamage);
    }
  }

  return inMotion;
}

export interface EncodeDiffOptions {
  seq: number;
  frameNumber: number;
  displayTimestampMs: number;
  sceneHash: string;
  sentAtMs?: number;
  forceKeyframe?: boolean;
  accessibilityTree?: unknown;
  springStates?: Map<string, { value: number; velocity: number; settled?: boolean }>;
  /** Patch path addressing (default 'keyed'). Use 'positional' for legacy clients. */
  pathScheme?: ScenePathScheme;
}

/**
 * Encodes a CPU-only SceneDiffPacket between prevScene and nextScene.
 * Emits changed node patches, native spring descriptors, and damage rects.
 */
export function encodeSceneDiff(
  prevRaw: any,
  nextRaw: any,
  options: EncodeDiffOptions
): SceneDiffPacket {
  const pathScheme = options.pathScheme ?? 'keyed';

  // Fast O(1) short-circuit when prevRaw and nextRaw are the exact same object reference
  if (prevRaw === nextRaw && prevRaw != null && typeof prevRaw === 'object' && !options.forceKeyframe) {
    return {
      type: 'scene_diff',
      seq: options.seq,
      frameNumber: options.frameNumber,
      displayTimestampMs: options.displayTimestampMs,
      sentAtMs: options.sentAtMs ?? Date.now(),
      sceneHash: options.sceneHash,
      isKeyframe: false,
      inMotion: false,
      pathScheme,
      patches: [],
      springs: [],
      damageRects: [],
      ...(options.accessibilityTree !== undefined
        ? { accessibilityTree: options.accessibilityTree }
        : {}),
    };
  }

  // Fast recursive reference-pruned tree diff when both prevRaw and nextRaw are present
  if (
    !options.forceKeyframe &&
    prevRaw != null &&
    typeof prevRaw === 'object' &&
    nextRaw != null &&
    typeof nextRaw === 'object'
  ) {
    const patches: SceneNodePatch[] = [];
    const removals: SceneNodePatch[] = [];
    const springs: SpringDescriptor[] = [];
    const rawDamage: Rect[] = [];

    const inMotion = diffNodes(
      prevRaw,
      nextRaw,
      pathScheme,
      '0',
      '0',
      null,
      null,
      patches,
      removals,
      springs,
      rawDamage,
      options.springStates
    );

    if (removals.length > 0) {
      for (let i = 0; i < removals.length; i++) {
        patches.push(removals[i]);
      }
    }

    return {
      type: 'scene_diff',
      seq: options.seq,
      frameNumber: options.frameNumber,
      displayTimestampMs: options.displayTimestampMs,
      sentAtMs: options.sentAtMs ?? Date.now(),
      sceneHash: options.sceneHash,
      isKeyframe: false,
      inMotion,
      pathScheme,
      patches,
      springs,
      damageRects: mergeDamageRects(rawDamage),
      ...(options.accessibilityTree !== undefined
        ? { accessibilityTree: options.accessibilityTree }
        : {}),
    };
  }

  const prevSnap = getOrBuildSnapshot(prevRaw, pathScheme);
  const nextSnap = getOrBuildSnapshot(nextRaw, pathScheme);
  const isKeyframe = Boolean(options.forceKeyframe || !prevSnap);

  const patches: SceneNodePatch[] = [];
  const springs: SpringDescriptor[] = [];
  const rawDamage: Rect[] = [];
  let inMotion = false;

  const prevFlat = prevSnap?.flat;
  const prevVisualRects = prevSnap?.visualRects;
  const nextFlat = nextSnap?.flat;
  const nextPositions = nextSnap?.positions;
  const nextVisualRects = nextSnap?.visualRects;

  if (nextFlat && nextPositions && nextVisualRects) {
    for (const [path, nextNode] of nextFlat.entries()) {
      const prevNode = prevFlat ? prevFlat.get(path) : undefined;
      const changed = !prevNode || !flatNodeEqual(prevNode, nextNode);
      const nextRect = nextVisualRects.get(path) ?? null;
      const prevRect = prevNode && prevVisualRects ? (prevVisualRects.get(path) ?? null) : null;
      // An unchanged node still moves on screen when an ancestor's transform changes
      const movedByAncestor = !changed && !rectEqual(prevRect, nextRect);

      if (changed && !isKeyframe) {
        patches.push({ op: 'upsert', path, node: nextNode });
      }
      if (changed || movedByAncestor) {
        if (nextRect) rawDamage.push(nextRect);
        if (prevRect && !rectEqual(prevRect, nextRect)) rawDamage.push(prevRect);
      }
      if (changed && prevNode && prevNode.scrollOffset !== nextNode.scrollOffset) {
        inMotion = true;
      }

      // Extract native spring animation descriptors for spring-driven nodes
      if (nextNode.spring) {
        const cfg =
          typeof nextNode.spring === 'object'
            ? { ...DEFAULT_SPRING_VALUES, ...nextNode.spring }
            : DEFAULT_SPRING_VALUES;
        const keyBase = nextNode.testID ?? nextPositions.get(path) ?? path;

        for (let pIdx = 0; pIdx < ANIM_PROPS.length; pIdx++) {
          const prop = ANIM_PROPS[pIdx];
          const prevVal = prevNode?.presentationTransform?.[prop];
          const nextVal = nextNode.presentationTransform?.[prop];
          const targetStyleVal =
            (nextNode.style?.[prop] as number | undefined) ??
            (prop === 'scale' || prop === 'opacity' ? 1 : 0);

          const springState = options.springStates?.get(`${keyBase}:${prop}`);
          const velocity = springState?.velocity ?? 0;
          const moving =
            (prevVal !== undefined && nextVal !== undefined && Math.abs(nextVal - prevVal) > 0.0005) ||
            (nextVal !== undefined && Math.abs(nextVal - targetStyleVal) > cfg.precision) ||
            Math.abs(velocity) > cfg.precision;

          if (moving) {
            inMotion = true;
            springs.push({
              nodeKey: keyBase,
              property: prop,
              from: prevVal ?? nextVal ?? targetStyleVal,
              to: targetStyleVal,
              velocity: Math.round(velocity * 1000) / 1000,
              stiffness: cfg.stiffness,
              damping: cfg.damping,
              mass: cfg.mass,
              precision: cfg.precision,
            });
          }
        }
      }
    }
  }

  if (prevFlat && prevVisualRects) {
    for (const path of prevFlat.keys()) {
      if (!nextFlat || !nextFlat.has(path)) {
        if (!isKeyframe) {
          patches.push({ op: 'remove', path });
        }
        const prevRect = prevVisualRects.get(path);
        if (prevRect) rawDamage.push(prevRect);
      }
    }
  }

  return {
    type: 'scene_diff',
    seq: options.seq,
    frameNumber: options.frameNumber,
    displayTimestampMs: options.displayTimestampMs,
    sentAtMs: options.sentAtMs ?? Date.now(),
    sceneHash: options.sceneHash,
    isKeyframe,
    inMotion,
    pathScheme,
    patches,
    springs,
    damageRects: mergeDamageRects(rawDamage),
    ...(isKeyframe ? { fullScene: nextSnap ? nextSnap.scene : null } : {}),
    ...(options.accessibilityTree !== undefined
      ? { accessibilityTree: options.accessibilityTree }
      : {}),
  };
}

function cloneJsonValue<T>(val: T): T {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    const out = new Array(val.length);
    for (let i = 0; i < val.length; i++) out[i] = cloneJsonValue(val[i]);
    return out as unknown as T;
  }
  const src = val as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key in src) {
    out[key] = cloneJsonValue(src[key]);
  }
  return out as T;
}

export function cloneSceneNode(node: SerializableSceneNode): SerializableSceneNode {
  const srcChildren = node.children;
  const children = new Array<SerializableSceneNode>(srcChildren.length);
  for (let i = 0; i < srcChildren.length; i++) {
    children[i] = cloneSceneNode(srcChildren[i]);
  }
  const out: SerializableSceneNode = { type: node.type, children };
  if (node.testID !== undefined) out.testID = node.testID;
  if (node.text !== undefined) out.text = node.text;
  if (node.placeholder !== undefined) out.placeholder = node.placeholder;
  if (node.accessibilityLabel !== undefined) out.accessibilityLabel = node.accessibilityLabel;
  if (node.accessibilityRole !== undefined) out.accessibilityRole = node.accessibilityRole;
  if (node.scrollOffset !== undefined) out.scrollOffset = node.scrollOffset;
  if (node.focused !== undefined) out.focused = node.focused;
  if (node.selectionStart !== undefined) out.selectionStart = node.selectionStart;
  if (node.selectionEnd !== undefined) out.selectionEnd = node.selectionEnd;
  if (node.caretVisible !== undefined) out.caretVisible = node.caretVisible;
  if (node.composingText !== undefined) out.composingText = node.composingText;
  if (node.style !== undefined) out.style = cloneJsonValue(node.style);
  if (node.spring !== undefined) {
    out.spring = typeof node.spring === 'object' ? { ...node.spring } : node.spring;
  }
  if (node.glass !== undefined) {
    out.glass = typeof node.glass === 'object' ? { ...node.glass } : node.glass;
  }
  if (node.modelRect !== undefined) {
    const r = node.modelRect;
    out.modelRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (node.presentationRect !== undefined) {
    const r = node.presentationRect;
    out.presentationRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (node.presentationTransform !== undefined) {
    const t = node.presentationTransform;
    out.presentationTransform = {
      translateX: t.translateX,
      translateY: t.translateY,
      scale: t.scale,
      opacity: t.opacity,
    };
  }
  return out;
}

function flatNodeToSceneNode(
  flat: FlatNode,
  children: SerializableSceneNode[]
): SerializableSceneNode {
  const out: SerializableSceneNode = { type: flat.type, children };
  if (flat.testID !== undefined) out.testID = flat.testID;
  if (flat.text !== undefined) out.text = flat.text;
  if (flat.placeholder !== undefined) out.placeholder = flat.placeholder;
  if (flat.accessibilityLabel !== undefined) out.accessibilityLabel = flat.accessibilityLabel;
  if (flat.accessibilityRole !== undefined) out.accessibilityRole = flat.accessibilityRole;
  if (flat.scrollOffset !== undefined) out.scrollOffset = flat.scrollOffset;
  if (flat.focused !== undefined) out.focused = flat.focused;
  if (flat.selectionStart !== undefined) out.selectionStart = flat.selectionStart;
  if (flat.selectionEnd !== undefined) out.selectionEnd = flat.selectionEnd;
  if (flat.caretVisible !== undefined) out.caretVisible = flat.caretVisible;
  if (flat.composingText !== undefined) out.composingText = flat.composingText;
  if (flat.style !== undefined) out.style = cloneJsonValue(flat.style);
  if (flat.spring !== undefined) {
    out.spring = typeof flat.spring === 'object' ? { ...flat.spring } : flat.spring;
  }
  if (flat.glass !== undefined) {
    out.glass = typeof flat.glass === 'object' ? { ...flat.glass } : flat.glass;
  }
  if (flat.modelRect !== undefined) {
    const r = flat.modelRect;
    out.modelRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (flat.presentationRect !== undefined) {
    const r = flat.presentationRect;
    out.presentationRect = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (flat.presentationTransform !== undefined) {
    const t = flat.presentationTransform;
    out.presentationTransform = {
      translateX: t.translateX,
      translateY: t.translateY,
      scale: t.scale,
      opacity: t.opacity,
    };
  }
  return out;
}

interface PatchTrieNode {
  op?: 'upsert' | 'remove';
  node?: FlatNode;
  children?: Map<string, PatchTrieNode>;
}

function applyPatchTrie(
  prevNode: SerializableSceneNode | null,
  trie: PatchTrieNode | undefined,
  scheme: ScenePathScheme,
  isRoot: boolean
): SerializableSceneNode | null {
  if (!trie) {
    if (!prevNode) return null;
    return isRoot ? { ...prevNode } : prevNode;
  }
  if (trie.op === 'remove') {
    return null;
  }
  if (trie.op === 'upsert' && trie.node) {
    const flat = trie.node;
    const childCount = flat.childCount;
    const childKeys = flat.childKeys;
    const newChildren: SerializableSceneNode[] = [];
    if (childCount > 0) {
      let prevChildMap: Map<string, SerializableSceneNode> | null = null;
      let prevSegs: string[] | null = null;
      const prevChildren = prevNode ? prevNode.children : null;
      if (prevChildren && prevChildren.length > 0 && scheme === 'keyed') {
        prevSegs = childSegments(prevChildren, 'keyed');
      }
      const trieChildren = trie.children;
      for (let i = 0; i < childCount; i++) {
        const seg = childKeys ? childKeys[i] : String(i);
        let prevChild: SerializableSceneNode | null = null;
        if (prevSegs && prevChildren) {
          if (i < prevSegs.length && prevSegs[i] === seg) {
            prevChild = prevChildren[i];
          } else {
            if (!prevChildMap) {
              prevChildMap = new Map<string, SerializableSceneNode>();
              for (let j = 0; j < prevSegs.length; j++) {
                prevChildMap.set(prevSegs[j], prevChildren[j]);
              }
            }
            prevChild = prevChildMap.get(seg) ?? null;
          }
        } else if (prevChildren) {
          const idx = childKeys ? Number(seg) : i;
          if (Number.isInteger(idx) && idx >= 0 && idx < prevChildren.length && (!childKeys || String(idx) === seg)) {
            prevChild = prevChildren[idx];
          }
        }
        const nextChild = applyPatchTrie(prevChild, trieChildren?.get(seg), scheme, false);
        if (nextChild) newChildren.push(nextChild);
      }
    }
    return flatNodeToSceneNode(flat, newChildren);
  }

  // Only descendants are patched; copy-on-write along the patched path
  if (!prevNode) return null;
  const trieChildren = trie.children;
  if (!trieChildren || trieChildren.size === 0) {
    return isRoot ? { ...prevNode } : prevNode;
  }

  const prevChildren = prevNode.children;
  const len = prevChildren.length;
  if (len === 0) {
    return isRoot ? { ...prevNode } : prevNode;
  }

  if (scheme === 'positional') {
    let newChildren: SerializableSceneNode[] | null = null;
    let hasNull = false;
    for (const [seg, childTrie] of trieChildren.entries()) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= len || String(idx) !== seg) continue;
      const prevChild = prevChildren[idx];
      const nextChild = applyPatchTrie(prevChild, childTrie, scheme, false);
      if (nextChild !== prevChild) {
        if (!newChildren) newChildren = prevChildren.slice();
        if (nextChild === null) {
          hasNull = true;
          newChildren[idx] = null as unknown as SerializableSceneNode;
        } else {
          newChildren[idx] = nextChild;
        }
      }
    }
    if (!newChildren) return isRoot ? { ...prevNode } : prevNode;
    if (hasNull) {
      const compacted: SerializableSceneNode[] = [];
      for (let i = 0; i < newChildren.length; i++) {
        if (newChildren[i] !== null) compacted.push(newChildren[i]);
      }
      newChildren = compacted;
    }
    return { ...prevNode, children: newChildren };
  }

  // Keyed scheme: resolve segments once and share all untouched children
  const prevSegs = childSegments(prevChildren, 'keyed');
  let newChildren: SerializableSceneNode[] | null = null;
  let hasNull = false;
  for (let i = 0; i < len; i++) {
    const childTrie = trieChildren.get(prevSegs[i]);
    if (!childTrie) continue;
    const prevChild = prevChildren[i];
    const nextChild = applyPatchTrie(prevChild, childTrie, scheme, false);
    if (nextChild !== prevChild) {
      if (!newChildren) newChildren = prevChildren.slice();
      if (nextChild === null) {
        hasNull = true;
        newChildren[i] = null as unknown as SerializableSceneNode;
      } else {
        newChildren[i] = nextChild;
      }
    }
  }
  if (!newChildren) return isRoot ? { ...prevNode } : prevNode;
  if (hasNull) {
    const compacted: SerializableSceneNode[] = [];
    for (let i = 0; i < newChildren.length; i++) {
      if (newChildren[i] !== null) compacted.push(newChildren[i]);
    }
    newChildren = compacted;
  }
  return { ...prevNode, children: newChildren };
}

/**
 * Reconstructs a full SerializableSceneNode tree by applying a SceneDiffPacket
 * onto the previous scene snapshot. Uses copy-on-write structural sharing along
 * patched paths while always returning a fresh root object.
 */
export function applySceneDiff(
  prevScene: SerializableSceneNode | null,
  packet: SceneDiffPacket
): SerializableSceneNode | null {
  if (packet.isKeyframe) {
    return packet.fullScene ? cloneSceneNode(packet.fullScene) : null;
  }

  const patches = packet.patches;
  if (patches.length === 0) {
    return prevScene ? { ...prevScene } : null;
  }

  const scheme: ScenePathScheme = packet.pathScheme ?? 'positional';
  const rootTrie: PatchTrieNode = {};

  for (let i = 0; i < patches.length; i++) {
    const patch = patches[i];
    const path = patch.path;
    if (path !== '0' && !path.startsWith('0.')) continue;

    let cursor = rootTrie;
    if (path.length > 1) {
      let start = 2; // skip "0."
      while (start <= path.length) {
        const dot = path.indexOf('.', start);
        const seg = dot === -1 ? path.slice(start) : path.slice(start, dot);
        if (!cursor.children) cursor.children = new Map<string, PatchTrieNode>();
        let next = cursor.children.get(seg);
        if (!next) {
          next = {};
          cursor.children.set(seg, next);
        }
        cursor = next;
        if (dot === -1) break;
        start = dot + 1;
      }
    }

    if (patch.op === 'remove') {
      cursor.op = 'remove';
      cursor.node = undefined;
    } else if (patch.op === 'upsert' && patch.node) {
      cursor.op = 'upsert';
      cursor.node = patch.node;
    }
  }

  return applyPatchTrie(prevScene, rootTrie, scheme, true);
}

// ---------------------------------------------------------------------------
// Compact Binary Wire Codec (OPSD v1)
// ---------------------------------------------------------------------------

const OPSD_MAGIC_0 = 0x4f; // 'O'
const OPSD_MAGIC_1 = 0x50; // 'P'
const OPSD_MAGIC_2 = 0x53; // 'S'
const OPSD_MAGIC_3 = 0x44; // 'D'
const OPSD_VERSION = 1;

const PKT_FLAG_KEYFRAME = 1 << 0;
const PKT_FLAG_IN_MOTION = 1 << 1;
const PKT_FLAG_SCHEME_SHIFT = 2; // 0 = undefined, 1 = keyed, 2 = positional
const PKT_FLAG_SCHEME_MASK = 0b11 << PKT_FLAG_SCHEME_SHIFT;
const PKT_FLAG_HAS_FULL_SCENE = 1 << 4;
const PKT_FLAG_HAS_A11Y = 1 << 5;

const NODE_FLAG_TEST_ID = 1 << 0;
const NODE_FLAG_TEXT = 1 << 1;
const NODE_FLAG_PLACEHOLDER = 1 << 2;
const NODE_FLAG_A11Y_LABEL = 1 << 3;
const NODE_FLAG_A11Y_ROLE = 1 << 4;
const NODE_FLAG_SCROLL_OFFSET = 1 << 5;
const NODE_FLAG_STYLE = 1 << 6;
const NODE_FLAG_SPRING = 1 << 7;
const NODE_FLAG_GLASS = 1 << 8;
const NODE_FLAG_MODEL_RECT = 1 << 9;
const NODE_FLAG_PRES_RECT = 1 << 10;
const NODE_FLAG_PRES_TRANSFORM = 1 << 11;
const NODE_FLAG_PRES_TRANSFORM_IDENTITY = 1 << 12;
const NODE_FLAG_HAS_CHILD_KEYS = 1 << 13;
const NODE_FLAG_RECTS_EQUAL = 1 << 14;
const NODE_FLAG_TEXT_INPUT_STATE = 1 << 15;

const VAL_NULL = 0;
const VAL_FALSE = 1;
const VAL_TRUE = 2;
const VAL_UNDEFINED = 3;
const VAL_INT32 = 4;
const VAL_FLOAT64 = 5;
const VAL_STRING = 6;
const VAL_ARRAY = 7;
const VAL_OBJECT = 8;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function isExactInt32(v: number): boolean {
  return (v | 0) === v && (v !== 0 || 1 / v > 0);
}

const SCRATCH_INITIAL_CAPACITY = 64 * 1024; // 64 KiB
const SCRATCH_MAX_CAPACITY = 4 * 1024 * 1024; // 4 MiB cap

class BinaryWriter {
  buf: Uint8Array;
  view: DataView;
  pos = 0;

  constructor(initialCapacity = 1024) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
  }

  reset(maxCap = SCRATCH_MAX_CAPACITY, initialCap = SCRATCH_INITIAL_CAPACITY): void {
    this.pos = 0;
    if (this.buf.length > maxCap) {
      this.buf = new Uint8Array(initialCap);
      this.view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    }
  }

  ensure(extra: number): void {
    const needed = this.pos + extra;
    if (needed <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < needed) nextCap *= 2;
    const nextBuf = new Uint8Array(nextCap);
    nextBuf.set(this.buf.subarray(0, this.pos));
    this.buf = nextBuf;
    this.view = new DataView(nextBuf.buffer, nextBuf.byteOffset, nextBuf.byteLength);
  }

  writeUint8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  writeUint16(v: number): void {
    this.ensure(2);
    this.buf[this.pos++] = v & 0xff;
    this.buf[this.pos++] = (v >>> 8) & 0xff;
  }

  writeVarUint(v: number): void {
    let n = v >>> 0;
    if (n < 0x80) {
      this.ensure(1);
      this.buf[this.pos++] = n;
      return;
    }
    this.ensure(5);
    while (n >= 0x80) {
      this.buf[this.pos++] = (n & 0x7f) | 0x80;
      n >>>= 7;
    }
    this.buf[this.pos++] = n;
  }

  writeVarSint(v: number): void {
    const zz = ((v << 1) ^ (v >> 31)) >>> 0;
    this.writeVarUint(zz);
  }

  writeFloat64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.pos, v, true);
    this.pos += 8;
  }

  writeRawBytes(src: Uint8Array, len: number): void {
    this.ensure(len);
    this.buf.set(src.subarray(0, len), this.pos);
    this.pos += len;
  }

  writeUtf8String(s: string): void {
    const len = s.length;
    if (len === 0) {
      this.writeUint8(0);
      return;
    }
    // Optimistic single-pass ASCII write for short strings (< 128 chars: 1-byte varint length)
    if (len < 0x80) {
      this.ensure(1 + len);
      const startPos = this.pos;
      const buf = this.buf;
      buf[startPos] = len;
      let p = startPos + 1;
      for (let i = 0; i < len; i++) {
        const c = s.charCodeAt(i);
        if (c >= 0x80) {
          this.pos = startPos;
          const encoded = textEncoder.encode(s);
          this.writeVarUint(encoded.length);
          this.writeRawBytes(encoded, encoded.length);
          return;
        }
        buf[p++] = c;
      }
      this.pos = p;
      return;
    }
    // Longer strings: check ASCII or fall back to TextEncoder
    let isAscii = true;
    for (let i = 0; i < len; i++) {
      if (s.charCodeAt(i) >= 0x80) {
        isAscii = false;
        break;
      }
    }
    if (isAscii) {
      this.writeVarUint(len);
      this.ensure(len);
      const buf = this.buf;
      let p = this.pos;
      for (let i = 0; i < len; i++) {
        buf[p++] = s.charCodeAt(i);
      }
      this.pos = p;
      return;
    }
    const encoded = textEncoder.encode(s);
    this.writeVarUint(encoded.length);
    this.writeRawBytes(encoded, encoded.length);
  }
}

class BinaryReader {
  readonly buf: Uint8Array;
  readonly view: DataView;
  pos = 0;

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private checkBounds(extra: number): void {
    if (this.pos + extra > this.buf.length) {
      throw new Error('Unexpected end of binary SceneDiffPacket');
    }
  }

  readUint8(): number {
    if (this.pos >= this.buf.length) {
      throw new Error('Unexpected end of binary SceneDiffPacket');
    }
    return this.buf[this.pos++];
  }

  readUint16(): number {
    const p = this.pos;
    if (p + 2 > this.buf.length) {
      throw new Error('Unexpected end of binary SceneDiffPacket');
    }
    this.pos = p + 2;
    return this.buf[p] | (this.buf[p + 1] << 8);
  }

  readVarUint(): number {
    const p = this.pos;
    const buf = this.buf;
    if (p >= buf.length) {
      throw new Error('Unexpected end of binary SceneDiffPacket');
    }
    const b0 = buf[p];
    if (b0 < 0x80) {
      this.pos = p + 1;
      return b0;
    }
    let result = b0 & 0x7f;
    let shift = 7;
    this.pos = p + 1;
    while (true) {
      if (this.pos >= buf.length) {
        throw new Error('Unexpected end of binary SceneDiffPacket');
      }
      const b = buf[this.pos++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
      if (shift > 35) throw new Error('Malformed varint in binary SceneDiffPacket');
    }
  }

  readVarSint(): number {
    const zz = this.readVarUint();
    return (zz >>> 1) ^ -(zz & 1);
  }

  readFloat64(): number {
    const p = this.pos;
    if (p + 8 > this.buf.length) {
      throw new Error('Unexpected end of binary SceneDiffPacket');
    }
    const v = this.view.getFloat64(p, true);
    this.pos = p + 8;
    return v;
  }

  readUtf8String(): string {
    const byteLen = this.readVarUint();
    if (byteLen === 0) return '';
    const start = this.pos;
    const end = start + byteLen;
    if (end > this.buf.length) {
      throw new Error('Unexpected end of binary SceneDiffPacket');
    }
    this.pos = end;
    const buf = this.buf;
    if (byteLen <= 64) {
      let ascii = true;
      for (let i = start; i < end; i++) {
        if (buf[i] >= 0x80) {
          ascii = false;
          break;
        }
      }
      if (ascii) {
        return String.fromCharCode.apply(null, buf.subarray(start, end) as unknown as number[]);
      }
    }
    return textDecoder.decode(buf.subarray(start, end));
  }
}

function writeRect(w: BinaryWriter, r: Rect): void {
  if (isExactInt32(r.x) && isExactInt32(r.y) && isExactInt32(r.width) && isExactInt32(r.height)) {
    w.writeUint8(0);
    w.writeVarSint(r.x);
    w.writeVarSint(r.y);
    w.writeVarSint(r.width);
    w.writeVarSint(r.height);
  } else {
    w.writeUint8(1);
    w.writeFloat64(r.x);
    w.writeFloat64(r.y);
    w.writeFloat64(r.width);
    w.writeFloat64(r.height);
  }
}

function readRect(r: BinaryReader): Rect {
  const tag = r.readUint8();
  if (tag === 0) {
    return {
      x: r.readVarSint(),
      y: r.readVarSint(),
      width: r.readVarSint(),
      height: r.readVarSint(),
    };
  }
  return {
    x: r.readFloat64(),
    y: r.readFloat64(),
    width: r.readFloat64(),
    height: r.readFloat64(),
  };
}

function isIdentityTransform(t: PresentationTransform): boolean {
  return (
    t.translateX === 0 &&
    1 / t.translateX > 0 &&
    t.translateY === 0 &&
    1 / t.translateY > 0 &&
    t.scale === 1 &&
    t.opacity === 1
  );
}

function writeGenericValue(
  w: BinaryWriter,
  val: unknown,
  intern: (s: string) => number
): void {
  if (val === null) {
    w.writeUint8(VAL_NULL);
  } else if (val === false) {
    w.writeUint8(VAL_FALSE);
  } else if (val === true) {
    w.writeUint8(VAL_TRUE);
  } else if (val === undefined) {
    w.writeUint8(VAL_UNDEFINED);
  } else if (typeof val === 'number') {
    if (isExactInt32(val)) {
      w.writeUint8(VAL_INT32);
      w.writeVarSint(val);
    } else {
      w.writeUint8(VAL_FLOAT64);
      w.writeFloat64(val);
    }
  } else if (typeof val === 'string') {
    w.writeUint8(VAL_STRING);
    w.writeVarUint(intern(val));
  } else if (Array.isArray(val)) {
    w.writeUint8(VAL_ARRAY);
    w.writeVarUint(val.length);
    for (let i = 0; i < val.length; i++) {
      writeGenericValue(w, val[i], intern);
    }
  } else if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    w.writeUint8(VAL_OBJECT);
    let keyCount = 0;
    for (const k in obj) {
      if (Object.hasOwn(obj, k)) keyCount++;
    }
    w.writeVarUint(keyCount);
    for (const k in obj) {
      if (!Object.hasOwn(obj, k)) continue;
      w.writeVarUint(intern(k));
      writeGenericValue(w, obj[k], intern);
    }
  } else {
    w.writeUint8(VAL_UNDEFINED);
  }
}

function readGenericValue(r: BinaryReader, strings: string[]): unknown {
  const tag = r.readUint8();
  switch (tag) {
    case VAL_NULL:
      return null;
    case VAL_FALSE:
      return false;
    case VAL_TRUE:
      return true;
    case VAL_UNDEFINED:
      return undefined;
    case VAL_INT32:
      return r.readVarSint();
    case VAL_FLOAT64:
      return r.readFloat64();
    case VAL_STRING:
      return strings[r.readVarUint()];
    case VAL_ARRAY: {
      const len = r.readVarUint();
      const arr = new Array<unknown>(len);
      for (let i = 0; i < len; i++) arr[i] = readGenericValue(r, strings);
      return arr;
    }
    case VAL_OBJECT: {
      const len = r.readVarUint();
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < len; i++) {
        const k = strings[r.readVarUint()];
        obj[k] = readGenericValue(r, strings);
      }
      return obj;
    }
    default:
      throw new Error(`Unknown binary value tag: ${tag}`);
  }
}

function writeNodeBody(
  w: BinaryWriter,
  node: Omit<SerializableSceneNode, 'children'> & { childCount?: number; childKeys?: string[] },
  intern: (s: string) => number,
  isFlat: boolean
): void {
  w.writeVarUint(intern(node.type));

  let flags = 0;
  if (node.testID !== undefined) flags |= NODE_FLAG_TEST_ID;
  if (node.text !== undefined) flags |= NODE_FLAG_TEXT;
  if (node.placeholder !== undefined) flags |= NODE_FLAG_PLACEHOLDER;
  if (node.accessibilityLabel !== undefined) flags |= NODE_FLAG_A11Y_LABEL;
  if (node.accessibilityRole !== undefined) flags |= NODE_FLAG_A11Y_ROLE;
  if (node.scrollOffset !== undefined) flags |= NODE_FLAG_SCROLL_OFFSET;
  if (node.style !== undefined) flags |= NODE_FLAG_STYLE;
  if (node.spring !== undefined) flags |= NODE_FLAG_SPRING;
  if (node.glass !== undefined) flags |= NODE_FLAG_GLASS;

  const hasModelRect = node.modelRect !== undefined;
  const hasPresRect = node.presentationRect !== undefined;
  const bothRectsEqual = hasModelRect && hasPresRect && rectEqual(node.modelRect, node.presentationRect);
  if (hasModelRect) flags |= NODE_FLAG_MODEL_RECT;
  if (hasPresRect) flags |= NODE_FLAG_PRES_RECT;
  if (bothRectsEqual) flags |= NODE_FLAG_RECTS_EQUAL;

  if (node.presentationTransform !== undefined) {
    if (isIdentityTransform(node.presentationTransform)) {
      flags |= NODE_FLAG_PRES_TRANSFORM_IDENTITY;
    } else {
      flags |= NODE_FLAG_PRES_TRANSFORM;
    }
  }
  if (isFlat && node.childKeys !== undefined) flags |= NODE_FLAG_HAS_CHILD_KEYS;
  const hasTextInputState =
    node.focused !== undefined ||
    node.caretVisible !== undefined ||
    node.selectionStart !== undefined ||
    node.selectionEnd !== undefined ||
    node.composingText !== undefined;
  if (hasTextInputState) flags |= NODE_FLAG_TEXT_INPUT_STATE;

  w.writeUint16(flags);

  if (flags & NODE_FLAG_TEST_ID) w.writeVarUint(intern(node.testID!));
  if (flags & NODE_FLAG_TEXT) w.writeVarUint(intern(node.text!));
  if (flags & NODE_FLAG_PLACEHOLDER) w.writeVarUint(intern(node.placeholder!));
  if (flags & NODE_FLAG_A11Y_LABEL) w.writeVarUint(intern(node.accessibilityLabel!));
  if (flags & NODE_FLAG_A11Y_ROLE) w.writeVarUint(intern(node.accessibilityRole!));
  if (flags & NODE_FLAG_SCROLL_OFFSET) w.writeFloat64(node.scrollOffset!);

  if (flags & NODE_FLAG_STYLE) {
    const style = node.style!;
    let keyCount = 0;
    for (const k in style) {
      if (Object.hasOwn(style, k)) keyCount++;
    }
    w.writeVarUint(keyCount);
    for (const k in style) {
      if (!Object.hasOwn(style, k)) continue;
      w.writeVarUint(intern(k));
      writeGenericValue(w, style[k], intern);
    }
  }

  if (flags & NODE_FLAG_SPRING) {
    const sp = node.spring!;
    if (typeof sp === 'boolean') {
      w.writeUint8(sp ? 1 : 0);
    } else {
      w.writeUint8(2);
      let sm = 0;
      if (sp.stiffness !== undefined) sm |= 1;
      if (sp.damping !== undefined) sm |= 2;
      if (sp.mass !== undefined) sm |= 4;
      if (sp.precision !== undefined) sm |= 8;
      w.writeUint8(sm);
      if (sm & 1) w.writeFloat64(sp.stiffness!);
      if (sm & 2) w.writeFloat64(sp.damping!);
      if (sm & 4) w.writeFloat64(sp.mass!);
      if (sm & 8) w.writeFloat64(sp.precision!);
    }
  }

  if (flags & NODE_FLAG_GLASS) {
    const gl = node.glass!;
    if (typeof gl === 'boolean') {
      w.writeUint8(gl ? 1 : 0);
    } else {
      w.writeUint8(2);
      let gm = 0;
      if (gl.blurRadius !== undefined) gm |= 1;
      if (gl.tintColor !== undefined) gm |= 2;
      if (gl.borderHighlight !== undefined) gm |= 4;
      if (gl.saturation !== undefined) gm |= 8;
      if (gl.specularOpacity !== undefined) gm |= 16;
      w.writeUint8(gm);
      if (gm & 1) w.writeFloat64(gl.blurRadius!);
      if (gm & 2) w.writeVarUint(intern(gl.tintColor!));
      if (gm & 4) w.writeVarUint(intern(gl.borderHighlight!));
      if (gm & 8) w.writeFloat64(gl.saturation!);
      if (gm & 16) w.writeFloat64(gl.specularOpacity!);
    }
  }

  if (flags & NODE_FLAG_MODEL_RECT) {
    writeRect(w, node.modelRect!);
  }
  if ((flags & NODE_FLAG_PRES_RECT) && !(flags & NODE_FLAG_RECTS_EQUAL)) {
    writeRect(w, node.presentationRect!);
  }
  if (flags & NODE_FLAG_PRES_TRANSFORM) {
    const t = node.presentationTransform!;
    w.writeFloat64(t.translateX);
    w.writeFloat64(t.translateY);
    w.writeFloat64(t.scale);
    w.writeFloat64(t.opacity);
  }
  if (flags & NODE_FLAG_TEXT_INPUT_STATE) {
    let tm = 0;
    if (node.focused !== undefined) tm |= 1 | (node.focused ? 2 : 0);
    if (node.caretVisible !== undefined) tm |= 4 | (node.caretVisible ? 8 : 0);
    if (node.selectionStart !== undefined) tm |= 16;
    if (node.selectionEnd !== undefined) tm |= 32;
    if (node.composingText !== undefined) tm |= 64;
    w.writeUint8(tm);
    if (tm & 16) w.writeVarUint(Math.max(0, node.selectionStart! | 0));
    if (tm & 32) w.writeVarUint(Math.max(0, node.selectionEnd! | 0));
    if (tm & 64) w.writeVarUint(intern(node.composingText!));
  }

  if (isFlat) {
    const count = node.childCount ?? 0;
    w.writeVarUint(count);
    if (flags & NODE_FLAG_HAS_CHILD_KEYS) {
      const ck = node.childKeys!;
      w.writeVarUint(ck.length);
      for (let i = 0; i < ck.length; i++) {
        w.writeVarUint(intern(ck[i]));
      }
    }
  }
}

function readNodeBody(
  r: BinaryReader,
  strings: string[],
  isFlat: boolean
): Omit<SerializableSceneNode, 'children'> & { childCount?: number; childKeys?: string[] } {
  const type = strings[r.readVarUint()];
  const flags = r.readUint16();
  const node: Omit<SerializableSceneNode, 'children'> & { childCount?: number; childKeys?: string[] } = {
    type,
  };

  if (flags & NODE_FLAG_TEST_ID) node.testID = strings[r.readVarUint()];
  if (flags & NODE_FLAG_TEXT) node.text = strings[r.readVarUint()];
  if (flags & NODE_FLAG_PLACEHOLDER) node.placeholder = strings[r.readVarUint()];
  if (flags & NODE_FLAG_A11Y_LABEL) node.accessibilityLabel = strings[r.readVarUint()];
  if (flags & NODE_FLAG_A11Y_ROLE) node.accessibilityRole = strings[r.readVarUint()];
  if (flags & NODE_FLAG_SCROLL_OFFSET) node.scrollOffset = r.readFloat64();

  if (flags & NODE_FLAG_STYLE) {
    const keyCount = r.readVarUint();
    const style: Record<string, unknown> = {};
    for (let i = 0; i < keyCount; i++) {
      const k = strings[r.readVarUint()];
      style[k] = readGenericValue(r, strings);
    }
    node.style = style;
  }

  if (flags & NODE_FLAG_SPRING) {
    const tag = r.readUint8();
    if (tag === 0) {
      node.spring = false;
    } else if (tag === 1) {
      node.spring = true;
    } else {
      const sm = r.readUint8();
      const sp: SpringConfig = {};
      if (sm & 1) sp.stiffness = r.readFloat64();
      if (sm & 2) sp.damping = r.readFloat64();
      if (sm & 4) sp.mass = r.readFloat64();
      if (sm & 8) sp.precision = r.readFloat64();
      node.spring = sp;
    }
  }

  if (flags & NODE_FLAG_GLASS) {
    const tag = r.readUint8();
    if (tag === 0) {
      node.glass = false;
    } else if (tag === 1) {
      node.glass = true;
    } else {
      const gm = r.readUint8();
      const gl: GlassMaterial = {};
      if (gm & 1) gl.blurRadius = r.readFloat64();
      if (gm & 2) gl.tintColor = strings[r.readVarUint()];
      if (gm & 4) gl.borderHighlight = strings[r.readVarUint()];
      if (gm & 8) gl.saturation = r.readFloat64();
      if (gm & 16) gl.specularOpacity = r.readFloat64();
      node.glass = gl;
    }
  }

  if (flags & NODE_FLAG_MODEL_RECT) {
    node.modelRect = readRect(r);
  }
  if (flags & NODE_FLAG_PRES_RECT) {
    if (flags & NODE_FLAG_RECTS_EQUAL) {
      const mr = node.modelRect!;
      node.presentationRect = { x: mr.x, y: mr.y, width: mr.width, height: mr.height };
    } else {
      node.presentationRect = readRect(r);
    }
  }
  if (flags & NODE_FLAG_PRES_TRANSFORM_IDENTITY) {
    node.presentationTransform = { translateX: 0, translateY: 0, scale: 1, opacity: 1 };
  } else if (flags & NODE_FLAG_PRES_TRANSFORM) {
    node.presentationTransform = {
      translateX: r.readFloat64(),
      translateY: r.readFloat64(),
      scale: r.readFloat64(),
      opacity: r.readFloat64(),
    };
  }
  if (flags & NODE_FLAG_TEXT_INPUT_STATE) {
    const tm = r.readUint8();
    if (tm & 1) node.focused = (tm & 2) !== 0;
    if (tm & 4) node.caretVisible = (tm & 8) !== 0;
    if (tm & 16) node.selectionStart = r.readVarUint();
    if (tm & 32) node.selectionEnd = r.readVarUint();
    if (tm & 64) node.composingText = strings[r.readVarUint()];
  }

  if (isFlat) {
    node.childCount = r.readVarUint();
    if (flags & NODE_FLAG_HAS_CHILD_KEYS) {
      const ckLen = r.readVarUint();
      const ck = new Array<string>(ckLen);
      for (let i = 0; i < ckLen; i++) ck[i] = strings[r.readVarUint()];
      node.childKeys = ck;
    }
  }

  return node;
}

function writeSceneNodeRecursive(
  w: BinaryWriter,
  node: SerializableSceneNode,
  intern: (s: string) => number
): void {
  writeNodeBody(w, node, intern, false);
  const children = node.children;
  w.writeVarUint(children.length);
  for (let i = 0; i < children.length; i++) {
    writeSceneNodeRecursive(w, children[i], intern);
  }
}

function readSceneNodeRecursive(r: BinaryReader, strings: string[]): SerializableSceneNode {
  const body = readNodeBody(r, strings, false) as SerializableSceneNode;
  const childCount = r.readVarUint();
  const children = new Array<SerializableSceneNode>(childCount);
  for (let i = 0; i < childCount; i++) {
    children[i] = readSceneNodeRecursive(r, strings);
  }
  body.children = children;
  return body;
}

// Reusable module-level scratch buffers for zero-GC-churn binary encoding.
// Reset on exit and capped at SCRATCH_MAX_CAPACITY so occasional huge keyframes
// do not permanently retain large backing ArrayBuffers.
const scratchBodyWriter = new BinaryWriter(SCRATCH_INITIAL_CAPACITY);
const scratchOutWriter = new BinaryWriter(SCRATCH_INITIAL_CAPACITY);
const scratchStrings: string[] = [];
const scratchStrMap = new Map<string, number>();

function internScratchString(s: string): number {
  const existing = scratchStrMap.get(s);
  if (existing !== undefined) return existing;
  const idx = scratchStrings.length;
  scratchStrings.push(s);
  scratchStrMap.set(s, idx);
  return idx;
}

/**
 * Returns true if `bytes` begins with the 4-byte OPSD binary frame magic header.
 */
export function isBinarySceneDiffFrame(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    bytes[0] === OPSD_MAGIC_0 &&
    bytes[1] === OPSD_MAGIC_1 &&
    bytes[2] === OPSD_MAGIC_2 &&
    bytes[3] === OPSD_MAGIC_3
  );
}

/**
 * Encodes a SceneDiffPacket into a compact binary wire frame (OPSD v1) with
 * string-table deduplication and typed numeric fields.
 * Uses pooled scratch buffers internally and returns an independent trimmed copy.
 */
export function encodeSceneDiffBinary(packet: SceneDiffPacket): Uint8Array {
  const strings = scratchStrings;
  const body = scratchBodyWriter;
  const out = scratchOutWriter;
  strings.length = 0;
  scratchStrMap.clear();
  body.pos = 0;
  out.pos = 0;

  try {
    let pktFlags = 0;
    if (packet.isKeyframe) pktFlags |= PKT_FLAG_KEYFRAME;
    if (packet.inMotion) pktFlags |= PKT_FLAG_IN_MOTION;
    if (packet.pathScheme === 'keyed') pktFlags |= 1 << PKT_FLAG_SCHEME_SHIFT;
    else if (packet.pathScheme === 'positional') pktFlags |= 2 << PKT_FLAG_SCHEME_SHIFT;
    if (packet.fullScene !== undefined) pktFlags |= PKT_FLAG_HAS_FULL_SCENE;
    if (packet.accessibilityTree !== undefined) pktFlags |= PKT_FLAG_HAS_A11Y;

    body.writeUint8(pktFlags);
    body.writeVarUint(packet.seq);
    body.writeVarUint(packet.frameNumber);
    body.writeFloat64(packet.displayTimestampMs);
    body.writeFloat64(packet.sentAtMs);
    body.writeVarUint(internScratchString(packet.sceneHash));

    // Damage rects
    const damageRects = packet.damageRects;
    body.writeVarUint(damageRects.length);
    for (let i = 0; i < damageRects.length; i++) {
      writeRect(body, damageRects[i]);
    }

    // Spring descriptors
    const springs = packet.springs;
    body.writeVarUint(springs.length);
    for (let i = 0; i < springs.length; i++) {
      const s = springs[i];
      body.writeVarUint(internScratchString(s.nodeKey));
      const propIdx =
        s.property === 'translateX'
          ? 0
          : s.property === 'translateY'
            ? 1
            : s.property === 'scale'
              ? 2
              : 3;
      body.writeUint8(propIdx);
      body.writeFloat64(s.from);
      body.writeFloat64(s.to);
      body.writeFloat64(s.velocity);
      body.writeFloat64(s.stiffness);
      body.writeFloat64(s.damping);
      body.writeFloat64(s.mass);
      body.writeFloat64(s.precision);
    }

    // Node patches
    const patches = packet.patches;
    body.writeVarUint(patches.length);
    for (let i = 0; i < patches.length; i++) {
      const p = patches[i];
      if (p.op === 'remove') {
        body.writeUint8(0);
        body.writeVarUint(internScratchString(p.path));
      } else if (!p.node) {
        body.writeUint8(1);
        body.writeVarUint(internScratchString(p.path));
      } else {
        body.writeUint8(2);
        body.writeVarUint(internScratchString(p.path));
        writeNodeBody(body, p.node, internScratchString, true);
      }
    }

    // Optional fullScene
    if (pktFlags & PKT_FLAG_HAS_FULL_SCENE) {
      if (packet.fullScene === null) {
        body.writeUint8(0);
      } else {
        body.writeUint8(1);
        writeSceneNodeRecursive(body, packet.fullScene!, internScratchString);
      }
    }

    // Optional accessibilityTree
    if (pktFlags & PKT_FLAG_HAS_A11Y) {
      writeGenericValue(body, packet.accessibilityTree, internScratchString);
    }

    // Assemble header + string table + body in a single final Uint8Array allocation
    out.writeUint8(OPSD_MAGIC_0);
    out.writeUint8(OPSD_MAGIC_1);
    out.writeUint8(OPSD_MAGIC_2);
    out.writeUint8(OPSD_MAGIC_3);
    out.writeUint8(OPSD_VERSION);
    out.writeVarUint(strings.length);
    for (let i = 0; i < strings.length; i++) {
      out.writeUtf8String(strings[i]);
    }
    const headerLen = out.pos;
    const bodyLen = body.pos;
    const result = new Uint8Array(headerLen + bodyLen);
    result.set(out.buf.subarray(0, headerLen), 0);
    result.set(body.buf.subarray(0, bodyLen), headerLen);
    return result;
  } finally {
    strings.length = 0;
    scratchStrMap.clear();
    body.reset(SCRATCH_MAX_CAPACITY, SCRATCH_INITIAL_CAPACITY);
    out.reset(SCRATCH_MAX_CAPACITY, SCRATCH_INITIAL_CAPACITY);
  }
}

/**
 * Decodes a compact binary wire frame (OPSD v1) back into a SceneDiffPacket.
 */
export function decodeSceneDiffBinary(bytes: Uint8Array): SceneDiffPacket {
  if (bytes.length < 6) {
    throw new Error('Invalid binary SceneDiffPacket: buffer too short');
  }
  if (
    bytes[0] !== OPSD_MAGIC_0 ||
    bytes[1] !== OPSD_MAGIC_1 ||
    bytes[2] !== OPSD_MAGIC_2 ||
    bytes[3] !== OPSD_MAGIC_3
  ) {
    throw new Error('Invalid binary SceneDiffPacket: bad magic header');
  }
  if (bytes[4] !== OPSD_VERSION) {
    throw new Error(`Unsupported binary SceneDiffPacket version: ${bytes[4]}`);
  }

  const r = new BinaryReader(bytes);
  r.pos = 5;

  const strCount = r.readVarUint();
  const strings = new Array<string>(strCount);
  for (let i = 0; i < strCount; i++) {
    strings[i] = r.readUtf8String();
  }

  const pktFlags = r.readUint8();
  const isKeyframe = (pktFlags & PKT_FLAG_KEYFRAME) !== 0;
  const inMotion = (pktFlags & PKT_FLAG_IN_MOTION) !== 0;
  const schemeCode = (pktFlags & PKT_FLAG_SCHEME_MASK) >>> PKT_FLAG_SCHEME_SHIFT;
  const pathScheme: ScenePathScheme | undefined =
    schemeCode === 1 ? 'keyed' : schemeCode === 2 ? 'positional' : undefined;

  const seq = r.readVarUint();
  const frameNumber = r.readVarUint();
  const displayTimestampMs = r.readFloat64();
  const sentAtMs = r.readFloat64();
  const sceneHash = strings[r.readVarUint()];

  const damageCount = r.readVarUint();
  const damageRects = new Array<Rect>(damageCount);
  for (let i = 0; i < damageCount; i++) {
    damageRects[i] = readRect(r);
  }

  const springCount = r.readVarUint();
  const springs = new Array<SpringDescriptor>(springCount);
  for (let i = 0; i < springCount; i++) {
    const nodeKey = strings[r.readVarUint()];
    const propIdx = r.readUint8();
    const property = ANIM_PROPS[propIdx] ?? 'translateX';
    springs[i] = {
      nodeKey,
      property,
      from: r.readFloat64(),
      to: r.readFloat64(),
      velocity: r.readFloat64(),
      stiffness: r.readFloat64(),
      damping: r.readFloat64(),
      mass: r.readFloat64(),
      precision: r.readFloat64(),
    };
  }

  const patchCount = r.readVarUint();
  const patches = new Array<SceneNodePatch>(patchCount);
  for (let i = 0; i < patchCount; i++) {
    const opTag = r.readUint8();
    const path = strings[r.readVarUint()];
    if (opTag === 0) {
      patches[i] = { op: 'remove', path };
    } else if (opTag === 1) {
      patches[i] = { op: 'upsert', path };
    } else {
      const node = readNodeBody(r, strings, true) as FlatNode;
      patches[i] = { op: 'upsert', path, node };
    }
  }

  const packet: SceneDiffPacket = {
    type: 'scene_diff',
    seq,
    frameNumber,
    displayTimestampMs,
    sentAtMs,
    sceneHash,
    isKeyframe,
    inMotion,
    ...(pathScheme !== undefined ? { pathScheme } : {}),
    patches,
    springs,
    damageRects,
  };

  if (pktFlags & PKT_FLAG_HAS_FULL_SCENE) {
    const hasNode = r.readUint8();
    packet.fullScene = hasNode === 0 ? null : readSceneNodeRecursive(r, strings);
  }

  if (pktFlags & PKT_FLAG_HAS_A11Y) {
    packet.accessibilityTree = readGenericValue(r, strings);
  }

  return packet;
}

/**
 * Convenience helper: computes the scene diff and directly encodes it into
 * the compact OPSD v1 binary wire format.
 */
export function encodeSceneDiffToBinary(
  prevRaw: any,
  nextRaw: any,
  options: EncodeDiffOptions
): Uint8Array {
  return encodeSceneDiffBinary(encodeSceneDiff(prevRaw, nextRaw, options));
}

/**
 * Manages controller lock vs. spectator viewers for a streaming session.
 * Exactly one client holds the active controller lock at a time; all others
 * receive live scene diffs as spectators until control is released or transferred.
 */
export class SessionRoleManager {
  private controllerId: string | null = null;
  private clients = new Set<string>();

  connect(clientId: string): RoleAssignedMessage {
    this.clients.add(clientId);
    if (this.controllerId === null) {
      this.controllerId = clientId;
    }
    return {
      type: 'role_assigned',
      clientId,
      role: this.controllerId === clientId ? 'controller' : 'spectator',
      controllerId: this.controllerId,
      spectatorCount: this.getSpectatorCount(),
    };
  }

  disconnect(clientId: string): {
    controllerId: string | null;
    promotedClientId: string | null;
    spectatorCount: number;
  } {
    this.clients.delete(clientId);
    let promotedClientId: string | null = null;

    if (this.controllerId === clientId) {
      const next = this.clients.values().next().value ?? null;
      this.controllerId = next;
      promotedClientId = next;
    }

    return {
      controllerId: this.controllerId,
      promotedClientId,
      spectatorCount: this.getSpectatorCount(),
    };
  }

  claimControl(
    clientId: string,
    force = false
  ): { granted: boolean; controllerId: string | null; previousControllerId: string | null } {
    if (!this.clients.has(clientId)) {
      return { granted: false, controllerId: this.controllerId, previousControllerId: this.controllerId };
    }
    const previousControllerId = this.controllerId;
    if (this.controllerId === null || this.controllerId === clientId || force) {
      this.controllerId = clientId;
      return { granted: true, controllerId: this.controllerId, previousControllerId };
    }
    return { granted: false, controllerId: this.controllerId, previousControllerId };
  }

  releaseControl(clientId: string): boolean {
    if (this.controllerId !== clientId) return false;
    this.controllerId = null;
    return true;
  }

  canSendInput(clientId: string): boolean {
    return this.controllerId === clientId;
  }

  getRole(clientId: string): ClientRole | null {
    if (!this.clients.has(clientId)) return null;
    return this.controllerId === clientId ? 'controller' : 'spectator';
  }

  getSpectatorCount(): number {
    if (this.clients.size === 0) return 0;
    return this.controllerId ? Math.max(0, this.clients.size - 1) : this.clients.size;
  }

  getSnapshot(): {
    controllerId: string | null;
    spectators: string[];
    totalClients: number;
  } {
    const spectators: string[] = [];
    for (const id of this.clients) {
      if (id !== this.controllerId) spectators.push(id);
    }
    return {
      controllerId: this.controllerId,
      spectators,
      totalClients: this.clients.size,
    };
  }
}
