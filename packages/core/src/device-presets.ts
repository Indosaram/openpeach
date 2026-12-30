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
 * - iphone-17-pro Dynamic Island rect 415,42 375x110 px = 138.333,14 125x36.667 pt: UIScreen
 *   `_exclusionArea` (UISDisplaySingleRectShape) read in the iOS 27.2 (24B8117) simulator, matching
 *   `_peripheryInsets.top` 50.667. The island SpringBoard draws is SpringBoardUIServices
 *   `SBUISystemApertureLayoutMetrics._inertSize` 125.333x36.667pt = 376x110px (equal to
 *   `minimumCompactSize` and `sensorRegionSize`), one pixel wider than the exclusion rect; at the
 *   exclusion rect's left edge (415px) that box is exactly centred on the 1206px panel. The cutout
 *   uses the drawn size and the exclusion rect's origin. The simdevicetype has no island geometry (sensor_bar_class_04.pdf
 *   is an empty 393x47 page; the framebuffer mask holds only the 62pt corners), and simctl
 *   screenshots/recordings exclude the island and the home indicator.
 * - Dynamic Island corner radius 18.333pt = 55px, continuous corner curve: SpringBoardUIServices
 *   `+[SBUISystemApertureLayoutMetrics sharedInstanceForEmbeddedDisplay]`
 *   `.minimumContinuousCornerRadius` in the same simulator (= half the 36.667pt island height; the same
 *   object reports `minimumCompactSize`/`sensorRegionSize` 125.333x36.667 and `maximumContinuousCornerRadius`
 *   48). The curve is not a plain capsule: a CALayer of the island's 376x110px box with cornerRadius 55
 *   rasterised via renderInContext differs from the circular-curve layer in 580 px (top flat run 258 vs
 *   278 px).
 * - Home indicator geometry: MaterialKit MTLumaDodgePillSettings defaults + MTLumaDodgePillView
 *   suggestedSizeForContentWidth:screen:settings: / suggestedEdgeSpacingForScreen: (what
 *   SpringBoard's home grabber uses), iOS 27.2 simulator: iPhone 17 Pro 144x5pt, 8pt from the
 *   bottom; iPad Pro 11" (M5) 273x5.5pt, 7.5pt from the bottom; CALayer cornerRadius 4 (continuous,
 *   masksToBounds), which Core Animation clamps to height / 2. A real MTLumaDodgePillView rendered
 *   in a plain app and screenshotted at device scale gave the same boxes: 387,2583 432x15 px @3x
 *   and 561,2394 546x11 px @2x.
 * - Home indicator colour: centre pixel of that rendered pill, sRGB. Style 3 (black, used on bright
 *   content) on white: 102 (iPhone) / 100 (iPad). Style 4 (white, used on dark content) on black:
 *   153 / 155. Stored as black / white overlays whose opacity reproduces those values.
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
 * - iphone-12-pro size/scale/pixels/fps/safe area/status bar: measured directly on a real iPhone 12
 *   Pro (iPhone13,3, iOS 26.6 build 23G71) by a probe app (.omo/evidence/device-iphone12pro/measured.txt):
 *   bounds 390x844 pt, scale 3, native 1170x2532 px, 60 fps, portrait safe area 47/34/0/0, status bar 47,
 *   landscapeRight safe area 0/20/47/47, landscape status bar 0.
 * - iphone-12-pro corner radius 47pt: not visible in .omo/evidence/device-iphone12pro/*.png (real iOS
 *   screenshots capture the unmasked rectangular framebuffer); cited from Xcode CoreSimulator profile
 *   "iPhone 12 Pro.simdevicetype" capabilities.plist (DeviceCornerRadius 47,
 *   displays[0].cornerRadiusUL/UR/LL/LR 47).
 * - iphone-12-pro notch: not drawn in .omo/evidence/device-iphone12pro/*.png (status bar glyphs leave
 *   a 688 px gap x=219..907); cited from Xcode CoreSimulator profile "iPhone 12 Pro.simdevicetype"
 *   framebuffer mask C97EA923-E28B-451F-9811-98D8F88F27C2.pdf (MediaBox [0 0 1170 2532]): inner walls
 *   x=269.5457..900.4443 px (width 630.8986 px = 210.30 pt), top 0 to y=95.997 px (32.00 pt), bottom
 *   corner curve dy=40.867 px (13.62 pt).
 * - iphone-12-pro home indicator: not measured by the probe and not visible in
 *   .omo/evidence/device-iphone12pro/*.png (bottom 72 px rows are solid background RGB 10..15); reuses
 *   the measured iPhone MTLumaDodgePillSettings+MTLumaDodgePillView geometry and sRGB tints from
 *   IOS_CHROME_MEASUREMENTS['iphone-17-pro'] rather than inventing an unmeasured 390pt width.
 * - galaxy-note20 (SM-N981N, Android 13) size/density/scale/insets/cutout/corners: measured directly
 *   on a real Samsung Galaxy Note20 5G (SM-N981N, Android 13) in .omo/evidence/device-note20/
 *   (config.txt + insets.txt + portrait1.png): physical 1080x2400 px, density 450 dpi (scale 2.8125,
 *   logical 384x853.333... dp), portrait status bar 92 px (ITYPE_STATUS_BAR [0,0][1080,92]), portrait
 *   3-button navigation bar 135 px = 48 dp (ITYPE_NAVIGATION_BAR [0,2265][1080,2400],
 *   R.dimen.navigation_bar_height=135, no gesture pill), mAppBounds Rect(0, 92 - 1080, 2265),
 *   initCutout boundingRect Rect(503, 0 - 577, 92), mRoundedCorners radius 25 px on all four corners.
 *   Landscape insets were not captured in insets.txt (ROTATION_0 only) and are derived from
 *   mStatusBarHeightForRotation=[92, 68, 92, 68], rotated initCutout.insets.top=92, and
 *   mNavigationBarCanMove=true with navigation_bar_height=135. Panel refresh rate 60 fps is unmeasured
 *   in .omo/evidence/device-note20/ and cited from the Samsung Galaxy Note20 5G (SM-N981N) 60 Hz
 *   Super AMOLED Plus hardware specification.
 * - brand / manufacturer / modelName follow the expo-device contract
 *   (https://docs.expo.dev/versions/latest/sdk/device/): iOS reports brand and manufacturer "Apple"
 *   and the marketing model name; Android reports android.os.Build BRAND "google", MANUFACTURER
 *   "Google" and MODEL "Pixel 9" for Pixel 9 (tokay). iPad Pro 11" uses the M5 model name, the same
 *   panel whose screens.guide reading supplies its safe area above.
 */

export type DevicePresetId =
  | 'iphone-17-pro'
  | 'iphone-12-pro'
  | 'ipad-pro-11'
  | 'pixel-9'
  | 'galaxy-note20'
  | 'macos-desktop'
  | 'windows-desktop'
  | 'iphone-se'
  | 'iphone-14'
  | 'iphone-15'
  | 'iphone-15-plus'
  | 'iphone-15-pro'
  | 'iphone-15-pro-max'
  | 'iphone-16'
  | 'iphone-16-plus'
  | 'iphone-16-pro'
  | 'iphone-16-pro-max'
  | 'iphone-17'
  | 'iphone-17-air'
  | 'iphone-17-pro-max'
  | 'iphone-duo'
  | 'ipad-mini'
  | 'ipad-pro-13'
  | 'dynamic'
  | 'pixel-8'
  | 'pixel-8-three-button'
  | 'pixel-9-pro-xl'
  | 'pixel-10'
  | 'galaxy-s24'
  | 'galaxy-s24-ultra'
  | 'galaxy-s26-ultra';
export type DeviceOS = 'ios' | 'ipados' | 'android' | 'macos' | 'windows';
export type DeviceFormFactor = 'phone' | 'tablet' | 'desktop';
export type FoldablePosture = 'closed' | 'book' | 'open' | 'laptop' | 'tent';

export const VALID_FOLDABLE_POSTURES: readonly FoldablePosture[] = [
  'closed',
  'book',
  'open',
  'laptop',
  'tent',
] as const;

export interface DeviceFoldableSpec {
  supported: boolean;
  defaultPosture: FoldablePosture;
  supportedPostures: readonly FoldablePosture[];
  closedWidth: number;
  closedHeight: number;
  openWidth: number;
  openHeight: number;
  hingeAxis: 'vertical' | 'horizontal';
  hingeWidth: number;
}

export interface FoldPaneBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FoldBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  orientation: 'vertical' | 'horizontal';
  separating: boolean;
  hingeAngleDeg: number;
  panes: readonly [FoldPaneBounds, FoldPaneBounds];
}

export interface DeviceResolutionOptions {
  orientation?: 'portrait' | 'landscape';
  landscapeSide?: 'left' | 'right';
  posture?: FoldablePosture;
  dynamicWidth?: number;
  dynamicHeight?: number;
  osVersionOverride?: string;
}

export interface ResolvedDevicePreset extends DevicePreset {
  orientation: 'portrait' | 'landscape';
  landscapeSide: 'left' | 'right';
  posture: FoldablePosture | null;
  foldBounds: FoldBounds | null;
  isDynamic: boolean;
}

export interface SafeAreaInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface DeviceCutoutSpec {
  kind: 'dynamic-island' | 'notch' | 'punch-hole' | 'none';
  /** Offset from the left screen edge, points / dp (the island is not exactly centred). */
  left: number;
  width: number;
  height: number;
  top: number;
  borderRadius: number;
}

interface HomeIndicatorGeometry {
  width: number;
  height: number;
  bottom: number;
  borderRadius: number;
}

/** A solid overlay colour (`#RRGGBB`) drawn at `opacity`. */
export interface HomeIndicatorTint {
  color: string;
  opacity: number;
}

export interface IOSHomeIndicatorSpec extends HomeIndicatorGeometry {
  kind: 'ios-home-indicator';
  /** Tint over light content (dark status-bar glyphs). */
  onLightContent: HomeIndicatorTint;
  /** Tint over dark content (light status-bar glyphs). */
  onDarkContent: HomeIndicatorTint;
}

export interface AndroidGestureBarSpec extends HomeIndicatorGeometry {
  kind: 'android-gesture-bar';
  /** Handle colour over light content (SystemUI `navigation_bar_home_handle_dark_color`). */
  onLightContent: HomeIndicatorTint;
  /** Handle colour over dark content (SystemUI `navigation_bar_home_handle_light_color`). */
  onDarkContent: HomeIndicatorTint;
}

export interface NoHomeIndicatorSpec {
  kind: 'none';
  width: 0;
  height: 0;
  bottom: 0;
  borderRadius: 0;
}

export type DeviceHomeIndicatorSpec =
  | IOSHomeIndicatorSpec
  | AndroidGestureBarSpec
  | NoHomeIndicatorSpec;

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
  foldable?: DeviceFoldableSpec;
  resizable?: boolean;
  navigationMode?: 'gesture' | 'three-button' | 'home-button' | 'none';
}

export const DEFAULT_DEVICE_PRESET_ID: DevicePresetId = 'iphone-17-pro';

export const VALID_DEVICE_PRESET_IDS: readonly DevicePresetId[] = [
  'iphone-17-pro',
  'iphone-12-pro',
  'ipad-pro-11',
  'pixel-9',
  'galaxy-note20',
  'macos-desktop',
  'windows-desktop',
  'iphone-se',
  'iphone-14',
  'iphone-15',
  'iphone-15-plus',
  'iphone-15-pro',
  'iphone-15-pro-max',
  'iphone-16',
  'iphone-16-plus',
  'iphone-16-pro',
  'iphone-16-pro-max',
  'iphone-17',
  'iphone-17-air',
  'iphone-17-pro-max',
  'iphone-duo',
  'ipad-mini',
  'ipad-pro-13',
  'dynamic',
  'pixel-8',
  'pixel-8-three-button',
  'pixel-9-pro-xl',
  'pixel-10',
  'galaxy-s24',
  'galaxy-s24-ultra',
  'galaxy-s26-ultra',
] as const;

/** Pixel 9 (tokay) display density: 420 dpi / 160. */
const PIXEL_9_DENSITY = 420 / 160;
/** AOSP SystemUI dimens.xml `navigation_handle_radius`. */
const PIXEL_9_NAV_HANDLE_RADIUS_DP = 2;
const PIXEL_9_WIDTH_PX = 1080;
const PIXEL_9_HEIGHT_PX = 2424;
/** Height of config_mainBuiltInDisplayCutoutRectApproximation (and so the status bar), px. */
const PIXEL_9_CUTOUT_BOUND_PX = 173;
/** config_mainBuiltInDisplayCutout: circle radius 42px centred at (539.5, 86.5)px. */
const PIXEL_9_CUTOUT_RADIUS_PX = 42;
const PIXEL_9_CUTOUT_CENTER_X_PX = 539.5;
const PIXEL_9_CUTOUT_CENTER_Y_PX = 86.5;
const PIXEL_9_CORNER_RADIUS_PX = 132;
/** AOSP status_bar_height_default / gestural navigation_bar_height. */
const ANDROID_STATUS_BAR_DEFAULT_DP = 24;
const ANDROID_GESTURE_NAV_HEIGHT_DP = 24;

interface PixelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Raw iOS chrome readings from the iOS 27.2 simulator; the presets below are derived from these. */
export interface IOSChromeMeasurement {
  scale: number;
  dynamicIsland: {
    source: 'UIScreen._exclusionArea';
    rectPx: PixelRect;
    /** Size of the island SpringBoard draws in its inert state, points. */
    drawnSizeSource: 'SBUISystemApertureLayoutMetrics._inertSize';
    drawnSizePt: { width: number; height: number };
    cornerRadiusSource: 'SBUISystemApertureLayoutMetrics.minimumContinuousCornerRadius';
    cornerRadiusPx: number;
    cornerCurve: 'continuous';
  } | null;
  homeIndicator: {
    source: 'MTLumaDodgePillSettings+MTLumaDodgePillView';
    widthPt: number;
    heightPt: number;
    bottomPt: number;
    layerCornerRadiusPt: number;
    /** Bounding box of a real MTLumaDodgePillView rendered in a plain app, device pixels. */
    renderedRectPx: PixelRect;
    /** sRGB centre-pixel grey: style 3 (black) on white, style 4 (white) on black. */
    grayOnWhite: number;
    grayOnBlack: number;
  };
}

export const IOS_CHROME_MEASUREMENT_RUNTIME = {
  runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2',
  build: '24B8117',
  measuredOn: '2026-12-17',
} as const;

export const IOS_CHROME_MEASUREMENTS: Record<'iphone-17-pro' | 'ipad-pro-11', IOSChromeMeasurement> = {
  'iphone-17-pro': {
    scale: 3,
    dynamicIsland: {
      source: 'UIScreen._exclusionArea',
      rectPx: { left: 415, top: 42, width: 375, height: 110 },
      drawnSizeSource: 'SBUISystemApertureLayoutMetrics._inertSize',
      drawnSizePt: { width: 376 / 3, height: 110 / 3 },
      cornerRadiusSource: 'SBUISystemApertureLayoutMetrics.minimumContinuousCornerRadius',
      cornerRadiusPx: 55,
      cornerCurve: 'continuous',
    },
    homeIndicator: {
      source: 'MTLumaDodgePillSettings+MTLumaDodgePillView',
      widthPt: 144,
      heightPt: 5,
      bottomPt: 8,
      layerCornerRadiusPt: 4,
      renderedRectPx: { left: 387, top: 2583, width: 432, height: 15 },
      grayOnWhite: 102,
      grayOnBlack: 153,
    },
  },
  'ipad-pro-11': {
    scale: 2,
    dynamicIsland: null,
    homeIndicator: {
      source: 'MTLumaDodgePillSettings+MTLumaDodgePillView',
      widthPt: 273,
      heightPt: 5.5,
      bottomPt: 7.5,
      layerCornerRadiusPt: 4,
      renderedRectPx: { left: 561, top: 2394, width: 546, height: 11 },
      grayOnWhite: 100,
      grayOnBlack: 155,
    },
  },
};

/**
 * Real-device probe readings for iPhone 12 Pro (`iPhone13,3`, iOS 26.6 build 23G71), recorded in
 * `.omo/evidence/device-iphone12pro/measured.txt`, paired with cited Xcode CoreSimulator profile
 * geometry (`iPhone 12 Pro.simdevicetype`) for corner radius and notch (not measured by the probe
 * and not drawn in real iOS screenshots).
 */
export const IPHONE_12_PRO_DEVICE_MEASUREMENT = {
  source: 'real-device probe (.omo/evidence/device-iphone12pro/measured.txt)',
  modelIdentifier: 'iPhone13,3',
  osVersion: '26.6',
  build: '23G71',
  boundsPt: { width: 390, height: 844 },
  nativePx: { width: 1170, height: 2532 },
  scale: 3,
  fps: 60,
  statusBarHeightPt: 47,
  portraitSafeArea: { top: 47, bottom: 34, left: 0, right: 0 },
  landscapeSafeArea: { top: 0, bottom: 20, left: 47, right: 47 },
  cornerRadius: {
    source: 'Xcode CoreSimulator iPhone 12 Pro.simdevicetype capabilities.plist',
    radiusPt: 47,
  },
  notch: {
    source:
      'Xcode CoreSimulator iPhone 12 Pro.simdevicetype C97EA923-E28B-451F-9811-98D8F88F27C2.pdf',
    rectPx: { left: 269.5457, top: 0, width: 630.8986, height: 95.997 },
    bottomCornerRadiusPx: 40.867,
  },
  homeIndicatorSource:
    "Reuses measured IOS_CHROME_MEASUREMENTS['iphone-17-pro'].homeIndicator (not measured by probe and not visible in .omo/evidence/device-iphone12pro/*.png)",
} as const;

/**
 * Real-device readings for Samsung Galaxy Note20 5G (`SM-N981N`, Android 13), recorded in
 * `.omo/evidence/device-note20/{config.txt,insets.txt,portrait1.png}`.
 */
export const GALAXY_NOTE20_DEVICE_MEASUREMENT = {
  source: 'real-device capture (.omo/evidence/device-note20/{config.txt,insets.txt,portrait1.png})',
  modelName: 'SM-N981N',
  brand: 'samsung',
  manufacturer: 'samsung',
  osVersion: '13',
  densityDpi: 450,
  scale: 450 / 160,
  nativePx: { width: 1080, height: 2400 },
  appBoundsPx: { left: 0, top: 92, right: 1080, bottom: 2265 },
  statusBarHeightPx: 92,
  statusBarHeightLandscapePx: 68,
  navigationBarHeightPx: 135,
  navigationBarMode: '3-button',
  roundedCornerRadiusPx: 25,
  cutoutBoundingRectPx: { left: 503, top: 0, width: 74, height: 92 },
  fps: 60,
  fpsSource:
    'unmeasured in .omo/evidence/device-note20/; cited from Samsung Galaxy Note20 5G (SM-N981N) 60 Hz Super AMOLED Plus specification',
  landscapeSafeAreaSource:
    'unmeasured in landscape in .omo/evidence/device-note20/insets.txt (ROTATION_0 only); derived from mStatusBarHeightForRotation=[92,68,92,68], rotated initCutout.insets.top=92, and mNavigationBarCanMove=true with navigation_bar_height=135',
} as const;

/** sRGB colour, 0-255 per channel. */
export type Rgb255 = readonly [number, number, number];

/**
 * iOS 26+ floating `UITabBar` (`_UITabBarVisualProvider_Floating`), as UIKit lays it out for
 * react-native-screens' `RNSTabBarController` (expo-router `NativeTabs`). Frames come from an
 * in-process probe (packages/react-native/native/uikit-view-probe.m) of the real StickerSmash
 * Release build; colours are pixels of that app's real screenshot
 * (benchmarks/baselines/expo-stickersmash/provenance.json). Item geometry is recorded per
 * measured item count only.
 */
export interface IOSFloatingTabBarMeasurement {
  source: 'UITabBar+_UITabBarItemPlatterView+_UITabButton probe';
  /** UITabBar frame height at the bottom of the window; also the tab content's safeAreaInsets.bottom. */
  barHeightPt: number;
  /** The platter (glass capsule) is centred horizontally; distance from its bottom edge to the window bottom. */
  platterBottomGapPt: number;
  platterHeightPt: number;
  /** Inset of the item buttons from the platter edges. */
  buttonInsetPt: number;
  buttonWidthPt: number;
  buttonHeightPt: number;
  /** Measured platter width per item count (buttons overlap; the pitch follows from it). */
  platterWidthPtByItemCount: Readonly<Record<number, number>>;
  /** Centre of the icon image view below the button's top edge. */
  iconCenterYPt: number;
  /** Label frame top below the button's top edge, and its font. */
  labelTopPt: number;
  labelFontSizePt: number;
  /** `.SFUI-Medium` (UIFontWeightTrait 0.23) unselected, `.SFUI-Semibold` (0.30) selected. */
  labelFontWeightNormal: 500;
  labelFontWeightSelected: 600;
  /** Unselected icon tint / label colour in the light appearance. */
  normalItemColor: Rgb255;
  /**
   * Liquid-glass composite colours read from the screenshot over `backdrop` (the material samples
   * what lies beneath it, so they hold for that backdrop).
   */
  glass: { backdrop: Rgb255; platter: Rgb255; selectionLens: Rgb255 };
  /**
   * Selected icon and label colour as composited under the selection lens, per app tintColor
   * (lowercase #rrggbb), read from the same screenshot over `glass.backdrop`.
   */
  selectedItemColorByTint: Readonly<Record<string, Rgb255>>;
}

export const IOS_FLOATING_TAB_BAR_MEASUREMENTS: Partial<Record<DevicePresetId, IOSFloatingTabBarMeasurement>> = {
  'iphone-17-pro': {
    source: 'UITabBar+_UITabBarItemPlatterView+_UITabButton probe',
    barHeightPt: 83,
    platterBottomGapPt: 21,
    platterHeightPt: 62,
    buttonInsetPt: 4,
    buttonWidthPt: 94,
    buttonHeightPt: 54,
    platterWidthPtByItemCount: { 2: 188 },
    iconCenterYPt: 20,
    labelTopPt: 35,
    labelFontSizePt: 10,
    labelFontWeightNormal: 500,
    labelFontWeightSelected: 600,
    normalItemColor: [0, 0, 0],
    glass: { backdrop: [0x25, 0x29, 0x2e], platter: [149, 153, 158], selectionLens: [116, 121, 126] },
    // StickerSmash (tintColor "#ffd33d"): median of the Home icon and label pixels.
    selectedItemColorByTint: { '#ffd33d': [194, 154, 18] },
  },
};

/**
 * `UISwitch` on iOS 27.2 (light appearance), from packages/react-native/native/uiswitch-probe.swift
 * run in the simulator: it keeps its own size at the origin of the frame it is given (React Native's
 * Switch gives it Yoga's 51 x 31), draws a capsule track and a liquid-glass thumb, and
 * `tintColor` does not colour the off track. The rn-query-boilerplate capture confirms the on-state
 * geometry (track 63 x 28 at the switch origin, thumb 37 x 24 inset 2) and colours.
 */
export interface IOSSwitchMeasurement {
  source: string;
  widthPt: number;
  heightPt: number;
  trackCornerRadiusPt: number;
  thumbWidthPt: number;
  thumbHeightPt: number;
  thumbInsetPt: number;
  /** Track under the tint layer (`tertiaryLabelColor`), visible when off. */
  baseTrackColor: Rgb255;
  baseTrackAlpha: number;
  /** `onTintColor` default (systemGreen) and thumb default (`_controlForegroundColor`). */
  defaultOnTintColor: Rgb255;
  defaultThumbColor: Rgb255;
}

export const IOS_SWITCH_MEASUREMENT: IOSSwitchMeasurement = {
  source: 'UISwitch probe (packages/react-native/native/uiswitch-probe.swift), iOS 27.2 simulator',
  widthPt: 63,
  heightPt: 28,
  trackCornerRadiusPt: 14,
  thumbWidthPt: 37,
  thumbHeightPt: 24,
  thumbInsetPt: 2,
  baseTrackColor: [60, 60, 67],
  baseTrackAlpha: 0.298,
  defaultOnTintColor: [52, 199, 89],
  defaultThumbColor: [255, 255, 255],
};

/**
 * Default-appearance `UINavigationBar` that react-native-screens' native stack shows on iOS 27.2,
 * from the in-process probe (packages/react-native/native/uikit-view-probe.m) of the real
 * expo-tab-router Release build (benchmarks/baselines/expo-tab-router/provenance.json).
 */
export interface IOSNavigationBarMeasurement {
  source: 'UINavigationBar+_UIBarBackground+UILabel probe';
  /** Bar height below the top safe-area inset in portrait compact mode; the screen's content starts at its bottom edge. */
  barHeightPt: number;
  /** Bar height below the top safe-area inset in landscape compact mode (32pt on iPhone, 50pt on iPad). */
  landscapeBarHeightPt: number;
  /** Total bar height below the top safe-area inset when prefersLargeTitles is active (96pt). */
  largeTitleBarHeightPt: number;
  /** Extra height added for large title below the compact bar row (largeTitleBarHeightPt - barHeightPt). */
  largeTitleExtraHeightPt: number;
  /** Bar height for modal sheet presentations (formSheet / pageSheet), where top safe area is 0. */
  modalSheetBarHeightPt: number;
  /** `_UIBarBackground` fill (covers the status bar area too). */
  backgroundColor: Rgb255;
  /** `_UIBarBackgroundShadowView`: a line just below the bar, over the content. */
  shadowHeightPt: number;
  shadowColorRgba: readonly [number, number, number, number];
  /** Title label (`.SFUI-Semibold`, UIFontWeightTrait 0.30) centred horizontally. */
  titleFontSizePt: number;
  titleFontWeight: 600;
  titleColor: Rgb255;
  /** Title label vertical centre below the bar's top edge. */
  titleCenterYPt: number;
}

export const IOS_NAVIGATION_BAR_MEASUREMENTS: Partial<
  Record<DevicePresetId | ReferenceDeviceId, IOSNavigationBarMeasurement>
> = {
  'iphone-17-pro': {
    source: 'UINavigationBar+_UIBarBackground+UILabel probe',
    barHeightPt: 54,
    landscapeBarHeightPt: 32,
    largeTitleBarHeightPt: 96,
    largeTitleExtraHeightPt: 42,
    modalSheetBarHeightPt: 56,
    backgroundColor: [255, 255, 255],
    shadowHeightPt: 0.3333,
    shadowColorRgba: [0, 0, 0, 0.3],
    titleFontSizePt: 17,
    titleFontWeight: 600,
    titleColor: [28, 28, 30],
    titleCenterYPt: 22,
  },
  'iphone-se-3': {
    source: 'UINavigationBar+_UIBarBackground+UILabel probe',
    barHeightPt: 44,
    landscapeBarHeightPt: 32,
    largeTitleBarHeightPt: 96,
    largeTitleExtraHeightPt: 52,
    modalSheetBarHeightPt: 56,
    backgroundColor: [255, 255, 255],
    shadowHeightPt: 0.5,
    shadowColorRgba: [0, 0, 0, 0.3],
    titleFontSizePt: 17,
    titleFontWeight: 600,
    titleColor: [28, 28, 30],
    titleCenterYPt: 22,
  },
  'ipad-pro-11': {
    source: 'UINavigationBar+_UIBarBackground+UILabel probe',
    barHeightPt: 50,
    landscapeBarHeightPt: 50,
    largeTitleBarHeightPt: 96,
    largeTitleExtraHeightPt: 46,
    modalSheetBarHeightPt: 56,
    backgroundColor: [255, 255, 255],
    shadowHeightPt: 0.5,
    shadowColorRgba: [0, 0, 0, 0.3],
    titleFontSizePt: 17,
    titleFontWeight: 600,
    titleColor: [28, 28, 30],
    titleCenterYPt: 25,
  },
  'ipad-air-11': {
    source: 'UINavigationBar+_UIBarBackground+UILabel probe',
    barHeightPt: 50,
    landscapeBarHeightPt: 50,
    largeTitleBarHeightPt: 96,
    largeTitleExtraHeightPt: 46,
    modalSheetBarHeightPt: 56,
    backgroundColor: [255, 255, 255],
    shadowHeightPt: 0.5,
    shadowColorRgba: [0, 0, 0, 0.3],
    titleFontSizePt: 17,
    titleFontWeight: 600,
    titleColor: [28, 28, 30],
    titleCenterYPt: 25,
  },
};

export type SwiftUIControlSize = 'mini' | 'small' | 'regular' | 'large' | 'extraLarge';

/**
 * SwiftUI `Button` geometry on the iOS 27.2 runtime (`IOS_CHROME_MEASUREMENT_RUNTIME`), from
 * `UIHostingController.sizeThatFits` and `ImageRenderer` in the simulator
 * (packages/react-native/native/swiftui-button-probe.swift). Bordered and borderedProminent share
 * these paddings and are capsules (corner radius = height / 2); borderless has no padding.
 */
export interface IOSSwiftUIButtonMeasurement {
  source: 'UIHostingController.sizeThatFits + ImageRenderer probe';
  controlSizes: Readonly<
    Record<
      SwiftUIControlSize,
      { titleFontSizePt: number; borderedPaddingHorizontalPt: number; borderedPaddingVerticalPt: number }
    >
  >;
  /** The title is regular weight in every style. */
  titleFontWeight: 400;
  /** HStack spacing between a `systemImage` and the title. */
  iconTitleSpacingPt: number;
  /**
   * Size of the `systemImage` slot for the symbol "photo" per title font size: the outline
   * (sf-symbol-glyphs `photo`, scaled by font size) centred in it.
   */
  photoSymbolSlotPtByFontSize: Readonly<Record<number, { width: number; height: number }>>;
}

export const IOS_SWIFTUI_BUTTON_MEASUREMENT: IOSSwiftUIButtonMeasurement = {
  source: 'UIHostingController.sizeThatFits + ImageRenderer probe',
  controlSizes: {
    mini: { titleFontSizePt: 15, borderedPaddingHorizontalPt: 10, borderedPaddingVerticalPt: 5 },
    small: { titleFontSizePt: 15, borderedPaddingHorizontalPt: 10, borderedPaddingVerticalPt: 5 },
    regular: { titleFontSizePt: 17, borderedPaddingHorizontalPt: 12, borderedPaddingVerticalPt: 7 },
    large: { titleFontSizePt: 17, borderedPaddingHorizontalPt: 20, borderedPaddingVerticalPt: 15 },
    extraLarge: { titleFontSizePt: 17, borderedPaddingHorizontalPt: 20, borderedPaddingVerticalPt: 15 },
  },
  titleFontWeight: 400,
  iconTitleSpacingPt: 8,
  photoSymbolSlotPtByFontSize: {
    15: { width: 21.3333, height: 16.3333 },
    17: { width: 23.6667, height: 18 },
  },
};

const IPHONE_17_PRO = IOS_CHROME_MEASUREMENTS['iphone-17-pro'];
const IPAD_PRO_11 = IOS_CHROME_MEASUREMENTS['ipad-pro-11'];
const IPHONE_17_PRO_WIDTH_PT = 402;
const IPAD_PRO_11_WIDTH_PT = 834;

function dynamicIslandCutout(m: IOSChromeMeasurement): DeviceCutoutSpec {
  if (m.dynamicIsland === null) {
    return { kind: 'none', left: 0, width: 0, height: 0, top: 0, borderRadius: 0 };
  }
  const rect = m.dynamicIsland.rectPx;
  const drawn = m.dynamicIsland.drawnSizePt;
  return {
    kind: 'dynamic-island',
    left: rect.left / m.scale,
    width: drawn.width,
    height: drawn.height,
    top: rect.top / m.scale,
    borderRadius: m.dynamicIsland.cornerRadiusPx / m.scale,
  };
}

function iosHomeIndicator(m: IOSChromeMeasurement): IOSHomeIndicatorSpec {
  const h = m.homeIndicator;
  return {
    kind: 'ios-home-indicator',
    width: h.widthPt,
    height: h.heightPt,
    bottom: h.bottomPt,
    // Core Animation clamps a layer's cornerRadius to half its shorter side.
    borderRadius: Math.min(h.layerCornerRadiusPt, h.heightPt / 2),
    onLightContent: blackOverlayOnWhite(h.grayOnWhite),
    onDarkContent: whiteOverlayOnBlack(h.grayOnBlack),
  };
}

/** Black overlay whose opacity turns white into the measured grey level. */
function blackOverlayOnWhite(gray: number): HomeIndicatorTint {
  return { color: '#000000', opacity: (255 - gray) / 255 };
}

/** White overlay whose opacity turns black into the measured grey level. */
function whiteOverlayOnBlack(gray: number): HomeIndicatorTint {
  return { color: '#FFFFFF', opacity: gray / 255 };
}

const PIXEL_9_WIDTH_DP = PIXEL_9_WIDTH_PX / PIXEL_9_DENSITY;
const PIXEL_9_HEIGHT_DP = PIXEL_9_HEIGHT_PX / PIXEL_9_DENSITY;
const PIXEL_9_CUTOUT_BOUND_DP = PIXEL_9_CUTOUT_BOUND_PX / PIXEL_9_DENSITY;

const NO_CUTOUT: DeviceCutoutSpec = {
  kind: 'none',
  left: 0,
  width: 0,
  height: 0,
  top: 0,
  borderRadius: 0,
};

const NO_HOME_INDICATOR: NoHomeIndicatorSpec = {
  kind: 'none',
  width: 0,
  height: 0,
  bottom: 0,
  borderRadius: 0,
};

function centeredDynamicIslandCutout(screenWidthPt: number, topPt: number): DeviceCutoutSpec {
  const islandWidth = 376 / 3;
  const islandHeight = 110 / 3;
  return {
    kind: 'dynamic-island',
    left: (screenWidthPt - islandWidth) / 2,
    width: islandWidth,
    height: islandHeight,
    top: topPt,
    borderRadius: 55 / 3,
  };
}

function centeredAndroidPunchHoleCutout(
  screenWidthDp: number,
  diameterDp: number,
  topDp: number
): DeviceCutoutSpec {
  return {
    kind: 'punch-hole',
    left: (screenWidthDp - diameterDp) / 2,
    width: diameterDp,
    height: diameterDp,
    top: topDp,
    borderRadius: diameterDp / 2,
  };
}

function defaultAndroidGestureBar(): AndroidGestureBarSpec {
  return {
    kind: 'android-gesture-bar',
    width: 108,
    height: 2 * PIXEL_9_NAV_HANDLE_RADIUS_DP,
    bottom: 10,
    borderRadius: PIXEL_9_NAV_HANDLE_RADIUS_DP,
    onLightContent: { color: '#000000', opacity: 0x99 / 0xff },
    onDarkContent: { color: '#ffffff', opacity: 0xeb / 0xff },
  };
}

function createDynamicIslandIPhonePreset(opts: {
  id: DevicePresetId;
  name: string;
  osVersion: string;
  width: number;
  height: number;
  fps: number;
  cornerRadius: number;
  safeTop: number;
  safeBottomLandscape: number;
  islandTop: number;
}): DevicePreset {
  const scale = 3;
  return {
    id: opts.id,
    name: opts.name,
    shortLabel: `${opts.name} (${opts.width}×${opts.height} @3x)`,
    os: 'ios',
    osVersion: opts.osVersion,
    formFactor: 'phone',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: opts.name,
    width: opts.width,
    height: opts.height,
    scale,
    physicalWidth: opts.width * scale,
    physicalHeight: opts.height * scale,
    fps: opts.fps,
    cornerRadius: opts.cornerRadius,
    statusBarHeight: 54,
    homeIndicatorHeight: 34,
    safeArea: {
      top: opts.safeTop,
      bottom: 34,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: 0,
      bottom: opts.safeBottomLandscape,
      left: opts.safeTop,
      right: opts.safeTop,
    },
    cutout: centeredDynamicIslandCutout(opts.width, opts.islandTop),
    homeIndicator: iosHomeIndicator(IPHONE_17_PRO),
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: opts.width,
    },
    navigationMode: 'gesture',
  };
}

function createAndroidPhonePreset(opts: {
  id: DevicePresetId;
  name: string;
  shortLabel?: string;
  osVersion: string;
  brand: string;
  manufacturer: string;
  modelName: string;
  width: number;
  height: number;
  scale: number;
  physicalWidth: number;
  physicalHeight: number;
  fps: number;
  cornerRadius: number;
  statusBarHeight: number;
  navigationMode: 'gesture' | 'three-button';
  punchHoleDiameterDp?: number;
  punchHoleTopDp?: number;
}): DevicePreset {
  const isThreeButton = opts.navigationMode === 'three-button';
  const navBarHeight = isThreeButton ? 48 : ANDROID_GESTURE_NAV_HEIGHT_DP;
  return {
    id: opts.id,
    name: opts.name,
    shortLabel:
      opts.shortLabel ??
      `${opts.name} (${opts.width}×${opts.height} @${opts.scale}x)`,
    os: 'android',
    osVersion: opts.osVersion,
    formFactor: 'phone',
    brand: opts.brand,
    manufacturer: opts.manufacturer,
    modelName: opts.modelName,
    width: opts.width,
    height: opts.height,
    scale: opts.scale,
    physicalWidth: opts.physicalWidth,
    physicalHeight: opts.physicalHeight,
    fps: opts.fps,
    cornerRadius: opts.cornerRadius,
    statusBarHeight: opts.statusBarHeight,
    homeIndicatorHeight: navBarHeight,
    safeArea: {
      top: opts.statusBarHeight,
      bottom: navBarHeight,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: isThreeButton
      ? {
          top: ANDROID_STATUS_BAR_DEFAULT_DP,
          bottom: 0,
          left: opts.statusBarHeight,
          right: navBarHeight,
        }
      : {
          top: ANDROID_STATUS_BAR_DEFAULT_DP,
          bottom: ANDROID_GESTURE_NAV_HEIGHT_DP,
          left: opts.statusBarHeight,
          right: 0,
        },
    cutout: centeredAndroidPunchHoleCutout(
      opts.width,
      opts.punchHoleDiameterDp ?? 24,
      opts.punchHoleTopDp ?? 12
    ),
    homeIndicator: isThreeButton ? { ...NO_HOME_INDICATOR } : defaultAndroidGestureBar(),
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: opts.width,
    },
    navigationMode: opts.navigationMode,
  };
}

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
    width: IPHONE_17_PRO_WIDTH_PT,
    height: 874,
    scale: IPHONE_17_PRO.scale,
    physicalWidth: 1206,
    physicalHeight: 2622,
    fps: 120,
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
    cutout: dynamicIslandCutout(IPHONE_17_PRO),
    homeIndicator: iosHomeIndicator(IPHONE_17_PRO),
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: IPHONE_17_PRO_WIDTH_PT,
    },
  },
  'iphone-12-pro': {
    id: 'iphone-12-pro',
    name: 'iPhone 12 Pro',
    shortLabel: 'iPhone 12 Pro (390×844 @3x)',
    os: 'ios',
    osVersion: IPHONE_12_PRO_DEVICE_MEASUREMENT.osVersion,
    formFactor: 'phone',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'iPhone 12 Pro',
    width: IPHONE_12_PRO_DEVICE_MEASUREMENT.boundsPt.width,
    height: IPHONE_12_PRO_DEVICE_MEASUREMENT.boundsPt.height,
    scale: IPHONE_12_PRO_DEVICE_MEASUREMENT.scale,
    physicalWidth: IPHONE_12_PRO_DEVICE_MEASUREMENT.nativePx.width,
    physicalHeight: IPHONE_12_PRO_DEVICE_MEASUREMENT.nativePx.height,
    fps: IPHONE_12_PRO_DEVICE_MEASUREMENT.fps,
    cornerRadius: IPHONE_12_PRO_DEVICE_MEASUREMENT.cornerRadius.radiusPt,
    statusBarHeight: IPHONE_12_PRO_DEVICE_MEASUREMENT.statusBarHeightPt,
    homeIndicatorHeight: IPHONE_12_PRO_DEVICE_MEASUREMENT.portraitSafeArea.bottom,
    safeArea: { ...IPHONE_12_PRO_DEVICE_MEASUREMENT.portraitSafeArea },
    safeAreaLandscape: { ...IPHONE_12_PRO_DEVICE_MEASUREMENT.landscapeSafeArea },
    cutout: {
      kind: 'notch',
      left: IPHONE_12_PRO_DEVICE_MEASUREMENT.notch.rectPx.left / IPHONE_12_PRO_DEVICE_MEASUREMENT.scale,
      width: IPHONE_12_PRO_DEVICE_MEASUREMENT.notch.rectPx.width / IPHONE_12_PRO_DEVICE_MEASUREMENT.scale,
      height: IPHONE_12_PRO_DEVICE_MEASUREMENT.notch.rectPx.height / IPHONE_12_PRO_DEVICE_MEASUREMENT.scale,
      top: IPHONE_12_PRO_DEVICE_MEASUREMENT.notch.rectPx.top / IPHONE_12_PRO_DEVICE_MEASUREMENT.scale,
      borderRadius:
        IPHONE_12_PRO_DEVICE_MEASUREMENT.notch.bottomCornerRadiusPx /
        IPHONE_12_PRO_DEVICE_MEASUREMENT.scale,
    },
    homeIndicator: iosHomeIndicator(IPHONE_17_PRO),
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: IPHONE_12_PRO_DEVICE_MEASUREMENT.boundsPt.width,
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
    width: IPAD_PRO_11_WIDTH_PT,
    height: 1210,
    scale: IPAD_PRO_11.scale,
    physicalWidth: 1668,
    physicalHeight: 2420,
    fps: 120,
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
    cutout: dynamicIslandCutout(IPAD_PRO_11),
    homeIndicator: iosHomeIndicator(IPAD_PRO_11),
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
      left: (PIXEL_9_CUTOUT_CENTER_X_PX - PIXEL_9_CUTOUT_RADIUS_PX) / PIXEL_9_DENSITY,
      width: (2 * PIXEL_9_CUTOUT_RADIUS_PX) / PIXEL_9_DENSITY,
      height: (2 * PIXEL_9_CUTOUT_RADIUS_PX) / PIXEL_9_DENSITY,
      top: (PIXEL_9_CUTOUT_CENTER_Y_PX - PIXEL_9_CUTOUT_RADIUS_PX) / PIXEL_9_DENSITY,
      borderRadius: PIXEL_9_CUTOUT_RADIUS_PX / PIXEL_9_DENSITY,
    },
    // AOSP SystemUI res/values: dimens.xml navigation_home_handle_width 108dp, navigation_handle_bottom
    // 10dp, navigation_handle_radius 2dp (NavigationHandle draws a 2 x radius tall pill); colors.xml
    // navigation_bar_home_handle_light_color #EBffffff and _dark_color #99000000 (ARGB).
    homeIndicator: {
      kind: 'android-gesture-bar',
      width: 108,
      height: 2 * PIXEL_9_NAV_HANDLE_RADIUS_DP,
      bottom: 10,
      borderRadius: PIXEL_9_NAV_HANDLE_RADIUS_DP,
      onLightContent: { color: '#000000', opacity: 0x99 / 0xff },
      onDarkContent: { color: '#ffffff', opacity: 0xeb / 0xff },
    },
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: PIXEL_9_WIDTH_DP,
    },
  },
  'galaxy-note20': {
    id: 'galaxy-note20',
    name: 'Samsung Galaxy Note20',
    shortLabel: 'Galaxy Note20 (1080×2400 px @2.8125x)',
    os: 'android',
    osVersion: GALAXY_NOTE20_DEVICE_MEASUREMENT.osVersion,
    formFactor: 'phone',
    brand: GALAXY_NOTE20_DEVICE_MEASUREMENT.brand,
    manufacturer: GALAXY_NOTE20_DEVICE_MEASUREMENT.manufacturer,
    modelName: GALAXY_NOTE20_DEVICE_MEASUREMENT.modelName,
    width: GALAXY_NOTE20_DEVICE_MEASUREMENT.nativePx.width / GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
    height:
      GALAXY_NOTE20_DEVICE_MEASUREMENT.nativePx.height / GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
    scale: GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
    physicalWidth: GALAXY_NOTE20_DEVICE_MEASUREMENT.nativePx.width,
    physicalHeight: GALAXY_NOTE20_DEVICE_MEASUREMENT.nativePx.height,
    fps: GALAXY_NOTE20_DEVICE_MEASUREMENT.fps,
    cornerRadius:
      GALAXY_NOTE20_DEVICE_MEASUREMENT.roundedCornerRadiusPx /
      GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
    statusBarHeight:
      GALAXY_NOTE20_DEVICE_MEASUREMENT.statusBarHeightPx / GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
    homeIndicatorHeight:
      GALAXY_NOTE20_DEVICE_MEASUREMENT.navigationBarHeightPx /
      GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
    safeArea: {
      top:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.statusBarHeightPx / GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
      bottom:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.navigationBarHeightPx /
        GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.statusBarHeightLandscapePx /
        GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
      bottom: 0,
      left:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.statusBarHeightPx / GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
      right:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.navigationBarHeightPx /
        GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
    },
    cutout: {
      kind: 'punch-hole',
      left:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.cutoutBoundingRectPx.left /
        GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
      width:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.cutoutBoundingRectPx.width /
        GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
      height:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.cutoutBoundingRectPx.height /
        GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
      top:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.cutoutBoundingRectPx.top /
        GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
      borderRadius:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.cutoutBoundingRectPx.width /
        2 /
        GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
    },
    // Real device uses 3-button navigation bar (135px = 48dp, ITYPE_LEFT_GESTURES/RIGHT_GESTURES
    // width 0 in insets.txt, 3 buttons visible in portrait1.png); no gesture pill.
    homeIndicator: {
      kind: 'none',
      width: 0,
      height: 0,
      bottom: 0,
      borderRadius: 0,
    },
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth:
        GALAXY_NOTE20_DEVICE_MEASUREMENT.nativePx.width / GALAXY_NOTE20_DEVICE_MEASUREMENT.scale,
    },
  },
  'macos-desktop': {
    id: 'macos-desktop',
    name: 'macOS Desktop',
    shortLabel: 'macOS Desktop (1280×800 @2x)',
    os: 'macos',
    osVersion: '15',
    formFactor: 'desktop',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'MacBook Pro',
    width: 1280,
    height: 800,
    scale: 2,
    physicalWidth: 2560,
    physicalHeight: 1600,
    fps: 60,
    cornerRadius: 10,
    statusBarHeight: 28,
    homeIndicatorHeight: 0,
    safeArea: {
      top: 28,
      bottom: 0,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: 28,
      bottom: 0,
      left: 0,
      right: 0,
    },
    cutout: {
      kind: 'none',
      left: 0,
      width: 0,
      height: 0,
      top: 0,
      borderRadius: 0,
    },
    homeIndicator: {
      kind: 'none',
      width: 0,
      height: 0,
      bottom: 0,
      borderRadius: 0,
    },
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: 1280,
    },
  },
  'windows-desktop': {
    id: 'windows-desktop',
    name: 'Windows Desktop',
    shortLabel: 'Windows Desktop (1280×720 @1x)',
    os: 'windows',
    osVersion: '11',
    formFactor: 'desktop',
    brand: 'Microsoft',
    manufacturer: 'Microsoft',
    modelName: 'Windows Desktop',
    width: 1280,
    height: 720,
    scale: 1,
    physicalWidth: 1280,
    physicalHeight: 720,
    fps: 60,
    cornerRadius: 8,
    statusBarHeight: 32,
    homeIndicatorHeight: 0,
    safeArea: {
      top: 32,
      bottom: 0,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: 32,
      bottom: 0,
      left: 0,
      right: 0,
    },
    cutout: {
      kind: 'none',
      left: 0,
      width: 0,
      height: 0,
      top: 0,
      borderRadius: 0,
    },
    homeIndicator: {
      kind: 'none',
      width: 0,
      height: 0,
      bottom: 0,
      borderRadius: 0,
    },
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: 1280,
    },
  },
  // ---- Expanded iOS / iPadOS / Foldable / Dynamic Presets ----
  'iphone-se': {
    id: 'iphone-se',
    name: 'iPhone SE',
    shortLabel: 'iPhone SE (375×667 @2x)',
    os: 'ios',
    osVersion: '27.0',
    formFactor: 'phone',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'iPhone SE (3rd generation)',
    width: 375,
    height: 667,
    scale: 2,
    physicalWidth: 750,
    physicalHeight: 1334,
    fps: 60,
    cornerRadius: 0,
    statusBarHeight: 20,
    homeIndicatorHeight: 0,
    safeArea: {
      top: 20,
      bottom: 0,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
    },
    cutout: { ...NO_CUTOUT },
    homeIndicator: { ...NO_HOME_INDICATOR },
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: 375,
    },
    navigationMode: 'home-button',
  },
  'iphone-14': {
    id: 'iphone-14',
    name: 'iPhone 14',
    shortLabel: 'iPhone 14 (390×844 @3x)',
    os: 'ios',
    osVersion: '27.0',
    formFactor: 'phone',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'iPhone 14',
    width: 390,
    height: 844,
    scale: 3,
    physicalWidth: 1170,
    physicalHeight: 2532,
    fps: 60,
    cornerRadius: 47,
    statusBarHeight: 47,
    homeIndicatorHeight: 34,
    safeArea: {
      top: 47,
      bottom: 34,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: 0,
      bottom: 21,
      left: 47,
      right: 47,
    },
    cutout: {
      kind: 'notch',
      left: 114,
      width: 162,
      height: 32,
      top: 0,
      borderRadius: 13.62,
    },
    homeIndicator: iosHomeIndicator(IPHONE_17_PRO),
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: 390,
    },
    navigationMode: 'gesture',
  },
  'iphone-15': createDynamicIslandIPhonePreset({
    id: 'iphone-15',
    name: 'iPhone 15',
    osVersion: '27.0',
    width: 393,
    height: 852,
    fps: 60,
    cornerRadius: 55,
    safeTop: 59,
    safeBottomLandscape: 21,
    islandTop: 11.333,
  }),
  'iphone-15-plus': createDynamicIslandIPhonePreset({
    id: 'iphone-15-plus',
    name: 'iPhone 15 Plus',
    osVersion: '27.0',
    width: 430,
    height: 932,
    fps: 60,
    cornerRadius: 55,
    safeTop: 59,
    safeBottomLandscape: 21,
    islandTop: 11.333,
  }),
  'iphone-15-pro': createDynamicIslandIPhonePreset({
    id: 'iphone-15-pro',
    name: 'iPhone 15 Pro',
    osVersion: '27.0',
    width: 393,
    height: 852,
    fps: 120,
    cornerRadius: 55,
    safeTop: 59,
    safeBottomLandscape: 21,
    islandTop: 11.333,
  }),
  'iphone-15-pro-max': createDynamicIslandIPhonePreset({
    id: 'iphone-15-pro-max',
    name: 'iPhone 15 Pro Max',
    osVersion: '27.0',
    width: 430,
    height: 932,
    fps: 120,
    cornerRadius: 55,
    safeTop: 59,
    safeBottomLandscape: 21,
    islandTop: 11.333,
  }),
  'iphone-16': createDynamicIslandIPhonePreset({
    id: 'iphone-16',
    name: 'iPhone 16',
    osVersion: '27.0',
    width: 393,
    height: 852,
    fps: 60,
    cornerRadius: 55,
    safeTop: 59,
    safeBottomLandscape: 21,
    islandTop: 11.333,
  }),
  'iphone-16-plus': createDynamicIslandIPhonePreset({
    id: 'iphone-16-plus',
    name: 'iPhone 16 Plus',
    osVersion: '27.0',
    width: 430,
    height: 932,
    fps: 60,
    cornerRadius: 55,
    safeTop: 59,
    safeBottomLandscape: 21,
    islandTop: 11.333,
  }),
  'iphone-16-pro': createDynamicIslandIPhonePreset({
    id: 'iphone-16-pro',
    name: 'iPhone 16 Pro',
    osVersion: '27.0',
    width: 402,
    height: 874,
    fps: 120,
    cornerRadius: 62,
    safeTop: 62,
    safeBottomLandscape: 20,
    islandTop: 14,
  }),
  'iphone-16-pro-max': createDynamicIslandIPhonePreset({
    id: 'iphone-16-pro-max',
    name: 'iPhone 16 Pro Max',
    osVersion: '27.0',
    width: 440,
    height: 956,
    fps: 120,
    cornerRadius: 62,
    safeTop: 62,
    safeBottomLandscape: 20,
    islandTop: 14,
  }),
  'iphone-17': createDynamicIslandIPhonePreset({
    id: 'iphone-17',
    name: 'iPhone 17',
    osVersion: '27.0',
    width: 402,
    height: 874,
    fps: 120,
    cornerRadius: 62,
    safeTop: 62,
    safeBottomLandscape: 20,
    islandTop: 14,
  }),
  'iphone-17-air': createDynamicIslandIPhonePreset({
    id: 'iphone-17-air',
    name: 'iPhone 17 Air',
    osVersion: '27.0',
    width: 420,
    height: 912,
    fps: 120,
    cornerRadius: 62,
    safeTop: 62,
    safeBottomLandscape: 20,
    islandTop: 14,
  }),
  'iphone-17-pro-max': createDynamicIslandIPhonePreset({
    id: 'iphone-17-pro-max',
    name: 'iPhone 17 Pro Max',
    osVersion: '27.2',
    width: 440,
    height: 956,
    fps: 120,
    cornerRadius: 62,
    safeTop: 62,
    safeBottomLandscape: 20,
    islandTop: 14,
  }),
  'iphone-duo': {
    id: 'iphone-duo',
    name: 'iPhone Duo',
    shortLabel: 'iPhone Duo (466×678 / 932×678 @3x)',
    os: 'ios',
    osVersion: '27.1',
    formFactor: 'phone',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'iPhone Duo',
    width: 466,
    height: 678,
    scale: 3,
    physicalWidth: 1398,
    physicalHeight: 2034,
    fps: 120,
    cornerRadius: 44,
    statusBarHeight: 54,
    homeIndicatorHeight: 34,
    safeArea: {
      top: 59,
      bottom: 34,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: 0,
      bottom: 20,
      left: 59,
      right: 59,
    },
    cutout: centeredDynamicIslandCutout(466, 12),
    homeIndicator: iosHomeIndicator(IPHONE_17_PRO),
    splitView: {
      supported: true,
      defaultMode: 'single',
      sidebarWidth: 466,
      detailWidth: 466,
    },
    foldable: {
      supported: true,
      defaultPosture: 'closed',
      supportedPostures: VALID_FOLDABLE_POSTURES,
      closedWidth: 466,
      closedHeight: 678,
      openWidth: 932,
      openHeight: 678,
      hingeAxis: 'vertical',
      hingeWidth: 0,
    },
    navigationMode: 'gesture',
  },
  'ipad-mini': {
    id: 'ipad-mini',
    name: 'iPad mini',
    shortLabel: 'iPad mini (756×1158 @2x)',
    os: 'ipados',
    osVersion: '27.0',
    formFactor: 'tablet',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'iPad mini',
    width: 756,
    height: 1158,
    scale: 2,
    physicalWidth: 1512,
    physicalHeight: 2316,
    fps: 60,
    cornerRadius: 21.5,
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
    cutout: { ...NO_CUTOUT },
    homeIndicator: iosHomeIndicator(IPAD_PRO_11),
    splitView: {
      supported: true,
      defaultMode: 'split',
      sidebarWidth: 300,
      detailWidth: 456,
    },
    navigationMode: 'gesture',
  },
  'ipad-pro-13': {
    id: 'ipad-pro-13',
    name: 'iPad Pro 13"',
    shortLabel: 'iPad Pro 13" (1032×1376 @2x)',
    os: 'ipados',
    osVersion: '27.2',
    formFactor: 'tablet',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'iPad Pro 13-inch (M5)',
    width: 1032,
    height: 1376,
    scale: 2,
    physicalWidth: 2064,
    physicalHeight: 2752,
    fps: 120,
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
    cutout: { ...NO_CUTOUT },
    homeIndicator: iosHomeIndicator(IPAD_PRO_11),
    splitView: {
      supported: true,
      defaultMode: 'split',
      sidebarWidth: 320,
      detailWidth: 712,
    },
    navigationMode: 'gesture',
  },
  dynamic: {
    id: 'dynamic',
    name: 'Dynamic Window',
    shortLabel: 'Dynamic Window (375×753 @2x)',
    os: 'ios',
    osVersion: '27.2',
    formFactor: 'phone',
    brand: 'Apple',
    manufacturer: 'Apple',
    modelName: 'Dynamic Window',
    width: 375,
    height: 753,
    scale: 2,
    physicalWidth: 750,
    physicalHeight: 1506,
    fps: 120,
    cornerRadius: 16,
    statusBarHeight: 20,
    homeIndicatorHeight: 0,
    safeArea: {
      top: 20,
      bottom: 0,
      left: 0,
      right: 0,
    },
    safeAreaLandscape: {
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
    },
    cutout: { ...NO_CUTOUT },
    homeIndicator: { ...NO_HOME_INDICATOR },
    splitView: {
      supported: false,
      defaultMode: 'single',
      sidebarWidth: 0,
      detailWidth: 375,
    },
    resizable: true,
    navigationMode: 'none',
  },
  // ---- Expanded Android Presets ----
  'pixel-8': createAndroidPhonePreset({
    id: 'pixel-8',
    name: 'Android Pixel 8',
    osVersion: '15',
    brand: 'google',
    manufacturer: 'Google',
    modelName: 'Pixel 8',
    width: 411,
    height: 914,
    scale: 2.625,
    physicalWidth: 1080,
    physicalHeight: 2400,
    fps: 120,
    cornerRadius: 48,
    statusBarHeight: 49,
    navigationMode: 'gesture',
    punchHoleDiameterDp: 26,
    punchHoleTopDp: 12,
  }),
  'pixel-8-three-button': createAndroidPhonePreset({
    id: 'pixel-8-three-button',
    name: 'Android Pixel 8 (3-Button)',
    shortLabel: 'Pixel 8 3-Button (411×914 @2.625x)',
    osVersion: '15',
    brand: 'google',
    manufacturer: 'Google',
    modelName: 'Pixel 8',
    width: 411,
    height: 914,
    scale: 2.625,
    physicalWidth: 1080,
    physicalHeight: 2400,
    fps: 120,
    cornerRadius: 48,
    statusBarHeight: 49,
    navigationMode: 'three-button',
    punchHoleDiameterDp: 26,
    punchHoleTopDp: 12,
  }),
  'pixel-9-pro-xl': createAndroidPhonePreset({
    id: 'pixel-9-pro-xl',
    name: 'Android Pixel 9 Pro XL',
    osVersion: '15',
    brand: 'google',
    manufacturer: 'Google',
    modelName: 'Pixel 9 Pro XL',
    width: 448,
    height: 997,
    scale: 3,
    physicalWidth: 1344,
    physicalHeight: 2991,
    fps: 120,
    cornerRadius: 50,
    statusBarHeight: 54,
    navigationMode: 'gesture',
    punchHoleDiameterDp: 28,
    punchHoleTopDp: 14,
  }),
  'pixel-10': createAndroidPhonePreset({
    id: 'pixel-10',
    name: 'Android Pixel 10',
    osVersion: '16',
    brand: 'google',
    manufacturer: 'Google',
    modelName: 'Pixel 10',
    width: 360,
    height: 808,
    scale: 3,
    physicalWidth: 1080,
    physicalHeight: 2424,
    fps: 120,
    cornerRadius: 46,
    statusBarHeight: 52,
    navigationMode: 'gesture',
    punchHoleDiameterDp: 24,
    punchHoleTopDp: 14,
  }),
  'galaxy-s24': createAndroidPhonePreset({
    id: 'galaxy-s24',
    name: 'Samsung Galaxy S24',
    osVersion: '15',
    brand: 'samsung',
    manufacturer: 'samsung',
    modelName: 'SM-S921U',
    width: 360,
    height: 780,
    scale: 3,
    physicalWidth: 1080,
    physicalHeight: 2340,
    fps: 120,
    cornerRadius: 38,
    statusBarHeight: 34,
    navigationMode: 'gesture',
    punchHoleDiameterDp: 20,
    punchHoleTopDp: 8,
  }),
  'galaxy-s24-ultra': createAndroidPhonePreset({
    id: 'galaxy-s24-ultra',
    name: 'Samsung Galaxy S24 Ultra',
    osVersion: '15',
    brand: 'samsung',
    manufacturer: 'samsung',
    modelName: 'SM-S928U',
    width: 384,
    height: 832,
    scale: 3.75,
    physicalWidth: 1440,
    physicalHeight: 3120,
    fps: 120,
    cornerRadius: 8,
    statusBarHeight: 34,
    navigationMode: 'gesture',
    punchHoleDiameterDp: 20,
    punchHoleTopDp: 8,
  }),
  'galaxy-s26-ultra': createAndroidPhonePreset({
    id: 'galaxy-s26-ultra',
    name: 'Samsung Galaxy S26 Ultra',
    osVersion: '16',
    brand: 'samsung',
    manufacturer: 'samsung',
    modelName: 'SM-S948U',
    width: 384,
    height: 832,
    scale: 3.75,
    physicalWidth: 1440,
    physicalHeight: 3120,
    fps: 120,
    cornerRadius: 24,
    statusBarHeight: 34,
    navigationMode: 'gesture',
    punchHoleDiameterDp: 20,
    punchHoleTopDp: 8,
  }),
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

const DYNAMIC_DIMENSION_MIN = 160;
const DYNAMIC_DIMENSION_MAX = 4096;

function clampDynamicDimension(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.round(Math.min(DYNAMIC_DIMENSION_MAX, Math.max(DYNAMIC_DIMENSION_MIN, value)));
}

function orientLandscapeSafeArea(
  landscapeInsets: SafeAreaInsets,
  landscapeSide: 'left' | 'right'
): SafeAreaInsets {
  if (landscapeSide === 'right') {
    return {
      top: landscapeInsets.top,
      bottom: landscapeInsets.bottom,
      left: landscapeInsets.right,
      right: landscapeInsets.left,
    };
  }
  return { ...landscapeInsets };
}

/**
 * Resolves a device preset with runtime viewport options (orientation, landscapeSide,
 * foldable posture, dynamic window size, and OS version override), returning effective
 * viewport dimensions, physical framebuffer size, safe area insets, splitView geometry,
 * and foldable hinge bounds.
 */
export function resolveDevicePresetWithOptions(
  id?: string | DevicePreset,
  opts: DeviceResolutionOptions = {}
): ResolvedDevicePreset {
  const base = resolveDevicePreset(id);
  const landscapeSide: 'left' | 'right' = opts.landscapeSide === 'right' ? 'right' : 'left';
  const osVersion =
    typeof opts.osVersionOverride === 'string' && opts.osVersionOverride.trim().length > 0
      ? opts.osVersionOverride.trim()
      : base.osVersion;

  // 1. Foldable device posture handling (e.g. iphone-duo)
  if (base.foldable?.supported) {
    const f = base.foldable;
    const requestedPosture = opts.posture ?? f.defaultPosture;
    const posture: FoldablePosture = f.supportedPostures.includes(requestedPosture)
      ? requestedPosture
      : f.defaultPosture;

    if (posture === 'closed' || posture === 'tent') {
      const orientation: 'portrait' | 'landscape' = opts.orientation ?? 'portrait';
      const isLandscape = orientation === 'landscape';
      const width = isLandscape ? f.closedHeight : f.closedWidth;
      const height = isLandscape ? f.closedWidth : f.closedHeight;
      const safeArea = isLandscape
        ? orientLandscapeSafeArea(base.safeAreaLandscape, landscapeSide)
        : { ...base.safeArea };
      return {
        ...base,
        osVersion,
        width,
        height,
        physicalWidth: Math.round(width * base.scale),
        physicalHeight: Math.round(height * base.scale),
        statusBarHeight: isLandscape ? safeArea.top : base.statusBarHeight,
        safeArea,
        safeAreaLandscape: { ...base.safeAreaLandscape },
        cutout: { ...base.cutout },
        homeIndicator: { ...base.homeIndicator },
        splitView: {
          supported: false,
          defaultMode: 'single',
          sidebarWidth: 0,
          detailWidth: width,
        },
        orientation,
        landscapeSide,
        posture,
        foldBounds: null,
        isDynamic: false,
      };
    }

    if (posture === 'laptop') {
      // Tabletop / laptop posture: inner display rotated so the hinge runs horizontally.
      const width = f.openHeight;
      const height = f.openWidth;
      const halfHeight = (height - f.hingeWidth) / 2;
      const safeArea: SafeAreaInsets = { top: 32, bottom: 20, left: 0, right: 0 };
      const foldBounds: FoldBounds = {
        x: 0,
        y: halfHeight,
        width,
        height: f.hingeWidth,
        orientation: 'horizontal',
        separating: true,
        hingeAngleDeg: 110,
        panes: [
          { x: 0, y: 0, width, height: halfHeight },
          { x: 0, y: halfHeight + f.hingeWidth, width, height: halfHeight },
        ],
      };
      return {
        ...base,
        osVersion,
        width,
        height,
        physicalWidth: Math.round(width * base.scale),
        physicalHeight: Math.round(height * base.scale),
        statusBarHeight: 32,
        homeIndicatorHeight: 20,
        safeArea,
        safeAreaLandscape: { ...safeArea },
        cutout: { ...NO_CUTOUT },
        homeIndicator: iosHomeIndicator(IPAD_PRO_11),
        splitView: {
          supported: true,
          defaultMode: 'split',
          sidebarWidth: width,
          detailWidth: width,
        },
        orientation: 'portrait',
        landscapeSide,
        posture,
        foldBounds,
        isDynamic: false,
      };
    }

    // 'open' (flat 180deg) or 'book' (half-open ~110deg vertical hinge)
    const width = f.openWidth;
    const height = f.openHeight;
    const halfWidth = (width - f.hingeWidth) / 2;
    const safeArea: SafeAreaInsets = { top: 32, bottom: 20, left: 0, right: 0 };
    const foldBounds: FoldBounds = {
      x: halfWidth,
      y: 0,
      width: f.hingeWidth,
      height,
      orientation: 'vertical',
      separating: posture === 'book',
      hingeAngleDeg: posture === 'book' ? 110 : 180,
      panes: [
        { x: 0, y: 0, width: halfWidth, height },
        { x: halfWidth + f.hingeWidth, y: 0, width: halfWidth, height },
      ],
    };
    return {
      ...base,
      osVersion,
      width,
      height,
      physicalWidth: Math.round(width * base.scale),
      physicalHeight: Math.round(height * base.scale),
      statusBarHeight: 32,
      homeIndicatorHeight: 20,
      safeArea,
      safeAreaLandscape: { ...safeArea },
      cutout: { ...NO_CUTOUT },
      homeIndicator: iosHomeIndicator(IPAD_PRO_11),
      splitView: {
        supported: true,
        defaultMode: 'split',
        sidebarWidth: halfWidth,
        detailWidth: halfWidth,
      },
      orientation: opts.orientation ?? 'landscape',
      landscapeSide,
      posture,
      foldBounds,
      isDynamic: false,
    };
  }

  // 2. Resizable dynamic window preset
  if (base.resizable) {
    let width = clampDynamicDimension(opts.dynamicWidth, base.width);
    let height = clampDynamicDimension(opts.dynamicHeight, base.height);
    if (opts.orientation === 'landscape' && width < height) {
      [width, height] = [height, width];
    } else if (opts.orientation === 'portrait' && width > height) {
      [width, height] = [height, width];
    }
    const orientation: 'portrait' | 'landscape' =
      opts.orientation ?? (width > height ? 'landscape' : 'portrait');
    const safeArea =
      orientation === 'landscape'
        ? orientLandscapeSafeArea(base.safeAreaLandscape, landscapeSide)
        : { ...base.safeArea };
    return {
      ...base,
      osVersion,
      width,
      height,
      physicalWidth: Math.round(width * base.scale),
      physicalHeight: Math.round(height * base.scale),
      statusBarHeight: safeArea.top,
      safeArea,
      safeAreaLandscape: { ...base.safeAreaLandscape },
      cutout: { ...base.cutout },
      homeIndicator: { ...base.homeIndicator },
      splitView: {
        supported: width >= 700,
        defaultMode: width >= 700 ? 'split' : 'single',
        sidebarWidth: width >= 700 ? Math.min(320, Math.round(width * 0.35)) : 0,
        detailWidth:
          width >= 700 ? width - Math.min(320, Math.round(width * 0.35)) : width,
      },
      orientation,
      landscapeSide,
      posture: null,
      foldBounds: null,
      isDynamic: true,
    };
  }

  // 3. Standard phone / tablet / desktop presets
  const isNaturallyLandscape = base.width > base.height;
  const orientation: 'portrait' | 'landscape' =
    opts.orientation ?? (isNaturallyLandscape ? 'landscape' : 'portrait');
  const shouldSwap =
    (orientation === 'landscape' && !isNaturallyLandscape) ||
    (orientation === 'portrait' && isNaturallyLandscape);

  const width = shouldSwap ? base.height : base.width;
  const height = shouldSwap ? base.width : base.height;
  const physicalWidth = shouldSwap ? base.physicalHeight : base.physicalWidth;
  const physicalHeight = shouldSwap ? base.physicalWidth : base.physicalHeight;
  const safeArea =
    orientation === 'landscape' && !isNaturallyLandscape
      ? orientLandscapeSafeArea(base.safeAreaLandscape, landscapeSide)
      : { ...base.safeArea };

  const sidebarWidth = base.splitView.supported ? base.splitView.sidebarWidth : 0;
  const detailWidth = base.splitView.supported ? Math.max(0, width - sidebarWidth) : width;

  return {
    ...base,
    osVersion,
    width,
    height,
    physicalWidth,
    physicalHeight,
    statusBarHeight:
      orientation === 'landscape' && !isNaturallyLandscape
        ? safeArea.top
        : base.statusBarHeight,
    safeArea,
    safeAreaLandscape: { ...base.safeAreaLandscape },
    cutout: { ...base.cutout },
    homeIndicator: { ...base.homeIndicator },
    splitView: {
      ...base.splitView,
      sidebarWidth,
      detailWidth,
    },
    orientation,
    landscapeSide,
    posture: null,
    foldBounds: null,
    isDynamic: false,
  };
}
