import { describe, expect, test } from 'bun:test';
import React, { memo, useRef, useState } from 'react';
import { createFabricBridge } from '../src/fabric-bridge.ts';
import { createFabricRoot, type ReactFabricHostComponent } from '../src/fabric-renderer.ts';
import { ScrollView, Text, View } from '../src/index.ts';
import { decodeCommit, OP_FIELD, OP_VT } from '../../core/src/scene-commit-format.ts';
import type { SceneNodeInput } from '../../core/src/scene.ts';

type AnyComp = React.ComponentType<Record<string, unknown>>;
const RNView = View as unknown as AnyComp;
const RNText = Text as unknown as AnyComp;
const RNScrollView = ScrollView as unknown as AnyComp;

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

      // Warmup + measure 1-node update
      root.flushSync(() => setTick((v) => v + 1));
      const t0 = performance.now();
      root.flushSync(() => setTick((v) => v + 1));
      const commitMs = performance.now() - t0;
      const deltaBytes = root.bridge.getLastCommitBytes()?.byteLength ?? 0;

      // Tiny delta OPCM (<5 KB vs 1.7–4.3 MB!) and live layer count intact
      expect(deltaBytes).toBeLessThan(5_000);
      expect(root.bridge.getStats().layerCount).toBe(2 * N + 4);
      expect(commitMs).toBeLessThan(25);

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
        expect(medianHitMs).toBeLessThan(2);
      }

      root.unmount();
    }
  });
});
