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
