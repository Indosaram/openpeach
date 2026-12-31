/**
 * @openpeach/react-native — 7 Latest Visually-Verified iOS System Controls & Bridges
 *
 * Implements clean-room, browser-safe runtime modules and SceneNode builders for:
 *   1. `@callstack/liquid-glass` (`LiquidGlassView`, `LiquidGlassContainerView`)
 *   2. `expo-glass-effect` (`GlassView`, `GlassContainer`, `isLiquidGlassAvailable`)
 *   3. `expo-local-authentication` (`authenticateAsync` + Light/Dark iOS Passcode Prompt scene)
 *   4. `react-native-context-menu-view` (`ContextMenu` + translucent iOS Context Menu scene)
 *   5. `expo-audio` microphone permission prompt (`requestMicrophonePermissionsAsync` + alert scene)
 *   6. `expo-symbols` (`SymbolView` with monochrome/hierarchical/palette/multicolor + weights)
 *   7. `expo-system-ui` (`setBackgroundColorAsync`, `getBackgroundColorAsync`, `setUserInterfaceStyleAsync`)
 */

import React from 'react';
import {
  PermissionStatus,
  buildPermissionResponse,
  mockBridgeBus,
  type PermissionResponse,
} from './mock-bus.ts';
import type { SceneNode } from '../index.ts';

// ============================================================================
// 1. @callstack/liquid-glass & 2. expo-glass-effect
// ============================================================================

export type LiquidGlassEffect = 'regular' | 'clear' | 'none';
export type LiquidGlassColorScheme = 'light' | 'dark' | 'system';

export interface LiquidGlassViewProps {
  testID?: string;
  effect?: LiquidGlassEffect;
  interactive?: boolean;
  tintColor?: string;
  colorScheme?: LiquidGlassColorScheme;
  style?: Record<string, unknown>;
  children?: React.ReactNode;
}

export interface LiquidGlassContainerViewProps {
  testID?: string;
  spacing?: number;
  style?: Record<string, unknown>;
  children?: React.ReactNode;
}

export function isLiquidGlassAvailable(): boolean {
  return true;
}

export function LiquidGlassView(props: LiquidGlassViewProps): React.ReactElement {
  const effect = props.effect ?? 'regular';
  const baseStyle: Record<string, unknown> = {
    backdropBlurSigma: effect === 'none' ? 0 : effect === 'clear' ? 12 : 24,
    backgroundColor:
      props.tintColor ??
      (props.colorScheme === 'dark' ? 'rgba(36, 36, 40, 0.52)' : 'rgba(255, 255, 255, 0.58)'),
    borderWidth: effect === 'none' ? 0 : 0.75,
    borderColor:
      props.colorScheme === 'dark' ? 'rgba(255, 255, 255, 0.18)' : 'rgba(255, 255, 255, 0.75)',
    borderRadius: 20,
    ...(props.style ?? {}),
  };
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'liquid-glass-view',
      'data-liquid-glass': effect,
      'data-liquid-glass-interactive': props.interactive ? 'true' : 'false',
      style: baseStyle,
    },
    props.children
  );
}

export function LiquidGlassContainerView(props: LiquidGlassContainerViewProps): React.ReactElement {
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'liquid-glass-container',
      'data-liquid-glass-group': 'true',
      'data-liquid-glass-spacing': String(props.spacing ?? 12),
      style: {
        flexDirection: 'row',
        gap: props.spacing ?? 12,
        ...(props.style ?? {}),
      },
    },
    props.children
  );
}

export const GlassView = LiquidGlassView;
export const GlassContainer = LiquidGlassContainerView;

// ============================================================================
// 3. expo-local-authentication (Light / Dark iOS Passcode Prompt)
// ============================================================================

export enum AuthenticationType {
  FINGERPRINT = 1,
  FACIAL_RECOGNITION = 2,
  IRIS = 3,
}

export interface LocalAuthenticationOptions {
  promptMessage?: string;
  cancelLabel?: string;
  fallbackLabel?: string;
  disableDeviceFallback?: boolean;
  colorScheme?: 'light' | 'dark';
}

export interface LocalAuthenticationResult {
  success: boolean;
  error?: 'user_cancel' | 'system_cancel' | 'not_enrolled' | 'lockout' | 'authentication_failed';
  warning?: string;
  promptScene?: SceneNode;
}

let mockLocalAuthConfig = {
  hasHardware: true,
  isEnrolled: true,
  nextSuccess: true,
  nextError: undefined as LocalAuthenticationResult['error'],
};

export function setMockLocalAuthentication(patch: Partial<typeof mockLocalAuthConfig>): void {
  mockLocalAuthConfig = { ...mockLocalAuthConfig, ...patch };
}

export function buildIOSPasscodePromptScene(options: {
  promptMessage?: string;
  fallbackLabel?: string;
  cancelLabel?: string;
  colorScheme?: 'light' | 'dark';
  enteredDigits?: number;
  width?: number;
  height?: number;
} = {}): SceneNode {
  const dark = options.colorScheme === 'dark';
  const width = options.width ?? 393;
  const height = options.height ?? 852;
  const entered = Math.max(0, Math.min(6, options.enteredDigits ?? 0));
  const bg = dark ? 'rgba(20, 20, 24, 0.94)' : 'rgba(244, 244, 248, 0.94)';
  const fg = dark ? '#FFFFFF' : '#1C1C1E';
  const keyBg = dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.08)';

  const dots: SceneNode[] = Array.from({ length: 6 }, (_, i) => ({
    type: 'View',
    testID: `passcode-dot-${i}`,
    style: {
      width: 14,
      height: 14,
      borderRadius: 7,
      backgroundColor: i < entered ? fg : 'transparent',
      borderWidth: 1.5,
      borderColor: fg,
    },
    children: [],
  }));

  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
  const keypadNodes: SceneNode[] = digits.map((d) => ({
    type: 'Button',
    testID: `passcode-key-${d}`,
    text: d,
    accessibilityRole: 'button',
    accessibilityLabel: `Passcode digit ${d}`,
    style: {
      width: 76,
      height: 76,
      borderRadius: 38,
      backgroundColor: keyBg,
      color: fg,
      fontSize: 30,
      fontWeight: '400',
      alignItems: 'center',
      justifyContent: 'center',
    },
    children: [],
  }));

  return {
    type: 'View',
    testID: 'ios-passcode-prompt',
    overlayRole: 'modal',
    accessibilityRole: 'dialog',
    accessibilityLabel: options.promptMessage ?? 'Enter Passcode',
    style: {
      width,
      height,
      backgroundColor: bg,
      backdropBlurSigma: 28,
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: 96,
      paddingBottom: 56,
      paddingHorizontal: 32,
    },
    children: [
      {
        type: 'View',
        testID: 'passcode-header',
        style: { alignItems: 'center', gap: 18 },
        children: [
          {
            type: 'Text',
            testID: 'passcode-title',
            text: options.promptMessage ?? 'Enter Passcode',
            accessibilityRole: 'heading',
            style: { color: fg, fontSize: 20, fontWeight: '600', textAlign: 'center' },
            children: [],
          },
          {
            type: 'View',
            testID: 'passcode-dots',
            style: { flexDirection: 'row', gap: 16 },
            children: dots,
          },
        ],
      },
      {
        type: 'View',
        testID: 'passcode-keypad',
        style: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          width: 268,
          gap: 18,
          justifyContent: 'center',
        },
        children: keypadNodes,
      },
      {
        type: 'View',
        testID: 'passcode-footer',
        style: { flexDirection: 'row', justifyContent: 'space-between', width: width - 64 },
        children: [
          {
            type: 'Button',
            testID: 'passcode-fallback-btn',
            text: options.fallbackLabel ?? 'Use Face ID',
            accessibilityRole: 'button',
            style: { color: '#007AFF', fontSize: 16, fontWeight: '500' },
            children: [],
          },
          {
            type: 'Button',
            testID: 'passcode-cancel-btn',
            text: options.cancelLabel ?? 'Cancel',
            accessibilityRole: 'button',
            style: { color: fg, fontSize: 16, fontWeight: '500' },
            children: [],
          },
        ],
      },
    ],
  };
}

export async function hasHardwareAsync(): Promise<boolean> {
  return mockLocalAuthConfig.hasHardware;
}

export async function isEnrolledAsync(): Promise<boolean> {
  return mockLocalAuthConfig.isEnrolled;
}

export async function supportedAuthenticationTypesAsync(): Promise<AuthenticationType[]> {
  return mockLocalAuthConfig.hasHardware ? [AuthenticationType.FACIAL_RECOGNITION] : [];
}

export async function authenticateAsync(
  options: LocalAuthenticationOptions = {}
): Promise<LocalAuthenticationResult> {
  const promptScene = buildIOSPasscodePromptScene({
    promptMessage: options.promptMessage,
    fallbackLabel: options.fallbackLabel,
    cancelLabel: options.cancelLabel,
    colorScheme: options.colorScheme,
  });
  if (!mockLocalAuthConfig.isEnrolled) {
    return { success: false, error: 'not_enrolled', promptScene };
  }
  const result: LocalAuthenticationResult = mockLocalAuthConfig.nextSuccess
    ? { success: true, promptScene }
    : { success: false, error: mockLocalAuthConfig.nextError ?? 'user_cancel', promptScene };
  mockBridgeBus.recordCall({
    module: 'expo-local-authentication',
    method: 'authenticateAsync',
    args: [options],
    status: result.success ? 'ok' : 'error',
    result: { success: result.success, error: result.error },
  });
  return result;
}

// ============================================================================
// 4. react-native-context-menu-view
// ============================================================================

export interface ContextMenuAction {
  title: string;
  subtitle?: string;
  systemIcon?: string;
  destructive?: boolean;
  disabled?: boolean;
  selected?: boolean;
  actions?: ContextMenuAction[];
}

export interface ContextMenuProps {
  testID?: string;
  title?: string;
  actions: ContextMenuAction[];
  dropdownMenuMode?: boolean;
  onPress?: (event: { nativeEvent: { index: number; name: string } }) => void;
  onCancel?: () => void;
  children?: React.ReactNode;
}

export function buildIOSContextMenuScene(options: {
  title?: string;
  actions: ContextMenuAction[];
  colorScheme?: 'light' | 'dark';
  x?: number;
  y?: number;
}): SceneNode {
  const dark = options.colorScheme === 'dark';
  const menuBg = dark ? 'rgba(44, 44, 46, 0.92)' : 'rgba(250, 250, 252, 0.94)';
  const fg = dark ? '#FFFFFF' : '#1C1C1E';
  const sep = dark ? 'rgba(255,255,255,0.12)' : 'rgba(60,60,67,0.14)';

  const items: SceneNode[] = [];
  if (options.title) {
    items.push({
      type: 'Text',
      testID: 'context-menu-title',
      text: options.title,
      style: {
        color: dark ? '#AEAEB2' : '#6E6E73',
        fontSize: 12,
        fontWeight: '600',
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderBottomWidth: 0.5,
        borderColor: sep,
      },
      children: [],
    });
  }

  options.actions.forEach((act, idx) => {
    const color = act.disabled
      ? dark
        ? '#636366'
        : '#AEAEB2'
      : act.destructive
        ? '#FF3B30'
        : fg;
    items.push({
      type: 'Button',
      testID: `context-menu-action-${idx}`,
      text: act.title,
      accessibilityRole: 'menuitem',
      accessibilityLabel: act.title,
      disabled: Boolean(act.disabled),
      style: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingHorizontal: 16,
        height: 44,
        color,
        fontSize: 16,
        borderBottomWidth: idx < options.actions.length - 1 ? 0.5 : 0,
        borderColor: sep,
      },
      children: [],
    });
  });

  return {
    type: 'View',
    testID: 'ios-context-menu',
    overlayRole: 'modal',
    accessibilityRole: 'menu',
    style: {
      position: 'absolute',
      left: options.x ?? 72,
      top: options.y ?? 220,
      width: 250,
      borderRadius: 14,
      backgroundColor: menuBg,
      backdropBlurSigma: 24,
      overflow: 'hidden',
    },
    children: items,
  };
}

export function ContextMenu(props: ContextMenuProps): React.ReactElement {
  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'context-menu-view',
      'data-context-menu-title': props.title ?? '',
      'data-context-menu-count': String(props.actions.length),
      'data-dropdown-mode': props.dropdownMenuMode ? 'true' : 'false',
    },
    props.children
  );
}

// ============================================================================
// 5. expo-audio Microphone Permission Prompt
// ============================================================================

export function buildIOSMicrophonePermissionPromptScene(options: {
  appName?: string;
  usageDescription?: string;
  colorScheme?: 'light' | 'dark';
} = {}): SceneNode {
  const dark = options.colorScheme === 'dark';
  const appName = options.appName ?? 'OpenPeach App';
  return {
    type: 'View',
    testID: 'ios-microphone-permission-alert',
    overlayRole: 'alert',
    accessibilityRole: 'alertdialog',
    style: {
      width: 270,
      borderRadius: 14,
      backgroundColor: dark ? 'rgba(44,44,46,0.95)' : 'rgba(248,248,250,0.96)',
      backdropBlurSigma: 24,
      overflow: 'hidden',
    },
    children: [
      {
        type: 'Text',
        testID: 'mic-alert-title',
        text: `“${appName}” Would Like to Access the Microphone`,
        accessibilityRole: 'heading',
        style: {
          color: dark ? '#FFFFFF' : '#000000',
          fontSize: 17,
          fontWeight: '600',
          textAlign: 'center',
          paddingTop: 18,
          paddingHorizontal: 16,
        },
        children: [],
      },
      {
        type: 'Text',
        testID: 'mic-alert-message',
        text: options.usageDescription ?? 'This app uses the microphone to record audio.',
        style: {
          color: dark ? '#EBEBF5' : '#3C3C43',
          fontSize: 13,
          textAlign: 'center',
          paddingTop: 6,
          paddingBottom: 16,
          paddingHorizontal: 16,
        },
        children: [],
      },
      {
        type: 'View',
        testID: 'mic-alert-buttons',
        style: {
          flexDirection: 'row',
          borderTopWidth: 0.5,
          borderColor: dark ? 'rgba(255,255,255,0.16)' : 'rgba(60,60,67,0.22)',
        },
        children: [
          {
            type: 'Button',
            testID: 'mic-alert-deny',
            text: "Don't Allow",
            accessibilityRole: 'button',
            style: { flex: 1, height: 44, color: '#007AFF', fontSize: 17, textAlign: 'center' },
            children: [],
          },
          {
            type: 'Button',
            testID: 'mic-alert-allow',
            text: 'Allow',
            accessibilityRole: 'button',
            style: { flex: 1, height: 44, color: '#007AFF', fontSize: 17, fontWeight: '600', textAlign: 'center' },
            children: [],
          },
        ],
      },
    ],
  };
}

export async function getMicrophonePermissionsAsync(): Promise<PermissionResponse> {
  const status = mockBridgeBus.getPermission('microphone');
  return buildPermissionResponse(status);
}

export async function requestMicrophonePermissionsAsync(): Promise<
  PermissionResponse & { promptScene: SceneNode }
> {
  let status = mockBridgeBus.getPermission('microphone');
  if (status === PermissionStatus.UNDETERMINED) {
    status = PermissionStatus.GRANTED;
    mockBridgeBus.setPermission('microphone', status);
  }
  const resp = buildPermissionResponse(status);
  mockBridgeBus.recordCall({
    module: 'expo-audio',
    method: 'requestMicrophonePermissionsAsync',
    status: status === PermissionStatus.GRANTED ? 'ok' : 'error',
    result: resp,
  });
  return {
    ...resp,
    promptScene: buildIOSMicrophonePermissionPromptScene(),
  };
}

// ============================================================================
// 6. expo-symbols (`SymbolView`)
// ============================================================================

export type SFSymbolRenderingType = 'monochrome' | 'hierarchical' | 'palette' | 'multicolor';
export type SFSymbolScale = 'small' | 'medium' | 'large';
export type SFSymbolWeight =
  | 'ultralight'
  | 'thin'
  | 'light'
  | 'regular'
  | 'medium'
  | 'semibold'
  | 'bold'
  | 'heavy'
  | 'black';

export interface SymbolViewProps {
  testID?: string;
  name: string;
  size?: number;
  type?: SFSymbolRenderingType;
  scale?: SFSymbolScale;
  weight?: SFSymbolWeight;
  tintColor?: string;
  colors?: string[];
  animationSpec?: { effect?: { type?: string }; repeating?: boolean };
  style?: Record<string, unknown>;
}

export function SymbolView(props: SymbolViewProps): React.ReactElement {
  const size = props.size ?? 24;
  return React.createElement('Symbol', {
    testID: props.testID ?? `sf-symbol-${props.name}`,
    name: props.name,
    symbolName: props.name,
    renderingMode: props.type ?? 'monochrome',
    symbolScale: props.scale ?? 'medium',
    symbolWeight: props.weight ?? 'regular',
    tintColor: props.tintColor ?? props.colors?.[0] ?? '#007AFF',
    colors: props.colors,
    animationSpec: props.animationSpec,
    style: {
      width: size,
      height: size,
      color: props.tintColor ?? props.colors?.[0] ?? '#007AFF',
      ...(props.style ?? {}),
    },
  });
}

// ============================================================================
// 7. expo-system-ui
// ============================================================================

let systemUiBackgroundColor = '#FFFFFF';
let systemUiUserInterfaceStyle: 'light' | 'dark' | 'automatic' = 'automatic';

export async function setBackgroundColorAsync(color: string): Promise<void> {
  systemUiBackgroundColor = color;
  mockBridgeBus.recordCall({
    module: 'expo-system-ui',
    method: 'setBackgroundColorAsync',
    args: [color],
    status: 'ok',
  });
}

export async function getBackgroundColorAsync(): Promise<string> {
  return systemUiBackgroundColor;
}

export async function setUserInterfaceStyleAsync(
  style: 'light' | 'dark' | 'automatic'
): Promise<void> {
  systemUiUserInterfaceStyle = style;
  mockBridgeBus.recordCall({
    module: 'expo-system-ui',
    method: 'setUserInterfaceStyleAsync',
    args: [style],
    status: 'ok',
  });
}

export function getSystemUiUserInterfaceStyle(): 'light' | 'dark' | 'automatic' {
  return systemUiUserInterfaceStyle;
}
