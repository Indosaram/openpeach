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
  const byText = new Map<string, PageElement[]>();
  for (const have of left) {
    let bucket = byText.get(have.text);
    if (bucket === undefined) {
      bucket = [];
      byText.set(have.text, bucket);
    }
    bucket.push(have);
  }
  const pairs: { want: PageElement; have: PageElement; offset: number }[] = [];
  for (const want of wanted) {
    const candidates = byText.get(want.text);
    if (candidates === undefined) continue;
    for (const have of candidates) {
      pairs.push({ want, have, offset: offsetOf(want.frame, have.frame) });
    }
  }
  pairs.sort((a, b) => a.offset - b.offset);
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

const SPARSE_THRESHOLD = 0.05;

function compareRegions(
  expected: PageCapture,
  actual: PageCapture,
  { scale, tolerance, channelTolerance }: PageCompareOptions,
  masks: readonly PageRect[]
): PageDifference[] {
  const { width, height } = expected;
  const pixelCount = width * height;
  if (pixelCount === 0) return [];

  const reach = Math.round(tolerance * scale);
  const effectiveReach = reach > 0 ? reach : 0;
  const eRgba = expected.rgba;
  const aRgba = actual.rgba;
  const slack = channelTolerance;

  let differs: Uint8Array | null = null;
  if (effectiveReach === 0) {
    for (let i = 0, off = 0; i < pixelCount; i++, off += 4) {
      const dR = eRgba[off] - aRgba[off];
      const dG = eRgba[off + 1] - aRgba[off + 1];
      const dB = eRgba[off + 2] - aRgba[off + 2];
      if (dR > slack || dR < -slack || dG > slack || dG < -slack || dB > slack || dB < -slack) {
        if (differs === null) differs = new Uint8Array(pixelCount);
        differs[i] = 1;
      }
    }
    if (differs === null) return [];
  } else {
    // Fast path: any pixel where all 3 RGB channels are within `slack` at (x, y)
    // is mathematically guaranteed to pass both directional neighborhood checks.
    const sparseLimit = Math.floor(pixelCount * SPARSE_THRESHOLD);
    const suspects: number[] = [];
    let dense = false;
    for (let i = 0, off = 0; i < pixelCount; i++, off += 4) {
      const dR = eRgba[off] - aRgba[off];
      if (dR > slack || dR < -slack) {
        if (suspects.length >= sparseLimit) {
          dense = true;
          break;
        }
        suspects.push(i);
        continue;
      }
      const dG = eRgba[off + 1] - aRgba[off + 1];
      if (dG > slack || dG < -slack) {
        if (suspects.length >= sparseLimit) {
          dense = true;
          break;
        }
        suspects.push(i);
        continue;
      }
      const dB = eRgba[off + 2] - aRgba[off + 2];
      if (dB > slack || dB < -slack) {
        if (suspects.length >= sparseLimit) {
          dense = true;
          break;
        }
        suspects.push(i);
      }
    }

    if (!dense && suspects.length === 0) return [];

    differs = new Uint8Array(pixelCount);
    if (!dense) {
      markSparse(eRgba, aRgba, width, height, effectiveReach, slack, suspects, differs);
    } else {
      markDenseVhgw(eRgba, aRgba, width, height, effectiveReach, slack, differs);
    }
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

function markSparse(
  eRgba: Uint8Array,
  aRgba: Uint8Array,
  width: number,
  height: number,
  reach: number,
  slack: number,
  suspects: readonly number[],
  differs: Uint8Array
): void {
  const maxX = width - 1;
  const maxY = height - 1;
  for (let s = 0; s < suspects.length; s++) {
    const idx = suspects[s];
    const x = idx % width;
    const y = (idx - x) / width;
    const x0 = x > reach ? x - reach : 0;
    const x1 = x + reach < maxX ? x + reach : maxX;
    const y0 = y > reach ? y - reach : 0;
    const y1 = y + reach < maxY ? y + reach : maxY;
    const base = idx * 4;

    for (let c = 0; c < 3; c++) {
      const eVal = eRgba[base + c];
      const aVal = aRgba[base + c];
      const diff = eVal - aVal;
      if (diff <= slack && diff >= -slack) continue;

      let aMin = aVal;
      let aMax = aVal;
      let eMin = eVal;
      let eMax = eVal;
      let passed = false;

      outer: for (let ny = y0; ny <= y1; ny++) {
        let off = (ny * width + x0) * 4 + c;
        for (let nx = x0; nx <= x1; nx++, off += 4) {
          const av = aRgba[off];
          if (av < aMin) aMin = av;
          if (av > aMax) aMax = av;
          const ev = eRgba[off];
          if (ev < eMin) eMin = ev;
          if (ev > eMax) eMax = ev;
          if (
            eVal >= aMin - slack &&
            eVal <= aMax + slack &&
            aVal >= eMin - slack &&
            aVal <= eMax + slack
          ) {
            passed = true;
            break outer;
          }
        }
      }

      if (!passed) {
        differs[idx] = 1;
        break;
      }
    }
  }
}

function markDenseVhgw(
  eRgba: Uint8Array,
  aRgba: Uint8Array,
  width: number,
  height: number,
  reach: number,
  slack: number,
  differs: Uint8Array
): void {
  const pixelCount = width * height;
  const scratchMin = new Uint8Array(pixelCount);
  const scratchMax = new Uint8Array(pixelCount);
  const lineLen = width > height ? width : height;
  const prefixMin = new Uint8Array(lineLen);
  const suffixMin = new Uint8Array(lineLen);
  const prefixMax = new Uint8Array(lineLen);
  const suffixMax = new Uint8Array(lineLen);

  for (let channel = 0; channel < 3; channel++) {
    markOutsideVhgw(
      eRgba,
      aRgba,
      channel,
      width,
      height,
      reach,
      slack,
      differs,
      scratchMin,
      scratchMax,
      prefixMin,
      suffixMin,
      prefixMax,
      suffixMax
    );
    markOutsideVhgw(
      aRgba,
      eRgba,
      channel,
      width,
      height,
      reach,
      slack,
      differs,
      scratchMin,
      scratchMax,
      prefixMin,
      suffixMin,
      prefixMax,
      suffixMax
    );
  }
}

function markOutsideVhgw(
  valuesRgba: Uint8Array,
  othersRgba: Uint8Array,
  channel: number,
  width: number,
  height: number,
  reach: number,
  slack: number,
  differs: Uint8Array,
  scratchMin: Uint8Array,
  scratchMax: Uint8Array,
  prefixMin: Uint8Array,
  suffixMin: Uint8Array,
  prefixMax: Uint8Array,
  suffixMax: Uint8Array
): void {
  const blockSize = reach * 2 + 1;

  // Horizontal pass: 1D Van Herk-Gil-Werman min/max per row -> scratchMin/scratchMax.
  const lastRowBlockStart = Math.floor((width - 1) / blockSize) * blockSize;
  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    for (let blockStart = 0; blockStart < width; blockStart += blockSize) {
      const blockEnd = blockStart + blockSize < width ? blockStart + blockSize - 1 : width - 1;
      let pMin = othersRgba[(rowStart + blockStart) * 4 + channel];
      let pMax = pMin;
      prefixMin[blockStart] = pMin;
      prefixMax[blockStart] = pMax;
      for (let x = blockStart + 1; x <= blockEnd; x++) {
        const v = othersRgba[(rowStart + x) * 4 + channel];
        if (v < pMin) pMin = v;
        if (v > pMax) pMax = v;
        prefixMin[x] = pMin;
        prefixMax[x] = pMax;
      }
      let sMin = othersRgba[(rowStart + blockEnd) * 4 + channel];
      let sMax = sMin;
      suffixMin[blockEnd] = sMin;
      suffixMax[blockEnd] = sMax;
      for (let x = blockEnd - 1; x >= blockStart; x--) {
        const v = othersRgba[(rowStart + x) * 4 + channel];
        if (v < sMin) sMin = v;
        if (v > sMax) sMax = v;
        suffixMin[x] = sMin;
        suffixMax[x] = sMax;
      }
    }
    for (let x = 0; x < width; x++) {
      const left = x > reach ? x - reach : 0;
      const right = x + reach < width ? x + reach : width - 1;
      let hMin: number;
      let hMax: number;
      if (left === 0) {
        hMin = prefixMin[right];
        hMax = prefixMax[right];
      } else if (right === width - 1 && left >= lastRowBlockStart) {
        hMin = suffixMin[left];
        hMax = suffixMax[left];
      } else {
        const aMin = suffixMin[left];
        const bMin = prefixMin[right];
        hMin = aMin < bMin ? aMin : bMin;
        const aMax = suffixMax[left];
        const bMax = prefixMax[right];
        hMax = aMax > bMax ? aMax : bMax;
      }
      scratchMin[rowStart + x] = hMin;
      scratchMax[rowStart + x] = hMax;
    }
  }

  // Vertical pass: 1D VHGW on scratchMin/scratchMax per column, comparing directly against valuesRgba.
  const lastColBlockStart = Math.floor((height - 1) / blockSize) * blockSize;
  for (let x = 0; x < width; x++) {
    for (let blockStart = 0; blockStart < height; blockStart += blockSize) {
      const blockEnd = blockStart + blockSize < height ? blockStart + blockSize - 1 : height - 1;
      let pMin = scratchMin[blockStart * width + x];
      let pMax = scratchMax[blockStart * width + x];
      prefixMin[blockStart] = pMin;
      prefixMax[blockStart] = pMax;
      for (let y = blockStart + 1; y <= blockEnd; y++) {
        const idx = y * width + x;
        const vMin = scratchMin[idx];
        const vMax = scratchMax[idx];
        if (vMin < pMin) pMin = vMin;
        if (vMax > pMax) pMax = vMax;
        prefixMin[y] = pMin;
        prefixMax[y] = pMax;
      }
      let sMin = scratchMin[blockEnd * width + x];
      let sMax = scratchMax[blockEnd * width + x];
      suffixMin[blockEnd] = sMin;
      suffixMax[blockEnd] = sMax;
      for (let y = blockEnd - 1; y >= blockStart; y--) {
        const idx = y * width + x;
        const vMin = scratchMin[idx];
        const vMax = scratchMax[idx];
        if (vMin < sMin) sMin = vMin;
        if (vMax > sMax) sMax = vMax;
        suffixMin[y] = sMin;
        suffixMax[y] = sMax;
      }
    }
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      if (differs[idx] !== 0) continue;
      const top = y > reach ? y - reach : 0;
      const bottom = y + reach < height ? y + reach : height - 1;
      let low: number;
      let high: number;
      if (top === 0) {
        low = prefixMin[bottom];
        high = prefixMax[bottom];
      } else if (bottom === height - 1 && top >= lastColBlockStart) {
        low = suffixMin[top];
        high = suffixMax[top];
      } else {
        const aMin = suffixMin[top];
        const bMin = prefixMin[bottom];
        low = aMin < bMin ? aMin : bMin;
        const aMax = suffixMax[top];
        const bMax = prefixMax[bottom];
        high = aMax > bMax ? aMax : bMax;
      }
      const v = valuesRgba[idx * 4 + channel];
      if (v < low - slack || v > high + slack) differs[idx] = 1;
    }
  }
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
