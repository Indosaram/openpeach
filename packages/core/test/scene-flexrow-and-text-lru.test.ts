import { afterEach, describe, expect, test } from 'bun:test';
import { performance } from 'node:perf_hooks';
import {
  computeLayout,
  findByTestId,
  measureText,
  setTextMeasurer,
  type SceneNodeInput,
} from '../src/index.ts';

afterEach(() => {
  setTextMeasurer(null);
});

describe('Nested flex-row Pass 2 reuse parity & O(d) scaling', () => {
  function buildNestedRow(depth: number, opts?: { pad?: number; uniqueText?: boolean; mask?: boolean }): SceneNodeInput {
    const pad = opts?.pad ?? 2;
    if (depth === 0) {
      return { type: 'View', testID: 'leaf', style: { width: 12, height: 12 } };
    }
    const sibling: SceneNodeInput = opts?.uniqueText
      ? { type: 'Text', testID: `txt-${depth}`, text: `Level-${depth}`, style: { fontSize: 13 } }
      : { type: 'View', testID: `sib-${depth}`, style: { width: 8, height: 12 } };
    return {
      type: 'View',
      testID: `row-${depth}`,
      style: {
        flexDirection: 'row',
        padding: pad,
        gap: 2,
        ...(opts?.mask ? { mask: { type: 'View', style: { width: 10, height: 10 } } } : {}),
      },
      children: [buildNestedRow(depth - 1, opts), sibling],
    };
  }

  test('preserves exact geometry for hug-width rows, centered/flex-end alignment, wrapped text, and min/maxWidth', () => {
    const tree: SceneNodeInput = {
      type: 'View',
      testID: 'root',
      style: {
        flexDirection: 'row',
        justifyContent: 'center',
        alignItems: 'flex-end',
        width: 360,
        height: 120,
        gap: 8,
      },
      children: [
        {
          type: 'View',
          testID: 'centeredCol',
          style: { alignItems: 'center', padding: 4 },
          children: [
            { type: 'View', testID: 'smallBox', style: { width: 20, height: 10 } },
            { type: 'View', testID: 'wideBox', style: { width: 60, height: 20 } },
          ],
        },
        {
          type: 'View',
          testID: 'hugSubRow',
          style: { flexDirection: 'row', padding: 4, gap: 4 },
          children: [
            { type: 'View', testID: 'a', style: { width: 24, height: 30 } },
            { type: 'View', testID: 'b', style: { width: 16, height: 50 } },
          ],
        },
        {
          type: 'Text',
          testID: 'clampedMax',
          text: 'Very long text that should clamp and wrap cleanly at maxWidth',
          style: { fontSize: 15, maxWidth: 90 },
        },
      ],
    };

    const laid = computeLayout(tree, { x: 0, y: 0, width: 360, height: 120 });
    const centeredCol = findByTestId(laid, 'centeredCol')!;
    const smallBox = findByTestId(laid, 'smallBox')!;
    const wideBox = findByTestId(laid, 'wideBox')!;
    const hugSubRow = findByTestId(laid, 'hugSubRow')!;
    const clampedMax = findByTestId(laid, 'clampedMax')!;

    // Column hugs widest child (60 + 8 padding = 68) and centers smallBox inside innerWidth=60
    expect(centeredCol.modelRect.width).toBe(68);
    expect(centeredCol.modelRect.height).toBe(38);
    expect(smallBox.modelRect.x - centeredCol.modelRect.x).toBe(24);
    expect(wideBox.modelRect.x - centeredCol.modelRect.x).toBe(4);

    // Hug sub-row sizes to 24 + 4 + 16 + 8 = 52 and aligns to flex-end (y = 120 - 58 = 62)
    expect(hugSubRow.modelRect.width).toBe(52);
    expect(hugSubRow.modelRect.height).toBe(58);
    expect(hugSubRow.modelRect.y).toBe(62);

    // Clamped maxWidth child re-layouts to wrap at 90px
    expect(clampedMax.modelRect.width).toBeLessThanOrEqual(90);
    expect(clampedMax.modelRect.height).toBeGreaterThan(25);

    // Centered justifyContent places the combined row content using Pass 1 fixedWidth (68 + 52 + 90 + 16 = 226 -> x = 67)
    expect(centeredCol.modelRect.x).toBe(67);
    expect(hugSubRow.modelRect.x).toBe(67 + 68 + 8);
  });

  test('re-layouts direct and nested percentage-width children against shrunk widths', () => {
    const directPct = computeLayout(
      {
        type: 'View',
        style: { flexDirection: 'row' },
        children: [{ type: 'View', testID: 'pct', style: { width: '50%', height: 10 } }],
      },
      { x: 0, y: 0, width: 200, height: 100 },
      { stretchCrossAxis: false }
    );
    expect(directPct.modelRect.width).toBe(100);
    expect(findByTestId(directPct, 'pct')!.modelRect.width).toBe(50);

    const nestedPct = computeLayout(
      {
        type: 'View',
        style: { flexDirection: 'row', width: 400, height: 100 },
        children: [
          {
            type: 'View',
            testID: 'wrap',
            style: { flexDirection: 'column' },
            children: [
              { type: 'View', testID: 'pctGrand', style: { width: '50%', height: 15 } },
              { type: 'View', testID: 'fixedGrand', style: { width: 120, height: 15 } },
            ],
          },
          { type: 'View', testID: 'sib', style: { width: 50, height: 30 } },
        ],
      },
      { x: 0, y: 0, width: 400, height: 100 }
    );
    // Pass 1 resolves pctGrand against 400 -> 200 (wrap pre-measures 200);
    // Pass 2 re-layouts wrap at 200 -> pctGrand becomes 100 and wrap shrinks to max(100, 120) = 120.
    expect(findByTestId(nestedPct, 'wrap')!.modelRect.width).toBe(120);
    expect(findByTestId(nestedPct, 'pctGrand')!.modelRect.width).toBe(100);
  });

  test('preserves wrapped text metrics inside a non-hug row and column child', () => {
    const laid = computeLayout(
      {
        type: 'View',
        style: { flexDirection: 'row', width: 240, gap: 8 },
        children: [
          {
            type: 'View',
            testID: 'col',
            style: { padding: 6 },
            children: [
              {
                type: 'Text',
                testID: 'wrapped',
                text: 'This is a long sentence inside a column inside a row container that wraps cleanly',
                style: { fontSize: 15 },
              },
            ],
          },
        ],
      },
      { x: 0, y: 0, width: 240, height: 400 }
    );
    const col = findByTestId(laid, 'col')!;
    const wrapped = findByTestId(laid, 'wrapped')!;
    expect(wrapped.modelRect.width).toBeLessThanOrEqual(228);
    expect(wrapped.modelRect.height).toBeGreaterThan(40);
    expect(col.modelRect.width).toBeCloseTo(wrapped.modelRect.width + 12, 1);
  });

  test('scales O(d) at depth=14 (<1ms/frame and linear measurer calls, even with unique text or uncacheable masks)', () => {
    // 1. Unique text per level verifies each Text is measured once (O(d)), not 2^d times
    let calls = 0;
    setTextMeasurer((text, style, maxWidth) => {
      calls++;
      const s = text ?? '';
      return { width: Math.min(maxWidth, s.length * ((style.fontSize ?? 16) * 0.56)), height: 18, lines: [s] };
    });
    computeLayout(buildNestedRow(14, { pad: 2, uniqueText: true }), { x: 0, y: 0, width: 800, height: 600 });
    expect(calls).toBe(14);
    setTextMeasurer(null);

    // 2. Uncacheable masked nested rows (previously pure O(2^d), 14+ ms at d=14) stay < 1 ms/frame
    computeLayout(buildNestedRow(14, { pad: 2, mask: true }), { x: 0, y: 0, width: 800, height: 600 });
    const iters = 20;
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) {
      computeLayout(buildNestedRow(14, { pad: 2, mask: true }), { x: 0, y: 0, width: 800, height: 600 });
    }
    const avgMs = (performance.now() - t0) / iters;
    expect(avgMs).toBeLessThan(1.0);
  });
});

describe('textMeasureCache 16K LRU retention', () => {
  test('retains 100% hit rate across 4,097 and 5,000 distinct strings (no 4,096 FIFO cliff)', () => {
    let misses = 0;
    setTextMeasurer((text, _style, maxWidth) => {
      misses++;
      const s = text ?? '';
      return { width: Math.min(maxWidth, s.length * 8), height: 20, lines: [s] };
    });

    const n = 5000;
    const strings = Array.from({ length: n }, (_, i) => `Feed row string #${i} with unique content`);
    for (let i = 0; i < n; i++) {
      measureText(strings[i], { fontSize: 15 }, 160);
    }
    expect(misses).toBe(n);

    // Replay all 5,000 strings: every single entry must hit the 16,384-entry cache
    for (let i = 0; i < n; i++) {
      measureText(strings[i], { fontSize: 15 }, 160);
    }
    expect(misses).toBe(n);
  });

  test('promotes cache hits to MRU so hot strings survive streaming 20,000+ cold strings past the 16K limit', () => {
    let misses = 0;
    setTextMeasurer((text, _style, maxWidth) => {
      misses++;
      const s = text ?? '';
      return { width: Math.min(maxWidth, s.length * 8), height: 20, lines: [s] };
    });

    const hot = Array.from({ length: 200 }, (_, i) => `Persistent chrome label ${i}`);
    for (const s of hot) {
      measureText(s, { fontSize: 14 }, 200);
    }
    expect(misses).toBe(200);

    // Stream 20,000 unique cold strings (exceeding the 16,384 limit) while periodically touching hot labels
    let hotMisses = 0;
    for (let batch = 0; batch < 10; batch++) {
      for (let j = 0; j < 2000; j++) {
        measureText(`Cold scrolled item ${batch}-${j}`, { fontSize: 14 }, 200);
      }
      const beforeHot = misses;
      for (const s of hot) {
        measureText(s, { fontSize: 14 }, 200);
      }
      hotMisses += misses - beforeHot;
    }

    // Because hits promote to MRU, the 200 hot strings are never evicted by cold scroll traffic
    expect(hotMisses).toBe(0);
  });
});
