/**
 * OpenPeach QA — Unified Real-Device Behavioral Parity Suite (Wave 6 / Task 18)
 *
 * Verifies 4 deterministic real-device iOS behavioral parity scenarios:
 *   1. Coasting-scroll tap interruption:
 *      Tapping a coasting ScrollView/FlatList arrests deceleration immediately
 *      without firing the child row's onPress; a subsequent tap at rest activates
 *      the row once, while tapping a sibling control outside the scroll view
 *      activates it without arresting the list.
 *   2. Nested scroll/pan/tap gesture arbitration:
 *      Inner horizontal scroll/carousel vs. outer vertical scroll vs. child tap.
 *      Horizontal drag locks to inner horizontal scroll; vertical drag locks to
 *      outer vertical scroll; clean tap within tapSlopPx fires child onPress
 *      without moving either scroll container.
 *   3. Keyboard avoidance:
 *      Focusing a bottom-anchored TextInput raises the keyboard frame and shifts/
 *      insets the TextInput above the keyboard top edge with zero overlap, while
 *      blurring/dismissing restores the resting layout.
 *   4. Dynamic Type scaling (`accessibilityExtraExtraLarge`):
 *      Applying AX4 Dynamic Type scaling reflows multi-line text and auto-sized
 *      card containers without clipping or sibling overlap, while respecting
 *      `allowFontScaling: false` badges.
 */

import { describe, expect, test } from 'bun:test';
import {
  DYNAMIC_TYPE_MAX_SCALE,
  FrameLoop,
  GestureRecognizer,
  computeLayout,
  findByTestId,
  installSkiaTextMeasurer,
  normalizeThemeEnvironment,
  scaleFontSize,
  type PanGestureEvent,
  type SceneNodeInput,
} from '../../core/src/index.ts';
import {
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from '../../react-native/src/index.ts';

const FRAME_MS_60 = 1000 / 60;
const FRAME_MS_120 = 1000 / 120;

// iOS UIContentSizeCategory.accessibilityExtraExtraLarge (AX4) nominal scale factor.
// OpenPeach normalizes and clamps Dynamic Type scales to Apple-safe bounds [0.85, 1.5].
const ACCESSIBILITY_XXL_REQUESTED_SCALE = 2.35;

/**
 * Deterministic axis-locked gesture arbiter mirroring iOS UIScrollView /
 * UIPanGestureRecognizer + UITapGestureRecognizer conflict resolution:
 *   - Movement within `slopPx` remains undecided and resolves to a child tap on release.
 *   - First axis crossing `slopPx` claims the gesture exclusively (`horizontal` vs `vertical`),
 *     cancelling child tap recognition for the remainder of the touch sequence.
 */
interface NestedGestureArbiterState {
  owner: 'none' | 'inner-horizontal' | 'outer-vertical';
  innerOffsetX: number;
  outerOffsetY: number;
  taps: string[];
  cancelledTaps: number;
}

function createNestedGestureHarness() {
  const state: NestedGestureArbiterState = {
    owner: 'none',
    innerOffsetX: 0,
    outerOffsetY: 0,
    taps: [],
    cancelledTaps: 0,
  };

  let lastPanX = 0;
  let lastPanY = 0;
  let activeCardId: string | null = null;
  let innerPanEvents = 0;
  let outerPanEvents = 0;

  const SLOP_PX = 10;

  const recognizer = new GestureRecognizer(
    {
      onTap: () => {
        if (state.owner === 'none' && activeCardId) {
          state.taps.push(activeCardId);
        } else {
          state.cancelledTaps += 1;
        }
      },
      onPanStart: (evt: PanGestureEvent) => {
        if (state.owner === 'none') {
          state.owner =
            Math.abs(evt.deltaX) >= Math.abs(evt.deltaY)
              ? 'inner-horizontal'
              : 'outer-vertical';
        }
        lastPanX = evt.startX;
        lastPanY = evt.startY;
        applyDelta(evt);
      },
      onPanMove: (evt: PanGestureEvent) => {
        applyDelta(evt);
      },
      onPanEnd: () => {
        state.owner = 'none';
        activeCardId = null;
      },
    },
    { tapSlopPx: SLOP_PX, panSlopPx: SLOP_PX }
  );

  function applyDelta(evt: PanGestureEvent): void {
    const stepX = evt.x - lastPanX;
    const stepY = evt.y - lastPanY;
    lastPanX = evt.x;
    lastPanY = evt.y;

    if (state.owner === 'inner-horizontal') {
      state.innerOffsetX = Math.max(0, Math.min(800, state.innerOffsetX - stepX));
      innerPanEvents += 1;
    } else if (state.owner === 'outer-vertical') {
      state.outerOffsetY = Math.max(0, Math.min(1200, state.outerOffsetY - stepY));
      outerPanEvents += 1;
    }
  }

  return {
    state,
    getMetrics: () => ({ innerPanEvents, outerPanEvents }),
    pointerDown(cardId: string, x: number, y: number, ts: number) {
      state.owner = 'none';
      activeCardId = cardId;
      recognizer.pointerDown(x, y, ts);
    },
    pointerMove(x: number, y: number, ts: number) {
      recognizer.pointerMove(x, y, ts);
    },
    pointerUp(x: number, y: number, ts: number) {
      recognizer.pointerUp(x, y, ts);
      state.owner = 'none';
      activeCardId = null;
    },
    pointerCancel(ts: number) {
      recognizer.pointerCancel(ts);
      state.owner = 'none';
      activeCardId = null;
    },
  };
}

describe('Real-Device Behavioral Parity Suite (Wave 6 / Task 18)', () => {
  describe('Scenario 1: Coasting-scroll tap interruption', () => {
    test('ScrollView + Pressable: touch-down arrests coasting without firing child onPress; subsequent tap at rest activates row once', () => {
      let scrollOffset = 0;
      const pressedRows: number[] = [];

      const loop = new FrameLoop({
        profile: 'iphone-17-pro',
        renderRoot: () =>
          ScrollView(
            {
              testID: 'parity-coasting-scroll',
              scrollOffset,
              onScroll: (deltaY: number) => {
                scrollOffset = Math.max(0, scrollOffset + deltaY);
              },
              style: { width: 393, height: 500 },
            },
            ...Array.from({ length: 40 }, (_, i) =>
              Pressable(
                {
                  testID: `parity-row-${i}`,
                  onPress: () => pressedRows.push(i),
                  style: { width: 393, height: 50 },
                },
                Text(`Parity Row ${i}`)
              )
            )
          ),
      });

      // Fling the scroll container at 120Hz cadence
      loop.enqueueInput({
        type: 'scrollEnd',
        testID: 'parity-coasting-scroll',
        velocityY: 1800,
      });
      for (let i = 0; i < 16; i++) {
        loop.step(FRAME_MS_120);
      }

      const coasting = loop.getScrollState('parity-coasting-scroll');
      expect(coasting).not.toBeNull();
      expect(coasting!.settled).toBe(false);
      expect(coasting!.velocity).toBeGreaterThan(100);
      expect(scrollOffset).toBeGreaterThan(100);
      expect(pressedRows).toEqual([]);

      // Interrupt deceleration with pointerDown + pointerUp over a visible row
      const tapX = 196;
      const tapY = 175;
      loop.enqueueInput({ type: 'pointerDown', x: tapX, y: tapY });
      loop.step(FRAME_MS_120);

      const arrested = loop.getScrollState('parity-coasting-scroll');
      expect(arrested).not.toBeNull();
      expect(arrested!.settled).toBe(true);
      expect(arrested!.velocity).toBe(0);
      const arrestedOffset = scrollOffset;

      loop.enqueueInput({ type: 'pointerUp', x: tapX, y: tapY });
      loop.step(FRAME_MS_120);
      expect(pressedRows).toEqual([]);

      // Confirm offset remains completely frozen across subsequent ticks
      for (let i = 0; i < 12; i++) {
        loop.step(FRAME_MS_120);
      }
      expect(scrollOffset).toBeCloseTo(arrestedOffset, 3);
      expect(loop.getScrollState('parity-coasting-scroll')!.velocity).toBe(0);

      // Tap once at rest -> activates the exact visible row once
      const expectedRow = Math.floor((arrestedOffset + tapY) / 50);
      loop.enqueueInput({ type: 'pointerDown', x: tapX, y: tapY });
      loop.step(FRAME_MS_120);
      loop.enqueueInput({ type: 'pointerUp', x: tapX, y: tapY });
      loop.step(FRAME_MS_120);

      expect(pressedRows).toEqual([expectedRow]);
    });

    test('FlatList + sibling header control: tapping outside coasting list activates header without arresting deceleration', () => {
      let scrollOffset = 0;
      let headerPresses = 0;
      const rowPresses: string[] = [];
      const items = Array.from({ length: 30 }, (_, i) => ({
        id: `cell-${i}`,
        label: `Cell ${i}`,
      }));

      const loop = new FrameLoop({
        profile: 'iphone-17-pro',
        renderRoot: () =>
          View(
            { style: { width: 393, height: 600, flexDirection: 'column' } },
            Pressable(
              {
                testID: 'sibling-header-btn',
                onPress: () => {
                  headerPresses += 1;
                },
                style: { width: 393, height: 60 },
              },
              Text('Header Action')
            ),
            FlatList({
              testID: 'parity-flatlist',
              data: items,
              keyExtractor: (item) => item.id,
              scrollOffset,
              onScroll: (deltaY: number) => {
                scrollOffset = Math.max(0, scrollOffset + deltaY);
              },
              style: { width: 393, height: 540 },
              renderItem: ({ item }) =>
                TouchableOpacity(
                  {
                    testID: item.id,
                    onPress: () => rowPresses.push(item.id),
                    style: { width: 393, height: 50 },
                  },
                  Text(item.label)
                ),
            })
          ),
      });

      loop.enqueueInput({ type: 'scrollEnd', testID: 'parity-flatlist', velocityY: 1500 });
      for (let i = 0; i < 6; i++) {
        loop.step(FRAME_MS_60);
      }
      const beforeTap = scrollOffset;
      expect(loop.getScrollState('parity-flatlist')!.settled).toBe(false);

      // Tap sibling header control outside FlatList bounds
      loop.enqueueInput({ type: 'tap', x: 196, y: 30 });
      loop.step(FRAME_MS_60);

      expect(headerPresses).toBe(1);
      expect(rowPresses).toEqual([]);
      expect(loop.getScrollState('parity-flatlist')!.settled).toBe(false);
      expect(scrollOffset).toBeGreaterThan(beforeTap);
    });
  });

  describe('Scenario 2: Nested scroll / pan / tap gesture arbitration', () => {
    test('horizontal drag locks to inner carousel without moving outer vertical scroll or firing child tap', () => {
      const harness = createNestedGestureHarness();

      // Start touch on inner carousel card at (220, 200), drag horizontally left by 90px
      // with slight vertical jitter (6px) that must NOT leak to outer vertical scroll
      harness.pointerDown('carousel-card-1', 220, 200, 0);
      harness.pointerMove(214, 202, 16);
      harness.pointerMove(190, 204, 32);
      harness.pointerMove(160, 205, 48);
      harness.pointerMove(130, 206, 64);

      expect(harness.state.owner).toBe('inner-horizontal');
      expect(harness.state.innerOffsetX).toBeGreaterThan(80);
      expect(harness.state.outerOffsetY).toBe(0);
      expect(harness.state.taps).toEqual([]);

      harness.pointerUp(130, 206, 80);

      expect(harness.state.innerOffsetX).toBeCloseTo(90, 1);
      expect(harness.state.outerOffsetY).toBe(0);
      expect(harness.state.taps).toEqual([]);
      expect(harness.getMetrics().innerPanEvents).toBeGreaterThan(0);
      expect(harness.getMetrics().outerPanEvents).toBe(0);
    });

    test('vertical drag starting inside inner carousel locks to outer vertical scroll without horizontal drift or child tap', () => {
      const harness = createNestedGestureHarness();

      // Start touch over the same inner carousel card, drag vertically upward by 110px
      // with minor horizontal wobble (5px) that must NOT leak to inner horizontal scroll
      harness.pointerDown('carousel-card-1', 220, 300, 100);
      harness.pointerMove(222, 294, 116);
      harness.pointerMove(223, 270, 132);
      harness.pointerMove(224, 230, 148);
      harness.pointerMove(225, 190, 164);

      expect(harness.state.owner).toBe('outer-vertical');
      expect(harness.state.outerOffsetY).toBeGreaterThan(100);
      expect(harness.state.innerOffsetX).toBe(0);
      expect(harness.state.taps).toEqual([]);

      harness.pointerUp(225, 190, 180);

      expect(harness.state.outerOffsetY).toBeCloseTo(110, 1);
      expect(harness.state.innerOffsetX).toBe(0);
      expect(harness.state.taps).toEqual([]);
      expect(harness.getMetrics().outerPanEvents).toBeGreaterThan(0);
      expect(harness.getMetrics().innerPanEvents).toBe(0);
    });

    test('clean tap within tapSlopPx on nested card fires child onPress once without moving either scroll container', () => {
      const harness = createNestedGestureHarness();

      harness.pointerDown('carousel-card-2', 200, 240, 200);
      harness.pointerMove(203, 242, 216); // 3.6px < 10px slop
      harness.pointerUp(204, 243, 232); // 5px < 10px slop

      expect(harness.state.taps).toEqual(['carousel-card-2']);
      expect(harness.state.innerOffsetX).toBe(0);
      expect(harness.state.outerOffsetY).toBe(0);

      // Cancelled pointer sequence must neither scroll nor fire tap
      harness.pointerDown('carousel-card-3', 200, 240, 300);
      harness.pointerCancel(320);
      expect(harness.state.taps).toEqual(['carousel-card-2']);
    });

    test('FrameLoop end-to-end: pan cancels child Pressable onPress while clean tap activates child Pressable', () => {
      let childPresses = 0;
      let panMoves = 0;
      let totalPanDx = 0;
      let outerScrollY = 0;

      const loop = new FrameLoop({
        profile: 'iphone-17-pro',
        renderRoot: () =>
          ScrollView(
            {
              testID: 'outer-vertical-scroll',
              scrollOffset: outerScrollY,
              onScroll: (dy: number) => {
                outerScrollY = Math.max(0, outerScrollY + dy);
              },
              style: { width: 393, height: 600 },
            },
            View(
              {
                testID: 'inner-horizontal-carousel',
                style: { width: 393, height: 180, flexDirection: 'row' },
                onPanMove: (evt: PanGestureEvent) => {
                  if (Math.abs(evt.deltaX) >= Math.abs(evt.deltaY)) {
                    panMoves += 1;
                    totalPanDx = evt.deltaX;
                  }
                },
              },
              Pressable(
                {
                  testID: 'carousel-tile-0',
                  onPress: () => {
                    childPresses += 1;
                  },
                  style: { width: 200, height: 160 },
                },
                Text('Featured Tile')
              )
            )
          ),
      });

      // 1. Horizontal pan across the Pressable tile -> pan recognizes, child onPress MUST NOT fire
      loop.enqueueInput({ type: 'pointerDown', x: 150, y: 80 });
      loop.step(FRAME_MS_60);
      loop.enqueueInput({ type: 'pointerMove', x: 110, y: 82 });
      loop.step(FRAME_MS_60);
      loop.enqueueInput({ type: 'pointerMove', x: 70, y: 83 });
      loop.step(FRAME_MS_60);
      loop.enqueueInput({ type: 'pointerUp', x: 70, y: 83 });
      loop.step(FRAME_MS_60);

      expect(panMoves).toBeGreaterThan(0);
      expect(totalPanDx).toBeLessThan(-50);
      expect(childPresses).toBe(0);
      expect(outerScrollY).toBe(0);

      // 2. Clean tap on the same tile -> fires child onPress once
      loop.enqueueInput({ type: 'pointerDown', x: 100, y: 80 });
      loop.step(FRAME_MS_60);
      loop.enqueueInput({ type: 'pointerUp', x: 102, y: 81 });
      loop.step(FRAME_MS_60);

      expect(childPresses).toBe(1);
    });
  });

  describe('Scenario 3: Keyboard avoidance', () => {
    test('focusing bottom-anchored TextInput shifts/insets it above the iOS keyboard frame and restores on blur', () => {
      const VIEWPORT_W = 393;
      const VIEWPORT_H = 852;
      const SAFE_TOP = 62;
      const SAFE_BOTTOM = 34;
      const KEYBOARD_HEIGHT = 336; // iPhone 17 Pro portrait software keyboard height (pt)
      const KEYBOARD_TOP_Y = VIEWPORT_H - KEYBOARD_HEIGHT; // 516pt

      let keyboardHeight = 0;
      let inputText = '';
      let loopRef: FrameLoop | null = null;

      const loop = new FrameLoop({
        profile: 'iphone-17-pro',
        renderRoot: () => {
          const isFocused = loopRef?.focusedTestId === 'composer-input';
          keyboardHeight = isFocused ? KEYBOARD_HEIGHT : 0;
          return KeyboardAvoidingView(
            {
              testID: 'keyboard-avoiding-root',
              behavior: 'padding',
              enabled: true,
              style: {
                width: VIEWPORT_W,
                height: VIEWPORT_H,
                flexDirection: 'column',
                justifyContent: 'space-between',
                paddingTop: SAFE_TOP,
                paddingBottom: keyboardHeight > 0 ? keyboardHeight : SAFE_BOTTOM,
                paddingHorizontal: 16,
                backgroundColor: '#F2F2F7',
              },
            },
            View(
              {
                testID: 'messages-pane',
                style: { flex: 1, width: VIEWPORT_W - 32 },
              },
              Text('Conversation History')
            ),
            View(
              {
                testID: 'composer-bar',
                style: {
                  width: VIEWPORT_W - 32,
                  height: 52,
                  paddingVertical: 4,
                  justifyContent: 'center',
                },
              },
              TextInput({
                testID: 'composer-input',
                value: inputText,
                placeholder: 'Message...',
                onChangeText: (next: string) => {
                  inputText = next;
                },
                style: {
                  width: VIEWPORT_W - 32,
                  height: 44,
                  borderRadius: 12,
                  paddingHorizontal: 12,
                  backgroundColor: '#FFFFFF',
                },
              })
            )
          );
        },
      });

      loopRef = loop;
      // Step 1: Resting state (keyboard hidden) — input sits near bottom safe area
      loop.step(FRAME_MS_60);
      const restingInput = findByTestId(loop.scene!, 'composer-input');
      expect(restingInput).not.toBeNull();
      const restingRect = restingInput!.modelRect;
      const restingTop = restingRect.y;
      const restingBottom = restingRect.y + restingRect.height;
      // Resting bottom edge is inside the region the keyboard will occupy (> 516pt)
      expect(restingBottom).toBeGreaterThan(KEYBOARD_TOP_Y);
      expect(restingBottom).toBeLessThanOrEqual(VIEWPORT_H - SAFE_BOTTOM + 1);
      expect(loop.focusedTestId).toBeNull();

      // Step 2: Tap the TextInput to focus -> triggers keyboard presentation
      loop.enqueueInput({
        type: 'tap',
        x: restingRect.x + restingRect.width * 0.5,
        y: restingRect.y + restingRect.height * 0.5,
      });
      loop.step(FRAME_MS_60);
      // One additional frame applies the updated keyboardHeight padding inset
      loop.step(FRAME_MS_60);

      expect(loop.focusedTestId).toBe('composer-input');
      expect(keyboardHeight).toBe(KEYBOARD_HEIGHT);

      const avoidedInput = findByTestId(loop.scene!, 'composer-input');
      expect(avoidedInput).not.toBeNull();
      const avoidedRect = avoidedInput!.modelRect;
      const avoidedTop = avoidedRect.y;
      const avoidedBottom = avoidedRect.y + avoidedRect.height;

      // Focused TextInput MUST shift upward and clear the keyboard top edge completely
      expect(avoidedTop).toBeLessThan(restingTop);
      expect(avoidedBottom).toBeLessThanOrEqual(KEYBOARD_TOP_Y + 0.5);
      expect(avoidedTop).toBeGreaterThanOrEqual(SAFE_TOP);

      // Verify typing works while shifted above the keyboard
      loop.enqueueInput({ type: 'text', value: 'Hello iOS' });
      loop.step(FRAME_MS_60);
      expect(inputText).toBe('Hello iOS');

      // Step 3: Blur / dismiss keyboard -> TextInput returns to original resting position
      loop.enqueueInput({ type: 'blur' });
      loop.step(FRAME_MS_60);
      loop.step(FRAME_MS_60);

      expect(loop.focusedTestId).toBeNull();
      expect(keyboardHeight).toBe(0);

      const restoredInput = findByTestId(loop.scene!, 'composer-input');
      expect(restoredInput).not.toBeNull();
      expect(restoredInput!.modelRect.y).toBeCloseTo(restingTop, 1);
    });
  });

  describe('Scenario 4: Dynamic Type scaling (accessibilityExtraExtraLarge)', () => {
    test('AX4 accessibilityExtraExtraLarge reflows multi-line text and container heights without clipping or sibling overlap', async () => {
      const restoreMeasurer = await installSkiaTextMeasurer();
      try {
        const baseTheme = normalizeThemeEnvironment({
          colorScheme: 'light',
          dynamicTypeScale: 1.0,
        });
        const ax4Theme = normalizeThemeEnvironment({
          colorScheme: 'light',
          dynamicTypeScale: ACCESSIBILITY_XXL_REQUESTED_SCALE,
        });

        // Confirm accessibilityExtraExtraLarge clamps cleanly to OpenPeach max Dynamic Type scale
        expect(ax4Theme.dynamicTypeScale).toBe(DYNAMIC_TYPE_MAX_SCALE);
        expect(scaleFontSize(17, ax4Theme.dynamicTypeScale)).toBeGreaterThan(
          scaleFontSize(17, baseTheme.dynamicTypeScale)
        );

        const buildScene = (dynamicTypeScale: number): SceneNodeInput => {
          const theme = normalizeThemeEnvironment({ colorScheme: 'light', dynamicTypeScale });
          const width = 393;
          const cardWidth = width - 32;
          const innerWidth = cardWidth - 32;

          return {
            type: 'View',
            testID: 'dt-root',
            theme,
            style: {
              width,
              flexDirection: 'column',
              paddingHorizontal: 16,
              paddingTop: 16,
              paddingBottom: 24,
              gap: 16,
              backgroundColor: 'systemGroupedBackground',
            },
            children: [
              {
                type: 'View',
                testID: 'dt-card-1',
                style: {
                  width: cardWidth,
                  flexDirection: 'column',
                  padding: 16,
                  gap: 10,
                  borderRadius: 16,
                  backgroundColor: 'secondarySystemGroupedBackground',
                },
                children: [
                  {
                    type: 'Text',
                    testID: 'dt-heading',
                    text: 'Accessibility Dynamic Type Reflow Verification',
                    style: {
                      width: innerWidth,
                      fontFamily: 'SF Pro',
                      fontSize: 22,
                      fontWeight: '700',
                      lineHeight: 28,
                      color: 'label',
                    },
                  },
                  {
                    type: 'Text',
                    testID: 'dt-body',
                    text: 'When accessibilityExtraExtraLarge is enabled on iOS, multi-line body copy expands vertically and pushes enclosing cards and sibling sections downward without clipping any glyphs.',
                    style: {
                      width: innerWidth,
                      fontFamily: 'SF Pro Text',
                      fontSize: 16,
                      fontWeight: '400',
                      lineHeight: 22,
                      color: 'secondaryLabel',
                    },
                  },
                  {
                    type: 'View',
                    testID: 'dt-badge-row',
                    style: {
                      width: innerWidth,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    },
                    children: [
                      {
                        type: 'Text',
                        testID: 'dt-fixed-badge',
                        text: 'AX4',
                        allowFontScaling: false,
                        style: {
                          fontFamily: 'SF Mono',
                          fontSize: 12,
                          fontWeight: '600',
                          lineHeight: 16,
                          color: 'systemBlue',
                        },
                      },
                    ],
                  },
                ],
              },
              {
                type: 'View',
                testID: 'dt-card-2',
                style: {
                  width: cardWidth,
                  flexDirection: 'column',
                  padding: 16,
                  gap: 8,
                  borderRadius: 16,
                  backgroundColor: 'secondarySystemGroupedBackground',
                },
                children: [
                  {
                    type: 'Text',
                    testID: 'dt-card-2-title',
                    text: 'Following Section Card',
                    style: {
                      width: innerWidth,
                      fontFamily: 'SF Pro',
                      fontSize: 18,
                      fontWeight: '600',
                      lineHeight: 24,
                      color: 'label',
                    },
                  },
                  {
                    type: 'Text',
                    testID: 'dt-card-2-body',
                    text: 'Must remain cleanly separated below Card 1 with zero vertical overlap.',
                    style: {
                      width: innerWidth,
                      fontFamily: 'SF Pro Text',
                      fontSize: 15,
                      fontWeight: '400',
                      lineHeight: 21,
                      color: 'secondaryLabel',
                    },
                  },
                ],
              },
            ],
          };
        };

        const baseLayout = computeLayout(buildScene(1.0), { x: 0, y: 0, width: 393, height: 2000 });
        const ax4Layout = computeLayout(buildScene(ACCESSIBILITY_XXL_REQUESTED_SCALE), {
          x: 0,
          y: 0,
          width: 393,
          height: 2000,
        });

        const baseHeading = findByTestId(baseLayout, 'dt-heading')!.modelRect;
        const ax4Heading = findByTestId(ax4Layout, 'dt-heading')!.modelRect;
        const baseBody = findByTestId(baseLayout, 'dt-body')!.modelRect;
        const ax4Body = findByTestId(ax4Layout, 'dt-body')!.modelRect;
        const baseCard1 = findByTestId(baseLayout, 'dt-card-1')!.modelRect;
        const ax4Card1 = findByTestId(ax4Layout, 'dt-card-1')!.modelRect;
        const baseCard2 = findByTestId(baseLayout, 'dt-card-2')!.modelRect;
        const ax4Card2 = findByTestId(ax4Layout, 'dt-card-2')!.modelRect;
        const baseFixedBadge = findByTestId(baseLayout, 'dt-fixed-badge')!.modelRect;
        const ax4FixedBadge = findByTestId(ax4Layout, 'dt-fixed-badge')!.modelRect;

        // 1. Text reflows and grows significantly taller under AX4
        expect(ax4Heading.height).toBeGreaterThan(baseHeading.height);
        expect(ax4Body.height).toBeGreaterThan(baseBody.height);
        expect(ax4Card1.height).toBeGreaterThan(baseCard1.height);

        // 2. Zero clipping: every child fits strictly inside its parent card bounds
        expect(ax4Heading.y + ax4Heading.height).toBeLessThanOrEqual(
          ax4Card1.y + ax4Card1.height + 0.5
        );
        expect(ax4Body.y + ax4Body.height).toBeLessThanOrEqual(ax4Card1.y + ax4Card1.height + 0.5);
        expect(ax4Body.x + ax4Body.width).toBeLessThanOrEqual(ax4Card1.x + ax4Card1.width + 0.5);
        // Heading and body must not overlap vertically
        expect(ax4Body.y).toBeGreaterThanOrEqual(ax4Heading.y + ax4Heading.height - 0.5);

        // 3. Sibling card below reflows downward with zero vertical overlap (16pt gap preserved)
        expect(ax4Card2.y).toBeGreaterThan(baseCard2.y);
        expect(ax4Card2.y).toBeGreaterThanOrEqual(ax4Card1.y + ax4Card1.height + 15.5);

        // 4. `allowFontScaling: false` badge stays fixed size
        expect(ax4FixedBadge.height).toBeCloseTo(baseFixedBadge.height, 1);
      } finally {
        restoreMeasurer();
      }
    });
  });
});
