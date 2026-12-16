/**
 * OpenPeach Core — Calibrated Multi-Device Presets
 *
 * Pure TypeScript (zero Node/Bun-specific imports) so it runs identically in
 * Bun host rendering, CLI, and browser CanvasKit/Skia rendering.
 */

export type DevicePresetId = 'iphone-17-pro' | 'ipad-pro-11' | 'pixel-9';
export type DeviceOS = 'ios' | 'ipados' | 'android';
export type DeviceFormFactor = 'phone' | 'tablet';

export interface SafeAreaInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface DeviceCutoutSpec {
  kind: 'dynamic-island' | 'punch-hole' | 'none';
  width: number;
  height: number;
  top: number;
  borderRadius: number;
}

export interface DeviceHomeIndicatorSpec {
  kind: 'ios-home-indicator' | 'android-gesture-bar';
  width: number;
  height: number;
  bottom: number;
  borderRadius: number;
}

export interface DeviceSplitViewSpec {
  supported: boolean;
  defaultMode: 'single' | 'split';
  sidebarWidth: number;
  detailWidth: number;
}

export interface DevicePreset {
  id: DevicePresetId;
  name: string;
  shortLabel: string;
  os: DeviceOS;
  osVersion: string;
  formFactor: DeviceFormFactor;
  /** Logical viewport width in points / dp */
  width: number;
  /** Logical viewport height in points / dp */
  height: number;
  /** Device pixel ratio (@3x, @2x, @2.625x) */
  scale: number;
  /** Physical framebuffer width in pixels */
  physicalWidth: number;
  /** Physical framebuffer height in pixels */
  physicalHeight: number;
  fps: number;
  cornerRadius: number;
  statusBarHeight: number;
  homeIndicatorHeight: number;
  safeArea: SafeAreaInsets;
  cutout: DeviceCutoutSpec;
  homeIndicator: DeviceHomeIndicatorSpec;
  splitView: DeviceSplitViewSpec;
}

export const DEFAULT_DEVICE_PRESET_ID: DevicePresetId = 'iphone-17-pro';

export const VALID_DEVICE_PRESET_IDS: readonly DevicePresetId[] = [
  'iphone-17-pro',
  'ipad-pro-11',
  'pixel-9',
] as const;

export const DEVICE_PRESETS: Record<DevicePresetId, DevicePreset> = {
  'iphone-17-pro': {
    id: 'iphone-17-pro',
    name: 'iPhone 17 Pro',
    shortLabel: 'iPhone 17 Pro (402×874 @3x)',
    os: 'ios',
    osVersion: '27.2',
    formFactor: 'phone',
    width: 402,
    height: 874,
    scale: 3,
    physicalWidth: 1206,
    physicalHeight: 2622,
    fps: 60,
    cornerRadius: 55,
    statusBarHeight: 54,
    homeIndicatorHeight: 34,
    safeArea: {
      top: 59,
      bottom: 34,
      left: 0,
      right: 0,
    },
    cutout: {
      kind: 'dynamic-island',
      width: 122,
      height: 35,
      top: 11,
      borderRadius: 17.5,
    },
    homeIndicator: {
      kind: 'ios-home-indicator',
      width: 134,
      height: 5,
      bottom: 8,
      borderRadius: 2.5,
    },
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: 402,
    },
  },
  'ipad-pro-11': {
    id: 'ipad-pro-11',
    name: 'iPad Pro 11"',
    shortLabel: 'iPad Pro 11" (834×1194 @2x)',
    os: 'ipados',
    osVersion: '27.2',
    formFactor: 'tablet',
    width: 834,
    height: 1194,
    scale: 2,
    physicalWidth: 1668,
    physicalHeight: 2388,
    fps: 60,
    cornerRadius: 18,
    statusBarHeight: 24,
    homeIndicatorHeight: 20,
    safeArea: {
      top: 24,
      bottom: 20,
      left: 0,
      right: 0,
    },
    cutout: {
      kind: 'none',
      width: 0,
      height: 0,
      top: 0,
      borderRadius: 0,
    },
    homeIndicator: {
      kind: 'ios-home-indicator',
      width: 280,
      height: 5,
      bottom: 8,
      borderRadius: 2.5,
    },
    splitView: {
      supported: true,
      defaultMode: 'split',
      sidebarWidth: 320,
      detailWidth: 514,
    },
  },
  'pixel-9': {
    id: 'pixel-9',
    name: 'Android Pixel 9',
    shortLabel: 'Android Pixel 9 (412×915 @2.625x)',
    os: 'android',
    osVersion: '15',
    formFactor: 'phone',
    width: 412,
    height: 915,
    scale: 2.625,
    physicalWidth: Math.round(412 * 2.625),
    physicalHeight: Math.round(915 * 2.625),
    fps: 60,
    cornerRadius: 42,
    statusBarHeight: 44,
    homeIndicatorHeight: 24,
    safeArea: {
      top: 44,
      bottom: 24,
      left: 0,
      right: 0,
    },
    cutout: {
      kind: 'punch-hole',
      width: 20,
      height: 20,
      top: 12,
      borderRadius: 10,
    },
    homeIndicator: {
      kind: 'android-gesture-bar',
      width: 108,
      height: 4,
      bottom: 9,
      borderRadius: 2,
    },
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: 412,
    },
  },
};

export class UnknownDevicePresetError extends Error {
  readonly requestedId: string;
  readonly validPresetIds: readonly DevicePresetId[];

  constructor(requestedId: string) {
    super(
      `Unknown device preset "${requestedId}". Valid presets: ${VALID_DEVICE_PRESET_IDS.join(', ')}`
    );
    this.name = 'UnknownDevicePresetError';
    this.requestedId = requestedId;
    this.validPresetIds = VALID_DEVICE_PRESET_IDS;
  }
}

export function isDevicePresetId(id: string | null | undefined): id is DevicePresetId {
  return typeof id === 'string' && (VALID_DEVICE_PRESET_IDS as readonly string[]).includes(id);
}

/**
 * Resolves a device preset by ID.
 * - Omitting `id` (undefined) returns the default preset (`iphone-17-pro`).
 * - Any unknown or empty device ID throws `UnknownDevicePresetError` listing all valid preset IDs.
 */
export function resolveDevicePreset(id?: string | DevicePreset): DevicePreset {
  if (id === undefined) {
    return DEVICE_PRESETS[DEFAULT_DEVICE_PRESET_ID];
  }
  if (typeof id === 'object' && id !== null && isDevicePresetId(id.id)) {
    return DEVICE_PRESETS[id.id];
  }
  const normalized = typeof id === 'string' ? id.trim() : String(id);
  if (isDevicePresetId(normalized)) {
    return DEVICE_PRESETS[normalized];
  }
  throw new UnknownDevicePresetError(normalized);
}

export function listDevicePresets(): DevicePreset[] {
  return VALID_DEVICE_PRESET_IDS.map((id) => DEVICE_PRESETS[id]);
}
