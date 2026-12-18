import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  computeDamageRects,
  computeLayout,
  findByTestId,
  measureText,
  setTextMeasurer,
  type LayoutNode,
  type Rect,
  type SceneNodeInput,
  type TextMeasurer,
} from '../src/scene.ts';

const VIEWPORT: Rect = { x: 0, y: 0, width: 393, height: 852 };

function snapshotGeometry(node: LayoutNode): unknown {
  return {
    type: node.type,
    testID: node.testID,
    text: node.text,
    modelRect: node.modelRect,
    presentationRect: node.presentationRect,
    bg: node.style?.backgroundColor,
    color: node.style?.color,
    fontSize: node.style?.fontSize,
    glassBlur: node.glassEffect?.blurRadius,
    children: node.children.map(snapshotGeometry),
  };
}

function makeCard(idx: number, badgeText: string, extraHeight = 0): SceneNodeInput {
  return {
    type: 'View',
    testID: `card-${idx}`,
    style: {
      padding: 12,
      gap: 6,
      backgroundColor: '#ffffff',
      borderRadius: 12,
      ...(extraHeight > 0 ? { height: 80 + extraHeight } : {}),
    },
    children: [
      {
        type: 'View',
        style: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
        children: [
          {
            type: 'Text',
            testID: `title-${idx}`,
            text: `Card Title #${idx}`,
            style: { fontSize: 16, fontWeight: '600', color: '#111111' },
          },
          {
            type: 'Text',
            testID: `badge-${idx}`,
            text: badgeText,
            style: { fontSize: 12, color: '#007aff' },
          },
        ],
      },
      {
        type: 'Text',
        testID: `desc-${idx}`,
        text: `Description body for card ${idx} with enough text to test layout stability.`,
        style: { fontSize: 13, color: '#666666' },
      },
    ],
  };
}

describe('Cross-frame incremental layout caching & measureText cache', () => {
  test('warm incremental computeLayout is pixel-identical to cold layout and reuses unchanged subtrees', () => {
    let measureCalls = 0;
    const countingMeasurer: TextMeasurer = (text, style, maxWidth) => {
      measureCalls++;
      const fontSize = style.fontSize ?? 16;
      const w = Math.min(maxWidth, Math.ceil((text?.length ?? 0) * fontSize * 0.55));
      return { width: w, height: style.lineHeight ?? Math.round(fontSize * 1.35), lines: [text ?? ''] };
    };

    setTextMeasurer(countingMeasurer);
    try {
      const cards = Array.from({ length: 10 }, (_, i) => makeCard(i, 'Idle'));
      const frame1Input: SceneNodeInput = {
        type: 'ScrollView',
        testID: 'root',
        style: { width: 393, height: 852, padding: 16, gap: 10 },
        children: cards,
      };

      const frame1 = computeLayout(frame1Input, VIEWPORT);
      const callsAfterFrame1 = measureCalls;
      expect(callsAfterFrame1).toBeGreaterThan(0);

      // Mutate only card 0 with a new object while sharing cards 1..9 by reference
      const frame2Cards = cards.slice();
      frame2Cards[0] = makeCard(0, 'Active');
      const frame2Input: SceneNodeInput = {
        ...frame1Input,
        children: frame2Cards,
      };

      const callsBeforeFrame2 = measureCalls;
      const frame2 = computeLayout(frame2Input, VIEWPORT);
      const callsDuringFrame2 = measureCalls - callsBeforeFrame2;

      // Only the 1 changed badge text needed measurement (title & desc hit measureText cache, cards 1..9 hit subtree cache)
      expect(callsDuringFrame2).toBeLessThanOrEqual(3);

      // Unchanged cards 1..9 at identical (x, y) preserve exact LayoutNode reference identity
      for (let i = 1; i < 10; i++) {
        expect(frame2.children[i]).toBe(frame1.children[i]);
      }

      // Compare against a completely cold fresh tree
      const coldFreshInput: SceneNodeInput = {
        type: 'ScrollView',
        testID: 'root',
        style: { width: 393, height: 852, padding: 16, gap: 10 },
        children: Array.from({ length: 10 }, (_, i) => makeCard(i, i === 0 ? 'Active' : 'Idle')),
      };
      const coldFresh = computeLayout(coldFreshInput, VIEWPORT);
      expect(snapshotGeometry(frame2)).toEqual(snapshotGeometry(coldFresh));
    } finally {
      setTextMeasurer(null);
    }
  });

  test('translation (dx, dy) shifts reuse cached subtrees without re-measuring and match cold layout pixel-for-pixel', () => {
    let measureCalls = 0;
    setTextMeasurer((text, style, maxWidth) => {
      measureCalls++;
      const fontSize = style.fontSize ?? 16;
      return {
        width: Math.min(maxWidth, Math.ceil((text?.length ?? 0) * fontSize * 0.55)),
        height: style.lineHeight ?? Math.round(fontSize * 1.35),
        lines: [text ?? ''],
      };
    });

    try {
      const cards = Array.from({ length: 6 }, (_, i) => makeCard(i, 'Idle'));
      const baseRoot: SceneNodeInput = {
        type: 'View',
        testID: 'root',
        style: { width: 393, height: 852, padding: 16, gap: 10 },
        children: cards,
      };

      const frame1 = computeLayout(baseRoot, VIEWPORT);

      // Grow card 0 by +40px -> cards 1..5 must shift down by exact dy = +40
      const shiftedCards = cards.slice();
      shiftedCards[0] = makeCard(0, 'Tall', 40);
      const callsBeforeShift = measureCalls;
      const frame2 = computeLayout({ ...baseRoot, children: shiftedCards }, VIEWPORT);
      const callsDuringShift = measureCalls - callsBeforeShift;

      // Only the single new badge text ('Tall') is measured; cards 1..5 are translated clones
      expect(callsDuringShift).toBeLessThanOrEqual(3);

      const expectedDy = frame2.children[0]!.modelRect.height - frame1.children[0]!.modelRect.height;
      expect(expectedDy).toBeGreaterThan(0);

      for (let i = 1; i < 6; i++) {
        expect(frame2.children[i]!.modelRect.y).toBe(
          Math.round((frame1.children[i]!.modelRect.y + expectedDy) * 100) / 100
        );
        expect(frame2.children[i]!.modelRect.width).toBe(frame1.children[i]!.modelRect.width);
        expect(frame2.children[i]!.modelRect.height).toBe(frame1.children[i]!.modelRect.height);
      }

      // Pixel-identical to cold layout
      const coldRoot: SceneNodeInput = {
        type: 'View',
        testID: 'root',
        style: { width: 393, height: 852, padding: 16, gap: 10 },
        children: Array.from({ length: 6 }, (_, i) =>
          i === 0 ? makeCard(0, 'Tall', 40) : makeCard(i, 'Idle')
        ),
      };
      expect(snapshotGeometry(frame2)).toEqual(snapshotGeometry(computeLayout(coldRoot, VIEWPORT)));

      // Subsequent frame at the new shifted origin hits 0-shift exact reference identity for cards 1..5
      const frame3Cards = shiftedCards.slice();
      frame3Cards[0] = makeCard(0, 'Tall-2', 40);
      const frame3 = computeLayout({ ...baseRoot, children: frame3Cards }, VIEWPORT);
      for (let i = 1; i < 6; i++) {
        expect(frame3.children[i]).toBe(frame2.children[i]);
      }
    } finally {
      setTextMeasurer(null);
    }
  });

  test('setTextMeasurer invalidates both measureText and computeLayout caches', () => {
    const tree: SceneNodeInput = {
      type: 'View',
      testID: 'root',
      style: { width: 300, height: 100 },
      children: [{ type: 'Text', testID: 'lbl', text: 'Hello World', style: { fontSize: 16 } }],
    };

    try {
      setTextMeasurer(() => ({ width: 100, height: 20, lines: ['Hello World'] }));
      const m1 = measureText('Hello World', { fontSize: 16 }, 300);
      const l1 = computeLayout(tree, { x: 0, y: 0, width: 300, height: 100 });
      expect(m1.width).toBe(100);
      expect(findByTestId(l1, 'lbl')!.modelRect.width).toBe(100);
      expect(findByTestId(l1, 'lbl')!.modelRect.height).toBe(20);

      // Swap measurer -> must immediately invalidate cached metrics and cached layout
      setTextMeasurer(() => ({ width: 185, height: 34, lines: ['Hello World'] }));
      const m2 = measureText('Hello World', { fontSize: 16 }, 300);
      const l2 = computeLayout(tree, { x: 0, y: 0, width: 300, height: 100 });
      expect(m2.width).toBe(185);
      expect(findByTestId(l2, 'lbl')!.modelRect.width).toBe(185);
      expect(findByTestId(l2, 'lbl')!.modelRect.height).toBe(34);
    } finally {
      setTextMeasurer(null);
    }
  });

  test('theme changes (options.theme and node.theme) invalidate cached layouts cleanly', () => {
    const tree: SceneNodeInput = {
      type: 'View',
      testID: 'root',
      style: { width: 300, height: 200, backgroundColor: 'systemBackground' },
      children: [
        {
          type: 'Text',
          testID: 'title',
          text: 'Dynamic Type Heading',
          style: { fontSize: 16, color: 'label' },
        },
      ],
    };

    const light = computeLayout(tree, { x: 0, y: 0, width: 300, height: 200 }, {
      theme: { colorScheme: 'light', dynamicTypeScale: 1.0 },
    });
    const darkScaled = computeLayout(tree, { x: 0, y: 0, width: 300, height: 200 }, {
      theme: { colorScheme: 'dark', dynamicTypeScale: 1.3 },
    });

    expect(darkScaled.style?.backgroundColor).not.toBe(light.style?.backgroundColor);
    const lightTitle = findByTestId(light, 'title')!;
    const darkTitle = findByTestId(darkScaled, 'title')!;
    expect(darkTitle.style?.color).not.toBe(lightTitle.style?.color);
    expect(darkTitle.style?.fontSize).toBeGreaterThan(lightTitle.style?.fontSize ?? 0);
    expect(darkTitle.modelRect.height).toBeGreaterThan(lightTitle.modelRect.height);

    // In-place mutation of node.theme also invalidates
    tree.theme = { colorScheme: 'light', dynamicTypeScale: 1.0 };
    const nodeLight = computeLayout(tree, { x: 0, y: 0, width: 300, height: 200 });
    tree.theme.colorScheme = 'dark';
    tree.theme.dynamicTypeScale = 1.4;
    const nodeDark = computeLayout(tree, { x: 0, y: 0, width: 300, height: 200 });
    expect(nodeDark.style?.backgroundColor).not.toBe(nodeLight.style?.backgroundColor);
    expect(findByTestId(nodeDark, 'title')!.style?.fontSize).toBeGreaterThan(
      findByTestId(nodeLight, 'title')!.style?.fontSize ?? 0
    );
  });

  test('in-place mutations to text, style, children, scrollOffset, and glassEffect never return stale layouts', () => {
    const leaf: SceneNodeInput = {
      type: 'Text',
      testID: 'leaf',
      text: 'Short',
      style: { fontSize: 16, color: '#111111' },
    };
    const box: SceneNodeInput = {
      type: 'View',
      testID: 'box',
      style: { width: 120, height: 40, backgroundColor: '#eeeeee' },
      glassEffect: { material: 'thin', blurRadius: 12, tintColor: '#ffffff', refraction: 0.2 },
    };
    const root: SceneNodeInput = {
      type: 'ScrollView',
      testID: 'root',
      scrollOffset: 0,
      style: { width: 300, height: 400, gap: 8 },
      children: [leaf, box],
    };

    const r1 = computeLayout(root, { x: 0, y: 0, width: 300, height: 400 });
    const leafW1 = findByTestId(r1, 'leaf')!.modelRect.width;

    // 1. In-place text mutation
    leaf.text = 'A much longer text string that changes measured width';
    const r2 = computeLayout(root, { x: 0, y: 0, width: 300, height: 400 });
    expect(findByTestId(r2, 'leaf')!.modelRect.width).toBeGreaterThan(leafW1);
    expect(findByTestId(r2, 'leaf')!.text).toBe(leaf.text);

    // 2. In-place style mutation
    box.style!.width = 240;
    box.style!.height = 90;
    box.style!.backgroundColor = '#ff0000';
    const r3 = computeLayout(root, { x: 0, y: 0, width: 300, height: 400 });
    expect(findByTestId(r3, 'box')!.modelRect.width).toBe(240);
    expect(findByTestId(r3, 'box')!.modelRect.height).toBe(90);
    expect(findByTestId(r3, 'box')!.style?.backgroundColor).toBe('#ff0000');

    // 3. In-place glassEffect mutation
    box.glassEffect!.blurRadius = 28;
    const r4 = computeLayout(root, { x: 0, y: 0, width: 300, height: 400 });
    expect(findByTestId(r4, 'box')!.glassEffect?.blurRadius).toBe(28);

    // 4. In-place scrollOffset mutation
    root.scrollOffset = 50;
    const r5 = computeLayout(root, { x: 0, y: 0, width: 300, height: 400 });
    expect(findByTestId(r5, 'leaf')!.modelRect.y).toBe(-50);

    // 5. In-place children.push mutation
    root.children!.push({ type: 'View', testID: 'added', style: { width: 50, height: 50 } });
    const r6 = computeLayout(root, { x: 0, y: 0, width: 300, height: 400 });
    expect(r6.children).toHaveLength(3);
    expect(findByTestId(r6, 'added')!.modelRect.height).toBe(50);
  });

  test('measureText caches repeated identical calls and differentiates style parameters', () => {
    let calls = 0;
    setTextMeasurer((text, style, maxWidth) => {
      calls++;
      const fs = style.fontSize ?? 16;
      return {
        width: Math.min(maxWidth, Math.ceil((text?.length ?? 0) * fs * 0.5)),
        height: style.lineHeight ?? Math.round(fs * 1.35),
        lines: [text ?? ''],
      };
    });

    try {
      const a = measureText('Hello', { fontSize: 16, fontWeight: '600', fontFamily: 'Inter' }, 200);
      const b = measureText('Hello', { fontSize: 16, fontWeight: '600', fontFamily: 'Inter' }, 200);
      expect(calls).toBe(1);
      expect(b).toEqual(a);

      // Different fontWeight / maxWidth / numberOfLines must miss cache
      measureText('Hello', { fontSize: 16, fontWeight: '400', fontFamily: 'Inter' }, 200);
      expect(calls).toBe(2);
      measureText('Hello', { fontSize: 16, fontWeight: '600', fontFamily: 'Inter' }, 100);
      expect(calls).toBe(3);
      measureText('Hello', { fontSize: 16, fontWeight: '600', fontFamily: 'Inter', numberOfLines: 1 }, 200);
      expect(calls).toBe(4);
    } finally {
      setTextMeasurer(null);
    }
  });
});

describe('computeDamageRects with reference-shared subtrees & structural equality', () => {
  test('returns empty damage on identical scene reference and exact minimal damage with shared subtrees', () => {
    const cards = Array.from({ length: 8 }, (_, i) => makeCard(i, 'Idle'));
    const root1: SceneNodeInput = {
      type: 'ScrollView',
      testID: 'root',
      style: { width: 393, height: 852, padding: 16, gap: 10 },
      children: cards,
    };

    const layout1 = computeLayout(root1, VIEWPORT);
    expect(computeDamageRects(layout1, layout1)).toEqual([]);

    // Update only card 3 badge text; cards 0..2 and 4..7 share exact LayoutNode references
    const cards2 = cards.slice();
    cards2[3] = makeCard(3, 'Done');
    const layout2 = computeLayout({ ...root1, children: cards2 }, VIEWPORT);
    expect(layout2.children[0]).toBe(layout1.children[0]);
    expect(layout2.children[7]).toBe(layout1.children[7]);

    const sharedDamage = computeDamageRects(layout1, layout2);

    // Compare against two completely fresh trees (zero reference sharing)
    const fresh1 = computeLayout(
      {
        type: 'ScrollView',
        testID: 'root',
        style: { width: 393, height: 852, padding: 16, gap: 10 },
        children: Array.from({ length: 8 }, (_, i) => makeCard(i, 'Idle')),
      },
      VIEWPORT
    );
    const fresh2 = computeLayout(
      {
        type: 'ScrollView',
        testID: 'root',
        style: { width: 393, height: 852, padding: 16, gap: 10 },
        children: Array.from({ length: 8 }, (_, i) => makeCard(i, i === 3 ? 'Done' : 'Idle')),
      },
      VIEWPORT
    );
    const freshDamage = computeDamageRects(fresh1, fresh2);

    expect(sharedDamage).toEqual(freshDamage);
    expect(sharedDamage.some((d) => d.nodeKey === 'id:badge-3' && d.reason === 'text')).toBe(true);
  });

  test('detects ancestor presentationTransform change even when child subtree is reference-shared', () => {
    const sharedChild: SceneNodeInput = {
      type: 'Text',
      testID: 'child',
      text: 'Moves with parent',
      style: { fontSize: 16 },
    };
    const sceneA = computeLayout(
      {
        type: 'View',
        testID: 'parent',
        style: { width: 200, height: 100, translateY: 0 },
        children: [sharedChild],
      },
      { x: 0, y: 0, width: 200, height: 100 }
    );
    const sceneB = computeLayout(
      {
        type: 'View',
        testID: 'parent',
        style: { width: 200, height: 100, translateY: 40 },
        children: [sharedChild],
      },
      { x: 0, y: 0, width: 200, height: 100 }
    );

    // Child is reference-shared across both laid-out trees
    expect(sceneB.children[0]).toBe(sceneA.children[0]);

    const damage = computeDamageRects(sceneA, sceneB);
    expect(damage.some((d) => d.nodeKey === 'id:parent' && d.reason === 'transform')).toBe(true);
    expect(damage.some((d) => d.nodeKey === 'id:child' && d.reason === 'transform')).toBe(true);
  });

  test('handles reordered keyed children and structural VectorDrawList diffs cleanly', () => {
    const a: SceneNodeInput = {
      type: 'View',
      testID: 'vec-a',
      style: { width: 60, height: 60 },
      vectorDrawList: {
        viewBox: { x: 0, y: 0, width: 24, height: 24 },
        ops: [{ type: 'path', d: 'M0 0 L10 10', paint: { stroke: '#111111', strokeWidth: 2 } }],
      },
    };
    const b: SceneNodeInput = {
      type: 'View',
      testID: 'vec-b',
      style: { width: 60, height: 60 },
    };

    const s1 = computeLayout(
      { type: 'View', testID: 'root', style: { width: 200, height: 200 }, children: [a, b] },
      { x: 0, y: 0, width: 200, height: 200 }
    );
    const s2 = computeLayout(
      {
        type: 'View',
        testID: 'root',
        style: { width: 200, height: 200 },
        children: [
          b,
          {
            ...a,
            vectorDrawList: {
              viewBox: { x: 0, y: 0, width: 24, height: 24 },
              ops: [{ type: 'path', d: 'M0 0 L20 20', paint: { stroke: '#ff0000', strokeWidth: 2 } }],
            },
          },
        ],
      },
      { x: 0, y: 0, width: 200, height: 200 }
    );

    const damage = computeDamageRects(s1, s2);
    expect(damage.some((d) => d.nodeKey === 'id:vec-a' && d.reason === 'moved')).toBe(true);
    expect(damage.some((d) => d.nodeKey === 'id:vec-b' && d.reason === 'moved')).toBe(true);
    expect(damage.some((d) => d.reason === 'added' || d.reason === 'removed')).toBe(false);
  });

  test('in-place child slot replacement invalidates cached parent without stale layout', () => {
    const childA: SceneNodeInput = {
      type: 'View',
      testID: 'slot-a',
      style: { width: 100, height: 30, backgroundColor: '#111111' },
    };
    const childB: SceneNodeInput = {
      type: 'View',
      testID: 'slot-b',
      style: { width: 100, height: 80, backgroundColor: '#222222' },
    };
    const root: SceneNodeInput = {
      type: 'View',
      testID: 'root',
      style: { width: 200 },
      children: [childA],
    };

    const l1 = computeLayout(root, { x: 0, y: 0, width: 200, height: 200 });
    expect(l1.modelRect.height).toBe(30);
    expect(l1.children[0]!.testID).toBe('slot-a');

    // Replace children[0] in place without changing the children array reference or length
    root.children![0] = childB;
    const l2 = computeLayout(root, { x: 0, y: 0, width: 200, height: 200 });
    expect(l2.modelRect.height).toBe(80);
    expect(l2.children[0]!.testID).toBe('slot-b');
  });
});

describe('Wasm Batch Spring & Unrolled u64 RGBA Diff Kernels', () => {
  const wasmPath = resolve(import.meta.dir, '../../web/public/openpeach_engine.wasm');

  test('op_wasm_spring_batch matches scalar op_wasm_spring_step/velocity bit-for-bit', async () => {
    const bytes = readFileSync(wasmPath);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const wasm = instance.exports as {
      memory: WebAssembly.Memory;
      op_wasm_alloc(size: number): number;
      op_wasm_dealloc(ptr: number, size: number): void;
      op_wasm_spring_step(v: number, vel: number, t: number, dt: number, k: number, d: number, m: number): number;
      op_wasm_spring_velocity(v: number, vel: number, t: number, dt: number, k: number, d: number, m: number): number;
      op_wasm_spring_batch(ptr: number, count: number, dt: number): void;
    };

    expect(typeof wasm.op_wasm_spring_batch).toBe('function');

    // Edge cases: null ptr, zero count, dt <= 0 must be safe no-ops
    wasm.op_wasm_spring_batch(0, 10, 1 / 60);

    const cases = [
      [0, 0, 100, 180, 12, 1],
      [-25.5, 42.25, 100, 300, 20, 1.5],
      [99.9, -0.5, 100, 180, 12, 0], // invalid mass -> fallback 1.0
      [10, 0, -50, 220, 18, Number.NaN], // NaN mass -> fallback 1.0
    ];

    const byteLen = cases.length * 6 * 8;
    const ptr = wasm.op_wasm_alloc(byteLen);
    expect(ptr).toBeGreaterThan(0);

    try {
      for (const dt of [0, 1 / 120, 1 / 60, 0.1, 10.0]) {
        const view = new Float64Array(wasm.memory.buffer, ptr, cases.length * 6);
        for (let i = 0; i < cases.length; i++) {
          for (let j = 0; j < 6; j++) {
            view[i * 6 + j] = cases[i]![j]!;
          }
        }
        wasm.op_wasm_spring_batch(ptr, cases.length, dt);
        for (let i = 0; i < cases.length; i++) {
          const [v, vel, t, k, d, m] = cases[i]!;
          const expV = wasm.op_wasm_spring_step(v!, vel!, t!, dt, k!, d!, m!);
          const expVel = wasm.op_wasm_spring_velocity(v!, vel!, t!, dt, k!, d!, m!);
          expect(view[i * 6 + 0]).toBe(expV);
          expect(view[i * 6 + 1]).toBe(expVel);
        }
      }
    } finally {
      wasm.op_wasm_dealloc(ptr, byteLen);
    }
  });

  test('op_wasm_rgba_diff handles 32-byte unrolled chunks, 8-byte tail, and odd trailing pixels accurately', async () => {
    const bytes = readFileSync(wasmPath);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const wasm = instance.exports as {
      memory: WebAssembly.Memory;
      op_wasm_alloc(size: number): number;
      op_wasm_dealloc(ptr: number, size: number): void;
      op_wasm_rgba_diff(aPtr: number, bPtr: number, pixelCount: number, threshold: number): number;
    };

    for (const pixelCount of [1, 2, 3, 7, 8, 9, 15, 16, 17, 33]) {
      const byteLen = pixelCount * 4;
      const aPtr = wasm.op_wasm_alloc(byteLen);
      const bPtr = wasm.op_wasm_alloc(byteLen);
      try {
        const a = new Uint8Array(wasm.memory.buffer, aPtr, byteLen);
        const b = new Uint8Array(wasm.memory.buffer, bPtr, byteLen);
        a.fill(100);
        b.fill(100);

        // Identical buffers -> 0
        expect(wasm.op_wasm_rgba_diff(aPtr, bPtr, pixelCount, 0)).toBe(0);

        // Mutate first and last pixel (exercises both chunk32 head and odd/u64 tail)
        b[0] = 110; // diff 10 in R
        b[(pixelCount - 1) * 4 + 3] = 120; // diff 20 in A
        const expectedT5 = pixelCount === 1 ? 1 : 2;
        expect(wasm.op_wasm_rgba_diff(aPtr, bPtr, pixelCount, 5)).toBe(expectedT5);
        expect(wasm.op_wasm_rgba_diff(aPtr, bPtr, pixelCount, 15)).toBe(1);
        expect(wasm.op_wasm_rgba_diff(aPtr, bPtr, pixelCount, 20)).toBe(0);
      } finally {
        wasm.op_wasm_dealloc(aPtr, byteLen);
        wasm.op_wasm_dealloc(bPtr, byteLen);
      }
    }
  });
});
