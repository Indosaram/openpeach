import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyRubberBand,
  applyRubberBandDrag,
  computeVirtualWindow,
  stepScrollMomentum,
  type ScrollMomentumState,
} from '../src/scroll-physics.ts';
import { FrameLoop } from '../src/frameloop.ts';
import { computeLayout, findByTestId, setTextMeasurer } from '../src/scene.ts';
import { installSkiaTextMeasurer, renderSceneWithSkia } from '../src/skia-renderer.ts';

afterAll(() => {
  setTextMeasurer(null);
});
import { FlatList, ScrollView, Text, View } from '../../react-native/src/index.ts';
import { createBrowserScrollController } from '../../web/src/browser-runtime.ts';

const DT_60FPS = 1 / 60;

describe('ScrollView Inertial Physics & Rubber-Banding', () => {
  test('stepScrollMomentum decelerates smoothly and settles deterministically within bounds', () => {
    const runSimulation = () => {
      let state: ScrollMomentumState = {
        offset: 100,
        velocity: 1800,
        minScroll: 0,
        maxScroll: 5000,
        viewportSize: 800,
        settled: false,
      };
      const offsets: number[] = [];
      let prevVelocity = state.velocity;

      for (let i = 0; i < 600 && !state.settled; i++) {
        state = stepScrollMomentum(state, DT_60FPS);
        offsets.push(state.offset);
        expect(Math.abs(state.velocity)).toBeLessThanOrEqual(Math.abs(prevVelocity) + 1e-6);
        prevVelocity = state.velocity;
      }
      return { state, offsets };
    };

    const run1 = runSimulation();
    const run2 = runSimulation();

    expect(run1.state.settled).toBe(true);
    expect(run1.state.velocity).toBe(0);
    expect(run1.state.offset).toBeGreaterThan(250);
    expect(run1.state.offset).toBeLessThanOrEqual(5000);
    expect(run1.offsets.length).toBeGreaterThan(15);
    expect(run1.offsets.length).toBeLessThan(600);
    // Strict determinism across runs
    expect(run1.offsets).toEqual(run2.offsets);
    expect(run1.state).toEqual(run2.state);
  });

  test('negative overscroll past y=0 rubber-bands and springs back deterministically to 0', () => {
    const banded1 = applyRubberBand(-50, 800);
    const banded2 = applyRubberBand(-200, 800);
    expect(banded1).toBeLessThan(0);
    expect(banded1).toBeGreaterThan(-50);
    expect(banded2).toBeLessThan(banded1);
    expect(Math.abs(banded2)).toBeLessThan(800);

    // Drag into negative overscroll and release with upward flick
    let state: ScrollMomentumState = {
      offset: applyRubberBandDrag(0, -120, 0, 1000, 800),
      velocity: -600,
      minScroll: 0,
      maxScroll: 1000,
      viewportSize: 800,
      settled: false,
    };
    expect(state.offset).toBeLessThan(0);

    let minReached = state.offset;
    let steps = 0;
    while (!state.settled && steps < 300) {
      state = stepScrollMomentum(state, DT_60FPS);
      minReached = Math.min(minReached, state.offset);
      steps += 1;
    }

    expect(minReached).toBeLessThan(0);
    expect(state.settled).toBe(true);
    expect(state.offset).toBe(0);
    expect(state.velocity).toBe(0);
    expect(steps).toBeLessThan(300);
  });

  test('positive overscroll past maxScroll rubber-bands and springs back deterministically to maxScroll', () => {
    const maxScroll = 1200;
    let state: ScrollMomentumState = {
      offset: applyRubberBandDrag(maxScroll, 150, 0, maxScroll, 800),
      velocity: 750,
      minScroll: 0,
      maxScroll,
      viewportSize: 800,
      settled: false,
    };
    expect(state.offset).toBeGreaterThan(maxScroll);

    let maxReached = state.offset;
    let steps = 0;
    while (!state.settled && steps < 300) {
      state = stepScrollMomentum(state, DT_60FPS);
      maxReached = Math.max(maxReached, state.offset);
      steps += 1;
    }

    expect(maxReached).toBeGreaterThan(maxScroll);
    expect(state.settled).toBe(true);
    expect(state.offset).toBe(maxScroll);
    expect(state.velocity).toBe(0);
    expect(steps).toBeLessThan(300);
  });

  test('rubber-band drag is path-independent and dragging back retraces the band', () => {
    const single = applyRubberBandDrag(0, -300, 0, 1000, 800);
    let stepped = 0;
    for (let i = 0; i < 30; i++) stepped = applyRubberBandDrag(stepped, -10, 0, 1000, 800);
    expect(single).toBeCloseTo(applyRubberBand(-300, 800), 2);
    expect(stepped).toBeCloseTo(single, 1);

    // Dragging back 100 of the 300px finger overscroll leaves 200px of raw overscroll.
    const back = applyRubberBandDrag(single, 100, 0, 1000, 800);
    expect(back).toBeLessThan(0);
    expect(back).toBeCloseTo(applyRubberBand(-200, 800), 2);
    expect(applyRubberBandDrag(back, 200, 0, 1000, 800)).toBeCloseTo(0, 2);

    const top = applyRubberBandDrag(1000, 150, 0, 1000, 800);
    let topStepped = 1000;
    for (let i = 0; i < 15; i++) topStepped = applyRubberBandDrag(topStepped, 10, 0, 1000, 800);
    expect(topStepped).toBeCloseTo(top, 1);
  });

  test('handles malformed inputs: extreme flick velocities, NaN/Infinity, and non-positive viewport', () => {
    const extremePos = stepScrollMomentum(
      {
        offset: 0,
        velocity: 1e9,
        minScroll: 0,
        maxScroll: 500,
        viewportSize: 0,
        settled: false,
      },
      DT_60FPS
    );
    expect(Number.isFinite(extremePos.offset)).toBe(true);
    expect(Number.isFinite(extremePos.velocity)).toBe(true);

    const nanState = stepScrollMomentum(
      {
        offset: Number.NaN,
        velocity: Number.POSITIVE_INFINITY,
        minScroll: 0,
        maxScroll: -50,
        viewportSize: -100,
        settled: false,
      },
      Number.NaN
    );
    expect(Number.isFinite(nanState.offset)).toBe(true);
    expect(Number.isFinite(nanState.velocity)).toBe(true);
    expect(nanState.maxScroll).toBeGreaterThanOrEqual(nanState.minScroll);

    // Run extreme flick to full settle
    let s: ScrollMomentumState = {
      offset: 100,
      velocity: -1e8,
      minScroll: 0,
      maxScroll: 1000,
      viewportSize: 800,
      settled: false,
    };
    for (let i = 0; i < 400 && !s.settled; i++) {
      s = stepScrollMomentum(s, DT_60FPS);
    }
    expect(s.settled).toBe(true);
    expect(s.offset).toBe(0);
    expect(s.velocity).toBe(0);
  });

  test('FrameLoop integrates scrollEnd momentum without breaking synchronous ScrollView scrollOffset', () => {
    let manualOffset = 0;
    const loop = new FrameLoop({
      profile: 'iphone-17-pro',
      renderRoot: () =>
        ScrollView(
          {
            testID: 'main-scroll',
            scrollOffset: manualOffset,
            onScroll: (deltaY) => {
              manualOffset = Math.max(0, manualOffset + deltaY);
            },
            style: { width: 393, height: 600 },
          },
          ...Array.from({ length: 30 }, (_, i) =>
            View({ testID: `item-${i}`, style: { height: 60 } }, Text(`Row ${i}`))
          )
        ),
    });

    // Legacy synchronous scroll event must behave identically
    loop.enqueueInput({ type: 'scroll', testID: 'main-scroll', deltaY: 120 });
    loop.step(16.6667);
    expect(manualOffset).toBe(120);

    // Inertial scrollEnd event drives momentum across frames
    loop.enqueueInput({ type: 'scrollEnd', testID: 'main-scroll', velocityY: 1200 });
    let lastOffset = manualOffset;
    for (let i = 0; i < 120; i++) {
      loop.step(16.6667);
    }
    const finalScrollState = loop.getScrollState('main-scroll');
    expect(finalScrollState).not.toBeNull();
    expect(finalScrollState!.offset).toBeGreaterThan(lastOffset);
  });
});

describe('FlatList Viewport Virtualization & Skia Paint Culling', () => {
  const ITEMS_1000 = Array.from({ length: 1000 }, (_, i) => ({
    id: `row-${i}`,
    index: i,
    title: `Item #${String(i).padStart(4, '0')}`,
    subtitle: `Virtualized row ${i + 1} of 1000`,
  }));

  test('computeVirtualWindow handles empty list and viewportSize <= 0 safely', () => {
    const empty = computeVirtualWindow({
      itemCount: 0,
      scrollOffset: 0,
      viewportSize: 800,
      itemSize: 64,
    });
    expect(empty.visibleCount).toBe(0);
    expect(empty.endIndex).toBe(-1);

    const zeroVp = computeVirtualWindow({
      itemCount: 1000,
      scrollOffset: 100,
      viewportSize: 0,
      itemSize: 64,
    });
    expect(zeroVp.visibleCount).toBe(0);
    expect(zeroVp.endIndex).toBe(-1);

    const negVp = computeVirtualWindow({
      itemCount: 1000,
      scrollOffset: 100,
      viewportSize: -200,
      itemSize: 64,
    });
    expect(negVp.visibleCount).toBe(0);
  });

  test('computeVirtualWindow reuses cached prefix sums for variable item sizes (O(log N) per query)', () => {
    const itemCount = 100_000;
    const rawSizes = Array.from({ length: itemCount }, (_, i) => 40 + (i % 7) * 4);
    let reads = 0;
    const sizes = new Proxy(rawSizes, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const query = (scrollOffset: number) =>
      computeVirtualWindow({ itemCount, scrollOffset, viewportSize: 800, itemSize: sizes, gap: 2, overscan: 0, headerSize: 10 });

    const first = query(0);
    expect(first.startIndex).toBe(0);
    reads = 0;
    const deep = query(2_500_000);
    expect(reads).toBeLessThanOrEqual(64);

    // Matches a direct linear scan of item offsets.
    let cursor = 10;
    let expectedStart = -1;
    let expectedEnd = -1;
    for (let i = 0; i < itemCount; i++) {
      const end = cursor + rawSizes[i]!;
      if (expectedStart < 0 && end >= 2_500_000) expectedStart = i;
      if (cursor <= 2_500_800) expectedEnd = i;
      cursor = end + (i < itemCount - 1 ? 2 : 0);
    }
    expect(deep.startIndex).toBe(expectedStart);
    expect(deep.endIndex).toBe(expectedEnd);
    expect(deep.totalContentSize).toBe(cursor);
  });

  test('1,000-row FlatList virtualizes layout and paints <= 30 nodes per frame, updating window on scroll', async () => {
    await installSkiaTextMeasurer();

    const buildList = (scrollOffset: number) => {
      let renderItemCalls = 0;
      const list = FlatList({
        testID: 'virtual-1000-list',
        data: ITEMS_1000,
        scrollOffset,
        viewportHeight: 800,
        estimatedItemSize: 64,
        overscan: 128,
        keyExtractor: (item) => item.id,
        style: {
          width: 393,
          height: 800,
          backgroundColor: '#F2F2F7',
        },
        renderItem: ({ item }) => {
          renderItemCalls += 1;
          return View(
            {
              testID: `vrow-${item.index}`,
              style: {
                height: 64,
                paddingHorizontal: 16,
                justifyContent: 'center',
                backgroundColor: item.index % 2 === 0 ? '#FFFFFF' : '#F8F9FA',
                borderColor: '#E5E5EA',
                borderWidth: 1,
              },
            },
            Text(`${item.title} — ${item.subtitle}`, {
              style: {
                color: '#1C1C1E',
                fontSize: 15,
                fontWeight: '600',
              },
            })
          );
        },
      });
      return { list, renderItemCalls };
    };

    // 1. Top of list (scrollOffset = 0)
    const top = buildList(0);
    expect(top.renderItemCalls).toBeLessThanOrEqual(20);
    expect(top.list.virtualization?.totalItems).toBe(1000);
    expect(top.list.virtualization?.renderedItems).toBeLessThanOrEqual(20);

    const topLaidOut = computeLayout(top.list, { x: 0, y: 0, width: 393, height: 800 });
    expect(findByTestId(topLaidOut, 'vrow-0')).not.toBeNull();
    expect(findByTestId(topLaidOut, 'vrow-500')).toBeNull();

    const topRender = await renderSceneWithSkia(topLaidOut, {
      width: 393,
      height: 800,
      scale: 2,
      backgroundColor: '#F2F2F7',
    });
    expect(topRender.telemetry.paintedNodes).toBeLessThanOrEqual(30);
    expect(topRender.telemetry.paintedNodes).toBeGreaterThan(5);

    // 2. Scrolled halfway down (scrollOffset = 32000 -> row 500 at top of viewport)
    const mid = buildList(32000);
    expect(mid.renderItemCalls).toBeLessThanOrEqual(20);
    expect(mid.list.virtualization?.startIndex).toBeGreaterThanOrEqual(495);
    expect(mid.list.virtualization?.startIndex).toBeLessThanOrEqual(502);

    const midLaidOut = computeLayout(mid.list, { x: 0, y: 0, width: 393, height: 800 });
    expect(findByTestId(midLaidOut, 'vrow-500')).not.toBeNull();
    expect(findByTestId(midLaidOut, 'vrow-505')).not.toBeNull();
    expect(findByTestId(midLaidOut, 'vrow-0')).toBeNull();
    expect(findByTestId(midLaidOut, 'vrow-999')).toBeNull();

    // Row 500 should be positioned right at y ≈ 0 in viewport coordinates
    const row500 = findByTestId(midLaidOut, 'vrow-500')!;
    expect(Math.abs(row500.modelRect.y)).toBeLessThanOrEqual(1);

    const midRender = await renderSceneWithSkia(midLaidOut, {
      width: 393,
      height: 800,
      scale: 2,
      backgroundColor: '#F2F2F7',
    });
    expect(midRender.telemetry.paintedNodes).toBeLessThanOrEqual(30);
    expect(midRender.telemetry.paintedNodes).toBeGreaterThan(5);

    // Verify rendered pixels differ between top and scrolled mid view
    let diffBytes = 0;
    for (let i = 0; i < topRender.rgba.length; i += 4) {
      if (
        topRender.rgba[i] !== midRender.rgba[i] ||
        topRender.rgba[i + 1] !== midRender.rgba[i + 1] ||
        topRender.rgba[i + 2] !== midRender.rgba[i + 2]
      ) {
        diffBytes += 1;
      }
    }
    expect(diffBytes).toBeGreaterThan(1000);
  });

  test('renders scrolled 1,000-row FlatList PNG artifact for agy visual QA', async () => {
    await installSkiaTextMeasurer();

    const screen = View(
      {
        testID: 'qa-screen',
        style: {
          width: 393,
          height: 852,
          backgroundColor: '#F2F2F7',
          flexDirection: 'column',
        },
      },
      View(
        {
          testID: 'qa-header',
          style: {
            height: 76,
            paddingTop: 28,
            paddingHorizontal: 18,
            backgroundColor: '#FFFFFF',
            borderColor: '#D1D1D6',
            borderWidth: 1,
            justifyContent: 'center',
          },
        },
        Text('Virtualized FlatList (1,000 rows • Offset 32,000px)', {
          style: {
            fontSize: 16,
            fontWeight: '700',
            color: '#1C1C1E',
          },
        })
      ),
      FlatList({
        testID: 'qa-flatlist',
        data: ITEMS_1000,
        scrollOffset: 32000,
        viewportHeight: 776,
        estimatedItemSize: 64,
        overscan: 128,
        keyExtractor: (item) => item.id,
        style: {
          width: 393,
          height: 776,
          backgroundColor: '#F2F2F7',
        },
        renderItem: ({ item }) =>
          View(
            {
              testID: `qa-row-${item.index}`,
              style: {
                height: 64,
                paddingHorizontal: 18,
                justifyContent: 'center',
                backgroundColor: item.index % 2 === 0 ? '#FFFFFF' : '#F8F9FB',
                borderColor: '#E5E5EA',
                borderWidth: 1,
              },
            },
            Text(`${item.title}   —   ${item.subtitle}`, {
              style: {
                color: '#1C1C1E',
                fontSize: 15,
                fontWeight: '500',
              },
            })
          ),
      })
    );

    const laidOut = computeLayout(screen, { x: 0, y: 0, width: 393, height: 852 });
    const rendered = await renderSceneWithSkia(laidOut, {
      width: 393,
      height: 852,
      scale: 2,
      backgroundColor: '#F2F2F7',
    });

    expect(rendered.telemetry.paintedNodes).toBeLessThanOrEqual(30);
    expect(rendered.png.byteLength).toBeGreaterThan(5000);

    const outDir = path.resolve(
      import.meta.dir,
      '../../../.omo/evidence/openpeach-1-0-complete'
    );
    fs.mkdirSync(outDir, { recursive: true });
    const pngPath = path.join(outDir, 'task-4-flatlist-scrolled.png');
    fs.writeFileSync(pngPath, rendered.png);
    expect(fs.existsSync(pngPath)).toBe(true);
  });

  test('empty FlatList renders ListEmptyComponent without error', () => {
    const emptyList = FlatList({
      testID: 'empty-list',
      data: [],
      viewportHeight: 600,
      ListEmptyComponent: () => Text('No items available', { testID: 'empty-label' }),
      renderItem: () => View({}),
    });
    const laidOut = computeLayout(emptyList, { x: 0, y: 0, width: 393, height: 600 });
    expect(findByTestId(laidOut, 'empty-label')?.text).toBe('No items available');
  });
});

describe('Browser Scroll Controller (Wheel + Touch-Drag Momentum)', () => {
  test('supports wheel impulse, touch-drag rubber-banding, and inertial release bounce-back', () => {
    const ctrl = createBrowserScrollController({ maxScroll: 1000, viewportSize: 800 });
    expect(ctrl.getState().offset).toBe(0);

    // Wheel impulse creates positive offset & momentum
    ctrl.handleWheel(80);
    expect(ctrl.getState().offset).toBeGreaterThan(0);

    // Step momentum until settled
    let steps = 0;
    while (!ctrl.getState().settled && steps < 300) {
      ctrl.step(16.6667);
      steps += 1;
    }
    expect(ctrl.getState().settled).toBe(true);

    // Touch-drag past top (negative overscroll)
    ctrl.reset(0);
    ctrl.handleTouchStart(200, 0);
    ctrl.handleTouchMove(320, 16); // finger moves down -> scrolls up into negative overscroll
    expect(ctrl.getState().offset).toBeLessThan(0);

    // Release -> bounces back deterministically to 0
    ctrl.handleTouchEnd(32);
    let bounceSteps = 0;
    while (!ctrl.getState().settled && bounceSteps < 300) {
      ctrl.step(16.6667);
      bounceSteps += 1;
    }
    expect(ctrl.getState().offset).toBe(0);
    expect(ctrl.getState().settled).toBe(true);
  });
});
