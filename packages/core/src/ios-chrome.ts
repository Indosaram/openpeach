/**
 * OpenPeach Core — Shared iOS 27.2 Chrome & SF Symbols Vector Registry
 *
 * Pure TypeScript (zero Node/Bun-specific imports) so it runs identically in
 * Bun host rendering and browser CanvasKit/Skia rendering.
 */

import type { SceneNodeInput } from './scene.ts';
import {
  DEVICE_PRESETS,
  IOS_NAVIGATION_BAR_MEASUREMENTS,
  REFERENCE_DEVICE_METRICS,
  UnknownDevicePresetError,
  isDevicePresetId,
  resolveDevicePreset,
  type DevicePreset,
  type DevicePresetId,
  type HomeIndicatorTint,
  type IOSNavigationBarMeasurement,
  type ReferenceDeviceId,
} from './device-presets.ts';

const IPHONE_PRESET = resolveDevicePreset('iphone-17-pro');
const IPAD_PRESET = resolveDevicePreset('ipad-pro-11');
const PIXEL_PRESET = resolveDevicePreset('pixel-9');
import {
  getStatusBarStyleForColorScheme,
  getThemeTokens,
  type ColorScheme,
} from './theme-tokens.ts';
import type { LaunchScreenSpec } from './info-plist.ts';

/**
 * Built-in SF Symbols vector SVG path registry for crisp Skia rasterization.
 */
export const SF_SYMBOLS: Record<string, string> = {
  'star.fill':
    'M12 1.2 L14.95 7.45 L21.8 8.35 L16.75 13.1 L18.05 19.9 L12 16.55 L5.95 19.9 L7.25 13.1 L2.2 8.35 L9.05 7.45 Z',
  star:
    'M12 2.4 L14.5 7.7 L20.4 8.5 L16.0 12.6 L17.1 18.5 L12 15.6 L6.9 18.5 L8.0 12.6 L3.6 8.5 L9.5 7.7 Z',
  'chevron.right':
    'M1.2 1.2 L2.5 0 L9.2 6.5 L2.5 13 L1.2 11.8 L6.6 6.5 Z',
  'chevron.left':
    'M8.8 1.2 L7.5 0 L0.8 6.5 L7.5 13 L8.8 11.8 L3.4 6.5 Z',
  photo:
    'M 3.0 3.0 L 15.0 3.0 C 16.1 3.0 17.0 3.9 17.0 5.0 L 17.0 13.0 C 17.0 14.1 16.1 15.0 15.0 15.0 L 3.0 15.0 C 1.9 15.0 1.0 14.1 1.0 13.0 L 1.0 5.0 C 1.0 3.9 1.9 3.0 3.0 3.0 Z ' +
    'M 3.0 4.3 C 2.61 4.3 2.3 4.61 2.3 5.0 L 2.3 11.4 L 4.9 9.1 C 5.25 8.8 5.75 8.8 6.1 9.1 L 7.4 10.3 L 10.7 7.1 C 11.1 6.72 11.72 6.72 12.1 7.12 L 15.7 10.8 L 15.7 5.0 C 15.7 4.61 15.39 4.3 15.0 4.3 Z ' +
    'M 5.6 5.5 C 6.43 5.5 7.1 6.17 7.1 7.0 C 7.1 7.83 6.43 8.5 5.6 8.5 C 4.77 8.5 4.1 7.83 4.1 7.0 C 4.1 6.17 4.77 5.5 5.6 5.5 Z',
  'heart.fill':
    'M12 21.35 L10.55 20.03 C5.4 15.36 2 12.28 2 8.5 C2 5.42 4.42 3 7.5 3 C9.24 3 10.91 3.81 12 5.09 C13.09 3.81 14.76 3 16.5 3 C19.58 3 22 5.42 22 8.5 C22 12.28 18.6 15.36 13.45 20.04 L12 21.35 Z',
  plus:
    'M11 2 H13 V11 H22 V13 H13 V22 H11 V13 H2 V11 H11 Z',
  minus:
    'M2 11 H22 V13 H2 Z',
  checkmark:
    'M9 16.17 L4.83 12 L3.41 13.41 L9 19 L21 7 L19.59 5.59 Z',
  'cellular.bars':
    'M0 8.5 H2.8 V12 H0 Z M4.6 6 H7.4 V12 H4.6 Z M9.2 3.2 H12 V12 H9.2 Z M13.8 0 H16.6 V12 H13.8 Z',
  wifi:
    'M8 10.2 C8.85 10.2 9.5 10.85 9.5 11.7 C9.5 12.55 8.85 13.2 8 13.2 C7.15 13.2 6.5 12.55 6.5 11.7 C6.5 10.85 7.15 10.2 8 10.2 Z ' +
    'M4.8 7.9 C6.6 6.3 9.4 6.3 11.2 7.9 L10.0 9.1 C8.9 8.1 7.1 8.1 6.0 9.1 Z ' +
    'M2.4 5.5 C5.5 2.7 10.5 2.7 13.6 5.5 L12.4 6.7 C9.9 4.5 6.1 4.5 3.6 6.7 Z ' +
    'M0.1 3.1 C4.5 -0.9 11.5 -0.9 15.9 3.1 L14.7 4.3 C11.0 0.9 5.0 0.9 1.3 4.3 Z',
  'wifi.light':
    'M 9.17 9.6 C 10.35 9.6 11.3 10.5 11.3 11.6 C 11.3 12.7 10.35 13.5 9.17 13.5 C 7.99 13.5 7.04 12.7 7.04 11.6 C 7.04 10.5 7.99 9.6 9.17 9.6 Z ' +
    'M 3.9 7.8 C 6.8 5.0 11.5 5.0 14.4 7.8 L 12.7 9.5 C 10.7 7.5 7.6 7.5 5.6 9.5 Z ' +
    'M 0.5 4.8 C 5.3 0.1 13.0 0.1 17.8 4.8 L 16.0 6.5 C 12.2 2.8 6.1 2.8 2.3 6.5 Z',
  'battery.bolt':
    'M6 0 L1 6.5 H5 L4 11 L9 4.5 H5 Z',
  'house.fill':
    'M12 2.2 L2.5 10.6 H5.2 V20.5 H10.2 V14.5 H13.8 V20.5 H18.8 V10.6 H21.5 Z',
  magnifyingglass:
    'M10.5 3 C6.36 3 3 6.36 3 10.5 C3 14.64 6.36 18 10.5 18 C12.26 18 13.88 17.39 15.16 16.37 L20.09 21.3 L21.5 19.89 L16.57 14.96 C17.59 13.68 18.2 12.06 18.2 10.3 C18.2 6.27 14.74 3 10.5 3 Z M10.5 5.2 C13.43 5.2 15.8 7.57 15.8 10.5 C15.8 13.43 13.43 15.8 10.5 15.8 C7.57 15.8 5.2 13.43 5.2 10.5 C5.2 7.57 7.57 5.2 10.5 5.2 Z',
  'person.fill':
    'M12 3.2 C9.68 3.2 7.8 5.08 7.8 7.4 C7.8 9.72 9.68 11.6 12 11.6 C14.32 11.6 16.2 9.72 16.2 7.4 C16.2 5.08 14.32 3.2 12 3.2 Z M12 13.4 C8.2 13.4 4.2 15.3 4.2 18.6 V20.4 H19.8 V18.6 C19.8 15.3 15.8 13.4 12 13.4 Z',
  'gearshape.fill':
    'M12 8.2 C9.9 8.2 8.2 9.9 8.2 12 C8.2 14.1 9.9 15.8 12 15.8 C14.1 15.8 15.8 14.1 15.8 12 C15.8 9.9 14.1 8.2 12 8.2 Z M19.6 12.9 L21.4 14.3 L19.6 17.4 L17.4 16.6 C16.8 17.1 16.1 17.5 15.3 17.8 L14.9 20.1 H11.3 L10.9 17.8 C10.1 17.5 9.4 17.1 8.8 16.6 L6.6 17.4 L4.8 14.3 L6.6 12.9 C6.5 12.3 6.5 11.7 6.6 11.1 L4.8 9.7 L6.6 6.6 L8.8 7.4 C9.4 6.9 10.1 6.5 10.9 6.2 L11.3 3.9 H14.9 L15.3 6.2 C16.1 6.5 16.8 6.9 17.4 7.4 L19.6 6.6 L21.4 9.7 L19.6 11.1 C19.7 11.7 19.7 12.3 19.6 12.9 Z',
  xmark:
    'M5.2 4 L12 10.8 L18.8 4 L20 5.2 L13.2 12 L20 18.8 L18.8 20 L12 13.2 L5.2 20 L4 18.8 L10.8 12 L4 5.2 Z',
  'bell.fill':
    'M12 2.5 C11.2 2.5 10.6 3.1 10.6 3.9 V4.5 C7.6 5.1 5.6 7.7 5.6 10.8 V15.4 L3.8 17.4 V18.6 H20.2 V17.4 L18.4 15.4 V10.8 C18.4 7.7 16.4 5.1 13.4 4.5 V3.9 C13.4 3.1 12.8 2.5 12 2.5 Z M9.6 19.6 C9.9 20.9 10.9 21.8 12 21.8 C13.1 21.8 14.1 20.9 14.4 19.6 Z',
  'bookmark.fill':
    'M6 3 H18 C18.8 3 19.5 3.7 19.5 4.5 V21 L12 16.8 L4.5 21 V4.5 C4.5 3.7 5.2 3 6 3 Z',
  'folder.fill':
    'M3 5.5 C3 4.4 3.9 3.5 5 3.5 H9.6 L11.6 5.8 H19 C20.1 5.8 21 6.7 21 7.8 V18.5 C21 19.6 20.1 20.5 19 20.5 H5 C3.9 20.5 3 19.6 3 18.5 Z',
  'square.grid.2x2.fill':
    'M3.5 3.5 H10.5 V10.5 H3.5 Z M13.5 3.5 H20.5 V10.5 H13.5 Z M3.5 13.5 H10.5 V20.5 H3.5 Z M13.5 13.5 H20.5 V20.5 H13.5 Z',
  'doc.text.fill':
    'M5.5 2.5 H14.2 L18.5 6.8 V21.5 H5.5 Z',
};

export function resolveSFSymbolPath(name: string | undefined): string | undefined {
  if (!name) return undefined;
  return SF_SYMBOLS[name];
}

/**
 * Real-device status bar geometry measured directly from iPhone 12 Pro (`iPhone13,3`, iOS 26.6
 * build 23G71, 1170x2532 @3x) captures in `.omo/evidence/real-device-2026-12/iphone12pro/{first,second,third}.png`.
 * Applies strictly to the `iphone-12-pro` preset; other presets are not given these coordinates
 * without direct measurement evidence.
 */
export const IPHONE_12_PRO_STATUS_BAR_MEASUREMENT = {
  source: 'real-device captures (.omo/evidence/real-device-2026-12/iphone12pro/{first,second,third}.png)',
  presetId: 'iphone-12-pro',
  modelIdentifier: 'iPhone13,3',
  osVersion: '26.6',
  build: '23G71',
  scale: 3,
  nativePx: { width: 1170, height: 2532 },
  statusBarHeightPx: 141,
  time: {
    firstPngRectPx: { left: 93, top: 57, width: 127, height: 35 },
    secondPngRectPx: { left: 93, top: 57, width: 127, height: 35 },
    thirdPngRectPx: { left: 93, top: 57, width: 127, height: 35 },
    boxPt: { left: 24.0, top: 15.5, width: 56.0, height: 22.0 },
    fontSizePt: 15.5,
    letterSpacingPt: -0.35,
  },
  cellular: {
    barWidthPx: 9,
    barStepPx: 14,
    baseLeftPx: 907,
    bottomYPx: 91,
    barHeightsPx: [12, 18, 26, 34] as readonly [number, number, number, number],
    cornerRadiusPt: 1.0,
    litBarsInCaptures: 3,
    inactiveAlphaOnDark: 0.2,
  },
  wifi: {
    rectPx: { left: 975, top: 55, width: 48, height: 36 },
    wedgeRectPx: { left: 17, top: 26, width: 14, height: 10 },
    midArcRectPx: { left: 9, top: 13, width: 30, height: 11 },
    outerArcRectPx: { left: 0, top: 1, width: 48, height: 15 },
    litBarsInCaptures: 2,
    inactiveAlphaOnDark: 0.2,
  },
  battery: {
    bodyRectPx: { left: 1040, top: 55, width: 68, height: 38 },
    cornerRadiusPt: 3.67,
    capRectPx: { left: 1111, top: 68, width: 4, height: 12 },
    capCornerRadiusPt: 0.67,
    labelRectPx: { left: 1047, top: 62, width: 38, height: 24 },
    labelBoxPt: { left: 1.33, top: 0.0, width: 14.0, fontSizePt: 11.2, letterSpacingPt: -0.5 },
    boltRectPx: { left: 1088, top: 63, width: 15, height: 24 },
    levelInCaptures: 60,
    chargingInCaptures: true,
    trackAlphaOnDark: 0.3,
  },
} as const;

/** Pointed-wedge bottom sector + two concentric annular arcs for iOS 3-level Wi-Fi indicator. */
const IOS_WIFI_BAND_PATHS = [
  // Level 1: pointed bottom wedge (45-deg sides meeting at bottom apex)
  'M 8.00 11.83 L 5.70 9.53 A 3.25 3.25 0 0 1 10.30 9.53 Z',
  // Level 2: middle arc
  'M 2.81 6.55 A 7.40 7.40 0 0 1 13.19 6.55 L 11.61 8.16 A 5.15 5.15 0 0 0 4.39 8.16 Z',
  // Level 3: outer arc
  'M -0.09 3.59 A 11.55 11.55 0 0 1 16.09 3.59 L 14.52 5.20 A 9.30 9.30 0 0 0 1.48 5.20 Z',
] as const;

export interface IOSStatusBarOptions {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  style?: 'dark' | 'light';
  colorScheme?: ColorScheme;
  position?: 'relative' | 'absolute';
  time?: string;
  boltCutoutColor?: string;
  /** Battery charge percentage (0-100). When omitted (and `charging` is omitted), preserves the default full charging icon. */
  batteryLevel?: number;
  /** Whether the battery is actively charging (green fill + lightning bolt). */
  charging?: boolean;
  /** Number of active cellular signal bars (0-4, default 4). */
  cellularBars?: number;
  /** Number of active Wi-Fi signal levels (0-3, default 3). When omitted on Dynamic Island defaults, preserves the single-path `wifi.light` glyph. */
  wifiBars?: number;
}

function buildWifiBandNode(params: {
  left: number;
  top: number;
  width: number;
  height: number;
  fg: string;
  inactiveFg: string;
  activeWifiBars: number;
  prefix: string;
}): SceneNodeInput {
  const { left, top, width, height, fg, inactiveFg, activeWifiBars, prefix } = params;
  const m = IPHONE_12_PRO_STATUS_BAR_MEASUREMENT.wifi;
  const sx = width / (m.rectPx.width / 3);
  const sy = height / (m.rectPx.height / 3);
  const bandRects = [m.wedgeRectPx, m.midArcRectPx, m.outerArcRectPx];
  return {
    type: 'View',
    testID: `${prefix}-wifi`,
    style: {
      position: 'absolute',
      left,
      top,
      width,
      height,
    },
    children: bandRects.map(
      (rect, idx): SceneNodeInput => ({
        type: 'View',
        testID: `${prefix}-wifi-band-${idx}`,
        svgPath: IOS_WIFI_BAND_PATHS[idx],
        style: {
          position: 'absolute',
          left: (rect.left / 3) * sx,
          top: (rect.top / 3) * sy,
          width: (rect.width / 3) * sx,
          height: (rect.height / 3) * sy,
          color: idx < activeWifiBars ? fg : inactiveFg,
        },
      })
    ),
  };
}

function buildBatteryNodesForLevel(params: {
  batX: number;
  batY: number;
  batW: number;
  batH: number;
  fg: string;
  style: 'dark' | 'light';
  batteryLevel: number;
  charging: boolean;
  prefix: string;
  borderRadius?: number;
  capGap?: number;
  capWidth?: number;
  capHeight?: number;
  capBorderRadius?: number;
  trackAlphaLight?: number;
  labelBox?: {
    left: number;
    top: number;
    width: number;
    fontSize: number;
    letterSpacing: number;
  };
  boltBox?: {
    left: number;
    top: number;
    width: number;
    height: number;
  };
}): SceneNodeInput[] {
  const { batX, batY, batW, batH, fg, style, charging, prefix } = params;
  const level = Math.max(0, Math.min(100, Math.round(params.batteryLevel)));
  const batteryGreen = '#34C759';
  const lowRed = '#FF3B30';
  const trackAlphaLight = params.trackAlphaLight ?? 0.32;
  const trackColor = style === 'light' ? `rgba(255, 255, 255, ${trackAlphaLight})` : 'rgba(0, 0, 0, 0.28)';
  const fillColor = charging ? batteryGreen : level <= 20 ? lowRed : fg;
  const labelColor = charging || level <= 20
    ? '#FFFFFF'
    : style === 'light'
      ? '#000000'
      : '#FFFFFF';
  const fillW = Math.round(((batW * level) / 100) * 100) / 100;
  const capColor = level >= 100 ? fillColor : trackColor;
  const borderRadius = params.borderRadius ?? 4.0;
  const capGap = params.capGap ?? 1.0;
  const capWidth = params.capWidth ?? 1.67;
  const capHeight = params.capHeight ?? 4.33;
  const capBorderRadius = params.capBorderRadius ?? 0.85;

  const pillChildren: SceneNodeInput[] = [];
  if (fillW > 0) {
    pillChildren.push({
      type: 'View',
      testID: `${prefix}-battery-fill`,
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width: fillW,
        height: batH,
        backgroundColor: fillColor,
      },
    });
  }
  const labelLeft = charging ? (params.labelBox?.left ?? 0.5) : 0;
  const labelTop = params.labelBox?.top ?? 0.5;
  const labelWidth = charging ? (params.labelBox?.width ?? batW - 5.5) : batW;
  const labelFontSize = params.labelBox?.fontSize ?? 10.0;
  const labelLetterSpacing = params.labelBox?.letterSpacing ?? -0.4;
  pillChildren.push({
    type: 'Text',
    testID: `${prefix}-battery-level`,
    text: String(level),
    allowFontScaling: false,
    style: {
      position: 'absolute',
      left: labelLeft,
      top: labelTop,
      width: labelWidth,
      height: batH + 2,
      fontFamily: 'SF Pro',
      fontSize: labelFontSize,
      fontWeight: '700',
      letterSpacing: labelLetterSpacing,
      textAlign: 'center',
      color: labelColor,
    },
  });
  if (charging) {
    pillChildren.push({
      type: 'View',
      testID: `${prefix}-battery-bolt`,
      svgPath:
        'M 5.3 0.0 L 6.1 0.0 L 4.4 5.2 L 8.0 5.2 L 7.7 6.8 L 2.7 13.0 L 2.0 13.0 L 3.7 7.6 L 0.0 7.6 L 0.3 6.0 Z',
      style: {
        position: 'absolute',
        left: params.boltBox?.left ?? batW - 7.5,
        top: params.boltBox?.top ?? 1.5,
        width: params.boltBox?.width ?? 5.5,
        height: params.boltBox?.height ?? batH - 3.0,
        color: '#FFFFFF',
      },
    });
  }

  return [
    {
      type: 'View',
      testID: `${prefix}-battery`,
      style: {
        position: 'absolute',
        left: batX,
        top: batY,
        width: batW,
        height: batH,
        borderRadius,
        backgroundColor: trackColor,
        overflow: 'hidden',
      },
      children: pillChildren,
    },
    {
      type: 'View',
      testID: `${prefix}-battery-cap`,
      style: {
        position: 'absolute',
        left: batX + batW + capGap,
        top: batY + (batH - capHeight) / 2,
        width: capWidth,
        height: capHeight,
        borderRadius: capBorderRadius,
        backgroundColor: capColor,
      },
    },
  ];
}

/**
 * Builds an iOS status bar (`width x preset.statusBarHeight`) for either
 * dark-content (light background) or light-content (dark background) screens,
 * adapting ear/vertical geometry from the device preset's cutout and height.
 */
export function buildIOSStatusBar(options: IOSStatusBarOptions = {}): SceneNodeInput {
  const preset = options.device !== undefined ? resolveDevicePreset(options.device) : IPHONE_PRESET;
  const width = options.width ?? preset.width;
  const statusBarHeight = preset.statusBarHeight;
  const style = options.style ?? getStatusBarStyleForColorScheme(options.colorScheme);
  const time = options.time ?? '9:41';
  const hasExplicitBattery =
    options.batteryLevel !== undefined || options.charging !== undefined;
  const activeCellularBars =
    options.cellularBars !== undefined
      ? Math.max(0, Math.min(4, Math.round(options.cellularBars)))
      : 4;
  const activeWifiBars =
    options.wifiBars !== undefined
      ? Math.max(0, Math.min(3, Math.round(options.wifiBars)))
      : 3;
  const fg = style === 'light' ? '#FFFFFF' : '#000000';
  const inactiveFg =
    style === 'light' ? 'rgba(255, 255, 255, 0.35)' : 'rgba(0, 0, 0, 0.3)';

  // Measured real-device iPhone 12 Pro status bar layout (strictly scoped to `iphone-12-pro`).
  if (preset.id === 'iphone-12-pro') {
    const m = IPHONE_12_PRO_STATUS_BAR_MEASUREMENT;
    const s = m.scale;
    const rightDelta = width - preset.width;
    const measuredInactiveFg =
      style === 'light'
        ? `rgba(255, 255, 255, ${m.cellular.inactiveAlphaOnDark})`
        : 'rgba(0, 0, 0, 0.2)';
    const prefix = style === 'light' ? 'ios-status' : 'status-bar';

    const batX = m.battery.bodyRectPx.left / s + rightDelta;
    const batY = m.battery.bodyRectPx.top / s;
    const batW = m.battery.bodyRectPx.width / s;
    const batH = m.battery.bodyRectPx.height / s;
    const capGap = (m.battery.capRectPx.left - (m.battery.bodyRectPx.left + m.battery.bodyRectPx.width)) / s;

    const batteryNodes = buildBatteryNodesForLevel({
      batX,
      batY,
      batW,
      batH,
      fg,
      style,
      batteryLevel: options.batteryLevel ?? 100,
      charging: options.charging ?? false,
      prefix,
      borderRadius: m.battery.cornerRadiusPt,
      capGap,
      capWidth: m.battery.capRectPx.width / s,
      capHeight: m.battery.capRectPx.height / s,
      capBorderRadius: m.battery.capCornerRadiusPt,
      trackAlphaLight: m.battery.trackAlphaOnDark,
      labelBox: {
        left: m.battery.labelBoxPt.left,
        top: m.battery.labelBoxPt.top,
        width: m.battery.labelBoxPt.width,
        fontSize: m.battery.labelBoxPt.fontSizePt,
        letterSpacing: m.battery.labelBoxPt.letterSpacingPt,
      },
      boltBox: {
        left: (m.battery.boltRectPx.left - m.battery.bodyRectPx.left) / s,
        top: (m.battery.boltRectPx.top - m.battery.bodyRectPx.top) / s,
        width: m.battery.boltRectPx.width / s,
        height: m.battery.boltRectPx.height / s,
      },
    });

    const useAbsolute =
      options.position !== undefined
        ? options.position === 'absolute'
        : style === 'light' && options.colorScheme === undefined;

    return {
      type: 'View',
      testID: 'ios-status-bar',
      style: {
        ...(useAbsolute ? { position: 'absolute', left: 0, top: 0 } : {}),
        width,
        height: statusBarHeight,
        backgroundColor: 'transparent',
      },
      children: [
        {
          type: 'Text',
          testID: `${prefix}-time`,
          text: time,
          allowFontScaling: false,
          style: {
            position: 'absolute',
            left: m.time.boxPt.left,
            top: m.time.boxPt.top,
            width: m.time.boxPt.width,
            height: m.time.boxPt.height,
            fontFamily: 'SF Pro',
            fontSize: m.time.fontSizePt,
            fontWeight: '600',
            letterSpacing: m.time.letterSpacingPt,
            textAlign: 'center',
            color: fg,
          },
        },
        ...m.cellular.barHeightsPx.map(
          (bhPx, idx): SceneNodeInput => ({
            type: 'View',
            testID:
              style === 'light'
                ? `ios-status-cell-${idx}`
                : idx === 0
                  ? 'status-bar-cellular'
                  : `status-bar-cellular-${idx}`,
            style: {
              position: 'absolute',
              left: (m.cellular.baseLeftPx + idx * m.cellular.barStepPx) / s + rightDelta,
              top: (m.cellular.bottomYPx - bhPx) / s,
              width: m.cellular.barWidthPx / s,
              height: bhPx / s,
              backgroundColor: idx < activeCellularBars ? fg : measuredInactiveFg,
              borderRadius: m.cellular.cornerRadiusPt,
            },
          })
        ),
        buildWifiBandNode({
          left: m.wifi.rectPx.left / s + rightDelta,
          top: m.wifi.rectPx.top / s,
          width: m.wifi.rectPx.width / s,
          height: m.wifi.rectPx.height / s,
          fg,
          inactiveFg: measuredInactiveFg,
          activeWifiBars,
          prefix,
        }),
        ...batteryNodes,
      ],
    };
  }

  // Derive notch-ear layout directly from the device preset's cutout and status bar height for any unmeasured notch preset.
  if (preset.cutout.kind === 'notch') {
    const leftEarWidth = preset.cutout.left;
    const rightEarStart = preset.cutout.left + preset.cutout.width;
    const rightEarWidth = Math.max(0, width - rightEarStart);
    const centerY = statusBarHeight * 0.525;

    const timeWidth = 56;
    const timeLeft = Math.max(8, leftEarWidth * 0.58 - timeWidth / 2);
    const timeTop = centerY - 8.85;

    const barWidth = 3.0;
    const barStep = 4.67;
    const barHeights = [4.33, 6.33, 8.67, 11.0];
    const cellTotalW = barStep * 3 + barWidth;
    const wifiW = 16.0;
    const wifiH = 12.0;
    const batW = 25.0;
    const batH = 12.67;
    const iconGap = 5.67;
    const clusterW = cellTotalW + iconGap + wifiW + iconGap + batW + 2.67;

    const rightEarInset = Math.max(2.0, (rightEarWidth - clusterW) * 0.12);
    const cellBaseX = rightEarStart + rightEarInset;
    const cellBottomY = centerY + 5.5;
    const wifiX = cellBaseX + cellTotalW + iconGap;
    const wifiY = centerY - wifiH / 2 - 0.15;
    const batX = wifiX + wifiW + iconGap;
    const batY = centerY - batH / 2;

    const prefix = style === 'light' ? 'ios-status' : 'status-bar';
    const batteryNodes = buildBatteryNodesForLevel({
      batX,
      batY,
      batW,
      batH,
      fg,
      style,
      batteryLevel: options.batteryLevel ?? 100,
      charging: options.charging ?? false,
      prefix,
    });

    const useAbsolute =
      options.position !== undefined
        ? options.position === 'absolute'
        : style === 'light' && options.colorScheme === undefined;

    return {
      type: 'View',
      testID: 'ios-status-bar',
      style: {
        ...(useAbsolute ? { position: 'absolute', left: 0, top: 0 } : {}),
        width,
        height: statusBarHeight,
        backgroundColor: 'transparent',
      },
      children: [
        {
          type: 'Text',
          testID: `${prefix}-time`,
          text: time,
          allowFontScaling: false,
          style: {
            position: 'absolute',
            left: timeLeft,
            top: timeTop,
            width: timeWidth,
            height: 19,
            fontFamily: 'SF Pro',
            fontSize: 15.5,
            fontWeight: '600',
            letterSpacing: -0.35,
            textAlign: 'center',
            color: fg,
          },
        },
        ...barHeights.map(
          (bh, idx): SceneNodeInput => ({
            type: 'View',
            testID:
              style === 'light'
                ? `ios-status-cell-${idx}`
                : idx === 0
                  ? 'status-bar-cellular'
                  : `status-bar-cellular-${idx}`,
            style: {
              position: 'absolute',
              left: cellBaseX + idx * barStep,
              top: cellBottomY - bh,
              width: barWidth,
              height: bh,
              backgroundColor: idx < activeCellularBars ? fg : inactiveFg,
              borderRadius: 1.4,
            },
          })
        ),
        {
          type: 'View',
          testID: `${prefix}-wifi`,
          svgPath: SF_SYMBOLS['wifi.light'],
          style: {
            position: 'absolute',
            left: wifiX,
            top: wifiY,
            width: wifiW,
            height: wifiH,
            color: fg,
          },
        },
        ...batteryNodes,
      ],
    };
  }

  if (style === 'light') {
    const cutout =
      options.boltCutoutColor ?? (options.colorScheme === 'dark' ? '#000000' : '#25292e');
    const cellBaseX = width - 114;
    const cellBottomY = 38.67;
    const barHeights = [6.33, 8.33, 10.67, 13.0];
    const batX = width - 63;
    const batY = 26.33;
    const batteryGreen = '#34C759';

    const batteryChildren: SceneNodeInput[] = hasExplicitBattery
      ? buildBatteryNodesForLevel({
          batX,
          batY,
          batW: 25,
          batH: 13.0,
          fg,
          style: 'light',
          batteryLevel: options.batteryLevel ?? 100,
          charging: options.charging ?? false,
          prefix: 'ios-status',
        })
      : [
          {
            type: 'View',
            testID: 'ios-status-battery-fill',
            svgPath:
              'M 4 0 L 12.5 0 L 7.0 5.9 L 7.0 8.0 L 10.3 8.6 L 9.0 13.0 L 4 13.0 Q 0 13.0 0 9.0 L 0 4 Q 0 0 4 0 Z ' +
              'M 15.7 0 L 21 0 Q 25 0 25 4 L 25 9.0 Q 25 13.0 21 13.0 L 12.4 13.0 L 17.7 6.8 L 17.7 4.6 L 14.4 4.2 Z',
            style: {
              position: 'absolute',
              left: batX,
              top: batY,
              width: 25,
              height: 13.0,
              color: batteryGreen,
            },
          },
          {
            type: 'View',
            testID: 'ios-status-battery-cap',
            style: {
              position: 'absolute',
              left: batX + 25.67,
              top: batY + 4.0,
              width: 2.0,
              height: 5.0,
              backgroundColor: batteryGreen,
              borderRadius: 1.0,
            },
          },
          {
            type: 'View',
            testID: 'ios-status-battery-bolt',
            svgPath:
              'M 5.3 0.0 L 6.1 0.0 L 4.4 5.2 L 8.0 5.2 L 7.7 6.8 L 2.7 13.0 L 2.0 13.0 L 3.7 7.6 L 0.0 7.6 L 0.3 6.0 Z',
            style: {
              position: 'absolute',
              left: batX + 8.33,
              top: batY,
              width: 8.0,
              height: 13.0,
              color: 'rgba(255, 255, 255, 0.5)',
            },
          },
        ];

    const children: SceneNodeInput[] = [
      {
        type: 'Text',
        testID: 'ios-status-time',
        text: time,
        allowFontScaling: false,
        style: {
          position: 'absolute',
          left: 55.67,
          top: 22.67,
          width: 56,
          height: 20,
          fontFamily: 'SF Pro',
          fontSize: 17,
          fontWeight: '600',
          letterSpacing: -0.43,
          color: fg,
        },
      },
      ...barHeights.map(
        (bh, idx): SceneNodeInput => ({
          type: 'View',
          testID: `ios-status-cell-${idx}`,
          style: {
            position: 'absolute',
            left: cellBaseX + idx * 5.33,
            top: cellBottomY - bh,
            width: 3.33,
            height: bh,
            backgroundColor: idx < activeCellularBars ? fg : inactiveFg,
            borderRadius: 1.66,
          },
        })
      ),
      options.wifiBars !== undefined
        ? buildWifiBandNode({
            left: width - 88.33,
            top: 25.67,
            width: 18.33,
            height: 13.33,
            fg,
            inactiveFg,
            activeWifiBars,
            prefix: 'ios-status',
          })
        : {
            type: 'View',
            testID: 'ios-status-wifi',
            svgPath: SF_SYMBOLS['wifi.light'],
            style: {
              position: 'absolute',
              left: width - 88.33,
              top: 25.67,
              width: 18.33,
              height: 13.33,
              color: fg,
            },
          },
      ...batteryChildren,
    ];

    const useAbsolute =
      options.position !== undefined
        ? options.position === 'absolute'
        : options.colorScheme === undefined;

    return {
      type: 'View',
      testID: 'ios-status-bar',
      style: {
        ...(useAbsolute ? { position: 'absolute', left: 0, top: 0 } : {}),
        width,
        height: statusBarHeight,
        backgroundColor: 'transparent',
      },
      children,
    };
  }

  // Default dark-content iOS 27.2 status bar
  const cellBaseX = width - 114;
  const cellBottomY = 38.67;
  const barHeights = [6.33, 8.33, 10.67, 13.0];
  const batX = width - 63;
  const batY = 26.33;
  const batteryGreen = '#34C759';
  const boltCutout = options.boltCutoutColor ?? '#F5F5F7';

  const darkBatteryChildren: SceneNodeInput[] = hasExplicitBattery
    ? buildBatteryNodesForLevel({
        batX,
        batY,
        batW: 25,
        batH: 13.0,
        fg: '#000000',
        style: 'dark',
        batteryLevel: options.batteryLevel ?? 100,
        charging: options.charging ?? false,
        prefix: 'status-bar',
      })
    : [
        {
          type: 'View',
          testID: 'status-bar-battery',
          style: {
            position: 'absolute',
            left: batX,
            top: batY,
            width: 25,
            height: 13.0,
            borderRadius: 4.0,
            backgroundColor: batteryGreen,
          },
        },
        {
          type: 'View',
          testID: 'status-bar-battery-cap',
          style: {
            position: 'absolute',
            left: batX + 25.67,
            top: batY + 4.0,
            width: 2.0,
            height: 5.0,
            borderRadius: 1.0,
            backgroundColor: batteryGreen,
          },
        },
        {
          type: 'View',
          testID: 'status-bar-battery-bolt-halo',
          svgPath:
            'M 5.5 0.0 L 8.7 0.0 L 7.4 4.7 L 10.7 5.1 L 10.7 7.3 L 5.4 14.3 L 2.0 14.3 L 3.3 9.1 L 0.0 8.5 L 0.0 6.4 Z',
          style: {
            position: 'absolute',
            left: batX + 7.0,
            top: batY - 0.5,
            width: 10.7,
            height: 14.3,
            color: boltCutout,
          },
        },
        {
          type: 'View',
          testID: 'status-bar-battery-bolt',
          svgPath:
            'M 5.3 0.0 L 6.1 0.0 L 4.4 5.2 L 8.0 5.2 L 7.7 6.8 L 2.7 13.0 L 2.0 13.0 L 3.7 7.6 L 0.0 7.6 L 0.3 6.0 Z',
          style: {
            position: 'absolute',
            left: batX + 8.33,
            top: batY,
            width: 8.0,
            height: 13.0,
            color: '#AEAEB2',
          },
        },
      ];

  return {
    type: 'View',
    testID: 'ios-status-bar',
    style: {
      width,
      height: statusBarHeight,
      backgroundColor: 'transparent',
    },
    children: [
      {
        type: 'Text',
        testID: 'status-bar-time',
        text: time,
        allowFontScaling: false,
        style: {
          position: 'absolute',
          left: 55.67,
          top: 22.67,
          width: 56,
          height: 20,
          fontFamily: 'SF Pro',
          fontSize: 17,
          fontWeight: '600',
          letterSpacing: -0.43,
          color: '#000000',
        },
      },
      ...barHeights.map(
        (bh, idx): SceneNodeInput => ({
          type: 'View',
          testID: idx === 0 ? 'status-bar-cellular' : `status-bar-cellular-${idx}`,
          style: {
            position: 'absolute',
            left: cellBaseX + idx * 5.33,
            top: cellBottomY - bh,
            width: 3.33,
            height: bh,
            backgroundColor: idx < activeCellularBars ? '#000000' : inactiveFg,
            borderRadius: 1.66,
          },
        })
      ),
      options.wifiBars !== undefined
        ? buildWifiBandNode({
            left: width - 88.33,
            top: 25.67,
            width: 18.33,
            height: 13.33,
            fg: '#000000',
            inactiveFg,
            activeWifiBars,
            prefix: 'status-bar',
          })
        : {
            type: 'View',
            testID: 'status-bar-wifi',
            svgPath: SF_SYMBOLS['wifi.light'],
            style: {
              position: 'absolute',
              left: width - 88.33,
              top: 25.67,
              width: 18.33,
              height: 13.33,
              color: '#000000',
            },
          },
      ...darkBatteryChildren,
    ],
  };
}

// ============================================================================
// iOS 27.2 Bottom Tab Bar, Backdrop Dimming, Sheet Card & Alert Dialog Builders
// ============================================================================

export interface IOSTabBarItem {
  id: string;
  title: string;
  systemImage?: string;
  onPress?: () => void;
}

export interface IOSTabBarOptions {
  width?: number;
  tabs: IOSTabBarItem[];
  activeTabId: string;
  colorScheme?: ColorScheme;
  tintColor?: string;
  inactiveColor?: string;
  backgroundColor?: string;
  zIndex?: number;
}

export const IOS_TAB_BAR_HEIGHT = 83;

/**
 * Builds an iOS 27.2 bottom tab bar (`width x 83pt` including home indicator safe area).
 */
export function buildIOSTabBar(options: IOSTabBarOptions): SceneNodeInput {
  const width = options.width ?? IPHONE_PRESET.width;
  const tokens = getThemeTokens(options.colorScheme);
  const tintColor = options.tintColor ?? tokens.systemBlue;
  const inactiveColor = options.inactiveColor ?? tokens.systemGray;
  const backgroundColor = options.backgroundColor ?? tokens.tabBarBackground;
  const tabs = options.tabs;
  const itemWidth = tabs.length > 0 ? Math.floor(width / tabs.length) : width;

  return {
    type: 'View',
    testID: 'ios-tab-bar',
    accessibilityRole: 'tablist',
    style: {
      position: 'absolute',
      left: 0,
      bottom: 0,
      width,
      height: IOS_TAB_BAR_HEIGHT,
      flexDirection: 'column',
      backgroundColor,
      zIndex: options.zIndex ?? 500,
    },
    children: [
      {
        type: 'View',
        testID: 'ios-tab-bar-divider',
        style: {
          width,
          height: 0.5,
          backgroundColor: tokens.separator,
        },
      },
      {
        type: 'View',
        testID: 'ios-tab-bar-items',
        style: {
          flexDirection: 'row',
          width,
          height: 49,
          alignItems: 'center',
          justifyContent: 'space-around',
        },
        children: tabs.map((tab): SceneNodeInput => {
          const isActive = tab.id === options.activeTabId;
          const color = isActive ? tintColor : inactiveColor;
          const iconPath =
            resolveSFSymbolPath(tab.systemImage) ?? SF_SYMBOLS['square.grid.2x2.fill'];
          return {
            type: 'Button',
            testID: `tab-item-${tab.id}`,
            accessibilityRole: 'tab',
            accessibilityLabel: tab.title,
            onPress: tab.onPress,
            style: {
              width: itemWidth,
              height: 49,
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              paddingTop: 5,
              gap: 3,
            },
            children: [
              {
                type: 'View',
                testID: `tab-icon-${tab.id}`,
                svgPath: iconPath,
                style: {
                  width: 22,
                  height: 22,
                  color,
                },
              },
              {
                type: 'Text',
                testID: `tab-label-${tab.id}`,
                text: tab.title,
                allowFontScaling: false,
                style: {
                  width: itemWidth - 8,
                  height: 13,
                  fontFamily: 'SF Pro Text',
                  fontSize: 10,
                  fontWeight: isActive ? '600' : '500',
                  color,
                  textAlign: 'center',
                },
              },
            ],
          };
        }),
      },
      {
        type: 'View',
        testID: 'ios-home-indicator-area',
        style: {
          width,
          height: 33.5,
          alignItems: 'center',
          justifyContent: 'flex-end',
          paddingBottom: 8,
        },
        children: [
          {
            type: 'View',
            testID: 'ios-home-indicator',
            style: {
              width: 134,
              height: 5,
              borderRadius: 2.5,
              backgroundColor: tokens.homeIndicator,
            },
          },
        ],
      },
    ],
  };
}

export interface IOSBackdropOptions {
  width?: number;
  height?: number;
  color?: string;
  zIndex?: number;
  testID?: string;
  onPress?: () => void;
}

/**
 * Full-viewport dimming scrim that strictly traps hit-tests behind modals, sheets, and alerts.
 */
export function buildIOSBackdrop(options: IOSBackdropOptions = {}): SceneNodeInput {
  return {
    type: 'View',
    testID: options.testID ?? 'ios-overlay-backdrop',
    trapsHitTest: true,
    overlayRole: 'backdrop',
    onPress: options.onPress,
    style: {
      position: 'absolute',
      left: 0,
      top: 0,
      width: options.width ?? IPHONE_PRESET.width,
      height: options.height ?? IPHONE_PRESET.height,
      backgroundColor: options.color ?? 'rgba(0, 0, 0, 0.42)',
      zIndex: options.zIndex ?? 1000,
    },
    children: [],
  };
}

export interface IOSSheetCardOptions {
  width?: number;
  height?: number;
  sheetHeight?: number;
  title?: string;
  colorScheme?: ColorScheme;
  children: SceneNodeInput[];
  onDismiss?: () => void;
  zIndex?: number;
  testID?: string;
}

/**
 * Builds an iOS continuous-squircle sheet presentation card with grabber handle and backdrop scrim.
 */
export function buildIOSSheetCard(options: IOSSheetCardOptions): SceneNodeInput {
  const width = options.width ?? IPHONE_PRESET.width;
  const height = options.height ?? IPHONE_PRESET.height;
  const sheetHeight = options.sheetHeight ?? Math.round(height * 0.56);
  const zIndex = options.zIndex ?? 1050;
  const tokens = getThemeTokens(options.colorScheme);
  const isDark = options.colorScheme === 'dark';

  const headerChildren: SceneNodeInput[] = [
    {
      type: 'View',
      testID: 'ios-sheet-grabber-row',
      style: {
        width,
        height: 22,
        alignItems: 'center',
        justifyContent: 'center',
        paddingTop: 6,
      },
      children: [
        {
          type: 'View',
          testID: 'ios-sheet-grabber',
          style: {
            width: 36,
            height: 5,
            borderRadius: 2.5,
            backgroundColor: tokens.systemGray3,
          },
        },
      ],
    },
  ];

  if (options.title) {
    headerChildren.push({
      type: 'View',
      testID: 'ios-sheet-header',
      style: {
        width,
        height: 44,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 20,
      },
      children: [
        {
          type: 'View',
          style: { width: 30, height: 30 },
        },
        {
          type: 'Text',
          testID: 'ios-sheet-header-title',
          text: options.title,
          style: {
            width: Math.max(120, width - 120),
            height: 22,
            fontFamily: 'SF Pro',
            fontSize: 17,
            fontWeight: '600',
            color: isDark ? tokens.label : '#1C1C1E',
            textAlign: 'center',
          },
        },
        {
          type: 'Button',
          testID: 'ios-sheet-close-button',
          accessibilityRole: 'button',
          accessibilityLabel: 'Close',
          onPress: options.onDismiss,
          style: {
            width: 30,
            height: 30,
            borderRadius: 15,
            backgroundColor: tokens.systemFill,
            alignItems: 'center',
            justifyContent: 'center',
          },
          children: [
            {
              type: 'View',
              svgPath: SF_SYMBOLS.xmark,
              style: {
                width: 12,
                height: 12,
                color: tokens.secondaryLabel,
              },
            },
          ],
        },
      ],
    });
  }

  return {
    type: 'View',
    testID: options.testID ?? 'ios-sheet-overlay',
    trapsHitTest: true,
    overlayRole: 'sheet',
    style: {
      position: 'absolute',
      left: 0,
      top: 0,
      width,
      height,
      zIndex,
    },
    children: [
      buildIOSBackdrop({
        width,
        height,
        zIndex: zIndex,
        onPress: options.onDismiss,
      }),
      {
        type: 'View',
        testID: 'ios-sheet-card',
        trapsHitTest: true,
        overlayRole: 'sheet',
        style: {
          position: 'absolute',
          left: 0,
          bottom: 0,
          width,
          height: sheetHeight,
          backgroundColor: tokens.secondarySystemGroupedBackground,
          borderRadius: 28,
          cornerCurve: 'continuous',
          shadowColor: 'rgba(0, 0, 0, 0.22)',
          shadowRadius: 24,
          shadowOffsetX: 0,
          shadowOffsetY: -6,
          overflow: 'hidden',
          flexDirection: 'column',
          zIndex: zIndex + 1,
        },
        children: [
          ...headerChildren,
          {
            type: 'View',
            testID: 'ios-sheet-body',
            style: {
              flex: 1,
              width,
              flexDirection: 'column',
            },
            children: options.children,
          },
          {
            type: 'View',
            style: {
              width,
              height: 24,
              alignItems: 'center',
              justifyContent: 'flex-end',
              paddingBottom: 8,
            },
            children: [
              {
                type: 'View',
                style: {
                  width: 134,
                  height: 5,
                  borderRadius: 2.5,
                  backgroundColor: tokens.homeIndicator,
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

export interface IOSAlertButtonSpec {
  text: string;
  style?: 'default' | 'cancel' | 'destructive';
  onPress?: () => void;
}

export interface IOSAlertDialogOptions {
  title: string;
  message?: string;
  buttons?: IOSAlertButtonSpec[];
  width?: number;
  height?: number;
  colorScheme?: ColorScheme;
  onDismiss?: () => void;
  zIndex?: number;
  testID?: string;
}

/**
 * Builds an authentic iOS continuous-squircle alert dialog with backdrop dimming
 * and strict hit-test trapping. Defaults to a single "OK" button if 0 buttons are passed.
 */
export function buildIOSAlertDialog(options: IOSAlertDialogOptions): SceneNodeInput {
  const viewportWidth = options.width ?? IPHONE_PRESET.width;
  const viewportHeight = options.height ?? IPHONE_PRESET.height;
  const zIndex = options.zIndex ?? 1100;
  const cardWidth = 270;
  const tokens = getThemeTokens(options.colorScheme);
  const isDark = options.colorScheme === 'dark';

  const normalizedButtons: IOSAlertButtonSpec[] =
    options.buttons && options.buttons.length > 0
      ? options.buttons
      : [{ text: 'OK', style: 'default' }];

  const makeButtonNode = (btn: IOSAlertButtonSpec, idx: number, btnWidth: number): SceneNodeInput => {
    const color = btn.style === 'destructive' ? tokens.systemRed : tokens.systemBlue;
    const fontWeight = btn.style === 'cancel' ? '600' : '400';
    return {
      type: 'Button',
      testID: `ios-alert-btn-${idx}`,
      accessibilityRole: 'button',
      accessibilityLabel: btn.text,
      onPress: () => {
        btn.onPress?.();
        options.onDismiss?.();
      },
      style: {
        width: btnWidth,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
      },
      children: [
        {
          type: 'Text',
          testID: `ios-alert-btn-label-${idx}`,
          text: btn.text,
          style: {
            width: btnWidth - 12,
            height: 22,
            fontFamily: 'SF Pro',
            fontSize: 17,
            fontWeight,
            color,
            textAlign: 'center',
          },
        },
      ],
    };
  };

  let buttonArea: SceneNodeInput;
  if (normalizedButtons.length === 2) {
    const halfW = (cardWidth - 0.5) / 2;
    buttonArea = {
      type: 'View',
      testID: 'ios-alert-actions-row',
      style: {
        width: cardWidth,
        height: 44,
        flexDirection: 'row',
        alignItems: 'center',
      },
      children: [
        makeButtonNode(normalizedButtons[0]!, 0, halfW),
        {
          type: 'View',
          style: {
            width: 0.5,
            height: 44,
            backgroundColor: tokens.separator,
          },
        },
        makeButtonNode(normalizedButtons[1]!, 1, halfW),
      ],
    };
  } else {
    const stacked: SceneNodeInput[] = [];
    normalizedButtons.forEach((btn, idx) => {
      if (idx > 0) {
        stacked.push({
          type: 'View',
          style: {
            width: cardWidth,
            height: 0.5,
            backgroundColor: tokens.separator,
          },
        });
      }
      stacked.push(makeButtonNode(btn, idx, cardWidth));
    });
    buttonArea = {
      type: 'View',
      testID: 'ios-alert-actions-col',
      style: {
        width: cardWidth,
        flexDirection: 'column',
      },
      children: stacked,
    };
  }

  const headerChildren: SceneNodeInput[] = [
    {
      type: 'Text',
      testID: 'ios-alert-title',
      text: options.title,
      style: {
        width: cardWidth - 32,
        fontFamily: 'SF Pro',
        fontSize: 17,
        fontWeight: '600',
        lineHeight: 22,
        color: tokens.label,
        textAlign: 'center',
      },
    },
  ];

  if (options.message && options.message.length > 0) {
    headerChildren.push({
      type: 'Text',
      testID: 'ios-alert-message',
      text: options.message,
      style: {
        width: cardWidth - 32,
        fontFamily: 'SF Pro Text',
        fontSize: 13,
        fontWeight: '400',
        lineHeight: 18,
        color: isDark ? tokens.secondaryLabel : '#1C1C1E',
        textAlign: 'center',
      },
    });
  }

  return {
    type: 'View',
    testID: options.testID ?? 'ios-alert-overlay',
    trapsHitTest: true,
    overlayRole: 'alert',
    style: {
      position: 'absolute',
      left: 0,
      top: 0,
      width: viewportWidth,
      height: viewportHeight,
      alignItems: 'center',
      justifyContent: 'center',
      zIndex,
    },
    children: [
      buildIOSBackdrop({
        width: viewportWidth,
        height: viewportHeight,
        color: 'rgba(0, 0, 0, 0.42)',
        zIndex,
      }),
      {
        type: 'View',
        testID: 'ios-alert-card',
        trapsHitTest: true,
        overlayRole: 'alert',
        style: {
          width: cardWidth,
          borderRadius: 14,
          cornerCurve: 'continuous',
          backgroundColor: tokens.alertBackground,
          shadowColor: 'rgba(0, 0, 0, 0.24)',
          shadowRadius: 24,
          shadowOffsetX: 0,
          shadowOffsetY: 10,
          overflow: 'hidden',
          flexDirection: 'column',
          zIndex: zIndex + 1,
        },
        children: [
          {
            type: 'View',
            testID: 'ios-alert-header',
            style: {
              width: cardWidth,
              paddingTop: 20,
              paddingBottom: 18,
              paddingHorizontal: 16,
              flexDirection: 'column',
              alignItems: 'center',
              gap: 6,
            },
            children: headerChildren,
          },
          {
            type: 'View',
            style: {
              width: cardWidth,
              height: 0.5,
              backgroundColor: tokens.separator,
            },
          },
          buttonArea,
        ],
      },
    ],
  };
}


// ============================================================================
// Multi-Device Chrome Builders (iPhone 17 Pro, iPad Pro 11", Android Pixel 9)
// ============================================================================

export type LiveActivityIslandMode = 'minimal' | 'compact' | 'expanded';

export interface LiveActivityIslandSpec {
  id: string;
  mode: LiveActivityIslandMode;
  title: string;
  subtitle?: string;
  /** SF Symbol name or short glyph for the leading slot / minimal circular badge. */
  leadingIcon?: string;
  leadingText?: string;
  trailingText?: string;
  accentColor?: string;
  /** Optional 0..1 progress value rendered in expanded mode. */
  progress?: number;
}

export interface DeviceChromeOptions {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  style?: 'dark' | 'light';
  time?: string;
  dateText?: string;
  boltCutoutColor?: string;
  batteryLevel?: number;
  charging?: boolean;
  cellularBars?: number;
  wifiBars?: number;
  includeCutout?: boolean;
  includeHomeIndicator?: boolean;
  /** Optional active Live Activity rendered inside / beside the Dynamic Island. */
  liveActivity?: LiveActivityIslandSpec | null;
  zIndex?: number;
}

const ANDROID_SIGNAL_TRIANGLE_PATH = 'M 0 12 L 12 0 L 12 12 Z';

/**
 * Builds the iPhone 17 Pro Dynamic Island from the preset's measured cutout rect, keeping its
 * offset from the screen centre when the viewport width differs from the preset width.
 * When `liveActivity` is active, renders iOS 27.2 Minimal, Compact, or Expanded island views.
 */
export function buildDynamicIsland(options: {
  width?: number;
  zIndex?: number;
  liveActivity?: LiveActivityIslandSpec | null;
} = {}): SceneNodeInput {
  const viewportWidth = options.width ?? IPHONE_PRESET.width;
  const cutout = IPHONE_PRESET.cutout;
  const centerShift = (viewportWidth - IPHONE_PRESET.width) / 2;
  const baseLeft = cutout.left + centerShift;
  const zIndex = options.zIndex ?? 950;
  const activity = options.liveActivity ?? null;

  if (!activity) {
    return {
      type: 'View',
      testID: 'device-dynamic-island',
      style: {
        position: 'absolute',
        left: baseLeft,
        top: cutout.top,
        width: cutout.width,
        height: cutout.height,
        borderRadius: cutout.borderRadius,
        backgroundColor: '#000000',
        zIndex,
      },
    };
  }

  const accent = activity.accentColor ?? '#FF9473';
  const iconPath = resolveSFSymbolPath(activity.leadingIcon) ?? SF_SYMBOLS['bell.fill'];

  if (activity.mode === 'minimal') {
    const badgeSize = cutout.height;
    const gap = 8;
    const totalWidth = cutout.width + gap + badgeSize;
    const groupLeft = Math.round(((viewportWidth - totalWidth) / 2) * 100) / 100;
    return {
      type: 'View',
      testID: 'device-dynamic-island',
      accessibilityLabel: `Live Activity minimal: ${activity.title}`,
      style: {
        position: 'absolute',
        left: groupLeft,
        top: cutout.top,
        width: totalWidth,
        height: cutout.height,
        backgroundColor: 'transparent',
        zIndex,
      },
      children: [
        {
          type: 'View',
          testID: 'dynamic-island-main-pill',
          style: {
            position: 'absolute',
            left: 0,
            top: 0,
            width: cutout.width,
            height: cutout.height,
            borderRadius: cutout.borderRadius,
            cornerCurve: 'continuous',
            backgroundColor: '#000000',
          },
        },
        {
          type: 'View',
          testID: 'dynamic-island-minimal-badge',
          accessibilityLabel: activity.title,
          style: {
            position: 'absolute',
            left: cutout.width + gap,
            top: 0,
            width: badgeSize,
            height: badgeSize,
            borderRadius: badgeSize / 2,
            backgroundColor: '#000000',
            alignItems: 'center',
            justifyContent: 'center',
          },
          children: [
            {
              type: 'View',
              testID: 'dynamic-island-minimal-icon',
              svgPath: iconPath,
              style: {
                position: 'absolute',
                left: (badgeSize - 16) / 2,
                top: (badgeSize - 16) / 2,
                width: 16,
                height: 16,
                color: accent,
              },
            },
          ],
        },
      ],
    };
  }

  if (activity.mode === 'compact') {
    const compactWidth = Math.min(viewportWidth - 36, 224);
    const compactLeft = Math.round(((viewportWidth - compactWidth) / 2) * 100) / 100;
    const trailing = activity.trailingText ?? activity.subtitle ?? '';
    return {
      type: 'View',
      testID: 'device-dynamic-island',
      accessibilityLabel: `Live Activity compact: ${activity.title}`,
      style: {
        position: 'absolute',
        left: compactLeft,
        top: cutout.top,
        width: compactWidth,
        height: cutout.height,
        borderRadius: cutout.borderRadius,
        cornerCurve: 'continuous',
        backgroundColor: '#000000',
        zIndex,
      },
      children: [
        {
          type: 'View',
          testID: 'dynamic-island-compact-leading',
          svgPath: iconPath,
          style: {
            position: 'absolute',
            left: 12,
            top: (cutout.height - 16) / 2,
            width: 16,
            height: 16,
            color: accent,
          },
        },
        ...(activity.leadingText
          ? [
              {
                type: 'Text' as const,
                testID: 'dynamic-island-compact-leading-text',
                text: activity.leadingText,
                style: {
                  position: 'absolute' as const,
                  left: 34,
                  top: (cutout.height - 15) / 2,
                  width: 64,
                  height: 15,
                  fontFamily: 'SF Pro Text',
                  fontSize: 12,
                  fontWeight: '600' as const,
                  color: '#FFFFFF',
                },
              },
            ]
          : []),
        ...(trailing
          ? [
              {
                type: 'Text' as const,
                testID: 'dynamic-island-compact-trailing',
                text: trailing,
                style: {
                  position: 'absolute' as const,
                  left: compactWidth - 76,
                  top: (cutout.height - 15) / 2,
                  width: 64,
                  height: 15,
                  fontFamily: 'SF Pro Text',
                  fontSize: 12,
                  fontWeight: '600' as const,
                  color: accent,
                  textAlign: 'right' as const,
                },
              },
            ]
          : []),
      ],
    };
  }

  // Expanded Dynamic Island presentation
  const expandedWidth = Math.min(viewportWidth - 24, 370);
  const expandedHeight = activity.progress !== undefined ? 160 : 136;
  const expandedLeft = Math.round(((viewportWidth - expandedWidth) / 2) * 100) / 100;
  const progressClamped =
    activity.progress !== undefined ? Math.max(0, Math.min(1, activity.progress)) : undefined;

  const expandedChildren: SceneNodeInput[] = [
    {
      type: 'View',
      testID: 'dynamic-island-expanded-badge',
      style: {
        position: 'absolute',
        left: 20,
        top: 24,
        width: 44,
        height: 44,
        borderRadius: 22,
        backgroundColor: 'rgba(255,255,255,0.12)',
      },
      children: [
        {
          type: 'View',
          testID: 'dynamic-island-expanded-icon',
          svgPath: iconPath,
          style: {
            position: 'absolute',
            left: 12,
            top: 12,
            width: 20,
            height: 20,
            color: accent,
          },
        },
      ],
    },
    {
      type: 'Text',
      testID: 'dynamic-island-expanded-title',
      text: activity.title,
      style: {
        position: 'absolute',
        left: 76,
        top: 26,
        width: expandedWidth - 176,
        height: 22,
        fontFamily: 'SF Pro Display',
        fontSize: 16,
        fontWeight: '600',
        color: '#FFFFFF',
      },
    },
  ];

  if (activity.subtitle) {
    expandedChildren.push({
      type: 'Text',
      testID: 'dynamic-island-expanded-subtitle',
      text: activity.subtitle,
      style: {
        position: 'absolute',
        left: 76,
        top: 49,
        width: expandedWidth - 176,
        height: 18,
        fontFamily: 'SF Pro Text',
        fontSize: 13,
        fontWeight: '400',
        color: 'rgba(255,255,255,0.72)',
      },
    });
  }

  if (activity.trailingText) {
    expandedChildren.push({
      type: 'Text',
      testID: 'dynamic-island-expanded-trailing',
      text: activity.trailingText,
      style: {
        position: 'absolute',
        left: expandedWidth - 96,
        top: 32,
        width: 76,
        height: 22,
        fontFamily: 'SF Pro Display',
        fontSize: 16,
        fontWeight: '600',
        color: accent,
        textAlign: 'right',
      },
    });
  }

  if (progressClamped !== undefined) {
    const barWidth = expandedWidth - 40;
    expandedChildren.push({
      type: 'View',
      testID: 'dynamic-island-expanded-progress-track',
      style: {
        position: 'absolute',
        left: 20,
        top: expandedHeight - 30,
        width: barWidth,
        height: 6,
        borderRadius: 3,
        backgroundColor: 'rgba(255,255,255,0.16)',
      },
      children: [
        {
          type: 'View',
          testID: 'dynamic-island-expanded-progress-fill',
          style: {
            position: 'absolute',
            left: 0,
            top: 0,
            width: Math.round(barWidth * progressClamped),
            height: 6,
            borderRadius: 3,
            backgroundColor: accent,
          },
        },
      ],
    });
  }

  return {
    type: 'View',
    testID: 'device-dynamic-island',
    accessibilityLabel: `Live Activity expanded: ${activity.title}`,
    style: {
      position: 'absolute',
      left: expandedLeft,
      top: cutout.top,
      width: expandedWidth,
      height: expandedHeight,
      borderRadius: 42,
      cornerCurve: 'continuous',
      backgroundColor: '#000000',
      shadowColor: 'rgba(0, 0, 0, 0.44)',
      shadowRadius: 24,
      shadowOffsetX: 0,
      shadowOffsetY: 10,
      zIndex,
    },
    children: expandedChildren,
  };
}

/**
 * Builds an app's native iOS Launch Screen from `Info.plist` (`UILaunchScreen` /
 * `UILaunchStoryboardName`) for cold-start display before the first app frame commits.
 */
export function buildIOSLaunchScreen(options: {
  spec: LaunchScreenSpec;
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  colorScheme?: ColorScheme;
  resolvedBackgroundColor?: string;
  resolvedImageSrc?: string;
  zIndex?: number;
}): SceneNodeInput {
  const preset = resolveDevicePreset(options.device);
  const width = options.width ?? preset.width;
  const height = options.height ?? preset.height;
  const scheme = options.colorScheme ?? 'light';
  const tokens = getThemeTokens(scheme);
  const bg =
    options.resolvedBackgroundColor ??
    (options.spec.backgroundColorName && /^#|^rgb/i.test(options.spec.backgroundColorName)
      ? options.spec.backgroundColorName
      : tokens.systemBackground);
  const zIndex = options.zIndex ?? 900;
  const safeTop = options.spec.imageRespectsSafeAreaInsets ? preset.safeArea.top : 0;
  const safeBottom = options.spec.imageRespectsSafeAreaInsets ? preset.safeArea.bottom : 0;
  const children: SceneNodeInput[] = [];

  if (options.spec.showNavigationBar) {
    children.push({
      type: 'View',
      testID: 'ios-launch-navbar',
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width,
        height: preset.safeArea.top + 44,
        backgroundColor: tokens.secondarySystemBackground,
      },
    });
  }

  if (options.resolvedImageSrc) {
    const imgSize = Math.min(width * 0.42, 160);
    const contentTop = safeTop;
    const contentHeight = Math.max(1, height - safeTop - safeBottom);
    children.push({
      type: 'Image',
      testID: 'ios-launch-image',
      src: options.resolvedImageSrc,
      style: {
        position: 'absolute',
        left: Math.round((width - imgSize) / 2),
        top: Math.round(contentTop + (contentHeight - imgSize) / 2),
        width: imgSize,
        height: imgSize,
        resizeMode: 'contain',
      },
    });
  } else if (options.spec.appName || options.spec.imageName) {
    children.push({
      type: 'Text',
      testID: 'ios-launch-title',
      text: options.spec.appName ?? options.spec.imageName ?? '',
      style: {
        position: 'absolute',
        left: 24,
        top: Math.round((height - 32) / 2),
        width: width - 48,
        height: 32,
        fontFamily: 'SF Pro Display',
        fontSize: 24,
        fontWeight: '600',
        color: tokens.label,
        textAlign: 'center',
      },
    });
  }

  if (options.spec.showTabBar) {
    children.push({
      type: 'View',
      testID: 'ios-launch-tabbar',
      style: {
        position: 'absolute',
        left: 0,
        top: height - (preset.safeArea.bottom + 49),
        width,
        height: preset.safeArea.bottom + 49,
        backgroundColor: tokens.secondarySystemBackground,
      },
    });
  }

  return {
    type: 'View',
    testID: 'ios-launch-screen',
    accessibilityLabel: `Launch Screen${options.spec.appName ? `: ${options.spec.appName}` : ''}`,
    style: {
      position: 'absolute',
      left: 0,
      top: 0,
      width,
      height,
      backgroundColor: bg,
      zIndex,
    },
    children,
  };
}

/**
 * Builds an iPadOS 27.2 status bar (`width x statusBarHeight`) for the iPad Pro 11" preset.
 */
export function buildIPadOSStatusBar(options: DeviceChromeOptions = {}): SceneNodeInput {
  const width = options.width ?? IPAD_PRESET.width;
  const style = options.style ?? 'dark';
  const time = options.time ?? '9:41';
  const dateText = options.dateText ?? 'Tue Dec 16';
  const fg = style === 'light' ? '#FFFFFF' : '#000000';
  const zIndex = options.zIndex ?? 940;

  return {
    type: 'View',
    testID: 'ipados-status-bar',
    style: {
      position: 'absolute',
      left: 0,
      top: 0,
      width,
      height: IPAD_PRESET.statusBarHeight,
      backgroundColor: 'transparent',
      zIndex,
    },
    children: [
      {
        type: 'Text',
        testID: 'ipados-status-time',
        text: time,
        style: {
          position: 'absolute',
          left: 20,
          top: 4.5,
          width: 34,
          height: 15,
          fontFamily: 'SF Pro Text',
          fontSize: 12.5,
          fontWeight: '600',
          letterSpacing: -0.2,
          color: fg,
        },
      },
      {
        type: 'Text',
        testID: 'ipados-status-date',
        text: dateText,
        style: {
          position: 'absolute',
          left: 58,
          top: 4.5,
          width: 82,
          height: 15,
          fontFamily: 'SF Pro Text',
          fontSize: 12.5,
          fontWeight: '500',
          letterSpacing: -0.15,
          color: fg,
        },
      },
      {
        type: 'View',
        testID: 'ipados-status-wifi',
        svgPath: SF_SYMBOLS['wifi'],
        style: {
          position: 'absolute',
          left: width - 108,
          top: 6,
          width: 15,
          height: 11,
          color: fg,
        },
      },
      {
        type: 'Text',
        testID: 'ipados-status-battery-pct',
        text: '100%',
        style: {
          position: 'absolute',
          left: width - 86,
          top: 4.5,
          width: 36,
          height: 15,
          fontFamily: 'SF Pro Text',
          fontSize: 12,
          fontWeight: '600',
          letterSpacing: -0.2,
          color: fg,
          textAlign: 'right',
        },
      },
      {
        type: 'View',
        testID: 'ipados-status-battery',
        style: {
          position: 'absolute',
          left: width - 45,
          top: 6,
          width: 24,
          height: 12,
          borderRadius: 3.5,
          backgroundColor: '#34C759',
        },
        children: [
          {
            type: 'View',
            svgPath: SF_SYMBOLS['battery.bolt'],
            style: {
              position: 'absolute',
              left: 8,
              top: 1.5,
              width: 7.5,
              height: 9,
              color: '#FFFFFF',
            },
          },
        ],
      },
      {
        type: 'View',
        testID: 'ipados-status-battery-cap',
        style: {
          position: 'absolute',
          left: width - 19.8,
          top: 9.8,
          width: 1.8,
          height: 4.4,
          borderRadius: 0.9,
          backgroundColor: '#34C759',
        },
      },
    ],
  };
}

/**
 * Builds an Android 15 Material status bar (`width x statusBarHeight`) with the centered punch-hole
 * camera cutout of the Pixel 9 preset.
 */
export function buildPixelStatusBar(options: DeviceChromeOptions = {}): SceneNodeInput {
  const width = options.width ?? PIXEL_PRESET.width;
  const style = options.style ?? 'dark';
  const time = options.time ?? '9:41';
  const includeCutout = options.includeCutout ?? true;
  const fg = style === 'light' ? '#F4F4F6' : '#1C1B1F';
  const mutedFg = style === 'light' ? 'rgba(244, 244, 246, 0.72)' : 'rgba(28, 27, 31, 0.65)';
  const zIndex = options.zIndex ?? 940;
  const holeSize = PIXEL_PRESET.cutout.width;
  const holeLeft = Math.round(((width - holeSize) / 2) * 100) / 100;

  const children: SceneNodeInput[] = [
    {
      type: 'Text',
      testID: 'android-status-time',
      text: time,
      style: {
        position: 'absolute',
        left: 22,
        top: 13.5,
        width: 38,
        height: 18,
        fontFamily: 'SF Pro Text',
        fontSize: 14,
        fontWeight: '600',
        letterSpacing: -0.1,
        color: fg,
      },
    },
    {
      type: 'View',
      testID: 'android-status-notif-dot',
      style: {
        position: 'absolute',
        left: 62,
        top: 19,
        width: 5.5,
        height: 5.5,
        borderRadius: 2.75,
        backgroundColor: mutedFg,
      },
    },
    {
      type: 'View',
      testID: 'android-status-wifi',
      svgPath: SF_SYMBOLS['wifi'],
      style: {
        position: 'absolute',
        left: width - 74,
        top: 16,
        width: 15.5,
        height: 11.5,
        color: fg,
      },
    },
    {
      type: 'View',
      testID: 'android-status-signal',
      svgPath: ANDROID_SIGNAL_TRIANGLE_PATH,
      style: {
        position: 'absolute',
        left: width - 52,
        top: 16,
        width: 12,
        height: 12,
        color: fg,
      },
    },
    {
      type: 'View',
      testID: 'android-status-battery-cap',
      style: {
        position: 'absolute',
        left: width - 31.75,
        top: 14.5,
        width: 4.5,
        height: 1.8,
        borderRadius: 0.7,
        backgroundColor: fg,
      },
    },
    {
      type: 'View',
      testID: 'android-status-battery',
      style: {
        position: 'absolute',
        left: width - 34,
        top: 16.5,
        width: 9,
        height: 12.5,
        borderRadius: 2,
        backgroundColor: fg,
      },
    },
  ];

  if (includeCutout) {
    children.push({
      type: 'View',
      testID: 'device-punch-hole',
      style: {
        position: 'absolute',
        left: holeLeft,
        top: PIXEL_PRESET.cutout.top,
        width: holeSize,
        height: holeSize,
        borderRadius: PIXEL_PRESET.cutout.borderRadius,
        backgroundColor: '#0A0A0D',
        zIndex: zIndex + 5,
      },
      children: [
        {
          type: 'View',
          testID: 'device-punch-hole-lens',
          style: {
            position: 'absolute',
            left: (holeSize - 8) / 2,
            top: (holeSize - 8) / 2,
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: '#192234',
          },
          children: [
            {
              type: 'View',
              style: {
                position: 'absolute',
                left: 2,
                top: 2,
                width: 2.5,
                height: 2.5,
                borderRadius: 1.25,
                backgroundColor: '#3B5482',
              },
            },
          ],
        },
      ],
    });
  }

  return {
    type: 'View',
    testID: 'android-status-bar',
    style: {
      position: 'absolute',
      left: 0,
      top: 0,
      width,
      height: PIXEL_PRESET.statusBarHeight,
      backgroundColor: 'transparent',
      zIndex,
    },
    children,
  };
}

function tintToRgba(tint: HomeIndicatorTint): string {
  const value = Number.parseInt(tint.color.slice(1), 16);
  return `rgba(${(value >> 16) & 0xff}, ${(value >> 8) & 0xff}, ${value & 0xff}, ${tint.opacity})`;
}

/**
 * Builds the bottom safe-area home indicator (iOS / iPadOS) or Material gesture navigation bar (Pixel 9).
 */
export function buildHomeIndicator(options: {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  style?: 'dark' | 'light';
  zIndex?: number;
} = {}): SceneNodeInput {
  const preset = resolveDevicePreset(options.device);
  const spec = preset.homeIndicator;
  if (spec.kind === 'none') {
    return {
      type: 'View',
      testID: 'desktop-home-indicator-none',
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        backgroundColor: 'transparent',
        opacity: 0,
      },
    };
  }
  const viewportWidth = options.width ?? preset.width;
  const viewportHeight = options.height ?? preset.height;
  const style = options.style ?? 'dark';
  const left = Math.round(((viewportWidth - spec.width) / 2) * 100) / 100;
  const top = viewportHeight - spec.bottom - spec.height;
  const color = tintToRgba(style === 'light' ? spec.onDarkContent : spec.onLightContent);

  return {
    type: 'View',
    testID:
      spec.kind === 'android-gesture-bar'
        ? 'android-gesture-nav-bar'
        : 'ios-home-indicator',
    style: {
      position: 'absolute',
      left,
      top,
      width: spec.width,
      height: spec.height,
      borderRadius: spec.borderRadius,
      backgroundColor: color,
      zIndex: options.zIndex ?? 960,
    },
  };
}

/**
 * Dispatches to the calibrated status bar for the requested device preset.
 */
export function buildDeviceStatusBar(options: DeviceChromeOptions = {}): SceneNodeInput {
  const preset = resolveDevicePreset(options.device);
  if (preset.formFactor === 'desktop') {
    return {
      type: 'View',
      testID: 'desktop-status-bar-none',
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        backgroundColor: 'transparent',
        opacity: 0,
      },
    };
  }
  const width = options.width ?? preset.width;

  if (preset.id === 'ipad-pro-11') {
    return buildIPadOSStatusBar({ ...options, width });
  }
  if (preset.id === 'pixel-9') {
    return buildPixelStatusBar({ ...options, width });
  }
  return buildIOSStatusBar({
    device: preset,
    width,
    style: options.style,
    time: options.time,
    boltCutoutColor: options.boltCutoutColor,
    batteryLevel: options.batteryLevel,
    charging: options.charging,
    cellularBars: options.cellularBars,
    wifiBars: options.wifiBars,
  });
}

/**
 * Returns the complete overlay chrome nodes (status bar, hardware cutout if any, and bottom
 * home indicator / gesture nav bar) for a device preset.
 */
export function buildDeviceChromeOverlay(options: DeviceChromeOptions = {}): SceneNodeInput[] {
  const preset = resolveDevicePreset(options.device);
  if (preset.formFactor === 'desktop') {
    return [];
  }
  const width = options.width ?? preset.width;
  const height = options.height ?? preset.height;
  const includeCutout = options.includeCutout ?? true;
  const includeHomeIndicator = options.includeHomeIndicator ?? true;
  const zIndex = options.zIndex ?? 940;

  const rawStatusBar = buildDeviceStatusBar({
    ...options,
    device: preset,
    width,
    height,
    includeCutout,
    zIndex,
  });
  const statusBar: SceneNodeInput = {
    ...rawStatusBar,
    style: {
      ...rawStatusBar.style,
      position: 'absolute',
      left: 0,
      top: 0,
      zIndex,
    },
  };

  const nodes: SceneNodeInput[] = [statusBar];

  if (includeCutout && preset.cutout.kind === 'dynamic-island') {
    nodes.push(
      buildDynamicIsland({
        width,
        zIndex: zIndex + 10,
        liveActivity: options.liveActivity,
      })
    );
  }

  if (includeHomeIndicator && preset.homeIndicator.kind !== 'none') {
    nodes.push(
      buildHomeIndicator({
        device: preset,
        width,
        height,
        style: options.style,
        zIndex: zIndex + 20,
      })
    );
  }

  return nodes;
}

// ============================================================================
// iOS 27.2 Native UINavigationBar vs. JS @react-navigation/elements Header Metrics
// ============================================================================

/**
 * JS `@react-navigation/elements` `getDefaultHeaderHeight` bar heights on iOS.
 * Explicitly distinct from iOS 27.2 native `UINavigationBar` / `RNSScreenStackHeaderConfig`
 * (`54pt` compact on `iphone-17-pro` + `62pt` safeArea.top = `116pt`).
 */
export const ELEMENTS_HEADER_BAR_HEIGHT_PT = 44;
export const ELEMENTS_HEADER_LANDSCAPE_BAR_HEIGHT_PT = 32;
export const ELEMENTS_HEADER_PAD_BAR_HEIGHT_PT = 50;
export const ELEMENTS_HEADER_MODAL_BAR_HEIGHT_PT = 56;

export type NavigationHeaderKind = 'native-uikit' | 'elements-js';
export type NavigationHeaderPresentation =
  | 'card'
  | 'modal'
  | 'fullScreenModal'
  | 'transparentModal'
  | 'containedModal'
  | 'containedTransparentModal'
  | 'formSheet'
  | 'pageSheet';

export interface NavigationHeaderMetricsOptions {
  /** Device preset or reference device ID (defaults to 'iphone-17-pro', or inferred from viewport). */
  deviceId?: DevicePresetId | ReferenceDeviceId;
  /** Viewport dimensions used to infer device preset and/or orientation when omitted. */
  viewport?: { width: number; height: number };
  /** Explicit orientation override; if omitted, inferred from viewport.width > viewport.height. */
  orientation?: 'portrait' | 'landscape';
  /** Native UINavigationBar / RNSScreenStackHeaderConfig vs JS @react-navigation/elements Header. */
  headerKind?: NavigationHeaderKind;
  /** Whether the header is visible (default: true). When false, barHeightPt and totalHeightPt are 0. */
  headerShown?: boolean;
  /** Whether the header is transparent overlay over content (default: false). */
  headerTransparent?: boolean;
  /** Whether UINavigationBar large title is active (native-uikit only; default: false). */
  largeTitle?: boolean;
  /** Screen presentation style (default: 'card'). Modal sheets ('formSheet' | 'pageSheet') omit status-bar safeArea.top. */
  presentation?: NavigationHeaderPresentation;
  /** Optional explicit safe-area top inset override (e.g., remainingSafeArea.top in a Fabric shadow tree). */
  safeAreaTopOverride?: number;
}

export interface NavigationHeaderMetrics {
  deviceId: DevicePresetId | ReferenceDeviceId;
  orientation: 'portrait' | 'landscape';
  headerKind: NavigationHeaderKind;
  headerShown: boolean;
  headerTransparent: boolean;
  largeTitle: boolean;
  presentation: NavigationHeaderPresentation;
  /** Device safe-area top inset for the resolved preset & orientation. */
  deviceSafeAreaTopPt: number;
  /** Safe-area top inset consumed by the header itself (0 for modal sheets or when headerShown is false). */
  headerSafeAreaTopPt: number;
  /** Bar height below headerSafeAreaTopPt (0 when headerShown is false). */
  barHeightPt: number;
  /** Total rendered header height (headerSafeAreaTopPt + barHeightPt; 0 when headerShown is false). */
  totalHeightPt: number;
  /** Vertical offset where screen content begins (0 when hidden or transparent; totalHeightPt when opaque). */
  contentTopOffsetPt: number;
  /** Remaining safe-area top inset propagated to child content without double-counting status bar height. */
  contentSafeAreaTopPt: number;
  /** Hairline shadow height below the bar (1 / scale). */
  shadowHeightPt: number;
  /** Title center Y relative to the bar's top edge (below headerSafeAreaTopPt). */
  titleCenterYPt: number;
}

function isReferenceDeviceId(id: string): id is ReferenceDeviceId {
  return id === 'iphone-se-3' || id === 'ipad-air-11';
}

function inferIOSDeviceIdFromViewport(viewport?: { width: number; height: number }): DevicePresetId | ReferenceDeviceId {
  if (!viewport || !Number.isFinite(viewport.width) || !Number.isFinite(viewport.height)) {
    return 'iphone-17-pro';
  }
  const shortEdge = Math.min(viewport.width, viewport.height);
  const longEdge = Math.max(viewport.width, viewport.height);
  if (shortEdge >= 700) {
    return 'ipad-pro-11';
  }
  if (shortEdge <= 375 && longEdge <= 667) {
    return 'iphone-se-3';
  }
  return 'iphone-17-pro';
}

function isPadDeviceId(id: DevicePresetId | ReferenceDeviceId): boolean {
  return id === 'ipad-pro-11' || id === 'ipad-air-11';
}

/**
 * Resolves iOS 27.2 navigation header geometry, keeping native `UINavigationBar` /
 * `RNSScreenStackHeaderConfig` (`54pt` compact + `62pt` = `116pt` on iPhone 17 Pro)
 * explicitly distinct from JS `@react-navigation/elements` `ElementsHeader` (`44pt` + `62pt` = `106pt`).
 */
export function resolveNavigationHeaderMetrics(
  options: NavigationHeaderMetricsOptions = {},
): NavigationHeaderMetrics {
  const deviceId: DevicePresetId | ReferenceDeviceId =
    options.deviceId !== undefined
      ? options.deviceId
      : inferIOSDeviceIdFromViewport(options.viewport);

  let safeAreaPortraitTop: number;
  let safeAreaLandscapeTop: number;
  let scale: number;

  if (isDevicePresetId(deviceId)) {
    const preset = DEVICE_PRESETS[deviceId];
    safeAreaPortraitTop = preset.safeArea.top;
    safeAreaLandscapeTop = preset.safeAreaLandscape.top;
    scale = preset.scale;
  } else if (isReferenceDeviceId(deviceId)) {
    const ref = REFERENCE_DEVICE_METRICS[deviceId];
    safeAreaPortraitTop = ref.safeArea.top;
    safeAreaLandscapeTop = ref.safeAreaLandscape.top;
    scale = ref.scale;
  } else {
    throw new UnknownDevicePresetError(String(deviceId));
  }

  const orientation: 'portrait' | 'landscape' =
    options.orientation ??
    (options.viewport && options.viewport.width > options.viewport.height ? 'landscape' : 'portrait');
  const headerKind: NavigationHeaderKind = options.headerKind ?? 'native-uikit';
  const headerShown = options.headerShown !== false;
  const headerTransparent = options.headerTransparent === true;
  const largeTitle = headerKind === 'native-uikit' && options.largeTitle === true;
  const presentation: NavigationHeaderPresentation = options.presentation ?? 'card';
  const isSheetModal = presentation === 'formSheet' || presentation === 'pageSheet';
  const isPad = isPadDeviceId(deviceId);

  const rawSafeTop =
    options.safeAreaTopOverride !== undefined && Number.isFinite(options.safeAreaTopOverride)
      ? Math.max(0, options.safeAreaTopOverride)
      : orientation === 'landscape'
        ? safeAreaLandscapeTop
        : safeAreaPortraitTop;
  const deviceSafeAreaTopPt = rawSafeTop;

  const measurement: IOSNavigationBarMeasurement =
    IOS_NAVIGATION_BAR_MEASUREMENTS[deviceId] ??
    IOS_NAVIGATION_BAR_MEASUREMENTS['iphone-17-pro']!;

  const shadowHeightPt = Number((1 / Math.max(1, scale)).toFixed(4));

  if (!headerShown) {
    return {
      deviceId,
      orientation,
      headerKind,
      headerShown: false,
      headerTransparent,
      largeTitle,
      presentation,
      deviceSafeAreaTopPt,
      headerSafeAreaTopPt: 0,
      barHeightPt: 0,
      totalHeightPt: 0,
      contentTopOffsetPt: 0,
      contentSafeAreaTopPt: isSheetModal ? 0 : deviceSafeAreaTopPt,
      shadowHeightPt: 0,
      titleCenterYPt: 0,
    };
  }

  const headerSafeAreaTopPt = isSheetModal ? 0 : deviceSafeAreaTopPt;

  let barHeightPt: number;
  if (isSheetModal) {
    barHeightPt =
      headerKind === 'elements-js'
        ? ELEMENTS_HEADER_MODAL_BAR_HEIGHT_PT
        : measurement.modalSheetBarHeightPt;
  } else if (headerKind === 'elements-js') {
    if (isPad) {
      barHeightPt = ELEMENTS_HEADER_PAD_BAR_HEIGHT_PT;
    } else if (orientation === 'landscape') {
      barHeightPt = ELEMENTS_HEADER_LANDSCAPE_BAR_HEIGHT_PT;
    } else {
      barHeightPt = ELEMENTS_HEADER_BAR_HEIGHT_PT;
    }
  } else {
    // Native iOS 27.2 UINavigationBar / RNSScreenStackHeaderConfig
    if (orientation === 'landscape') {
      barHeightPt =
        isPad && largeTitle
          ? measurement.largeTitleBarHeightPt
          : measurement.landscapeBarHeightPt;
    } else if (largeTitle) {
      barHeightPt = measurement.largeTitleBarHeightPt;
    } else {
      barHeightPt = measurement.barHeightPt;
    }
  }

  const totalHeightPt = headerSafeAreaTopPt + barHeightPt;
  const contentTopOffsetPt = headerTransparent ? 0 : totalHeightPt;
  // Never double-count deviceSafeAreaTopPt:
  // - Opaque header consumes safeArea.top -> contentSafeAreaTopPt = 0
  // - Modal sheet sits below status bar -> contentSafeAreaTopPt = 0
  // - Transparent header overlays y=0..totalHeightPt without pushing content -> content receives deviceSafeAreaTopPt once
  const contentSafeAreaTopPt = isSheetModal
    ? 0
    : headerTransparent
      ? deviceSafeAreaTopPt
      : 0;

  const titleCenterYPt =
    headerKind === 'elements-js'
      ? barHeightPt / 2
      : orientation === 'landscape' && !isPad
        ? barHeightPt / 2
        : measurement.titleCenterYPt;

  return {
    deviceId,
    orientation,
    headerKind,
    headerShown: true,
    headerTransparent,
    largeTitle,
    presentation,
    deviceSafeAreaTopPt,
    headerSafeAreaTopPt,
    barHeightPt,
    totalHeightPt,
    contentTopOffsetPt,
    contentSafeAreaTopPt,
    shadowHeightPt,
    titleCenterYPt,
  };
}
