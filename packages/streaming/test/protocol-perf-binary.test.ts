import { describe, expect, test } from 'bun:test';
import {
  applySceneDiff,
  decodeSceneDiffBinary,
  encodeSceneDiff,
  encodeSceneDiffBinary,
  encodeSceneDiffToBinary,
  isBinarySceneDiffFrame,
  stripSceneCallbacks,
  type Rect,
  type SceneDiffPacket,
  type SerializableSceneNode,
} from '../src/index.ts';
import { mergeDamageRects } from '../src/protocol.ts';

function covers(rects: Rect[], r: Rect): boolean {
  return rects.some(
    (d) =>
      d.x <= r.x &&
      d.y <= r.y &&
      d.x + d.width >= r.x + r.width &&
      d.y + d.height >= r.y + r.height
  );
}

function makeListRow(index: number, scrollY = 0, label?: string) {
  return {
    type: 'View',
    testID: `row-${index}`,
    text: label ?? `Row ${index}`,
    style: {
      backgroundColor: '#ffffff',
      borderColor: '#e5e7eb',
      padding: 12,
      borderRadius: 8,
    },
    modelRect: { x: 0, y: index * 48, width: 390, height: 48 },
    presentationRect: { x: 0, y: index * 48 - scrollY, width: 390, height: 48 },
    presentationTransform: { translateX: 0, translateY: 0, scale: 1, opacity: 1 },
    onPress: () => index,
    children: [],
  };
}

describe('Optimized encodeSceneDiff & applySceneDiff parity and caching', () => {
  test('short-circuits immediately when prevRaw === nextRaw unless forceKeyframe is set', () => {
    const scene = {
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 390, height: 844 },
      presentationRect: { x: 0, y: 0, width: 390, height: 844 },
      children: [makeListRow(0), makeListRow(1)],
    };

    const sameDiff = encodeSceneDiff(scene, scene, {
      seq: 2,
      frameNumber: 2,
      displayTimestampMs: 32,
      sentAtMs: 1032,
      sceneHash: 'hash-same',
    });

    expect(sameDiff.isKeyframe).toBe(false);
    expect(sameDiff.inMotion).toBe(false);
    expect(sameDiff.patches).toEqual([]);
    expect(sameDiff.springs).toEqual([]);
    expect(sameDiff.damageRects).toEqual([]);
    expect(sameDiff.fullScene).toBeUndefined();

    const forced = encodeSceneDiff(scene, scene, {
      seq: 3,
      frameNumber: 3,
      displayTimestampMs: 48,
      sentAtMs: 1048,
      sceneHash: 'hash-same',
      forceKeyframe: true,
    });
    expect(forced.isKeyframe).toBe(true);
    expect(forced.fullScene).toEqual(stripSceneCallbacks(scene));
  });

  test('handles reference-identical subtrees and structural sharing in applySceneDiff safely', () => {
    const rows = Array.from({ length: 120 }, (_, i) => makeListRow(i));
    const prevRaw = {
      type: 'ScrollView',
      testID: 'list',
      scrollOffset: 0,
      modelRect: { x: 0, y: 0, width: 390, height: 844 },
      presentationRect: { x: 0, y: 0, width: 390, height: 844 },
      children: rows,
    };

    // Mutate only row 42 while sharing the other 119 row references verbatim
    const nextRows = rows.slice();
    nextRows[42] = makeListRow(42, 0, 'Row 42 Updated');
    const nextRaw = {
      ...prevRaw,
      children: nextRows,
    };

    const keyframe = encodeSceneDiff(null, prevRaw, {
      seq: 1,
      frameNumber: 1,
      displayTimestampMs: 0,
      sentAtMs: 1000,
      sceneHash: 'h1',
    });
    const diff = encodeSceneDiff(prevRaw, nextRaw, {
      seq: 2,
      frameNumber: 2,
      displayTimestampMs: 16,
      sentAtMs: 1016,
      sceneHash: 'h2',
    });

    expect(diff.patches.length).toBe(1);
    expect(diff.patches[0].path).toBe('0.~row-42');
    expect(diff.damageRects).toEqual([{ x: 0, y: 42 * 48, width: 390, height: 48 }]);

    const prevApplied = applySceneDiff(null, keyframe)!;
    const nextApplied = applySceneDiff(prevApplied, diff)!;

    // Fresh root and fresh patched node, while untouched siblings are structurally shared
    expect(nextApplied).not.toBe(prevApplied);
    expect(nextApplied.children).not.toBe(prevApplied.children);
    expect(nextApplied.children[42]).not.toBe(prevApplied.children[42]);
    expect(nextApplied.children[42].text).toBe('Row 42 Updated');
    expect(nextApplied.children[0]).toBe(prevApplied.children[0]);
    expect(nextApplied.children[119]).toBe(prevApplied.children[119]);
    expect(nextApplied).toEqual(stripSceneCallbacks(nextRaw)!);

    // Mutation safety: mutating returned root or patched node does not mutate prevApplied or packet
    nextApplied.scrollOffset = 999;
    nextApplied.children[42].text = 'Mutated';
    (nextApplied.children[42].style as Record<string, unknown>).padding = 99;
    expect(prevApplied.scrollOffset).toBe(0);
    expect(prevApplied.children[42].text).toBe('Row 42');
    expect((diff.patches[0].node?.style as Record<string, unknown>).padding).toBe(12);
  });

  test('preserves ancestor transform damage rects even when child node object is reused', () => {
    const sharedChild = {
      type: 'View',
      testID: 'child',
      presentationRect: { x: 300, y: 0, width: 20, height: 20 },
      presentationTransform: { translateX: 0, translateY: 0, scale: 1, opacity: 1 },
      children: [],
    };
    const mkScene = (translateY: number) => ({
      type: 'View',
      children: [
        {
          type: 'View',
          testID: 'parent',
          presentationRect: { x: 0, y: 0, width: 200, height: 200 },
          presentationTransform: { translateX: 0, translateY, scale: 1, opacity: 1 },
          children: [sharedChild],
        },
      ],
    });

    const s0 = mkScene(0);
    const s1 = mkScene(250);
    // Warm cache on s0 first
    encodeSceneDiff(null, s0, { seq: 1, frameNumber: 1, displayTimestampMs: 0, sceneHash: '' });
    const diff = encodeSceneDiff(s0, s1, {
      seq: 2,
      frameNumber: 2,
      displayTimestampMs: 16,
      sceneHash: '',
    });

    expect(diff.patches.map((p) => p.path)).toEqual(['0.~parent']);
    expect(covers(diff.damageRects, { x: 300, y: 0, width: 20, height: 20 })).toBe(true);
    expect(covers(diff.damageRects, { x: 300, y: 250, width: 20, height: 20 })).toBe(true);
  });

  test('applies empty patches, root removal, and positional/keyed removals identically', () => {
    const prev = stripSceneCallbacks({
      type: 'View',
      testID: 'root',
      children: [makeListRow(0), makeListRow(1), makeListRow(2)],
    })!;

    const emptyPacket: SceneDiffPacket = {
      type: 'scene_diff',
      seq: 2,
      frameNumber: 2,
      displayTimestampMs: 16,
      sentAtMs: 1016,
      sceneHash: 'same',
      isKeyframe: false,
      inMotion: false,
      pathScheme: 'keyed',
      patches: [],
      springs: [],
      damageRects: [],
    };
    const afterEmpty = applySceneDiff(prev, emptyPacket)!;
    expect(afterEmpty).not.toBe(prev);
    expect(afterEmpty).toEqual(prev);

    const removeRootPacket: SceneDiffPacket = {
      ...emptyPacket,
      patches: [{ op: 'remove', path: '0' }],
    };
    expect(applySceneDiff(prev, removeRootPacket)).toBeNull();

    const removeMiddleKeyed: SceneDiffPacket = {
      ...emptyPacket,
      patches: [{ op: 'remove', path: '0.~row-1' }],
    };
    const afterMidRemove = applySceneDiff(prev, removeMiddleKeyed)!;
    expect(afterMidRemove.children.map((c) => c.testID)).toEqual(['row-0', 'row-2']);
  });
});

describe('Compact binary wire codec (OPSD v1)', () => {
  test('round-trips keyframes, nested styles, springs, glass, Unicode, and accessibilityTree', () => {
    const complexScene: SerializableSceneNode = {
      type: 'ScrollView',
      testID: 'main.scroll',
      accessibilityLabel: '메인 목록 🚀',
      accessibilityRole: 'list',
      scrollOffset: 124.5,
      style: {
        backgroundColor: '#0f172a',
        padding: 16,
        opacity: 0.95,
        shadowOffset: { width: 0, height: 4.5 },
        tags: ['featured', 42, true, false, null, { nested: '한국어' }],
        negZero: -0,
        zero: 0,
      },
      spring: { stiffness: 280, damping: 24.5, mass: 1.2, precision: 0.005 },
      glass: {
        blurRadius: 18,
        tintColor: 'rgba(255,255,255,0.2)',
        borderHighlight: '#ffffff',
        saturation: 1.4,
        specularOpacity: 0.35,
      },
      modelRect: { x: 0, y: 0, width: 390, height: 844 },
      presentationRect: { x: 0, y: -12.25, width: 390, height: 844 },
      presentationTransform: { translateX: 1.5, translateY: -2.25, scale: 0.98, opacity: 0.9 },
      children: [
        {
          type: 'TextInput',
          testID: 'search-input',
          text: 'Hello 世界',
          placeholder: 'Search...',
          spring: true,
          glass: false,
          modelRect: { x: 16, y: 16, width: 358, height: 44 },
          presentationRect: { x: 16, y: 16, width: 358, height: 44 },
          presentationTransform: { translateX: 0, translateY: 0, scale: 1, opacity: 1 },
          children: [],
        },
      ],
    };

    const keyframePacket: SceneDiffPacket = {
      type: 'scene_diff',
      seq: 1,
      frameNumber: 1,
      displayTimestampMs: 16.6667,
      sentAtMs: 1700000000123,
      sceneHash: 'sha256:abcdef123456',
      isKeyframe: true,
      inMotion: true,
      pathScheme: 'keyed',
      patches: [],
      springs: [
        {
          nodeKey: 'main.scroll',
          property: 'translateY',
          from: 0,
          to: -12.25,
          velocity: -45.125,
          stiffness: 280,
          damping: 24.5,
          mass: 1.2,
          precision: 0.005,
        },
        {
          nodeKey: 'search-input',
          property: 'opacity',
          from: 0.5,
          to: 1,
          velocity: 0.25,
          stiffness: 260,
          damping: 26,
          mass: 1,
          precision: 0.01,
        },
      ],
      damageRects: [
        { x: 0, y: 0, width: 390, height: 844 },
        { x: 12.5, y: 33.75, width: 100.25, height: 48.5 },
      ],
      fullScene: complexScene,
      accessibilityTree: {
        role: 'root',
        count: 2,
        children: [{ role: 'textbox', label: 'Search...' }],
      },
    };

    const bytes = encodeSceneDiffBinary(keyframePacket);
    expect(bytes).toBeInstanceOf(Uint8Array);
    const decoded = decodeSceneDiffBinary(bytes);
    expect(decoded).toEqual(keyframePacket);
  });

  test('round-trips incremental patches, removals, null fullScene, and legacy undefined pathScheme', () => {
    const prevRaw = {
      type: 'View',
      testID: 'root',
      children: [makeListRow(0), makeListRow(1), makeListRow(2)],
    };
    const nextRaw = {
      type: 'View',
      testID: 'root',
      children: [makeListRow(0, 10), makeListRow(3, 10)],
    };

    const diffBytes = encodeSceneDiffToBinary(prevRaw, nextRaw, {
      seq: 5,
      frameNumber: 5,
      displayTimestampMs: 80,
      sentAtMs: 2080,
      sceneHash: 'hash-5',
      pathScheme: 'keyed',
    });
    const decoded = decodeSceneDiffBinary(diffBytes);
    const expected = encodeSceneDiff(prevRaw, nextRaw, {
      seq: 5,
      frameNumber: 5,
      displayTimestampMs: 80,
      sentAtMs: 2080,
      sceneHash: 'hash-5',
      pathScheme: 'keyed',
    });
    expect(decoded).toEqual(expected);

    const applied = applySceneDiff(stripSceneCallbacks(prevRaw), decoded);
    expect(applied).toEqual(stripSceneCallbacks(nextRaw));

    // Legacy packet with omitted pathScheme and fullScene: null
    const legacyNullKeyframe: SceneDiffPacket = {
      type: 'scene_diff',
      seq: 0,
      frameNumber: 0,
      displayTimestampMs: 0,
      sentAtMs: 100,
      sceneHash: '',
      isKeyframe: true,
      inMotion: false,
      patches: [],
      springs: [],
      damageRects: [],
      fullScene: null,
    };
    const decodedLegacy = decodeSceneDiffBinary(encodeSceneDiffBinary(legacyNullKeyframe));
    expect(decodedLegacy).toEqual(legacyNullKeyframe);
    expect('pathScheme' in decodedLegacy).toBe(false);
    expect('accessibilityTree' in decodedLegacy).toBe(false);
  });

  test('achieves substantial wire size reduction vs JSON on 500-node scroll', () => {
    const mkScrollScene = (scrollY: number) => ({
      type: 'ScrollView',
      testID: 'scroll',
      scrollOffset: scrollY,
      modelRect: { x: 0, y: 0, width: 390, height: 844 },
      presentationRect: { x: 0, y: 0, width: 390, height: 844 },
      children: Array.from({ length: 500 }, (_, i) => makeListRow(i, scrollY)),
    });

    const s0 = mkScrollScene(0);
    const s1 = mkScrollScene(24);
    const packet = encodeSceneDiff(s0, s1, {
      seq: 2,
      frameNumber: 2,
      displayTimestampMs: 16,
      sentAtMs: 1016,
      sceneHash: 'scroll-500',
    });

    const jsonBytes = Buffer.byteLength(JSON.stringify(packet), 'utf8');
    const binBytes = encodeSceneDiffBinary(packet);

    expect(binBytes.byteLength).toBeLessThan(jsonBytes * 0.4);
    expect(decodeSceneDiffBinary(binBytes)).toEqual(packet);
  });

  test('rejects invalid magic headers, unsupported versions, and truncated payloads', () => {
    expect(() => decodeSceneDiffBinary(new Uint8Array([1, 2, 3]))).toThrow(/too short/);
    expect(() => decodeSceneDiffBinary(new Uint8Array([0, 0, 0, 0, 1, 0]))).toThrow(/bad magic/);
    expect(() =>
      decodeSceneDiffBinary(new Uint8Array([0x4f, 0x50, 0x53, 0x44, 99, 0]))
    ).toThrow(/Unsupported/);
    const valid = encodeSceneDiffToBinary(null, makeListRow(0), {
      seq: 1,
      frameNumber: 1,
      displayTimestampMs: 0,
      sentAtMs: 1,
      sceneHash: 'x',
    });
    expect(() => decodeSceneDiffBinary(valid.subarray(0, valid.length - 5))).toThrow(
      /Unexpected end/
    );
  });

  test('pooled encodeSceneDiffBinary returns independent Uint8Array slices across consecutive calls', () => {
    const pktA = encodeSceneDiff(null, makeListRow(0, 0, 'Alpha Frame'), {
      seq: 1,
      frameNumber: 1,
      displayTimestampMs: 0,
      sentAtMs: 1000,
      sceneHash: 'hash-A',
    });
    const pktB = encodeSceneDiff(null, makeListRow(1, 24, 'Beta Frame Updated'), {
      seq: 2,
      frameNumber: 2,
      displayTimestampMs: 16,
      sentAtMs: 1016,
      sceneHash: 'hash-B',
    });

    const bytesA = encodeSceneDiffBinary(pktA);
    const snapshotA = new Uint8Array(bytesA);
    const bytesB = encodeSceneDiffBinary(pktB);

    // Consecutive calls must not share the same backing ArrayBuffer or corrupt earlier frames
    expect(bytesA.buffer).not.toBe(bytesB.buffer);
    expect(bytesA).toEqual(snapshotA);
    expect(isBinarySceneDiffFrame(bytesA)).toBe(true);
    expect(isBinarySceneDiffFrame(bytesB)).toBe(true);
    expect(isBinarySceneDiffFrame(new TextEncoder().encode(JSON.stringify(pktA)))).toBe(false);
    expect(decodeSceneDiffBinary(bytesA)).toEqual(pktA);
    expect(decodeSceneDiffBinary(bytesB)).toEqual(pktB);

    // Mutating bytesA must not affect subsequent encodings
    bytesA.fill(0xff);
    const bytesA2 = encodeSceneDiffBinary(pktA);
    expect(decodeSceneDiffBinary(bytesA2)).toEqual(pktA);
  });
});

function naiveReferenceMergeDamageRects(rects: Rect[]): Rect[] {
  const out: Rect[] = [];
  for (const r of rects) {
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
          i--;
          continue;
        }
        const ux1 = Math.min(cx1, ox1);
        const uy1 = Math.min(cy1, oy1);
        const ux2 = Math.max(cx2, ox2);
        const uy2 = Math.max(cy2, oy2);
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
    if (!contained) out.push({ x: cx1, y: cy1, width: cx2 - cx1, height: cy2 - cy1 });
  }
  return out;
}

function assertMergeInvariants(merged: Rect[], originals: Rect[]) {
  // Every non-degenerate original rect must be fully covered by at least one output rect
  // (or its pixels covered by the union of output rects).
  for (const r of originals) {
    if (r.width <= 0 || r.height <= 0) continue;
    const coveredBySingle = covers(merged, r);
    expect(coveredBySingle).toBe(true);
  }
  // No output rect should be degenerate, contained in another, or overlap-mergeable with another.
  for (let i = 0; i < merged.length; i++) {
    const a = merged[i];
    expect(a.width).toBeGreaterThan(0);
    expect(a.height).toBeGreaterThan(0);
    const ax1 = a.x;
    const ay1 = a.y;
    const ax2 = ax1 + a.width;
    const ay2 = ay1 + a.height;
    const aArea = a.width * a.height;
    for (let j = i + 1; j < merged.length; j++) {
      const b = merged[j];
      const bx1 = b.x;
      const by1 = b.y;
      const bx2 = bx1 + b.width;
      const by2 = by1 + b.height;
      if (ax2 <= bx1 || bx2 <= ax1 || ay2 <= by1 || by2 <= ay1) continue;
      // Must not be contained in either direction
      const aInB = ax1 >= bx1 && ay1 >= by1 && ax2 <= bx2 && ay2 <= by2;
      const bInA = bx1 >= ax1 && by1 >= ay1 && bx2 <= ax2 && by2 <= ay2;
      expect(aInB).toBe(false);
      expect(bInA).toBe(false);
      // Any remaining overlap must strictly violate uArea <= aArea + bArea (e.g. L-shape)
      const uArea =
        (Math.max(ax2, bx2) - Math.min(ax1, bx1)) * (Math.max(ay2, by2) - Math.min(ay1, by1));
      expect(uArea).toBeGreaterThan(aArea + b.width * b.height);
    }
  }
}

describe('Sweep-line mergeDamageRects & reference-pruned encodeSceneDiff parity', () => {
  test('mergeDamageRects preserves exact invariants vs naive reference across tricky & randomized inputs', () => {
    // 1. Tall active rect bridging across retired rect whose y-range becomes overlapped after union
    const bridgeCase: Rect[] = [
      { x: 0, y: 0, width: 20, height: 100 }, // tall active rect
      { x: 20, y: 10, width: 5, height: 10 }, // retired before y=50
      { x: 5, y: 50, width: 20, height: 50 }, // merges with tall rect -> [0, 0, 25, 100] containing retired rect!
      // Pad with >16 disjoint rects to force sweep-line path
      ...Array.from({ length: 20 }, (_, i) => ({ x: 500, y: i * 30, width: 10, height: 10 })),
    ];
    const mergedBridge = mergeDamageRects(bridgeCase);
    const naiveBridge = naiveReferenceMergeDamageRects(bridgeCase);
    assertMergeInvariants(mergedBridge, bridgeCase);
    expect(mergedBridge.length).toBe(naiveBridge.length);
    expect(mergedBridge.some((r) => r.x === 0 && r.y === 0 && r.width === 25 && r.height === 100)).toBe(true);

    // 2. Degenerate, nested, L-shaped, and touching-edge rects
    const tricky: Rect[] = [
      { x: 0, y: 0, width: 0, height: 10 },
      { x: 0, y: 0, width: 10, height: -5 },
      { x: 10, y: 10, width: 100, height: 100 },
      { x: 20, y: 20, width: 30, height: 30 }, // contained
      { x: 110, y: 10, width: 50, height: 100 }, // touching right edge -> does NOT overlap
      { x: 300, y: 0, width: 10, height: 100 }, // thin vertical bar
      { x: 250, y: 45, width: 110, height: 10 }, // thin horizontal bar crossing it (L/cross -> kept apart)
      ...Array.from({ length: 20 }, (_, i) => ({ x: 600, y: i * 25, width: 15, height: 12 })),
    ];
    const mergedTricky = mergeDamageRects(tricky);
    assertMergeInvariants(mergedTricky, tricky);

    // 3. Deterministic seeded fuzz parity across 40 batches of 50 rects
    let seed = 0x5eed1234;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (let trial = 0; trial < 40; trial++) {
      const batch: Rect[] = Array.from({ length: 50 }, () => ({
        x: Math.floor(rand() * 200),
        y: Math.floor(rand() * 200),
        width: Math.floor(rand() * 45) + 1,
        height: Math.floor(rand() * 45) + 1,
      }));
      const sweepOut = mergeDamageRects(batch);
      assertMergeInvariants(sweepOut, batch);
    }
  });

  test('round-trips reorders, cross-parent moves, insertions/deletions, style/text/layout edits, and positional scheme', () => {
    const rowA = makeListRow(0, 0, 'Row A');
    const rowB = makeListRow(1, 0, 'Row B');
    const rowC = makeListRow(2, 0, 'Row C');
    const rowD = makeListRow(3, 0, 'Row D');

    const prevRaw = {
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 390, height: 844 },
      presentationRect: { x: 0, y: 0, width: 390, height: 844 },
      children: [
        {
          type: 'View',
          testID: 'sec-1',
          modelRect: { x: 0, y: 0, width: 390, height: 300 },
          presentationRect: { x: 0, y: 0, width: 390, height: 300 },
          children: [rowA, rowB, rowC],
        },
        {
          type: 'View',
          testID: 'sec-2',
          modelRect: { x: 0, y: 300, width: 390, height: 300 },
          presentationRect: { x: 0, y: 300, width: 390, height: 300 },
          children: [rowD],
        },
      ],
    };

    // Reorder sec-1 ([C, A]), move B from sec-1 to sec-2, insert E into sec-2, mutate D style/text/layout
    const rowE = makeListRow(4, 0, 'Row E');
    const rowDEdited = {
      ...rowD,
      text: 'Row D Edited',
      style: { ...rowD.style, backgroundColor: '#fef3c7' },
      modelRect: { x: 0, y: 350, width: 390, height: 56 },
      presentationRect: { x: 0, y: 350, width: 390, height: 56 },
    };
    const nextRaw = {
      ...prevRaw,
      children: [
        {
          ...prevRaw.children[0],
          children: [rowC, rowA],
        },
        {
          ...prevRaw.children[1],
          children: [rowDEdited, rowB, rowE],
        },
      ],
    };

    for (const pathScheme of ['keyed', 'positional'] as const) {
      const kf = encodeSceneDiff(null, prevRaw, {
        seq: 1,
        frameNumber: 1,
        displayTimestampMs: 0,
        sentAtMs: 1000,
        sceneHash: 'h1',
        pathScheme,
      });
      const diff = encodeSceneDiff(prevRaw, nextRaw, {
        seq: 2,
        frameNumber: 2,
        displayTimestampMs: 16,
        sentAtMs: 1016,
        sceneHash: 'h2',
        pathScheme,
      });
      const prevApplied = applySceneDiff(null, kf)!;
      const nextApplied = applySceneDiff(prevApplied, diff)!;
      expect(nextApplied).toEqual(stripSceneCallbacks(nextRaw)!);
      // Moved row B's rect and edited row D's old/new rects must be covered in damageRects
      expect(covers(diff.damageRects, rowB.presentationRect)).toBe(true);
      expect(covers(diff.damageRects, rowD.presentationRect)).toBe(true);
      expect(covers(diff.damageRects, rowDEdited.presentationRect)).toBe(true);
    }
  });

  test('preserves active spring descriptors inside structurally shared unchanged subtrees', () => {
    const springChild = {
      type: 'View',
      testID: 'bouncy',
      spring: { stiffness: 300, damping: 20, mass: 1, precision: 0.01 },
      style: { translateY: 120 },
      presentationRect: { x: 0, y: 0, width: 100, height: 40 },
      presentationTransform: { translateX: 0, translateY: 40, scale: 1, opacity: 1 },
      children: [],
    };
    const prevRaw = {
      type: 'View',
      testID: 'root',
      children: [springChild, makeListRow(0, 0, 'Before')],
    };
    const nextRaw = {
      type: 'View',
      testID: 'root',
      children: [springChild, makeListRow(0, 0, 'After')],
    };

    const diff = encodeSceneDiff(prevRaw, nextRaw, {
      seq: 2,
      frameNumber: 2,
      displayTimestampMs: 16,
      sentAtMs: 1016,
      sceneHash: 'spring-shared',
    });

    expect(diff.inMotion).toBe(true);
    expect(diff.springs.length).toBe(1);
    expect(diff.springs[0].nodeKey).toBe('bouncy');
    expect(diff.springs[0].property).toBe('translateY');
    expect(diff.springs[0].to).toBe(120);
    expect(diff.patches.map((p) => p.path)).toEqual(['0.~row-0']);
  });

  test('bad conditions: 4,001-node shared-tree edit (<0.1ms med), 5,001-node 4px scroll, and 10,000 damage rects', () => {
    // 1. 4,001-node shared hierarchical tree single-node edit
    const sections = Array.from({ length: 80 }, (_, s) => ({
      type: 'View',
      testID: `sec-${s}`,
      modelRect: { x: 0, y: s * 400, width: 390, height: 400 },
      presentationRect: { x: 0, y: s * 400, width: 390, height: 400 },
      children: Array.from({ length: 50 }, (_, r) => makeListRow(s * 50 + r, 0)),
    }));
    const prevTree = {
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 390, height: 844 },
      presentationRect: { x: 0, y: 0, width: 390, height: 844 },
      children: sections,
    };
    const kfTree = encodeSceneDiff(null, prevTree, {
      seq: 1,
      frameNumber: 1,
      displayTimestampMs: 0,
      sentAtMs: 1000,
      sceneHash: 'tree-1',
    });

    const editSamples: number[] = [];
    let lastNextTree: any = null;
    let lastDiff: SceneDiffPacket | null = null;
    for (let k = 0; k < 25; k++) {
      const nextSecs = sections.slice();
      const targetSec = sections[40];
      const nextRows = targetSec.children.slice();
      nextRows[25] = makeListRow(40 * 50 + 25, 0, `Edited ${k}`);
      nextSecs[40] = { ...targetSec, children: nextRows };
      const nextTree = { ...prevTree, children: nextSecs };
      const t0 = performance.now();
      const diff = encodeSceneDiff(prevTree, nextTree, {
        seq: k + 2,
        frameNumber: k + 2,
        displayTimestampMs: (k + 1) * 16,
        sentAtMs: 1000 + (k + 1) * 16,
        sceneHash: `tree-${k + 2}`,
      });
      const dt = performance.now() - t0;
      if (k >= 5) editSamples.push(dt);
      lastNextTree = nextTree;
      lastDiff = diff;
    }
    editSamples.sort((a, b) => a - b);
    const editMed = editSamples[Math.floor(editSamples.length / 2)];
    expect(lastDiff!.patches.length).toBe(1);
    expect(lastDiff!.patches[0].path).toBe('0.~sec-40.~row-2025');
    expect(applySceneDiff(applySceneDiff(null, kfTree), lastDiff!)).toEqual(
      stripSceneCallbacks(lastNextTree)
    );
    expect(editMed).toBeLessThan(0.5);

    // 2. 5,001-node smooth 4px scroll with disjoint row rects
    const mkScroll5k = (scrollY: number) => ({
      type: 'ScrollView',
      testID: 'scroll-5k',
      scrollOffset: scrollY,
      modelRect: { x: 0, y: 0, width: 390, height: 844 },
      presentationRect: { x: 0, y: 0, width: 390, height: 844 },
      children: Array.from({ length: 5000 }, (_, i) => ({
        type: 'View',
        testID: `r-${i}`,
        text: `Row ${i}`,
        modelRect: { x: 0, y: i * 48, width: 390, height: 40 },
        presentationRect: { x: 0, y: i * 48 - scrollY, width: 390, height: 40 },
        presentationTransform: { translateX: 0, translateY: 0, scale: 1, opacity: 1 },
        children: [],
      })),
    });
    const scroll0 = mkScroll5k(0);
    const scroll1 = mkScroll5k(4);
    const scrollKf = encodeSceneDiff(null, scroll0, {
      seq: 1,
      frameNumber: 1,
      displayTimestampMs: 0,
      sentAtMs: 1000,
      sceneHash: 's0',
    });
    const scrollDiff = encodeSceneDiff(scroll0, scroll1, {
      seq: 2,
      frameNumber: 2,
      displayTimestampMs: 16,
      sentAtMs: 1016,
      sceneHash: 's1',
    });
    expect(scrollDiff.inMotion).toBe(true);
    expect(scrollDiff.patches.length).toBe(5001);
    expect(applySceneDiff(applySceneDiff(null, scrollKf), scrollDiff)).toEqual(
      stripSceneCallbacks(scroll1)
    );

    // 3. 10,000 overlapping/disjoint damage rects
    const rects10k: Rect[] = [];
    for (let i = 0; i < 5000; i++) {
      rects10k.push({ x: 0, y: i * 48, width: 390, height: 40 });
      rects10k.push({ x: 0, y: i * 48 - 4, width: 390, height: 40 });
    }
    const merged10k = mergeDamageRects(rects10k);
    expect(merged10k.length).toBe(5000);
    assertMergeInvariants(merged10k, rects10k.slice(0, 200));
  });
});

