/** Parts an app's drawing where its web views lie in it, because a page is a frame of the browser and not drawing. */

import {
  composeNodeTransform,
  VECTOR_PATH_VERB,
  type AffineMatrix2D,
  type LayoutNode,
  type Rect,
  type SceneNodeInput,
  type VectorDrawOp,
} from '../../core/src/scene.ts';

export interface PlacedWebView {
  /** Key of the web view's node, as scene-commit.ts makes it from the layer id. */
  key: string;
  /** What of the web view shows. */
  seen: Rect;
}

export interface SceneAbove {
  scene: LayoutNode;
  /** The nodes that draw. */
  painted: LayoutNode[];
  /** Their outlines on the screen, as SVG path data: there they take the touches from the page. */
  outline: string;
}

/** Where a web view is on the screen at one moment. */
export interface WebViewGeometry {
  /** Its own box, before `matrix`. */
  rect: Rect;
  matrix: AffineMatrix2D;
  alpha: number;
  /** What the layers around it, and its own corners, let show: SVG path data on the screen, all of which apply. */
  clips: string[];
  /** The box around what shows. */
  seen: Rect;
}

export const IDENTITY: AffineMatrix2D = [1, 0, 0, 0, 1, 0];
/** How far the control points of a quarter circle lie from its corner, as part of the radius. */
const CIRCLE_TO_CORNER = 1 - (4 / 3) * (Math.SQRT2 - 1);
/** A layer that lets less show takes no touches (UIView.hitTest). */
const LEAST_ALPHA = 0.01;

export const mapPoint = ([a, b, c, d, e, f]: AffineMatrix2D, x: number, y: number): [number, number] => [a * x + b * y + c, d * x + e * y + f];

/** The box around a rectangle once it is transformed. */
export function boxAround({ x, y, width, height }: Rect, matrix: AffineMatrix2D): Rect {
  const [a, b, c, d, e, f] = matrix;
  const right = x + width;
  const bottom = y + height;
  const x0 = a * x + b * y + c;
  const y0 = d * x + e * y + f;
  const x1 = a * right + b * y + c;
  const y1 = d * right + e * y + f;
  const x2 = a * x + b * bottom + c;
  const y2 = d * x + e * bottom + f;
  const x3 = a * right + b * bottom + c;
  const y3 = d * right + e * bottom + f;
  const left = Math.min(x0, x1, x2, x3);
  const top = Math.min(y0, y1, y2, y3);
  return { x: left, y: top, width: Math.max(x0, x1, x2, x3) - left, height: Math.max(y0, y1, y2, y3) - top };
}

/** Path data as scene-commit.ts writes it (SVG string or flat VECTOR_PATH_VERB command list), once it is moved and transformed. */
function mapPath(path: string | number[], matrix: AffineMatrix2D, x = 0, y = 0): string {
  if (typeof path === 'string') {
    return path.replace(/(-?[\d.]+(?:e[-+]?\d+)?) (-?[\d.]+(?:e[-+]?\d+)?)/gi, (_, left: string, top: string) =>
      mapPoint(matrix, Number(left) + x, Number(top) + y).join(' ')
    );
  }
  const parts: string[] = [];
  for (let i = 0; i < path.length; ) {
    const verb = path[i++];
    if (verb === VECTOR_PATH_VERB.MOVE && i + 1 < path.length) {
      parts.push(`M ${mapPoint(matrix, path[i++]! + x, path[i++]! + y).join(' ')}`);
    } else if (verb === VECTOR_PATH_VERB.LINE && i + 1 < path.length) {
      parts.push(`L ${mapPoint(matrix, path[i++]! + x, path[i++]! + y).join(' ')}`);
    } else if (verb === VECTOR_PATH_VERB.QUAD && i + 3 < path.length) {
      const p1 = mapPoint(matrix, path[i++]! + x, path[i++]! + y).join(' ');
      const p2 = mapPoint(matrix, path[i++]! + x, path[i++]! + y).join(' ');
      parts.push(`Q ${p1} ${p2}`);
    } else if (verb === VECTOR_PATH_VERB.CUBIC && i + 5 < path.length) {
      const p1 = mapPoint(matrix, path[i++]! + x, path[i++]! + y).join(' ');
      const p2 = mapPoint(matrix, path[i++]! + x, path[i++]! + y).join(' ');
      const p3 = mapPoint(matrix, path[i++]! + x, path[i++]! + y).join(' ');
      parts.push(`C ${p1} ${p2} ${p3}`);
    } else if (verb === VECTOR_PATH_VERB.CLOSE) {
      parts.push('Z');
    } else {
      break;
    }
  }
  return parts.join(' ');
}

/** CACornerMask bits: 1 top left, 2 top right, 4 bottom left, 8 bottom right. */
export function outlineOf({ x, y, width, height }: Rect, matrix: AffineMatrix2D, radius = 0, corners = 15): string {
  const [a, b, c, d, e, f] = matrix;
  const most = Math.min(radius, width / 2, height / 2);
  const right = x + width;
  const bottom = y + height;
  if (most <= 0) {
    return (
      `M ${a * x + b * y + c} ${d * x + e * y + f}` +
      ` L ${a * right + b * y + c} ${d * right + e * y + f}` +
      ` L ${a * right + b * bottom + c} ${d * right + e * bottom + f}` +
      ` L ${a * x + b * bottom + c} ${d * x + e * bottom + f} Z`
    );
  }
  const tl = corners & 1 ? most : 0;
  const tr = corners & 2 ? most : 0;
  const bl = corners & 4 ? most : 0;
  const br = corners & 8 ? most : 0;
  const near = CIRCLE_TO_CORNER;
  const pt = (px: number, py: number) => `${a * px + b * py + c} ${d * px + e * py + f}`;
  return (
    `M ${pt(x + tl, y)} L ${pt(right - tr, y)} C ${pt(right - tr * near, y)} ${pt(right, y + tr * near)} ${pt(right, y + tr)} ` +
    `L ${pt(right, bottom - br)} C ${pt(right, bottom - br * near)} ${pt(right - br * near, bottom)} ${pt(right - br, bottom)} ` +
    `L ${pt(x + bl, bottom)} C ${pt(x + bl * near, bottom)} ${pt(x, bottom - bl * near)} ${pt(x, bottom - bl)} ` +
    `L ${pt(x, y + tl)} C ${pt(x, y + tl * near)} ${pt(x + tl * near, y)} ${pt(x + tl, y)} Z`
  );
}

/** The outline of a mask that is one filled shape or box; null for any other, which a browser frame cannot have. */
function maskOutline(mask: SceneNodeInput, owner: Rect, matrix: AffineMatrix2D): string | null {
  const { left = 0, top = 0, width, height, borderRadius } = mask.style ?? {};
  if (typeof left !== 'number' || typeof top !== 'number') return null;
  const [x, y] = [owner.x + left, owner.y + top];
  const shape = mask.vectorDrawList?.ops.find((op: VectorDrawOp) => op.type === 'path');
  if (shape?.type === 'path') return mapPath(shape.d, matrix, x, y);
  if (typeof width !== 'number' || typeof height !== 'number' || !isSeen(mask.style?.backgroundColor)) return null;
  return outlineOf({ x, y, width, height }, matrix, borderRadius);
}

/** Finds the web views named by `keys` in the drawing. */
export function findWebViews(root: LayoutNode, keys: ReadonlySet<string>): Map<string, WebViewGeometry> {
  const found = new Map<string, WebViewGeometry>();
  type Around = Pick<WebViewGeometry, 'matrix' | 'alpha' | 'clips'> & { box: Rect | null };
  const visit = (node: LayoutNode, around: Around) => {
    if (isHidden(node)) return;
    const style = node.style ?? {};
    const rect = node.presentationRect;
    const matrix = composeNodeTransform(node, around.matrix) ?? IDENTITY;
    const alpha = around.alpha * (node.presentationTransform?.opacity ?? style.opacity ?? 1);
    let { clips, box } = around;
    const isWebView = found.size < keys.size && keys.has(String(node.key));
    const radius = style.borderRadius ?? 0;
    const cut = (outline: string, by: Rect) => {
      clips = [...clips, outline];
      box = box ? intersection(box, by) : by;
    };
    if (style.overflow === 'hidden' || style.overflow === 'scroll' || (isWebView && radius > 0)) {
      cut(outlineOf(rect, matrix, radius, style.maskedCorners), boxAround(rect, matrix));
    }
    const outline = style.mask && maskOutline(style.mask, rect, matrix);
    if (outline) cut(outline, boxAround(rect, matrix));
    if (isWebView) {
      const all = boxAround(rect, matrix);
      const seen = box ? intersection(all, box) : all;
      if (alpha >= LEAST_ALPHA && seen.width > 0 && seen.height > 0) found.set(String(node.key), { rect, matrix, alpha, clips, seen });
      return;
    }
    for (const child of node.children ?? []) visit(child, { matrix, alpha, clips, box });
  };
  visit(root, { matrix: IDENTITY, alpha: 1, clips: [], box: null });
  return found;
}

export interface PartedScene {
  /** The whole drawing, with what goes above a page marked hidden. */
  base: LayoutNode;
  /** Per web view: the drawing between it and the next one, when that or something later covers a page. */
  above: Map<string, SceneAbove>;
  /** The keys in drawing order. */
  order: string[];
}

const CLEAR = /^(?:transparent|rgba\([^)]*,\s*0(?:\.0+)?\))$/;
const isSeen = (color: string | undefined): boolean => color !== undefined && color !== '' && !CLEAR.test(color);

/** True for a node that draws something itself. */
export function paints(node: LayoutNode): boolean {
  const style = node.style ?? {};
  if ((node.presentationTransform?.opacity ?? 1) <= 0) return false;
  return Boolean(
    isSeen(style.backgroundColor) ||
      (style.borderWidth && isSeen(style.borderColor)) ||
      style.linearGradient ||
      isSeen(style.shadowColor) ||
      node.glassEffect ||
      node.text ||
      node.svgPath ||
      node.imageBase64 ||
      node.imageBytes ||
      node.imagePath ||
      node.vectorDrawList?.ops.length
  );
}

export function intersection(a: Rect, b: Rect): Rect {
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
}

export const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const isHidden = (node: LayoutNode): boolean => (node.style as { hidden?: boolean } | undefined)?.hidden === true;

/** What a node still does for the nodes in it once its own drawing is left out: place, clip and fade them. */
function shell(node: LayoutNode, children: LayoutNode[]): LayoutNode {
  const { overflow, borderRadius, cornerCurve, maskedCorners, mask } = node.style ?? {};
  return {
    type: 'View',
    key: node.key,
    style: { overflow, borderRadius, cornerCurve, maskedCorners, mask },
    modelRect: node.modelRect,
    presentationRect: node.presentationRect,
    presentationTransform: node.presentationTransform,
    children,
  };
}

/**
 * Parts `root` at the web views in `placed`. The nodes inside a web view stay below its page, like the
 * background it was given. When nothing drawn later meets a page, `base` is `root` itself.
 */
export function partScene(root: LayoutNode, placed: readonly PlacedWebView[]): PartedScene {
  const byKey = new Map(placed.map((view) => [view.key, view]));
  const order: string[] = [];
  /** The number of web views drawn before a node. */
  const depths = new Map<LayoutNode, number>();
  const matrices = new Map<LayoutNode, AffineMatrix2D>();
  const visit = (node: LayoutNode, inWebView: boolean, around: AffineMatrix2D | null) => {
    if (isHidden(node)) return;
    depths.set(node, order.length);
    const matrix = composeNodeTransform(node, around);
    matrices.set(node, matrix ?? IDENTITY);
    const isWebView = !inWebView && byKey.has(String(node.key));
    for (const child of node.children ?? []) visit(child, inWebView || isWebView, matrix);
    if (isWebView) order.push(String(node.key));
  };
  visit(root, false, null);

  const seenRects = order.map((key) => byKey.get(key)!.seen);
  let firstCovered = order.length;
  const covering = new Set<LayoutNode>();
  for (const [node, depth] of depths) {
    if (depth === 0 || !paints(node)) continue;
    const box = boxAround(node.presentationRect, matrices.get(node)!);
    for (let index = 0; index < depth; index += 1) {
      if (overlaps(seenRects[index]!, box)) {
        covering.add(node);
        if (index < firstCovered) firstCovered = index;
        break;
      }
    }
  }
  const above = new Map<string, SceneAbove>();
  if (firstCovered === order.length) return { base: root, above, order };

  const only = (node: LayoutNode, depth: number, painted: LayoutNode[]): LayoutNode | null => {
    const own = depths.get(node);
    if (own === undefined || own > depth) return null;
    const isOwn = own === depth && paints(node);
    if (isOwn) painted.push(node);
    const children = (node.children ?? []).flatMap((child) => only(child, depth, painted) ?? []);
    if (!isOwn) return children.length > 0 ? shell(node, children) : null;
    return { ...node, children };
  };
  for (let index = firstCovered; index < order.length; index += 1) {
    const painted: LayoutNode[] = [];
    const scene = only(root, index + 1, painted);
    if (!scene) continue;
    // The compositor gives a root without a background one of its own.
    const style = { ...scene.style, backgroundColor: scene.style?.backgroundColor ?? 'rgba(0, 0, 0, 0)' };
    const outlineParts: string[] = [];
    for (const node of painted) {
      if (covering.has(node)) outlineParts.push(outlineOf(node.presentationRect, matrices.get(node)!));
    }
    const outline = outlineParts.join(' ');
    above.set(order[index]!, { scene: { ...scene, style }, painted, outline });
  }

  const below = (node: LayoutNode): LayoutNode => {
    if ((depths.get(node) ?? 0) > firstCovered) return { ...node, style: Object.assign({ ...node.style }, { hidden: true }) };
    let changed = false;
    const children = (node.children ?? []).map((child) => {
      const next = below(child);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...node, children } : node;
  };
  return { base: below(root), above, order };
}
