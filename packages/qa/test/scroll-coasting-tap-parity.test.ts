/**
 * Real iOS Scroll-Coasting Tap Parity Test
 *
 * Verifies real iOS UIKit / UIScrollView behavioral parity:
 *   1. Fling a scrollable list so it enters coasting/decelerating state.
 *   2. Tap a row while the list is still coasting:
 *      - Touch-down immediately arrests deceleration at the current offset
 *        (velocity -> 0, settled -> true, subsequent ticks do NOT move offset).
 *      - Touch-up MUST NOT activate the row (0 `onPress` / `didSelectRowAt` calls).
 *   3. Once at rest, a subsequent tap on the row DOES activate it once.
 *   4. Tapping an unrelated sibling control outside the coasting list still activates
 *      without arresting the list.
 */

import { describe, expect, test } from 'bun:test';
import { FrameLoop } from '../../core/src/frameloop.ts';
import {
  FlatList,
  Pressable,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from '../../react-native/src/index.ts';

const FRAME_MS = 1000 / 60;

describe('Scroll-Coasting Tap Parity — TypeScript / React Native FrameLoop', () => {
  test('ScrollView + Pressable: fling -> pointerDown/pointerUp while coasting arrests scroll without firing onPress -> tap at rest activates once', () => {
    let scrollOffset = 0;
    const pressedRows: number[] = [];

    const loop = new FrameLoop({
      profile: 'iphone-17-pro',
      renderRoot: () =>
        ScrollView(
          {
            testID: 'coasting-scroll',
            scrollOffset,
            onScroll: (deltaY: number) => {
              scrollOffset = Math.max(0, scrollOffset + deltaY);
            },
            style: { width: 393, height: 500 },
          },
          ...Array.from({ length: 30 }, (_, i) =>
            Pressable(
              {
                testID: `row-${i}`,
                onPress: () => pressedRows.push(i),
                style: { width: 393, height: 50 },
              },
              Text(`Row ${i}`)
            )
          )
        ),
    });

    // 1. Fling the list with non-zero momentum velocity
    loop.enqueueInput({ type: 'scrollEnd', testID: 'coasting-scroll', velocityY: 1600 });
    for (let i = 0; i < 8; i++) {
      loop.step(FRAME_MS);
    }

    const coastingState = loop.getScrollState('coasting-scroll');
    expect(coastingState).not.toBeNull();
    expect(coastingState!.settled).toBe(false);
    expect(coastingState!.velocity).toBeGreaterThan(100);
    expect(scrollOffset).toBeGreaterThan(100);
    expect(pressedRows).toEqual([]);

    // 2. Touch-down on a visible row while coasting -> immediately arrests scroll
    const tapX = 196;
    const tapY = 175;
    loop.enqueueInput({ type: 'pointerDown', x: tapX, y: tapY });
    loop.step(FRAME_MS);

    const arrestedState = loop.getScrollState('coasting-scroll');
    expect(arrestedState).not.toBeNull();
    expect(arrestedState!.settled).toBe(true);
    expect(arrestedState!.velocity).toBe(0);
    const arrestedOffset = scrollOffset;
    expect(arrestedState!.offset).toBeCloseTo(arrestedOffset, 2);

    // 3. Touch-up at same point -> MUST NOT activate the row
    loop.enqueueInput({ type: 'pointerUp', x: tapX, y: tapY });
    loop.step(FRAME_MS);
    expect(pressedRows).toEqual([]);

    // 4. Subsequent animation ticks MUST NOT move scrollOffset further
    for (let i = 0; i < 12; i++) {
      loop.step(FRAME_MS);
    }
    expect(scrollOffset).toBeCloseTo(arrestedOffset, 3);
    expect(loop.getScrollState('coasting-scroll')!.velocity).toBe(0);
    expect(loop.getScrollState('coasting-scroll')!.settled).toBe(true);

    // 5. Subsequent tap at rest MUST activate the tapped row exactly once
    const expectedRow = Math.floor((arrestedOffset + tapY) / 50);
    loop.enqueueInput({ type: 'pointerDown', x: tapX, y: tapY });
    loop.step(FRAME_MS);
    loop.enqueueInput({ type: 'pointerUp', x: tapX, y: tapY });
    loop.step(FRAME_MS);

    expect(pressedRows).toEqual([expectedRow]);
  });

  test('FlatList + TouchableOpacity: fling -> direct tap event while coasting arrests scroll without firing onPress -> tap at rest activates once', () => {
    let scrollOffset = 0;
    const activatedIds: string[] = [];
    const items = Array.from({ length: 30 }, (_, i) => ({
      id: `item-${i}`,
      title: `Item ${i}`,
    }));

    const loop = new FrameLoop({
      profile: 'iphone-17-pro',
      renderRoot: () =>
        FlatList({
          testID: 'coasting-flatlist',
          data: items,
          keyExtractor: (item) => item.id,
          scrollOffset,
          onScroll: (deltaY: number) => {
            scrollOffset = Math.max(0, scrollOffset + deltaY);
          },
          style: { width: 393, height: 500 },
          renderItem: ({ item }) =>
            TouchableOpacity(
              {
                testID: item.id,
                onPress: () => activatedIds.push(item.id),
                style: { width: 393, height: 50 },
              },
              Text(item.title)
            ),
        }),
    });

    // Fling FlatList
    loop.enqueueInput({ type: 'scrollEnd', testID: 'coasting-flatlist', velocityY: 1400 });
    for (let i = 0; i < 6; i++) {
      loop.step(FRAME_MS);
    }
    const coastingState = loop.getScrollState('coasting-flatlist');
    expect(coastingState).not.toBeNull();
    expect(coastingState!.settled).toBe(false);
    expect(scrollOffset).toBeGreaterThan(60);

    // Direct tap while coasting -> arrests scroll, 0 activations
    const tapX = 196;
    const tapY = 225;
    loop.enqueueInput({ type: 'tap', x: tapX, y: tapY });
    loop.step(FRAME_MS);

    const arrestedOffset = scrollOffset;
    expect(activatedIds).toEqual([]);
    expect(loop.getScrollState('coasting-flatlist')!.settled).toBe(true);
    expect(loop.getScrollState('coasting-flatlist')!.velocity).toBe(0);

    // Subsequent ticks keep offset frozen
    for (let i = 0; i < 10; i++) {
      loop.step(FRAME_MS);
    }
    expect(scrollOffset).toBeCloseTo(arrestedOffset, 3);

    // Subsequent tap at rest activates the row once
    const expectedRow = Math.floor((arrestedOffset + tapY) / 50);
    loop.enqueueInput({ type: 'tap', x: tapX, y: tapY });
    loop.step(FRAME_MS);
    expect(activatedIds).toEqual([`item-${expectedRow}`]);
  });

  test('Passive ScrollView (no onScroll callback) preserves arrested offset and swallows coasting tap', () => {
    const pressedRows: number[] = [];

    const loop = new FrameLoop({
      profile: 'iphone-17-pro',
      renderRoot: () =>
        ScrollView(
          {
            testID: 'passive-scroll',
            style: { width: 393, height: 500 },
          },
          ...Array.from({ length: 30 }, (_, i) =>
            Pressable(
              {
                testID: `passive-row-${i}`,
                onPress: () => pressedRows.push(i),
                style: { width: 393, height: 50 },
              },
              Text(`Passive Row ${i}`)
            )
          )
        ),
    });

    loop.setScrollMomentum('passive-scroll', {
      offset: 0,
      velocity: 1500,
      minScroll: 0,
      maxScroll: 1000,
      viewportSize: 500,
      settled: false,
      dragging: false,
    });
    for (let i = 0; i < 8; i++) {
      loop.step(FRAME_MS);
    }
    const coastingOffset = loop.getScrollState('passive-scroll')!.offset;
    expect(coastingOffset).toBeGreaterThan(100);

    // Tap while coasting arrests at coastingOffset and does not snap back to 0
    loop.enqueueInput({ type: 'tap', x: 196, y: 125 });
    loop.step(FRAME_MS);
    expect(pressedRows).toEqual([]);
    expect(loop.getScrollState('passive-scroll')!.settled).toBe(true);
    expect(loop.getScrollState('passive-scroll')!.offset).toBeCloseTo(coastingOffset, 3);
    expect(loop.scene?.scrollOffset).toBeCloseTo(coastingOffset, 3);

    // Subsequent ticks stay frozen
    for (let i = 0; i < 8; i++) {
      loop.step(FRAME_MS);
    }
    expect(loop.scene?.scrollOffset).toBeCloseTo(coastingOffset, 3);

    // Tap at rest activates the row at coastingOffset + 125
    const expectedRow = Math.floor((coastingOffset + 125) / 50);
    loop.enqueueInput({ type: 'tap', x: 196, y: 125 });
    loop.step(FRAME_MS);
    expect(pressedRows).toEqual([expectedRow]);
  });

  test('Tapping a sibling button outside the coasting ScrollView activates it without arresting the list', () => {
    let scrollOffset = 0;
    let headerClicks = 0;
    const pressedRows: number[] = [];

    const loop = new FrameLoop({
      profile: 'iphone-17-pro',
      renderRoot: () =>
        View(
          { style: { width: 393, height: 600, flexDirection: 'column' } },
          Pressable(
            {
              testID: 'header-btn',
              onPress: () => {
                headerClicks += 1;
              },
              style: { width: 393, height: 60 },
            },
            Text('Header Action')
          ),
          ScrollView(
            {
              testID: 'body-scroll',
              scrollOffset,
              onScroll: (deltaY: number) => {
                scrollOffset = Math.max(0, scrollOffset + deltaY);
              },
              style: { width: 393, height: 500 },
            },
            ...Array.from({ length: 30 }, (_, i) =>
              Pressable(
                {
                  testID: `body-row-${i}`,
                  onPress: () => pressedRows.push(i),
                  style: { width: 393, height: 50 },
                },
                Text(`Body Row ${i}`)
              )
            )
          )
        ),
    });

    loop.enqueueInput({ type: 'scrollEnd', testID: 'body-scroll', velocityY: 1600 });
    for (let i = 0; i < 5; i++) {
      loop.step(FRAME_MS);
    }
    const beforeHeaderTap = scrollOffset;
    expect(loop.getScrollState('body-scroll')!.settled).toBe(false);

    // Tap header outside the ScrollView
    loop.enqueueInput({ type: 'tap', x: 196, y: 30 });
    loop.step(FRAME_MS);

    expect(headerClicks).toBe(1);
    expect(pressedRows).toEqual([]);
    expect(loop.getScrollState('body-scroll')!.settled).toBe(false);
    expect(scrollOffset).toBeGreaterThan(beforeHeaderTap);
  });
});
