import { afterEach, describe, expect, test } from 'bun:test';
import {
  DEVICE_PRESETS,
  FrameLoop,
  IOS_KEYBOARD_LANDSCAPE_HEIGHT,
  IOS_KEYBOARD_PORTRAIT_HEIGHT,
  VIRTUAL_KEYBOARD_ROOT_TEST_ID,
  buildVirtualKeyboardOverlay,
  computeVirtualKeyboardHeight,
  findByTestId,
  globalVirtualKeyboardController,
  resolveVirtualKeyboardKeyTap,
  type KeyboardEventPayload,
} from '../../core/src/index.ts';
import {
  Keyboard,
  KeyboardAvoidingView,
  Text,
  TextInput,
  View,
} from '../../react-native/src/index.ts';
import { createBrowserC1ShowcaseRuntime } from '../../web/src/browser-runtime.ts';

const IPHONE_PRESET = DEVICE_PRESETS['iphone-17-pro'];
const VIEWPORT_W = IPHONE_PRESET.width; // 402pt
const VIEWPORT_H = IPHONE_PRESET.height; // 874pt
const SAFE_TOP = IPHONE_PRESET.safeArea.top;
const SAFE_BOTTOM = IPHONE_PRESET.safeArea.bottom;
const KEYBOARD_HEIGHT = IOS_KEYBOARD_PORTRAIT_HEIGHT; // 336pt
const KEYBOARD_TOP_Y = VIEWPORT_H - KEYBOARD_HEIGHT; // 538pt
const FRAME_MS = 16.6667;

function buildBottomComposerLoop(options: {
  behavior?: 'padding' | 'height' | 'position';
  enabled?: boolean;
  keyboardVerticalOffset?: number;
  virtualKeyboardOverlay?: boolean;
}) {
  let inputText = '';
  const loop = new FrameLoop({
    profile: 'iphone-17-pro',
    virtualKeyboardOverlay: options.virtualKeyboardOverlay ?? false,
    renderRoot: () =>
      // ZERO manual paddingBottom keyboard calculation in the app!
      KeyboardAvoidingView(
        {
          testID: 'kav-root',
          behavior: options.behavior ?? 'padding',
          enabled: options.enabled ?? true,
          keyboardVerticalOffset: options.keyboardVerticalOffset ?? 0,
          style: {
            width: VIEWPORT_W,
            height: VIEWPORT_H,
            flexDirection: 'column',
            justifyContent: 'space-between',
            paddingTop: SAFE_TOP,
            paddingBottom: SAFE_BOTTOM,
            paddingHorizontal: 16,
            backgroundColor: '#F2F2F7',
          },
        },
        View(
          { testID: 'messages-pane', style: { flex: 1, width: VIEWPORT_W - 32 } },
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
      ),
  });
  return { loop, getText: () => inputText };
}

afterEach(() => {
  Keyboard.removeAllListeners();
  globalVirtualKeyboardController.reset();
});

describe('Goal G2: Virtual iOS Keyboard & Automatic Layout Avoidance E2E', () => {
  describe('Core virtual-keyboard layout model & key resolver', () => {
    test('builds portrait (336pt) and landscape (216pt) overlays in light and dark themes', () => {
      expect(computeVirtualKeyboardHeight(393, 852)).toBe(IOS_KEYBOARD_PORTRAIT_HEIGHT);
      expect(computeVirtualKeyboardHeight(852, 393)).toBe(IOS_KEYBOARD_LANDSCAPE_HEIGHT);

      const lightOverlay = buildVirtualKeyboardOverlay({
        width: 393,
        height: 852,
        colorScheme: 'light',
      });
      expect(lightOverlay.testID).toBe(VIRTUAL_KEYBOARD_ROOT_TEST_ID);
      expect(lightOverlay.style?.height).toBe(IOS_KEYBOARD_PORTRAIT_HEIGHT);
      expect(lightOverlay.style?.top).toBe(852 - IOS_KEYBOARD_PORTRAIT_HEIGHT);
      expect(lightOverlay.style?.backgroundColor).toBe('#D1D3D9');

      const darkOverlay = buildVirtualKeyboardOverlay({
        width: 852,
        height: 393,
        colorScheme: 'dark',
      });
      expect(darkOverlay.style?.height).toBe(IOS_KEYBOARD_LANDSCAPE_HEIGHT);
      expect(darkOverlay.style?.top).toBe(393 - IOS_KEYBOARD_LANDSCAPE_HEIGHT);
      expect(darkOverlay.style?.backgroundColor).toBe('#1C1C1E');
    });

    test('resolveVirtualKeyboardKeyTap maps letter, shift, space, backspace, return, and dismiss keys', () => {
      expect(resolveVirtualKeyboardKeyTap('ios-kbd-key-a')).toEqual({ type: 'insertText', text: 'a' });
      expect(resolveVirtualKeyboardKeyTap('ios-kbd-key-h', { shifted: true })).toEqual({
        type: 'insertText',
        text: 'H',
      });
      expect(resolveVirtualKeyboardKeyTap('ios-kbd-space')).toEqual({ type: 'insertText', text: ' ' });
      expect(resolveVirtualKeyboardKeyTap('ios-kbd-backspace')).toEqual({ type: 'backspace' });
      expect(resolveVirtualKeyboardKeyTap('ios-kbd-return')).toEqual({ type: 'return' });
      expect(resolveVirtualKeyboardKeyTap('ios-kbd-dismiss')).toEqual({ type: 'dismiss' });
      expect(resolveVirtualKeyboardKeyTap('ios-kbd-shift')).toEqual({ type: 'shift' });
      expect(resolveVirtualKeyboardKeyTap('ios-kbd-mode')).toEqual({ type: 'toggleMode' });
      expect(resolveVirtualKeyboardKeyTap('some-other-node')).toBeNull();
    });
  });

  describe('(a) RN KeyboardAvoidingView automatic avoidance (zero manual paddingBottom)', () => {
    for (const behavior of ['padding', 'height', 'position'] as const) {
      test(`behavior="${behavior}" automatically shifts bottom-anchored TextInput above keyboard top on tap-focus`, () => {
        const { loop } = buildBottomComposerLoop({ behavior });
        loop.step(FRAME_MS);

        const resting = findByTestId(loop.scene!, 'composer-input')!;
        const restingTop = resting.modelRect.y;
        const restingBottom = resting.modelRect.y + resting.modelRect.height;
        expect(restingBottom).toBeGreaterThan(KEYBOARD_TOP_Y);
        expect(loop.keyboardVisible).toBe(false);
        expect(loop.keyboardHeight).toBe(0);

        // Tap TextInput to focus
        loop.enqueueInput({
          type: 'tap',
          x: resting.modelRect.x + resting.modelRect.width / 2,
          y: resting.modelRect.y + resting.modelRect.height / 2,
        });
        loop.step(FRAME_MS);

        expect(loop.focusedTestId).toBe('composer-input');
        expect(loop.keyboardVisible).toBe(true);
        expect(loop.keyboardHeight).toBe(KEYBOARD_HEIGHT);
        expect(loop.keyboardFrame).toEqual({
          x: 0,
          y: KEYBOARD_TOP_Y,
          width: VIEWPORT_W,
          height: KEYBOARD_HEIGHT,
        });

        const avoided = findByTestId(loop.scene!, 'composer-input')!;
        const avoidedTop = avoided.modelRect.y;
        const avoidedBottom = avoided.modelRect.y + avoided.modelRect.height;
        expect(avoidedTop).toBeLessThan(restingTop);
        expect(avoidedBottom).toBeLessThanOrEqual(KEYBOARD_TOP_Y + 0.5);

        // Blur restores resting layout
        loop.enqueueInput({ type: 'blur' });
        loop.step(FRAME_MS);
        expect(loop.keyboardVisible).toBe(false);
        const restored = findByTestId(loop.scene!, 'composer-input')!;
        expect(restored.modelRect.y).toBeCloseTo(restingTop, 1);
      });
    }

    test('enabled=false keeps TextInput at resting position when keyboard shows', () => {
      const { loop } = buildBottomComposerLoop({ behavior: 'padding', enabled: false });
      loop.step(FRAME_MS);

      const resting = findByTestId(loop.scene!, 'composer-input')!;
      const restingTop = resting.modelRect.y;

      loop.enqueueInput({
        type: 'tap',
        x: resting.modelRect.x + resting.modelRect.width / 2,
        y: resting.modelRect.y + resting.modelRect.height / 2,
      });
      loop.step(FRAME_MS);

      expect(loop.keyboardVisible).toBe(true);
      const afterFocus = findByTestId(loop.scene!, 'composer-input')!;
      expect(afterFocus.modelRect.y).toBeCloseTo(restingTop, 1);
    });

    test('keyboardVerticalOffset shifts TextInput higher by the requested offset', () => {
      const { loop: baseLoop } = buildBottomComposerLoop({
        behavior: 'padding',
        keyboardVerticalOffset: 0,
      });
      const { loop: offsetLoop } = buildBottomComposerLoop({
        behavior: 'padding',
        keyboardVerticalOffset: 40,
      });

      baseLoop.step(FRAME_MS);
      offsetLoop.step(FRAME_MS);

      const baseRest = findByTestId(baseLoop.scene!, 'composer-input')!;
      const offsetRest = findByTestId(offsetLoop.scene!, 'composer-input')!;

      baseLoop.enqueueInput({
        type: 'tap',
        x: baseRest.modelRect.x + baseRest.modelRect.width / 2,
        y: baseRest.modelRect.y + baseRest.modelRect.height / 2,
      });
      offsetLoop.enqueueInput({
        type: 'tap',
        x: offsetRest.modelRect.x + offsetRest.modelRect.width / 2,
        y: offsetRest.modelRect.y + offsetRest.modelRect.height / 2,
      });
      baseLoop.step(FRAME_MS);
      offsetLoop.step(FRAME_MS);

      const baseAvoided = findByTestId(baseLoop.scene!, 'composer-input')!;
      const offsetAvoided = findByTestId(offsetLoop.scene!, 'composer-input')!;
      expect(baseAvoided.modelRect.y - offsetAvoided.modelRect.y).toBeCloseTo(40, 1);
    });
  });

  describe('(b) RN Keyboard.addListener, metrics, and Keyboard.dismiss()', () => {
    test('fires keyboardWillShow/keyboardDidShow with accurate endCoordinates and restores on Keyboard.dismiss()', () => {
      const events: Array<{ name: string; payload: KeyboardEventPayload }> = [];
      const subWillShow = Keyboard.addListener('keyboardWillShow', (e) =>
        events.push({ name: 'keyboardWillShow', payload: e })
      );
      const subDidShow = Keyboard.addListener('keyboardDidShow', (e) =>
        events.push({ name: 'keyboardDidShow', payload: e })
      );
      const subWillHide = Keyboard.addListener('keyboardWillHide', (e) =>
        events.push({ name: 'keyboardWillHide', payload: e })
      );
      const subDidHide = Keyboard.addListener('keyboardDidHide', (e) =>
        events.push({ name: 'keyboardDidHide', payload: e })
      );

      const { loop } = buildBottomComposerLoop({ behavior: 'padding' });
      loop.step(FRAME_MS);
      const resting = findByTestId(loop.scene!, 'composer-input')!;
      const restingTop = resting.modelRect.y;

      expect(Keyboard.isVisible()).toBe(false);
      expect(Keyboard.metrics()).toBeUndefined();

      // Tap to focus -> triggers keyboardWillShow + keyboardDidShow
      loop.enqueueInput({
        type: 'tap',
        x: resting.modelRect.x + resting.modelRect.width / 2,
        y: resting.modelRect.y + resting.modelRect.height / 2,
      });
      loop.step(FRAME_MS);

      expect(Keyboard.isVisible()).toBe(true);
      expect(Keyboard.metrics()).toEqual({
        screenX: 0,
        screenY: KEYBOARD_TOP_Y,
        width: VIEWPORT_W,
        height: KEYBOARD_HEIGHT,
      });
      expect(events.map((e) => e.name)).toEqual(['keyboardWillShow', 'keyboardDidShow']);
      expect(events[0]!.payload.endCoordinates.height).toBe(KEYBOARD_HEIGHT);
      expect(events[1]!.payload.endCoordinates.screenY).toBe(KEYBOARD_TOP_Y);

      // Keyboard.dismiss() hides keyboard and restores resting layout
      Keyboard.dismiss();
      loop.step(FRAME_MS);

      expect(Keyboard.isVisible()).toBe(false);
      expect(Keyboard.metrics()).toBeUndefined();
      expect(loop.focusedTestId).toBeNull();
      expect(events.map((e) => e.name)).toEqual([
        'keyboardWillShow',
        'keyboardDidShow',
        'keyboardWillHide',
        'keyboardDidHide',
      ]);

      const restored = findByTestId(loop.scene!, 'composer-input')!;
      expect(restored.modelRect.y).toBeCloseTo(restingTop, 1);

      subWillShow.remove();
      subDidShow.remove();
      subWillHide.remove();
      subDidHide.remove();
    });

    test('FrameLoop with virtualKeyboardOverlay renders keys and handles virtual key taps + dismiss', () => {
      const { loop, getText } = buildBottomComposerLoop({
        behavior: 'padding',
        virtualKeyboardOverlay: true,
      });
      loop.step(FRAME_MS);
      expect(findByTestId(loop.scene!, VIRTUAL_KEYBOARD_ROOT_TEST_ID)).toBeNull();

      const input = findByTestId(loop.scene!, 'composer-input')!;
      loop.enqueueInput({
        type: 'tap',
        x: input.modelRect.x + input.modelRect.width / 2,
        y: input.modelRect.y + input.modelRect.height / 2,
      });
      loop.step(FRAME_MS);

      expect(findByTestId(loop.scene!, VIRTUAL_KEYBOARD_ROOT_TEST_ID)).not.toBeNull();

      const tapNode = (testID: string) => {
        const node = findByTestId(loop.scene!, testID);
        expect(node).not.toBeNull();
        loop.enqueueInput({
          type: 'tap',
          x: node!.modelRect.x + node!.modelRect.width / 2,
          y: node!.modelRect.y + node!.modelRect.height / 2,
        });
        loop.step(FRAME_MS);
      };

      tapNode('ios-kbd-shift');
      tapNode('ios-kbd-key-h');
      tapNode('ios-kbd-key-i');
      expect(getText()).toBe('Hi');

      tapNode('ios-kbd-backspace');
      expect(getText()).toBe('H');

      tapNode('ios-kbd-dismiss');
      expect(loop.keyboardVisible).toBe(false);
      expect(findByTestId(loop.scene!, VIRTUAL_KEYBOARD_ROOT_TEST_ID)).toBeNull();
    });
  });

  describe('(c) Browser simulator virtual iOS keyboard overlay & key taps', () => {
    test('renders virtual keyboard on TextInput focus, types "Hi" via key taps, and dismisses via Done', async () => {
      const runtime = await createBrowserC1ShowcaseRuntime({ device: 'iphone-17-pro' });
      const initial = runtime.render();
      expect(initial.state.keyboardVisible).toBe(false);
      expect(findByTestId(initial.scene, VIRTUAL_KEYBOARD_ROOT_TEST_ID)).toBeNull();

      // Tap search TextInput to focus -> virtual iOS keyboard pops up
      const searchNode = findByTestId(initial.scene, 'c1-search-input');
      expect(searchNode).not.toBeNull();
      let frame = runtime.handleTap(
        searchNode!.modelRect.x + searchNode!.modelRect.width / 2,
        searchNode!.modelRect.y + searchNode!.modelRect.height / 2
      )!;
      expect(frame.state.inputFocused).toBe(true);
      expect(frame.state.keyboardVisible).toBe(true);
      expect(frame.state.keyboardHeight).toBe(IOS_KEYBOARD_PORTRAIT_HEIGHT);

      const kbdOverlay = findByTestId(frame.scene, VIRTUAL_KEYBOARD_ROOT_TEST_ID);
      expect(kbdOverlay).not.toBeNull();
      expect(kbdOverlay!.modelRect.height).toBe(IOS_KEYBOARD_PORTRAIT_HEIGHT);

      const tapKey = (testID: string) => {
        const keyNode = findByTestId(frame.scene, testID);
        expect(keyNode).not.toBeNull();
        frame = runtime.handleTap(
          keyNode!.modelRect.x + keyNode!.modelRect.width / 2,
          keyNode!.modelRect.y + keyNode!.modelRect.height / 2
        )!;
      };

      // Tap Shift + 'h' + 'i' -> types "Hi"
      tapKey('ios-kbd-shift');
      tapKey('ios-kbd-key-h');
      tapKey('ios-kbd-key-i');
      expect(frame.state.searchText).toBe('Hi');
      expect(frame.state.keyboardVisible).toBe(true);

      // Tap Done/Dismiss -> hides virtual keyboard
      tapKey('ios-kbd-dismiss');
      expect(frame.state.inputFocused).toBe(false);
      expect(frame.state.keyboardVisible).toBe(false);
      expect(findByTestId(frame.scene, VIRTUAL_KEYBOARD_ROOT_TEST_ID)).toBeNull();
    });
  });
});
