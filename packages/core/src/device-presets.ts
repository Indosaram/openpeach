/**
 * OpenPeach Core — Calibrated Multi-Device Presets
 *
 * Pure TypeScript (zero Node/Bun-specific imports) so it runs identically in
 * Bun host rendering, CLI, and browser CanvasKit/Skia rendering.
 *
 * Value sources (every number below comes from one of these; nothing is estimated):
 * - iphone-17-pro size/scale/pixels/corner radius: Xcode CoreSimulator profile
 *   "iPhone 17 Pro.simdevicetype" capabilities.plist (main-screen-width/height 1206x2622, scale 3,
 *   displays[0].cornerRadiusUL/UR/LL/LR 62).
 * - iphone-17-pro portrait safe area 62/34/0/0, status bar 54: screens.guide dataset 1.0.0
 *   (https://screens.guide/devices/iphone-17-pro, UIWindow.safeAreaInsets + statusBarManager, iOS 27.0).
 * - iphone-17-pro landscape safe area 0/20/62/62: screens.guide iPhone 17 (same 402x874 Dynamic
 *   Island panel) landscape reading, iOS 27.0; iPhone 17 Pro itself has no landscape reading there.
 * - iphone-17-pro Dynamic Island (122x35 at 11pt) and home indicator (134x5 at 8pt): NOT verified.
 *   Apple publishes neither, the simulator profile has no sensor-housing geometry, and
 *   `simctl io screenshot` excludes the island (checked on iOS 27.2 24B8117); kept as calibrated.
 * - ipad-pro-11 (current M4/M5 panel) 834x1210 @2x, 1668x2420 px, corner radius 30: Xcode profiles
 *   "iPad Pro 11-inch (M4).simdevicetype" and "(M5)" capabilities.plist (identical values).
 * - ipad-pro-11 safe area 32/20/0/0 (portrait and landscape), status bar 32: screens.guide
 *   https://screens.guide/devices/ipad-pro-11-m5, iOS 27.0 / 27.2.
 * - iphone-se-3 (toolbar reference): Xcode profile "iPhone SE (3rd generation)" 750x1334 @2x, corner
 *   radius 0; screens.guide iphone-se-3 iOS 27.2: portrait 20/0/0/0, landscape 0/0/0/0, status bar 20.
 * - ipad-air-11 (toolbar reference): Xcode profile "iPad Air 11-inch (M3)" 1640x2360 @2x, corner
 *   radius 18; insets 32/20/0/0 in both orientations = every iPad screens.guide read on iPadOS 27
 *   (iPad (A16) shares the 820x1180 panel), status bar 32. iPad Air itself was not read there.
 * - pixel-9 density 420 dpi (2.625): LineageOS android_device_google_caimito tokay/BoardConfig.mk
 *   TARGET_SCREEN_DENSITY := 420; panel 1080x2424 px (Google Pixel 9 spec sheet). dp = px / 2.625.
 * - pixel-9 cutout circle r=42px centred at (539.5, 86.5)px and bounding rect 110x173px: tokay
 *   FrameworkResOverlayVendorTokay config_mainBuiltInDisplayCutout / ...RectApproximation.
 * - pixel-9 status bar / safe top = 173px: AOSP SystemBarUtils.getStatusBarHeight =
 *   max(cutout safe inset top 173px, status_bar_height_default 24dp = 63px).
 * - pixel-9 corner radius 132px: tokay overlay rounded_corner_radius.
 * - pixel-9 bottom inset 24dp (portrait and landscape): AOSP NavigationBarModeGesturalOverlay
 *   navigation_bar_height / navigation_bar_height_landscape.
 * - pixel-9 landscape: left = rotated cutout safe inset 173px; top = status_bar_height_default 24dp
 *   (SystemBarUtils.getStatusBarHeightForRotation with no top cutout). Derived from AOSP code, not
 *   read on a device.
 * - pixel-9 gesture handle 108x4dp, radius 2dp, 10dp from the bottom: AOSP SystemUI dimens
 *   navigation_home_handle_width / navigation_handle_radius / navigation_handle_bottom.
 * - brand / manufacturer / modelName follow the expo-device contract
 *   (https://docs.expo.dev/versions/latest/sdk/device/): iOS reports brand and manufacturer "Apple"
 *   and the marketing model name; Android reports android.os.Build BRAND "google", MANUFACTURER
 *   "Google" and MODEL "Pixel 9" for Pixel 9 (tokay). iPad Pro 11" uses the M5 model name, the same
 *   panel whose screens.guide reading supplies its safe area above.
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
  /** Consumer-visible brand (expo-device `Device.brand`, Android `Build.BRAND`). */
  brand: string;
  /** Hardware manufacturer (expo-device `Device.manufacturer`, Android `Build.MANUFACTURER`). */
  manufacturer: string;
  /** Human-friendly model name (expo-device `Device.modelName`, Android `Build.MODEL`). */
  modelName: string;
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
  /** Safe-area insets in the natural (portrait) orientation. */
  safeArea: SafeAreaInsets;
  /** Safe-area insets after rotating to landscape (ROTATION_90 / landscapeLeft). */
  safeAreaLandscape: SafeAreaInsets;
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

/** Pixel 9 (tokay) display density: 420 dpi / 160. */
const PIXEL_9_DENSITY = 420 / 160;
const PIXEL_9_WIDTH_PX = 1080;
const PIXEL_9_HEIGHT_PX = 2424;
/** Height of config_mainBuiltInDisplayCutoutRectApproximation (and so the status bar), px. */
const PIXEL_9_CUTOUT_BOUND_PX = 173;
/** config_mainBuiltInDisplayCutout: circle radius 42px centred at y = 86.5px. */
const PIXEL_9_CUTOUT_RADIUS_PX = 42;
const PIXEL_9_CUTOUT_CENTER_Y_PX = 86.5;
const PIXEL_9_CORNER_RADIUS_PX = 132;
/** AOSP status_bar_height_default / gestural navigation_bar_height. */
const ANDROID_STATUS_BAR_DEFAULT_DP = 24;
const ANDROID_GESTURE_NAV_HEIGHT_DP = 24;

const PIXEL_9_WIDTH_DP = PIXEL_9_WIDTH_PX / PIXEL_9_DENSITY;
const PIXEL_9_HEIGHT_DP = PIXEL_9_HEIGHT_PX / PIXEL_9_DENSITY;
const PIXEL_9_CUTOUT_BOUND_DP = PIXEL_9_CUTOUT_BOUND_PX / PIXEL_9_DENSITY;

export const DEVICE_PRESETS: Record<DevicePresetId, DevicePreset> = {
  'iphone-17-pro': {
    id: 'iphone-17-pro',
    name: 'iPhone 17 Pro',
    shortLabel: 'iPhone 17 Pro (402×874 @3x)',
    os: 'ios',
    osVersion: '27.2',
    formFactor: 'phone',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'iPhone 17 Pro',
    width: 402,
    height: 874,
    scale: 3,
    physicalWidth: 1206,
    physicalHeight: 2622,
    fps: 60,
    cornerRadius: 62,
    statusBarHeight: 54,
    homeIndicatorHeight: 34,
    safeArea: {
      top: 62,
      bottom: 34,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: 0,
      bottom: 20,
      left: 62,
      right: 62,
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
    shortLabel: 'iPad Pro 11" (834×1210 @2x)',
    os: 'ipados',
    osVersion: '27.2',
    formFactor: 'tablet',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'iPad Pro 11-inch (M5)',
    width: 834,
    height: 1210,
    scale: 2,
    physicalWidth: 1668,
    physicalHeight: 2420,
    fps: 60,
    cornerRadius: 30,
    statusBarHeight: 32,
    homeIndicatorHeight: 20,
    safeArea: {
      top: 32,
      bottom: 20,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: 32,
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
    shortLabel: 'Android Pixel 9 (1080×2424 px @2.625x)',
    os: 'android',
    osVersion: '15',
    formFactor: 'phone',
    brand: 'google',
    manufacturer: 'Google',
    modelName: 'Pixel 9',
    width: PIXEL_9_WIDTH_DP,
    height: PIXEL_9_HEIGHT_DP,
    scale: PIXEL_9_DENSITY,
    physicalWidth: PIXEL_9_WIDTH_PX,
    physicalHeight: PIXEL_9_HEIGHT_PX,
    fps: 60,
    cornerRadius: PIXEL_9_CORNER_RADIUS_PX / PIXEL_9_DENSITY,
    statusBarHeight: PIXEL_9_CUTOUT_BOUND_DP,
    homeIndicatorHeight: ANDROID_GESTURE_NAV_HEIGHT_DP,
    safeArea: {
      top: PIXEL_9_CUTOUT_BOUND_DP,
      bottom: ANDROID_GESTURE_NAV_HEIGHT_DP,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: ANDROID_STATUS_BAR_DEFAULT_DP,
      bottom: ANDROID_GESTURE_NAV_HEIGHT_DP,
      left: PIXEL_9_CUTOUT_BOUND_DP,
      right: 0,
    },
    cutout: {
      kind: 'punch-hole',
      width: (2 * PIXEL_9_CUTOUT_RADIUS_PX) / PIXEL_9_DENSITY,
      height: (2 * PIXEL_9_CUTOUT_RADIUS_PX) / PIXEL_9_DENSITY,
      top: (PIXEL_9_CUTOUT_CENTER_Y_PX - PIXEL_9_CUTOUT_RADIUS_PX) / PIXEL_9_DENSITY,
      borderRadius: PIXEL_9_CUTOUT_RADIUS_PX / PIXEL_9_DENSITY,
    },
    homeIndicator: {
      kind: 'android-gesture-bar',
      width: 108,
      height: 4,
      bottom: 10,
      borderRadius: 2,
    },
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: PIXEL_9_WIDTH_DP,
    },
  },
};

/** Metrics of a device that is offered in the web toolbar but has no runtime preset of its own. */
export type ReferenceDeviceId = 'iphone-se-3' | 'ipad-air-11';
export type ReferenceDeviceMetrics = Pick<
  DevicePreset,
  | 'name'
  | 'width'
  | 'height'
  | 'scale'
  | 'physicalWidth'
  | 'physicalHeight'
  | 'cornerRadius'
  | 'statusBarHeight'
  | 'homeIndicatorHeight'
  | 'safeArea'
  | 'safeAreaLandscape'
>;

export const REFERENCE_DEVICE_METRICS: Record<ReferenceDeviceId, ReferenceDeviceMetrics> = {
  'iphone-se-3': {
    name: 'iPhone SE (3rd generation)',
    width: 375,
    height: 667,
    scale: 2,
    physicalWidth: 750,
    physicalHeight: 1334,
    cornerRadius: 0,
    statusBarHeight: 20,
    homeIndicatorHeight: 0,
    safeArea: { top: 20, bottom: 0, left: 0, right: 0 },
    safeAreaLandscape: { top: 0, bottom: 0, left: 0, right: 0 },
  },
  'ipad-air-11': {
    name: 'iPad Air 11"',
    width: 820,
    height: 1180,
    scale: 2,
    physicalWidth: 1640,
    physicalHeight: 2360,
    cornerRadius: 18,
    statusBarHeight: 32,
    homeIndicatorHeight: 20,
    safeArea: { top: 32, bottom: 20, left: 0, right: 0 },
    safeAreaLandscape: { top: 32, bottom: 20, left: 0, right: 0 },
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
