import { getLayoutShiftOrigin, type LayoutNode, type Rect } from '../../core/src/scene.ts';

/**
 * What changed in one node since the last scene sent to the compositor worker.
 * `0`: nothing, in the node or below it. `{ node }`: a node the worker does not have.
 * `{ move }`: the node and everything below it only moved by that much.
 * Otherwise `own` holds the changed properties and `gone` the names of removed ones, `order` rebuilds the child list from the
 * worker's old one (-1: a new child, given in `kids`), and `kids` changes children by index.
 */
export type SceneDelta =
  | 0
  | { node: unknown }
  | { move: [number, number] }
  | {
      own?: Record<string, unknown>;
      gone?: string[];
      order?: number[];
      kidsMove?: [number, number];
      kids?: Array<[number, SceneDelta]>;
    };

type SceneRecord = Record<string, unknown>;

/** A copy the worker can receive: no functions, and no object shared between two nodes. */
function sendable(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map(sendable);
  const out: SceneRecord = {};
  for (const [key, item] of Object.entries(value)) if (typeof item !== 'function') out[key] = sendable(item);
  return out;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'function' && typeof b === 'function') return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b) || a instanceof Uint8Array || b instanceof Uint8Array) {
    if (a.constructor !== b.constructor) return false;
    const left = a as ArrayLike<unknown>;
    const right = b as ArrayLike<unknown>;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) if (!sameValue(left[i], right[i])) return false;
    return true;
  }
  const left = a as SceneRecord;
  const right = b as SceneRecord;
  let extra = 0;
  for (const key in right) {
    if (!sameValue(left[key], right[key]) || (right[key] === undefined && !(key in left))) return false;
    extra--;
  }
  for (const _ in left) extra++;
  return extra === 0;
}

function countKeys(o: object): number {
  let n = 0;
  for (const _ in o) n++;
  return n;
}

function sameRectObj(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const r1 = a as Rect;
  const r2 = b as Rect;
  return (
    Object.is(r1.x, r2.x) &&
    Object.is(r1.y, r2.y) &&
    Object.is(r1.width, r2.width) &&
    Object.is(r1.height, r2.height) &&
    countKeys(r1) === 4 &&
    countKeys(r2) === 4
  );
}

function samePresentationTransformObj(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const p1 = a as Record<string, unknown>;
  const p2 = b as Record<string, unknown>;
  return (
    Object.is(p1.translateX, p2.translateX) &&
    Object.is(p1.translateY, p2.translateY) &&
    Object.is(p1.scale, p2.scale) &&
    Object.is(p1.scaleX, p2.scaleX) &&
    Object.is(p1.scaleY, p2.scaleY) &&
    Object.is(p1.rotate, p2.rotate) &&
    Object.is(p1.anchorX, p2.anchorX) &&
    Object.is(p1.anchorY, p2.anchorY) &&
    Object.is(p1.opacity, p2.opacity) &&
    countKeys(p1) === 9 &&
    countKeys(p2) === 9
  );
}

/** The properties of `after` that differ from `before`, children aside; null when none do. */
function changedProperties(before: SceneRecord, after: SceneRecord): SceneRecord | null {
  let changed: SceneRecord | null = null;
  for (const key in after) {
    const value = after[key];
    if (key === 'children' || typeof value === 'function') continue;
    const old = before[key];
    if (old === value) {
      if (value !== undefined || key in before) continue;
    } else if (
      (key === 'modelRect' || key === 'presentationRect') &&
      sameRectObj(old, value)
    ) {
      continue;
    } else if (
      key === 'presentationTransform' &&
      samePresentationTransformObj(old, value)
    ) {
      continue;
    } else if (sameValue(old, value)) {
      continue;
    }
    (changed ??= {})[key] = value;
  }
  return changed;
}

function removedProperties(before: SceneRecord, after: SceneRecord): string[] | null {
  let removed: string[] | null = null;
  for (const key in before) {
    if (typeof before[key] === 'function') continue;
    if (after[key] === undefined ? !(key in after) : typeof after[key] === 'function') (removed ??= []).push(key);
  }
  return removed;
}

/** How far a rect moved, when adding that gives exactly the new rect. */
function rectMove(before: Rect, after: Rect): [number, number] | null {
  const dx = after.x - before.x;
  const dy = after.y - before.y;
  const exact =
    Object.is(before.x + dx, after.x) &&
    Object.is(before.y + dy, after.y) &&
    before.width === after.width &&
    before.height === after.height &&
    Object.keys(before).length === 4 &&
    Object.keys(after).length === 4;
  return exact ? [dx, dy] : null;
}

/** The distance a node moved, when its rects are all that changed in it and both moved alike. */
function nodeMove(before: LayoutNode, after: LayoutNode, changed: SceneRecord): [number, number] | null {
  if (Object.keys(changed).some((key) => key !== 'modelRect' && key !== 'presentationRect')) return null;
  const model = rectMove(before.modelRect, after.modelRect);
  const presented = rectMove(before.presentationRect, after.presentationRect);
  return model && presented && model[0] === presented[0] && model[1] === presented[1] ? model : null;
}

function sameNodeId(a: LayoutNode, b: LayoutNode): boolean {
  return a.testID === b.testID && a.key === b.key && a.type === b.type;
}

function encodeNode(before: LayoutNode, after: LayoutNode): SceneDelta {
  if (before === after) return 0;
  const shifted = getLayoutShiftOrigin(after);
  if (shifted && shifted.from === before) return { move: [shifted.dx, shifted.dy] };
  const oldKids = before.children;
  const newKids = after.children;
  if (!Array.isArray(oldKids) || !Array.isArray(newKids)) return { node: sendable(after) };

  const kids: Array<[number, SceneDelta]> = [];
  let order: number[] | undefined;
  if (oldKids !== newKids) {
    const oldLen = oldKids.length;
    const newLen = newKids.length;
    let allInPlace = oldLen === newLen;
    if (allInPlace) {
      for (let i = 0; i < newLen; i++) {
        if (!sameNodeId(oldKids[i]!, newKids[i]!)) {
          allInPlace = false;
          break;
        }
      }
    }
    if (allInPlace) {
      for (let i = 0; i < newLen; i++) {
        const delta = encodeNode(oldKids[i]!, newKids[i]!);
        if (delta !== 0) kids.push([i, delta]);
      }
    } else {
      // Children keep their place in most frames; look a moved one up by its id.
      const idOf = (node: LayoutNode) => `${node.type}|${node.key ?? ''}|${node.testID ?? ''}`;
      const sources = new Array<number>(newLen);
      for (let i = 0; i < newLen; i++) {
        sources[i] = i < oldLen && sameNodeId(oldKids[i]!, newKids[i]!) ? i : -1;
      }
      const byId = new Map<string, number[]>();
      for (let i = 0; i < oldLen; i++) {
        if (i < newLen && sources[i] === i) continue;
        const id = idOf(oldKids[i]!);
        const found = byId.get(id);
        if (found) found.push(i);
        else byId.set(id, [i]);
      }
      for (let i = 0; i < newLen; i++) {
        if (sources[i] === -1) sources[i] = byId.get(idOf(newKids[i]!))?.shift() ?? -1;
      }
      order = sources;
      for (let i = 0; i < newLen; i++) {
        const source = sources[i]!;
        const delta: SceneDelta =
          source === -1 ? { node: sendable(newKids[i]!) } : encodeNode(oldKids[source]!, newKids[i]!);
        if (delta !== 0) kids.push([i, delta]);
      }
    }
  }
  const oldRecord = before as unknown as SceneRecord;
  const newRecord = after as unknown as SceneRecord;
  const own = changedProperties(oldRecord, newRecord);
  const gone = removedProperties(oldRecord, newRecord);
  if (!own && !gone && !order && kids.length === 0) return 0;

  let kidsMove: [number, number] | undefined;
  if (!order && kids.length === newKids.length && newKids.length > 0) {
    const first = kids[0]![1];
    if (first !== 0 && 'move' in first) {
      const dx = first.move[0];
      const dy = first.move[1];
      let allSameMove = true;
      for (let i = 1; i < kids.length; i++) {
        const kd = kids[i]![1];
        if (kd === 0 || !('move' in kd) || kd.move[0] !== dx || kd.move[1] !== dy) {
          allSameMove = false;
          break;
        }
      }
      if (allSameMove) {
        if (own && !gone) {
          const move = nodeMove(before, after, own);
          if (move && move[0] === dx && move[1] === dy) return { move };
        }
        if (newKids.length > 1) kidsMove = [dx, dy];
      }
    }
  } else if (own && !gone && !order && newKids.length === 0) {
    const move = nodeMove(before, after, own);
    if (move) return { move };
  }

  return {
    ...(own ? { own: sendable(own) as SceneRecord } : {}),
    ...(gone ? { gone } : {}),
    ...(order ? { order } : {}),
    ...(kidsMove ? { kidsMove } : kids.length > 0 ? { kids } : {}),
  };
}

export interface CompactDamagePayload {
  damageRects: Rect[];
  damageCount: number;
}

const EMPTY_COMPACT_DAMAGE: CompactDamagePayload = { damageRects: [], damageCount: 0 };

/**
 * Collapses a list of per-node damage rectangles into a single bounding rect when the
 * damage debug overlay is disabled. Preserves the exact AABB union and original rect count
 * so the worker computes the identical `dirtyUnion`, `damageCount`, and pixels without
 * structured-cloning thousands of DamageRect objects across `postMessage`.
 */
export function compactDamageRects(
  damageRects: readonly (Rect | null | undefined)[] | null | undefined
): CompactDamagePayload {
  if (!damageRects || damageRects.length === 0) return EMPTY_COMPACT_DAMAGE;
  const count = damageRects.length;
  let hasAny = false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const r = damageRects[i];
    if (!r || !(r.width > 0) || !(r.height > 0)) continue;
    const x0 = r.x;
    const y0 = r.y;
    const x1 = x0 + r.width;
    const y1 = y0 + r.height;
    if (!hasAny) {
      minX = x0;
      minY = y0;
      maxX = x1;
      maxY = y1;
      hasAny = true;
    } else {
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (x1 > maxX) maxX = x1;
      if (y1 > maxY) maxY = y1;
    }
  }
  return hasAny
    ? { damageRects: [{ x: minX, y: minY, width: maxX - minX, height: maxY - minY }], damageCount: count }
    : { damageRects: [], damageCount: count };
}

/**
 * Turns each scene into its difference from the one encoded before it, for one compositor worker that applies
 * them in order (`applySceneDelta` in compositor-worker.js). Laid-out scenes are never changed in place.
 */
export class SceneDeltaEncoder {
  private sent: LayoutNode | null = null;

  encode(scene: LayoutNode): SceneDelta {
    const delta = this.sent ? encodeNode(this.sent, scene) : { node: sendable(scene) };
    this.sent = scene;
    return delta;
  }

  reset(): void {
    this.sent = null;
  }
}
