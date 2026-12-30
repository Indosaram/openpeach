/**
 * OpenPeach QA — Page Comparison Against a Physical Device
 *
 * Compares one rendered page with a device capture of the same page. A plain
 * pixel count hides a missing icon on a large screen, so this reports each
 * place that differs instead:
 *
 * - elements: every text the device shows must exist, once per occurrence, with
 *   its frame within the tolerance;
 * - regions: every pixel must lie within the colour range its neighbours cover
 *   on the other side, in both directions. That allows sub-tolerance shifts and
 *   anti-aliasing but not a missing, recoloured or differently shaped mark.
 */

export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageElement {
  text: string;
  /** Frame in logical units (pt on iOS, dp on Android). */
  frame: PageRect;
}

export interface PageCapture {
  /** Size in physical pixels. */
  width: number;
  height: number;
  rgba: Uint8Array;
  elements: readonly PageElement[];
}

export interface PageCompareOptions {
  /** Physical pixels per logical unit, read from the device. */
  scale: number;
  /** Allowed offset of any edge, in logical units. */
  tolerance: number;
  /** Allowed per-channel difference (0..255), measured from repeated device captures. */
  channelTolerance: number;
  /** Live regions to ignore, in logical units. */
  masks?: readonly PageRect[];
}

export type PageDifference =
  | { kind: 'missing-text' | 'extra-text'; text: string; frame: PageRect }
  | { kind: 'moved-text'; text: string; frame: PageRect; actual: PageRect; offset: number }
  | { kind: 'pixels'; frame: PageRect; pixels: number };

export interface PageCompareResult {
  passed: boolean;
  differences: PageDifference[];
}

export function comparePage(
  expected: PageCapture,
  actual: PageCapture,
  options: PageCompareOptions
): PageCompareResult {
  const { width, height } = expected;
  if (actual.width !== width || actual.height !== height) {
    throw new RangeError(
      `comparePage: ${actual.width}x${actual.height} does not match the device's ${width}x${height}`
    );
  }
  for (const [name, capture] of Object.entries({ expected, actual })) {
    if (capture.rgba.length !== width * height * 4) {
      throw new RangeError(`comparePage: ${name} has ${capture.rgba.length} bytes, not ${width * height * 4}`);
    }
  }
  const masks = options.masks ?? [];
  const differences = [
    ...compareElements(expected.elements, actual.elements, options.tolerance, masks),
    ...compareRegions(expected, actual, options, masks),
  ];
  return { passed: differences.length === 0, differences };
}

function compareElements(
  expected: readonly PageElement[],
  actual: readonly PageElement[],
  tolerance: number,
  masks: readonly PageRect[]
): PageDifference[] {
  const seen = (one: PageElement) => one.text !== '' && !masks.some((mask) => overlaps(mask, one.frame));
  const wanted = expected.filter(seen);
  const left = new Set(actual.filter(seen));
  const pairs = wanted
    .flatMap((want) =>
      [...left].filter((have) => have.text === want.text).map((have) => ({ want, have, offset: offsetOf(want.frame, have.frame) }))
    )
    .sort((a, b) => a.offset - b.offset);
  const unmatched = new Set(wanted);
  const differences: PageDifference[] = [];
  for (const { want, have, offset } of pairs) {
    if (!unmatched.has(want) || !left.has(have)) continue;
    unmatched.delete(want);
    left.delete(have);
    if (offset > tolerance) {
      differences.push({ kind: 'moved-text', text: want.text, frame: want.frame, actual: have.frame, offset });
    }
  }
  for (const { text, frame } of unmatched) differences.push({ kind: 'missing-text', text, frame });
  for (const { text, frame } of left) differences.push({ kind: 'extra-text', text, frame });
  return differences;
}

function offsetOf(a: PageRect, b: PageRect): number {
  return Math.max(
    Math.abs(a.x - b.x),
    Math.abs(a.y - b.y),
    Math.abs(a.x + a.width - b.x - b.width),
    Math.abs(a.y + a.height - b.y - b.height)
  );
}

function overlaps(a: PageRect, b: PageRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function compareRegions(
  expected: PageCapture,
  actual: PageCapture,
  { scale, tolerance, channelTolerance }: PageCompareOptions,
  masks: readonly PageRect[]
): PageDifference[] {
  const { width, height } = expected;
  const reach = Math.round(tolerance * scale);
  const differs = new Uint8Array(width * height);
  for (let channel = 0; channel < 3; channel++) {
    const want = plane(expected.rgba, channel);
    const have = plane(actual.rgba, channel);
    markOutside(want, have, width, height, reach, channelTolerance, differs);
    markOutside(have, want, width, height, reach, channelTolerance, differs);
  }
  for (const mask of masks) {
    const right = Math.min(width, Math.ceil((mask.x + mask.width) * scale));
    const bottom = Math.min(height, Math.ceil((mask.y + mask.height) * scale));
    for (let y = Math.max(0, Math.floor(mask.y * scale)); y < bottom; y++) {
      const from = Math.max(0, Math.floor(mask.x * scale));
      if (from < right) differs.fill(0, y * width + from, y * width + right);
    }
  }
  return regions(differs, width, height, reach + 1).map(({ frame, pixels }) => ({
    kind: 'pixels',
    pixels,
    frame: { x: frame.x / scale, y: frame.y / scale, width: frame.width / scale, height: frame.height / scale },
  }));
}

function plane(rgba: Uint8Array, channel: number): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4 + channel];
  return out;
}

function markOutside(
  values: Uint8Array,
  others: Uint8Array,
  width: number,
  height: number,
  reach: number,
  slack: number,
  differs: Uint8Array
): void {
  const low = spread(others, width, height, reach, Math.min);
  const high = spread(others, width, height, reach, Math.max);
  for (let i = 0; i < values.length; i++) {
    if (values[i] < low[i] - slack || values[i] > high[i] + slack) differs[i] = 1;
  }
}

function spread(
  values: Uint8Array,
  width: number,
  height: number,
  reach: number,
  pick: (a: number, b: number) => number
): Uint8Array {
  const rows = new Uint8Array(values.length);
  const out = new Uint8Array(values.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let value = values[y * width + x];
      for (let near = Math.max(0, x - reach); near <= Math.min(width - 1, x + reach); near++) {
        value = pick(value, values[y * width + near]);
      }
      rows[y * width + x] = value;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let value = rows[y * width + x];
      for (let near = Math.max(0, y - reach); near <= Math.min(height - 1, y + reach); near++) {
        value = pick(value, rows[near * width + x]);
      }
      out[y * width + x] = value;
    }
  }
  return out;
}

/** Groups marked pixels no further than `gap` apart, so one wrong glyph is one difference. */
function regions(marked: Uint8Array, width: number, height: number, gap: number): { frame: PageRect; pixels: number }[] {
  const found: { frame: PageRect; pixels: number }[] = [];
  for (let start = 0; start < marked.length; start++) {
    if (marked[start] === 0) continue;
    marked[start] = 0;
    const queue = [start];
    let left = width;
    let top = height;
    let right = 0;
    let bottom = 0;
    for (let head = 0; head < queue.length; head++) {
      const x = queue[head] % width;
      const y = (queue[head] - x) / width;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let ny = Math.max(0, y - gap); ny <= Math.min(height - 1, y + gap); ny++) {
        for (let nx = Math.max(0, x - gap); nx <= Math.min(width - 1, x + gap); nx++) {
          const next = ny * width + nx;
          if (marked[next] === 0) continue;
          marked[next] = 0;
          queue.push(next);
        }
      }
    }
    found.push({ frame: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }, pixels: queue.length });
  }
  return found;
}
