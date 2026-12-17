/**
 * OpenPeach Scroll Physics & Viewport Virtualization Engine
 *
 * Pure deterministic, zero-dependency TypeScript module (works in both Bun and Browser):
 * - Inertial scroll deceleration (`stepScrollMomentum`, iOS UIScrollView exponential decay)
 * - Rubber-band overscroll resistance (`applyRubberBand`, `applyRubberBandDrag`)
 * - Critically-damped spring bounce-back to `[minScroll, maxScroll]`
 * - O(1) uniform / O(log N) variable viewport virtualization window (`computeVirtualWindow`)
 */

export interface ScrollPhysicsConfig {
  /** Exponential deceleration rate per millisecond (iOS normal = 0.998, fast = 0.99). */
  decelerationRate?: number;
  /** iOS rubber-band resistance constant (default 0.55). */
  rubberBandFactor?: number;
  /** Spring stiffness for rubber-band bounce-back (default 220). */
  bounceStiffness?: number;
  /** Spring damping for rubber-band bounce-back (default 30, critically damped for stiffness=220). */
  bounceDamping?: number;
  /** Mass for bounce-back spring (default 1). */
  bounceMass?: number;
  /** Velocity threshold (px/s) below which momentum settles to 0 (default 5). */
  restVelocityThreshold?: number;
  /** Overscroll displacement threshold (px) below which bounce snaps to boundary (default 0.25). */
  restDisplacementThreshold?: number;
  /** Maximum velocity clamp (px/s) to guard against extreme/malformed flicks (default 12000). */
  maxVelocity?: number;
  /** Fixed sub-step ceiling in seconds for numerical stability (default 1/120). */
  maxSubStepSec?: number;
}

export interface ScrollMomentumState {
  /** Current scroll offset in logical pixels (may be < minScroll or > maxScroll during overscroll). */
  offset: number;
  /** Current scroll velocity in logical pixels per second. */
  velocity: number;
  /** Minimum valid scroll offset (typically 0). */
  minScroll: number;
  /** Maximum valid scroll offset (>= minScroll). */
  maxScroll: number;
  /** Viewport dimension along the scroll axis (used for rubber-band resistance). */
  viewportSize: number;
  /** True when velocity and overscroll have deterministically settled. */
  settled: boolean;
  /** True while user pointer/touch is actively dragging. */
  dragging?: boolean;
}

export interface VirtualWindowInput {
  itemCount: number;
  scrollOffset: number;
  viewportSize: number;
  /** Uniform item extent (px) or array of per-item extents (px). */
  itemSize: number | ReadonlyArray<number>;
  /** Gap or separator size between adjacent items (default 0). */
  gap?: number;
  /** Overscan margin (px) above and below viewport (default 128). */
  overscan?: number;
  /** Optional header extent before item 0 (default 0). */
  headerSize?: number;
}

export interface VirtualWindowResult {
  startIndex: number;
  endIndex: number;
  visibleCount: number;
  totalCount: number;
  totalContentSize: number;
  leadingSpacerSize: number;
  trailingSpacerSize: number;
  windowStartPx: number;
  windowEndPx: number;
}

export const DEFAULT_SCROLL_PHYSICS: Required<ScrollPhysicsConfig> = {
  decelerationRate: 0.998,
  rubberBandFactor: 0.55,
  bounceStiffness: 220,
  bounceDamping: 30,
  bounceMass: 1,
  restVelocityThreshold: 5,
  restDisplacementThreshold: 0.25,
  maxVelocity: 12000,
  maxSubStepSec: 1 / 120,
};

function sanitizeNumber(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function cleanZero(value: number): number {
  return Math.abs(value) < 1e-9 ? 0 : value;
}

function round3(value: number): number {
  return cleanZero(Math.round(value * 1000) / 1000);
}

/**
 * iOS UIScrollView-style rubber-band mapping:
 *   f(x) = sign(x) * (1 - 1 / ((|x| * c / d) + 1)) * d
 * Strictly monotonic, bounded asymptotically by `dimension`.
 */
export function applyRubberBand(
  overscroll: number,
  dimension: number,
  factor: number = DEFAULT_SCROLL_PHYSICS.rubberBandFactor
): number {
  if (!Number.isFinite(overscroll) || overscroll === 0) return 0;
  const d = Number.isFinite(dimension) && dimension > 0 ? dimension : 100;
  return round3(rubberBand(overscroll, d, sanitizeRubberBandFactor(factor)));
}

function sanitizeRubberBandFactor(factor: number): number {
  return Number.isFinite(factor) && factor > 0 ? Math.min(factor, 1) : 0.55;
}

/** Unrounded `applyRubberBand` for a sanitized dimension `d` and factor `c`. */
function rubberBand(overscroll: number, d: number, c: number): number {
  return Math.sign(overscroll) * (1 - 1 / ((Math.abs(overscroll) * c) / d + 1)) * d;
}

/** Inverse of `rubberBand`: the raw finger overscroll that bands to `banded` (|banded| < d). */
function inverseRubberBand(banded: number, d: number, c: number): number {
  const abs = Math.abs(banded);
  return (Math.sign(banded) * (d / c) * abs) / (d - abs);
}

/**
 * Applies a raw drag delta to a scroll offset, introducing rubber-band resistance
 * whenever dragging past `minScroll` or `maxScroll`.
 *
 * Path-independent: the current overscroll is mapped back through the inverse band to
 * the raw (unbanded) finger position, the delta is added in raw space, and the band is
 * re-applied. One 300px drag and thirty 10px drags land on the same offset, and dragging
 * back retraces the band instead of moving content 1:1.
 */
export function applyRubberBandDrag(
  currentOffset: number,
  delta: number,
  minScroll: number,
  maxScroll: number,
  viewportSize: number,
  factor: number = DEFAULT_SCROLL_PHYSICS.rubberBandFactor
): number {
  const safeMin = sanitizeNumber(minScroll, 0);
  const safeMax = Math.max(safeMin, sanitizeNumber(maxScroll, safeMin));
  const safeOffset = sanitizeNumber(currentOffset, safeMin);
  const safeDelta = sanitizeNumber(delta, 0);
  const safeViewport = Number.isFinite(viewportSize) && viewportSize > 0 ? viewportSize : 100;

  if (safeDelta === 0) return safeOffset;

  const c = sanitizeRubberBandFactor(factor);
  const maxOverscroll = safeViewport * 0.85;
  const rawOffset =
    safeOffset < safeMin
      ? safeMin + inverseRubberBand(Math.max(safeOffset - safeMin, -maxOverscroll), safeViewport, c)
      : safeOffset > safeMax
        ? safeMax + inverseRubberBand(Math.min(safeOffset - safeMax, maxOverscroll), safeViewport, c)
        : safeOffset;
  const rawNext = rawOffset + safeDelta;

  if (rawNext < safeMin) {
    return round3(safeMin + Math.max(-maxOverscroll, rubberBand(rawNext - safeMin, safeViewport, c)));
  }
  if (rawNext > safeMax) {
    return round3(safeMax + Math.min(maxOverscroll, rubberBand(rawNext - safeMax, safeViewport, c)));
  }
  return round3(rawNext);
}

/**
 * Deterministically advances inertial scroll momentum and rubber-band bounce-back
 * by `dtSec` seconds using fixed sub-stepping.
 */
export function stepScrollMomentum(
  state: ScrollMomentumState,
  dtSec: number,
  config: ScrollPhysicsConfig = {}
): ScrollMomentumState {
  const cfg = { ...DEFAULT_SCROLL_PHYSICS, ...config };
  const minScroll = sanitizeNumber(state.minScroll, 0);
  const maxScroll = Math.max(minScroll, sanitizeNumber(state.maxScroll, minScroll));
  const viewportSize =
    Number.isFinite(state.viewportSize) && state.viewportSize > 0 ? state.viewportSize : 100;

  let offset = sanitizeNumber(state.offset, minScroll);
  let velocity = sanitizeNumber(state.velocity, 0);
  if (velocity > cfg.maxVelocity) velocity = cfg.maxVelocity;
  if (velocity < -cfg.maxVelocity) velocity = -cfg.maxVelocity;

  const safeDt = sanitizeNumber(dtSec, 0);
  if (safeDt <= 0 || state.dragging) {
    const inBounds = offset >= minScroll && offset <= maxScroll;
    const settled = !state.dragging && inBounds && Math.abs(velocity) < cfg.restVelocityThreshold;
    return {
      offset: round3(offset),
      velocity: settled ? 0 : round3(velocity),
      minScroll,
      maxScroll,
      viewportSize,
      settled,
      dragging: state.dragging,
    };
  }

  const maxOverscroll = viewportSize * 0.85;
  const clampedDt = Math.min(safeDt, 0.25); // Prevent spiral-of-death on huge frame jumps
  const subSteps = Math.max(1, Math.ceil(clampedDt / cfg.maxSubStepSec));
  const stepSec = clampedDt / subSteps;
  const stepMs = stepSec * 1000;
  const decayFactor = Math.pow(cfg.decelerationRate, stepMs);

  let settled = false;

  for (let i = 0; i < subSteps; i++) {
    const belowMin = offset < minScroll;
    const aboveMax = offset > maxScroll;

    if (belowMin || aboveMax) {
      const boundary = belowMin ? minScroll : maxScroll;
      const displacement = offset - boundary;
      // Extra damping when moving further into overscroll so rubber-band turns around rapidly
      const movingOutward = displacement * velocity > 0;
      const effectiveDamping = movingOutward ? cfg.bounceDamping * 2.4 : cfg.bounceDamping;
      const accel =
        (-cfg.bounceStiffness * displacement - effectiveDamping * velocity) / cfg.bounceMass;

      velocity += accel * stepSec;
      offset += velocity * stepSec;

      // Enforce physical rubber-band asymptote
      if (offset < minScroll - maxOverscroll) {
        offset = minScroll - maxOverscroll;
        if (velocity < 0) velocity = 0;
      } else if (offset > maxScroll + maxOverscroll) {
        offset = maxScroll + maxOverscroll;
        if (velocity > 0) velocity = 0;
      }

      if (
        Math.abs(offset - boundary) < cfg.restDisplacementThreshold &&
        Math.abs(velocity) < cfg.restVelocityThreshold
      ) {
        offset = boundary;
        velocity = 0;
        settled = true;
        break;
      }
    } else {
      velocity *= decayFactor;
      offset += velocity * stepSec;

      if (
        offset >= minScroll &&
        offset <= maxScroll &&
        Math.abs(velocity) < cfg.restVelocityThreshold
      ) {
        velocity = 0;
        settled = true;
        break;
      }
    }
  }

  return {
    offset: settled ? (offset === minScroll ? minScroll : offset === maxScroll ? maxScroll : round3(offset)) : round3(offset),
    velocity: settled ? 0 : round3(velocity),
    minScroll,
    maxScroll,
    viewportSize,
    settled,
    dragging: false,
  };
}

const DEFAULT_ITEM_SIZE = 48;

/**
 * Prefix sums of sanitized per-item extents, cached per `itemSize` array identity so
 * repeated window queries over the same (immutable) size array are O(log N), not O(N).
 * `prefix[i]` is the summed extent of items `[0, i)`.
 */
const itemSizePrefixCache = new WeakMap<ReadonlyArray<number>, Float64Array>();

function getItemSizePrefix(sizes: ReadonlyArray<number>): Float64Array {
  let prefix = itemSizePrefixCache.get(sizes);
  if (!prefix) {
    prefix = new Float64Array(sizes.length + 1);
    for (let i = 0; i < sizes.length; i++) {
      prefix[i + 1] = prefix[i]! + Math.max(1, sanitizeNumber(sizes[i] ?? DEFAULT_ITEM_SIZE, DEFAULT_ITEM_SIZE));
    }
    itemSizePrefixCache.set(sizes, prefix);
  }
  return prefix;
}

/** Summed extent of items `[0, count)`; items past the array end use the default extent. */
function prefixExtent(prefix: Float64Array, count: number): number {
  const known = prefix.length - 1;
  return count <= known ? prefix[count]! : prefix[known]! + (count - known) * DEFAULT_ITEM_SIZE;
}

/**
 * Computes the visible item index range `[startIndex, endIndex]` and spacer dimensions
 * for a virtualized list viewport `[scrollOffset - overscan, scrollOffset + viewportSize + overscan]`.
 */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindowResult {
  const itemCount = Math.max(0, Math.floor(sanitizeNumber(input.itemCount, 0)));
  const scrollOffset = sanitizeNumber(input.scrollOffset, 0);
  const viewportSize = sanitizeNumber(input.viewportSize, 0);
  const gap = Math.max(0, sanitizeNumber(input.gap ?? 0, 0));
  const overscan = Math.max(0, sanitizeNumber(input.overscan ?? 128, 128));
  const headerSize = Math.max(0, sanitizeNumber(input.headerSize ?? 0, 0));

  const windowStartPx = scrollOffset - overscan;
  const windowEndPx = scrollOffset + viewportSize + overscan;

  if (itemCount === 0 || viewportSize <= 0) {
    const totalContentSize =
      itemCount === 0
        ? headerSize
        : typeof input.itemSize === 'number'
          ? headerSize + itemCount * Math.max(1, sanitizeNumber(input.itemSize, 48)) + Math.max(0, itemCount - 1) * gap
          : headerSize +
            prefixExtent(getItemSizePrefix(input.itemSize), itemCount) +
            Math.max(0, itemCount - 1) * gap;
    return {
      startIndex: 0,
      endIndex: -1,
      visibleCount: 0,
      totalCount: itemCount,
      totalContentSize,
      leadingSpacerSize: 0,
      trailingSpacerSize: 0,
      windowStartPx,
      windowEndPx,
    };
  }

  if (typeof input.itemSize === 'number') {
    const itemSize = Math.max(1, sanitizeNumber(input.itemSize, 48));
    const stride = itemSize + gap;
    const totalItemsExtent = itemCount * itemSize + Math.max(0, itemCount - 1) * gap;
    const totalContentSize = headerSize + totalItemsExtent;

    const rawStart = Math.floor((windowStartPx - headerSize) / stride);
    const rawEnd = Math.floor((windowEndPx - headerSize) / stride);

    if (rawEnd < 0 || rawStart >= itemCount) {
      return {
        startIndex: 0,
        endIndex: -1,
        visibleCount: 0,
        totalCount: itemCount,
        totalContentSize,
        leadingSpacerSize: 0,
        trailingSpacerSize: totalItemsExtent,
        windowStartPx,
        windowEndPx,
      };
    }

    const startIndex = Math.max(0, Math.min(itemCount - 1, rawStart));
    const endIndex = Math.max(startIndex, Math.min(itemCount - 1, rawEnd));
    const visibleCount = endIndex - startIndex + 1;

    const leadingSpacerSize = startIndex * stride;
    const renderedEndOffset = endIndex * stride + itemSize;
    const trailingSpacerSize = Math.max(0, totalItemsExtent - renderedEndOffset);

    return {
      startIndex,
      endIndex,
      visibleCount,
      totalCount: itemCount,
      totalContentSize,
      leadingSpacerSize,
      trailingSpacerSize,
      windowStartPx,
      windowEndPx,
    };
  }

  // Variable item sizes: cached prefix sums + binary search over item start/end offsets
  const prefix = getItemSizePrefix(input.itemSize);
  const itemStart = (i: number) => headerSize + prefixExtent(prefix, i) + i * gap;
  const itemEnd = (i: number) => headerSize + prefixExtent(prefix, i + 1) + i * gap;
  const totalContentSize = itemEnd(itemCount - 1);
  const totalItemsExtent = totalContentSize - headerSize;

  if (windowEndPx < headerSize || windowStartPx > totalContentSize) {
    return {
      startIndex: 0,
      endIndex: -1,
      visibleCount: 0,
      totalCount: itemCount,
      totalContentSize,
      leadingSpacerSize: 0,
      trailingSpacerSize: totalItemsExtent,
      windowStartPx,
      windowEndPx,
    };
  }

  // Binary search first item whose end > windowStartPx
  let lo = 0;
  let hi = itemCount - 1;
  let startIndex = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (itemEnd(mid) >= windowStartPx) {
      startIndex = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  // Binary search last item whose start <= windowEndPx
  lo = startIndex;
  hi = itemCount - 1;
  let endIndex = startIndex;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (itemStart(mid) <= windowEndPx) {
      endIndex = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const leadingSpacerSize = Math.max(0, itemStart(startIndex) - headerSize);
  const trailingSpacerSize = Math.max(0, totalContentSize - itemEnd(endIndex));

  return {
    startIndex,
    endIndex,
    visibleCount: endIndex - startIndex + 1,
    totalCount: itemCount,
    totalContentSize,
    leadingSpacerSize,
    trailingSpacerSize,
    windowStartPx,
    windowEndPx,
  };
}
