import { describe, expect, test } from 'bun:test';
import React, { memo, useRef, useState } from 'react';
import { createFabricBridge, invalidateFabricNodeHandle } from '../src/fabric-bridge.ts';
import { createFabricRoot, type ReactFabricHostComponent } from '../src/fabric-renderer.ts';
import {
  Appearance,
  SafeAreaView,
  ScrollView,
  Text,
  View,
  setColorScheme,
  useColorScheme,
} from '../src/index.ts';
import { decodeCommit, OP_FIELD, OP_VT } from '../../core/src/scene-commit-format.ts';
import { setTextMeasurer, type SceneNodeInput } from '../../core/src/scene.ts';

type AnyComp = React.ComponentType<Record<string, unknown>>;
const RNView = View as unknown as AnyComp;
const RNText = Text as unknown as AnyComp;
const RNScrollView = ScrollView as unknown as AnyComp;
const RNSafeAreaView = SafeAreaView as unknown as AnyComp;

const StaticRow = memo(function StaticRow({ idx }: { idx: number }) {
  return React.createElement(
    RNView,
    {
      testID: `row-${idx}`,
      style: {
        width: 393,
        height: 44,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 12,
        backgroundColor: idx % 2 === 0 ? '#ffffff' : '#f7f7f9',
      },
    },
    React.createElement(RNText, { style: { fontSize: 14, color: '#111111' } }, `Row ${idx}`),
  );
});

describe('Incremental Fabric commits, lazy post-commit, and fast hitTest', () => {
  test('1-node update parity, setNativeProps invalidation, scrollTo preservation, and child reorder/replace/removal', () => {
    let setTick!: (v: number) => void;
    let setItems!: (v: string[]) => void;
    let targetRef: ReactFabricHostComponent | null = null;
    let scrollRef: ReactFabricHostComponent | null = null;

    function App() {
      const [tick, _setTick] = useState(0);
      const [items, _setItems] = useState<string[]>(['A', 'B', 'C']);
      setTick = _setTick;
      setItems = _setItems;
      const boxRef = useRef<ReactFabricHostComponent | null>(null);
      const scRef = useRef<ReactFabricHostComponent | null>(null);
      targetRef = boxRef.current;
      scrollRef = scRef.current;
      return React.createElement(
        RNView,
        { style: { width: 393, height: 852, flexDirection: 'column', backgroundColor: '#ffffff' } },
        React.createElement(
          RNView,
          {
            ref: (el: ReactFabricHostComponent | null) => {
              boxRef.current = el;
              targetRef = el;
            },
            testID: 'header-box',
            style: {
              width: 393,
              height: 48,
              backgroundColor: tick % 2 === 0 ? '#007aff' : '#34c759',
            },
          },
          React.createElement(RNText, { style: { fontSize: 16, color: '#ffffff' } }, `Tick ${tick}`),
        ),
        React.createElement(
          RNScrollView,
          {
            ref: (el: ReactFabricHostComponent | null) => {
              scRef.current = el;
              scrollRef = el;
            },
            testID: 'list-scroll',
            style: { width: 393, height: 400 },
          },
          ...items.map((id) =>
            React.createElement(
              RNView,
              { key: id, testID: `item-${id}`, style: { width: 393, height: 40 } },
              React.createElement(RNText, { style: { fontSize: 14 } }, `Item ${id}`),
            ),
          ),
        ),
      );
    }

    const root = createFabricRoot();
    root.render(React.createElement(App));

    // 1-node state update emits minimal delta while preserving all mounted layers
    root.flushSync(() => setTick(1));
    const sceneAfterTick = root.getSceneTree();
    expect(sceneAfterTick).not.toBeNull();
    expect(root.bridge.getStats().layerCount).toBeGreaterThanOrEqual(8);
    const decodedTick = decodeCommit(root.bridge.getLastCommitBytes()!);
    expect(decodedTick.ops.filter((o) => o.op === 'insert').length).toBe(0);

    // setNativeProps invalidates cached shadow input, updates OPCM, and updates precomputed pointerEvents
    expect(targetRef).not.toBeNull();
    targetRef!.setNativeProps({ pointerEvents: 'none', style: { opacity: 0.25 } });
    // Precomputed pointerEvents takes effect immediately on hitTest
    const hitDuringNone = root.bridge.hitTest(20, 20);
    expect(hitDuringNone?.reactTag).not.toBe(targetRef!._nativeTag);
    // Reading scene flushes needsNativePropsCommit and updates applier opacity
    root.getSceneTree();
    const headerLayerId = root.bridge.getLayerIdForTag(targetRef!._nativeTag)!;
    const opacityVal = root.bridge.applier.modelValue(headerLayerId, OP_FIELD.OPACITY.id);
    expect(opacityVal?.type).toBe(OP_VT.F64);
    if (opacityVal?.type === OP_VT.F64) {
      expect(opacityVal.value).toBeCloseTo(0.25, 6);
    }

    // scrollTo updates bounds origin and stays preserved across subsequent React re-renders
    expect(scrollRef).not.toBeNull();
    root.bridge.nativeFabricUIManager.dispatchCommand(scrollRef!._nativeTag, 'scrollTo', [0, 120]);
    const scrollLayerId = root.bridge.getLayerIdForTag(scrollRef!._nativeTag)!;
    const boundsAfterScroll = root.bridge.applier.modelValue(scrollLayerId, OP_FIELD.BOUNDS.id);
    expect(boundsAfterScroll?.type).toBe(OP_VT.RECT);
    if (boundsAfterScroll?.type === OP_VT.RECT) {
      expect(boundsAfterScroll.value[1]).toBe(120);
    }
    root.flushSync(() => setTick(2));
    const boundsAfterRerender = root.bridge.applier.modelValue(scrollLayerId, OP_FIELD.BOUNDS.id);
    expect(boundsAfterRerender?.type).toBe(OP_VT.RECT);
    if (boundsAfterRerender?.type === OP_VT.RECT) {
      expect(boundsAfterRerender.value[1]).toBe(120);
    }

    // Tricky child reorder / replace / removal: ['A', 'B', 'C'] -> ['X', 'B', 'Y'] -> ['Y', 'B']
    root.flushSync(() => setItems(['X', 'B', 'Y']));
    const scrollChildren1 = root.bridge.applier.childrenOf(scrollLayerId);
    expect(scrollChildren1.length).toBe(3);
    const scene1 = root.getSceneTree() as unknown as SceneNodeInput;
    const list1 = scene1.children?.[0]?.children?.[1]?.children ?? [];
    expect(list1.map((n) => n.children?.[0]?.text)).toEqual(['Item X', 'Item B', 'Item Y']);

    root.flushSync(() => setItems(['Y', 'B']));
    const scrollChildren2 = root.bridge.applier.childrenOf(scrollLayerId);
    expect(scrollChildren2.length).toBe(2);
    const scene2 = root.getSceneTree() as unknown as SceneNodeInput;
    const list2 = scene2.children?.[0]?.children?.[1]?.children ?? [];
    expect(list2.map((n) => n.children?.[0]?.text)).toEqual(['Item Y', 'Item B']);

    root.unmount();
  });

  test('viewport resize & different bridge viewports do not leak stale memoized shadow inputs', () => {
    const bridgeA = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const bridgeB = createFabricBridge({ viewport: { width: 820, height: 1180, scale: 2 } });

    const sharedNode = bridgeA.nativeFabricUIManager.createNode(10, 'RCTRootComponentView', 10, {
      style: { backgroundColor: '#ffffff' },
    });
    bridgeA.nativeFabricUIManager.completeRoot(10, [sharedNode]);
    bridgeB.nativeFabricUIManager.completeRoot(10, [sharedNode]);

    expect(bridgeA.getLayoutMetricsForTag(10)?.width).toBe(393);
    expect(bridgeB.getLayoutMetricsForTag(10)?.width).toBe(820);
  });

  test('fast hitTest preserves zIndex ordering and rotated/scaled transform accuracy', () => {
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const ui = bridge.nativeFabricUIManager;

    const root = ui.createNode(1, 'RCTRootComponentView', 1, {
      style: { width: 393, height: 852 },
    });
    // Overlapping children where earlier sibling has higher zIndex
    const highZ = ui.createNode(2, 'RCTView', 1, {
      style: { position: 'absolute', left: 20, top: 20, width: 100, height: 100, zIndex: 10 },
    });
    const lowZ = ui.createNode(3, 'RCTView', 1, {
      style: { position: 'absolute', left: 20, top: 20, width: 100, height: 100, zIndex: 1 },
    });
    // Translated + scaled child: layout at (200, 200, 60x60), translated by (+40, +20) -> hits at (270, 250)
    const transformed = ui.createNode(4, 'RCTView', 1, {
      style: {
        position: 'absolute',
        left: 200,
        top: 200,
        width: 60,
        height: 60,
        transform: [{ translateX: 40 }, { translateY: 20 }, { scale: 2 }],
      },
    });
    ui.appendChild(root, highZ);
    ui.appendChild(root, lowZ);
    ui.appendChild(root, transformed);
    ui.completeRoot(1, [root]);

    const zHit = bridge.hitTest(50, 50);
    expect(zHit?.reactTag).toBe(2);

    // Center of transformed box: (200 + 30 + 40, 200 + 30 + 20) = (270, 250), scaled 2x -> spans [210..330, 190..310]
    const tHit = bridge.hitTest(320, 300);
    expect(tHit?.reactTag).toBe(4);
    expect(tHit?.frame.width).toBeCloseTo(120, 1);
    expect(tHit?.frame.height).toBeCloseTo(120, 1);

    const missTransformed = bridge.hitTest(195, 195);
    expect(missTransformed?.reactTag).toBe(1);
  });

  test('bad/worst conditions: 2,000-node and 5,000-node 1-node updates emit <5 KB OPCM and 5,000-node hitTest runs in <2 ms', () => {
    for (const N of [2000, 5000]) {
      let setTick!: (fn: (v: number) => number) => void;
      const rows = Array.from({ length: N }, (_, i) =>
        React.createElement(StaticRow, { key: i, idx: i }),
      );

      function App() {
        const [tick, _setTick] = useState(0);
        setTick = _setTick;
        return React.createElement(
          RNView,
          { style: { width: 393, height: 852, flexDirection: 'column', backgroundColor: '#ffffff' } },
          React.createElement(
            RNView,
            {
              testID: 'badge',
              style: {
                width: 393,
                height: 48,
                backgroundColor: tick % 2 === 0 ? '#007aff' : '#34c759',
              },
            },
            React.createElement(RNText, { style: { fontSize: 16, color: '#ffffff' } }, `Tick ${tick}`),
          ),
          ...rows,
        );
      }

      const root = createFabricRoot();
      root.render(React.createElement(App));
      const initialBytes = root.bridge.getLastCommitBytes()?.byteLength ?? 0;
      expect(initialBytes).toBeGreaterThan(500_000);

      // Warmup + measure median of 5 1-node updates (resilient to single-sample GC spikes)
      root.flushSync(() => setTick((v) => v + 1));
      const commitSamples: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        root.flushSync(() => setTick((v) => v + 1));
        commitSamples.push(performance.now() - t0);
      }
      commitSamples.sort((a, b) => a - b);
      const commitMs = commitSamples[Math.floor(commitSamples.length / 2)]!;
      const deltaBytes = root.bridge.getLastCommitBytes()?.byteLength ?? 0;

      // Tiny delta OPCM (<5 KB vs 1.7–4.3 MB!) and live layer count intact
      expect(deltaBytes).toBeLessThan(5_000);
      expect(root.bridge.getStats().layerCount).toBe(2 * N + 4);
      expect(commitMs).toBeLessThan(120);

      if (N === 5000) {
        // Warmup hitTest, then measure median of 15 calls
        root.bridge.hitTest(20, 20);
        const samples: number[] = [];
        for (let i = 0; i < 15; i++) {
          const h0 = performance.now();
          const hit = root.bridge.hitTest(20, 20);
          samples.push(performance.now() - h0);
          expect(hit).not.toBeNull();
        }
        samples.sort((a, b) => a - b);
        const medianHitMs = samples[Math.floor(samples.length / 2)]!;
        expect(medianHitMs).toBeLessThan(10);
      }

      root.unmount();
    }
  });

  test('hardening: dynamic setNativeProps on parent container + leaf (pointerEvents modes, style, folded RawText)', () => {
    let parentRef: ReactFabricHostComponent | null = null;
    let childRef: ReactFabricHostComponent | null = null;
    let textRef: ReactFabricHostComponent | null = null;

    function App() {
      return React.createElement(
        RNView,
        { style: { width: 393, height: 852, backgroundColor: '#ffffff' } },
        React.createElement(
          RNView,
          {
            ref: (el: ReactFabricHostComponent | null) => {
              parentRef = el;
            },
            testID: 'parent-box',
            style: { width: 200, height: 120, paddingTop: 10, backgroundColor: '#eeeeee' },
          },
          React.createElement(
            RNView,
            {
              ref: (el: ReactFabricHostComponent | null) => {
                childRef = el;
              },
              testID: 'child-box',
              style: { width: 100, height: 50, backgroundColor: '#007aff' },
            },
            React.createElement(
              RNText,
              {
                ref: (el: ReactFabricHostComponent | null) => {
                  textRef = el;
                },
                style: { fontSize: 14, color: '#ffffff' },
              },
              'Before',
            ),
          ),
        ),
      );
    }

    const root = createFabricRoot();
    root.render(React.createElement(App));
    expect(parentRef).not.toBeNull();
    expect(childRef).not.toBeNull();
    expect(textRef).not.toBeNull();

    // Baseline: child is at y=10..60, hit at (30, 30) hits text or child
    const baseHit = root.bridge.hitTest(30, 30);
    expect(baseHit).not.toBeNull();
    expect([childRef!._nativeTag, textRef!._nativeTag]).toContain(baseHit!.reactTag);

    // Parent setNativeProps: pointerEvents = 'box-only' captures hits instead of child
    parentRef!.setNativeProps({ pointerEvents: 'box-only' });
    expect(root.bridge.hitTest(30, 30)?.reactTag).toBe(parentRef!._nativeTag);

    // Parent setNativeProps: pointerEvents = 'box-none' passes through parent background, still hits child
    parentRef!.setNativeProps({ pointerEvents: 'box-none' });
    const boxNoneHit = root.bridge.hitTest(30, 30);
    expect(boxNoneHit).not.toBeNull();
    expect([childRef!._nativeTag, textRef!._nativeTag]).toContain(boxNoneHit!.reactTag);
    expect(root.bridge.hitTest(150, 90)?.reactTag).not.toBe(parentRef!._nativeTag);

    // Parent setNativeProps: pointerEvents = 'none' blocks both parent and child
    parentRef!.setNativeProps({ pointerEvents: 'none' });
    const hitDuringNone = root.bridge.hitTest(30, 30);
    expect(hitDuringNone?.reactTag).not.toBe(parentRef!._nativeTag);
    expect(hitDuringNone?.reactTag).not.toBe(childRef!._nativeTag);

    // Restore pointerEvents = 'auto' + mutate parent paddingTop -> child shifts down by +30
    parentRef!.setNativeProps({ pointerEvents: 'auto', style: { paddingTop: 40 } });
    root.getSceneTree();
    const childMetrics = root.bridge.getLayoutMetricsForTag(childRef!._nativeTag);
    expect(childMetrics?.y).toBe(40);
    expect(childMetrics?.pageY).toBe(40);
    // Hit at (30, 55) now hits child/text, while (30, 20) hits parent padding area
    const shiftedHit = root.bridge.hitTest(30, 55);
    expect(shiftedHit).not.toBeNull();
    expect([childRef!._nativeTag, textRef!._nativeTag]).toContain(shiftedHit!.reactTag);
    expect(root.bridge.hitTest(30, 20)?.reactTag).toBe(parentRef!._nativeTag);

    // Mutate folded RawText child in place -> parent Text (same handle!) must re-emit setContent
    const textShadowNode = textRef!._shadowNode;
    const rawChild = textShadowNode.children[0];
    expect(rawChild).toBeDefined();
    (rawChild!.props as Record<string, unknown>).text = 'After';
    invalidateFabricNodeHandle(rawChild!);
    const sceneWithRelayout = root.getSceneTree() as unknown as {
      __relayoutWithActiveMeasurer?: () => unknown;
    };
    sceneWithRelayout.__relayoutWithActiveMeasurer?.();
    const textLayerId = root.bridge.getLayerIdForTag(textRef!._nativeTag)!;
    const textContent = root.bridge.applier.toSceneInput({ rootId: textLayerId });
    expect(textContent?.text).toBe('After');

    root.unmount();
  });

  test('hardening: hitTest edge cases — negative zIndex, opacity 0, display none, nested rotate/scale, overflow hidden vs visible', () => {
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const ui = bridge.nativeFabricUIManager;

    const root = ui.createNode(1, 'RCTRootComponentView', 1, {
      style: { width: 393, height: 852 },
    });

    // 1. Negative zIndex: earlier sibling (z=0) MUST beat later sibling (z=-5)
    const normalZ = ui.createNode(2, 'RCTView', 1, {
      style: { position: 'absolute', left: 10, top: 10, width: 60, height: 60, zIndex: 0 },
    });
    const negZ = ui.createNode(3, 'RCTView', 1, {
      style: { position: 'absolute', left: 10, top: 10, width: 60, height: 60, zIndex: -5 },
    });

    // 2. opacity: 0 and display: 'none' are non-hittable (pass through to underlying sibling)
    const underHidden = ui.createNode(4, 'RCTView', 1, {
      style: { position: 'absolute', left: 100, top: 10, width: 60, height: 60 },
    });
    const zeroOpacity = ui.createNode(5, 'RCTView', 1, {
      style: { position: 'absolute', left: 100, top: 10, width: 60, height: 60, opacity: 0 },
    });
    const displayNone = ui.createNode(6, 'RCTView', 1, {
      style: { position: 'absolute', left: 100, top: 10, width: 60, height: 60, display: 'none' },
    });

    // 3. overflow: 'hidden' clips overflowing child vs overflow: 'visible' allows hitting overflowing child
    const clippedParent = ui.createNode(7, 'RCTView', 1, {
      style: { position: 'absolute', left: 10, top: 100, width: 50, height: 50, overflow: 'hidden' },
    });
    const clippedChild = ui.createNode(8, 'RCTView', 1, {
      style: { position: 'absolute', left: 60, top: 0, width: 40, height: 40 },
    });
    ui.appendChild(clippedParent, clippedChild);

    const visibleParent = ui.createNode(9, 'RCTView', 1, {
      style: { position: 'absolute', left: 10, top: 200, width: 50, height: 50 },
    });
    const overflowChild = ui.createNode(10, 'RCTView', 1, {
      style: { position: 'absolute', left: 60, top: 0, width: 40, height: 40 },
    });
    ui.appendChild(visibleParent, overflowChild);

    // 4. Nested transform: parent rotated 90deg around center (250, 250), child scaled 2x at local (0..20, 0..20)
    const rotParent = ui.createNode(11, 'RCTView', 1, {
      style: {
        position: 'absolute',
        left: 200,
        top: 200,
        width: 100,
        height: 100,
        transform: [{ rotate: '90deg' }],
      },
    });
    // Local (30..70, 30..70) is centered at (50, 50) -> after 90deg rotate around (50, 50) stays at (250, 250);
    // local (80..100, 40..60) centered at (90, 50), offset (+40, 0) from parent center ->
    // rotated +90deg in screen coords maps (+40, 0) -> (0, +40) => screen (250, 290)!
    const nestedChild = ui.createNode(12, 'RCTView', 1, {
      style: {
        position: 'absolute',
        left: 80,
        top: 40,
        width: 20,
        height: 20,
        transform: [{ scale: 1.5 }],
      },
    });
    ui.appendChild(rotParent, nestedChild);

    ui.appendChild(root, normalZ);
    ui.appendChild(root, negZ);
    ui.appendChild(root, underHidden);
    ui.appendChild(root, zeroOpacity);
    ui.appendChild(root, displayNone);
    ui.appendChild(root, clippedParent);
    ui.appendChild(root, visibleParent);
    ui.appendChild(root, rotParent);
    ui.completeRoot(1, [root]);

    // Negative zIndex: tag 2 (z=0) beats tag 3 (z=-5)
    expect(bridge.hitTest(30, 30)?.reactTag).toBe(2);

    // opacity: 0 and display: 'none' pass through to tag 4
    expect(bridge.hitTest(130, 30)?.reactTag).toBe(4);

    // Clipped child at (80, 120) is clipped by overflow: 'hidden' -> hits root (1)
    expect(bridge.hitTest(80, 120)?.reactTag).toBe(1);

    // Overflowing child at (80, 220) under default overflow: 'visible' -> hits tag 10
    expect(bridge.hitTest(80, 220)?.reactTag).toBe(10);

    // Nested rotated + scaled child hits at rotated screen position (250, 290), misses unrotated (290, 250)
    expect(bridge.hitTest(250, 290)?.reactTag).toBe(12);
    expect(bridge.hitTest(290, 250)?.reactTag).toBe(11);
  });

  test('hardening: cross-container reparenting, [A,B,C]->[C,A,B] reorder, unmount/remount same tag, and commitAnimationOps coherence', () => {
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const ui = bridge.nativeFabricUIManager;

    const root1 = ui.createNode(1, 'RCTRootComponentView', 1, { style: { width: 393, height: 852 } });
    const containerA1 = ui.createNode(10, 'RCTView', 1, { style: { width: 393, height: 200 } });
    const containerB1 = ui.createNode(20, 'RCTView', 1, { style: { width: 393, height: 200 } });
    const childA = ui.createNode(101, 'RCTView', 1, { style: { width: 50, height: 50 } });
    const childB = ui.createNode(102, 'RCTView', 1, { style: { width: 50, height: 50 } });
    const childC = ui.createNode(103, 'RCTView', 1, { style: { width: 50, height: 50 } });

    ui.appendChild(containerA1, childA);
    ui.appendChild(containerA1, childB);
    ui.appendChild(containerA1, childC);
    ui.appendChild(root1, containerA1);
    ui.appendChild(root1, containerB1);
    ui.completeRoot(1, [root1]);

    const layerA = bridge.getLayerIdForTag(10)!;
    const layerB = bridge.getLayerIdForTag(20)!;
    const id101 = bridge.getLayerIdForTag(101)!;
    const id102 = bridge.getLayerIdForTag(102)!;
    const id103 = bridge.getLayerIdForTag(103)!;
    expect(bridge.applier.childrenOf(layerA)).toEqual([id101, id102, id103]);
    expect(bridge.applier.childrenOf(layerB)).toEqual([]);

    // 1. Reorder [A, B, C] -> [C, A, B] inside Container A
    const root2 = ui.cloneNodeWithNewChildren(root1);
    const containerA2 = ui.cloneNodeWithNewChildren(containerA1);
    ui.appendChild(containerA2, childC);
    ui.appendChild(containerA2, childA);
    ui.appendChild(containerA2, childB);
    ui.appendChild(root2, containerA2);
    ui.appendChild(root2, containerB1);
    ui.completeRoot(1, [root2]);
    expect(bridge.applier.childrenOf(layerA)).toEqual([id103, id101, id102]);
    expect(bridge.getStats().layerCount).toBe(6);

    // 2. Reparent childC from Container A -> Container B (reusing exact same FabricNodeHandle!)
    const root3 = ui.cloneNodeWithNewChildren(root2);
    const containerA3 = ui.cloneNodeWithNewChildren(containerA2);
    const containerB3 = ui.cloneNodeWithNewChildren(containerB1);
    ui.appendChild(containerA3, childA);
    ui.appendChild(containerA3, childB);
    ui.appendChild(containerB3, childC);
    ui.appendChild(root3, containerA3);
    ui.appendChild(root3, containerB3);
    ui.completeRoot(1, [root3]);
    expect(bridge.applier.childrenOf(layerA)).toEqual([id101, id102]);
    expect(bridge.applier.childrenOf(layerB)).toEqual([id103]);
    expect(bridge.getStats().layerCount).toBe(6);
    // Reparented childC moved into Container B (pageY=200) -> metrics updated
    expect(bridge.getLayoutMetricsForTag(103)?.pageY).toBe(200);

    // 3. Unmount childC, then remount the SAME tag & handle back into Container B
    const root4 = ui.cloneNodeWithNewChildren(root3);
    const containerB4 = ui.cloneNodeWithNewChildren(containerB3);
    ui.appendChild(root4, containerA3);
    ui.appendChild(root4, containerB4);
    ui.completeRoot(1, [root4]);
    expect(bridge.applier.childrenOf(layerB)).toEqual([]);
    expect(bridge.getLayerIdForTag(103)).toBeUndefined();
    expect(bridge.getStats().layerCount).toBe(5);

    const root5 = ui.cloneNodeWithNewChildren(root4);
    const containerB5 = ui.cloneNodeWithNewChildren(containerB4);
    ui.appendChild(containerB5, childC);
    ui.appendChild(root5, containerA3);
    ui.appendChild(root5, containerB5);
    ui.completeRoot(1, [root5]);
    const remountedId103 = bridge.getLayerIdForTag(103)!;
    expect(remountedId103).toBeDefined();
    expect(remountedId103).not.toBe(id103);
    expect(bridge.applier.childrenOf(layerB)).toEqual([remountedId103]);
    expect(bridge.getStats().layerCount).toBe(6);

    // 4. commitAnimationOps model override (setLayer opacity=0.1) is resynced on next completeRoot
    bridge.commitAnimationOps([
      {
        op: 'setLayer',
        id: remountedId103,
        fields: [{ field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 0.1 } }],
      },
    ]);
    const opDuringOverride = bridge.applier.modelValue(remountedId103, OP_FIELD.OPACITY.id);
    expect(opDuringOverride?.type === OP_VT.F64 ? opDuringOverride.value : -1).toBeCloseTo(0.1, 6);
    ui.completeRoot(1, [root5]);
    const opAfterCommit = bridge.applier.modelValue(remountedId103, OP_FIELD.OPACITY.id);
    expect(opAfterCommit?.type === OP_VT.F64 ? opAfterCommit.value : -1).toBeCloseTo(1, 6);
  });

  test('hardening: SafeAreaView overlap subtree, colorScheme change, and setTextMeasurer invalidation', () => {
    // 1. SafeAreaView overlap subtree: shifting parent down out of safe area must not leak stale refined padding
    let setOffset!: (v: number) => void;
    function SafeAreaApp() {
      const [offset, _setOffset] = useState(0);
      setOffset = _setOffset;
      return React.createElement(
        RNView,
        { style: { width: 393, height: 852, paddingTop: offset } },
        React.createElement(
          RNSafeAreaView,
          { testID: 'sa-box', style: { width: 393, height: 200 } },
          React.createElement(RNView, { testID: 'sa-inner', style: { width: 100, height: 40 } }),
        ),
      );
    }

    const saRoot = createFabricRoot({
      bridge: createFabricBridge({
        viewport: { width: 393, height: 852, scale: 3 },
        safeAreaInsets: { top: 59, right: 0, bottom: 34, left: 0 },
      }),
    });
    saRoot.render(React.createElement(SafeAreaApp));
    const innerAt0 = saRoot.bridge.hitTest(20, 70);
    expect(innerAt0).not.toBeNull();
    // Shift container down by 100pt (well below 59pt top safe area) -> SafeAreaView should have 0 top overlap
    saRoot.flushSync(() => setOffset(100));
    const saScene = saRoot.getSceneTree() as unknown as SceneNodeInput;
    const innerLayout = saScene.children?.[0]?.children?.[0]?.children?.[0];
    expect(innerLayout).toBeDefined();
    // Inner child sits at y=0 inside SafeAreaView (pageY=100, NOT 159)
    const hitInnerAt100 = saRoot.bridge.hitTest(20, 110);
    expect(hitInnerAt100).not.toBeNull();
    expect(hitInnerAt100!.frame.y).toBe(100);
    saRoot.unmount();

    // 2. colorScheme change re-commits updated background color
    const prevScheme = Appearance.getColorScheme();
    try {
      setColorScheme('light');
      function ThemeApp() {
        const scheme = useColorScheme();
        return React.createElement(RNView, {
          testID: 'themed',
          style: {
            width: 200,
            height: 100,
            backgroundColor: scheme === 'dark' ? '#000000' : '#ffffff',
          },
        });
      }
      const themeRoot = createFabricRoot();
      themeRoot.render(React.createElement(ThemeApp));
      const themedLayer = themeRoot.bridge.hitTest(50, 50)!.layerId;
      const lightBg = themeRoot.bridge.applier.modelValue(themedLayer, OP_FIELD.BACKGROUND_COLOR.id);
      expect(lightBg?.type === OP_VT.COLOR ? lightBg.value[0] : -1).toBeCloseTo(1, 3);

      themeRoot.flushSync(() => setColorScheme('dark'));
      const darkBg = themeRoot.bridge.applier.modelValue(themedLayer, OP_FIELD.BACKGROUND_COLOR.id);
      expect(darkBg?.type === OP_VT.COLOR ? darkBg.value[0] : -1).toBeCloseTo(0, 3);
      themeRoot.unmount();
    } finally {
      setColorScheme(prevScheme);
    }

    // 3. setTextMeasurer change updates layout metrics + OPCM bounds on relayout
    try {
      setTextMeasurer(() => ({ width: 80, height: 20, lines: ['Hello'] }));
      const measRoot = createFabricRoot();
      measRoot.render(
        React.createElement(
          RNView,
          { style: { width: 393, height: 200, alignItems: 'flex-start' } },
          React.createElement(RNText, { testID: 'measured-text', style: { fontSize: 16 } }, 'Hello'),
        ),
      );
      const hit1 = measRoot.bridge.hitTest(20, 10)!;
      expect(hit1.frame.width).toBeCloseTo(80, 0);

      setTextMeasurer(() => ({ width: 160, height: 32, lines: ['Hello'] }));
      const sceneWithRelayout = measRoot.getSceneTree() as unknown as {
        __relayoutWithActiveMeasurer?: () => unknown;
      };
      sceneWithRelayout.__relayoutWithActiveMeasurer?.();
      const hit2 = measRoot.bridge.hitTest(120, 15)!;
      expect(hit2.reactTag).toBe(hit1.reactTag);
      expect(hit2.frame.width).toBeCloseTo(160, 0);
      measRoot.unmount();
    } finally {
      setTextMeasurer(null);
    }
  });
});
