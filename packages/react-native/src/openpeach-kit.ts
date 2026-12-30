/**
 * @openpeach/react-native — Clean-room OpenPeach Kit (`openpeach-kit.ts`)
 *
 * Clean-room stub primitives module (equivalent to `peach-kit`) providing:
 * - `haptics`: impact / notification / selection / pattern playback & strength wired to `mockBridgeBus`
 * - `animation`: Apple SwiftUI spring physics conversion (`response/dampingFraction`, `duration/bounce`, `mass/stiffness/damping`)
 * - `materials`: `ProgressiveBlurView` component emitting `BlurView` with validated progressive mask metadata
 * - `text`: `NumericText` component using `Intl.NumberFormat` with `contentTransition: 'numericText'`
 * - `ui`: SwiftUI-aligned `@expo/ui/swift-ui` host & primitives (`Host`, stacks, controls, shapes, gradients, glass)
 * - `runtime`: platform, permissions, notifications, alerts, device settings & runtime context injection
 */

import React from 'react';
import {
  DEFAULT_DEVICE_PRESET_ID,
  resolveDevicePreset,
  type DeviceOS,
  type DevicePresetId,
} from '../../core/src/device-presets.ts';
import {
  DeviceSettingsStore,
  type DeviceSettings,
} from '../../core/src/device-settings.ts';
import {
  Alert,
  Platform,
  type ActiveAlertState,
  type SceneStyle,
  type StyleProp,
} from './index.ts';
import { getActiveDevicePreset } from './runtime/expo-extended.ts';
import {
  mockBridgeBus,
  type BridgePermissionKey,
  type BridgePermissionValue,
  type MockHapticEvent,
  type MockNotificationPayload,
} from './runtime/mock-bus.ts';

// ============================================================================
// 1. Haptics
// ============================================================================

export type ImpactStyle = 'light' | 'medium' | 'heavy' | 'soft' | 'rigid';
export type NotificationType = 'success' | 'warning' | 'error';

const IMPACT_STYLE_SET: ReadonlySet<string> = new Set([
  'light',
  'medium',
  'heavy',
  'soft',
  'rigid',
]);

const NOTIFICATION_TYPE_SET: ReadonlySet<string> = new Set([
  'success',
  'warning',
  'error',
]);

export type HapticPatternStep =
  | ImpactStyle
  | NotificationType
  | 'selection'
  | { kind: 'impact'; style: ImpactStyle }
  | { kind: 'notification'; type: NotificationType }
  | { kind: 'selection' }
  | { intensity: number; sharpness?: number; durationMs?: number };

export type HapticPattern = HapticPatternStep | readonly HapticPatternStep[];

const HAPTIC_STRENGTH_TABLE: Readonly<Record<string, number>> = Object.freeze({
  selection: 0.25,
  soft: 0.3,
  light: 0.4,
  medium: 0.65,
  success: 0.7,
  rigid: 0.8,
  warning: 0.8,
  error: 0.95,
  heavy: 1.0,
});

export function isImpactStyle(value: unknown): value is ImpactStyle {
  return typeof value === 'string' && IMPACT_STYLE_SET.has(value);
}

export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && NOTIFICATION_TYPE_SET.has(value);
}

function impact(style: ImpactStyle = 'medium'): MockHapticEvent {
  if (!isImpactStyle(style)) {
    throw new RangeError(
      `openpeach-kit haptics.impact: invalid style "${String(style)}". Expected one of light, medium, heavy, soft, rigid.`
    );
  }
  return mockBridgeBus.recordHapticEvent('impact', style);
}

function notification(type: NotificationType = 'success'): MockHapticEvent {
  if (!isNotificationType(type)) {
    throw new RangeError(
      `openpeach-kit haptics.notification: invalid type "${String(type)}". Expected one of success, warning, error.`
    );
  }
  return mockBridgeBus.recordHapticEvent('notification', type);
}

function selection(): MockHapticEvent {
  return mockBridgeBus.recordHapticEvent('selection', 'selection');
}

function intensityToImpactStyle(intensity: number): ImpactStyle {
  const clamped = Math.min(1, Math.max(0, intensity));
  if (clamped <= 0.3) return 'soft';
  if (clamped <= 0.5) return 'light';
  if (clamped <= 0.72) return 'medium';
  if (clamped <= 0.86) return 'rigid';
  return 'heavy';
}

function stepStrength(step: HapticPatternStep): number {
  if (typeof step === 'string') {
    return HAPTIC_STRENGTH_TABLE[step] ?? 0.5;
  }
  if ('intensity' in step) {
    return Number.isFinite(step.intensity) ? Math.min(1, Math.max(0, step.intensity)) : 0.5;
  }
  if (step.kind === 'impact') return HAPTIC_STRENGTH_TABLE[step.style] ?? 0.65;
  if (step.kind === 'notification') return HAPTIC_STRENGTH_TABLE[step.type] ?? 0.7;
  return HAPTIC_STRENGTH_TABLE.selection!;
}

function playSingleStep(step: HapticPatternStep): MockHapticEvent {
  if (typeof step === 'string') {
    if (step === 'selection') return selection();
    if (isImpactStyle(step)) return impact(step);
    if (isNotificationType(step)) return notification(step);
    throw new RangeError(`openpeach-kit playHapticPattern: unrecognized pattern "${step}".`);
  }
  if ('intensity' in step) {
    return impact(intensityToImpactStyle(step.intensity));
  }
  if (step.kind === 'impact') return impact(step.style);
  if (step.kind === 'notification') return notification(step.type);
  if (step.kind === 'selection') return selection();
  throw new RangeError('openpeach-kit playHapticPattern: invalid haptic step object.');
}

function playHapticPattern(pattern: HapticPattern): MockHapticEvent[] {
  const steps = Array.isArray(pattern) ? pattern : [pattern];
  return steps.map((step) => playSingleStep(step));
}

function hapticStrength(pattern: HapticPattern): number {
  const steps = Array.isArray(pattern) ? pattern : [pattern];
  if (steps.length === 0) return 0;
  let peak = 0;
  for (const step of steps) {
    const s = stepStrength(step);
    if (s > peak) peak = s;
  }
  return Math.round(peak * 10000) / 10000;
}

export const haptics = Object.freeze({
  impact,
  notification,
  selection,
  playHapticPattern,
  hapticStrength,
  isImpactStyle,
  isNotificationType,
});

// ============================================================================
// 2. Animation (Apple SwiftUI Spring Physics Conversion)
// ============================================================================

export type SpringParams =
  | { response: number; dampingFraction: number; mass?: number }
  | { duration: number; bounce?: number; mass?: number }
  | { mass?: number; stiffness: number; damping: number };

export interface SpringPhysics {
  mass: number;
  stiffness: number;
  damping: number;
}

export interface SpringResponseParams {
  response: number;
  dampingFraction: number;
}

/**
 * Converts Apple's SwiftUI `Spring(duration:bounce:)` into `{ response, dampingFraction }`.
 * - `bounce = 0` -> critically damped (`dampingFraction = 1`)
 * - `bounce > 0` -> underdamped (`dampingFraction = 1 - bounce`)
 * - `bounce < 0` -> overdamped (`dampingFraction = 1 / (1 + bounce)`)
 */
function springResponse(params: { duration: number; bounce?: number }): SpringResponseParams {
  const duration = params.duration;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(
      `openpeach-kit animation.springResponse: duration must be a positive finite number, received ${String(duration)}.`
    );
  }
  const rawBounce = params.bounce ?? 0;
  if (typeof rawBounce !== 'number' || !Number.isFinite(rawBounce)) {
    throw new RangeError(
      `openpeach-kit animation.springResponse: bounce must be a finite number, received ${String(rawBounce)}.`
    );
  }
  const bounce = Math.min(1, Math.max(-0.99, rawBounce));
  const dampingFraction = bounce >= 0 ? 1 - bounce : 1 / (1 + bounce);
  return {
    response: Math.round(duration * 1_000_000) / 1_000_000,
    dampingFraction: Math.round(dampingFraction * 1_000_000) / 1_000_000,
  };
}

/**
 * Converts `{ response, dampingFraction }`, `{ duration, bounce }`, or
 * `{ mass, stiffness, damping }` into canonical `{ mass, stiffness, damping }`.
 */
function spring(params?: SpringParams): SpringPhysics {
  if (!params) {
    return spring({ duration: 0.5, bounce: 0, mass: 1 });
  }

  const mass = params.mass ?? 1;
  if (typeof mass !== 'number' || !Number.isFinite(mass) || mass <= 0) {
    throw new RangeError(
      `openpeach-kit animation.spring: mass must be a positive finite number, received ${String(mass)}.`
    );
  }

  if ('stiffness' in params && 'damping' in params) {
    if (!Number.isFinite(params.stiffness) || params.stiffness <= 0) {
      throw new RangeError(
        `openpeach-kit animation.spring: stiffness must be > 0, received ${String(params.stiffness)}.`
      );
    }
    if (!Number.isFinite(params.damping) || params.damping < 0) {
      throw new RangeError(
        `openpeach-kit animation.spring: damping must be >= 0, received ${String(params.damping)}.`
      );
    }
    return {
      mass,
      stiffness: Math.round(params.stiffness * 10000) / 10000,
      damping: Math.round(params.damping * 10000) / 10000,
    };
  }

  let response: number;
  let dampingFraction: number;

  if ('response' in params) {
    response = params.response;
    dampingFraction = params.dampingFraction;
    if (!Number.isFinite(response) || response <= 0) {
      throw new RangeError(
        `openpeach-kit animation.spring: response must be > 0, received ${String(response)}.`
      );
    }
    if (!Number.isFinite(dampingFraction) || dampingFraction < 0) {
      throw new RangeError(
        `openpeach-kit animation.spring: dampingFraction must be >= 0, received ${String(dampingFraction)}.`
      );
    }
  } else {
    const converted = springResponse({ duration: params.duration, bounce: params.bounce });
    response = converted.response;
    dampingFraction = converted.dampingFraction;
  }

  const omega = (2 * Math.PI) / response;
  const stiffness = mass * omega * omega;
  const damping = 2 * dampingFraction * Math.sqrt(stiffness * mass);

  return {
    mass,
    stiffness: Math.round(stiffness * 10000) / 10000,
    damping: Math.round(damping * 10000) / 10000,
  };
}

export const animation = Object.freeze({
  spring,
  springResponse,
});

// ============================================================================
// 3. Materials — ProgressiveBlurView
// ============================================================================

export type ProgressiveBlurDirection = 'top' | 'bottom' | 'center';

export type ProgressiveBlurStyle =
  | 'regular'
  | 'light'
  | 'dark'
  | 'prominent'
  | 'systemMaterial'
  | 'systemThinMaterial'
  | 'systemUltraThinMaterial'
  | 'systemThickMaterial'
  | 'systemChromeMaterial';

const VALID_BLUR_DIRECTIONS: ReadonlySet<string> = new Set(['top', 'bottom', 'center']);

const VALID_BLUR_STYLES: ReadonlySet<string> = new Set([
  'regular',
  'light',
  'dark',
  'prominent',
  'systemMaterial',
  'systemThinMaterial',
  'systemUltraThinMaterial',
  'systemThickMaterial',
  'systemChromeMaterial',
]);

export interface ProgressiveBlurMaskSpec {
  direction: ProgressiveBlurDirection;
  startOffset: number;
  maxRadius: number;
  stops: ReadonlyArray<{ location: number; blurFactor: number }>;
}

export interface ProgressiveBlurViewProps {
  maxRadius?: number;
  direction?: ProgressiveBlurDirection;
  startOffset?: number;
  blurStyle?: ProgressiveBlurStyle;
  testID?: string;
  style?: StyleProp<SceneStyle>;
  children?: React.ReactNode;
}

function buildProgressiveStops(
  direction: ProgressiveBlurDirection,
  startOffset: number
): ReadonlyArray<{ location: number; blurFactor: number }> {
  const s = Math.round(startOffset * 10000) / 10000;
  if (direction === 'top') {
    return [
      { location: 0, blurFactor: 1 },
      { location: s, blurFactor: 1 },
      { location: 1, blurFactor: 0 },
    ];
  }
  if (direction === 'bottom') {
    return [
      { location: 0, blurFactor: 0 },
      { location: s, blurFactor: 0 },
      { location: 1, blurFactor: 1 },
    ];
  }
  const half = s / 2;
  return [
    { location: 0, blurFactor: 0 },
    { location: Math.max(0, 0.5 - half), blurFactor: 1 },
    { location: Math.min(1, 0.5 + half), blurFactor: 1 },
    { location: 1, blurFactor: 0 },
  ];
}

export function ProgressiveBlurView(props: ProgressiveBlurViewProps): React.ReactElement {
  const maxRadius = props.maxRadius ?? 20;
  const direction = props.direction ?? 'top';
  const startOffset = props.startOffset ?? 0;
  const blurStyle = props.blurStyle ?? 'regular';

  if (typeof maxRadius !== 'number' || !Number.isFinite(maxRadius) || maxRadius < 0) {
    throw new RangeError(
      `ProgressiveBlurView: maxRadius must be a finite number >= 0, received ${String(maxRadius)}.`
    );
  }
  if (!VALID_BLUR_DIRECTIONS.has(direction)) {
    throw new RangeError(
      `ProgressiveBlurView: direction must be 'top', 'bottom', or 'center', received "${String(direction)}".`
    );
  }
  if (
    typeof startOffset !== 'number' ||
    !Number.isFinite(startOffset) ||
    startOffset < 0 ||
    startOffset > 1
  ) {
    throw new RangeError(
      `ProgressiveBlurView: startOffset must be in [0, 1], received ${String(startOffset)}.`
    );
  }
  if (!VALID_BLUR_STYLES.has(blurStyle)) {
    throw new RangeError(
      `ProgressiveBlurView: invalid blurStyle "${String(blurStyle)}".`
    );
  }

  const progressiveMask: ProgressiveBlurMaskSpec = {
    direction,
    startOffset,
    maxRadius,
    stops: buildProgressiveStops(direction, startOffset),
  };

  return React.createElement(
    'BlurView',
    {
      testID: props.testID ?? 'openpeach-progressive-blur-view',
      blurStyle,
      maxRadius,
      direction,
      startOffset,
      progressiveBlur: true,
      progressiveMask,
      style: props.style,
    },
    props.children
  );
}

export const materials = Object.freeze({
  ProgressiveBlurView,
});

// ============================================================================
// 4. Text — NumericText
// ============================================================================

export interface NumericTextProps {
  value: number;
  locale?: string;
  formatOptions?: Intl.NumberFormatOptions;
  animation?: SpringParams | 'default' | 'none';
  prefix?: string;
  suffix?: string;
  testID?: string;
  style?: StyleProp<SceneStyle>;
}

export function NumericText(props: NumericTextProps): React.ReactElement {
  const {
    value,
    locale = 'en-US',
    formatOptions,
    animation: animProp = 'default',
    prefix = '',
    suffix = '',
    testID,
    style,
  } = props;

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(
      `NumericText: value must be a finite number, received ${String(value)}.`
    );
  }

  const formattedNumber = new Intl.NumberFormat(locale, formatOptions).format(value);
  const formattedText = `${prefix}${formattedNumber}${suffix}`;

  const animationMeta =
    animProp === 'none'
      ? { enabled: false as const, mode: 'none' as const }
      : animProp === 'default'
        ? {
            enabled: true as const,
            mode: 'spring' as const,
            physics: spring({ duration: 0.35, bounce: 0.15 }),
          }
        : {
            enabled: true as const,
            mode: 'spring' as const,
            physics: spring(animProp),
          };

  return React.createElement(
    'Text',
    {
      testID: testID ?? 'openpeach-numeric-text',
      contentTransition: 'numericText',
      animation: animationMeta,
      numericValue: value,
      locale,
      style,
    },
    formattedText
  );
}

export const text = Object.freeze({
  NumericText,
});

// ============================================================================
// 5. UI — SwiftUI-aligned `@expo/ui/swift-ui` Host & Primitives
// ============================================================================

export interface SwiftUIModifier {
  [key: string]: unknown;
}

export interface SwiftUIBaseProps {
  testID?: string;
  style?: StyleProp<SceneStyle>;
  modifiers?: readonly SwiftUIModifier[];
  accessibilityLabel?: string;
  children?: React.ReactNode;
}

function applyStyleProp(target: SceneStyle, style: StyleProp<SceneStyle> | undefined): void {
  if (!style) return;
  if (Array.isArray(style)) {
    for (const item of style) {
      applyStyleProp(target, item as StyleProp<SceneStyle>);
    }
    return;
  }
  if (typeof style === 'object') {
    Object.assign(target, style);
  }
}

function mergeStyleWithModifiers(
  baseStyle: SceneStyle,
  propStyle?: StyleProp<SceneStyle>,
  modifiers?: readonly SwiftUIModifier[]
): SceneStyle {
  const merged: SceneStyle = { ...baseStyle };
  if (Array.isArray(modifiers)) {
    for (const mod of modifiers) {
      if (!mod || typeof mod !== 'object') continue;
      if (typeof mod.padding === 'number') merged.padding = mod.padding;
      if (typeof mod.opacity === 'number') merged.opacity = mod.opacity;
      if (typeof mod.cornerRadius === 'number') merged.borderRadius = mod.cornerRadius;
      if (typeof mod.foregroundStyle === 'string') merged.color = mod.foregroundStyle;
      if (typeof mod.background === 'string') merged.backgroundColor = mod.background;
      if (mod.background && typeof mod.background === 'object' && 'color' in mod.background) {
        const bgColor = (mod.background as { color?: unknown }).color;
        if (typeof bgColor === 'string') merged.backgroundColor = bgColor;
      }
      if (mod.frame && typeof mod.frame === 'object') {
        const f = mod.frame as { width?: number; height?: number };
        if (typeof f.width === 'number') merged.width = f.width;
        if (typeof f.height === 'number') merged.height = f.height;
      }
      if (mod.font && typeof mod.font === 'object') {
        const f = mod.font as { size?: number; weight?: string | number };
        if (typeof f.size === 'number') merged.fontSize = f.size;
        if (f.weight !== undefined) merged.fontWeight = f.weight;
      }
    }
  }
  applyStyleProp(merged, propStyle);
  return merged;
}

function mapAlignment(alignment?: string): SceneStyle['alignItems'] {
  switch (alignment) {
    case 'leading':
    case 'top':
      return 'flex-start';
    case 'trailing':
    case 'bottom':
      return 'flex-end';
    case 'center':
    default:
      return 'center';
  }
}

export interface HostProps extends SwiftUIBaseProps {
  matchContents?: boolean;
  colorScheme?: 'light' | 'dark';
}

export function Host(props: HostProps): React.ReactElement {
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-host',
      swiftUIPrimitive: 'Host',
      matchContents: Boolean(props.matchContents),
      colorScheme: props.colorScheme,
      style: mergeStyleWithModifiers({ flexDirection: 'column' }, props.style, props.modifiers),
    },
    props.children
  );
}

export interface StackProps extends SwiftUIBaseProps {
  spacing?: number;
  alignment?: string;
}

export function HStack(props: StackProps): React.ReactElement {
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-hstack',
      swiftUIPrimitive: 'HStack',
      style: mergeStyleWithModifiers(
        {
          flexDirection: 'row',
          alignItems: mapAlignment(props.alignment),
          ...(props.spacing !== undefined ? { gap: props.spacing } : {}),
        },
        props.style,
        props.modifiers
      ),
    },
    props.children
  );
}

export function VStack(props: StackProps): React.ReactElement {
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-vstack',
      swiftUIPrimitive: 'VStack',
      style: mergeStyleWithModifiers(
        {
          flexDirection: 'column',
          alignItems: mapAlignment(props.alignment),
          ...(props.spacing !== undefined ? { gap: props.spacing } : {}),
        },
        props.style,
        props.modifiers
      ),
    },
    props.children
  );
}

export function ZStack(props: StackProps): React.ReactElement {
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-zstack',
      swiftUIPrimitive: 'ZStack',
      alignment: props.alignment ?? 'center',
      style: mergeStyleWithModifiers(
        {
          position: 'relative',
          alignItems: mapAlignment(props.alignment),
          justifyContent: 'center',
        },
        props.style,
        props.modifiers
      ),
    },
    props.children
  );
}

export interface SpacerProps extends SwiftUIBaseProps {
  minLength?: number;
}

export function Spacer(props: SpacerProps): React.ReactElement {
  return React.createElement('View', {
    testID: props.testID ?? 'swiftui-spacer',
    swiftUIPrimitive: 'Spacer',
    style: mergeStyleWithModifiers(
      {
        flex: 1,
        ...(props.minLength !== undefined ? { minWidth: props.minLength, minHeight: props.minLength } : {}),
      },
      props.style,
      props.modifiers
    ),
  });
}

export interface DividerProps extends SwiftUIBaseProps {
  color?: string;
}

export function Divider(props: DividerProps): React.ReactElement {
  return React.createElement('View', {
    testID: props.testID ?? 'swiftui-divider',
    swiftUIPrimitive: 'Divider',
    style: mergeStyleWithModifiers(
      {
        height: 0.5,
        backgroundColor: props.color ?? '#C6C6C8',
        alignSelf: 'stretch',
      },
      props.style,
      props.modifiers
    ),
  });
}

export interface SwiftUIScrollViewProps extends SwiftUIBaseProps {
  axes?: 'vertical' | 'horizontal' | 'both';
  showsIndicators?: boolean;
}

export function ScrollView(props: SwiftUIScrollViewProps): React.ReactElement {
  const horizontal = props.axes === 'horizontal';
  return React.createElement(
    'ScrollView',
    {
      testID: props.testID ?? 'swiftui-scrollview',
      swiftUIPrimitive: 'ScrollView',
      horizontal,
      showsIndicators: props.showsIndicators ?? true,
      style: mergeStyleWithModifiers(
        {
          flex: 1,
          flexDirection: horizontal ? 'row' : 'column',
          overflow: 'hidden',
        },
        props.style,
        props.modifiers
      ),
    },
    props.children
  );
}

export interface ListProps extends SwiftUIBaseProps {
  listStyle?: 'automatic' | 'plain' | 'grouped' | 'insetGrouped' | 'sidebar';
}

export function List(props: ListProps): React.ReactElement {
  return React.createElement(
    'ScrollView',
    {
      testID: props.testID ?? 'swiftui-list',
      swiftUIPrimitive: 'List',
      listStyle: props.listStyle ?? 'insetGrouped',
      style: mergeStyleWithModifiers(
        {
          flex: 1,
          flexDirection: 'column',
          backgroundColor: props.listStyle === 'plain' ? '#FFFFFF' : '#F2F2F7',
        },
        props.style,
        props.modifiers
      ),
    },
    props.children
  );
}

export interface SectionProps extends SwiftUIBaseProps {
  title?: string;
  header?: React.ReactNode;
  footer?: React.ReactNode;
}

export function Section(props: SectionProps): React.ReactElement {
  const sectionChildren: React.ReactNode[] = [];
  if (props.title) {
    sectionChildren.push(
      React.createElement(
        'Text',
        {
          key: 'section-title',
          style: { fontSize: 13, fontWeight: '600', color: '#6E6E73', paddingBottom: 6 },
        },
        props.title
      )
    );
  }
  if (props.header) sectionChildren.push(props.header);
  if (props.children) sectionChildren.push(props.children);
  if (props.footer) sectionChildren.push(props.footer);

  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-section',
      swiftUIPrimitive: 'Section',
      style: mergeStyleWithModifiers(
        { flexDirection: 'column', gap: 6, paddingVertical: 8 },
        props.style,
        props.modifiers
      ),
    },
    ...sectionChildren
  );
}

export function Text(props: SwiftUIBaseProps): React.ReactElement {
  return React.createElement(
    'Text',
    {
      testID: props.testID ?? 'swiftui-text',
      swiftUIPrimitive: 'Text',
      accessibilityLabel: props.accessibilityLabel,
      style: mergeStyleWithModifiers({ fontSize: 17, color: '#000000' }, props.style, props.modifiers),
    },
    props.children
  );
}

export interface SwiftUIButtonProps extends SwiftUIBaseProps {
  label?: string;
  systemImage?: string;
  variant?: 'default' | 'bordered' | 'borderedProminent' | 'borderless' | 'plain';
  disabled?: boolean;
  onPress?: () => void;
}

export function Button(props: SwiftUIButtonProps): React.ReactElement {
  const isProminent = props.variant === 'borderedProminent';
  const isBordered = isProminent || props.variant === 'bordered';
  const buttonChildren: React.ReactNode[] = [];
  if (props.label) {
    buttonChildren.push(
      React.createElement(
        'Text',
        {
          key: 'label',
          style: { fontSize: 17, color: isProminent ? '#FFFFFF' : '#007AFF' },
        },
        props.label
      )
    );
  }
  if (props.children) buttonChildren.push(props.children);

  return React.createElement(
    'Pressable',
    {
      testID: props.testID ?? 'swiftui-button',
      swiftUIPrimitive: 'Button',
      systemImage: props.systemImage,
      variant: props.variant ?? 'default',
      disabled: props.disabled,
      accessibilityRole: 'button',
      accessibilityLabel: props.accessibilityLabel ?? props.label,
      onPress: props.disabled ? undefined : props.onPress,
      style: mergeStyleWithModifiers(
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          paddingHorizontal: isBordered ? 14 : 4,
          paddingVertical: isBordered ? 8 : 4,
          borderRadius: isBordered ? 10 : 0,
          backgroundColor: isProminent
            ? '#007AFF'
            : isBordered
              ? 'rgba(0, 122, 255, 0.12)'
              : 'transparent',
        },
        props.style,
        props.modifiers
      ),
    },
    ...buttonChildren
  );
}

export interface ToggleProps extends SwiftUIBaseProps {
  label?: string;
  isOn?: boolean;
  value?: boolean;
  disabled?: boolean;
  onIsOnChange?: (isOn: boolean) => void;
  onValueChange?: (value: boolean) => void;
}

export function Toggle(props: ToggleProps): React.ReactElement {
  const checked = props.isOn ?? props.value ?? false;
  const handleChange = (next: boolean) => {
    if (props.disabled) return;
    props.onIsOnChange?.(next);
    props.onValueChange?.(next);
  };
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-toggle',
      swiftUIPrimitive: 'Toggle',
      isOn: Boolean(checked),
      accessibilityLabel: props.accessibilityLabel ?? props.label,
      accessibilityState: {
        checked: Boolean(checked),
        ...(props.disabled ? { disabled: true } : {}),
      },
      style: mergeStyleWithModifiers(
        { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
        props.style,
        props.modifiers
      ),
    },
    props.label
      ? React.createElement('Text', { key: 'label', style: { fontSize: 17, color: '#000000' } }, props.label)
      : null,
    React.createElement('Switch', {
      key: 'switch',
      value: checked,
      disabled: props.disabled,
      accessibilityRole: 'switch',
      accessibilityLabel: props.accessibilityLabel ?? props.label,
      onValueChange: handleChange,
      onPress: () => handleChange(!checked),
    })
  );
}

export function Switch(props: ToggleProps): React.ReactElement {
  const checked = props.value ?? props.isOn ?? false;
  const handleChange = (next: boolean) => {
    if (props.disabled) return;
    props.onValueChange?.(next);
    props.onIsOnChange?.(next);
  };
  return React.createElement('Switch', {
    testID: props.testID ?? 'swiftui-switch',
    swiftUIPrimitive: 'Switch',
    value: checked,
    disabled: props.disabled,
    accessibilityRole: 'switch',
    accessibilityLabel: props.accessibilityLabel ?? props.label,
    onValueChange: handleChange,
    onPress: () => handleChange(!checked),
    style: mergeStyleWithModifiers({ width: 51, height: 31 }, props.style, props.modifiers),
  });
}

export interface SliderProps extends SwiftUIBaseProps {
  value?: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onValueChange?: (value: number) => void;
}

export function Slider(props: SliderProps): React.ReactElement {
  const min = props.min ?? 0;
  const max = props.max ?? 1;
  const value = Math.min(max, Math.max(min, props.value ?? min));
  const fraction = max > min ? (value - min) / (max - min) : 0;
  return React.createElement('View', {
    testID: props.testID ?? 'swiftui-slider',
    swiftUIPrimitive: 'Slider',
    accessibilityRole: 'adjustable',
    accessibilityLabel: props.accessibilityLabel,
    value,
    min,
    max,
    step: props.step,
    fraction,
    disabled: props.disabled,
    onValueChange: props.onValueChange,
    style: mergeStyleWithModifiers(
      { height: 28, borderRadius: 14, backgroundColor: '#E5E5EA', justifyContent: 'center' },
      props.style,
      props.modifiers
    ),
  });
}

export interface StepperProps extends SwiftUIBaseProps {
  label?: string;
  value?: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onValueChange?: (value: number) => void;
}

export function Stepper(props: StepperProps): React.ReactElement {
  const step = props.step ?? 1;
  const value = props.value ?? 0;
  const decrement = () => {
    if (props.disabled) return;
    const next = props.min !== undefined ? Math.max(props.min, value - step) : value - step;
    props.onValueChange?.(next);
  };
  const increment = () => {
    if (props.disabled) return;
    const next = props.max !== undefined ? Math.min(props.max, value + step) : value + step;
    props.onValueChange?.(next);
  };
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-stepper',
      swiftUIPrimitive: 'Stepper',
      value,
      min: props.min,
      max: props.max,
      step,
      style: mergeStyleWithModifiers(
        { flexDirection: 'row', alignItems: 'center', gap: 8 },
        props.style,
        props.modifiers
      ),
    },
    props.label
      ? React.createElement('Text', { key: 'label', style: { fontSize: 17 } }, props.label)
      : null,
    React.createElement(
      'Pressable',
      {
        key: 'dec',
        testID: `${props.testID ?? 'swiftui-stepper'}-decrement`,
        accessibilityRole: 'button',
        accessibilityLabel: 'Decrement',
        onPress: decrement,
        style: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: '#E5E5EA' },
      },
      React.createElement('Text', null, '-')
    ),
    React.createElement(
      'Pressable',
      {
        key: 'inc',
        testID: `${props.testID ?? 'swiftui-stepper'}-increment`,
        accessibilityRole: 'button',
        accessibilityLabel: 'Increment',
        onPress: increment,
        style: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: '#E5E5EA' },
      },
      React.createElement('Text', null, '+')
    )
  );
}

export interface PickerProps extends SwiftUIBaseProps {
  label?: string;
  options?: readonly string[];
  selectedIndex?: number;
  variant?: 'segmented' | 'menu' | 'wheel' | 'inline';
  onOptionSelected?: (event: { index: number; option: string }) => void;
}

export function Picker(props: PickerProps): React.ReactElement {
  const options = props.options ?? [];
  const selectedIndex = props.selectedIndex ?? 0;
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-picker',
      swiftUIPrimitive: 'Picker',
      variant: props.variant ?? 'segmented',
      selectedIndex,
      options,
      style: mergeStyleWithModifiers(
        { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 8, backgroundColor: '#E5E5EA', padding: 2 },
        props.style,
        props.modifiers
      ),
    },
    ...options.map((option, index) =>
      React.createElement(
        'Pressable',
        {
          key: `${index}-${option}`,
          testID: `${props.testID ?? 'swiftui-picker'}-option-${index}`,
          accessibilityRole: 'button',
          onPress: () => props.onOptionSelected?.({ index, option }),
          style: {
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 6,
            backgroundColor: index === selectedIndex ? '#FFFFFF' : 'transparent',
          },
        },
        React.createElement('Text', { style: { fontSize: 13, fontWeight: index === selectedIndex ? '600' : '400' } }, option)
      )
    )
  );
}

export interface ProgressViewProps extends SwiftUIBaseProps {
  progress?: number;
  total?: number;
  variant?: 'linear' | 'circular';
  color?: string;
}

export function ProgressView(props: ProgressViewProps): React.ReactElement {
  const total = props.total && props.total > 0 ? props.total : 1;
  const fraction =
    props.progress !== undefined && Number.isFinite(props.progress)
      ? Math.min(1, Math.max(0, props.progress / total))
      : undefined;
  return React.createElement('View', {
    testID: props.testID ?? 'swiftui-progress-view',
    swiftUIPrimitive: 'ProgressView',
    accessibilityRole: 'progressbar',
    progress: fraction,
    variant: props.variant ?? (fraction !== undefined ? 'linear' : 'circular'),
    color: props.color ?? '#007AFF',
    style: mergeStyleWithModifiers(
      {
        height: props.variant === 'circular' ? 24 : 4,
        width: props.variant === 'circular' ? 24 : undefined,
        borderRadius: 2,
        backgroundColor: '#E5E5EA',
      },
      props.style,
      props.modifiers
    ),
  });
}

export interface SwiftUITextFieldProps extends SwiftUIBaseProps {
  value?: string;
  defaultValue?: string;
  placeholder?: string;
  onChangeText?: (text: string) => void;
}

export function TextField(props: SwiftUITextFieldProps): React.ReactElement {
  return React.createElement('TextInput', {
    testID: props.testID ?? 'swiftui-textfield',
    swiftUIPrimitive: 'TextField',
    value: props.value,
    defaultValue: props.defaultValue,
    placeholder: props.placeholder,
    onChangeText: props.onChangeText,
    accessibilityLabel: props.accessibilityLabel ?? props.placeholder,
    style: mergeStyleWithModifiers(
      {
        fontSize: 16,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 10,
        backgroundColor: '#F2F2F7',
      },
      props.style,
      props.modifiers
    ),
  });
}

export function SecureField(props: SwiftUITextFieldProps): React.ReactElement {
  return React.createElement('TextInput', {
    testID: props.testID ?? 'swiftui-securefield',
    swiftUIPrimitive: 'SecureField',
    secureTextEntry: true,
    value: props.value,
    defaultValue: props.defaultValue,
    placeholder: props.placeholder,
    onChangeText: props.onChangeText,
    accessibilityLabel: props.accessibilityLabel ?? props.placeholder,
    style: mergeStyleWithModifiers(
      {
        fontSize: 16,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 10,
        backgroundColor: '#F2F2F7',
      },
      props.style,
      props.modifiers
    ),
  });
}

export interface SwiftUIImageProps extends SwiftUIBaseProps {
  systemName?: string;
  source?: string | { uri: string };
  size?: number;
  color?: string;
}

export function Image(props: SwiftUIImageProps): React.ReactElement {
  const uri = typeof props.source === 'string' ? props.source : props.source?.uri;
  return React.createElement('Image', {
    testID: props.testID ?? (props.systemName ? `swiftui-image-${props.systemName}` : 'swiftui-image'),
    swiftUIPrimitive: 'Image',
    systemName: props.systemName,
    source: uri ? { uri } : undefined,
    tintColor: props.color,
    accessibilityLabel: props.accessibilityLabel ?? props.systemName,
    style: mergeStyleWithModifiers(
      {
        ...(props.size !== undefined ? { width: props.size, height: props.size } : {}),
        ...(props.color ? { color: props.color } : {}),
      },
      props.style,
      props.modifiers
    ),
  });
}

export interface ShapeProps extends SwiftUIBaseProps {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  cornerRadius?: number;
}

export function Rectangle(props: ShapeProps): React.ReactElement {
  return React.createElement('View', {
    testID: props.testID ?? 'swiftui-rectangle',
    swiftUIPrimitive: 'Rectangle',
    style: mergeStyleWithModifiers(
      {
        backgroundColor: props.fill ?? 'transparent',
        ...(props.stroke ? { borderColor: props.stroke, borderWidth: props.strokeWidth ?? 1 } : {}),
      },
      props.style,
      props.modifiers
    ),
  });
}

export function RoundedRectangle(props: ShapeProps): React.ReactElement {
  return React.createElement('View', {
    testID: props.testID ?? 'swiftui-rounded-rectangle',
    swiftUIPrimitive: 'RoundedRectangle',
    style: mergeStyleWithModifiers(
      {
        borderRadius: props.cornerRadius ?? 12,
        backgroundColor: props.fill ?? 'transparent',
        ...(props.stroke ? { borderColor: props.stroke, borderWidth: props.strokeWidth ?? 1 } : {}),
      },
      props.style,
      props.modifiers
    ),
  });
}

export function Capsule(props: ShapeProps): React.ReactElement {
  return React.createElement('View', {
    testID: props.testID ?? 'swiftui-capsule',
    swiftUIPrimitive: 'Capsule',
    style: mergeStyleWithModifiers(
      {
        borderRadius: 9999,
        backgroundColor: props.fill ?? 'transparent',
        ...(props.stroke ? { borderColor: props.stroke, borderWidth: props.strokeWidth ?? 1 } : {}),
      },
      props.style,
      props.modifiers
    ),
  });
}

export function Circle(props: ShapeProps): React.ReactElement {
  return React.createElement('View', {
    testID: props.testID ?? 'swiftui-circle',
    swiftUIPrimitive: 'Circle',
    style: mergeStyleWithModifiers(
      {
        borderRadius: 9999,
        backgroundColor: props.fill ?? 'transparent',
        ...(props.stroke ? { borderColor: props.stroke, borderWidth: props.strokeWidth ?? 1 } : {}),
      },
      props.style,
      props.modifiers
    ),
  });
}

export interface LinearGradientProps extends SwiftUIBaseProps {
  colors: readonly string[];
  startPoint?: { x: number; y: number };
  endPoint?: { x: number; y: number };
  locations?: readonly number[];
}

export function LinearGradient(props: LinearGradientProps): React.ReactElement {
  const startPoint = props.startPoint ?? { x: 0.5, y: 0 };
  const endPoint = props.endPoint ?? { x: 0.5, y: 1 };
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-linear-gradient',
      swiftUIPrimitive: 'LinearGradient',
      colors: [...props.colors],
      startPoint,
      endPoint,
      locations: props.locations ? [...props.locations] : undefined,
      style: mergeStyleWithModifiers(
        {
          backgroundColor: props.colors[0] ?? 'transparent',
          linearGradient: {
            colors: [...props.colors],
            start: startPoint,
            end: endPoint,
            ...(props.locations ? { locations: [...props.locations] } : {}),
          },
        },
        props.style,
        props.modifiers
      ),
    },
    props.children
  );
}

export interface GlassEffectContainerProps extends SwiftUIBaseProps {
  spacing?: number;
  material?: 'regular' | 'clear' | 'thin' | 'thick' | 'chrome';
  interactive?: boolean;
  tintColor?: string;
}

export function GlassEffectContainer(props: GlassEffectContainerProps): React.ReactElement {
  const glassEffect = {
    material: props.material ?? 'regular',
    interactive: Boolean(props.interactive),
    ...(props.tintColor ? { tintColor: props.tintColor } : {}),
  };
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'swiftui-glass-effect-container',
      swiftUIPrimitive: 'GlassEffectContainer',
      glassEffect,
      spacing: props.spacing,
      style: mergeStyleWithModifiers(
        {
          flexDirection: 'row',
          ...(props.spacing !== undefined ? { gap: props.spacing } : {}),
        },
        props.style,
        props.modifiers
      ),
    },
    props.children
  );
}

export const ui = Object.freeze({
  Host,
  HStack,
  VStack,
  ZStack,
  Spacer,
  Divider,
  ScrollView,
  List,
  Section,
  Text,
  Button,
  Toggle,
  Switch,
  Slider,
  Stepper,
  Picker,
  ProgressView,
  TextField,
  SecureField,
  Image,
  Rectangle,
  RoundedRectangle,
  Capsule,
  Circle,
  LinearGradient,
  GlassEffectContainer,
});

// ============================================================================
// 6. Runtime Introspection & Context
// ============================================================================

export interface OpenPeachKitPlatformInfo {
  os: DeviceOS;
  version: string;
  devicePresetId: DevicePresetId;
  isSimulator: true;
}

export interface OpenPeachKitRuntimeContext {
  platform?: DeviceOS;
  osVersion?: string;
  devicePresetId?: DevicePresetId;
  settingsStore?: DeviceSettingsStore;
  settings?: Partial<DeviceSettings>;
  getAlerts?: () => ActiveAlertState[];
}

const defaultKitSettingsStore = new DeviceSettingsStore();
let kitRuntimeContext: OpenPeachKitRuntimeContext = {};

export function setOpenPeachKitRuntimeContext(
  ctx: Partial<OpenPeachKitRuntimeContext> | null
): void {
  if (ctx === null) {
    kitRuntimeContext = {};
    defaultKitSettingsStore.reset();
    return;
  }
  kitRuntimeContext = { ...kitRuntimeContext, ...ctx };
  if (ctx.settings) {
    const activeStore = kitRuntimeContext.settingsStore ?? defaultKitSettingsStore;
    activeStore.update(ctx.settings);
  }
}

function getPlatform(): OpenPeachKitPlatformInfo {
  const activePreset = kitRuntimeContext.devicePresetId
    ? resolveDevicePreset(kitRuntimeContext.devicePresetId)
    : getActiveDevicePreset() ?? resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID);

  return {
    os: kitRuntimeContext.platform ?? activePreset.os ?? (Platform.OS as DeviceOS),
    version:
      kitRuntimeContext.osVersion ??
      activePreset.osVersion ??
      String(Platform.Version ?? '27.2'),
    devicePresetId: activePreset.id,
    isSimulator: true,
  };
}

function getSystemPermissions(): Record<BridgePermissionKey, BridgePermissionValue> {
  return { ...mockBridgeBus.getState().permissions };
}

function getNativeNotifications(): MockNotificationPayload[] {
  return mockBridgeBus.getNotifications();
}

function getNativeAlerts(): ActiveAlertState[] {
  if (kitRuntimeContext.getAlerts) {
    return kitRuntimeContext.getAlerts();
  }
  const active = Alert.getActiveAlert();
  return active ? [{ ...active, buttons: active.buttons.map((b) => ({ ...b })) }] : [];
}

function getDeviceSettings(): DeviceSettings {
  if (kitRuntimeContext.settingsStore) {
    return kitRuntimeContext.settingsStore.get();
  }
  return defaultKitSettingsStore.get();
}

export const runtime = Object.freeze({
  getPlatform,
  getSystemPermissions,
  getNativeNotifications,
  getNativeAlerts,
  getDeviceSettings,
  setOpenPeachKitRuntimeContext,
});

export default {
  haptics,
  animation,
  materials,
  text,
  ui,
  runtime,
};
