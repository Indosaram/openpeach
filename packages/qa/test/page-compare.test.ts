import { describe, expect, test } from 'bun:test';
import { comparePage, type PageCapture, type PageRect } from '../src/page-compare';

const SCALE = 3;
const WIDTH = 300;
const HEIGHT = 240;
const options = { scale: SCALE, tolerance: 1, channelTolerance: 0 };
const icon: PageRect = { x: 60, y: 10, width: 12, height: 12 };
const title: PageRect = { x: 10, y: 10, width: 30, height: 8 };

function page(marks: { frame: PageRect; colour?: number; text?: string }[]): PageCapture {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4).fill(255);
  for (const { frame, colour = 0 } of marks) {
    for (let y = frame.y * SCALE; y < (frame.y + frame.height) * SCALE; y++) {
      for (let x = frame.x * SCALE; x < (frame.x + frame.width) * SCALE; x++) {
        rgba.fill(colour, (y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3);
      }
    }
  }
  const elements = marks.flatMap(({ text, frame }) => (text === undefined ? [] : [{ text, frame }]));
  return { width: WIDTH, height: HEIGHT, rgba, elements };
}

const moved = (frame: PageRect, by: number): PageRect => ({ ...frame, x: frame.x + by });
const device = page([{ frame: title, text: 'Threads' }, { frame: icon }]);
const kinds = (actual: PageCapture, masks?: PageRect[]) =>
  comparePage(device, actual, { ...options, masks }).differences.map((one) => one.kind);

describe('comparePage', () => {
  test('passes an identical page and one shifted by exactly the tolerance', () => {
    expect(comparePage(device, device, options)).toEqual({ passed: true, differences: [] });
    expect(kinds(page([{ frame: moved(title, 1), text: 'Threads' }, { frame: moved(icon, 1) }]))).toEqual([]);
  });

  test('fails a mark that moved further than the tolerance', () => {
    const result = comparePage(device, page([{ frame: moved(title, 3), text: 'Threads' }, { frame: icon }]), options);
    expect(result.passed).toBe(false);
    expect(result.differences[0]).toMatchObject({ kind: 'moved-text', text: 'Threads', offset: 3 });
  });

  test('finds a missing icon where it should be', () => {
    const result = comparePage(device, page([{ frame: title, text: 'Threads' }]), options);
    expect(result.differences).toHaveLength(1);
    expect(result.differences[0]).toMatchObject({ kind: 'pixels', frame: icon });
  });

  test('finds a recoloured icon and an extra one', () => {
    expect(kinds(page([{ frame: title, text: 'Threads' }, { frame: icon, colour: 40 }]))).toEqual(['pixels']);
    expect(
      kinds(page([{ frame: title, text: 'Threads' }, { frame: icon }, { frame: { ...icon, y: 50 } }]))
    ).toEqual(['pixels']);
  });

  test('reports cut-off text as both missing and extra', () => {
    expect(kinds(page([{ frame: title, text: 'Thre…' }, { frame: icon }]))).toEqual(['missing-text', 'extra-text']);
  });

  test('pairs repeated text by position, once each', () => {
    const second = { ...title, y: 40 };
    const twice = page([{ frame: title, text: 'Now' }, { frame: second, text: 'Now' }]);
    expect(comparePage(twice, page([{ frame: second, text: 'Now' }, { frame: title, text: 'Now' }]), options).passed).toBe(true);
    const once = comparePage(twice, page([{ frame: title, text: 'Now' }]), options);
    expect(once.differences.map((one) => one.kind)).toEqual(['missing-text', 'pixels']);
  });

  test('ignores a masked region only', () => {
    expect(kinds(page([{ frame: title, text: 'Threads' }]), [icon])).toEqual([]);
    expect(kinds(page([{ frame: icon }]), [icon])).toEqual(['missing-text', 'pixels']);
  });

  test('refuses captures of different sizes', () => {
    expect(() => comparePage(device, { ...device, width: WIDTH - 1 }, options)).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// Naive reference implementation for bit-for-bit parity verification
// ---------------------------------------------------------------------------

function naiveOffsetOf(a: PageRect, b: PageRect): number {
  return Math.max(
    Math.abs(a.x - b.x),
    Math.abs(a.y - b.y),
    Math.abs(a.x + a.width - b.x - b.width),
    Math.abs(a.y + a.height - b.y - b.height)
  );
}

function naiveOverlaps(a: PageRect, b: PageRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function naiveSpread(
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

function naiveRegions(marked: Uint8Array, width: number, height: number, gap: number): { frame: PageRect; pixels: number }[] {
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

function naiveComparePage(
  expected: PageCapture,
  actual: PageCapture,
  opts: { scale: number; tolerance: number; channelTolerance: number; masks?: readonly PageRect[] }
) {
  const masks = opts.masks ?? [];
  const seen = (one: { text: string; frame: PageRect }) => one.text !== '' && !masks.some((m) => naiveOverlaps(m, one.frame));
  const wanted = expected.elements.filter(seen);
  const left = new Set(actual.elements.filter(seen));
  const pairs = wanted
    .flatMap((want) =>
      [...left].filter((have) => have.text === want.text).map((have) => ({ want, have, offset: naiveOffsetOf(want.frame, have.frame) }))
    )
    .sort((a, b) => a.offset - b.offset);
  const unmatched = new Set(wanted);
  const elementDiffs: unknown[] = [];
  for (const { want, have, offset } of pairs) {
    if (!unmatched.has(want) || !left.has(have)) continue;
    unmatched.delete(want);
    left.delete(have);
    if (offset > opts.tolerance) {
      elementDiffs.push({ kind: 'moved-text', text: want.text, frame: want.frame, actual: have.frame, offset });
    }
  }
  for (const { text, frame } of unmatched) elementDiffs.push({ kind: 'missing-text', text, frame });
  for (const { text, frame } of left) elementDiffs.push({ kind: 'extra-text', text, frame });

  const { width, height } = expected;
  const reach = Math.round(opts.tolerance * opts.scale);
  const differs = new Uint8Array(width * height);
  for (let channel = 0; channel < 3; channel++) {
    const want = new Uint8Array(width * height);
    const have = new Uint8Array(width * height);
    for (let i = 0; i < want.length; i++) {
      want[i] = expected.rgba[i * 4 + channel];
      have[i] = actual.rgba[i * 4 + channel];
    }
    for (const [values, others] of [
      [want, have],
      [have, want],
    ] as const) {
      const low = naiveSpread(others, width, height, reach, Math.min);
      const high = naiveSpread(others, width, height, reach, Math.max);
      for (let i = 0; i < values.length; i++) {
        if (values[i] < low[i] - opts.channelTolerance || values[i] > high[i] + opts.channelTolerance) differs[i] = 1;
      }
    }
  }
  for (const mask of masks) {
    const right = Math.min(width, Math.ceil((mask.x + mask.width) * opts.scale));
    const bottom = Math.min(height, Math.ceil((mask.y + mask.height) * opts.scale));
    for (let y = Math.max(0, Math.floor(mask.y * opts.scale)); y < bottom; y++) {
      const from = Math.max(0, Math.floor(mask.x * opts.scale));
      if (from < right) differs.fill(0, y * width + from, y * width + right);
    }
  }
  const pixelDiffs = naiveRegions(differs, width, height, reach + 1).map(({ frame, pixels }) => ({
    kind: 'pixels',
    pixels,
    frame: { x: frame.x / opts.scale, y: frame.y / opts.scale, width: frame.width / opts.scale, height: frame.height / opts.scale },
  }));
  const differences = [...elementDiffs, ...pixelDiffs];
  return { passed: differences.length === 0, differences };
}

function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

function randomRgba(width: number, height: number, seed: number): Uint8Array {
  const rng = makeRng(seed);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = rng() & 0xff;
    rgba[i + 1] = rng() & 0xff;
    rgba[i + 2] = rng() & 0xff;
    rgba[i + 3] = 255;
  }
  return rgba;
}

function shiftRgba(src: Uint8Array, width: number, height: number, dx: number, dy: number): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(height - 1, Math.max(0, y - dy));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(width - 1, Math.max(0, x - dx));
      const dstOff = (y * width + x) * 4;
      const srcOff = (sy * width + sx) * 4;
      out[dstOff] = src[srcOff];
      out[dstOff + 1] = src[srcOff + 1];
      out[dstOff + 2] = src[srcOff + 2];
      out[dstOff + 3] = 255;
    }
  }
  return out;
}

describe('comparePage exhaustive parity vs naive reference', () => {
  test('identical frames and within-channelTolerance frames match naive reference across reaches', () => {
    const width = 43;
    const height = 31;
    const base = randomRgba(width, height, 101);
    const noisy = new Uint8Array(base);
    for (let i = 0; i < noisy.length; i += 4) {
      noisy[i] = Math.min(255, Math.max(0, noisy[i] + ((i % 5) - 2)));
      noisy[i + 1] = Math.min(255, Math.max(0, noisy[i + 1] + (((i + 1) % 5) - 2)));
      noisy[i + 2] = Math.min(255, Math.max(0, noisy[i + 2] + (((i + 2) % 5) - 2)));
    }
    const exp: PageCapture = { width, height, rgba: base, elements: [] };
    const act: PageCapture = { width, height, rgba: noisy, elements: [] };

    for (const reach of [0, 1, 6, 12]) {
      const opts = { scale: 1, tolerance: reach, channelTolerance: 3 };
      expect(JSON.stringify(comparePage(exp, exp, opts))).toBe(JSON.stringify(naiveComparePage(exp, exp, opts)));
      expect(JSON.stringify(comparePage(exp, act, opts))).toBe(JSON.stringify(naiveComparePage(exp, act, opts)));
    }
  });

  test('sparse diffs (<=5% pixels) match naive reference across reach=0, 1, 6, 12 and channelTolerance', () => {
    const width = 53;
    const height = 47;
    const base = randomRgba(width, height, 202);
    const sparse = new Uint8Array(base);
    // Perturb ~1.5% of pixels including R-only, G-only, B-only, and corner/edge pixels
    const coords = [
      [0, 0, 0],
      [width - 1, 0, 1],
      [0, height - 1, 2],
      [width - 1, height - 1, 0],
      [10, 10, 0],
      [11, 10, 1],
      [25, 22, 2],
      [40, 35, 0],
      [52, 20, 1],
      [20, 46, 2],
    ];
    for (const [x, y, ch] of coords) {
      const off = (y * width + x) * 4 + ch;
      sparse[off] = (sparse[off] + 128) & 0xff;
    }

    const exp: PageCapture = { width, height, rgba: base, elements: [] };
    const act: PageCapture = { width, height, rgba: sparse, elements: [] };
    const masks: PageRect[] = [{ x: 9, y: 9, width: 4, height: 4 }];

    for (const reach of [0, 1, 6, 12]) {
      for (const channelTolerance of [0, 10]) {
        const opts = { scale: 1, tolerance: reach, channelTolerance, masks };
        expect(JSON.stringify(comparePage(exp, act, opts))).toBe(JSON.stringify(naiveComparePage(exp, act, opts)));
      }
    }
  });

  test('dense/shifted 100%-diff frames (triggering VHGW dense fallback) match naive reference across reach=0, 1, 6, 12', () => {
    // Non-multiple-of-blockSize dimensions AND smaller-than-blockSize dimensions
    const dims: [number, number][] = [
      [41, 37],
      [19, 13],
      [7, 5],
    ];
    for (const [width, height] of dims) {
      const base = randomRgba(width, height, width * 31 + height);
      // 100%-diff inverted frame and shifted frames
      const inverted = new Uint8Array(base.length);
      for (let i = 0; i < base.length; i += 4) {
        inverted[i] = 255 - base[i];
        inverted[i + 1] = 255 - base[i + 1];
        inverted[i + 2] = 255 - base[i + 2];
        inverted[i + 3] = 255;
      }
      const shiftedSmall = shiftRgba(base, width, height, 2, -1);
      const shiftedLarge = shiftRgba(base, width, height, 8, 5);

      const exp: PageCapture = { width, height, rgba: base, elements: [] };
      const masks: PageRect[] = [{ x: 2, y: 2, width: 5, height: 5 }];

      for (const actualRgba of [inverted, shiftedSmall, shiftedLarge]) {
        const act: PageCapture = { width, height, rgba: actualRgba, elements: [] };
        for (const reach of [0, 1, 6, 12]) {
          for (const channelTolerance of [0, 8]) {
            const opts = { scale: 1, tolerance: reach, channelTolerance, masks };
            expect(JSON.stringify(comparePage(exp, act, opts))).toBe(JSON.stringify(naiveComparePage(exp, act, opts)));
          }
        }
      }
    }
  });

  test('edge/corner pixels and 1x1 frames match naive reference across all reaches', () => {
    // 1x1 frames
    const oneA: PageCapture = { width: 1, height: 1, rgba: new Uint8Array([10, 20, 30, 255]), elements: [] };
    const oneB: PageCapture = { width: 1, height: 1, rgba: new Uint8Array([10, 20, 90, 255]), elements: [] };
    const oneClose: PageCapture = { width: 1, height: 1, rgba: new Uint8Array([12, 18, 32, 255]), elements: [] };

    for (const reach of [0, 1, 6, 12]) {
      for (const channelTolerance of [0, 5]) {
        const opts = { scale: 1, tolerance: reach, channelTolerance };
        expect(JSON.stringify(comparePage(oneA, oneA, opts))).toBe(JSON.stringify(naiveComparePage(oneA, oneA, opts)));
        expect(JSON.stringify(comparePage(oneA, oneB, opts))).toBe(JSON.stringify(naiveComparePage(oneA, oneB, opts)));
        expect(JSON.stringify(comparePage(oneA, oneClose, opts))).toBe(JSON.stringify(naiveComparePage(oneA, oneClose, opts)));
      }
    }

    // 1xN and Nx1 strip frames (all edge/corner pixels)
    for (const [w, h] of [
      [1, 17],
      [17, 1],
    ] as const) {
      const a = randomRgba(w, h, 77 + w);
      const b = shiftRgba(a, w, h, w > 1 ? 3 : 0, h > 1 ? 3 : 0);
      const exp: PageCapture = { width: w, height: h, rgba: a, elements: [] };
      const act: PageCapture = { width: w, height: h, rgba: b, elements: [] };
      for (const reach of [0, 1, 6, 12]) {
        const opts = { scale: 1, tolerance: reach, channelTolerance: 2 };
        expect(JSON.stringify(comparePage(exp, act, opts))).toBe(JSON.stringify(naiveComparePage(exp, act, opts)));
      }
    }
  });

  test('duplicate element texts preserve exact tie-breaking and match naive reference', () => {
    const rgba = new Uint8Array(4).fill(255);
    const expected: PageCapture = {
      width: 1,
      height: 1,
      rgba,
      elements: [
        { text: 'Dup', frame: { x: 10, y: 10, width: 20, height: 10 } },
        { text: 'Dup', frame: { x: 20, y: 10, width: 20, height: 10 } },
        { text: 'Dup', frame: { x: 30, y: 10, width: 20, height: 10 } },
        { text: 'Dup', frame: { x: 100, y: 10, width: 20, height: 10 } },
        { text: '', frame: { x: 0, y: 0, width: 5, height: 5 } },
        { text: 'Masked', frame: { x: 50, y: 50, width: 10, height: 10 } },
        { text: 'OnlyExp', frame: { x: 70, y: 70, width: 10, height: 10 } },
      ],
    };
    const actual: PageCapture = {
      width: 1,
      height: 1,
      rgba,
      elements: [
        // Equidistant (offset=5) between first two 'Dup' elements to test tie-breaking
        { text: 'Dup', frame: { x: 15, y: 10, width: 20, height: 10 } },
        { text: 'Dup', frame: { x: 25, y: 10, width: 20, height: 10 } },
        { text: 'Dup', frame: { x: 108, y: 10, width: 20, height: 10 } },
        { text: 'Masked', frame: { x: 52, y: 52, width: 10, height: 10 } },
        { text: 'OnlyAct', frame: { x: 80, y: 80, width: 10, height: 10 } },
      ],
    };
    const opts = { scale: 1, tolerance: 2, channelTolerance: 0, masks: [{ x: 48, y: 48, width: 16, height: 16 }] };
    expect(JSON.stringify(comparePage(expected, actual, opts))).toBe(JSON.stringify(naiveComparePage(expected, actual, opts)));
  });

  test('1,500-element page matches naive reference bit-for-bit', () => {
    const rgba = new Uint8Array(4).fill(255);
    const expectedEls = [];
    const actualEls = [];
    for (let i = 0; i < 1500; i++) {
      // Mix unique labels and repeated labels (every 50th repeats)
      const text = i % 50 === 0 ? `Shared-${i % 150}` : `Item-${i}`;
      const frame = { x: (i % 30) * 12, y: Math.floor(i / 30) * 16, width: 10, height: 12 };
      expectedEls.push({ text, frame });
      if (i % 97 === 0) continue; // missing-text
      const shift = i % 41 === 0 ? 5 : i % 2; // moved-text vs within tolerance
      actualEls.push({ text, frame: { ...frame, x: frame.x + shift } });
    }
    actualEls.push({ text: 'Extra-1', frame: { x: 5, y: 5, width: 10, height: 10 } });
    actualEls.push({ text: 'Shared-0', frame: { x: 999, y: 999, width: 10, height: 10 } });

    const exp: PageCapture = { width: 1, height: 1, rgba, elements: expectedEls };
    const act: PageCapture = { width: 1, height: 1, rgba, elements: actualEls };
    const opts = { scale: 1, tolerance: 2, channelTolerance: 0 };
    expect(JSON.stringify(comparePage(exp, act, opts))).toBe(JSON.stringify(naiveComparePage(exp, act, opts)));
  });
});
