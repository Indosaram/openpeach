import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildAccessibilityTree,
  computeDamageRects,
  computeLayout,
  getCanvasKit,
  type LayoutNode,
  type SceneNodeInput,
} from '../../core/src/index.ts';
import { getLayoutShiftOrigin } from '../../core/src/scene.ts';
import { LatestFrameQueue } from '../src/live-preview.ts';
import { SceneDeltaEncoder, compactDamageRects, type SceneDelta } from '../src/scene-delta.ts';

const WORKER_PATH = path.resolve(import.meta.dir, '../public/compositor-worker.js');
const WORKER_SRC = fs.readFileSync(WORKER_PATH, 'utf8');

async function createWorkerHarness(width = 200, height = 240, dpr = 1) {
  const ck = await getCanvasKit();
  let now = 1000;
  const selfObj: any = {
    location: { href: 'http://127.0.0.1/compositor-worker.js' },
    postMessage() {},
  };
  new Function('self', 'performance', WORKER_SRC)(selfObj, { now: () => (now += 16) });
  const internals = selfObj.__OPENPEACH_COMPOSITOR_INTERNALS__;
  const canvas: any = {
    width: width * dpr,
    height: height * dpr,
    listeners: {} as Record<string, (ev: any) => void>,
    addEventListener(type: string, fn: (ev: any) => void) {
      this.listeners[type] = fn;
    },
    removeEventListener() {},
  };
  internals.initForTest({
    ck: {
      ...ck,
      MakeWebGLCanvasSurface: () => ck.MakeSurface(width * dpr, height * dpr),
    },
    targetCanvas: canvas,
    width,
    height,
    devicePixelRatio: dpr,
  });
  return { internals, canvas };
}

function makeListScene(count: number, offsetY: number, changedIndex = -1, changedText = ''): SceneNodeInput {
  const rows: SceneNodeInput[] = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      type: 'View',
      testID: `row-${i}`,
      style: {
        flexDirection: 'row',
        height: 36,
        padding: 6,
        backgroundColor: i % 2 === 0 ? '#ffffff' : '#f2f4f8',
        borderRadius: 6,
      },
      children: [
        {
          type: 'View',
          testID: `dot-${i}`,
          style: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#0a7ea4' },
          children: [],
        },
        {
          type: 'Text',
          testID: `label-${i}`,
          text: i === changedIndex ? changedText : `Item ${i}`,
          style: { fontSize: 13, color: '#111111', marginLeft: 8 },
        },
      ],
    });
  }
  return {
    type: 'View',
    testID: 'root',
    style: { width: 200, height: 240, backgroundColor: '#ffffff' },
    children: [
      {
        type: 'View',
        testID: 'scroller',
        style: { position: 'absolute', left: 0, top: offsetY, width: 200, height: count * 36 },
        children: rows,
      },
    ],
  };
}

describe('SceneDeltaEncoder and compositor worker delta rendering', () => {
  test('encodes static, single-text, property-removal, and child-reorder frames compactly and matches full-scene PNG bytes', async () => {
    const fullWorker = await createWorkerHarness();
    const deltaWorker = await createWorkerHarness();
    const encoder = new SceneDeltaEncoder();
    const viewport = { x: 0, y: 0, width: 200, height: 240 };

    const base0 = makeListScene(20, 0);
    base0.children![0]!.children![0]!.vectorDrawList = {
      ops: [{ type: 'path', d: 'M 2 2 L 16 2 L 9 16 Z', paint: { fill: '#ff0000' } }],
    };
    const f0 = computeLayout(base0, viewport);
    const f1 = computeLayout(structuredClone(base0), viewport);
    const base2 = makeListScene(20, 0, 1, 'Updated 1');
    base2.children![0]!.children![0]!.vectorDrawList = {
      ops: [{ type: 'path', d: 'M 2 2 L 16 2 L 9 16 Z', paint: { fill: '#ff0000' } }],
    };
    const f2 = computeLayout(base2, viewport);

    // Property removal (top-level vectorDrawList removed on row-0 -> "gone") + child reorder + insert/delete
    const reorderedInput = makeListScene(6, 0);
    const scroller = reorderedInput.children![0]!;
    const kids = scroller.children!.slice().reverse();
    kids.push({
      type: 'View',
      testID: 'extra-box',
      style: { height: 24, backgroundColor: '#e11d48' },
      children: [],
    });
    scroller.children = kids.slice(1);
    const f3 = computeLayout(reorderedInput, viewport);

    const scenes: LayoutNode[] = [f0, f1, f2, f3];
    const deltas: SceneDelta[] = [];
    let prev: LayoutNode | null = null;
    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i]!;
      const damageRects = prev ? computeDamageRects(prev, scene) : [];
      prev = scene;
      const delta = encoder.encode(scene);
      deltas.push(delta);

      const fullRes = fullWorker.internals.renderSceneForTest(structuredClone(scene), {
        frameNumber: i,
        encodePng: true,
        damageRects: structuredClone(damageRects),
      });
      const deltaRes = deltaWorker.internals.renderDeltaForTest(structuredClone(delta), {
        frameNumber: i,
        encodePng: true,
        damageRects: structuredClone(damageRects),
      });
      expect(Buffer.from(deltaRes.pngBytes).equals(Buffer.from(fullRes.pngBytes))).toBe(true);
    }

    // Frame 0 is a full root snapshot; frame 1 is identical (delta === 0)
    expect(typeof deltas[0] === 'object' && deltas[0] !== null && 'node' in deltas[0]).toBe(true);
    expect(deltas[1]).toBe(0);
    // Frame 2 only encodes the single changed text path (not all 20 rows)
    expect(JSON.stringify(deltas[2]).length).toBeLessThan(400);
    // Frame 3 carries order and gone keys
    expect(JSON.stringify(deltas[3])).toContain('"order"');
    expect(JSON.stringify(deltas[3])).toContain('"gone"');
  });

  test('scroll produces compact kidsMove delta, handles >32 lazy shifts, and matches full-scene PNG bytes', async () => {
    const fullWorker = await createWorkerHarness();
    const deltaWorker = await createWorkerHarness();
    const encoder = new SceneDeltaEncoder();
    const viewport = { x: 0, y: 0, width: 200, height: 240 };

    const keptRows: SceneNodeInput[] = makeListScene(30, 0).children![0]!.children!;
    let prev: LayoutNode | null = null;
    let sawKidsMove = false;
    let prevRow0: LayoutNode | null = null;

    // 40 scroll steps exceeds the 32-shift lazy materialization cap in moveScene
    for (let step = 0; step < 40; step++) {
      const input: SceneNodeInput = {
        type: 'View',
        testID: 'root',
        style: { width: 200, height: 240, backgroundColor: '#ffffff' },
        children: [
          {
            type: 'View',
            testID: 'scroller',
            style: { position: 'absolute', left: 0, top: -step * 5, width: 200, height: 30 * 36 },
            children: keptRows,
          },
        ],
      };
      const scene = computeLayout(input, viewport);
      const row0 = scene.children[0]!.children[0]!;
      if (step > 0 && prevRow0) {
        const origin = getLayoutShiftOrigin(row0);
        expect(origin).toBeDefined();
        expect(origin!.dy).toBe(-5);
        // Prior frame's shift link must be cleared so scrolling never chains old frames
        expect(getLayoutShiftOrigin(prevRow0)).toBeUndefined();
      }
      prevRow0 = row0;

      const damageRects = prev ? computeDamageRects(prev, scene) : [];
      prev = scene;
      const delta = encoder.encode(scene);
      if (step > 0 && JSON.stringify(delta).includes('"kidsMove"')) {
        sawKidsMove = true;
      }

      const fullRes = fullWorker.internals.renderSceneForTest(structuredClone(scene), {
        frameNumber: step,
        encodePng: true,
        damageRects: structuredClone(damageRects),
      });
      const compacted = compactDamageRects(damageRects);
      if (step > 0) {
        expect(compacted.damageRects.length).toBeLessThanOrEqual(1);
        expect(compacted.damageCount).toBe(damageRects.length);
      }
      const deltaRes = deltaWorker.internals.renderDeltaForTest(structuredClone(delta), {
        frameNumber: step,
        encodePng: true,
        damageRects: compacted.damageRects,
        damageCount: compacted.damageCount,
      });
      expect(deltaRes.damageCount).toBe(fullRes.damageCount);
      expect(deltaRes.dirtyRect).toEqual(fullRes.dirtyRect);
      expect(Buffer.from(deltaRes.pngBytes).equals(Buffer.from(fullRes.pngBytes))).toBe(true);
    }

    expect(sawKidsMove).toBe(true);
  });

  test('stays byte-identical across skipped frames via LatestFrameQueue, worker restarts, and WebGL context loss/restore', async () => {
    let fullWorker = await createWorkerHarness();
    let deltaWorker = await createWorkerHarness();
    const encoder = new SceneDeltaEncoder();
    const viewport = { x: 0, y: 0, width: 200, height: 240 };

    const renderedDeltas: Array<{ scene: LayoutNode; delta: SceneDelta; damageRects: unknown[]; frameNumber: number }> = [];
    const queue = new LatestFrameQueue<{ scene: LayoutNode; damageRects: unknown[]; frameNumber: number }>((frame) => {
      renderedDeltas.push({
        scene: frame.scene,
        delta: encoder.encode(frame.scene),
        damageRects: frame.damageRects,
        frameNumber: frame.frameNumber,
      });
    });

    // Push frame 0 (sent immediately), then push 1 and 2 while busy -> frame 1 is skipped before encoding
    const s0 = computeLayout(makeListScene(12, 0, 0, 'A'), viewport);
    const s1 = computeLayout(makeListScene(12, -10, 0, 'B'), viewport);
    const s2 = computeLayout(makeListScene(12, -20, 2, 'C'), viewport);
    queue.push({ scene: s0, damageRects: [], frameNumber: 0 });
    queue.push({ scene: s1, damageRects: computeDamageRects(s0, s1), frameNumber: 1 });
    queue.push({ scene: s2, damageRects: computeDamageRects(s1, s2), frameNumber: 2 });
    queue.drawn();
    queue.drawn();

    expect(renderedDeltas.map((x) => x.frameNumber)).toEqual([0, 2]);

    for (const item of renderedDeltas) {
      const a = fullWorker.internals.renderSceneForTest(structuredClone(item.scene), {
        frameNumber: item.frameNumber,
        encodePng: true,
        damageRects: structuredClone(item.damageRects),
      });
      const b = deltaWorker.internals.renderDeltaForTest(structuredClone(item.delta), {
        frameNumber: item.frameNumber,
        encodePng: true,
        damageRects: structuredClone(item.damageRects),
      });
      expect(Buffer.from(b.pngBytes).equals(Buffer.from(a.pngBytes))).toBe(true);
    }

    // WebGL context loss + restore on both workers
    fullWorker.internals.handleWebGLContextLost({ preventDefault() {} });
    deltaWorker.internals.handleWebGLContextLost({ preventDefault() {} });
    fullWorker.internals.handleWebGLContextRestored({});
    deltaWorker.internals.handleWebGLContextRestored({});

    const s3 = computeLayout(makeListScene(12, -25, 2, 'After restore'), viewport);
    const a3 = fullWorker.internals.renderSceneForTest(structuredClone(s3), {
      frameNumber: 3,
      encodePng: true,
      damageRects: [],
    });
    const b3 = deltaWorker.internals.renderDeltaForTest(structuredClone(encoder.encode(s3)), {
      frameNumber: 3,
      encodePng: true,
      damageRects: [],
    });
    expect(Buffer.from(b3.pngBytes).equals(Buffer.from(a3.pngBytes))).toBe(true);

    // Worker restart + encoder.reset()
    fullWorker = await createWorkerHarness();
    deltaWorker = await createWorkerHarness();
    encoder.reset();

    const s4 = computeLayout(makeListScene(12, -30, 1, 'After restart'), viewport);
    const d4 = encoder.encode(s4);
    expect(typeof d4 === 'object' && d4 !== null && 'node' in d4).toBe(true);
    const a4 = fullWorker.internals.renderSceneForTest(structuredClone(s4), {
      frameNumber: 4,
      encodePng: true,
      damageRects: [],
    });
    const b4 = deltaWorker.internals.renderDeltaForTest(structuredClone(d4), {
      frameNumber: 4,
      encodePng: true,
      damageRects: [],
    });
    expect(Buffer.from(b4.pngBytes).equals(Buffer.from(a4.pngBytes))).toBe(true);
  });

  test('computeLayout structural subtree reuse preserves callback updates, invalidates in-place mutations, and matches cold a11y', () => {
    const viewport = { x: 0, y: 0, width: 200, height: 240 };
    const calls: string[] = [];
    const h1 = () => calls.push('first');
    const h2 = () => calls.push('second');

    const buildTree = (handler: () => void, title: string): SceneNodeInput => ({
      type: 'View',
      testID: 'root-reuse',
      style: { width: 200, height: 240 },
      children: [
        {
          type: 'View',
          testID: 'static-card',
          style: { height: 40, backgroundColor: '#eee' },
          children: [{ type: 'Text', testID: 'static-label', text: 'Unchanged', style: { fontSize: 14 } }],
        },
        {
          type: 'Button',
          testID: 'action-btn',
          text: title,
          onPress: handler,
          style: { height: 40, backgroundColor: '#0a7ea4' },
        },
      ],
    });

    const t1 = buildTree(h1, 'Click');
    const l1 = computeLayout(t1, viewport);

    // Fresh identical tree reuses unchanged subtrees and root
    const t2 = buildTree(h1, 'Click');
    const l2 = computeLayout(t2, viewport);
    expect(l2).toBe(l1);
    expect(buildAccessibilityTree(l2)).toEqual(buildAccessibilityTree(l1));

    // Updated onPress closure MUST NOT reuse stale handler
    const t3 = buildTree(h2, 'Click');
    const l3 = computeLayout(t3, viewport);
    expect(l3.children[0]).toBe(l1.children[0]);
    expect(l3.children[1]).not.toBe(l1.children[1]);
    (l3.children[1] as any).onPress();
    expect(calls).toEqual(['second']);

    // In-place mutation of previous input object must never return stale cached layout
    const mutStyle = t3.children![0]!.style!;
    mutStyle.height = 88;
    const l4 = computeLayout(t3, viewport);
    expect(l4.children[0]!.modelRect.height).toBe(88);
    expect(buildAccessibilityTree(l4)!.children[0]!.bounds.height).toBe(88);
  });
});
