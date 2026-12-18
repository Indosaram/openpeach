import { describe, expect, test } from 'bun:test';
import React, { useState } from 'react';
import {
  createFabricBridge,
  type FabricHitTestResult,
} from '../src/fabric-bridge.ts';
import { renderFabricRoot } from '../src/fabric-renderer.ts';
import { Pressable, ScrollView, Text, TextInput, View } from '../src/index.ts';
import {
  OP_ANIM,
  OP_CALCULATION,
  OP_COMPONENT,
  OP_FIELD,
  OP_FILL_MODE,
  OP_VT,
} from '../../core/src/scene-commit-format.ts';

type AnyComp = React.ComponentType<Record<string, unknown>>;
const RNView = View as unknown as AnyComp;
const RNText = Text as unknown as AnyComp;
const RNPressable = Pressable as unknown as AnyComp;
const RNScrollView = ScrollView as unknown as AnyComp;
const RNTextInput = TextInput as unknown as AnyComp;

describe('Fabric Event-Emitter Hit-Test Back-Channel', () => {
  test('happy path: tap nested Pressable, type into TextInput, and scroll ScrollView with exact coordinates & offsets', () => {
    const pressEvents: Array<{ pageX: number; pageY: number; locationX: number; locationY: number }> = [];
    const touchLog: Array<{ phase: string; pageX: number; pageY: number }> = [];
    const textChanges: string[] = [];
    const scrollOffsets: Array<{ x: number; y: number }> = [];

    function InteractiveScreen() {
      const [query, setQuery] = useState('');
      const [pressCount, setPressCount] = useState(0);
      const [scrollY, setScrollY] = useState(0);

      return React.createElement(
        RNView,
        { style: { width: 393, height: 852, backgroundColor: '#ffffff' } },
        // Top TextInput: frame (16, 20, 361, 44)
        React.createElement(RNTextInput, {
          testID: 'search-input',
          value: query,
          placeholder: 'Search...',
          onChangeText: (next: string) => {
            textChanges.push(next);
            setQuery(next);
          },
          style: { left: 16, top: 20, width: 361, height: 44, position: 'absolute' },
        }),
        // Nested Pressable inside container: container (16, 80, 361, 80), Pressable at (26, 92, 200, 48)
        React.createElement(
          RNView,
          { style: { left: 16, top: 80, width: 361, height: 80, position: 'absolute' } },
          React.createElement(
            RNPressable,
            {
              testID: 'nested-cta',
              onTouchStart: (e: { nativeEvent?: { pageX: number; pageY: number } }) => {
                touchLog.push({
                  phase: 'start',
                  pageX: e?.nativeEvent?.pageX ?? -1,
                  pageY: e?.nativeEvent?.pageY ?? -1,
                });
              },
              onTouchMove: (e: { nativeEvent?: { pageX: number; pageY: number } }) => {
                touchLog.push({
                  phase: 'move',
                  pageX: e?.nativeEvent?.pageX ?? -1,
                  pageY: e?.nativeEvent?.pageY ?? -1,
                });
              },
              onTouchEnd: (e: { nativeEvent?: { pageX: number; pageY: number } }) => {
                touchLog.push({
                  phase: 'end',
                  pageX: e?.nativeEvent?.pageX ?? -1,
                  pageY: e?.nativeEvent?.pageY ?? -1,
                });
              },
              onPress: (e: {
                nativeEvent?: { pageX: number; pageY: number; locationX: number; locationY: number };
              }) => {
                pressEvents.push({
                  pageX: e?.nativeEvent?.pageX ?? -1,
                  pageY: e?.nativeEvent?.pageY ?? -1,
                  locationX: e?.nativeEvent?.locationX ?? -1,
                  locationY: e?.nativeEvent?.locationY ?? -1,
                });
                setPressCount((c) => c + 1);
              },
              style: { left: 10, top: 12, width: 200, height: 48, position: 'absolute' },
            },
            React.createElement(
              RNText,
              { style: { width: 160, height: 24 } },
              `Submit (${pressCount}) [${query}] @${scrollY}`,
            ),
          ),
        ),
        // ScrollView: frame (16, 180, 361, 300)
        React.createElement(
          RNScrollView,
          {
            testID: 'feed-scroll',
            onScroll: (e: { nativeEvent?: { contentOffset?: { x: number; y: number } } }) => {
              const offset = e?.nativeEvent?.contentOffset ?? { x: -1, y: -1 };
              scrollOffsets.push(offset);
              setScrollY(offset.y);
            },
            style: { left: 16, top: 180, width: 361, height: 300, position: 'absolute' },
          },
          React.createElement(RNView, { style: { width: 361, height: 600 } }),
        ),
      );
    }

    const root = renderFabricRoot(React.createElement(InteractiveScreen), {
      window: { width: 393, height: 852, scale: 3 },
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    });

    try {
      // 1. Tap nested Pressable (via its inner Text child at pageX=60, pageY=104 -> bubbles to Pressable)
      const tapRes = root.bridge.dispatchTapAt(60, 104);
      expect(tapRes).not.toBeNull();
      expect(tapRes!.dispatched).toBe(true);
      expect(tapRes!.dispatchedEvents).toEqual(['topTouchStart', 'topTouchEnd', 'topPress']);
      expect(pressEvents.length).toBe(1);
      expect(pressEvents[0]!.pageX).toBe(60);
      expect(pressEvents[0]!.pageY).toBe(104);

      // 2. Explicit touch move on Pressable
      const moveRes = root.bridge.dispatchTouchAt('move', 72, 108);
      expect(moveRes).not.toBeNull();
      expect(moveRes!.eventType).toBe('topTouchMove');
      expect(touchLog).toEqual([
        { phase: 'start', pageX: 60, pageY: 104 },
        { phase: 'end', pageX: 60, pageY: 104 },
        { phase: 'move', pageX: 72, pageY: 108 },
      ]);

      // 3. Type into TextInput via hit-test at (100, 40)
      const typeRes = root.bridge.dispatchTextInputAt(100, 40, 'openpeach fabric');
      expect(typeRes).not.toBeNull();
      expect(typeRes!.dispatched).toBe(true);
      expect(typeRes!.eventType).toBe('topChangeText');
      expect(textChanges).toEqual(['openpeach fabric']);

      // 4. Scroll ScrollView via hit-test at (120, 260)
      const scrollRes = root.bridge.dispatchScrollAt(120, 260, { x: 0, y: 145 });
      expect(scrollRes).not.toBeNull();
      expect(scrollRes!.dispatched).toBe(true);
      expect(scrollRes!.eventType).toBe('topScroll');
      expect(scrollOffsets).toEqual([{ x: 0, y: 145 }]);

      // Verify ScrollView CALayer bounds origin updated to y=145
      const scrollLayerId = root.bridge.getLayerIdForTag(scrollRes!.targetTag)!;
      expect(root.bridge.applier.modelValue(scrollLayerId, OP_FIELD.BOUNDS.id)).toEqual({
        type: OP_VT.RECT,
        value: [0, 145, 361, 300],
      });
    } finally {
      root.unmount();
    }
  });

  test('pointerEvents="none", "box-none", and "box-only" pass-through & capture semantics', () => {
    const clicked: string[] = [];

    function PointerEventsScreen() {
      return React.createElement(
        RNView,
        { style: { width: 393, height: 852 } },
        // Underlying sibling Pressable at (20, 20, 200, 60)
        React.createElement(RNPressable, {
          testID: 'underneath-pressable',
          onPress: () => clicked.push('underneath'),
          style: { left: 20, top: 20, width: 200, height: 60, position: 'absolute' },
        }),
        // Covering overlay with pointerEvents="none" directly over (20, 20, 200, 60)
        React.createElement(
          RNView,
          {
            testID: 'none-overlay',
            pointerEvents: 'none',
            style: { left: 20, top: 20, width: 200, height: 60, position: 'absolute' },
          },
          React.createElement(RNPressable, {
            testID: 'ignored-child',
            onPress: () => clicked.push('ignored-child'),
            style: { left: 0, top: 0, width: 200, height: 60, position: 'absolute' },
          }),
        ),

        // Underlying sibling Pressable at (20, 120, 200, 60)
        React.createElement(RNPressable, {
          testID: 'under-box-none',
          onPress: () => clicked.push('under-box-none'),
          style: { left: 20, top: 120, width: 200, height: 60, position: 'absolute' },
        }),
        // Overlay with pointerEvents="box-none": self passes through, child at (120..200) captures
        React.createElement(
          RNView,
          {
            testID: 'box-none-overlay',
            pointerEvents: 'box-none',
            style: { left: 20, top: 120, width: 200, height: 60, position: 'absolute' },
          },
          React.createElement(RNPressable, {
            testID: 'box-none-child',
            onPress: () => clicked.push('box-none-child'),
            style: { left: 100, top: 0, width: 100, height: 60, position: 'absolute' },
          }),
        ),

        // Container with pointerEvents="box-only" at (20, 220, 200, 60): self captures, child is blocked
        React.createElement(
          RNPressable,
          {
            testID: 'box-only-parent',
            pointerEvents: 'box-only',
            onPress: () => clicked.push('box-only-parent'),
            style: { left: 20, top: 220, width: 200, height: 60, position: 'absolute' },
          },
          React.createElement(RNPressable, {
            testID: 'box-only-child',
            onPress: () => clicked.push('box-only-child'),
            style: { left: 0, top: 0, width: 200, height: 60, position: 'absolute' },
          }),
        ),
      );
    }

    const root = renderFabricRoot(React.createElement(PointerEventsScreen), {
      window: { width: 393, height: 852, scale: 3 },
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    });

    try {
      // 1. Tap over pointerEvents="none" overlay -> passes cleanly to underlying Pressable
      const resNone = root.bridge.dispatchTapAt(80, 50);
      expect(resNone).not.toBeNull();
      expect(clicked).toEqual(['underneath']);

      // 2. Tap empty region of pointerEvents="box-none" overlay (x=60) -> passes to underlying Pressable
      root.bridge.dispatchTapAt(60, 150);
      expect(clicked).toEqual(['underneath', 'under-box-none']);

      // 3. Tap child region of pointerEvents="box-none" overlay (x=160) -> hits child Pressable
      root.bridge.dispatchTapAt(160, 150);
      expect(clicked).toEqual(['underneath', 'under-box-none', 'box-none-child']);

      // 4. Tap inside pointerEvents="box-only" parent -> parent captures, child does not fire
      root.bridge.dispatchTapAt(100, 250);
      expect(clicked).toEqual([
        'underneath',
        'under-box-none',
        'box-none-child',
        'box-only-parent',
      ]);
    } finally {
      root.unmount();
    }
  });

  test('mid-flight CALayer.presentation() animation & static transform hit-testing', () => {
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const ui = bridge.nativeFabricUIManager;

    const dispatched: Array<{ target: unknown; type: string; payload: unknown }> = [];
    ui.registerEventHandler((target, type, payload) => {
      dispatched.push({ target, type, payload });
    });

    const rootNode = ui.createNode(1, 'RCTRootComponentView', 1, {
      style: { width: 393, height: 852 },
    });

    // Animated button: model rect (20, 40, 100, 40) -> center (70, 60)
    const animatedBtn = ui.createNode(
      10,
      'View',
      1,
      {
        style: { left: 20, top: 40, width: 100, height: 40, position: 'absolute' },
      },
      { kind: 'instanceHandle', id: 'animated-btn' },
    );

    // Statically translated button: model rect (20, 160, 100, 40) + translateX(150) => visual (170..270, 160..200)
    const transformedBtn = ui.createNode(
      12,
      'View',
      1,
      {
        style: {
          left: 20,
          top: 160,
          width: 100,
          height: 40,
          position: 'absolute',
          transform: [{ translateX: 150 }],
        },
      },
      { kind: 'instanceHandle', id: 'transformed-btn' },
    );

    ui.appendChild(rootNode, animatedBtn);
    ui.appendChild(rootNode, transformedBtn);
    ui.completeRoot(1, [rootNode]);

    const animatedLayerId = bridge.getLayerIdForTag(10)!;
    expect(animatedLayerId).toBeGreaterThan(0);

    // Attach a linear CAAnimation sliding `animatedBtn` along X by +200pt from t=0s to t=1s.
    // At t=0.5s mid-flight, presentation() translateX = +100pt -> visual frame is (120..220, 40..80).
    bridge.commitAnimationOps([
      {
        op: 'addAnimation',
        id: animatedLayerId,
        key: 'slide-x',
        kind: OP_ANIM.BASIC,
        field: OP_FIELD.TRANSFORM.id,
        component: OP_COMPONENT.TRANSLATION_X,
        calculationMode: OP_CALCULATION.LINEAR,
        beginTime: 0,
        duration: 1.0,
        speed: 1,
        timeOffset: 0,
        repeatCount: 1,
        repeatDuration: 0,
        fillMode: OP_FILL_MODE.BOTH,
        flags: 0,
        timing: [0, 0, 1, 1], // linear
        spring: [1, 100, 10, 0],
        from: { type: OP_VT.F64, value: 0 },
        to: { type: OP_VT.F64, value: 200 },
      },
    ]);

    // Mid-flight at t = 0.5s:
    // 1. Stale model bounds center (70, 60) must MISS the animated button (hits root instead).
    const hitStale = bridge.hitTest(70, 60, { time: 0.5 });
    expect(hitStale?.reactTag).toBe(1);

    // 2. Live presentation() bounds center (170, 60) must HIT `animatedBtn` (tag 10)!
    const hitMidFlight: FabricHitTestResult | null = bridge.hitTest(170, 60, { time: 0.5 });
    expect(hitMidFlight).not.toBeNull();
    expect(hitMidFlight!.reactTag).toBe(10);
    expect(hitMidFlight!.instanceHandle).toEqual({ kind: 'instanceHandle', id: 'animated-btn' });
    expect(hitMidFlight!.frame).toEqual({ x: 120, y: 40, width: 100, height: 40 });
    expect(hitMidFlight!.locationX).toBe(50);
    expect(hitMidFlight!.locationY).toBe(20);

    // Dispatch tap at mid-flight presentation() coordinates -> dispatches to animatedBtn's instanceHandle
    const tapMid = bridge.dispatchTapAt(170, 60, { time: 0.5 });
    expect(tapMid?.targetTag).toBe(10);
    expect(tapMid?.instanceHandle).toEqual({ kind: 'instanceHandle', id: 'animated-btn' });
    expect(dispatched.map((d) => d.type)).toEqual(['topTouchStart', 'topTouchEnd', 'topPress']);
    expect(dispatched[2]!.target).toEqual({ kind: 'instanceHandle', id: 'animated-btn' });

    // 3. Statically translated button: stale model rect (70, 180) misses; translated rect (220, 180) hits tag 12
    expect(bridge.hitTest(70, 180)?.reactTag).toBe(1);
    const hitTransformed = bridge.hitTest(220, 180);
    expect(hitTransformed?.reactTag).toBe(12);
    expect(hitTransformed?.instanceHandle).toEqual({ kind: 'instanceHandle', id: 'transformed-btn' });
    expect(hitTransformed?.frame).toEqual({ x: 170, y: 160, width: 100, height: 40 });
  });
});
