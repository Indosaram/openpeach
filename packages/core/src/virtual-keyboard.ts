/**
 * OpenPeach Virtual iOS Software Keyboard
 *
 * Provides:
 * - Realistic iOS portrait (~336pt) / landscape (~216pt) software keyboard geometry
 * - Light & dark theme QWERTY + Numbers layout SceneNodeInput builder (`buildVirtualKeyboardOverlay`)
 * - Hit-testable key testIDs (`ios-kbd-key-a`, `ios-kbd-backspace`, `ios-kbd-return`, `ios-kbd-space`, `ios-kbd-dismiss`, etc.)
 * - Key tap action resolver (`resolveVirtualKeyboardKeyTap`)
 * - Shared global keyboard controller bridging FrameLoop / BrowserRuntime <-> React Native `Keyboard` API
 */

import type { Rect, SceneNodeInput } from './scene.ts';
import type { ColorScheme } from './theme-tokens.ts';

export const IOS_KEYBOARD_PORTRAIT_HEIGHT = 336;
export const IOS_KEYBOARD_LANDSCAPE_HEIGHT = 216;
export const VIRTUAL_KEYBOARD_ROOT_TEST_ID = 'ios-virtual-keyboard';

export type VirtualKeyboardMode = 'letters' | 'numbers';

export interface VirtualKeyboardState {
  visible: boolean;
  height: number;
  frame: Rect;
  shifted: boolean;
  mode: VirtualKeyboardMode;
}

export interface VirtualKeyboardOverlayOptions {
  width: number;
  height: number;
  colorScheme?: ColorScheme;
  shifted?: boolean;
  mode?: VirtualKeyboardMode;
  returnKeyLabel?: string;
  accessoryLabel?: string;
}

export type VirtualKeyboardKeyAction =
  | { type: 'insertText'; text: string }
  | { type: 'backspace' }
  | { type: 'return' }
  | { type: 'dismiss' }
  | { type: 'shift' }
  | { type: 'toggleMode' };

export type KeyboardEventName =
  | 'keyboardWillShow'
  | 'keyboardDidShow'
  | 'keyboardWillHide'
  | 'keyboardDidHide';

export interface KeyboardCoordinates {
  screenX: number;
  screenY: number;
  width: number;
  height: number;
}

export interface KeyboardEventPayload {
  startCoordinates: KeyboardCoordinates;
  endCoordinates: KeyboardCoordinates;
  duration: number;
  easing: 'keyboard';
}

export type KeyboardControllerListener = (
  event: KeyboardEventName,
  payload: KeyboardEventPayload,
  state: VirtualKeyboardState
) => void;

/**
 * Computes realistic iOS software keyboard height in points for a device viewport.
 * Portrait: ~336pt (accessory bar + 4 key rows + home indicator inset).
 * Landscape: ~216pt. Clamped to <= 55% of viewport height on very small screens.
 */
export function computeVirtualKeyboardHeight(
  viewportWidth: number,
  viewportHeight: number
): number {
  const safeW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 393;
  const safeH = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 852;
  const isLandscape = safeW > safeH;
  const base = isLandscape ? IOS_KEYBOARD_LANDSCAPE_HEIGHT : IOS_KEYBOARD_PORTRAIT_HEIGHT;
  return Math.min(base, Math.floor(safeH * 0.55));
}

/**
 * Computes the virtual keyboard frame rect in viewport coordinates.
 * When hidden, sits at `y = viewportHeight` with `height = 0`.
 */
export function computeVirtualKeyboardFrame(
  viewportWidth: number,
  viewportHeight: number,
  visible: boolean
): Rect {
  const safeW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 393;
  const safeH = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 852;
  if (!visible) {
    return { x: 0, y: safeH, width: safeW, height: 0 };
  }
  const kbHeight = computeVirtualKeyboardHeight(safeW, safeH);
  return {
    x: 0,
    y: Math.max(0, safeH - kbHeight),
    width: safeW,
    height: kbHeight,
  };
}

export function isVirtualKeyboardNodeTestId(testID: string | null | undefined): boolean {
  if (!testID) return false;
  return testID === VIRTUAL_KEYBOARD_ROOT_TEST_ID || testID.startsWith('ios-kbd-');
}

const KEY_SYMBOL_MAP: Record<string, string> = {
  dash: '-',
  slash: '/',
  colon: ':',
  semicolon: ';',
  lparen: '(',
  rparen: ')',
  dollar: '$',
  amp: '&',
  at: '@',
  quote: '"',
  dot: '.',
  comma: ',',
  question: '?',
  excl: '!',
  apos: "'",
};

/**
 * Resolves a virtual keyboard node `testID` into a structured key action.
 */
export function resolveVirtualKeyboardKeyTap(
  testID: string | null | undefined,
  options: { shifted?: boolean } = {}
): VirtualKeyboardKeyAction | null {
  if (!testID) return null;
  if (testID === 'ios-kbd-backspace') return { type: 'backspace' };
  if (testID === 'ios-kbd-return') return { type: 'return' };
  if (testID === 'ios-kbd-space') return { type: 'insertText', text: ' ' };
  if (testID === 'ios-kbd-dismiss') return { type: 'dismiss' };
  if (testID === 'ios-kbd-shift') return { type: 'shift' };
  if (testID === 'ios-kbd-mode') return { type: 'toggleMode' };

  if (testID.startsWith('ios-kbd-key-')) {
    const raw = testID.slice('ios-kbd-key-'.length);
    if (!raw) return null;
    if (KEY_SYMBOL_MAP[raw]) {
      return { type: 'insertText', text: KEY_SYMBOL_MAP[raw]! };
    }
    if (raw.length === 1) {
      const ch = /^[a-z]$/i.test(raw)
        ? options.shifted
          ? raw.toUpperCase()
          : raw
        : raw;
      return { type: 'insertText', text: ch };
    }
  }
  return null;
}

interface KeyboardPalette {
  backdrop: string;
  accessoryBg: string;
  accessoryBorder: string;
  accessoryText: string;
  dismissColor: string;
  keyBg: string;
  keyBorder: string;
  keyText: string;
  specialKeyBg: string;
  specialKeyActiveBg: string;
  specialKeyActiveText: string;
  returnKeyBg: string;
  returnKeyText: string;
}

function getKeyboardPalette(colorScheme: ColorScheme): KeyboardPalette {
  if (colorScheme === 'dark') {
    return {
      backdrop: '#1C1C1E',
      accessoryBg: '#2C2C2E',
      accessoryBorder: '#38383A',
      accessoryText: '#AEAEB2',
      dismissColor: '#0A84FF',
      keyBg: '#636366',
      keyBorder: '#3A3A3C',
      keyText: '#FFFFFF',
      specialKeyBg: '#48484A',
      specialKeyActiveBg: '#FFFFFF',
      specialKeyActiveText: '#000000',
      returnKeyBg: '#0A84FF',
      returnKeyText: '#FFFFFF',
    };
  }
  return {
    backdrop: '#D1D3D9',
    accessoryBg: '#ECEEF2',
    accessoryBorder: '#C6C6C8',
    accessoryText: '#6E6E73',
    dismissColor: '#007AFF',
    keyBg: '#FFFFFF',
    keyBorder: '#A8ABB2',
    keyText: '#000000',
    specialKeyBg: '#ACB3BF',
    specialKeyActiveBg: '#FFFFFF',
    specialKeyActiveText: '#000000',
    returnKeyBg: '#007AFF',
    returnKeyText: '#FFFFFF',
  };
}

interface KeySpec {
  testID: string;
  label: string;
  width: number;
  special?: boolean;
  active?: boolean;
  isReturn?: boolean;
  fontSize?: number;
}

const LETTER_ROW_1 = ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'];
const LETTER_ROW_2 = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'];
const LETTER_ROW_3 = ['z', 'x', 'c', 'v', 'b', 'n', 'm'];

const NUMBER_ROW_1: Array<[string, string]> = [
  ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5'],
  ['6', '6'], ['7', '7'], ['8', '8'], ['9', '9'], ['0', '0'],
];
const NUMBER_ROW_2: Array<[string, string]> = [
  ['dash', '-'], ['slash', '/'], ['colon', ':'], ['semicolon', ';'], ['lparen', '('],
  ['rparen', ')'], ['dollar', '$'], ['amp', '&'], ['at', '@'], ['quote', '"'],
];
const NUMBER_ROW_3: Array<[string, string]> = [
  ['dot', '.'], ['comma', ','], ['question', '?'], ['excl', '!'], ['apos', "'"],
];

/**
 * Builds a realistic, hit-testable iOS software keyboard SceneNodeInput anchored
 * at the bottom of the device viewport.
 */
export function buildVirtualKeyboardOverlay(
  options: VirtualKeyboardOverlayOptions
): SceneNodeInput {
  const width = Number.isFinite(options.width) && options.width > 0 ? options.width : 393;
  const height = Number.isFinite(options.height) && options.height > 0 ? options.height : 852;
  const colorScheme: ColorScheme = options.colorScheme === 'dark' ? 'dark' : 'light';
  const shifted = Boolean(options.shifted);
  const mode: VirtualKeyboardMode = options.mode === 'numbers' ? 'numbers' : 'letters';
  const palette = getKeyboardPalette(colorScheme);

  const isLandscape = width > height;
  const kbHeight = computeVirtualKeyboardHeight(width, height);
  const topY = Math.max(0, height - kbHeight);

  const accessoryHeight = isLandscape ? 32 : 42;
  const bottomInset = isLandscape ? 6 : 26;
  const horizontalPad = isLandscape ? 8 : 4;
  const keyGap = isLandscape ? 6 : 6;
  const rowGap = isLandscape ? 6 : 10;
  const usableWidth = Math.max(120, width - horizontalPad * 2);
  const keysAreaHeight = Math.max(100, kbHeight - accessoryHeight - bottomInset - 12);
  const keyHeight = Math.max(28, Math.floor((keysAreaHeight - rowGap * 3) / 4));

  const tenKeyWidth = Math.max(16, Math.floor((usableWidth - keyGap * 9) / 10));
  const specialKeyWidth = Math.max(36, Math.floor(tenKeyWidth * 1.38));

  const makeKeyNode = (spec: KeySpec): SceneNodeInput => {
    const bg = spec.isReturn
      ? palette.returnKeyBg
      : spec.active
        ? palette.specialKeyActiveBg
        : spec.special
          ? palette.specialKeyBg
          : palette.keyBg;
    const textColor = spec.isReturn
      ? palette.returnKeyText
      : spec.active
        ? palette.specialKeyActiveText
        : palette.keyText;
    return {
      type: 'Button',
      testID: spec.testID,
      accessibilityLabel: spec.label,
      onPress: () => {},
      props: {
        virtualKeyboardKey: true,
        accessibilityRole: 'button',
        accessibilityLabel: spec.label,
      },
      style: {
        width: spec.width,
        height: keyHeight,
        borderRadius: 6,
        backgroundColor: bg,
        borderWidth: 1,
        borderColor: palette.keyBorder,
        alignItems: 'center',
        justifyContent: 'center',
      },
      children: [
        {
          type: 'Text',
          text: spec.label,
          style: {
            fontSize: spec.fontSize ?? (spec.special || spec.isReturn ? 15 : 21),
            fontWeight: spec.isReturn ? '600' : '400',
            color: textColor,
            textAlign: 'center',
          },
        },
      ],
    };
  };

  const makeRowNode = (testID: string, keys: KeySpec[]): SceneNodeInput => ({
    type: 'View',
    testID,
    style: {
      width: usableWidth,
      height: keyHeight,
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: keyGap,
    },
    children: keys.map(makeKeyNode),
  });

  const row1Keys: KeySpec[] =
    mode === 'letters'
      ? LETTER_ROW_1.map((k) => ({
          testID: `ios-kbd-key-${k}`,
          label: shifted ? k.toUpperCase() : k,
          width: tenKeyWidth,
        }))
      : NUMBER_ROW_1.map(([id, label]) => ({
          testID: `ios-kbd-key-${id}`,
          label,
          width: tenKeyWidth,
        }));

  const row2Keys: KeySpec[] =
    mode === 'letters'
      ? LETTER_ROW_2.map((k) => ({
          testID: `ios-kbd-key-${k}`,
          label: shifted ? k.toUpperCase() : k,
          width: tenKeyWidth,
        }))
      : NUMBER_ROW_2.map(([id, label]) => ({
          testID: `ios-kbd-key-${id}`,
          label,
          width: tenKeyWidth,
        }));

  const row3Keys: KeySpec[] =
    mode === 'letters'
      ? [
          {
            testID: 'ios-kbd-shift',
            label: '⇧',
            width: specialKeyWidth,
            special: true,
            active: shifted,
            fontSize: 18,
          },
          ...LETTER_ROW_3.map((k) => ({
            testID: `ios-kbd-key-${k}`,
            label: shifted ? k.toUpperCase() : k,
            width: tenKeyWidth,
          })),
          {
            testID: 'ios-kbd-backspace',
            label: '⌫',
            width: specialKeyWidth,
            special: true,
            fontSize: 18,
          },
        ]
      : [
          {
            testID: 'ios-kbd-shift',
            label: '#+=',
            width: specialKeyWidth,
            special: true,
            fontSize: 14,
          },
          ...NUMBER_ROW_3.map(([id, label]) => ({
            testID: `ios-kbd-key-${id}`,
            label,
            width: Math.max(tenKeyWidth, Math.floor((usableWidth - specialKeyWidth * 2 - keyGap * 6) / 5)),
          })),
          {
            testID: 'ios-kbd-backspace',
            label: '⌫',
            width: specialKeyWidth,
            special: true,
            fontSize: 18,
          },
        ];

  const modeKeyW = Math.max(68, Math.floor(usableWidth * 0.22));
  const returnKeyW = Math.max(76, Math.floor(usableWidth * 0.24));
  const spaceKeyW = Math.max(80, usableWidth - modeKeyW - returnKeyW - keyGap * 2);

  const row4Keys: KeySpec[] = [
    {
      testID: 'ios-kbd-mode',
      label: mode === 'letters' ? '123' : 'ABC',
      width: modeKeyW,
      special: true,
      fontSize: 15,
    },
    {
      testID: 'ios-kbd-space',
      label: 'space',
      width: spaceKeyW,
      fontSize: 15,
    },
    {
      testID: 'ios-kbd-return',
      label: options.returnKeyLabel ?? 'return',
      width: returnKeyW,
      isReturn: true,
      fontSize: 15,
    },
  ];

  const accessoryBar: SceneNodeInput = {
    type: 'View',
    testID: 'ios-kbd-accessory-bar',
    style: {
      width,
      height: accessoryHeight,
      backgroundColor: palette.accessoryBg,
      borderBottomWidth: 1,
      borderTopWidth: 1,
      borderColor: palette.accessoryBorder,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 14,
    },
    children: [
      {
        type: 'Text',
        testID: 'ios-kbd-accessory-label',
        text: options.accessoryLabel ?? 'iOS Keyboard',
        style: {
          fontSize: 13,
          color: palette.accessoryText,
        },
      },
      {
        type: 'Button',
        testID: 'ios-kbd-dismiss',
        accessibilityLabel: 'Done',
        onPress: () => {},
        props: {
          virtualKeyboardKey: true,
          accessibilityRole: 'button',
          accessibilityLabel: 'Done',
        },
        style: {
          width: 60,
          height: accessoryHeight - 8,
          alignItems: 'center',
          justifyContent: 'center',
        },
        children: [
          {
            type: 'Text',
            text: 'Done',
            style: {
              fontSize: 16,
              fontWeight: '600',
              color: palette.dismissColor,
            },
          },
        ],
      },
    ],
  };

  return {
    type: 'View',
    testID: VIRTUAL_KEYBOARD_ROOT_TEST_ID,
    trapsHitTest: true,
    onPress: () => {},
    props: {
      virtualKeyboardOverlay: true,
    },
    style: {
      position: 'absolute',
      left: 0,
      top: topY,
      width,
      height: kbHeight,
      backgroundColor: palette.backdrop,
      flexDirection: 'column',
      alignItems: 'center',
      zIndex: 9999,
    },
    children: [
      accessoryBar,
      {
        type: 'View',
        testID: 'ios-kbd-keys-container',
        style: {
          width,
          height: kbHeight - accessoryHeight,
          paddingTop: 8,
          paddingBottom: bottomInset,
          paddingHorizontal: horizontalPad,
          flexDirection: 'column',
          alignItems: 'center',
          gap: rowGap,
        },
        children: [
          makeRowNode('ios-kbd-row-1', row1Keys),
          makeRowNode('ios-kbd-row-2', row2Keys),
          makeRowNode('ios-kbd-row-3', row3Keys),
          makeRowNode('ios-kbd-row-4', row4Keys),
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Shared VirtualKeyboardController (FrameLoop / BrowserRuntime <-> RN Keyboard)
// ---------------------------------------------------------------------------

export class VirtualKeyboardController {
  private _state: VirtualKeyboardState = {
    visible: false,
    height: 0,
    frame: { x: 0, y: 852, width: 393, height: 0 },
    shifted: false,
    mode: 'letters',
  };
  private _listeners = new Set<KeyboardControllerListener>();
  private _dismissHandler: (() => void) | null = null;

  getState(): VirtualKeyboardState {
    return {
      ...this._state,
      frame: { ...this._state.frame },
    };
  }

  isVisible(): boolean {
    return this._state.visible;
  }

  getMetrics(): KeyboardCoordinates | undefined {
    if (!this._state.visible) return undefined;
    return {
      screenX: this._state.frame.x,
      screenY: this._state.frame.y,
      width: this._state.frame.width,
      height: this._state.frame.height,
    };
  }

  setDismissHandler(handler: (() => void) | null): void {
    this._dismissHandler = handler;
  }

  notifyShow(
    viewportWidth: number,
    viewportHeight: number,
    dismissHandler?: () => void
  ): KeyboardEventPayload {
    if (dismissHandler !== undefined) {
      this._dismissHandler = dismissHandler;
    }
    const prevFrame = this._state.visible
      ? { ...this._state.frame }
      : computeVirtualKeyboardFrame(viewportWidth, viewportHeight, false);
    const nextFrame = computeVirtualKeyboardFrame(viewportWidth, viewportHeight, true);
    const wasVisible = this._state.visible;

    this._state = {
      ...this._state,
      visible: true,
      height: nextFrame.height,
      frame: nextFrame,
    };

    const payload: KeyboardEventPayload = {
      startCoordinates: {
        screenX: prevFrame.x,
        screenY: prevFrame.y,
        width: prevFrame.width,
        height: prevFrame.height,
      },
      endCoordinates: {
        screenX: nextFrame.x,
        screenY: nextFrame.y,
        width: nextFrame.width,
        height: nextFrame.height,
      },
      duration: 250,
      easing: 'keyboard',
    };

    if (!wasVisible || prevFrame.height !== nextFrame.height) {
      this._emit('keyboardWillShow', payload);
      this._emit('keyboardDidShow', payload);
    }
    return payload;
  }

  notifyHide(viewportWidth: number, viewportHeight: number): KeyboardEventPayload {
    const prevFrame = { ...this._state.frame };
    const nextFrame = computeVirtualKeyboardFrame(viewportWidth, viewportHeight, false);
    const wasVisible = this._state.visible;

    this._state = {
      ...this._state,
      visible: false,
      height: 0,
      frame: nextFrame,
      shifted: false,
    };

    const payload: KeyboardEventPayload = {
      startCoordinates: {
        screenX: prevFrame.x,
        screenY: prevFrame.y,
        width: prevFrame.width,
        height: prevFrame.height,
      },
      endCoordinates: {
        screenX: nextFrame.x,
        screenY: nextFrame.y,
        width: nextFrame.width,
        height: nextFrame.height,
      },
      duration: 250,
      easing: 'keyboard',
    };

    if (wasVisible) {
      this._emit('keyboardWillHide', payload);
      this._emit('keyboardDidHide', payload);
    }
    return payload;
  }

  dismiss(): void {
    if (this._dismissHandler) {
      this._dismissHandler();
    } else if (this._state.visible) {
      this.notifyHide(this._state.frame.width || 393, this._state.frame.y + this._state.frame.height || 852);
    }
  }

  subscribe(listener: KeyboardControllerListener): () => void {
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  reset(): void {
    this._state = {
      visible: false,
      height: 0,
      frame: { x: 0, y: 852, width: 393, height: 0 },
      shifted: false,
      mode: 'letters',
    };
    this._dismissHandler = null;
  }

  private _emit(event: KeyboardEventName, payload: KeyboardEventPayload): void {
    const snapshot = this.getState();
    for (const listener of Array.from(this._listeners)) {
      listener(event, payload, snapshot);
    }
  }
}

export const globalVirtualKeyboardController = new VirtualKeyboardController();
