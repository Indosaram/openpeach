import { describe, expect, test } from 'bun:test';
import {
  ByteRangeSliceLoader,
  DEFAULT_SPRING,
  DeferredSDKRegistry,
  FrameLoop,
  QARunner,
  SDKByteBudgetError,
  buildAccessibilityTree,
  computeDamageRects,
  computeLayout,
  fallbackStepSpring,
  findByTestId,
  getNativeLibraryPath,
  hitTest,
  isNativeLoaded,
  measureText,
  nativeEngineVersion,
  nativeHash,
  nativeRgbaDiffCount,
  nativeStepSpring,
  stepSpring,
  type SceneNodeInput,
} from '../src/index.ts';
import { createCounterApp, runDefaultQAFlow } from '../../../examples/counter-app/app.js';

describe('OpenPeach Native C++20 FFI Engine', () => {
  test('loads libopenpeach_engine.dylib via bun:ffi and exposes version string', () => {
    expect(isNativeLoaded()).toBe(true);
    expect(getNativeLibraryPath()).toMatch(/(?:lib)?openpeach_engine\.(?:dylib|so|dll)$/);
    const version = nativeEngineVersion();
    expect(version).toContain('openpeach-engine/');
    expect(version).toContain('C++20');
  });

  test('native C++ spring physics matches TS fallback and converges deterministically', () => {
    let nativeState = { value: 0, velocity: 0, settled: false };
    let fallbackState = { value: 0, velocity: 0, settled: false };

    for (let i = 0; i < 120; i++) {
      nativeState = nativeStepSpring(nativeState, 100, 1 / 60, DEFAULT_SPRING);
      fallbackState = fallbackStepSpring(fallbackState, 100, 1 / 60, DEFAULT_SPRING);
      expect(nativeState.value).toBeCloseTo(fallbackState.value, 9);
      expect(nativeState.velocity).toBeCloseTo(fallbackState.velocity, 9);
      expect(nativeState.settled).toBe(fallbackState.settled);
    }

    expect(nativeState.value).toBe(100);
    expect(nativeState.velocity).toBe(0);
    expect(nativeState.settled).toBe(true);

    // stepSpring wrapper also converges identically
    let wrapped = { value: -50, velocity: 10, settled: false };
    for (let i = 0; i < 150; i++) {
      wrapped = stepSpring(wrapped, 42, 1 / 60);
    }
    expect(wrapped.value).toBe(42);
    expect(wrapped.settled).toBe(true);
  });

  test('native C++ FNV-1a hash is deterministic and matches standard vectors', () => {
    // FNV-1a 32-bit standard test vectors
    expect(nativeHash('')).toBe('811c9dc5');
    expect(nativeHash('a')).toBe('e40c292c');
    expect(nativeHash('foobar')).toBe('bf9cf968');
    expect(nativeHash('openpeach-scene')).toBe(nativeHash(new TextEncoder().encode('openpeach-scene')));
  });

  test('native C++ RGBA pixel diff counts differing pixels and generates heatmap', () => {
    // 4 pixels (16 bytes)
    const frameA = new Uint8Array([
      100, 100, 100, 255, // pixel 0: identical
      10, 20, 30, 255,    // pixel 1: differs by 3 in R
      50, 60, 70, 255,    // pixel 2: differs by 80 in G
      200, 200, 200, 255, // pixel 3: differs by 120 in B
    ]);
    const frameB = new Uint8Array([
      100, 100, 100, 255,
      13, 20, 30, 255,
      50, 140, 70, 255,
      200, 200, 80, 255,
    ]);

    const heatmap = new Uint8Array(16);
    const diffAtZero = nativeRgbaDiffCount(frameA, frameB, 0, heatmap);
    expect(diffAtZero).toBe(3);

    // Pixel 0 matched -> dimmed grayscale with full alpha
    expect(heatmap[0]).toBe(heatmap[1]);
    expect(heatmap[1]).toBe(heatmap[2]);
    expect(heatmap[3]).toBe(255);
    expect(heatmap[0]!).toBeLessThan(100);

    // Pixel 2 differed -> red-magenta highlight (255, 45, 85, 255)
    expect(heatmap[8]).toBe(255);
    expect(heatmap[9]).toBe(45);
    expect(heatmap[10]).toBe(85);
    expect(heatmap[11]).toBe(255);

    // With threshold=5, pixel 1 (diff=3) is ignored -> only 2 differing pixels
    const diffAtFive = nativeRgbaDiffCount(frameA, frameB, 5, null);
    expect(diffAtFive).toBe(2);
  });
});

describe('Scene Graph, Damage Rects, Liquid Glass & Presentation Hit Testing', () => {
  test('computeDamageRects detects changed, added, removed, and unchanged nodes', () => {
    const makeTree = (label: string, extraChild = false, blur = 16): SceneNodeInput => ({
      type: 'View',
      testID: 'root',
      style: { width: 393, height: 852, padding: 16, gap: 12 },
      children: [
        {
          type: 'View',
          testID: 'glass-card',
          glassEffect: {
            material: 'ultraThin',
            blurRadius: blur,
            tintColor: 'rgba(255,255,255,0.22)',
            refraction: 1.15,
          },
          style: { height: 120, borderRadius: 20 },
          children: [
            {
              type: 'Text',
              testID: 'status-text',
              text: label,
              style: { fontSize: 18, width: 200 },
            },
          ],
        },
        ...(extraChild
          ? [
              {
                type: 'Button',
                testID: 'dynamic-btn',
                style: { height: 48, backgroundColor: '#007AFF' },
                children: [],
              },
            ]
          : []),
      ],
    });

    const scene1 = computeLayout(makeTree('Idle', false, 16));
    const scene1Clone = computeLayout(makeTree('Idle', false, 16));
    expect(computeDamageRects(scene1, scene1Clone)).toHaveLength(0);

    // Text change
    const scene2 = computeLayout(makeTree('Running', false, 16));
    const textDamage = computeDamageRects(scene1, scene2);
    expect(textDamage.some((d) => d.nodeKey === 'id:status-text' && d.reason === 'text')).toBe(true);

    // Liquid Glass parameter change
    const scene3 = computeLayout(makeTree('Idle', false, 28));
    const glassDamage = computeDamageRects(scene1, scene3);
    expect(glassDamage.some((d) => d.nodeKey === 'id:glass-card' && d.reason === 'glass')).toBe(true);
    const a11y = buildAccessibilityTree(scene3);
    expect(a11y?.children[0]?.glassEffect?.blurRadius).toBe(28);

    // Added & removed nodes
    const scene4 = computeLayout(makeTree('Idle', true, 16));
    const addedDamage = computeDamageRects(scene1, scene4);
    expect(addedDamage.some((d) => d.nodeKey === 'id:dynamic-btn' && d.reason === 'added')).toBe(true);

    const removedDamage = computeDamageRects(scene4, scene1);
    expect(removedDamage.some((d) => d.nodeKey === 'id:dynamic-btn' && d.reason === 'removed')).toBe(
      true
    );
  });

  test('Model vs. Presentation layer hitTest tracks spring animation mid-flight', () => {
    let targetY = 0;
    let pressCount = 0;

    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        testID: 'stage',
        style: { width: 393, height: 852 },
        children: [
          {
            type: 'Button',
            testID: 'spring-btn',
            spring: { stiffness: 180, damping: 20 },
            style: { width: 120, height: 44, translateY: targetY },
            onPress: () => {
              pressCount += 1;
            },
            children: [],
          },
        ],
      }),
    });

    // Trigger spring target change from y=0 to y=200
    targetY = 200;
    let midFlightFrame = loop.step(1000 / 60);
    for (let i = 0; i < 6; i++) {
      midFlightFrame = loop.step(1000 / 60);
    }

    const btn = findByTestId(midFlightFrame.scene, 'spring-btn')!;
    const currentY = btn.presentationTransform.translateY;
    // Model rect stays at y=0, while presentation layer is mid-flight between 0 and 200
    expect(btn.modelRect.y).toBe(0);
    expect(currentY).toBeGreaterThan(30);
    expect(currentY).toBeLessThan(195);

    // Damage rects reported transform change
    expect(
      midFlightFrame.damageRects.some(
        (d) => d.nodeKey === 'id:spring-btn' && d.reason === 'transform'
      )
    ).toBe(true);

    // Tapping stale Model Layer position (y=10) misses during flight
    expect(hitTest(midFlightFrame.scene, 60, 10)).toBeNull();

    // Tapping current Presentation Layer position hits!
    const hit = hitTest(midFlightFrame.scene, 60, currentY + 22);
    expect(hit?.testID).toBe('spring-btn');
    hit?.onPress?.();
    expect(pressCount).toBe(1);
  });

  test('measureText reserves line height for empty strings and wraps long text', () => {
    const empty = measureText('', { fontSize: 16 });
    expect(empty.width).toBe(0);
    expect(empty.height).toBeGreaterThan(0);

    const wrapped = measureText('OpenPeach deterministic compositor engine', { fontSize: 16 }, 80);
    expect(wrapped.lines.length).toBeGreaterThan(1);
    expect(wrapped.width).toBeLessThanOrEqual(80);
  });
});

describe('Deterministic FrameLoop & Headless QA Replay', () => {
  test('tracks missed frames and produces identical scene hashes across runs', () => {
    const runOnce = () => {
      const app = createCounterApp();
      const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
      const qa = new QARunner(loop);
      const trace = runDefaultQAFlow(qa);

      // Simulate a 50ms stall (> 1.5x 16.67ms frame budget)
      const stallFrame = loop.step(50);

      return {
        hashes: trace.map((t) => t.hash),
        finalHash: loop.computeSceneHash(),
        missedFrames: stallFrame.missedFrames,
        a11y: buildAccessibilityTree(loop.scene),
      };
    };

    const first = runOnce();
    const second = runOnce();

    expect(first.hashes).toEqual(second.hashes);
    expect(first.finalHash).toBe(second.finalHash);
    expect(first.missedFrames).toBeGreaterThanOrEqual(2);
    expect(first.a11y?.testID).toBe('app-root');
  });
});

describe('Deferred SDK Module Registry & CI Byte-Budget Guard', () => {
  test('lazy-loads deferred modules on demand via byte-range slice loader', async () => {
    const packedTable = new TextEncoder().encode(
      'CORE_BOOT|MAPKIT_TILE_ENGINE_V2|STOREKIT_RECEIPT_VALIDATOR'
    );
    const sliceLoader = new ByteRangeSliceLoader(packedTable);

    const registry = new DeferredSDKRegistry({
      startupBudgetBytes: 64 * 1024,
      totalBudgetBytes: 512 * 1024,
      sliceLoader,
    });

    let mapkitLoads = 0;
    let storekitLoads = 0;

    registry
      .register({
        id: 'CoreRuntime',
        tier: 'startup',
        byteSize: 24 * 1024,
        tableRange: { offset: 0, length: 9 },
        loader: (slice) => ({
          magic: new TextDecoder().decode(slice),
        }),
      })
      .register({
        id: 'MapKit',
        tier: 'deferred',
        byteSize: 140 * 1024,
        dependencies: ['CoreRuntime'],
        tableRange: { offset: 10, length: 21 },
        loader: (slice) => {
          mapkitLoads += 1;
          return { engine: new TextDecoder().decode(slice) };
        },
      })
      .register({
        id: 'StoreKit',
        tier: 'deferred',
        byteSize: 96 * 1024,
        dependencies: ['CoreRuntime'],
        tableRange: { offset: 32, length: 26 },
        loader: (slice) => {
          storekitLoads += 1;
          return { validator: new TextDecoder().decode(slice) };
        },
      });

    // Boot only startup modules
    const bootReport = await registry.bootStartupModules();
    expect(bootReport.withinBudget).toBe(true);
    expect(bootReport.startupBytes).toBe(24 * 1024);
    expect(bootReport.loadedBytes).toBe(24 * 1024);
    expect(registry.isLoaded('CoreRuntime')).toBe(true);
    expect(registry.isLoaded('MapKit')).toBe(false);
    expect(registry.isLoaded('StoreKit')).toBe(false);
    expect(sliceLoader.totalBytesLoaded).toBe(9);

    // Resolve MapKit on demand (StoreKit remains untouched)
    const mapkit = await registry.resolve<{ engine: string }>('MapKit');
    expect(mapkit.engine).toBe('MAPKIT_TILE_ENGINE_V2');
    expect(mapkitLoads).toBe(1);
    expect(storekitLoads).toBe(0);
    expect(registry.isLoaded('MapKit')).toBe(true);
    expect(registry.isLoaded('StoreKit')).toBe(false);
    expect(sliceLoader.totalBytesLoaded).toBe(9 + 21);

    // Second resolve is memoized
    const mapkitAgain = await registry.resolve<{ engine: string }>('MapKit');
    expect(mapkitAgain).toBe(mapkit);
    expect(mapkitLoads).toBe(1);
  });

  test('enforces CI startup byte budget and throws SDKByteBudgetError when exceeded', () => {
    const registry = new DeferredSDKRegistry({
      startupBudgetBytes: 32 * 1024,
    });

    registry
      .register({
        id: 'CoreRuntime',
        tier: 'startup',
        byteSize: 20 * 1024,
        loader: () => ({}),
      })
      .register({
        id: 'AccidentalHeavyModule',
        tier: 'startup',
        byteSize: 25 * 1024,
        loader: () => ({}),
      });

    const report = registry.getBudgetReport();
    expect(report.withinBudget).toBe(false);
    expect(report.startupBytes).toBe(45 * 1024);
    expect(() => registry.enforceByteBudget()).toThrow(SDKByteBudgetError);
  });

  test('detects cyclic dependencies during deferred resolution', async () => {
    const registry = new DeferredSDKRegistry();
    registry
      .register({ id: 'ModA', tier: 'deferred', byteSize: 1024, dependencies: ['ModB'], loader: () => ({}) })
      .register({ id: 'ModB', tier: 'deferred', byteSize: 1024, dependencies: ['ModA'], loader: () => ({}) });

    await expect(registry.resolve('ModA')).rejects.toThrow(/cyclic dependency/i);
  });
});
