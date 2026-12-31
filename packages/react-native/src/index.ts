/**
 * @openpeach/react-native — Clean-room React Native + NativeModules SDK
 *
 * Emits OpenPeach Scene IR nodes directly compatible with `@openpeach/core`
 * (computeLayout, hitTest, findByTestId, buildAccessibilityTree, stepSpring).
 */

import React from 'react';

// React Native / Metro always defines `__DEV__` on the global object.
if (typeof (globalThis as Record<string, unknown>).__DEV__ === 'undefined') {
  (globalThis as Record<string, unknown>).__DEV__ = false;
}
import {
  buildIOSAlertDialog,
  buildIOSBackdrop,
  buildIOSSheetCard,
  type IOSAlertButtonSpec,
} from '../../core/src/ios-chrome.ts';
import {
  globalVirtualKeyboardController,
  type KeyboardCoordinates,
  type KeyboardEventName,
  type KeyboardEventPayload,
} from '../../core/src/virtual-keyboard.ts';
import type {
  KeyboardAvoidingConfig,
  SceneNodeInput,
  SceneNodeProps,
  VectorDrawList,
  VirtualizationMetadata,
} from '../../core/src/scene.ts';
import { computeVirtualWindow } from '../../core/src/scroll-physics.ts';
import type { GestureDescriptor, GestureRunner } from './runtime/gesture-handler.ts';
import {
  clampDynamicTypeScale,
  getThemeTokens,
  type ColorScheme,
  type ThemeEnvironment,
} from '../../core/src/theme-tokens.ts';
import { Linking } from './runtime/expo-core.ts';
import {
  AnimatedEvent,
  AnimatedInterpolation,
  AnimatedNode,
  AnimatedValue,
  AnimatedValueXY,
  add,
  attachNativeEvent,
  createAnimatedComponent,
  decay,
  delay,
  diffClamp,
  divide,
  event,
  forkEvent,
  loop,
  modulo,
  multiply,
  parallel,
  resolveAnimatedProps,
  sequence,
  setAnimatedInteractionHooks,
  spring,
  stagger,
  subtract,
  timing,
  unforkEvent,
} from './runtime/animated-driver.ts';

export {
  AnimatedNode,
  AnimatedValue,
  Easing,
  createManualFrameDriver,
  setAnimationFrameDriver,
  getAnimationFrameDriver,
  type AnimationFrameDriver,
  type ManualFrameDriver,
  type CompositeAnimation,
  type EndResult,
} from './runtime/animated-driver.ts';
import {
  DEFAULT_DEVICE_PRESET_ID,
  IOS_SWITCH_MEASUREMENT,
  resolveDevicePreset,
  type SafeAreaInsets,
} from '../../core/src/device-presets.ts';

/**
 * Returns true when invoked inside an active React Fiber render pass
 * (`react-reconciler`), false when called directly as a legacy SceneNode builder.
 */
/** Safe-area insets of the default device profile (`iphone-17-pro`), used by `SafeAreaView`. */
export const DEFAULT_SAFE_AREA_INSETS: SafeAreaInsets = Object.freeze({
  ...resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID).safeArea,
});

/**
 * Safe-area insets that apply to the subtree, like UIKit's per-view `safeAreaInsets`: the root
 * provides the device's, and a container such as a tab bar controller raises them for its content.
 */
export const SafeAreaInsetsContext = React.createContext<SafeAreaInsets>(DEFAULT_SAFE_AREA_INSETS);

function isInsideReactRender(): boolean {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: {
        H?: { useState?: (...args: unknown[]) => unknown } | null;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const dispatcher = internals?.H;
  if (!dispatcher || typeof dispatcher.useState !== 'function') {
    return false;
  }
  return dispatcher.useState.name !== 'throwInvalidHookError';
}

export interface SceneStyle {
  flexDirection?: 'row' | 'column';
  flex?: number;
  width?: number;
  height?: number;
  padding?: number;
  paddingTop?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  paddingRight?: number;
  paddingHorizontal?: number;
  paddingVertical?: number;
  gap?: number;
  alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch';
  alignSelf?: 'auto' | 'flex-start' | 'center' | 'flex-end' | 'stretch';
  justifyContent?: 'flex-start' | 'center' | 'flex-end' | 'space-between' | 'space-around';
  backgroundColor?: string;
  color?: string;
  fontSize?: number;
  fontWeight?: string | number;
  lineHeight?: number;
  borderRadius?: number;
  borderColor?: string;
  borderWidth?: number;
  overflow?: 'visible' | 'hidden';
  position?: 'relative' | 'absolute';
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
  zIndex?: number;
  translateX?: number;
  translateY?: number;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  rotate?: number;
  opacity?: number;
  transform?: Array<Record<string, number | string>>;
  [key: string]: unknown;
}

export type StyleProp<T = SceneStyle> =
  | T
  | false
  | null
  | undefined
  | ReadonlyArray<StyleProp<T>>;

export interface SceneNode {
  type: 'View' | 'Text' | 'Button' | 'TextInput' | 'ScrollView' | 'Image';
  key?: string;
  testID?: string;
  text?: string;
  placeholder?: string;
  imagePath?: string;
  imageBase64?: string;
  imageBytes?: Uint8Array;
  contentMode?: 'cover' | 'contain' | 'fill';
  svgPath?: string;
  vectorDrawList?: VectorDrawList;
  props?: SceneNodeProps;
  /**
   * Set on a `SafeAreaView`: the window's safe-area insets. Like RCTSafeAreaView, its padding is
   * the part of those insets its own frame overlaps (resolved after layout), not its style padding.
   */
  safeAreaWindowInsets?: SafeAreaInsets;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  scrollOffset?: number;
  virtualization?: VirtualizationMetadata;
  disabled?: boolean;
  trapsHitTest?: boolean;
  overlayRole?: 'backdrop' | 'modal' | 'sheet' | 'alert';
  onPress?: () => void;
  onPressIn?: () => void;
  onPressOut?: () => void;
  onLongPress?: (event?: any) => void;
  onPanStart?: (event: any) => void;
  onPanMove?: (event: any) => void;
  onPanEnd?: (event: any) => void;
  onSwipe?: (event: any) => void;
  onChangeText?: (text: string) => void;
  onScroll?: (offset: number) => void;
  /** Gesture attached via `GestureDetector` (react-native-gesture-handler bridge). */
  gesture?: GestureDescriptor | GestureRunner;
  style: SceneStyle;
  children: SceneNode[];
  // Mirrors core `SceneNodeInput` so RN trees can be laid out and hit-tested directly.
  [key: string]: unknown;
}

export type SceneChild = SceneNode | string | number | boolean | null | undefined | SceneChild[];

function normalizeChildren(children: SceneChild[]): SceneNode[] {
  const result: SceneNode[] = [];
  for (const child of children) {
    if (child == null || typeof child === 'boolean') continue;
    if (Array.isArray(child)) {
      result.push(...normalizeChildren(child));
    } else if (typeof child === 'string' || typeof child === 'number') {
      result.push(Text(String(child)));
    } else {
      result.push(child);
    }
  }
  return result;
}

function resolveAnimatedValue(val: unknown): unknown {
  if (val instanceof AnimatedNode) {
    return val.__getValue();
  }
  return val;
}

function resolveStyle(style?: StyleProp<AnimatedSceneStyle>): SceneStyle {
  const flat = flattenStyleProp(style);
  const resolved: SceneStyle = {};
  for (const [k, v] of Object.entries(flat)) {
    resolved[k] = resolveAnimatedValue(v);
  }
  return resolved;
}

// ============================================================================
// StyleSheet
// ============================================================================

export type NamedStyles<T> = { [P in keyof T]: SceneStyle };

const DEFAULT_PIXEL_RATIO = resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID).scale;

const ABSOLUTE_FILL = Object.freeze({
  position: 'absolute' as const,
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
});

export const StyleSheet = {
  // React Native: `PixelRatio.roundToNearestPixel(0.4)`, or one physical pixel when that rounds to 0.
  hairlineWidth:
    Math.round(0.4 * DEFAULT_PIXEL_RATIO) / DEFAULT_PIXEL_RATIO || 1 / DEFAULT_PIXEL_RATIO,

  absoluteFillObject: ABSOLUTE_FILL,
  // RN registers absoluteFillObject as a style; here a style is its object.
  absoluteFill: ABSOLUTE_FILL,

  /** Two styles as one: the pair, or whichever one is set (StyleSheet.compose). */
  compose<S>(style1: StyleProp<S> | null | undefined, style2: StyleProp<S> | null | undefined): StyleProp<S> | null | undefined {
    if (style1 != null && style2 != null) return [style1, style2] as unknown as StyleProp<S>;
    return style1 != null ? style1 : style2;
  },

  create<T extends NamedStyles<T>>(styles: T): Readonly<T> {
    const frozen: Record<string, SceneStyle> = {};
    for (const key of Object.keys(styles) as Array<keyof T>) {
      frozen[key as string] = Object.freeze({ ...styles[key] });
    }
    return Object.freeze(frozen) as Readonly<T>;
  },

  flatten(style?: StyleProp<SceneStyle>): SceneStyle {
    return flattenStyleProp(style);
  },
};

/**
 * Style accepted by `Animated.*` components: every numeric field may also carry an
 * `Animated.Value`, which is read when the style is resolved (and by the reconciler).
 */
export type AnimatedSceneStyle = {
  [K in keyof SceneStyle]: number extends NonNullable<SceneStyle[K]>
    ? SceneStyle[K] | AnimatedNode
    : SceneStyle[K];
};

function flattenStyleProp<S extends object>(style: StyleProp<S> | undefined): Partial<S> {
  if (!style) return {};
  if (!Array.isArray(style)) {
    return { ...(style as S) };
  }
  const merged: Partial<S> = {};
  for (const item of style) {
    if (!item) continue;
    Object.assign(merged, flattenStyleProp<S>(item));
  }
  return merged;
}

// ============================================================================
// Core React Native Primitives -> OpenPeach Scene IR
// ============================================================================

export interface ViewProps {
  key?: string;
  testID?: string;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  onLongPress?: (event?: any) => void;
  onPanStart?: (event: any) => void;
  onPanMove?: (event: any) => void;
  onPanEnd?: (event: any) => void;
  onSwipe?: (event: any) => void;
  style?: StyleProp<SceneStyle>;
  children?: SceneChild;
}

export function View(props: ViewProps = {}, ...children: SceneChild[]): SceneNode {
  return buildView(props, children);
}

function buildView(props: ViewProps, children: SceneChild[]): SceneNode {
  if (isInsideReactRender()) {
    return React.createElement('View', props as Record<string, unknown>) as unknown as SceneNode;
  }
  const allChildren =
    props.children !== undefined ? [props.children, ...children] : children;
  return {
    type: 'View',
    key: props.key,
    testID: props.testID,
    accessibilityRole: props.accessibilityRole,
    accessibilityLabel: props.accessibilityLabel,
    onLongPress: props.onLongPress,
    onPanStart: props.onPanStart,
    onPanMove: props.onPanMove,
    onPanEnd: props.onPanEnd,
    onSwipe: props.onSwipe,
    style: {
      flexDirection: 'column',
      ...resolveStyle(props.style),
    },
    children: normalizeChildren(allChildren),
  };
}

export interface TextProps {
  key?: string;
  testID?: string;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  allowFontScaling?: boolean;
  maxFontSizeMultiplier?: number | null;
  numberOfLines?: number;
  ellipsizeMode?: 'head' | 'middle' | 'tail' | 'clip';
  style?: StyleProp<SceneStyle>;
  children?: string | number | Array<string | number>;
}

function applyDynamicTypeToStyle(
  style: SceneStyle,
  allowFontScaling?: boolean,
  maxFontSizeMultiplier?: number | null,
): SceneStyle {
  if (allowFontScaling === false) return style;
  let scale = activeDynamicTypeScale;
  if (
    typeof maxFontSizeMultiplier === 'number' &&
    Number.isFinite(maxFontSizeMultiplier) &&
    maxFontSizeMultiplier >= 1
  ) {
    scale = Math.min(scale, maxFontSizeMultiplier);
  }
  if (Math.abs(scale - 1) <= 1e-6) return style;
  const baseFontSize = typeof style.fontSize === 'number' && style.fontSize > 0 ? style.fontSize : 14;
  const next: SceneStyle = {
    ...style,
    fontSize: Math.round(baseFontSize * scale * 100) / 100,
  };
  if (typeof style.lineHeight === 'number' && style.lineHeight > 0) {
    next.lineHeight = Math.round(style.lineHeight * scale * 100) / 100;
  }
  return next;
}

export function Text(
  propsOrContent: TextProps | string | number = '',
  // Content-first calls pass TextProps after the text: Text('Hi', { testID }).
  ...rest: Array<SceneChild | TextProps>
): SceneNode {
  if (isInsideReactRender()) {
    if (typeof propsOrContent === 'object' && propsOrContent !== null) {
      const tp = propsOrContent as TextProps;
      if (activeDynamicTypeScale !== 1 && tp.allowFontScaling !== false) {
        const flat = resolveStyle(tp.style);
        const scaled = applyDynamicTypeToStyle(flat, tp.allowFontScaling, tp.maxFontSizeMultiplier);
        return React.createElement('Text', {
          ...(tp as Record<string, unknown>),
          allowFontScaling: false,
          style: scaled,
        }) as unknown as SceneNode;
      }
      return React.createElement('Text', propsOrContent as Record<string, unknown>) as unknown as SceneNode;
    }
    return React.createElement('Text', null, propsOrContent) as unknown as SceneNode;
  }
  if (typeof propsOrContent === 'string' || typeof propsOrContent === 'number') {
    const maybeProps =
      rest.length === 1 && typeof rest[0] === 'object' && rest[0] !== null
        ? (rest[0] as TextProps)
        : undefined;
    const textValue = maybeProps
      ? String(propsOrContent)
      : [propsOrContent, ...rest.filter((v) => v != null)].map(String).join('');
    const baseStyle: SceneStyle = {
      fontSize: 14,
      color: '#000000',
      ...resolveStyle(maybeProps?.style),
    };
    const scaledStyle = applyDynamicTypeToStyle(
      baseStyle,
      maybeProps?.allowFontScaling,
      maybeProps?.maxFontSizeMultiplier,
    );
    const alreadyScaled = activeDynamicTypeScale !== 1 && maybeProps?.allowFontScaling !== false;
    return {
      type: 'Text',
      key: maybeProps?.key,
      testID: maybeProps?.testID,
      text: textValue,
      ...(alreadyScaled || maybeProps?.allowFontScaling === false ? { allowFontScaling: false } : {}),
      accessibilityRole: maybeProps?.accessibilityRole ?? 'text',
      accessibilityLabel: maybeProps?.accessibilityLabel ?? textValue,
      style: scaledStyle,
      children: [],
    };
  }

  const props = propsOrContent;
  const fromProp =
    props.children == null
      ? []
      : Array.isArray(props.children)
        ? props.children
        : [props.children];
  const textValue = [...fromProp, ...rest.filter((v) => v != null)].map(String).join('');
  const baseStyle: SceneStyle = {
    fontSize: 14,
    color: '#000000',
    ...resolveStyle(props.style),
  };

  const scaledStyle = applyDynamicTypeToStyle(
    baseStyle,
    props.allowFontScaling,
    props.maxFontSizeMultiplier,
  );
  const alreadyScaled = activeDynamicTypeScale !== 1 && props.allowFontScaling !== false;

  return {
    type: 'Text',
    key: props.key,
    testID: props.testID,
    text: textValue,
    ...(alreadyScaled || props.allowFontScaling === false ? { allowFontScaling: false } : {}),
    accessibilityRole: props.accessibilityRole ?? 'text',
    accessibilityLabel: props.accessibilityLabel ?? textValue,
    style: scaledStyle,
    children: [],
  };
}

export interface TouchableOpacityProps {
  key?: string;
  testID?: string;
  activeOpacity?: number;
  pressed?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  onPress?: () => void;
  onLongPress?: (event?: any) => void;
  onPanStart?: (event: any) => void;
  onPanMove?: (event: any) => void;
  onPanEnd?: (event: any) => void;
  onSwipe?: (event: any) => void;
  style?: StyleProp<SceneStyle>;
  children?: SceneChild;
}

export function TouchableOpacity(
  props: TouchableOpacityProps = {},
  ...children: SceneChild[]
): SceneNode {
  if (isInsideReactRender()) {
    return React.createElement(
      'TouchableOpacity',
      props as Record<string, unknown>
    ) as unknown as SceneNode;
  }
  const baseStyle = resolveStyle(props.style);
  const activeOpacity = props.activeOpacity ?? 0.2;
  const computedOpacity = props.disabled
    ? 0.4
    : props.pressed
      ? activeOpacity
      : (baseStyle.opacity ?? 1);
  const allChildren =
    props.children !== undefined ? [props.children, ...children] : children;

  return {
    type: 'Button',
    key: props.key,
    testID: props.testID,
    accessibilityRole: 'button',
    accessibilityLabel: props.accessibilityLabel,
    disabled: props.disabled,
    onPress: props.disabled ? undefined : props.onPress,
    onLongPress: props.disabled ? undefined : props.onLongPress,
    onPanStart: props.disabled ? undefined : props.onPanStart,
    onPanMove: props.disabled ? undefined : props.onPanMove,
    onPanEnd: props.disabled ? undefined : props.onPanEnd,
    onSwipe: props.disabled ? undefined : props.onSwipe,
    style: {
      ...baseStyle,
      opacity: computedOpacity,
    },
    children: normalizeChildren(allChildren),
  };
}

export interface TouchableHighlightProps extends TouchableOpacityProps {
  underlayColor?: string;
  onShowUnderlay?: () => void;
  onHideUnderlay?: () => void;
}

export function TouchableHighlight(
  props: TouchableHighlightProps = {},
  ...children: SceneChild[]
): SceneNode {
  if (isInsideReactRender()) {
    return React.createElement(
      'TouchableOpacity',
      props as Record<string, unknown>
    ) as unknown as SceneNode;
  }
  const baseStyle = resolveStyle(props.style);
  const allChildren =
    props.children !== undefined ? [props.children, ...children] : children;

  return {
    type: 'Button',
    key: props.key,
    testID: props.testID,
    accessibilityRole: 'button',
    accessibilityLabel: props.accessibilityLabel,
    disabled: props.disabled,
    onPress: props.disabled ? undefined : props.onPress,
    onLongPress: props.disabled ? undefined : props.onLongPress,
    onPanStart: props.disabled ? undefined : props.onPanStart,
    onPanMove: props.disabled ? undefined : props.onPanMove,
    onPanEnd: props.disabled ? undefined : props.onPanEnd,
    onSwipe: props.disabled ? undefined : props.onSwipe,
    style: {
      ...baseStyle,
      ...(props.pressed && props.underlayColor
        ? { backgroundColor: props.underlayColor }
        : {}),
    },
    children: normalizeChildren(allChildren),
  };
}

export interface PressableState {
  pressed: boolean;
}

export interface PressableProps {
  key?: string;
  testID?: string;
  pressed?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  onPress?: () => void;
  onPressIn?: () => void;
  onPressOut?: () => void;
  onLongPress?: (event?: any) => void;
  onPanStart?: (event: any) => void;
  onPanMove?: (event: any) => void;
  onPanEnd?: (event: any) => void;
  onSwipe?: (event: any) => void;
  style?: StyleProp<SceneStyle> | ((state: PressableState) => StyleProp<SceneStyle>);
  children?: SceneChild | ((state: PressableState) => SceneChild);
}

export function Pressable(
  props: PressableProps = {},
  ...extraChildren: SceneChild[]
): SceneNode {
  if (isInsideReactRender()) {
    const state: PressableState = { pressed: Boolean(props.pressed) && !props.disabled };
    const resolvedProps: Record<string, unknown> = { ...props };
    if (typeof props.children === 'function') {
      resolvedProps.children = props.children(state);
    }
    return React.createElement('Pressable', resolvedProps) as unknown as SceneNode;
  }
  const state: PressableState = { pressed: Boolean(props.pressed) && !props.disabled };
  const rawStyle = typeof props.style === 'function' ? props.style(state) : props.style;
  const resolvedStyle = resolveStyle(rawStyle);

  const propChildren =
    typeof props.children === 'function' ? props.children(state) : props.children;
  const allChildren = normalizeChildren([propChildren, ...extraChildren]);

  return {
    type: 'Button',
    key: props.key,
    testID: props.testID,
    accessibilityRole: 'button',
    accessibilityLabel: props.accessibilityLabel,
    disabled: props.disabled,
    onPress: props.disabled ? undefined : props.onPress,
    onPressIn: props.disabled ? undefined : props.onPressIn,
    onPressOut: props.disabled ? undefined : props.onPressOut,
    onLongPress: props.disabled ? undefined : props.onLongPress,
    onPanStart: props.disabled ? undefined : props.onPanStart,
    onPanMove: props.disabled ? undefined : props.onPanMove,
    onPanEnd: props.disabled ? undefined : props.onPanEnd,
    onSwipe: props.disabled ? undefined : props.onSwipe,
    style: resolvedStyle,
    children: allChildren,
  };
}

export interface TextInputSelection {
  start: number;
  end: number;
}

export interface TextInputProps {
  key?: string;
  ref?: React.Ref<any>;
  testID?: string;
  value?: string | number;
  defaultValue?: string;
  placeholder?: string;
  placeholderTextColor?: string;
  keyboardType?: string;
  multiline?: boolean;
  numberOfLines?: number;
  secureTextEntry?: boolean;
  editable?: boolean;
  maxLength?: number;
  selection?: TextInputSelection;
  onSelectionChange?: (event: { nativeEvent: { selection: TextInputSelection } }) => void;
  onFocus?: (event?: any) => void;
  onBlur?: (event?: any) => void;
  onSubmitEditing?: (event?: any) => void;
  onChange?: (event?: any) => void;
  allowFontScaling?: boolean;
  maxFontSizeMultiplier?: number | null;
  accessibilityLabel?: string;
  onChangeText?: (text: string) => void;
  style?: StyleProp<SceneStyle>;
}

function clampTextLength(text: string, maxLength?: number): string {
  if (typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength >= 0) {
    return text.slice(0, Math.floor(maxLength));
  }
  return text;
}

function clampSelection(selection: TextInputSelection | undefined, len: number): TextInputSelection {
  if (!selection) return { start: len, end: len };
  const start = Math.max(0, Math.min(len, Math.floor(selection.start)));
  const end = Math.max(start, Math.min(len, Math.floor(selection.end)));
  return { start, end };
}

function estimateMultilineInputHeight(
  text: string,
  style: SceneStyle,
  numberOfLines?: number,
): number {
  const fontSize = typeof style.fontSize === 'number' && style.fontSize > 0 ? style.fontSize : 15;
  const lineHeight =
    typeof style.lineHeight === 'number' && style.lineHeight > 0
      ? style.lineHeight
      : Math.round(fontSize * 1.35);
  const padTop =
    typeof style.paddingTop === 'number'
      ? style.paddingTop
      : typeof style.paddingVertical === 'number'
        ? style.paddingVertical
        : typeof style.padding === 'number'
          ? style.padding
          : 10;
  const padBottom =
    typeof style.paddingBottom === 'number'
      ? style.paddingBottom
      : typeof style.paddingVertical === 'number'
        ? style.paddingVertical
        : typeof style.padding === 'number'
          ? style.padding
          : 10;
  const textLines = Math.max(1, text.split('\n').length);
  const targetLines = Math.max(numberOfLines ?? 2, textLines);
  return Math.round(targetLines * lineHeight + padTop + padBottom);
}

export function TextInput(props: TextInputProps = {}): SceneNode {
  const editable = props.editable !== false;
  const secureTextEntry = Boolean(props.secureTextEntry);
  const multiline = Boolean(props.multiline);

  if (isInsideReactRender()) {
    const rawInitial =
      props.value !== undefined && props.value !== null
        ? String(props.value)
        : props.defaultValue !== undefined && props.defaultValue !== null
          ? String(props.defaultValue)
          : '';
    const clampedValue = clampTextLength(rawInitial, props.maxLength);
    const [selectionState, setSelectionState] = React.useState<TextInputSelection>(() =>
      clampSelection(props.selection, clampedValue.length),
    );
    const effectiveSelection = props.selection
      ? clampSelection(props.selection, clampedValue.length)
      : clampSelection(selectionState, clampedValue.length);

    const lastNotifiedSelRef = React.useRef<string>(
      `${effectiveSelection.start}:${effectiveSelection.end}`,
    );
    React.useEffect(() => {
      const key = `${effectiveSelection.start}:${effectiveSelection.end}`;
      if (key !== lastNotifiedSelRef.current) {
        lastNotifiedSelRef.current = key;
        props.onSelectionChange?.({ nativeEvent: { selection: effectiveSelection } });
      }
    }, [effectiveSelection.start, effectiveSelection.end]);

    const onChangeTextRef = React.useRef(props.onChangeText);
    onChangeTextRef.current = props.onChangeText;
    const onChangeRef = React.useRef(props.onChange);
    onChangeRef.current = props.onChange;
    const onSelectionChangeRef = React.useRef(props.onSelectionChange);
    onSelectionChangeRef.current = props.onSelectionChange;

    const guardedChangeText = React.useCallback(
      (nextText: string) => {
        if (!editable) return;
        const clamped = clampTextLength(String(nextText ?? ''), props.maxLength);
        const nextSel: TextInputSelection = { start: clamped.length, end: clamped.length };
        setSelectionState(nextSel);
        const key = `${nextSel.start}:${nextSel.end}`;
        if (key !== lastNotifiedSelRef.current) {
          lastNotifiedSelRef.current = key;
          onSelectionChangeRef.current?.({ nativeEvent: { selection: nextSel } });
        }
        onChangeTextRef.current?.(clamped);
        onChangeRef.current?.({ nativeEvent: { text: clamped } });
      },
      [editable, props.maxLength],
    );

    const resolved = applyDynamicTypeToStyle(
      resolveStyle(props.style),
      props.allowFontScaling,
      props.maxFontSizeMultiplier,
    );
    const effectiveStyle: SceneStyle = { ...resolved };
    if (multiline && effectiveStyle.height === undefined) {
      effectiveStyle.height = estimateMultilineInputHeight(
        clampedValue,
        effectiveStyle,
        props.numberOfLines,
      );
    }

    const displayValue =
      secureTextEntry && clampedValue.length > 0 ? '•'.repeat(clampedValue.length) : clampedValue;

    const alreadyScaled = activeDynamicTypeScale !== 1 && props.allowFontScaling !== false;
    const hostProps: Record<string, unknown> = {
      ...(props as Record<string, unknown>),
      ...(alreadyScaled ? { allowFontScaling: false } : {}),
      editable,
      multiline,
      secureTextEntry,
      selectionStart: effectiveSelection.start,
      selectionEnd: effectiveSelection.end,
      onChangeText: guardedChangeText,
      style: effectiveStyle,
    };
    if (props.value !== undefined && props.value !== null) {
      // Preserve non-string values (like numeric 0) so placeholder semantics remain intact,
      // while applying maxLength & secureTextEntry masking to string inputs.
      hostProps.value = typeof props.value === 'string' ? displayValue : props.value;
    } else if (props.defaultValue !== undefined && props.defaultValue !== null) {
      hostProps.defaultValue = displayValue;
    }

    return React.createElement('TextInput', hostProps) as unknown as SceneNode;
  }

  const rawVal = props.value ?? props.defaultValue ?? '';
  const rawStr = rawVal === '' ? '' : clampTextLength(String(rawVal), props.maxLength);
  const value = secureTextEntry && rawStr.length > 0 ? '•'.repeat(rawStr.length) : rawStr;
  const resolved = applyDynamicTypeToStyle(
    resolveStyle(props.style),
    props.allowFontScaling,
    props.maxFontSizeMultiplier,
  );
  const showingPlaceholder = value.length === 0 && Boolean(props.placeholder);
  const baseDefaults: SceneStyle =
    props.placeholderTextColor || resolved.backgroundColor || resolved.borderWidth === 0
      ? {
          backgroundColor: 'transparent',
          fontSize: 15,
          color: showingPlaceholder ? (props.placeholderTextColor ?? '#8E8E93') : '#1C1C1E',
        }
      : {
          paddingVertical: 10,
          paddingHorizontal: 12,
          borderRadius: 10,
          backgroundColor: '#F2F2F7',
          borderColor: '#D1D1D6',
          borderWidth: 1,
          fontSize: 15,
          color: '#1C1C1E',
        };
  const mergedStyle: SceneStyle = {
    ...baseDefaults,
    ...resolved,
    ...(showingPlaceholder && props.placeholderTextColor
      ? { color: props.placeholderTextColor }
      : {}),
  };
  if (multiline && mergedStyle.height === undefined) {
    mergedStyle.height = estimateMultilineInputHeight(rawStr, mergedStyle, props.numberOfLines);
  }
  const sel = clampSelection(props.selection, rawStr.length);
  const guardedOnChangeText = !editable
    ? undefined
    : props.onChangeText
      ? (next: string) => props.onChangeText!(clampTextLength(String(next ?? ''), props.maxLength))
      : undefined;

  const alreadyScaled = activeDynamicTypeScale !== 1 && props.allowFontScaling !== false;
  return {
    type: 'TextInput',
    key: props.key,
    testID: props.testID,
    text: value,
    placeholder: props.placeholder ?? '',
    ...(alreadyScaled || props.allowFontScaling === false ? { allowFontScaling: false } : {}),
    editable,
    selectionStart: sel.start,
    selectionEnd: sel.end,
    accessibilityRole: 'textbox',
    accessibilityLabel: props.accessibilityLabel ?? props.placeholder ?? value,
    onChangeText: guardedOnChangeText,
    style: mergedStyle,
    children: [],
  };
}

export interface ScrollViewProps {
  key?: string;
  testID?: string;
  horizontal?: boolean;
  scrollOffset?: number;
  backgroundColor?: string;
  keyboardShouldPersistTaps?: string;
  contentInsetAdjustmentBehavior?: string;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  onScroll?: (offset: number) => void;
  style?: StyleProp<SceneStyle>;
  contentContainerStyle?: StyleProp<SceneStyle>;
  children?: SceneChild;
}

export function ScrollView(
  props: ScrollViewProps = {},
  ...children: SceneChild[]
): SceneNode {
  if (isInsideReactRender()) {
    return React.createElement(
      'ScrollView',
      props as Record<string, unknown>
    ) as unknown as SceneNode;
  }
  const allChildren =
    props.children !== undefined ? [props.children, ...children] : children;
  const resolvedStyle = resolveStyle(props.style);
  const contentChildren = normalizeChildren(allChildren);
  return {
    type: 'ScrollView',
    key: props.key,
    testID: props.testID,
    accessibilityRole: props.accessibilityRole ?? 'scrollview',
    accessibilityLabel: props.accessibilityLabel,
    scrollOffset: props.scrollOffset ?? 0,
    onScroll: props.onScroll,
    style: {
      flex: 1,
      overflow: 'hidden',
      flexDirection: props.horizontal ? 'row' : 'column',
      ...(props.backgroundColor ? { backgroundColor: props.backgroundColor } : {}),
      ...resolvedStyle,
    },
    // contentContainerStyle styles an inner content container, not the scroll frame
    children:
      props.contentContainerStyle == null
        ? contentChildren
        : [
            {
              type: 'View',
              style: {
                flexDirection: props.horizontal ? 'row' : 'column',
                ...resolveStyle(props.contentContainerStyle),
              },
              children: contentChildren,
            },
          ],
  };
}

export function SafeAreaView(
  props: ViewProps = {},
  ...children: SceneChild[]
): SceneNode {
  if (isInsideReactRender()) {
    const safeAreaInsets = React.useContext(SafeAreaInsetsContext);
    return React.createElement('SafeAreaView', {
      ...(props as Record<string, unknown>),
      safeAreaInsets,
    }) as unknown as SceneNode;
  }
  const allChildren =
    props.children !== undefined ? [props.children, ...children] : children;
  return {
    type: 'View',
    key: props.key,
    testID: props.testID,
    accessibilityRole: props.accessibilityRole,
    accessibilityLabel: props.accessibilityLabel,
    style: {
      flexDirection: 'column',
      paddingTop: DEFAULT_SAFE_AREA_INSETS.top,
      paddingBottom: DEFAULT_SAFE_AREA_INSETS.bottom,
      ...(DEFAULT_SAFE_AREA_INSETS.left ? { paddingLeft: DEFAULT_SAFE_AREA_INSETS.left } : {}),
      ...(DEFAULT_SAFE_AREA_INSETS.right ? { paddingRight: DEFAULT_SAFE_AREA_INSETS.right } : {}),
      ...resolveStyle(props.style),
    },
    children: normalizeChildren(allChildren),
  };
}

export interface KeyboardAvoidingViewProps extends ViewProps {
  behavior?: 'height' | 'position' | 'padding';
  contentContainerStyle?: StyleProp;
  enabled?: boolean;
  keyboardVerticalOffset?: number;
}

export function KeyboardAvoidingView(
  props: KeyboardAvoidingViewProps = {},
  ...children: SceneChild[]
): SceneNode {
  const {
    behavior = 'padding',
    contentContainerStyle,
    enabled = true,
    keyboardVerticalOffset = 0,
    ...rest
  } = props;
  const keyboardAvoiding: KeyboardAvoidingConfig = {
    behavior,
    enabled,
    keyboardVerticalOffset,
  };
  const viewProps: ViewProps = contentContainerStyle
    ? { ...rest, style: [rest.style, contentContainerStyle] }
    : rest;
  if (isInsideReactRender()) {
    return React.createElement(
      'View',
      {
        ...(viewProps as Record<string, unknown>),
        keyboardAvoiding,
      }
    ) as unknown as SceneNode;
  }
  const node = View(viewProps, ...children);
  node.props = {
    ...(node.props ?? {}),
    keyboardAvoiding,
  };
  return node;
}

export type StatusBarStyle = 'default' | 'light-content' | 'dark-content';

// Libraries/Components/StatusBar/StatusBar.js: every mounted <StatusBar> pushes its props on a stack
// and the newest entry that sets a value wins over the defaults set by StatusBar.setBarStyle.
const statusBarPropsStack: Array<{ barStyle?: StatusBarStyle }> = [];
let statusBarDefaultBarStyle: StatusBarStyle = 'default';

function useStatusBarEntry(barStyle: StatusBarStyle | undefined): void {
  const entry = React.useRef<{ barStyle?: StatusBarStyle }>({}).current;
  React.useLayoutEffect(() => {
    entry.barStyle = barStyle;
  }, [entry, barStyle]);
  React.useLayoutEffect(() => {
    statusBarPropsStack.push(entry);
    return () => {
      statusBarPropsStack.splice(statusBarPropsStack.indexOf(entry), 1);
    };
  }, [entry]);
}

export function StatusBar(props: { barStyle?: StatusBarStyle } & Record<string, unknown> = {}): SceneNode[] {
  if (isInsideReactRender()) {
    useStatusBarEntry(props.barStyle);
    return null as unknown as SceneNode[];
  }
  return [];
}
StatusBar.setBarStyle = (style: StatusBarStyle): void => {
  statusBarDefaultBarStyle = style;
};
StatusBar.setHidden = (_hidden: boolean, _animation?: string): void => {};
StatusBar.setBackgroundColor = (_color: string, _animated?: boolean): void => {};
StatusBar.setTranslucent = (_translucent: boolean): void => {};
StatusBar.setNetworkActivityIndicatorVisible = (_visible: boolean): void => {};
StatusBar.currentHeight = 47;

export function getDevServer(): {
  url: string;
  fullBundleUrl: string | null;
  bundleLoadedFromServer: boolean;
} {
  return {
    url: 'data:text/plain,',
    fullBundleUrl: null,
    bundleLoadedFromServer: false,
  };
}

/**
 * The status bar content style the app asked for ('light-content' -> 'light', 'dark-content' ->
 * 'dark'), or undefined while it is 'default'.
 */
export function requestedStatusBarContentStyle(): 'light' | 'dark' | undefined {
  const fromStack = statusBarPropsStack.findLast((e) => e.barStyle !== undefined)?.barStyle;
  const barStyle = fromStack ?? statusBarDefaultBarStyle;
  return barStyle === 'light-content' ? 'light' : barStyle === 'dark-content' ? 'dark' : undefined;
}

export function ActivityIndicator(
  props: {
    animating?: boolean;
    color?: string;
    size?: 'small' | 'large' | number;
    hidesWhenStopped?: boolean;
    style?: StyleProp<SceneStyle>;
    testID?: string;
  } = {}
): SceneNode {
  const animating = props.animating !== false;
  const hides = props.hidesWhenStopped !== false;
  if (!animating && hides) {
    if (isInsideReactRender()) return null as unknown as SceneNode;
    return {
      type: 'View',
      testID: props.testID ?? 'rn-activity-indicator-hidden',
      style: { width: 0, height: 0, opacity: 0 },
      children: [],
    };
  }
  const dim = typeof props.size === 'number' ? props.size : props.size === 'large' ? 36 : 20;
  const color = props.color ?? '#8E8E93';
  const indicatorStyle: SceneStyle = {
    width: dim,
    height: dim,
    borderRadius: dim / 2,
    borderWidth: Math.max(2, Math.round(dim / 10)),
    borderColor: color,
    alignItems: 'center',
    justifyContent: 'center',
    ...resolveStyle(props.style),
  };
  if (isInsideReactRender()) {
    return React.createElement('View', {
      testID: props.testID ?? 'rn-activity-indicator',
      accessibilityRole: 'progressbar',
      style: indicatorStyle,
    }) as unknown as SceneNode;
  }
  return {
    type: 'View',
    testID: props.testID ?? 'rn-activity-indicator',
    style: indicatorStyle,
    children: [],
  };
}

export function RefreshControl(_props: Record<string, unknown> = {}): SceneNode | null {
  return null;
}

export type ImageSourcePropType =
  | string
  | number
  | { uri?: string; width?: number; height?: number }
  | null
  | undefined;

export interface ImageProps {
  key?: string;
  testID?: string;
  source?: ImageSourcePropType;
  resizeMode?: 'cover' | 'contain' | 'stretch' | 'center' | 'repeat';
  contentFit?: 'cover' | 'contain' | 'fill' | 'none' | 'scale-down';
  accessibilityRole?: string;
  accessibilityLabel?: string;
  style?: StyleProp<SceneStyle>;
}

export function Image(props: ImageProps = {}): SceneNode {
  if (isInsideReactRender()) {
    return React.createElement('Image', props as Record<string, unknown>) as unknown as SceneNode;
  }
  const src = props.source;
  const imagePath =
    typeof src === 'string'
      ? src
      : src && typeof src === 'object' && typeof src.uri === 'string'
        ? src.uri
        : undefined;
  const rawMode = props.contentFit ?? props.resizeMode ?? 'cover';
  const contentMode: 'cover' | 'contain' | 'fill' =
    rawMode === 'contain' || rawMode === 'scale-down'
      ? 'contain'
      : rawMode === 'stretch' || rawMode === 'fill'
        ? 'fill'
        : 'cover';

  return {
    type: 'Image',
    key: props.key,
    testID: props.testID,
    imagePath,
    contentMode,
    accessibilityRole: props.accessibilityRole ?? 'image',
    accessibilityLabel: props.accessibilityLabel,
    style: resolveStyle(props.style),
    children: [],
  };
}

export interface ImageBackgroundProps extends ImageProps {
  imageStyle?: StyleProp<SceneStyle>;
  children?: unknown;
}

export function ImageBackground(props: ImageBackgroundProps = {}): SceneNode {
  const { children, style, imageStyle, source, resizeMode, contentFit, testID, ...rest } = props;
  if (isInsideReactRender()) {
    return React.createElement(
      'View',
      { ...(rest as Record<string, unknown>), testID, style },
      React.createElement('Image', {
        source,
        resizeMode,
        contentFit,
        style: [{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }, imageStyle],
      }),
      children as React.ReactNode
    ) as unknown as SceneNode;
  }
  const bgImg = Image({
    source,
    resizeMode,
    contentFit,
    style: [{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }, imageStyle],
  });
  return View({ ...(rest as ViewProps), testID, style, children: [bgImg, ...(Array.isArray(children) ? children : children ? [children] : [])] });
}

export const Platform = {
  OS: 'ios' as 'ios' | 'android' | 'web' | 'macos' | 'windows',
  Version: '27.2',
  isTV: false,
  isTesting: false,
  constants: {
    osVersion: '27.2',
    interfaceIdiom: 'phone',
    isTesting: false,
    forceTouchAvailable: false,
    reactNativeVersion: {
      major: 0,
      minor: 89,
      patch: 1,
      prerelease: null as string | null,
    },
  },
  select<T>(specifics: { ios?: T; android?: T; web?: T; native?: T; default?: T }): T | undefined {
    if (specifics.ios !== undefined) return specifics.ios;
    if (specifics.native !== undefined) return specifics.native;
    return specifics.default;
  },
};

export const ReactNativeVersion = {
  version: Platform.constants.reactNativeVersion,
  getVersionString(): string {
    const { major, minor, patch, prerelease } = Platform.constants.reactNativeVersion;
    return `${major}.${minor}.${patch}${prerelease != null ? `-${prerelease}` : ''}`;
  },
};

export interface FlatListRenderItemInfo<ItemT> {
  item: ItemT;
  index: number;
}

export interface ViewToken<ItemT = any> {
  item: ItemT;
  key: string;
  index: number | null;
  isViewable: boolean;
}

export interface ViewabilityConfig {
  minimumViewTime?: number;
  viewAreaCoveragePercentThreshold?: number;
  itemVisiblePercentThreshold?: number;
  waitForInteraction?: boolean;
}

export interface FlatListRef<ItemT = any> {
  scrollToOffset(params: { offset: number; animated?: boolean }): void;
  scrollToIndex(params: {
    index: number;
    animated?: boolean;
    viewOffset?: number;
    viewPosition?: number;
  }): void;
  scrollToEnd(params?: { animated?: boolean }): void;
  scrollToItem(params: { item: ItemT; animated?: boolean; viewPosition?: number }): void;
  flashScrollIndicators(): void;
  recordInteraction(): void;
  getScrollOffset(): number;
}

export interface FlatListProps<ItemT> {
  ref?: React.Ref<FlatListRef<ItemT>>;
  testID?: string;
  data: ReadonlyArray<ItemT>;
  renderItem: (info: FlatListRenderItemInfo<ItemT>) => SceneNode;
  keyExtractor?: (item: ItemT, index: number) => string;
  getItemLayout?: (
    data: ReadonlyArray<ItemT> | null | undefined,
    index: number
  ) => { length: number; offset: number; index: number };
  estimatedItemSize?: number;
  viewportHeight?: number;
  viewportWidth?: number;
  overscan?: number;
  windowSize?: number;
  initialNumToRender?: number;
  numColumns?: number;
  columnWrapperStyle?: StyleProp<SceneStyle>;
  inverted?: boolean;
  virtualized?: boolean;
  horizontal?: boolean;
  scrollOffset?: number;
  onScroll?: (event: any) => void;
  onEndReached?: ((info: { distanceFromEnd: number }) => void) | null;
  onEndReachedThreshold?: number | null;
  onViewableItemsChanged?:
    | ((info: { viewableItems: Array<ViewToken<ItemT>>; changed: Array<ViewToken<ItemT>> }) => void)
    | null;
  viewabilityConfig?: ViewabilityConfig;
  style?: StyleProp<SceneStyle>;
  contentContainerStyle?: StyleProp<SceneStyle>;
  ListHeaderComponent?: SceneNode | (() => SceneNode | null) | null;
  ListFooterComponent?: SceneNode | (() => SceneNode | null) | null;
  ListEmptyComponent?: SceneNode | (() => SceneNode | null) | null;
  ItemSeparatorComponent?: () => SceneNode;
}

function extractScrollOffsetFromEvent(event: unknown, horizontal: boolean): number | null {
  if (typeof event === 'number' && Number.isFinite(event)) {
    return event;
  }
  if (event && typeof event === 'object') {
    const rec = event as {
      nativeEvent?: { contentOffset?: { x?: unknown; y?: unknown } };
      contentOffset?: { x?: unknown; y?: unknown };
    };
    const co = rec.nativeEvent?.contentOffset ?? rec.contentOffset;
    if (co && typeof co === 'object') {
      const val = horizontal ? co.x : co.y;
      if (typeof val === 'number' && Number.isFinite(val)) {
        return val;
      }
    }
  }
  return null;
}

function extractReactElementExtent(node: React.ReactNode, horizontal: boolean): number {
  if (!React.isValidElement(node)) return 0;
  const nodeProps = node.props as { style?: StyleProp<SceneStyle> } | null | undefined;
  if (!nodeProps?.style) return 0;
  const resolved = resolveStyle(nodeProps.style);
  const dim = horizontal ? resolved.width : resolved.height;
  return typeof dim === 'number' && dim > 0 ? dim : 0;
}

function resolveOptionalComponent(
  comp?: SceneNode | (() => SceneNode | null) | null
): SceneNode | null {
  if (!comp) return null;
  return typeof comp === 'function' ? comp() : comp;
}

function resolveOptionalReactComponent(
  comp?: SceneNode | (() => SceneNode | null) | React.ReactNode | React.ComponentType | null,
  key?: string
): React.ReactNode {
  if (!comp) return null;
  if (typeof comp === 'function') {
    return React.createElement(comp as React.ComponentType, key ? { key } : null);
  }
  if (React.isValidElement(comp) && key && comp.key == null) {
    return React.cloneElement(comp, { key });
  }
  return comp as React.ReactNode;
}

function computeVariableRowWindow(params: {
  rowCount: number;
  scrollOffset: number;
  viewportSize: number;
  defaultRowSize: number;
  gap: number;
  overscan: number;
  headerSize: number;
  measuredRowSizes: Map<number, number>;
}): {
  startRow: number;
  endRow: number;
  leadingSpacerSize: number;
  trailingSpacerSize: number;
  totalContentSize: number;
  rowOffset: (rowIndex: number) => number;
  rowSize: (rowIndex: number) => number;
} {
  const {
    rowCount,
    scrollOffset,
    viewportSize,
    defaultRowSize,
    gap,
    overscan,
    headerSize,
    measuredRowSizes,
  } = params;

  const rowSize = (r: number) => measuredRowSizes.get(r) ?? defaultRowSize;
  const offsets = new Float64Array(rowCount + 1);
  let cursor = headerSize;
  for (let r = 0; r < rowCount; r++) {
    offsets[r] = cursor;
    cursor += rowSize(r) + (r < rowCount - 1 ? gap : 0);
  }
  offsets[rowCount] = cursor;
  const totalContentSize = cursor;

  const winStart = Math.max(0, scrollOffset - overscan);
  const winEnd = scrollOffset + viewportSize + overscan;

  let startRow = 0;
  while (startRow < rowCount && offsets[startRow]! + rowSize(startRow) < winStart) {
    startRow += 1;
  }
  let endRow = startRow;
  while (endRow < rowCount && offsets[endRow]! <= winEnd) {
    endRow += 1;
  }
  endRow = Math.min(rowCount - 1, Math.max(startRow, endRow - 1));
  if (rowCount === 0) {
    return {
      startRow: 0,
      endRow: -1,
      leadingSpacerSize: 0,
      trailingSpacerSize: 0,
      totalContentSize: headerSize,
      rowOffset: () => headerSize,
      rowSize,
    };
  }
  if (startRow >= rowCount) {
    startRow = rowCount - 1;
    endRow = rowCount - 1;
  }

  const leadingSpacerSize = Math.max(0, offsets[startRow]! - headerSize);
  const renderedEnd = offsets[endRow]! + rowSize(endRow);
  const trailingSpacerSize = Math.max(0, totalContentSize - renderedEnd);

  return {
    startRow,
    endRow,
    leadingSpacerSize,
    trailingSpacerSize,
    totalContentSize,
    rowOffset: (r: number) => offsets[Math.max(0, Math.min(rowCount, r))] ?? headerSize,
    rowSize,
  };
}

export function FlatList<ItemT>(props: FlatListProps<ItemT>): SceneNode {
  if (isInsideReactRender()) {
    const [scrollOffsetState, setScrollOffset] = React.useState<number>(props.scrollOffset ?? 0);
    const lastPropScrollOffsetRef = React.useRef<number | undefined>(props.scrollOffset);
    if (props.scrollOffset !== lastPropScrollOffsetRef.current) {
      lastPropScrollOffsetRef.current = props.scrollOffset;
      const nextPropOffset = props.scrollOffset ?? 0;
      if (nextPropOffset !== scrollOffsetState) {
        setScrollOffset(nextPropOffset);
      }
    }
    const effectiveScrollOffset = scrollOffsetState;
    const scrollOffsetRef = React.useRef<number>(effectiveScrollOffset);
    scrollOffsetRef.current = effectiveScrollOffset;

    const inferredItemSizeRef = React.useRef<number | null>(null);
    const measuredRowSizesRef = React.useRef<Map<number, number>>(new Map());
    const lastEndReachedCountRef = React.useRef<number>(-1);
    const prevViewableKeysRef = React.useRef<Map<string, ViewToken<ItemT>>>(new Map());

    const onScrollRef = React.useRef(props.onScroll);
    onScrollRef.current = props.onScroll;
    const onEndReachedRef = React.useRef(props.onEndReached);
    onEndReachedRef.current = props.onEndReached;
    const onViewableItemsChangedRef = React.useRef(props.onViewableItemsChanged);
    onViewableItemsChangedRef.current = props.onViewableItemsChanged;

    const data = props.data ?? [];
    const horizontal = Boolean(props.horizontal);
    const numColumns = Math.max(1, Math.floor(props.numColumns ?? 1));
    const inverted = Boolean(props.inverted);
    const orderedData = React.useMemo(
      () => (inverted ? [...data].reverse() : data),
      [data, inverted],
    );
    const rowCount = Math.ceil(orderedData.length / numColumns);

    const windowStateRef = React.useRef<{
      active: boolean;
      horizontal: boolean;
      rowCount: number;
      viewportSize: number;
      itemSize: number;
      gap: number;
      overscan: number;
      headerSize: number;
      startRow: number;
      endRow: number;
      totalContentSize: number;
      hasVariableSizes: boolean;
      endReachedThreshold: number;
      dataLength: number;
    }>({
      active: false,
      horizontal: false,
      rowCount: 0,
      viewportSize: 0,
      itemSize: 56,
      gap: 0,
      overscan: 128,
      headerSize: 0,
      startRow: 0,
      endRow: -1,
      totalContentSize: 0,
      hasVariableSizes: false,
      endReachedThreshold: 0.5,
      dataLength: 0,
    });

    const checkEndReached = React.useCallback((offset: number) => {
      const st = windowStateRef.current;
      if (!onEndReachedRef.current || st.dataLength === 0) return;
      const distanceFromEnd = Math.max(0, st.totalContentSize - (offset + st.viewportSize));
      const thresholdPx = Math.max(0, st.endReachedThreshold) * st.viewportSize;
      if (distanceFromEnd <= thresholdPx) {
        if (lastEndReachedCountRef.current !== st.dataLength) {
          lastEndReachedCountRef.current = st.dataLength;
          onEndReachedRef.current({ distanceFromEnd });
        }
      } else if (distanceFromEnd > thresholdPx * 1.25) {
        lastEndReachedCountRef.current = -1;
      }
    }, []);

    const updateScrollOffsetImperative = React.useCallback(
      (nextOffset: number) => {
        const clamped = Math.max(0, Number.isFinite(nextOffset) ? nextOffset : 0);
        scrollOffsetRef.current = clamped;
        setScrollOffset(clamped);
        const st = windowStateRef.current;
        const payload = {
          nativeEvent: {
            contentOffset: st.horizontal ? { x: clamped, y: 0 } : { x: 0, y: clamped },
            contentSize: st.horizontal
              ? { width: st.totalContentSize, height: st.viewportSize }
              : { width: st.viewportSize, height: st.totalContentSize },
            layoutMeasurement: st.horizontal
              ? { width: st.viewportSize, height: st.viewportSize }
              : { width: st.viewportSize, height: st.viewportSize },
          },
        };
        onScrollRef.current?.(payload);
        checkEndReached(clamped);
      },
      [checkEndReached],
    );

    React.useImperativeHandle(
      props.ref,
      () => ({
        scrollToOffset({ offset }) {
          updateScrollOffsetImperative(offset);
        },
        scrollToIndex({ index, viewOffset = 0, viewPosition = 0 }) {
          const st = windowStateRef.current;
          const clampedIdx = Math.max(0, Math.min(Math.max(0, orderedData.length - 1), Math.floor(index)));
          const rowIdx = Math.floor(clampedIdx / numColumns);
          let targetOffset: number;
          if (props.getItemLayout && numColumns === 1) {
            targetOffset = props.getItemLayout(orderedData, clampedIdx).offset;
          } else if (st.hasVariableSizes) {
            let acc = st.headerSize;
            for (let r = 0; r < rowIdx; r++) {
              acc += (measuredRowSizesRef.current.get(r) ?? st.itemSize) + st.gap;
            }
            targetOffset = acc;
          } else {
            targetOffset = st.headerSize + rowIdx * (st.itemSize + st.gap);
          }
          const itemExtent = measuredRowSizesRef.current.get(rowIdx) ?? st.itemSize;
          const aligned = targetOffset - viewPosition * Math.max(0, st.viewportSize - itemExtent) - viewOffset;
          updateScrollOffsetImperative(aligned);
        },
        scrollToEnd() {
          const st = windowStateRef.current;
          updateScrollOffsetImperative(Math.max(0, st.totalContentSize - st.viewportSize));
        },
        scrollToItem({ item, viewPosition = 0 }) {
          const idx = orderedData.indexOf(item);
          if (idx >= 0) {
            const st = windowStateRef.current;
            const rowIdx = Math.floor(idx / numColumns);
            const targetOffset = st.headerSize + rowIdx * (st.itemSize + st.gap);
            const aligned = targetOffset - viewPosition * Math.max(0, st.viewportSize - st.itemSize);
            updateScrollOffsetImperative(aligned);
          }
        },
        flashScrollIndicators() {},
        recordInteraction() {},
        getScrollOffset: () => scrollOffsetRef.current,
      }),
      [orderedData, numColumns, props.getItemLayout, updateScrollOffsetImperative],
    );

    const handleScroll = React.useCallback(
      (event: unknown) => {
        onScrollRef.current?.(event);
        const st = windowStateRef.current;
        const nextOffset = extractScrollOffsetFromEvent(event, st.horizontal);
        if (nextOffset === null) return;
        scrollOffsetRef.current = nextOffset;
        checkEndReached(nextOffset);
        if (!st.active) return;

        if (st.hasVariableSizes) {
          const nextVar = computeVariableRowWindow({
            rowCount: st.rowCount,
            scrollOffset: nextOffset,
            viewportSize: st.viewportSize,
            defaultRowSize: st.itemSize,
            gap: st.gap,
            overscan: st.overscan,
            headerSize: st.headerSize,
            measuredRowSizes: measuredRowSizesRef.current,
          });
          if (nextVar.startRow !== st.startRow || nextVar.endRow !== st.endRow) {
            setScrollOffset(nextOffset);
          }
        } else {
          const nextWin = computeVirtualWindow({
            itemCount: st.rowCount,
            scrollOffset: nextOffset,
            viewportSize: st.viewportSize,
            itemSize: st.itemSize,
            gap: st.gap,
            overscan: st.overscan,
            headerSize: st.headerSize,
          });
          if (nextWin.startIndex !== st.startRow || nextWin.endIndex !== st.endRow) {
            setScrollOffset(nextOffset);
          }
        }
      },
      [checkEndReached],
    );

    const reactChildren: React.ReactNode[] = [];
    const resolvedStyle = resolveStyle(props.style);
    const resolvedContentStyle = resolveStyle(props.contentContainerStyle);
    const virtualized = props.virtualized !== false;
    const viewportSize = horizontal
      ? (props.viewportWidth ??
          (typeof resolvedStyle.width === 'number' && resolvedStyle.width > 0
            ? resolvedStyle.width
            : currentWindowSize().width))
      : (props.viewportHeight ??
          (typeof resolvedStyle.height === 'number' && resolvedStyle.height > 0
            ? resolvedStyle.height
            : currentWindowSize().height));
    const overscan =
      props.overscan ??
      (typeof props.windowSize === 'number' && props.windowSize > 0
        ? Math.max(0, ((props.windowSize - 1) / 2) * viewportSize)
        : 128);
    const endReachedThreshold =
      typeof props.onEndReachedThreshold === 'number' && Number.isFinite(props.onEndReachedThreshold)
        ? props.onEndReachedThreshold
        : 0.5;

    const header = resolveOptionalReactComponent(props.ListHeaderComponent, '__header__');
    if (header) reactChildren.push(header);
    const headerSize = extractReactElementExtent(header, horizontal);

    let computedTotalContentSize = headerSize;
    let visibleStartRow = 0;
    let visibleEndRow = -1;
    let effectiveRowSize = 56;
    let effectiveGap = 0;
    let useVariableSizes = false;

    const renderSingleItem = (item: ItemT, index: number, preRendered?: React.ReactNode) => {
      const rendered =
        preRendered !== undefined
          ? preRendered
          : (props.renderItem({ item, index }) as unknown as React.ReactNode);
      const key = props.keyExtractor ? props.keyExtractor(item, index) : String(index);
      const measured = extractReactElementExtent(rendered, horizontal);
      if (React.isValidElement(rendered)) {
        return {
          element: rendered.key != null ? rendered : React.cloneElement(rendered, { key }),
          key,
          measured,
        };
      }
      return {
        element: React.createElement(React.Fragment, { key }, rendered),
        key,
        measured,
      };
    };

    if (orderedData.length === 0) {
      windowStateRef.current.active = false;
      windowStateRef.current.dataLength = 0;
      const empty = resolveOptionalReactComponent(props.ListEmptyComponent, '__empty__');
      if (empty) reactChildren.push(empty);
    } else if (!virtualized) {
      windowStateRef.current.active = false;
      windowStateRef.current.dataLength = orderedData.length;
      for (let rowIdx = 0; rowIdx < rowCount; rowIdx++) {
        if (numColumns === 1) {
          const item = orderedData[rowIdx]!;
          const { element, key, measured } = renderSingleItem(item, rowIdx);
          if (measured > 0) measuredRowSizesRef.current.set(rowIdx, measured);
          reactChildren.push(element);
          if (props.ItemSeparatorComponent && rowIdx < rowCount - 1) {
            reactChildren.push(
              React.createElement(props.ItemSeparatorComponent as unknown as React.ComponentType, {
                key: `__sep_${key}`,
              }),
            );
          }
        } else {
          const rowItems: React.ReactNode[] = [];
          let rowMax = 0;
          for (let col = 0; col < numColumns; col++) {
            const idx = rowIdx * numColumns + col;
            if (idx >= orderedData.length) break;
            const { element, measured } = renderSingleItem(orderedData[idx]!, idx);
            if (measured > rowMax) rowMax = measured;
            rowItems.push(element);
          }
          if (rowMax > 0) measuredRowSizesRef.current.set(rowIdx, rowMax);
          reactChildren.push(
            React.createElement(
              'View',
              {
                key: `__row_${rowIdx}`,
                style: [{ flexDirection: 'row' }, props.columnWrapperStyle],
              },
              ...rowItems,
            ),
          );
        }
      }
      visibleStartRow = 0;
      visibleEndRow = rowCount - 1;
      computedTotalContentSize =
        headerSize +
        Array.from({ length: rowCount }, (_, r) => measuredRowSizesRef.current.get(r) ?? 56).reduce(
          (a, b) => a + b,
          0,
        );
    } else {
      let peekedZero: React.ReactNode | undefined;
      let itemSize: number;
      if (typeof props.estimatedItemSize === 'number' && props.estimatedItemSize > 0) {
        itemSize = props.estimatedItemSize;
      } else if (props.getItemLayout) {
        const sample0 = props.getItemLayout(orderedData, 0);
        itemSize = sample0 && sample0.length > 0 ? sample0.length : 56;
        // Detect variable-height getItemLayout when adjacent items differ in length
        if (orderedData.length > 1 && numColumns === 1) {
          const sample1 = props.getItemLayout(orderedData, 1);
          if (sample1 && sample1.length > 0 && sample1.length !== itemSize) {
            useVariableSizes = true;
            for (let i = 0; i < Math.min(orderedData.length, 500); i++) {
              const l = props.getItemLayout(orderedData, i);
              if (l && l.length > 0) measuredRowSizesRef.current.set(i, l.length);
            }
          }
        }
      } else if (inferredItemSizeRef.current !== null) {
        itemSize = inferredItemSizeRef.current;
      } else {
        peekedZero = props.renderItem({ item: orderedData[0]!, index: 0 }) as unknown as React.ReactNode;
        const dim = extractReactElementExtent(peekedZero, horizontal);
        itemSize = dim > 0 ? dim : 56;
        inferredItemSizeRef.current = itemSize;
      }
      effectiveRowSize = itemSize;

      // Check if previously measured row heights diverge from uniform itemSize
      if (!useVariableSizes && measuredRowSizesRef.current.size > 0) {
        for (const sz of measuredRowSizesRef.current.values()) {
          if (Math.abs(sz - itemSize) > 1e-3) {
            useVariableSizes = true;
            break;
          }
        }
      }

      const baseGap = Number(resolvedContentStyle.gap ?? resolvedStyle.gap ?? 0) || 0;
      const sepSize = props.ItemSeparatorComponent ? 1 : 0;
      const gap = baseGap + sepSize;
      effectiveGap = gap;

      let startRow: number;
      let endRow: number;
      let leadingSpacerSize: number;
      let trailingSpacerSize: number;

      if (useVariableSizes) {
        const vwin = computeVariableRowWindow({
          rowCount,
          scrollOffset: effectiveScrollOffset,
          viewportSize,
          defaultRowSize: itemSize,
          gap,
          overscan,
          headerSize,
          measuredRowSizes: measuredRowSizesRef.current,
        });
        startRow = vwin.startRow;
        endRow = vwin.endRow;
        leadingSpacerSize = vwin.leadingSpacerSize;
        trailingSpacerSize = vwin.trailingSpacerSize;
        computedTotalContentSize = vwin.totalContentSize;
      } else {
        const win = computeVirtualWindow({
          itemCount: rowCount,
          scrollOffset: effectiveScrollOffset,
          viewportSize,
          itemSize,
          gap,
          overscan,
          headerSize,
        });
        startRow = win.startIndex;
        endRow = win.endIndex;
        leadingSpacerSize = win.leadingSpacerSize;
        trailingSpacerSize = win.trailingSpacerSize;
        computedTotalContentSize = win.totalContentSize;
      }

      if (
        typeof props.initialNumToRender === 'number' &&
        props.initialNumToRender > 0 &&
        effectiveScrollOffset <= 0 &&
        startRow === 0
      ) {
        const minEndRow = Math.min(rowCount - 1, Math.ceil(props.initialNumToRender / numColumns) - 1);
        if (minEndRow > endRow) {
          endRow = minEndRow;
          const stride = itemSize + gap;
          const totalItemsExtent = rowCount * itemSize + Math.max(0, rowCount - 1) * gap;
          const renderedEndOffset = endRow * stride + itemSize;
          trailingSpacerSize = Math.max(0, totalItemsExtent - renderedEndOffset);
        }
      }

      visibleStartRow = startRow;
      visibleEndRow = endRow;

      windowStateRef.current = {
        active: true,
        horizontal,
        rowCount,
        viewportSize,
        itemSize,
        gap,
        overscan,
        headerSize,
        startRow,
        endRow,
        totalContentSize: computedTotalContentSize,
        hasVariableSizes: useVariableSizes,
        endReachedThreshold,
        dataLength: orderedData.length,
      };

      if (leadingSpacerSize > 0) {
        reactChildren.push(
          React.createElement('View', {
            key: '__virtual_leading_spacer',
            style: horizontal
              ? { width: leadingSpacerSize, height: 1, flexShrink: 0 }
              : { height: leadingSpacerSize, flexShrink: 0 },
          }),
        );
      }

      if (endRow >= startRow) {
        for (let rowIdx = startRow; rowIdx <= endRow; rowIdx++) {
          if (numColumns === 1) {
            const item = orderedData[rowIdx]!;
            const { element, key, measured } = renderSingleItem(
              item,
              rowIdx,
              rowIdx === 0 && peekedZero !== undefined ? peekedZero : undefined,
            );
            if (measured > 0) measuredRowSizesRef.current.set(rowIdx, measured);
            reactChildren.push(element);
            if (props.ItemSeparatorComponent && rowIdx < endRow) {
              reactChildren.push(
                React.createElement(props.ItemSeparatorComponent as unknown as React.ComponentType, {
                  key: `__sep_${key}`,
                }),
              );
            }
          } else {
            const rowItems: React.ReactNode[] = [];
            let rowMax = 0;
            for (let col = 0; col < numColumns; col++) {
              const idx = rowIdx * numColumns + col;
              if (idx >= orderedData.length) break;
              const { element, measured } = renderSingleItem(
                orderedData[idx]!,
                idx,
                idx === 0 && peekedZero !== undefined ? peekedZero : undefined,
              );
              if (measured > rowMax) rowMax = measured;
              rowItems.push(element);
            }
            if (rowMax > 0) measuredRowSizesRef.current.set(rowIdx, rowMax);
            reactChildren.push(
              React.createElement(
                'View',
                {
                  key: `__row_${rowIdx}`,
                  style: [{ flexDirection: 'row' }, props.columnWrapperStyle],
                },
                ...rowItems,
              ),
            );
            if (props.ItemSeparatorComponent && rowIdx < endRow) {
              reactChildren.push(
                React.createElement(props.ItemSeparatorComponent as unknown as React.ComponentType, {
                  key: `__sep_row_${rowIdx}`,
                }),
              );
            }
          }
        }
      }

      if (trailingSpacerSize > 0) {
        reactChildren.push(
          React.createElement('View', {
            key: '__virtual_trailing_spacer',
            style: horizontal
              ? { width: trailingSpacerSize, height: 1, flexShrink: 0 }
              : { height: trailingSpacerSize, flexShrink: 0 },
          }),
        );
      }
    }

    // Update non-virtualized windowStateRef totals for imperative scroll / onEndReached
    if (!windowStateRef.current.active) {
      windowStateRef.current.totalContentSize = computedTotalContentSize;
      windowStateRef.current.viewportSize = viewportSize;
      windowStateRef.current.horizontal = horizontal;
      windowStateRef.current.endReachedThreshold = endReachedThreshold;
      windowStateRef.current.rowCount = rowCount;
      windowStateRef.current.dataLength = orderedData.length;
    }

    // Trigger onViewableItemsChanged & onEndReached deterministically when visible window updates
    const viewableEffectKey = `${visibleStartRow}:${visibleEndRow}:${orderedData.length}:${Math.round(effectiveScrollOffset)}`;
    React.useEffect(() => {
      checkEndReached(effectiveScrollOffset);
      if (!onViewableItemsChangedRef.current || orderedData.length === 0 || visibleEndRow < visibleStartRow) {
        return;
      }
      const stride = effectiveRowSize + effectiveGap;
      const viewStart = effectiveScrollOffset;
      const viewEnd = effectiveScrollOffset + viewportSize;
      const nextMap = new Map<string, ViewToken<ItemT>>();
      for (let rowIdx = visibleStartRow; rowIdx <= visibleEndRow; rowIdx++) {
        const rStart = headerSize + rowIdx * stride;
        const rEnd = rStart + (measuredRowSizesRef.current.get(rowIdx) ?? effectiveRowSize);
        if (rEnd < viewStart || rStart > viewEnd) continue;
        for (let col = 0; col < numColumns; col++) {
          const idx = rowIdx * numColumns + col;
          if (idx >= orderedData.length) break;
          const item = orderedData[idx]!;
          const key = props.keyExtractor ? props.keyExtractor(item, idx) : String(idx);
          nextMap.set(key, { item, key, index: idx, isViewable: true });
        }
      }

      const changed: Array<ViewToken<ItemT>> = [];
      for (const [k, tok] of nextMap) {
        if (!prevViewableKeysRef.current.has(k)) changed.push(tok);
      }
      for (const [k, tok] of prevViewableKeysRef.current) {
        if (!nextMap.has(k)) changed.push({ ...tok, isViewable: false });
      }
      if (changed.length > 0) {
        prevViewableKeysRef.current = nextMap;
        onViewableItemsChangedRef.current({
          viewableItems: Array.from(nextMap.values()),
          changed,
        });
      }
    }, [viewableEffectKey]);

    const footer = resolveOptionalReactComponent(props.ListFooterComponent, '__footer__');
    if (footer) reactChildren.push(footer);

    return React.createElement(
      'ScrollView',
      {
        testID: props.testID,
        horizontal: props.horizontal,
        scrollOffset: effectiveScrollOffset,
        onScroll: handleScroll,
        accessibilityRole: 'list',
        style: props.style,
        contentContainerStyle: props.contentContainerStyle,
      },
      ...reactChildren,
    ) as unknown as SceneNode;
  }

  const children: SceneNode[] = [];
  const resolvedStyle = resolveStyle(props.style);
  const resolvedContentStyle = resolveStyle(props.contentContainerStyle);
  const horizontal = Boolean(props.horizontal);
  const scrollOffset = props.scrollOffset ?? 0;
  const overscan = props.overscan ?? 128;
  const virtualized = props.virtualized !== false;
  const viewportSize = horizontal
    ? (props.viewportWidth ?? (typeof resolvedStyle.width === 'number' ? resolvedStyle.width : currentWindowSize().width))
    : (props.viewportHeight ?? (typeof resolvedStyle.height === 'number' ? resolvedStyle.height : currentWindowSize().height));

  const header = resolveOptionalComponent(props.ListHeaderComponent);
  if (header) children.push(header);
  const headerSize =
    header && typeof (horizontal ? header.style?.width : header.style?.height) === 'number'
      ? Number(horizontal ? header.style?.width : header.style?.height)
      : 0;

  let virtualization: VirtualizationMetadata | undefined;

  if (props.data.length === 0) {
    const empty = resolveOptionalComponent(props.ListEmptyComponent);
    if (empty) children.push(empty);
    virtualization = {
      enabled: virtualized,
      totalItems: 0,
      renderedItems: 0,
      startIndex: 0,
      endIndex: -1,
      overscan,
      viewportSize,
      totalContentSize: headerSize,
      leadingSpacerSize: 0,
      trailingSpacerSize: 0,
    };
  } else if (!virtualized) {
    props.data.forEach((item, index) => {
      const rendered = props.renderItem({ item, index });
      const key = props.keyExtractor ? props.keyExtractor(item, index) : String(index);
      children.push({ ...rendered, key: rendered.key ?? key });
      if (props.ItemSeparatorComponent && index < props.data.length - 1) {
        children.push(props.ItemSeparatorComponent());
      }
    });
  } else {
    let peekedZero: SceneNode | null = null;
    let itemSize: number | number[];
    if (typeof props.estimatedItemSize === 'number' && props.estimatedItemSize > 0) {
      itemSize = props.estimatedItemSize;
    } else if (props.getItemLayout) {
      const sample0 = props.getItemLayout(props.data, 0);
      itemSize = sample0.length > 0 ? sample0.length : 56;
    } else {
      peekedZero = props.renderItem({ item: props.data[0]!, index: 0 });
      const dim = horizontal ? peekedZero.style?.width : peekedZero.style?.height;
      itemSize = typeof dim === 'number' && dim > 0 ? dim : 56;
    }

    const baseGap = Number(resolvedContentStyle.gap ?? resolvedStyle.gap ?? 0) || 0;
    let sepSize = 0;
    if (props.ItemSeparatorComponent) {
      const sepSample = props.ItemSeparatorComponent();
      const sDim = horizontal ? sepSample.style?.width : sepSample.style?.height;
      sepSize = typeof sDim === 'number' && sDim > 0 ? sDim : 1;
    }

    const window = computeVirtualWindow({
      itemCount: props.data.length,
      scrollOffset,
      viewportSize,
      itemSize,
      gap: baseGap + sepSize,
      overscan,
      headerSize,
    });

    if (window.leadingSpacerSize > 0) {
      children.push({
        type: 'View',
        key: '__virtual_leading_spacer',
        style: horizontal
          ? { width: window.leadingSpacerSize, height: 1 }
          : { height: window.leadingSpacerSize },
        children: [],
      });
    }

    if (window.visibleCount > 0) {
      for (let index = window.startIndex; index <= window.endIndex; index++) {
        const item = props.data[index]!;
        const rendered =
          index === 0 && peekedZero ? peekedZero : props.renderItem({ item, index });
        const key = props.keyExtractor ? props.keyExtractor(item, index) : String(index);
        children.push({ ...rendered, key: rendered.key ?? key });
        if (props.ItemSeparatorComponent && index < props.data.length - 1) {
          children.push(props.ItemSeparatorComponent());
        }
      }
    }

    if (window.trailingSpacerSize > 0) {
      children.push({
        type: 'View',
        key: '__virtual_trailing_spacer',
        style: horizontal
          ? { width: window.trailingSpacerSize, height: 1 }
          : { height: window.trailingSpacerSize },
        children: [],
      });
    }

    virtualization = {
      enabled: true,
      totalItems: window.totalCount,
      renderedItems: window.visibleCount,
      startIndex: window.startIndex,
      endIndex: window.endIndex,
      overscan,
      viewportSize,
      totalContentSize: window.totalContentSize,
      leadingSpacerSize: window.leadingSpacerSize,
      trailingSpacerSize: window.trailingSpacerSize,
    };
  }

  const footer = resolveOptionalComponent(props.ListFooterComponent);
  if (footer) children.push(footer);

  const scrollNode = ScrollView(
    {
      testID: props.testID,
      horizontal: props.horizontal,
      scrollOffset,
      onScroll: props.onScroll,
      accessibilityRole: 'list',
      style: props.style,
      contentContainerStyle: props.contentContainerStyle,
    },
    ...children
  );
  if (virtualization) {
    scrollNode.virtualization = virtualization;
  }
  return scrollNode;
}

// ============================================================================
// VirtualizedList & SectionList
// ============================================================================

export interface VirtualizedListProps<ItemT>
  extends Omit<FlatListProps<ItemT>, 'data' | 'numColumns' | 'columnWrapperStyle'> {
  data: any;
  getItem: (data: any, index: number) => ItemT;
  getItemCount: (data: any) => number;
}

export function VirtualizedList<ItemT>(props: VirtualizedListProps<ItemT>): SceneNode {
  const { data, getItem, getItemCount, ...rest } = props;
  const count = Math.max(0, Number(getItemCount ? getItemCount(data) : Array.isArray(data) ? data.length : 0) || 0);
  const items: ItemT[] = new Array(count);
  for (let i = 0; i < count; i++) {
    items[i] = getItem ? getItem(data, i) : data?.[i];
  }
  return FlatList<ItemT>({
    ...rest,
    data: items,
  });
}

export interface SectionListData<ItemT, SectionT = Record<string, unknown>> {
  title?: string;
  key?: string;
  data: ReadonlyArray<ItemT>;
  renderItem?: (info: { item: ItemT; index: number; section: SectionListData<ItemT, SectionT> }) => SceneNode;
  [key: string]: unknown;
}

export interface SectionListRef {
  scrollToLocation(params: { sectionIndex: number; itemIndex: number; animated?: boolean; viewPosition?: number; viewOffset?: number }): void;
  scrollToOffset(params: { offset: number; animated?: boolean }): void;
  scrollToEnd(params?: { animated?: boolean }): void;
  recordInteraction(): void;
}

export interface SectionListProps<ItemT, SectionT = Record<string, unknown>>
  extends Omit<FlatListProps<any>, 'data' | 'renderItem' | 'keyExtractor' | 'ref'> {
  ref?: React.Ref<SectionListRef>;
  sections: ReadonlyArray<SectionListData<ItemT, SectionT>>;
  renderItem?: (info: { item: ItemT; index: number; section: SectionListData<ItemT, SectionT> }) => SceneNode;
  renderSectionHeader?: (info: { section: SectionListData<ItemT, SectionT> }) => SceneNode | null;
  renderSectionFooter?: (info: { section: SectionListData<ItemT, SectionT> }) => SceneNode | null;
  SectionSeparatorComponent?: () => SceneNode | null;
  stickySectionHeadersEnabled?: boolean;
  keyExtractor?: (item: ItemT, index: number) => string;
}

type FlattenedSectionRow<ItemT, SectionT> =
  | { kind: 'header'; key: string; sectionIndex: number; section: SectionListData<ItemT, SectionT> }
  | { kind: 'item'; key: string; sectionIndex: number; itemIndex: number; item: ItemT; section: SectionListData<ItemT, SectionT> }
  | { kind: 'footer'; key: string; sectionIndex: number; section: SectionListData<ItemT, SectionT> };

export function SectionList<ItemT, SectionT = Record<string, unknown>>(
  props: SectionListProps<ItemT, SectionT>,
): SceneNode {
  const {
    ref,
    sections = [],
    renderItem,
    renderSectionHeader,
    renderSectionFooter,
    SectionSeparatorComponent,
    stickySectionHeadersEnabled: _sticky,
    keyExtractor,
    ...rest
  } = props;

  const flatRows: Array<FlattenedSectionRow<ItemT, SectionT>> = [];
  sections.forEach((section, sectionIndex) => {
    const secKey = section.key ?? section.title ?? `sec_${sectionIndex}`;
    if (renderSectionHeader) {
      flatRows.push({ kind: 'header', key: `__sh_${secKey}`, sectionIndex, section });
    }
    const secData = section.data ?? [];
    secData.forEach((item, itemIndex) => {
      const itemKey = keyExtractor ? keyExtractor(item, itemIndex) : `${secKey}_item_${itemIndex}`;
      flatRows.push({ kind: 'item', key: itemKey, sectionIndex, itemIndex, item, section });
    });
    if (renderSectionFooter) {
      flatRows.push({ kind: 'footer', key: `__sf_${secKey}`, sectionIndex, section });
    }
  });

  if (isInsideReactRender()) {
    const listRef = React.useRef<FlatListRef<FlattenedSectionRow<ItemT, SectionT>> | null>(null);
    React.useImperativeHandle(
      ref,
      () => ({
        scrollToLocation({ sectionIndex, itemIndex, animated, viewPosition, viewOffset }) {
          const targetIdx = flatRows.findIndex(
            (r) =>
              r.sectionIndex === sectionIndex &&
              ((r.kind === 'item' && r.itemIndex === itemIndex) ||
                (itemIndex === 0 && r.kind === 'header')),
          );
          if (targetIdx >= 0) {
            listRef.current?.scrollToIndex({ index: targetIdx, animated, viewPosition, viewOffset });
          }
        },
        scrollToOffset: (p) => listRef.current?.scrollToOffset(p),
        scrollToEnd: (p) => listRef.current?.scrollToEnd(p),
        recordInteraction: () => listRef.current?.recordInteraction(),
      }),
      [flatRows],
    );

    return React.createElement(FlatList as unknown as React.ComponentType<any>, {
      ...rest,
      ref: listRef,
      data: flatRows,
      keyExtractor: (row: FlattenedSectionRow<ItemT, SectionT>) => row.key,
      renderItem: ({ item: row }: { item: FlattenedSectionRow<ItemT, SectionT> }) => {
        if (row.kind === 'header') {
          const node = renderSectionHeader?.({ section: row.section });
          return SectionSeparatorComponent && row.sectionIndex > 0
            ? React.createElement(
                React.Fragment,
                { key: row.key },
                React.createElement(SectionSeparatorComponent as unknown as React.ComponentType, {
                  key: `${row.key}_sep`,
                }),
                node as unknown as React.ReactNode,
              )
            : (node as unknown as React.ReactNode);
        }
        if (row.kind === 'footer') {
          return renderSectionFooter?.({ section: row.section }) as unknown as React.ReactNode;
        }
        const itemRenderer = row.section.renderItem ?? renderItem;
        return itemRenderer
          ? (itemRenderer({ item: row.item, index: row.itemIndex, section: row.section }) as unknown as React.ReactNode)
          : null;
      },
    }) as unknown as SceneNode;
  }

  return FlatList<FlattenedSectionRow<ItemT, SectionT>>({
    ...rest,
    data: flatRows,
    keyExtractor: (row) => row.key,
    renderItem: ({ item: row }) => {
      if (row.kind === 'header') {
        return renderSectionHeader?.({ section: row.section }) ?? View();
      }
      if (row.kind === 'footer') {
        return renderSectionFooter?.({ section: row.section }) ?? View();
      }
      const itemRenderer = row.section.renderItem ?? renderItem;
      return itemRenderer
        ? itemRenderer({ item: row.item, index: row.itemIndex, section: row.section })
        : View();
    },
  });
}

// ============================================================================
// Animated (RN 0.70 semantics, ./animated.ts)
// ============================================================================

/**
 * Animated host components keep the SceneNode-builder call form outside React rendering
 * (`Animated.View({ style: { translateY } })` resolves the values once); inside React they are
 * `createAnimatedComponent` wrappers that re-render when their values change.
 */
function animatedHost<P extends object>(
  Host: (props: P, ...children: SceneChild[]) => SceneNode
): (props?: P, ...children: SceneChild[]) => SceneNode {
  const Wrapped = createAnimatedComponent(Host as unknown as React.ComponentType<P>);
  function AnimatedHost(props: P = {} as P, ...children: SceneChild[]): SceneNode {
    if (!isInsideReactRender()) {
      return Host(resolveAnimatedProps(props as Record<string, unknown>) as P, ...children);
    }
    return Wrapped(props as P & Record<string, unknown>) as unknown as SceneNode;
  }
  AnimatedHost.displayName = Wrapped.displayName;
  return AnimatedHost;
}

export const Animated = {
  Value: AnimatedValue,
  ValueXY: AnimatedValueXY,
  Interpolation: AnimatedInterpolation,
  Node: AnimatedNode,
  Event: AnimatedEvent,
  decay,
  timing,
  spring,
  add,
  subtract,
  divide,
  multiply,
  modulo,
  diffClamp,
  delay,
  sequence,
  parallel,
  stagger,
  loop,
  event,
  createAnimatedComponent,
  attachNativeEvent,
  forkEvent,
  unforkEvent,
  View: animatedHost(View),
  Text: animatedHost(Text as (props: TextProps, ...children: SceneChild[]) => SceneNode),
  Image: animatedHost(Image),
  ScrollView: animatedHost(ScrollView),
  FlatList: animatedHost(FlatList as (props: FlatListProps<unknown>) => SceneNode),
};

// ============================================================================
// Platform services without native UI here: I18nManager, Keyboard, BackHandler, AccessibilityInfo,
// UIManager, findNodeHandle
// ============================================================================

/** I18nManager on an LTR (en_US) device, as the simulator captures run. */
export const I18nManager = {
  isRTL: false,
  doLeftAndRightSwapInRTL: true,
  getConstants: () => ({ isRTL: false, doLeftAndRightSwapInRTL: true, localeIdentifier: 'en_US' }),
  allowRTL(_allow: boolean): void {},
  forceRTL(_force: boolean): void {},
  swapLeftAndRightInRTL(_swap: boolean): void {},
};

type Subscription = { remove: () => void };
function listenerRegistry<E extends string>() {
  const listeners = new Map<E, Set<(...args: any[]) => unknown>>();
  return {
    add(event: E, listener: (...args: any[]) => unknown): Subscription {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
      return { remove: () => listeners.get(event)?.delete(listener) };
    },
    remove(event: E, listener: (...args: any[]) => unknown): void {
      listeners.get(event)?.delete(listener);
    },
    clear(event?: E): void {
      if (event) listeners.delete(event);
      else listeners.clear();
    },
    emit(event: E, ...args: unknown[]): unknown[] {
      return [...(listeners.get(event) ?? [])].map((l) => l(...args));
    },
  };
}

const keyboardListeners = listenerRegistry<string>();
globalVirtualKeyboardController.subscribe((event: KeyboardEventName, payload: KeyboardEventPayload) => {
  keyboardListeners.emit(event, payload);
});

/** Software keyboard controller wired to FrameLoop / BrowserRuntime focus transitions. */
export const Keyboard = {
  addListener: (
    event: KeyboardEventName | string,
    listener: (e: KeyboardEventPayload) => void
  ) => keyboardListeners.add(event, listener as (e: unknown) => void),
  removeListener: (
    event: KeyboardEventName | string,
    listener: (e: KeyboardEventPayload) => void
  ) => keyboardListeners.remove(event, listener as (e: unknown) => void),
  removeAllListeners: (event?: KeyboardEventName | string) => keyboardListeners.clear(event),
  dismiss(): void {
    globalVirtualKeyboardController.dismiss();
  },
  isVisible: (): boolean => globalVirtualKeyboardController.isVisible(),
  metrics: (): KeyboardCoordinates | undefined => globalVirtualKeyboardController.getMetrics(),
  scheduleLayoutAnimation(_event: unknown): void {},
};

const backHandlerListeners = listenerRegistry<'hardwareBackPress'>();
/** BackHandler (iOS has no hardware back button; listeners run only when invoked explicitly). */
export const BackHandler = {
  addEventListener: (event: 'hardwareBackPress', handler: () => boolean | null | undefined) =>
    backHandlerListeners.add(event, handler),
  removeEventListener: (event: 'hardwareBackPress', handler: () => boolean | null | undefined) =>
    backHandlerListeners.remove(event, handler),
  exitApp(): void {},
};

const accessibilityListeners = listenerRegistry<string>();
/** VoiceOver, Reduce Motion and the other accessibility settings are off in the simulator captures. */
export const AccessibilityInfo = {
  isScreenReaderEnabled: () => Promise.resolve(false),
  isReduceMotionEnabled: () => Promise.resolve(false),
  isBoldTextEnabled: () => Promise.resolve(false),
  isGrayscaleEnabled: () => Promise.resolve(false),
  isInvertColorsEnabled: () => Promise.resolve(false),
  isReduceTransparencyEnabled: () => Promise.resolve(false),
  addEventListener: (event: string, handler: (enabled: boolean) => void) => accessibilityListeners.add(event, handler),
  announceForAccessibility(_announcement: string): void {},
  setAccessibilityFocus(_reactTag: number): void {},
};

const appStateListeners = listenerRegistry<string>();
export const AppState = {
  currentState: 'active' as 'active' | 'background' | 'inactive' | 'unknown' | 'extension',
  isAvailable: true,
  addEventListener: (event: string, handler: (state: string) => void) =>
    appStateListeners.add(event, handler),
};

/** UIManager: only the host components registered here exist as native view managers. */
export const UIManager = {
  getViewManagerConfig: (_viewManagerName: string): null => null,
  hasViewManagerConfig: (_viewManagerName: string) => false,
  setLayoutAnimationEnabledExperimental(_enabled: boolean): void {},
};

/** The host instance of a ref (OpenPeach hosts are SceneNodes, which stand in for native tags). */
export function findNodeHandle(componentOrHandle: unknown): unknown {
  return componentOrHandle ?? null;
}

/**
 * TouchableWithoutFeedback adds no view: it attaches its press handlers to its only child
 * (Libraries/Components/Touchable/TouchableWithoutFeedback.js clones the child).
 */
export function TouchableWithoutFeedback(props: {
  children?: React.ReactNode;
  onPress?: (e?: unknown) => void;
  onPressIn?: (e?: unknown) => void;
  onPressOut?: (e?: unknown) => void;
  onLongPress?: (e?: unknown) => void;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
}) {
  const child = React.Children.only(props.children) as React.ReactElement<Record<string, unknown>>;
  const disabled = Boolean(props.disabled);
  return React.cloneElement(child, {
    onPress: disabled ? undefined : props.onPress,
    onPressIn: disabled ? undefined : props.onPressIn,
    onPressOut: disabled ? undefined : props.onPressOut,
    onLongPress: disabled ? undefined : props.onLongPress,
    testID: props.testID ?? child.props.testID,
    accessibilityLabel: props.accessibilityLabel ?? child.props.accessibilityLabel,
    accessibilityRole: props.accessibilityRole ?? child.props.accessibilityRole,
  });
}

// ============================================================================
// Switch (Libraries/Components/Switch/Switch.js -> RCTSwitch, a UISwitch)
// ============================================================================

export interface SwitchProps {
  value?: boolean;
  disabled?: boolean;
  onValueChange?: (value: boolean) => void;
  onChange?: (event: { nativeEvent: { value: boolean } }) => void;
  thumbColor?: string;
  trackColor?: { true?: string | null; false?: string | null };
  ios_backgroundColor?: string;
  style?: StyleProp<SceneStyle>;
  testID?: string;
  accessibilityLabel?: string;
}

const rgbaCss = (c: readonly number[], a = 1) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;

/**
 * Yoga sizes the switch view to { width: 51, height: 31 }; the UISwitch inside keeps its measured
 * size at that frame's origin (IOS_SWITCH_MEASUREMENT), so it can overhang the Yoga box.
 */
export function Switch(props: SwitchProps = {}): SceneNode {
  const m = IOS_SWITCH_MEASUREMENT;
  const on = props.value === true;
  const flat = StyleSheet.flatten(props.style);
  const toggle = () => {
    const next = !on;
    props.onChange?.({ nativeEvent: { value: next } });
    props.onValueChange?.(next);
  };
  const track = (key: string, color: string) =>
    View({
      key,
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width: m.widthPt,
        height: m.heightPt,
        borderRadius: m.trackCornerRadiusPt,
        backgroundColor: color,
      },
    });
  return View(
    {
      testID: props.testID,
      accessibilityRole: 'switch',
      accessibilityLabel: props.accessibilityLabel,
      onPress: props.disabled ? undefined : toggle,
      style: {
        width: 51,
        height: 31,
        ...flat,
        ...(props.ios_backgroundColor == null ? {} : { backgroundColor: props.ios_backgroundColor, borderRadius: 16 }),
      },
      children: [
        track('track', rgbaCss(m.baseTrackColor, m.baseTrackAlpha)),
        on ? track('tint', props.trackColor?.true ?? rgbaCss(m.defaultOnTintColor)) : null,
        View({
      key: 'thumb',
      style: {
        position: 'absolute',
        left: on ? m.widthPt - m.thumbInsetPt - m.thumbWidthPt : m.thumbInsetPt,
        top: m.thumbInsetPt,
        width: m.thumbWidthPt,
        height: m.thumbHeightPt,
        borderRadius: m.thumbHeightPt / 2,
            backgroundColor: props.thumbColor ?? rgbaCss(m.defaultThumbColor),
          },
        }),
      ],
    } as ViewProps
  );
}

// ============================================================================
// InteractionManager (Libraries/Interaction/InteractionManager.js)
// ============================================================================

type InteractionTask = (() => unknown) | { run: () => unknown; name?: string } | { gen: () => Promise<unknown>; name?: string };

const interactionSet = new Set<number>();
const addInteractionSet = new Set<number>();
const deleteInteractionSet = new Set<number>();
const interactionTaskQueue: InteractionTask[] = [];
// TaskQueue._queueStack: each running PromiseTask gets its own queue, so tasks it schedules run
// before the tasks queued after it; the queue pops once the promise settled and it drained.
type PromiseTaskQueue = { tasks: InteractionTask[]; popable: boolean };
const promiseTaskQueues: PromiseTaskQueue[] = [];
const interactionListeners: Record<string, Set<() => void>> = { interactionStart: new Set(), interactionComplete: new Set() };
let interactionUpdateScheduled = false;
let nextInteractionHandle = 0;

function currentInteractionQueue(): InteractionTask[] {
  let top = promiseTaskQueues.at(-1);
  while (top && top.popable && top.tasks.length === 0) {
    promiseTaskQueues.pop();
    top = promiseTaskQueues.at(-1);
  }
  return top ? top.tasks : interactionTaskQueue;
}

function scheduleInteractionUpdate(): void {
  if (interactionUpdateScheduled) return;
  interactionUpdateScheduled = true;
  if (typeof setImmediate === 'function') {
    setImmediate(processInteractionUpdate);
  } else {
    setTimeout(processInteractionUpdate, 0);
  }
}

function processInteractionUpdate(): void {
  interactionUpdateScheduled = false;
  const interactionCount = interactionSet.size;
  addInteractionSet.forEach((h) => interactionSet.add(h));
  deleteInteractionSet.forEach((h) => interactionSet.delete(h));
  const nextInteractionCount = interactionSet.size;
  if (interactionCount !== 0 && nextInteractionCount === 0) {
    interactionListeners.interactionComplete!.forEach((l) => l());
  } else if (interactionCount === 0 && nextInteractionCount !== 0) {
    interactionListeners.interactionStart!.forEach((l) => l());
  }
  addInteractionSet.clear();
  deleteInteractionSet.clear();
  while (nextInteractionCount === 0) {
    const task = currentInteractionQueue().shift();
    if (!task) break;
    if (typeof task === 'function') task();
    else if ('run' in task) task.run();
    else {
      const queue: PromiseTaskQueue = { tasks: [], popable: false };
      promiseTaskQueues.push(queue);
      task.gen().finally(() => {
        queue.popable = true;
        scheduleInteractionUpdate();
      });
    }
  }
}

export const InteractionManager = {
  Events: { interactionStart: 'interactionStart', interactionComplete: 'interactionComplete' } as const,
  runAfterInteractions(task?: InteractionTask | null) {
    const queued: InteractionTask[] = [];
    const promise = new Promise<void>((resolve) => {
      scheduleInteractionUpdate();
      if (task) queued.push(task);
      queued.push({ run: resolve, name: 'resolve' });
      currentInteractionQueue().push(...queued);
    });
    return {
      then: promise.then.bind(promise),
      done: promise.then.bind(promise),
      cancel() {
        for (const queue of [interactionTaskQueue, ...promiseTaskQueues.map((q) => q.tasks)]) {
          for (const t of queued) {
            const i = queue.indexOf(t);
            if (i !== -1) queue.splice(i, 1);
          }
        }
      },
    };
  },
  createInteractionHandle(): number {
    scheduleInteractionUpdate();
    const handle = ++nextInteractionHandle;
    addInteractionSet.add(handle);
    return handle;
  },
  clearInteractionHandle(handle: number): void {
    scheduleInteractionUpdate();
    addInteractionSet.delete(handle);
    deleteInteractionSet.add(handle);
  },
  addListener(eventType: 'interactionStart' | 'interactionComplete', listener: () => void) {
    interactionListeners[eventType]!.add(listener);
    return { remove: () => interactionListeners[eventType]!.delete(listener) };
  },
  setDeadline(_deadline: number): void {},
};

setAnimatedInteractionHooks(InteractionManager);

// ============================================================================
// NativeModules Registry (Expo / TurboModule / Nitro-style + Identity Tracking)
// ============================================================================

export type NativeModuleArchitecture = 'expo' | 'turbomodule' | 'nitro' | 'legacy';

export interface NativeModuleRegistrationOptions {
  architecture?: NativeModuleArchitecture;
  version?: string;
}

export interface NativeModuleRecord<T extends Record<string, unknown> = Record<string, unknown>> {
  name: string;
  instanceId: string;
  architecture: NativeModuleArchitecture;
  version: string;
  instance: T;
  registeredAt: number;
}

export interface CallbackRecord {
  callbackId: string;
  moduleName: string;
  fn: (...args: unknown[]) => unknown;
  invocations: number;
}

const moduleRegistry = new Map<string, NativeModuleRecord>();
const callbackRegistry = new Map<string, CallbackRecord>();
const callbackFunctionIds = new WeakMap<(...args: unknown[]) => unknown, string>();
let nextModuleInstanceSeq = 1;
let nextCallbackSeq = 1;

export function registerNativeModule<T extends Record<string, unknown>>(
  name: string,
  implementation: T | (() => T),
  options: NativeModuleRegistrationOptions = {}
): NativeModuleRecord<T> {
  const existing = moduleRegistry.get(name);
  const instance =
    typeof implementation === 'function' ? (implementation as () => T)() : implementation;

  const record: NativeModuleRecord<T> = {
    name,
    instanceId: existing ? existing.instanceId : `nm_${nextModuleInstanceSeq++}`,
    architecture: options.architecture ?? 'turbomodule',
    version: options.version ?? '1.0.0',
    instance,
    registeredAt: Date.now(),
  };

  moduleRegistry.set(name, record);
  return record;
}

export function getNativeModule<T extends Record<string, unknown> = Record<string, unknown>>(
  name: string
): T | undefined {
  return moduleRegistry.get(name)?.instance as T | undefined;
}

export function getNativeModuleRecord(name: string): NativeModuleRecord | undefined {
  return moduleRegistry.get(name);
}

export function unregisterNativeModule(name: string): boolean {
  return moduleRegistry.delete(name);
}

export function listNativeModules(): NativeModuleRecord[] {
  return Array.from(moduleRegistry.values());
}

/**
 * Registers a callback function with stable identity tracking across the JS <-> Native boundary.
 * Repeated registration of the exact same function reference preserves its `callbackId`.
 */
export function registerNativeCallback<F extends (...args: any[]) => any>(
  moduleName: string,
  fn: F
): string {
  const existingId = callbackFunctionIds.get(fn);
  if (existingId && callbackRegistry.has(existingId)) {
    return existingId;
  }
  const callbackId = `cb_${nextCallbackSeq++}`;
  callbackFunctionIds.set(fn, callbackId);
  callbackRegistry.set(callbackId, {
    callbackId,
    moduleName,
    fn,
    invocations: 0,
  });
  return callbackId;
}

export function getCallbackIdentity(fn: (...args: any[]) => any): string | undefined {
  return callbackFunctionIds.get(fn);
}

export function invokeNativeCallback(callbackId: string, ...args: unknown[]): unknown {
  const record = callbackRegistry.get(callbackId);
  if (!record) {
    throw new Error(`Native callback not found: ${callbackId}`);
  }
  record.invocations += 1;
  return record.fn(...args);
}

export function getNativeCallbackRecord(callbackId: string): CallbackRecord | undefined {
  return callbackRegistry.get(callbackId);
}

export function resetNativeModules(): void {
  moduleRegistry.clear();
  callbackRegistry.clear();
  nextModuleInstanceSeq = 1;
  nextCallbackSeq = 1;
}

const DEFAULT_RN_DEVICE_INFO: Record<string, unknown> = new Proxy(
  {
    appName: 'OpenPeachApp',
    appVersion: '1.0.0',
    brand: 'Apple',
    buildNumber: '1',
    bundleId: 'com.openpeach.app',
    deviceId: 'iPhone17,1',
    deviceType: 'Handset',
    isTablet: false,
    model: 'iPhone 17 Pro',
    systemName: 'iOS',
    systemVersion: '18.0',
    getUniqueId: async () => 'openpeach-device-0001',
    getUniqueIdSync: () => 'openpeach-device-0001',
    getDeviceId: () => 'iPhone17,1',
    getSystemName: () => 'iOS',
    getSystemVersion: () => '18.0',
    getModel: () => 'iPhone 17 Pro',
    getBrand: () => 'Apple',
    getBundleId: () => 'com.openpeach.app',
    getVersion: () => '1.0.0',
    getBuildNumber: () => '1',
    getApplicationName: () => 'OpenPeachApp',
    getDeviceName: async () => 'iPhone 17 Pro',
    getDeviceNameSync: () => 'iPhone 17 Pro',
    getDeviceType: () => 'Handset',
    isEmulator: async () => true,
    isEmulatorSync: () => true,
    isTabletSync: () => false,
    hasNotch: () => true,
    hasDynamicIsland: () => true,
    addListener: () => {},
    removeListeners: () => {},
  } as Record<string, unknown>,
  {
    get(target, prop) {
      if (typeof prop === 'string' && prop in target) return target[prop];
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      return typeof prop === 'string' && prop.endsWith('Sync')
        ? () => ''
        : async () => '';
    },
  }
);

/**
 * Proxy-backed React Native `NativeModules` namespace.
 * Accessing `NativeModules.MyModule` returns the registered module instance with stable identity.
 */
export const NativeModules: Record<string, Record<string, unknown> | undefined> = new Proxy(
  {} as Record<string, Record<string, unknown> | undefined>,
  {
    get(_target, prop) {
      if (typeof prop !== 'string') return undefined;
      const registered = moduleRegistry.get(prop)?.instance;
      if (registered !== undefined) return registered;
      if (prop === 'RNDeviceInfo') return DEFAULT_RN_DEVICE_INFO;
      return undefined;
    },
    has(_target, prop) {
      return typeof prop === 'string' && (moduleRegistry.has(prop) || prop === 'RNDeviceInfo');
    },
    ownKeys() {
      return Array.from(moduleRegistry.keys());
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (typeof prop === 'string' && moduleRegistry.has(prop)) {
        return {
          enumerable: true,
          configurable: true,
          value: moduleRegistry.get(prop)?.instance,
        };
      }
      if (prop === 'RNDeviceInfo') {
        return {
          enumerable: true,
          configurable: true,
          value: DEFAULT_RN_DEVICE_INFO,
        };
      }
      return undefined;
    },
  }
);

export interface NativeEventSubscription {
  remove: () => void;
}

/**
 * Standard React Native `NativeEventEmitter` compatible with native modules
 * (and safe when `nativeModule` is undefined in headless/web environments).
 */
export class NativeEventEmitter {
  private readonly _nativeModule: Record<string, unknown> | null | undefined;
  private readonly _listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  constructor(nativeModule?: Record<string, unknown> | null) {
    this._nativeModule = nativeModule;
  }

  addListener(
    eventType: string,
    listener: (...args: unknown[]) => void,
    context?: unknown,
  ): NativeEventSubscription {
    const bound = context !== undefined ? listener.bind(context) : listener;
    let set = this._listeners.get(eventType);
    if (!set) {
      set = new Set();
      this._listeners.set(eventType, set);
    }
    set.add(bound);
    const addNative = this._nativeModule?.addListener;
    if (typeof addNative === 'function') {
      try {
        (addNative as (eventName: string) => void)(eventType);
      } catch {
        // ignore native stub error
      }
    }
    return {
      remove: () => {
        set?.delete(bound);
        const removeNative = this._nativeModule?.removeListeners;
        if (typeof removeNative === 'function') {
          try {
            (removeNative as (count: number) => void)(1);
          } catch {
            // ignore
          }
        }
      },
    };
  }

  removeAllListeners(eventType?: string): void {
    if (eventType === undefined) {
      this._listeners.clear();
      return;
    }
    const count = this._listeners.get(eventType)?.size ?? 0;
    this._listeners.delete(eventType);
    const removeNative = this._nativeModule?.removeListeners;
    if (count > 0 && typeof removeNative === 'function') {
      try {
        (removeNative as (n: number) => void)(count);
      } catch {
        // ignore
      }
    }
  }

  removeSubscription(subscription: NativeEventSubscription | null | undefined): void {
    subscription?.remove();
  }

  listenerCount(eventType: string): number {
    return this._listeners.get(eventType)?.size ?? 0;
  }

  emit(eventType: string, ...args: unknown[]): void {
    const set = this._listeners.get(eventType);
    if (!set) return;
    for (const listener of Array.from(set)) {
      listener(...args);
    }
  }
}

export const DeviceEventEmitter = new NativeEventEmitter();

// Expo Modules Core JSI global (`globalThis.expo`) expected by Expo SDK 52+ packages
// (e.g. `expo-modules-core`, `expo-localization`, `expo-splash-screen`, `expo-system-ui`).
class ExpoGlobalEventEmitter extends NativeEventEmitter {
  removeListener(eventType: string, listener: (...args: unknown[]) => void): void {
    const map = (this as unknown as { _listeners: Map<string, Set<(...args: unknown[]) => void>> })._listeners;
    map.get(eventType)?.delete(listener);
  }
}
class ExpoGlobalNativeModule extends ExpoGlobalEventEmitter {}
class ExpoGlobalSharedObject extends ExpoGlobalEventEmitter {
  release(): void {}
}
class ExpoGlobalSharedRef extends ExpoGlobalSharedObject {
  nativeRefType = 'unknown';
}

const expoDefaultModuleCache = new Map<string, Record<string, unknown>>();

function createDefaultExpoNativeModule(moduleName: string): Record<string, unknown> {
  const existing = expoDefaultModuleCache.get(moduleName);
  if (existing) return existing;
  const instance = new ExpoGlobalNativeModule() as unknown as Record<string, unknown>;
  if (moduleName === 'ExpoLinking') {
    instance.getLinkingURL = () => null;
  } else if (moduleName === 'ExpoLocalization') {
    instance.getLocales = () => [
      {
        languageTag: 'en-US',
        languageCode: 'en',
        regionCode: 'US',
        textDirection: 'ltr',
        digitGroupingSeparator: ',',
        decimalSeparator: '.',
        measurementSystem: 'us',
        currencyCode: 'USD',
        currencySymbol: '$',
        temperatureUnit: 'fahrenheit',
      },
    ];
    instance.getCalendars = () => [
      {
        calendar: 'gregory',
        timeZone: 'America/Los_Angeles',
        uses24hourClock: false,
        firstWeekday: 1,
      },
    ];
  }
  const proxied = new Proxy(instance, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (typeof prop === 'symbol' || prop === 'then' || prop === '__esModule') return undefined;
      return (..._args: unknown[]) => undefined;
    },
  });
  expoDefaultModuleCache.set(moduleName, proxied);
  return proxied;
}

const expoModulesProxy = new Proxy(
  {} as Record<string, Record<string, unknown> | undefined>,
  {
    get(_target, prop) {
      if (typeof prop !== 'string') return undefined;
      return NativeModules[prop] ?? createDefaultExpoNativeModule(prop);
    },
    has(_target, prop) {
      return typeof prop === 'string';
    },
  },
);

if (typeof (globalThis as Record<string, unknown>).expo === 'undefined') {
  (globalThis as Record<string, unknown>).expo = {
    EventEmitter: ExpoGlobalEventEmitter,
    NativeModule: ExpoGlobalNativeModule,
    SharedObject: ExpoGlobalSharedObject,
    SharedRef: ExpoGlobalSharedRef,
    modules: expoModulesProxy,
  };
}

// React Native deep-import globals (`globalThis.nativeModuleProxy` and `globalThis.__turboModuleProxy`)
// used by upstream `react-native/Libraries/BatchedBridge/NativeModules.js` and `TurboModuleRegistry.js`
// when third-party libraries deep-import `react-native/Libraries/*` subpaths.
const DEFAULT_BUILTIN_TURBO_MODULES: Record<string, Record<string, unknown>> = {
  PlatformConstants: {
    getConstants: () => ({
      forceTouchAvailable: false,
      interfaceIdiom: 'phone',
      isTesting: false,
      osVersion: String(Platform.Version ?? '18.0'),
      reactNativeVersion: { major: 0, minor: 80, patch: 0, prerelease: null },
      systemName: 'iOS',
    }),
  },
  SourceCode: {
    getConstants: () => ({
      scriptURL: 'http://localhost:8081/index.bundle?platform=ios',
    }),
  },
  StatusBarManager: {
    getConstants: () => ({ HEIGHT: 54 }),
    getHeight: (cb: (result: { height: number }) => void) => cb?.({ height: 54 }),
    setStyle: () => {},
    setHidden: () => {},
    setNetworkActivityIndicatorVisible: () => {},
  },
  DeviceInfo: {
    getConstants: () => ({
      Dimensions: {
        window: Dimensions.get('window'),
        screen: Dimensions.get('screen'),
      },
      isIPhoneX_deprecated: true,
    }),
  },
  UIManager: {
    getConstants: () => ({}),
    getConstantsForViewManager: () => ({}),
    getDefaultEventTypes: () => [],
    getViewManagerConfig: () => ({ Constants: {}, Commands: {}, NativeProps: {} }),
    hasViewManagerConfig: () => true,
    measure: (_tag: number, cb?: (x: number, y: number, w: number, h: number, px: number, py: number) => void) =>
      cb?.(0, 0, 0, 0, 0, 0),
    measureInWindow: (_tag: number, cb?: (x: number, y: number, w: number, h: number) => void) =>
      cb?.(0, 0, 0, 0),
    measureLayout: (_tag: number, _rel: number, _onFail?: () => void, onSuccess?: (x: number, y: number, w: number, h: number) => void) =>
      onSuccess?.(0, 0, 0, 0),
    dispatchViewManagerCommand: () => {},
    createView: () => {},
    updateView: () => {},
    manageChildren: () => {},
    setChildren: () => {},
    configureNextLayoutAnimation: () => {},
  },
  KeyboardObserver: {
    addListener: () => {},
    removeListeners: () => {},
  },
  Appearance: {
    getColorScheme: () => Appearance.getColorScheme(),
    setColorScheme: (scheme: 'light' | 'dark' | null) => setColorScheme(scheme ?? 'light'),
    addListener: () => {},
    removeListeners: () => {},
  },
  AppState: {
    getConstants: () => ({ initialAppState: 'active' }),
    getCurrentAppState: (success?: (state: { app_state: string }) => void) =>
      success?.({ app_state: 'active' }),
    addListener: () => {},
    removeListeners: () => {},
  },
  SettingsManager: {
    getConstants: () => ({ settings: { AppleLocale: 'en_US', AppleLanguages: ['en-US'] } }),
    setValues: () => {},
    deleteValues: () => {},
  },
  I18nManager: {
    getConstants: () => ({ isRTL: false, doLeftAndRightSwapInRTL: true, localeIdentifier: 'en_US' }),
    allowRTL: () => {},
    forceRTL: () => {},
    swapLeftAndRightInRTL: () => {},
  },
};

const fallbackTurboModuleCache = new Map<string, Record<string, unknown>>();

function getFallbackTurboModule(name: string): Record<string, unknown> | null {
  if (name === 'NativeReactNativeFeatureFlagsCxx') return null;
  const cached = fallbackTurboModuleCache.get(name);
  if (cached) return cached;
  const mod = new Proxy(
    {
      getConstants: () => ({}),
      addListener: () => {},
      removeListeners: () => {},
    } as Record<string, unknown>,
    {
      get(target, prop) {
        if (typeof prop === 'string' && prop in target) return target[prop];
        if (typeof prop === 'symbol' || prop === 'then' || prop === '__esModule') return undefined;
        return (..._args: unknown[]) => undefined;
      },
    },
  );
  fallbackTurboModuleCache.set(name, mod);
  return mod;
}

if (typeof (globalThis as Record<string, unknown>).nativeModuleProxy === 'undefined') {
  (globalThis as Record<string, unknown>).nativeModuleProxy = NativeModules;
}
if (typeof (globalThis as Record<string, unknown>).__turboModuleProxy === 'undefined') {
  (globalThis as Record<string, unknown>).__turboModuleProxy = (name: string) =>
    NativeModules[name] ?? DEFAULT_BUILTIN_TURBO_MODULES[name] ?? getFallbackTurboModule(name);
}
// React Native iOS ships with Hermes as its default JS engine; libraries and templates inspect
// `globalThis.HermesInternal.getRuntimeProperties()` to detect Hermes and display engine metadata.
if (typeof (globalThis as Record<string, unknown>).HermesInternal === 'undefined') {
  (globalThis as Record<string, unknown>).HermesInternal = {
    getRuntimeProperties: () => ({
      'Bytecode Version': 96,
      Build: 'Release',
      GC: 'hades',
      'OSS Release Version': `for RN ${ReactNativeVersion.getVersionString()}`,
      'Static Builtins': false,
      'VM Experiments': 0,
    }),
    hasPromise: () => true,
    useEngineQueue: () => true,
  };
}

const IOS_SEMANTIC_PLATFORM_COLORS: Readonly<Record<string, string>> = {
  link: '#007AFF',
  systemBlue: '#007AFF',
  systemGreen: '#34C759',
  systemRed: '#FF3B30',
  systemOrange: '#FF9500',
  systemYellow: '#FFCC00',
  systemGray: '#8E8E93',
  systemGray2: '#AEAEB2',
  systemGray3: '#C7C7CC',
  systemGray4: '#D1D1D6',
  systemGray5: '#E5E5EA',
  systemGray6: '#F2F2F7',
  label: '#000000',
  secondaryLabel: '#3C3C4399',
  tertiaryLabel: '#3C3C434D',
  placeholderText: '#3C3C434D',
  separator: '#3C3C434A',
  opaqueSeparator: '#C6C6C8',
  systemBackground: '#FFFFFF',
  secondarySystemBackground: '#F2F2F7',
  tertiarySystemBackground: '#FFFFFF',
  systemGroupedBackground: '#F2F2F7',
  secondarySystemGroupedBackground: '#FFFFFF',
};

/** Standard React Native `PlatformColor(...names)` for iOS semantic colors. */
export function PlatformColor(...names: string[]): string {
  for (const name of names) {
    const mapped = IOS_SEMANTIC_PLATFORM_COLORS[name];
    if (mapped) return mapped;
  }
  return '#000000';
}

/** Standard React Native `DynamicColorIOS({ light, dark })` helper. */
export function DynamicColorIOS(tuple: { light: string; dark: string }): string {
  return Appearance.getColorScheme() === 'dark' ? tuple.dark : tuple.light;
}

/** Standard React Native `processColor(color)` helper (packs CSS hex/named/rgba into 0xAARRGGBB). */
export function processColor(color: unknown): number | null {
  if (color === null || color === undefined) return null;
  if (typeof color === 'number' && Number.isFinite(color)) return color >>> 0;
  if (typeof color !== 'string') return null;
  const s = color.trim().toLowerCase();
  if (!s || s === 'transparent') return 0x00000000;
  if (s === 'black') return 0xff000000;
  if (s === 'white') return 0xffffffff;
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) : 255;
      return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
      return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
  }
  return 0xff000000;
}

export const TurboModuleRegistry = {
  get<T = Record<string, unknown>>(name: string): T | null {
    const proxy = (globalThis as Record<string, unknown>).__turboModuleProxy;
    if (typeof proxy === 'function') {
      const mod = (proxy as (n: string) => unknown)(name);
      if (mod != null) return mod as T;
    }
    const legacy = NativeModules[name] ?? DEFAULT_BUILTIN_TURBO_MODULES[name];
    return (legacy ?? null) as T | null;
  },
  getEnforcing<T = Record<string, unknown>>(name: string): T {
    const mod = TurboModuleRegistry.get<T>(name);
    if (mod == null) {
      throw new Error(
        `TurboModuleRegistry.getEnforcing(...): '${name}' could not be found.`,
      );
    }
    return mod;
  },
};

// ============================================================================
// React-Compatible JSX Runtime (createElement / jsx / jsxs / jsxDEV / Fragment)
// ============================================================================

export type ComponentType<P = Record<string, any>> = (
  props: P,
  ...children: SceneChild[]
) => SceneNode | SceneNode[];

export const Fragment = Symbol.for('openpeach.react.fragment');

function buildJsxElement(
  type: ComponentType | typeof Fragment | string,
  props: Record<string, any> | null | undefined,
  key?: string
): SceneNode | SceneNode[] {
  const safeProps: Record<string, any> = props ? { ...props } : {};
  if (key !== undefined && safeProps.key === undefined) {
    safeProps.key = key;
  }

  if (type === Fragment) {
    return normalizeChildren(
      safeProps.children !== undefined ? [safeProps.children] : []
    );
  }

  if (typeof type === 'function') {
    return type(safeProps);
  }

  // Fallback for intrinsic string tags
  const { children, ...rest } = safeProps;
  if (type === 'Text' || type === 'span' || type === 'p') {
    return Text({ ...rest, children });
  }
  return View({ ...rest, children });
}

export function createElement(
  type: ComponentType | typeof Fragment | string,
  props?: Record<string, any> | null,
  ...children: SceneChild[]
): SceneNode | SceneNode[] {
  const mergedProps: Record<string, any> = props ? { ...props } : {};
  if (children.length === 1) {
    mergedProps.children = children[0];
  } else if (children.length > 1) {
    mergedProps.children = children;
  }
  return buildJsxElement(type, mergedProps);
}

export function jsx(
  type: ComponentType | typeof Fragment | string,
  props?: Record<string, any> | null,
  key?: string
): SceneNode | SceneNode[] {
  return buildJsxElement(type, props, key);
}

export function jsxs(
  type: ComponentType | typeof Fragment | string,
  props?: Record<string, any> | null,
  key?: string
): SceneNode | SceneNode[] {
  return buildJsxElement(type, props, key);
}

export function jsxDEV(
  type: ComponentType | typeof Fragment | string,
  props?: Record<string, any> | null,
  key?: string
): SceneNode | SceneNode[] {
  return buildJsxElement(type, props, key);
}

export class Component<P = Record<string, any>, S = Record<string, any>> {
  props: P;
  state: S = {} as S;
  constructor(props: P = {} as P) {
    this.props = props;
  }
  setState(partial: Partial<S> | ((prev: S, props: P) => Partial<S>)) {
    const next = typeof partial === 'function' ? partial(this.state, this.props) : partial;
    this.state = { ...this.state, ...next };
  }
  render(): SceneNode | SceneNode[] | null {
    return null;
  }
}

export class PureComponent<P = Record<string, any>, S = Record<string, any>> extends Component<P, S> {}

// ============================================================================
// Lightweight React Hooks (useState / useEffect / useCallback / useMemo / useRef)
// ============================================================================

const _g = globalThis as unknown as {
  __openpeachHookState?: { slots: unknown[]; cursor: number };
};
function getHookState(): { slots: unknown[]; cursor: number } {
  if (!_g.__openpeachHookState) {
    _g.__openpeachHookState = { slots: [], cursor: 0 };
  }
  return _g.__openpeachHookState;
}

export function resetHooks(): void {
  const st = getHookState();
  st.slots.length = 0;
  st.cursor = 0;
}

export function beginHookRender(): void {
  getHookState().cursor = 0;
}

export function useState<T>(
  initialState: T | (() => T)
): [T, (next: T | ((prev: T) => T)) => void] {
  const st = getHookState();
  const idx = st.cursor++;
  if (!(idx in st.slots)) {
    st.slots[idx] =
      typeof initialState === 'function' ? (initialState as () => T)() : initialState;
  }
  const setState = (next: T | ((prev: T) => T)) => {
    const prev = st.slots[idx] as T;
    st.slots[idx] = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
  };
  return [st.slots[idx] as T, setState];
}

export function useRef<T>(initialValue: T): { current: T } {
  const st = getHookState();
  const idx = st.cursor++;
  if (!(idx in st.slots)) {
    st.slots[idx] = { current: initialValue };
  }
  return st.slots[idx] as { current: T };
}

export function useMemo<T>(factory: () => T, _deps?: unknown[]): T {
  return factory();
}

export function useCallback<T extends (...args: any[]) => any>(fn: T, _deps?: unknown[]): T {
  return fn;
}

export function useEffect(_effect: () => void | (() => void), _deps?: unknown[]): void {
  // No-op during synchronous SceneTree snapshot rendering
}

// ============================================================================
// Modal & Alert Overlays (iOS 27.2 Continuous-Squircle Sheets & Alerts)
// ============================================================================

export interface ModalProps {
  key?: string;
  testID?: string;
  visible?: boolean;
  transparent?: boolean;
  animationType?: 'none' | 'slide' | 'fade';
  presentationStyle?: 'fullScreen' | 'pageSheet' | 'formSheet' | 'overFullScreen';
  sheetHeight?: number;
  title?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  onRequestClose?: () => void;
  style?: StyleProp<SceneStyle>;
  children?: SceneChild;
}

export function Modal(props: ModalProps = {}, ...children: SceneChild[]): SceneNode {
  const visible = props.visible !== false;
  if (isInsideReactRender()) {
    if (!visible) {
      return null as unknown as SceneNode;
    }
    const width = props.viewportWidth ?? resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID).width;
    const height = props.viewportHeight ?? resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID).height;
    const resolvedStyle = resolveStyle(props.style);
    const backdropColor = props.transparent ? 'rgba(0, 0, 0, 0.42)' : '#FFFFFF';
    return React.createElement(
      'View',
      {
        key: props.key,
        testID: props.testID ?? 'rn-modal-overlay',
        trapsHitTest: true,
        overlayRole: 'modal',
        style: {
          position: 'absolute',
          left: 0,
          top: 0,
          width,
          height,
          zIndex: 1000,
          ...resolvedStyle,
        },
      },
      React.createElement('Pressable', {
        testID: props.testID ? `${props.testID}-backdrop` : 'rn-modal-backdrop',
        onPress: props.onRequestClose,
        style: {
          position: 'absolute',
          left: 0,
          top: 0,
          width,
          height,
          backgroundColor: backdropColor,
        },
      }),
      React.createElement(
        'View',
        {
          testID: props.testID ? `${props.testID}-content` : 'rn-modal-content',
          trapsHitTest: true,
          overlayRole: 'modal',
          style: {
            position: 'absolute',
            left: 0,
            top: 0,
            width,
            height,
            flexDirection: 'column',
            zIndex: 1001,
          },
        },
        props.children as React.ReactNode
      )
    ) as unknown as SceneNode;
  }
  if (!visible) {
    return {
      type: 'View',
      key: props.key,
      testID: props.testID ?? 'rn-modal-hidden',
      trapsHitTest: false,
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        opacity: 0,
      },
      children: [],
    };
  }

  const allChildren =
    props.children !== undefined ? [props.children, ...children] : children;
  const normalized = normalizeChildren(allChildren);
  const width = props.viewportWidth ?? resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID).width;
  const height = props.viewportHeight ?? resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID).height;

  if (props.presentationStyle === 'pageSheet' || props.presentationStyle === 'formSheet') {
    const sheetNode = buildIOSSheetCard({
      width,
      height,
      sheetHeight: props.sheetHeight,
      title: props.title,
      children: normalized as unknown as SceneNodeInput[],
      onDismiss: props.onRequestClose,
      zIndex: 1050,
      testID: props.testID ?? 'rn-modal-sheet',
    });
    return sheetNode as unknown as SceneNode;
  }

  const resolvedStyle = resolveStyle(props.style);
  const backdrop = buildIOSBackdrop({
    width,
    height,
    color: props.transparent ? 'rgba(0, 0, 0, 0.42)' : '#FFFFFF',
    zIndex: 1000,
    testID: props.testID ? `${props.testID}-backdrop` : 'rn-modal-backdrop',
    onPress: props.onRequestClose,
  });

  return {
    type: 'View',
    key: props.key,
    testID: props.testID ?? 'rn-modal-overlay',
    trapsHitTest: true,
    overlayRole: 'modal',
    style: {
      position: 'absolute',
      left: 0,
      top: 0,
      width,
      height,
      zIndex: 1000,
      ...resolvedStyle,
    },
    children: [
      backdrop as unknown as SceneNode,
      {
        type: 'View',
        testID: props.testID ? `${props.testID}-content` : 'rn-modal-content',
        trapsHitTest: true,
        overlayRole: 'modal',
        style: {
          position: 'absolute',
          left: 0,
          top: 0,
          width,
          height,
          flexDirection: 'column',
          zIndex: 1001,
        },
        children: normalized,
      },
    ],
  };
}

export interface AlertButton {
  text: string;
  style?: 'default' | 'cancel' | 'destructive';
  onPress?: () => void;
}

export interface AlertOptions {
  cancelable?: boolean;
  onDismiss?: () => void;
}

export interface ActiveAlertState {
  title: string;
  message?: string;
  buttons: AlertButton[];
  options?: AlertOptions;
}

let activeAlertState: ActiveAlertState | null = null;

export const Alert = {
  alert(
    title: string,
    message?: string,
    buttons?: AlertButton[],
    options?: AlertOptions
  ): void {
    const normalizedButtons: AlertButton[] =
      Array.isArray(buttons) && buttons.length > 0
        ? buttons.map((b) => ({
            text: b.text || 'OK',
            style: b.style ?? 'default',
            onPress: b.onPress,
          }))
        : [{ text: 'OK', style: 'default' }];

    activeAlertState = {
      title,
      message,
      buttons: normalizedButtons,
      options,
    };
  },

  dismiss(): void {
    const prev = activeAlertState;
    activeAlertState = null;
    prev?.options?.onDismiss?.();
  },

  getActiveAlert(): ActiveAlertState | null {
    return activeAlertState;
  },

  buildAlertNode(
    viewportWidth = resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID).width,
    viewportHeight = resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID).height
  ): SceneNode | null {
    if (!activeAlertState) return null;
    const dialog = buildIOSAlertDialog({
      title: activeAlertState.title,
      message: activeAlertState.message,
      buttons: activeAlertState.buttons as IOSAlertButtonSpec[],
      width: viewportWidth,
      height: viewportHeight,
      onDismiss: () => Alert.dismiss(),
      zIndex: 1100,
    });
    return dialog as unknown as SceneNode;
  },
};

// ============================================================================
// PanResponder (React Native Gesture Bridge)
// ============================================================================

export interface PanResponderGestureState {
  dx: number;
  dy: number;
  vx: number;
  vy: number;
  moveX: number;
  moveY: number;
  x0: number;
  y0: number;
  numberActiveTouches: number;
}

export interface PanResponderCallbacks {
  onStartShouldSetPanResponder?: (evt: unknown, gestureState: PanResponderGestureState) => boolean;
  onMoveShouldSetPanResponder?: (evt: unknown, gestureState: PanResponderGestureState) => boolean;
  onPanResponderGrant?: (evt: unknown, gestureState: PanResponderGestureState) => void;
  onPanResponderMove?: (evt: unknown, gestureState: PanResponderGestureState) => void;
  onPanResponderRelease?: (evt: unknown, gestureState: PanResponderGestureState) => void;
  onPanResponderTerminate?: (evt: unknown, gestureState: PanResponderGestureState) => void;
}

export interface PanResponderHandlers {
  onPanStart: (evt: any) => void;
  onPanMove: (evt: any) => void;
  onPanEnd: (evt: any) => void;
}

export interface PanResponderInstance {
  panHandlers: PanResponderHandlers;
}

function toPanResponderGestureState(evt: any, activeTouches: number): PanResponderGestureState {
  return {
    dx: Number(evt?.deltaX ?? evt?.dx ?? 0),
    dy: Number(evt?.deltaY ?? evt?.dy ?? 0),
    vx: Number(evt?.velocityX ?? 0) / 1000,
    vy: Number(evt?.velocityY ?? 0) / 1000,
    moveX: Number(evt?.x ?? 0),
    moveY: Number(evt?.y ?? 0),
    x0: Number(evt?.startX ?? evt?.x ?? 0),
    y0: Number(evt?.startY ?? evt?.y ?? 0),
    numberActiveTouches: activeTouches,
  };
}

export const PanResponder = {
  create(config: PanResponderCallbacks = {}): PanResponderInstance {
    let granted = false;

    return {
      panHandlers: {
        onPanStart(evt: any) {
          const gs = toPanResponderGestureState(evt, 1);
          const shouldStart = config.onStartShouldSetPanResponder
            ? config.onStartShouldSetPanResponder(evt, gs)
            : config.onMoveShouldSetPanResponder
              ? config.onMoveShouldSetPanResponder(evt, gs)
              : true;
          granted = Boolean(shouldStart);
          if (granted) {
            config.onPanResponderGrant?.(evt, gs);
          }
        },
        onPanMove(evt: any) {
          const gs = toPanResponderGestureState(evt, 1);
          if (!granted) {
            if (config.onMoveShouldSetPanResponder?.(evt, gs)) {
              granted = true;
              config.onPanResponderGrant?.(evt, gs);
            } else {
              return;
            }
          }
          config.onPanResponderMove?.(evt, gs);
        },
        onPanEnd(evt: any) {
          if (!granted) return;
          const gs = toPanResponderGestureState(evt, 0);
          granted = false;
          if (evt?.state === 'cancelled') {
            config.onPanResponderTerminate?.(evt, gs);
          } else {
            config.onPanResponderRelease?.(evt, gs);
          }
        },
      },
    };
  },
};

// ============================================================================
// Appearance, useColorScheme() & Dynamic Type Scale Store
// ============================================================================

export type ColorSchemeName = ColorScheme;

export interface AppearancePreferences {
  colorScheme: ColorScheme;
  dynamicTypeScale: number;
}

export type AppearanceChangeListener = (preferences: AppearancePreferences) => void;

export interface AppearanceSubscription {
  remove: () => void;
}

let activeColorScheme: ColorScheme = 'light';
let activeDynamicTypeScale = 1.0;
const appearanceListeners = new Set<AppearanceChangeListener>();

function emitAppearanceChange(): void {
  const snapshot: AppearancePreferences = {
    colorScheme: activeColorScheme,
    dynamicTypeScale: activeDynamicTypeScale,
  };
  for (const listener of Array.from(appearanceListeners)) {
    try {
      listener(snapshot);
    } catch {
      // Isolate listener errors so other subscribers still update
    }
  }
}

export function setColorScheme(scheme: ColorScheme | null | undefined): ColorScheme {
  const next: ColorScheme = scheme === 'dark' ? 'dark' : 'light';
  if (next !== activeColorScheme) {
    activeColorScheme = next;
    emitAppearanceChange();
  }
  return activeColorScheme;
}

/** iOS Dynamic Type AX5-compatible bounds `[0.82, 3.1]`. */
export const RN_DYNAMIC_TYPE_MIN_SCALE = 0.82;
export const RN_DYNAMIC_TYPE_MAX_SCALE = 3.1;

function clampRnDynamicTypeScale(scale: number): number {
  if (typeof scale !== 'number' || !Number.isFinite(scale)) return 1.0;
  const clamped = Math.min(RN_DYNAMIC_TYPE_MAX_SCALE, Math.max(RN_DYNAMIC_TYPE_MIN_SCALE, scale));
  return Math.round(clamped * 10000) / 10000;
}

export function setDynamicTypeScale(scale: number): number {
  const next = clampRnDynamicTypeScale(scale);
  if (next !== activeDynamicTypeScale) {
    activeDynamicTypeScale = next;
    emitAppearanceChange();
  }
  return activeDynamicTypeScale;
}

export function getDynamicTypeScale(): number {
  return activeDynamicTypeScale;
}

export function getThemeEnvironment(): ThemeEnvironment {
  return {
    colorScheme: activeColorScheme,
    dynamicTypeScale: activeDynamicTypeScale,
  };
}

// Publish live Appearance & DynamicType bridge hook for FabricBridge TurboModules without circular imports.
(globalThis as Record<string, unknown>).__openpeachAppearanceBridge = {
  getColorScheme: () => activeColorScheme,
  setColorScheme: (scheme: ColorScheme | null | undefined) => setColorScheme(scheme),
  getDynamicTypeScale: () => activeDynamicTypeScale,
  setDynamicTypeScale: (scale: number) => setDynamicTypeScale(scale),
};

export const Appearance = {
  getColorScheme(): ColorScheme {
    return activeColorScheme;
  },

  setColorScheme(scheme: ColorScheme | null | undefined): ColorScheme {
    return setColorScheme(scheme);
  },

  getDynamicTypeScale(): number {
    return activeDynamicTypeScale;
  },

  setDynamicTypeScale(scale: number): number {
    return setDynamicTypeScale(scale);
  },

  getThemeTokens() {
    return getThemeTokens(activeColorScheme);
  },

  addChangeListener(listener: AppearanceChangeListener): AppearanceSubscription {
    appearanceListeners.add(listener);
    return {
      remove() {
        appearanceListeners.delete(listener);
      },
    };
  },
};

function subscribeAppearance(onStoreChange: () => void): () => void {
  const sub = Appearance.addChangeListener(() => {
    onStoreChange();
  });
  return () => sub.remove();
}

/**
 * Reactive React hook returning the current color scheme (`'light' | 'dark'`).
 * Automatically re-renders components when `setColorScheme()` or `Appearance.setColorScheme()` is called.
 */
export function useColorScheme(): ColorScheme {
  if (!isInsideReactRender()) {
    return activeColorScheme;
  }
  if (typeof React.useSyncExternalStore === 'function') {
    return React.useSyncExternalStore(
      subscribeAppearance,
      () => activeColorScheme,
      () => activeColorScheme
    );
  }
  const [scheme, setScheme] = React.useState<ColorScheme>(() => activeColorScheme);
  React.useEffect(() => {
    setScheme(activeColorScheme);
    const sub = Appearance.addChangeListener((prefs) => {
      setScheme(prefs.colorScheme);
    });
    return () => sub.remove();
  }, []);
  return scheme;
}

/**
 * Reactive React hook returning the current clamped Dynamic Type scale factor (`[0.85, 1.5]`).
 */
export function useDynamicTypeScale(): number {
  if (!isInsideReactRender()) {
    return activeDynamicTypeScale;
  }
  if (typeof React.useSyncExternalStore === 'function') {
    return React.useSyncExternalStore(
      subscribeAppearance,
      () => activeDynamicTypeScale,
      () => activeDynamicTypeScale
    );
  }
  const [scale, setScale] = React.useState<number>(() => activeDynamicTypeScale);
  React.useEffect(() => {
    setScale(activeDynamicTypeScale);
    const sub = Appearance.addChangeListener((prefs) => {
      setScale(prefs.dynamicTypeScale);
    });
    return () => sub.remove();
  }, []);
  return scale;
}

/** React Native `ScaledSize`: logical points, pixel ratio and the text-size multiplier. */
export interface ScaledSize {
  width: number;
  height: number;
  scale: number;
  fontScale: number;
}

export interface WindowMetrics {
  width: number;
  height: number;
  scale: number;
}

export type DimensionsChangeListener = (dimensions: { window: ScaledSize; screen: ScaledSize }) => void;

const defaultWindowPreset = resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID);
let activeWindowMetrics: WindowMetrics = {
  width: defaultWindowPreset.width,
  height: defaultWindowPreset.height,
  scale: defaultWindowPreset.scale,
};
let windowSnapshot: ScaledSize | null = null;
const dimensionsListeners = new Set<DimensionsChangeListener>();

function currentWindowSize(): ScaledSize {
  if (!windowSnapshot || windowSnapshot.fontScale !== activeDynamicTypeScale) {
    windowSnapshot = { ...activeWindowMetrics, fontScale: activeDynamicTypeScale };
  }
  return windowSnapshot;
}

function emitDimensionsChange(): void {
  const size = currentWindowSize();
  for (const listener of dimensionsListeners) {
    listener({ window: size, screen: size });
  }
}

/**
 * Points `Dimensions` / `useWindowDimensions` at the simulated device. Hosts call this when they
 * mount an app or switch the device preset.
 */
export function setWindowDimensions(metrics: WindowMetrics): ScaledSize {
  const { width, height, scale } = metrics;
  if (
    width !== activeWindowMetrics.width ||
    height !== activeWindowMetrics.height ||
    scale !== activeWindowMetrics.scale
  ) {
    activeWindowMetrics = { width, height, scale };
    windowSnapshot = null;
    emitDimensionsChange();
  }
  return currentWindowSize();
}

// The simulated app owns the whole display, so `window` and `screen` report the same size (as on iOS).
export const Dimensions = {
  get(_dim: 'window' | 'screen'): ScaledSize {
    return currentWindowSize();
  },

  addEventListener(_type: 'change', listener: DimensionsChangeListener): { remove(): void } {
    dimensionsListeners.add(listener);
    return {
      remove() {
        dimensionsListeners.delete(listener);
      },
    };
  },
};

function subscribeWindow(onStoreChange: () => void): () => void {
  const dims = Dimensions.addEventListener('change', onStoreChange);
  const appearance = Appearance.addChangeListener(onStoreChange);
  return () => {
    dims.remove();
    appearance.remove();
  };
}

/** Reactive hook returning the simulated window size; re-renders on device or Dynamic Type changes. */
export function useWindowDimensions(): ScaledSize {
  if (!isInsideReactRender()) {
    return currentWindowSize();
  }
  return React.useSyncExternalStore(subscribeWindow, currentWindowSize, currentWindowSize);
}

export const PixelRatio = {
  get(): number {
    return currentWindowSize().scale || 3;
  },
  getFontScale(): number {
    return currentWindowSize().fontScale || 1;
  },
  getPixelSizeForLayoutSize(layoutSize: number): number {
    return Math.round(layoutSize * PixelRatio.get());
  },
  roundToNearestPixel(layoutSize: number): number {
    const ratio = PixelRatio.get();
    return Math.round(layoutSize * ratio) / ratio;
  },
  startDetecting(): void {},
};

export default {
  Component,
  PureComponent,
  Fragment,
  useState,
  useRef,
  useMemo,
  useCallback,
  useEffect,
  useColorScheme,
  useDynamicTypeScale,
  useWindowDimensions,
  Dimensions,
  PixelRatio,
  createElement,
  jsx,
  jsxs,
  jsxDEV,
  View,
  SafeAreaView,
  StatusBar,
  getDevServer,
  ActivityIndicator,
  RefreshControl,
  KeyboardAvoidingView,
  Text,
  Image,
  TouchableOpacity,
  TouchableHighlight,
  Pressable,
  TextInput,
  ScrollView,
  FlatList,
  VirtualizedList,
  SectionList,
  Modal,
  Alert,
  Appearance,
  setColorScheme,
  setDynamicTypeScale,
  getDynamicTypeScale,
  getThemeEnvironment,
  PanResponder,
  Linking,
  Platform,
  ReactNativeVersion,
  StyleSheet,
  Animated,
  NativeModules,
  NativeEventEmitter,
  DeviceEventEmitter,
  TurboModuleRegistry,
  PlatformColor,
  DynamicColorIOS,
  processColor,
  AppState,
};

export {
  Linking,
  ExpoLocation,
  ExpoImage,
  ExpoFont,
  ExpoImagePicker,
  MockBridgeBus,
  mockBridgeBus,
  resetMockBridgeBus,
  triggerMockDeepLink,
  triggerMockNotification,
  DEFAULT_VIRTUAL_FS_ROOT,
  PermissionStatus,
  Accuracy,
  MediaTypeOptions,
  type BridgePermissionKey,
  type BridgePermissionValue,
  type PermissionStatusValue,
  type PermissionResponse,
  type KnownBridgeModule,
  type BridgeModuleName,
  type BridgeCallLogEntry,
  type LocationObjectCoords,
  type LocationObject,
  type MockLocationOverride,
  type LocationOptions,
  type LocationSubscription,
  type LocationCallback,
  type ExpoImageContentFit,
  type ExpoImageSource,
  type ExpoImagePlaceholder,
  type ExpoImageTransition,
  type ExpoImageProps,
  type FontSource,
  type ImagePickerAsset,
  type ImagePickerResult,
  type ImagePickerOptions,
  type BrowserFilePickerHandler,
  type FontRegistryHook,
  type LinkingSubscription,
  type LinkingUrlListener,
  type MockCameraFrame,
  type MockMediaPlaybackState,
  type MockMediaState,
  type MockNotificationPayload,
  type MockNotificationInput,
  type NotificationListener,
  type MockHapticEvent,
  type HapticEventListener,
  type MockShareEntry,
  type MockShareInput,
  type VirtualFileEntry,
  type NetworkConnectionType,
  type MockNetworkState,
  type NetworkStateListener,
  type SensorType,
  type SensorReading,
  type SensorReadingInput,
  type SensorListener,
  type MockBleCharacteristic,
  type MockBlePeripheral,
  type BlePeripheralListener,
  type BleNotifyEvent,
  type BleNotifyListener,
  type MockBridgeState,
  type MockBridgeStateListener,
  type BridgeCallLogListener,
} from './runtime/expo-core.ts';

// ============================================================================
// M4 Re-exports: Native Module Compiler, Metro-Compat Bun Bundler, RN Runner
// ============================================================================

export {
  compileNativeModuleSource,
  compileAndRegisterNativeModule,
  compileAndLoadDeviceModule,
  type NativeSourceLanguage,
  type CompileNativeModuleOptions,
  type CompiledNativeLibrary,
  type LoadNativeModuleOptions,
  type LoadedNativeModule,
  type OpenPeachDeviceInfo,
  type OpenPeachScreenMetrics,
  type OpenPeachDeviceNativeModule,
} from './native-module-compiler.ts';

export {
  createMetroCompatPlugin,
  createCommunityStubFallbackPlugin,
  resetCommunityStubDiagnostics,
  bundleReactNativeApp,
  type BundlerDiagnostic,
  type CreateMetroCompatPluginOptions,
  type BundleReactNativeOptions,
  type BundledReactNativeApp,
} from './bundler.ts';

export {
  applyReactNativeFlexLayout,
  runReactNativeApp,
  type RunReactNativeAppOptions,
  type RunReactNativeAppResult,
} from './rn-runner.ts';

export {
  createFabricRoot,
  renderFabricRoot,
  renderToFabricSceneTree,
  flushFabricSync,
  type FabricErrorRecord,
  type CreateFabricRootOptions,
  type FabricRoot,
  type ReactFabricRendererMode,
} from './fabric-renderer.ts';

export {
  DEFAULT_ASSET_HTTP_PREFIX,
  STATIC_ASSET_MIME_TYPES,
  ProjectResolutionError,
  resolveLocalNodeModule,
  buildStaticAssetRecord,
  serveProjectAsset,
  resolveReactNativeProject,
  scanExpoRouterAppDir,
  createProjectResolverPlugin,
  bundleResolvedReactNativeProject,
  type ProjectKind,
  type ProjectAssetKind,
  type StaticAssetMode,
  type ResolvedProjectAsset,
  type LocalPackageResolution,
  type ResolveProjectOptions,
  type ResolvedReactNativeProject,
  type ServedProjectAsset,
  type ProjectResolverPluginOptions,
  type BundleResolvedProjectOptions,
  type BundledResolvedProject,
} from './project-resolver.ts';

export {
  ExpoRouter,
  ExpoRouterProvider,
  ExpoRouterStore,
  createExpoRouterStore,
  expoRouterStore,
  resetExpoRouterStore,
  router as expoRouter,
  Stack as ExpoRouterStack,
  Tabs as ExpoRouterTabs,
  Slot as ExpoRouterSlot,
  Link as ExpoRouterLink,
  Redirect as ExpoRouterRedirect,
  Unmatched as ExpoRouterUnmatched,
  useRouter,
  useLocalSearchParams,
  useGlobalSearchParams,
  usePathname,
  useSegments,
  useFocusEffect,
  matchExpoRoute,
  parseHref,
  parseDeepLinkToHref,
  normalizePathname,
  type ExpoRouterSegmentKind,
  type ExpoRouterPresentation,
  type ExpoRouterSegment,
  type ExpoRouterScreenOptions,
  type ExpoRouterLayoutEntry,
  type ExpoRouterRouteEntry,
  type ExpoRouterManifest,
  type ExpoRouterHref,
  type ExpoRouterHrefObject,
  type ExpoRouterParams,
  type ExpoRouterMatchResult,
  type ExpoRouterHistoryEntry,
  type ExpoRouterInstance,
  type ExpoRouterComponentMap,
  type ExpoRouterProviderProps,
} from './runtime/expo-router.ts';

export {
  AsyncStorage,
  SecureStore,
  SecureStoreInvalidKeyError,
  SECURE_STORE_INVALID_KEY_MESSAGE,
  DEFAULT_PREVIEW_ID,
  sanitizePreviewId,
  resolvePreviewId,
  getStoragePrefix,
  getStorageDbName,
  validateSecureStoreKey,
  createStorageBridges,
  configureStorageBridges,
  reloadStorageBridges,
  resetStorageBridges,
  type StorageNamespace,
  type StorageBackendMode,
  type StorageBridgeConfig,
  type ResetStorageOptions,
  type AsyncStorageCallback,
  type AsyncStorageMultiCallback,
  type AsyncStorageStatic,
  type SecureStoreOptions,
  type SecureStoreStatic,
  type StorageBridgeInstance,
} from './runtime/storage.ts';

export {
  ExpoCamera,
  CameraView,
  CameraType,
  useCameraPermissions,
  ExpoAV,
  ExpoAudio,
  Audio,
  AudioSound,
  Video,
  ResizeMode,
  useAudioPlayer,
  createAudioPlayer,
  ExpoNotifications,
  DEFAULT_ACTION_IDENTIFIER,
  triggerMockNotificationResponse,
  ExpoHaptics,
  ImpactFeedbackStyle,
  NotificationFeedbackType,
  ExpoClipboard,
  ExpoSharing,
  ExpoFileSystem,
  EncodingType,
  resetVirtualFileSystem,
  ExpoConstants,
  ExecutionEnvironment,
  configureExpoConstants,
  ExpoDevice,
  DeviceType,
  configureExpoDevice,
  expoDeviceStateFromPreset,
  applyDeviceToExpoBridges,
  NetInfo,
  NetInfoStateType,
  useNetInfo,
  getExtendedBridgePreviewId,
  setExtendedBridgePreviewId,
  resetExtendedBridges,
  type CameraFacing,
  type CameraPictureOptions,
  type CameraCapturedPicture,
  type CameraViewProps,
  type CameraViewRef,
  type AVPlaybackSource,
  type AVPlaybackStatus,
  type AVPlaybackStatusToSet,
  type PlaybackStatusListener,
  type VideoProps,
  type VideoRef,
  type ExpoAudioPlayer,
  type NotificationContentInput,
  type NotificationRequestInput,
  type ExpoNotification,
  type ExpoNotificationResponse,
  type NotificationSubscription,
  type NotificationReceivedListener,
  type NotificationResponseListener,
  type SharingOptions,
  type FileSystemEncodingType,
  type FileInfo,
  type ExpoConfigShape,
  type DeviceTypeValue,
  type NetInfoState,
  type NetInfoChangeHandler,
} from './runtime/expo-extended.ts';

export {
  Svg,
  Path,
  Rect,
  Circle,
  Ellipse,
  Line,
  Polyline,
  Polygon,
  G,
  Defs,
  LinearGradient,
  RadialGradient,
  Stop,
  ClipPath,
  Text as SvgText,
  TSpan,
  SvgXml,
  parseSvgXml,
  parseSvgXmlToVectorDrawList,
  lowerSvgReactTreeToVectorDrawList,
  parseViewBox,
  parseSvgPoints,
  parseSvgTransform,
  type SvgProps,
  type SvgXmlProps,
  type PathProps,
  type RectProps,
  type CircleProps,
  type EllipseProps,
  type LineProps,
  type PolylineProps,
  type PolygonProps,
  type GProps,
  type DefsProps,
  type LinearGradientProps,
  type RadialGradientProps,
  type StopProps,
  type ClipPathProps,
  type TextProps as SvgTextProps,
  type TSpanProps,
  type ParsedSvgXmlResult,
} from './runtime/svg.ts';

export function codegenNativeComponent<Props = Record<string, unknown>>(
  componentName: string,
  _options?: Record<string, unknown>
): (props?: Props) => SceneNode {
  const HostComponent = (props: Props = {} as Props): SceneNode => {
    const p = (props ?? {}) as Record<string, unknown>;
    if (isInsideReactRender()) {
      return React.createElement('View', p) as unknown as SceneNode;
    }
    return View(p as ViewProps);
  };
  (HostComponent as unknown as { displayName?: string }).displayName = componentName;
  return HostComponent;
}

export function requireNativeComponent<Props = Record<string, unknown>>(
  viewName: string
): (props?: Props) => SceneNode {
  return codegenNativeComponent<Props>(viewName);
}

export function codegenNativeCommands<T extends Record<string, (...args: unknown[]) => unknown>>(
  options?: { supportedCommands?: ReadonlyArray<keyof T & string> }
): T {
  const cmds: Record<string, (...args: unknown[]) => void> = {};
  for (const name of options?.supportedCommands ?? []) {
    cmds[name] = () => {};
  }
  return cmds as T;
}

const registeredApps = new Map<string, () => unknown>();

export const AppRegistry = {
  registerComponent(appKey: string, componentProvider: () => unknown): string {
    registeredApps.set(appKey, componentProvider);
    const comp = typeof componentProvider === 'function' ? componentProvider() : componentProvider;
    (globalThis as Record<string, unknown>).__openpeachRegisteredRoot = comp;
    return appKey;
  },
  getAppKeys(): string[] {
    return Array.from(registeredApps.keys());
  },
  getRunnable(appKey: string): { run: () => unknown } | undefined {
    const provider = registeredApps.get(appKey);
    return provider ? { run: provider } : undefined;
  },
  runApplication(appKey: string): unknown {
    return registeredApps.get(appKey)?.();
  },
};

export function unstable_batchedUpdates<T>(callback: () => T): T {
  return callback();
}

export * as openpeachKit from './openpeach-kit.ts';



