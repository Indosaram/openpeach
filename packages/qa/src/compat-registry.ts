/**
 * @openpeach/qa — Deep Compatibility Registry, Native API Reach Scanner & Stub Codegen
 *
 * Provides:
 * - Curated compatibility registry of 140+ React Native, Expo, Swift/Apple, and
 *   Android Compose/AndroidX libraries (including all 14 React Native Essentials)
 * - Deep Native API Reach Scanner (`scanNativeApiReach`) for JS/TS TurboModules,
 *   NativeModules, Expo native modules/views, Fabric codegen components, and Swift
 *   imports / Expo `Name("...")` declarations
 * - Third-party stub package detection (`openpeach-stub-*` / `peach-stub-*`)
 * - React 18 vs React 19 compatibility checker (`defaultProps`, string refs, legacy context)
 * - Ready-to-copy `openpeach.config.ts` stub snippet generator
 * - Single-package lookup (`lookupLibraryCompat`)
 */

import fs from 'node:fs';
import path from 'node:path';
import { buildExpandedRnEcosystemEntries } from './rn-ecosystem-catalog.ts';

export type CompatLibraryPlatform = 'rn' | 'ios' | 'android' | 'cross';
export type CompatLibraryStatus = 'supported' | 'partial' | 'light' | 'unsupported';

export interface CompatLibraryEntry {
  name: string;
  platform: CompatLibraryPlatform;
  status: CompatLibraryStatus;
  implementationPct: number;
  supportedVersions?: string;
  visualProof: boolean;
  category: string;
  missingNote?: string;
  replacement?: string;
  essential?: boolean;
  aliases?: string[];
  rank?: number;
  importanceWeight?: 1 | 2 | 3;
  frequencyWeight?: 1 | 2 | 3;
  unscoredLight?: boolean;
}

export interface LibraryLookupResult {
  found: boolean;
  query: string;
  entry?: CompatLibraryEntry;
  matchedBy?: 'exact' | 'alias' | 'prefix';
  related: CompatLibraryEntry[];
}

export type NativeApiCallKind =
  | 'turbo-module'
  | 'native-module'
  | 'expo-native-module'
  | 'native-component'
  | 'expo-native-view'
  | 'codegen-native-component'
  | 'swift-import'
  | 'expo-swift-module';

export interface NativeApiReachCall {
  kind: NativeApiCallKind;
  moduleName: string;
  viewName?: string;
  file: string;
  line: number;
  rawMatch: string;
  status: 'builtin' | 'registered-local' | 'stubbed' | 'unknown';
  answeredByStub?: boolean;
  thirdParty?: boolean;
  stubPackage?: string;
}

export interface DiscoveredStubPackage {
  packageName: string;
  targetModule: string;
  version?: string;
  source: 'package.json' | 'node_modules';
  answeredByStub: true;
  thirdParty: true;
}

export type ReactCompatIssueKind = 'defaultProps' | 'string-ref' | 'legacy-context' | 'react-version';

export interface ReactCompatIssue {
  kind: ReactCompatIssueKind;
  file?: string;
  line?: number;
  snippet?: string;
  message: string;
}

export interface ReactVersionCompatibilityWarning {
  detectedVersion?: string;
  majorVersion?: number;
  targetRuntime: 'react-19';
  severity: 'info' | 'warn';
  summary: string;
  issues: ReactCompatIssue[];
}

export interface UnknownNativeTarget {
  name: string;
  kind: 'module' | 'view';
  viewName?: string;
  occurrences: number;
  files: string[];
}

export interface NativeApiReachReport {
  projectDir: string;
  filesScanned: number;
  calls: NativeApiReachCall[];
  swiftImports: Array<{ moduleName: string; file: string; line: number }>;
  expoSwiftModules: Array<{ moduleName: string; file: string; line: number }>;
  locallyRegisteredModules: string[];
  stubPackages: DiscoveredStubPackage[];
  unknownNative: UnknownNativeTarget[];
  reactVersionWarning?: ReactVersionCompatibilityWarning;
  suggestedConfigSnippet?: string;
}

export interface ScanNativeApiReachOptions {
  /** Optional single file or subdirectory to scan instead of walking the full projectDir. */
  sourcePath?: string;
  /** Maximum number of source files to scan (default: 400). */
  maxFiles?: number;
  /** Maximum bytes per source file (default: 256 KB). */
  maxFileBytes?: number;
}

/**
 * The 14 React Native Essentials packages tracked for core ecosystem readiness.
 */
export const RN_ESSENTIALS_PACKAGES: readonly string[] = [
  'react-native-safe-area-context',
  'react-native-screens',
  'react-native-reanimated',
  'react-native-worklets',
  '@react-native-async-storage/async-storage',
  'react-native-gesture-handler',
  'react-native-svg',
  '@react-native-community/netinfo',
  '@sentry/react-native',
  'react-native-webview',
  'react-native-get-random-values',
  '@react-native-masked-view/masked-view',
  '@react-native-community/datetimepicker',
  'react-native-keyboard-controller',
] as const;

const RN_ESSENTIALS_SET = new Set<string>(RN_ESSENTIALS_PACKAGES);

/**
 * Built-in React Native / Expo / Swift / Android native module names provided by OpenPeach's
 * runtime shims so the Deep Native API Reach Scanner doesn't flag internal framework modules
 * as missing stubs.
 */
const BUILTIN_NATIVE_MODULE_NAMES = new Set<string>([
  'UIManager',
  'PlatformConstants',
  'DeviceInfo',
  'Dimensions',
  'StatusBarManager',
  'Appearance',
  'AppState',
  'Linking',
  'LinkingManager',
  'Clipboard',
  'KeyboardObserver',
  'Networking',
  'Timing',
  'SourceCode',
  'DevSettings',
  'DevLoadingView',
  'ExceptionsManager',
  'SettingsManager',
  'I18nManager',
  'AccessibilityInfo',
  'AccessibilityManager',
  'AlertManager',
  'ShareModule',
  'Vibration',
  'ImageLoader',
  'NativeAnimatedModule',
  'NativeAnimatedTurboModule',
  'ReanimatedModule',
  'RNGestureHandlerModule',
  'RNScreens',
  'RNCSafeAreaContext',
  'RNCAsyncStorage',
  'RNSVG',
  'ExpoConstants',
  'ExpoFontLoader',
  'ExpoHaptics',
  'ExpoImage',
  'ExpoLinearGradient',
  'ExpoLocalization',
  'ExpoClipboard',
  'ExpoDevice',
  'ExpoFileSystem',
  'ExpoSecureStore',
  'ExpoLocation',
  'ExpoApplication',
  'ExpoAsset',
  'ExpoBlur',
  'ExpoCrypto',
  'ExpoStatusBar',
  'ExpoSplashScreen',
  'ExpoSystemUI',
  'ExpoWebBrowser',
  'ExpoRouter',
  'RCTView',
  'RCTText',
  'RCTImageView',
  'RCTScrollView',
  'RCTSwitch',
  'RCTActivityIndicatorView',
  'RCTSinglelineTextInputView',
  'RCTMultilineTextInputView',
  'RNSScreen',
  'RNSScreenContainer',
  'RNSScreenStack',
  'RNCSafeAreaProvider',
  'RNCSafeAreaView',
  'RNSVGSvgView',
  'RNSVGPath',
  'RNSVGRect',
  'RNSVGCircle',
  'RNCMaskedView',
  'RNCWebView',
  'LottieAnimationView',
  'ExpoSQLite',
  'AIRMap',
  'BVLinearGradient',
  'RNSkia',
  'RNViewShot',
  'GorhomBottomSheet',
  'RNCViewPager',
  'RNDateTimePicker',
  'KeyboardController',
  'RCTVideo',
  'RNKeychainManager',
  'ExpoAuthSession',
  'RNPermissions',
  'RNFSManager',
  'RNSentry',
]);

/**
 * Curated compatibility registry of 145+ popular React Native, Expo, Swift/Apple,
 * and Android Compose/AndroidX libraries.
 */
export const COMPAT_LIBRARY_REGISTRY: readonly CompatLibraryEntry[] = [
  // -------------------------------------------------------------------------
  // Core React / React Native / Navigation (10)
  // -------------------------------------------------------------------------
  {
    name: 'react',
    platform: 'cross',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=18.0.0 <20.0.0',
    visualProof: true,
    category: 'core',
  },
  {
    name: 'react-dom',
    platform: 'cross',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=18.0.0 <20.0.0',
    visualProof: true,
    category: 'core',
  },
  {
    name: 'react-native',
    platform: 'rn',
    status: 'supported',
    implementationPct: 96,
    supportedVersions: '>=0.72.0 <0.82.0',
    visualProof: true,
    category: 'core',
  },
  {
    name: 'react-native-web',
    platform: 'cross',
    status: 'supported',
    implementationPct: 95,
    supportedVersions: '>=0.19.0 <1.0.0',
    visualProof: true,
    category: 'core',
  },
  {
    name: '@react-navigation/native',
    platform: 'rn',
    status: 'supported',
    implementationPct: 95,
    supportedVersions: '>=6.0.0 <8.0.0',
    visualProof: true,
    category: 'navigation',
  },
  {
    name: '@react-navigation/native-stack',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=6.0.0 <8.0.0',
    visualProof: true,
    category: 'navigation',
  },
  {
    name: '@react-navigation/bottom-tabs',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=6.0.0 <8.0.0',
    visualProof: true,
    category: 'navigation',
  },
  {
    name: '@react-navigation/drawer',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=6.0.0 <8.0.0',
    visualProof: true,
    category: 'navigation',
  },
  {
    name: '@react-navigation/elements',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=1.3.0 <3.0.0',
    visualProof: true,
    category: 'navigation',
  },
  {
    name: '@react-navigation/material-top-tabs',
    platform: 'rn',
    status: 'supported',
    implementationPct: 90,
    supportedVersions: '>=6.0.0 <8.0.0',
    visualProof: true,
    category: 'navigation',
  },

  // -------------------------------------------------------------------------
  // The 14 React Native Essentials (14)
  // -------------------------------------------------------------------------
  {
    name: 'react-native-safe-area-context',
    platform: 'rn',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=4.5.0 <6.0.0',
    visualProof: true,
    category: 'layout',
    essential: true,
  },
  {
    name: 'react-native-screens',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=3.25.0 <5.0.0',
    visualProof: true,
    category: 'navigation',
    essential: true,
  },
  {
    name: 'react-native-reanimated',
    platform: 'rn',
    status: 'supported',
    implementationPct: 90,
    supportedVersions: '>=3.6.0 <5.0.0',
    visualProof: true,
    category: 'animation',
    essential: true,
    missingNote: 'Shared element transitions and custom frame callbacks fall back to spring interpolation',
  },
  {
    name: 'react-native-worklets',
    platform: 'rn',
    status: 'supported',
    implementationPct: 88,
    supportedVersions: '>=0.4.0 <2.0.0',
    visualProof: true,
    category: 'animation',
    essential: true,
    aliases: ['react-native-worklets-core'],
    missingNote: 'Worklet JS closures execute synchronously on the deterministic frame thread in Zero-VM',
  },
  {
    name: '@react-native-async-storage/async-storage',
    platform: 'rn',
    status: 'partial',
    implementationPct: 95,
    supportedVersions: '>=1.19.0 <3.0.0',
    visualProof: false,
    category: 'storage',
    essential: true,
    missingNote: 'Backed by deterministic in-memory/file storage bridge in Zero-VM',
  },
  {
    name: 'react-native-gesture-handler',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=2.12.0 <3.0.0',
    visualProof: true,
    category: 'gestures',
    essential: true,
  },
  {
    name: 'react-native-svg',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=13.0.0 <16.0.0',
    visualProof: true,
    category: 'graphics',
    essential: true,
  },
  {
    name: '@react-native-community/netinfo',
    platform: 'rn',
    status: 'partial',
    implementationPct: 85,
    supportedVersions: '>=9.0.0 <12.0.0',
    visualProof: false,
    category: 'networking',
    essential: true,
    missingNote: 'Provides controllable online/offline/cellular network state simulation in Zero-VM',
  },
  {
    name: '@sentry/react-native',
    platform: 'rn',
    status: 'partial',
    implementationPct: 76,
    supportedVersions: '>=5.0.0 <7.0.0',
    visualProof: false,
    category: 'observability',
    essential: true,
    missingNote: 'JS init, breadcrumbs, captureException/captureMessage & ErrorBoundary wrap work with QA event capture; native minidump/dSYM crash handlers require native verify',
  },
  {
    name: 'react-native-webview',
    platform: 'rn',
    status: 'partial',
    implementationPct: 82,
    supportedVersions: '>=13.0.0 <14.0.0',
    visualProof: true,
    category: 'web',
    essential: true,
    missingNote: 'Renders host WebView node with uri/html, injectedJavaScript, postMessage/onMessage & nav history; full WKWebView cookies require native verify',
  },
  {
    name: 'react-native-get-random-values',
    platform: 'rn',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=1.9.0 <2.0.0',
    visualProof: false,
    category: 'crypto',
    essential: true,
  },
  {
    name: '@react-native-masked-view/masked-view',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=0.3.0 <1.0.0',
    visualProof: true,
    category: 'graphics',
    essential: true,
  },
  {
    name: '@react-native-community/datetimepicker',
    platform: 'rn',
    status: 'partial',
    implementationPct: 84,
    supportedVersions: '>=7.0.0 <9.0.0',
    visualProof: true,
    category: 'ui',
    essential: true,
    missingNote: 'Accessible date/time picker control with min/max clamping and onChange; native wheel spinner uses deterministic control',
  },
  {
    name: 'react-native-keyboard-controller',
    platform: 'rn',
    status: 'supported',
    implementationPct: 90,
    supportedVersions: '>=1.11.0 <2.0.0',
    visualProof: true,
    category: 'input',
    essential: true,
    missingNote: 'Driven by OpenPeach VirtualKeyboard frame metrics, useKeyboardHandler & keyboard-avoidance engine',
  },

  // -------------------------------------------------------------------------
  // Expo Ecosystem Modules (45+)
  // -------------------------------------------------------------------------
  {
    name: 'expo',
    platform: 'rn',
    status: 'supported',
    implementationPct: 95,
    supportedVersions: '>=50.0.0 <54.0.0',
    visualProof: true,
    category: 'expo-core',
  },
  {
    name: 'expo-router',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=3.0.0 <5.0.0',
    visualProof: true,
    category: 'navigation',
  },
  {
    name: 'expo-status-bar',
    platform: 'rn',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=1.11.0 <3.0.0',
    visualProof: true,
    category: 'ui',
  },
  {
    name: 'expo-constants',
    platform: 'rn',
    status: 'supported',
    implementationPct: 96,
    supportedVersions: '>=15.0.0 <18.0.0',
    visualProof: false,
    category: 'device',
  },
  {
    name: 'expo-font',
    platform: 'rn',
    status: 'supported',
    implementationPct: 98,
    supportedVersions: '>=11.0.0 <14.0.0',
    visualProof: true,
    category: 'typography',
  },
  {
    name: 'expo-image',
    platform: 'rn',
    status: 'supported',
    implementationPct: 95,
    supportedVersions: '>=1.10.0 <3.0.0',
    visualProof: true,
    category: 'media',
  },
  {
    name: 'expo-linear-gradient',
    platform: 'rn',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: true,
    category: 'graphics',
  },
  {
    name: 'expo-blur',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: true,
    category: 'graphics',
  },
  {
    name: 'expo-glass-effect',
    platform: 'rn',
    status: 'supported',
    implementationPct: 96,
    supportedVersions: '>=0.1.0 <2.0.0',
    visualProof: true,
    category: 'graphics',
  },
  {
    name: 'expo-symbols',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=0.1.0 <2.0.0',
    visualProof: true,
    category: 'graphics',
  },
  {
    name: 'expo-asset',
    platform: 'rn',
    status: 'supported',
    implementationPct: 95,
    supportedVersions: '>=9.0.0 <12.0.0',
    visualProof: true,
    category: 'assets',
  },
  {
    name: 'expo-splash-screen',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=0.26.0 <1.0.0',
    visualProof: true,
    category: 'lifecycle',
  },
  {
    name: 'expo-system-ui',
    platform: 'rn',
    status: 'supported',
    implementationPct: 95,
    supportedVersions: '>=2.9.0 <5.0.0',
    visualProof: true,
    category: 'ui',
  },
  {
    name: 'expo-navigation-bar',
    platform: 'rn',
    status: 'supported',
    implementationPct: 90,
    supportedVersions: '>=3.0.0 <5.0.0',
    visualProof: true,
    category: 'ui',
  },
  {
    name: 'expo-linking',
    platform: 'rn',
    status: 'partial',
    implementationPct: 90,
    supportedVersions: '>=6.0.0 <8.0.0',
    visualProof: false,
    category: 'navigation',
    missingNote: 'Deep links are simulated via OpenPeach OS event dispatcher in Zero-VM',
  },
  {
    name: 'expo-haptics',
    platform: 'rn',
    status: 'partial',
    implementationPct: 85,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Haptic triggers are recorded as deterministic telemetry events in headless mode',
  },
  {
    name: 'expo-clipboard',
    platform: 'rn',
    status: 'partial',
    implementationPct: 90,
    supportedVersions: '>=5.0.0 <8.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Uses isolated in-memory clipboard store in Zero-VM',
  },
  {
    name: 'expo-device',
    platform: 'rn',
    status: 'partial',
    implementationPct: 92,
    supportedVersions: '>=5.0.0 <8.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Populated directly from active OpenPeach calibrated device preset',
  },
  {
    name: 'expo-application',
    platform: 'rn',
    status: 'partial',
    implementationPct: 88,
    supportedVersions: '>=5.0.0 <7.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Reads app metadata from app.json / Info.plist',
  },
  {
    name: 'expo-localization',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=14.0.0 <17.0.0',
    visualProof: true,
    category: 'i18n',
  },
  {
    name: 'expo-file-system',
    platform: 'rn',
    status: 'partial',
    implementationPct: 85,
    supportedVersions: '>=16.0.0 <19.0.0',
    visualProof: false,
    category: 'storage',
    missingNote: 'Sandboxed virtual filesystem backed by temp/local storage',
  },
  {
    name: 'expo-secure-store',
    platform: 'rn',
    status: 'partial',
    implementationPct: 82,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'security',
    missingNote: 'In-memory key-value shim; hardware Keychain/Keystore requires native verify',
  },
  {
    name: 'expo-location',
    platform: 'rn',
    status: 'partial',
    implementationPct: 78,
    supportedVersions: '>=16.0.0 <19.0.0',
    visualProof: false,
    category: 'sensors',
    missingNote: 'Simulated coordinates via OpenPeach OS event injection; background geofencing requires native',
  },
  {
    name: 'expo-image-picker',
    platform: 'rn',
    status: 'partial',
    implementationPct: 75,
    supportedVersions: '>=14.0.0 <17.0.0',
    visualProof: false,
    category: 'media',
    missingNote: 'Returns fixture/mocked media URIs in Zero-VM; real PhotosUI picker requires native',
  },
  {
    name: 'expo-media-library',
    platform: 'rn',
    status: 'light',
    implementationPct: 55,
    supportedVersions: '>=15.0.0 <18.0.0',
    visualProof: false,
    category: 'media',
    missingNote: 'Stubbed album listing and asset creation; full PHPhotoLibrary access requires native',
  },
  {
    name: 'expo-document-picker',
    platform: 'rn',
    status: 'light',
    implementationPct: 60,
    supportedVersions: '>=11.0.0 <14.0.0',
    visualProof: false,
    category: 'storage',
    missingNote: 'Mock file picker selection in Zero-VM',
  },
  {
    name: 'expo-sharing',
    platform: 'rn',
    status: 'light',
    implementationPct: 65,
    supportedVersions: '>=11.0.0 <14.0.0',
    visualProof: false,
    category: 'social',
    missingNote: 'Records share intent payloads without presenting OS share sheet',
  },
  {
    name: 'expo-web-browser',
    platform: 'rn',
    status: 'partial',
    implementationPct: 78,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'web',
    missingNote: 'Simulates OAuth redirect completion in Zero-VM',
  },
  {
    name: 'expo-auth-session',
    platform: 'rn',
    status: 'partial',
    implementationPct: 84,
    supportedVersions: '>=5.0.0 <7.0.0',
    visualProof: false,
    category: 'auth',
    missingNote: 'makeRedirectUri, AuthRequest real SHA-256 PKCE & useAuthRequest work natively; interactive ASWebAuthenticationSession uses deterministic QA redirect',
  },
  {
    name: 'expo-crypto',
    platform: 'rn',
    status: 'supported',
    implementationPct: 98,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'crypto',
  },
  {
    name: 'expo-keep-awake',
    platform: 'rn',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'device',
  },
  {
    name: 'expo-screen-orientation',
    platform: 'rn',
    status: 'partial',
    implementationPct: 85,
    supportedVersions: '>=6.0.0 <9.0.0',
    visualProof: true,
    category: 'device',
    missingNote: 'Integrates with OpenPeach viewport orientation state',
  },
  {
    name: 'expo-brightness',
    platform: 'rn',
    status: 'light',
    implementationPct: 60,
    supportedVersions: '>=11.0.0 <14.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Simulated brightness state in Zero-VM',
  },
  {
    name: 'expo-battery',
    platform: 'rn',
    status: 'light',
    implementationPct: 65,
    supportedVersions: '>=7.0.0 <10.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Configurable mock battery level and charging state',
  },
  {
    name: 'expo-network',
    platform: 'rn',
    status: 'partial',
    implementationPct: 82,
    supportedVersions: '>=5.0.0 <8.0.0',
    visualProof: false,
    category: 'networking',
    missingNote: 'Deterministic network status shim',
  },
  {
    name: 'expo-sensors',
    platform: 'rn',
    status: 'light',
    implementationPct: 50,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'sensors',
    missingNote: 'Accelerometer/Gyroscope/Magnetometer emit programmable fixture streams',
  },
  {
    name: 'expo-audio',
    platform: 'rn',
    status: 'supported',
    implementationPct: 90,
    supportedVersions: '>=0.3.0 <2.0.0',
    visualProof: true,
    category: 'media',
  },
  {
    name: 'expo-av',
    platform: 'rn',
    status: 'light',
    implementationPct: 55,
    supportedVersions: '>=13.0.0 <16.0.0',
    visualProof: false,
    category: 'media',
    missingNote: 'Video poster frame & state callbacks simulated; hardware codec playback requires native',
    replacement: 'expo-video',
  },
  {
    name: 'expo-video',
    platform: 'rn',
    status: 'partial',
    implementationPct: 70,
    supportedVersions: '>=1.0.0 <3.0.0',
    visualProof: true,
    category: 'media',
    missingNote: 'Renders video container & timeline state; AVPlayer/ExoPlayer decoding requires native verify',
  },
  {
    name: 'expo-sqlite',
    platform: 'rn',
    status: 'supported',
    implementationPct: 95,
    supportedVersions: '>=13.0.0 <16.0.0',
    visualProof: false,
    category: 'storage',
    missingNote: 'Backed by real Bun bun:sqlite engine with full SQL, prepared statements, and transactions',
  },
  {
    name: 'expo-store-review',
    platform: 'rn',
    status: 'light',
    implementationPct: 70,
    supportedVersions: '>=6.0.0 <9.0.0',
    visualProof: false,
    category: 'monetization',
    missingNote: 'Logs review prompt requests in headless mode',
  },
  {
    name: 'expo-updates',
    platform: 'rn',
    status: 'light',
    implementationPct: 50,
    supportedVersions: '>=0.24.0 <1.0.0',
    visualProof: false,
    category: 'lifecycle',
    missingNote: 'OTA manifest checks return embedded bundle state in Zero-VM',
  },
  {
    name: 'expo-contacts',
    platform: 'rn',
    status: 'light',
    implementationPct: 50,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Returns fixture contacts in Zero-VM',
  },
  {
    name: 'expo-calendar',
    platform: 'rn',
    status: 'light',
    implementationPct: 50,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'In-memory calendar event shim in Zero-VM',
  },
  {
    name: 'expo-mail-composer',
    platform: 'rn',
    status: 'light',
    implementationPct: 60,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'social',
    missingNote: 'Captures composed mail payload without native Mail UI',
  },
  {
    name: 'expo-sms',
    platform: 'rn',
    status: 'light',
    implementationPct: 60,
    supportedVersions: '>=11.0.0 <14.0.0',
    visualProof: false,
    category: 'social',
    missingNote: 'Captures SMS payload without native Messages UI',
  },
  {
    name: 'expo-print',
    platform: 'rn',
    status: 'light',
    implementationPct: 55,
    supportedVersions: '>=12.0.0 <15.0.0',
    visualProof: false,
    category: 'document',
    missingNote: 'HTML print jobs are stubbed in Zero-VM',
  },
  {
    name: 'expo-speech',
    platform: 'rn',
    status: 'light',
    implementationPct: 60,
    supportedVersions: '>=11.0.0 <14.0.0',
    visualProof: false,
    category: 'accessibility',
    missingNote: 'Speech synthesis callbacks fire deterministically without audio output',
  },
  {
    name: 'expo-camera',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 15,
    supportedVersions: '>=14.0.0 <17.0.0',
    visualProof: false,
    category: 'hardware',
    missingNote: 'Requires hardware AVFoundation / CameraX pipeline; verify with --native or add openpeach.config.ts view stub',
  },
  {
    name: 'expo-barcode-scanner',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 10,
    supportedVersions: '>=12.0.0 <14.0.0',
    visualProof: false,
    category: 'hardware',
    missingNote: 'Deprecated hardware camera scanner; requires native verification',
    replacement: 'expo-camera',
  },
  {
    name: 'expo-local-authentication',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=13.0.0 <16.0.0',
    visualProof: true,
    category: 'security',
  },
  {
    name: 'expo-notifications',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 25,
    supportedVersions: '>=0.27.0 <1.0.0',
    visualProof: false,
    category: 'notifications',
    missingNote: 'APNs/FCM push delivery requires native simulator or device verification',
  },
  {
    name: 'expo-gl',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 10,
    supportedVersions: '>=13.0.0 <16.0.0',
    visualProof: false,
    category: 'graphics',
    missingNote: 'Raw OpenGL ES / EXGL context requires native GPU verification',
    replacement: '@shopify/react-native-skia',
  },
  {
    name: '@expo/vector-icons',
    platform: 'rn',
    status: 'supported',
    implementationPct: 96,
    supportedVersions: '>=13.0.0 <15.0.0',
    visualProof: true,
    category: 'graphics',
  },

  // -------------------------------------------------------------------------
  // Popular React Native Community & Commercial Libraries (45+)
  // -------------------------------------------------------------------------
  {
    name: 'lottie-react-native',
    platform: 'rn',
    status: 'supported',
    implementationPct: 90,
    supportedVersions: '>=6.0.0 <8.0.0',
    visualProof: true,
    category: 'animation',
    missingNote: 'Parses Lottie JSON vector layers/shapes & frame progress into VectorDrawList rendered by Skia with play/pause/reset',
  },
  {
    name: '@shopify/flash-list',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=1.6.0 <3.0.0',
    visualProof: true,
    category: 'lists',
  },
  {
    name: 'react-native-mmkv',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=2.11.0 <4.0.0',
    visualProof: false,
    category: 'storage',
    missingNote: 'Synchronous key-value storage backed by in-memory map in Zero-VM',
  },
  {
    name: 'react-native-maps',
    platform: 'rn',
    status: 'supported',
    implementationPct: 86,
    supportedVersions: '>=1.10.0 <2.0.0',
    visualProof: true,
    category: 'maps',
    missingNote: 'Emits mapRegion compatible with OpenPeach map-renderer plus projected Marker/Callout/Polyline/Polygon/Circle overlays; native MapKit tiles require native verify',
  },
  {
    name: 'react-native-pager-view',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=6.2.0 <7.0.0',
    visualProof: true,
    category: 'navigation',
  },
  {
    name: 'react-native-keychain',
    platform: 'rn',
    status: 'partial',
    implementationPct: 82,
    supportedVersions: '>=8.1.0 <10.0.0',
    visualProof: false,
    category: 'security',
    missingNote: 'In-memory session keychain (generic & internet credentials); Secure Enclave biometric gates require native verify',
  },
  {
    name: 'react-native-skia',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=1.0.0 <2.0.0',
    visualProof: true,
    category: 'graphics',
    aliases: ['@shopify/react-native-skia'],
  },
  {
    name: 'react-native-video',
    platform: 'rn',
    status: 'partial',
    implementationPct: 78,
    supportedVersions: '>=5.2.0 <7.0.0',
    visualProof: true,
    category: 'media',
    missingNote: 'Deterministic timeline player with onLoad/onProgress/onEnd/seek/paused/muted; DRM/HLS hardware codecs require native verify',
  },
  {
    name: 'react-native-vision-camera',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 10,
    supportedVersions: '>=3.6.0 <5.0.0',
    visualProof: false,
    category: 'hardware',
    missingNote: 'Requires hardware camera frame processors (AVCaptureSession / Camera2); use native verify or stub',
  },
  {
    name: '@react-native-firebase/app',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 20,
    supportedVersions: '>=18.0.0 <22.0.0',
    visualProof: false,
    category: 'firebase',
    missingNote: 'Native Firebase iOS/Android SDK binary required; stub in openpeach.config.ts or run native verify',
  },
  {
    name: '@react-native-firebase/analytics',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 20,
    supportedVersions: '>=18.0.0 <22.0.0',
    visualProof: false,
    category: 'firebase',
    missingNote: 'Native Firebase Analytics SDK required for telemetry pipeline',
  },
  {
    name: '@react-native-firebase/auth',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 20,
    supportedVersions: '>=18.0.0 <22.0.0',
    visualProof: false,
    category: 'firebase',
    missingNote: 'Native Firebase Auth SDK required; mock auth state via openpeach.config.ts for UI testing',
  },
  {
    name: '@react-native-firebase/firestore',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 20,
    supportedVersions: '>=18.0.0 <22.0.0',
    visualProof: false,
    category: 'firebase',
    missingNote: 'Native Firestore gRPC/C++ SDK required',
  },
  {
    name: '@react-native-firebase/messaging',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 15,
    supportedVersions: '>=18.0.0 <22.0.0',
    visualProof: false,
    category: 'firebase',
    missingNote: 'Native FCM/APNs push messaging requires native device/simulator verification',
  },
  {
    name: '@react-native-firebase/crashlytics',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 15,
    supportedVersions: '>=18.0.0 <22.0.0',
    visualProof: false,
    category: 'firebase',
    missingNote: 'Native crash reporting binary required',
  },
  {
    name: '@react-native-firebase/storage',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 20,
    supportedVersions: '>=18.0.0 <22.0.0',
    visualProof: false,
    category: 'firebase',
    missingNote: 'Native Firebase Storage SDK required',
  },
  {
    name: 'react-native-ble-plx',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 10,
    supportedVersions: '>=3.0.0 <4.0.0',
    visualProof: false,
    category: 'hardware',
    missingNote: 'Requires CoreBluetooth / Android BLE radio hardware',
  },
  {
    name: 'react-native-purchases',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 15,
    supportedVersions: '>=7.0.0 <9.0.0',
    visualProof: false,
    category: 'monetization',
    missingNote: 'RevenueCat wraps StoreKit / Google Play Billing; stub entitlements for Zero-VM UI checks',
  },
  {
    name: 'react-native-haptic-feedback',
    platform: 'rn',
    status: 'partial',
    implementationPct: 85,
    supportedVersions: '>=2.2.0 <3.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Haptic trigger calls logged deterministically in Zero-VM',
  },
  {
    name: 'react-native-permissions',
    platform: 'rn',
    status: 'partial',
    implementationPct: 85,
    supportedVersions: '>=4.0.0 <6.0.0',
    visualProof: false,
    category: 'security',
    missingNote: 'Stateful check/request/openSettings integrated with OpenPeach OS privacy grant/revoke state',
  },
  {
    name: 'react-native-device-info',
    platform: 'rn',
    status: 'partial',
    implementationPct: 88,
    supportedVersions: '>=10.0.0 <15.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Maps model, notch/Dynamic Island, scale & OS metadata from active OpenPeach device preset',
  },
  {
    name: 'react-native-fs',
    platform: 'rn',
    status: 'partial',
    implementationPct: 85,
    supportedVersions: '>=2.20.0 <3.0.0',
    visualProof: false,
    category: 'storage',
    aliases: ['@dr.pogodin/react-native-fs'],
    missingNote: 'Sandboxed virtual filesystem with readFile/writeFile/exists/mkdir/unlink/readdir/hash in Zero-VM',
  },
  {
    name: 'react-native-share',
    platform: 'rn',
    status: 'light',
    implementationPct: 60,
    supportedVersions: '>=10.0.0 <13.0.0',
    visualProof: false,
    category: 'social',
    missingNote: 'Captures share intents in headless mode without OS activity sheet',
  },
  {
    name: 'react-native-image-picker',
    platform: 'rn',
    status: 'partial',
    implementationPct: 72,
    supportedVersions: '>=7.0.0 <9.0.0',
    visualProof: false,
    category: 'media',
    missingNote: 'Mock image/library asset selection in Zero-VM',
  },
  {
    name: 'react-native-document-picker',
    platform: 'rn',
    status: 'light',
    implementationPct: 60,
    supportedVersions: '>=9.0.0 <10.0.0',
    visualProof: false,
    category: 'storage',
    aliases: ['@react-native-documents/picker'],
    missingNote: 'Mock document selection callback in Zero-VM',
  },
  {
    name: 'react-native-linear-gradient',
    platform: 'rn',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=2.8.0 <3.0.0',
    visualProof: true,
    category: 'graphics',
  },
  {
    name: 'react-native-fast-image',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=8.6.0 <9.0.0',
    visualProof: true,
    category: 'media',
    aliases: ['@d11/react-native-fast-image'],
  },
  {
    name: '@gorhom/bottom-sheet',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=4.6.0 <6.0.0',
    visualProof: true,
    category: 'ui',
  },
  {
    name: 'react-native-bootsplash',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=5.0.0 <7.0.0',
    visualProof: true,
    category: 'lifecycle',
  },
  {
    name: 'react-native-localize',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=3.0.0 <4.0.0',
    visualProof: false,
    category: 'i18n',
  },
  {
    name: 'react-native-orientation-locker',
    platform: 'rn',
    status: 'partial',
    implementationPct: 80,
    supportedVersions: '>=1.6.0 <2.0.0',
    visualProof: true,
    category: 'device',
    missingNote: 'Controls OpenPeach simulator orientation state',
  },
  {
    name: 'react-native-sound',
    platform: 'rn',
    status: 'light',
    implementationPct: 50,
    supportedVersions: '>=0.11.2 <1.0.0',
    visualProof: false,
    category: 'media',
    missingNote: 'Headless audio playback shim without hardware speaker output',
  },
  {
    name: 'react-native-track-player',
    platform: 'rn',
    status: 'light',
    implementationPct: 55,
    supportedVersions: '>=4.0.0 <5.0.0',
    visualProof: false,
    category: 'media',
    missingNote: 'Playback queue & state machine simulated; lock-screen Now Playing requires native verify',
  },
  {
    name: 'react-native-webrtc',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 10,
    supportedVersions: '>=118.0.0 <130.0.0',
    visualProof: false,
    category: 'networking',
    missingNote: 'Requires native libwebrtc media capture and ICE/DTLS engine',
  },
  {
    name: 'react-native-biometrics',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 15,
    supportedVersions: '>=3.0.0 <4.0.0',
    visualProof: false,
    category: 'security',
    missingNote: 'Requires Secure Enclave / BiometricPrompt hardware',
  },
  {
    name: 'react-native-nfc-manager',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 5,
    supportedVersions: '>=3.14.0 <4.0.0',
    visualProof: false,
    category: 'hardware',
    missingNote: 'Requires physical CoreNFC / Android NFC reader hardware',
  },
  {
    name: 'react-native-iap',
    platform: 'rn',
    status: 'unsupported',
    implementationPct: 15,
    supportedVersions: '>=12.0.0 <14.0.0',
    visualProof: false,
    category: 'monetization',
    missingNote: 'StoreKit / Play Billing native payment sheets require native simulator or device',
  },
  {
    name: 'react-native-pdf',
    platform: 'rn',
    status: 'light',
    implementationPct: 55,
    supportedVersions: '>=6.7.0 <7.0.0',
    visualProof: false,
    category: 'document',
    missingNote: 'PDFKit / PdfRenderer page rasterization requires native verify for pixel fidelity',
  },
  {
    name: 'react-native-qrcode-svg',
    platform: 'rn',
    status: 'supported',
    implementationPct: 98,
    supportedVersions: '>=6.2.0 <7.0.0',
    visualProof: true,
    category: 'graphics',
  },
  {
    name: 'react-native-blur',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=4.3.0 <5.0.0',
    visualProof: true,
    category: 'graphics',
    aliases: ['@react-native-community/blur'],
  },
  {
    name: 'react-native-shimmer',
    platform: 'rn',
    status: 'supported',
    implementationPct: 95,
    supportedVersions: '>=0.6.0 <2.0.0',
    visualProof: true,
    category: 'ui',
    aliases: ['react-native-shimmer-placeholder'],
  },
  {
    name: 'react-native-toast-message',
    platform: 'rn',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=2.1.0 <3.0.0',
    visualProof: true,
    category: 'ui',
  },
  {
    name: 'react-native-modal',
    platform: 'rn',
    status: 'supported',
    implementationPct: 96,
    supportedVersions: '>=13.0.0 <15.0.0',
    visualProof: true,
    category: 'ui',
  },
  {
    name: 'react-native-reanimated-carousel',
    platform: 'rn',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=3.5.0 <5.0.0',
    visualProof: true,
    category: 'ui',
  },
  {
    name: 'react-native-vector-icons',
    platform: 'rn',
    status: 'supported',
    implementationPct: 95,
    supportedVersions: '>=10.0.0 <11.0.0',
    visualProof: true,
    category: 'graphics',
  },
  {
    name: '@react-native-clipboard/clipboard',
    platform: 'rn',
    status: 'partial',
    implementationPct: 90,
    supportedVersions: '>=1.13.0 <2.0.0',
    visualProof: false,
    category: 'device',
    missingNote: 'Isolated in-memory clipboard bridge in Zero-VM',
  },
  {
    name: '@react-native-community/slider',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=4.4.0 <5.0.0',
    visualProof: true,
    category: 'ui',
  },
  {
    name: 'react-native-tab-view',
    platform: 'rn',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=3.5.0 <5.0.0',
    visualProof: true,
    category: 'navigation',
  },
  {
    name: 'react-native-url-polyfill',
    platform: 'rn',
    status: 'supported',
    implementationPct: 100,
    supportedVersions: '>=2.0.0 <3.0.0',
    visualProof: false,
    category: 'polyfill',
  },

  // -------------------------------------------------------------------------
  // Swift / Apple Frameworks (38 modules)
  // -------------------------------------------------------------------------
  {
    name: 'SwiftUI',
    platform: 'ios',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: 'iOS 15-27',
    visualProof: true,
    category: 'apple-ui',
  },
  {
    name: 'UIKit',
    platform: 'ios',
    status: 'partial',
    implementationPct: 84,
    supportedVersions: 'iOS 15-27',
    visualProof: true,
    category: 'apple-ui',
    missingNote: 'Core views, navigation, tables, collections & layout covered; advanced UIKit dynamics require native',
  },
  {
    name: 'Foundation',
    platform: 'ios',
    status: 'supported',
    implementationPct: 98,
    supportedVersions: 'Swift 5.9-6.2',
    visualProof: false,
    category: 'apple-core',
  },
  {
    name: 'CoreFoundation',
    platform: 'ios',
    status: 'supported',
    implementationPct: 95,
    visualProof: false,
    category: 'apple-core',
  },
  {
    name: 'CoreGraphics',
    platform: 'ios',
    status: 'supported',
    implementationPct: 92,
    visualProof: true,
    category: 'apple-graphics',
  },
  {
    name: 'QuartzCore',
    platform: 'ios',
    status: 'supported',
    implementationPct: 90,
    visualProof: true,
    category: 'apple-graphics',
  },
  {
    name: 'CoreText',
    platform: 'ios',
    status: 'supported',
    implementationPct: 94,
    visualProof: true,
    category: 'apple-typography',
  },
  {
    name: 'Combine',
    platform: 'ios',
    status: 'supported',
    implementationPct: 92,
    visualProof: false,
    category: 'apple-reactive',
  },
  {
    name: 'Observation',
    platform: 'ios',
    status: 'supported',
    implementationPct: 96,
    visualProof: false,
    category: 'apple-reactive',
  },
  {
    name: 'SwiftData',
    platform: 'ios',
    status: 'partial',
    implementationPct: 78,
    visualProof: false,
    category: 'apple-storage',
    missingNote: 'In-memory & SQLite model container supported in OpenPeachSDK; CloudKit sync requires native',
  },
  {
    name: 'Charts',
    platform: 'ios',
    status: 'supported',
    implementationPct: 88,
    visualProof: true,
    category: 'apple-ui',
  },
  {
    name: 'MapKit',
    platform: 'ios',
    status: 'partial',
    implementationPct: 75,
    visualProof: true,
    category: 'apple-maps',
    missingNote: 'Map coordinate region & annotations rendered in OpenPeachSDK; 3D Look Around requires native',
  },
  {
    name: 'CoreLocation',
    platform: 'ios',
    status: 'partial',
    implementationPct: 80,
    visualProof: false,
    category: 'apple-sensors',
    missingNote: 'Driven by simulated GPS coordinates in Zero-VM',
  },
  {
    name: 'AVKit',
    platform: 'ios',
    status: 'partial',
    implementationPct: 70,
    visualProof: true,
    category: 'apple-media',
    missingNote: 'VideoPlayer layout & controls bridged; hardware video decoding requires native',
  },
  {
    name: 'PhotosUI',
    platform: 'ios',
    status: 'partial',
    implementationPct: 72,
    visualProof: false,
    category: 'apple-media',
    missingNote: 'PhotosPicker bridged with fixture media items in Zero-VM',
  },
  {
    name: 'CoreMotion',
    platform: 'ios',
    status: 'light',
    implementationPct: 60,
    visualProof: false,
    category: 'apple-sensors',
    missingNote: 'Motion manager provides synthetic telemetry in Zero-VM',
  },
  {
    name: 'WebKit',
    platform: 'ios',
    status: 'partial',
    implementationPct: 72,
    visualProof: true,
    category: 'apple-web',
    missingNote: 'WKWebView layout & navigation callbacks bridged; native WebKit JS engine requires native verify',
  },
  {
    name: 'SafariServices',
    platform: 'ios',
    status: 'light',
    implementationPct: 60,
    visualProof: false,
    category: 'apple-web',
    missingNote: 'SFSafariViewController presentation simulated in Zero-VM',
  },
  {
    name: 'CryptoKit',
    platform: 'ios',
    status: 'supported',
    implementationPct: 90,
    visualProof: false,
    category: 'apple-security',
  },
  {
    name: 'OSLog',
    platform: 'ios',
    status: 'supported',
    implementationPct: 95,
    visualProof: false,
    category: 'apple-core',
  },
  {
    name: 'Security',
    platform: 'ios',
    status: 'partial',
    implementationPct: 70,
    visualProof: false,
    category: 'apple-security',
    missingNote: 'Keychain SecItem APIs run against ephemeral store; Secure Enclave requires native',
  },
  {
    name: 'Network',
    platform: 'ios',
    status: 'partial',
    implementationPct: 72,
    visualProof: false,
    category: 'apple-networking',
    missingNote: 'NWPathMonitor bridged to deterministic network state',
  },
  {
    name: 'AuthenticationServices',
    platform: 'ios',
    status: 'light',
    implementationPct: 55,
    visualProof: false,
    category: 'apple-auth',
    missingNote: 'Sign in with Apple / Passkeys require native simulator verification',
  },
  {
    name: 'TipKit',
    platform: 'ios',
    status: 'partial',
    implementationPct: 75,
    visualProof: true,
    category: 'apple-ui',
    missingNote: 'Inline & popover tip views render in OpenPeachSDK',
  },
  {
    name: 'AppIntents',
    platform: 'ios',
    status: 'light',
    implementationPct: 45,
    visualProof: false,
    category: 'apple-system',
    missingNote: 'Intent definitions compile; Siri/Shortcuts integration requires native OS',
  },
  {
    name: 'CoreImage',
    platform: 'ios',
    status: 'partial',
    implementationPct: 65,
    visualProof: true,
    category: 'apple-graphics',
    missingNote: 'Common blur/color filters mapped to Skia ImageFilter; custom CIKernels require native',
  },
  {
    name: 'AVFoundation',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 20,
    visualProof: false,
    category: 'apple-media',
    missingNote: 'Hardware camera capture sessions & AVAssetExportSession require native macOS/iOS simulator',
  },
  {
    name: 'CoreBluetooth',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 15,
    visualProof: false,
    category: 'apple-hardware',
    missingNote: 'Requires Bluetooth LE radio / CoreBluetooth stack',
  },
  {
    name: 'LocalAuthentication',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 25,
    visualProof: false,
    category: 'apple-security',
    missingNote: 'FaceID / TouchID LAContext requires native simulator enrollment',
  },
  {
    name: 'UserNotifications',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 25,
    visualProof: false,
    category: 'apple-notifications',
    missingNote: 'UNUserNotificationCenter remote push requires native simulator or device',
  },
  {
    name: 'StoreKit',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 15,
    visualProof: false,
    category: 'apple-monetization',
    missingNote: 'StoreKit 1/2 transaction sheets require Xcode StoreKit Testing configuration',
  },
  {
    name: 'HealthKit',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 10,
    visualProof: false,
    category: 'apple-health',
    missingNote: 'Requires iOS HealthKit daemon and entitlements',
  },
  {
    name: 'ARKit',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 5,
    visualProof: false,
    category: 'apple-ar',
    missingNote: 'Requires device camera, LiDAR, and ARKit tracking hardware',
  },
  {
    name: 'RealityKit',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 5,
    visualProof: false,
    category: 'apple-ar',
    missingNote: 'Requires Metal 3D RealityKit runtime on Apple hardware',
  },
  {
    name: 'Metal',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 10,
    visualProof: false,
    category: 'apple-graphics',
    missingNote: 'Low-level MTLDevice / MSL shaders require native Apple GPU verification',
  },
  {
    name: 'CoreML',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 10,
    visualProof: false,
    category: 'apple-ml',
    missingNote: 'Compiled .mlmodelc / Neural Engine execution requires native macOS/iOS runtime',
  },
  {
    name: 'Vision',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 10,
    visualProof: false,
    category: 'apple-ml',
    missingNote: 'VNImageRequestHandler OCR/face detection requires native Apple runtime',
  },
  {
    name: 'CoreNFC',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 5,
    visualProof: false,
    category: 'apple-hardware',
    missingNote: 'Requires physical iPhone NFC hardware',
  },
  {
    name: 'WidgetKit',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 20,
    visualProof: false,
    category: 'apple-system',
    missingNote: 'Widget extension timeline host requires native iOS simulator',
  },
  {
    name: 'ActivityKit',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 15,
    visualProof: false,
    category: 'apple-system',
    missingNote: 'Live Activities & Dynamic Island push updates require native iOS runtime',
  },
  {
    name: 'CloudKit',
    platform: 'ios',
    status: 'unsupported',
    implementationPct: 15,
    visualProof: false,
    category: 'apple-storage',
    missingNote: 'Requires signed iCloud container entitlements',
  },
  {
    name: 'Contacts',
    platform: 'ios',
    status: 'light',
    implementationPct: 45,
    visualProof: false,
    category: 'apple-device',
    missingNote: 'CNContactStore runs against synthetic fixtures in Zero-VM',
  },
  {
    name: 'EventKit',
    platform: 'ios',
    status: 'light',
    implementationPct: 45,
    visualProof: false,
    category: 'apple-device',
    missingNote: 'EKEventStore runs against synthetic fixtures in Zero-VM',
  },
  {
    name: 'Photos',
    platform: 'ios',
    status: 'light',
    implementationPct: 40,
    visualProof: false,
    category: 'apple-media',
    missingNote: 'PHPhotoLibrary asset queries require native verify for real library data',
  },

  // -------------------------------------------------------------------------
  // Android Compose / AndroidX Libraries (24 modules)
  // -------------------------------------------------------------------------
  {
    name: 'androidx.compose.ui',
    platform: 'android',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=1.5.0 <2.0.0',
    visualProof: true,
    category: 'android-ui',
  },
  {
    name: 'androidx.compose.foundation',
    platform: 'android',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=1.5.0 <2.0.0',
    visualProof: true,
    category: 'android-ui',
  },
  {
    name: 'androidx.compose.material3',
    platform: 'android',
    status: 'supported',
    implementationPct: 90,
    supportedVersions: '>=1.1.0 <2.0.0',
    visualProof: true,
    category: 'android-ui',
  },
  {
    name: 'androidx.compose.material',
    platform: 'android',
    status: 'supported',
    implementationPct: 88,
    supportedVersions: '>=1.5.0 <2.0.0',
    visualProof: true,
    category: 'android-ui',
  },
  {
    name: 'androidx.compose.runtime',
    platform: 'android',
    status: 'supported',
    implementationPct: 96,
    supportedVersions: '>=1.5.0 <2.0.0',
    visualProof: false,
    category: 'android-core',
  },
  {
    name: 'androidx.compose.animation',
    platform: 'android',
    status: 'supported',
    implementationPct: 88,
    supportedVersions: '>=1.5.0 <2.0.0',
    visualProof: true,
    category: 'android-animation',
  },
  {
    name: 'androidx.navigation.compose',
    platform: 'android',
    status: 'supported',
    implementationPct: 88,
    supportedVersions: '>=2.7.0 <3.0.0',
    visualProof: true,
    category: 'android-navigation',
  },
  {
    name: 'androidx.activity.compose',
    platform: 'android',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=1.8.0 <2.0.0',
    visualProof: true,
    category: 'android-core',
  },
  {
    name: 'androidx.lifecycle.viewmodel',
    platform: 'android',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=2.6.0 <3.0.0',
    visualProof: false,
    category: 'android-architecture',
  },
  {
    name: 'androidx.lifecycle.runtime',
    platform: 'android',
    status: 'supported',
    implementationPct: 94,
    supportedVersions: '>=2.6.0 <3.0.0',
    visualProof: false,
    category: 'android-architecture',
  },
  {
    name: 'androidx.core.ktx',
    platform: 'android',
    status: 'supported',
    implementationPct: 90,
    supportedVersions: '>=1.12.0 <2.0.0',
    visualProof: false,
    category: 'android-core',
  },
  {
    name: 'androidx.constraintlayout.compose',
    platform: 'android',
    status: 'supported',
    implementationPct: 86,
    supportedVersions: '>=1.0.0 <2.0.0',
    visualProof: true,
    category: 'android-layout',
  },
  {
    name: 'androidx.datastore.preferences',
    platform: 'android',
    status: 'partial',
    implementationPct: 82,
    supportedVersions: '>=1.0.0 <2.0.0',
    visualProof: false,
    category: 'android-storage',
    missingNote: 'In-memory key-value persistence in Zero-VM',
  },
  {
    name: 'androidx.room',
    platform: 'android',
    status: 'partial',
    implementationPct: 75,
    supportedVersions: '>=2.6.0 <3.0.0',
    visualProof: false,
    category: 'android-storage',
    missingNote: 'SQLite queries supported; Room KSP annotation processor runs during Kotlin compile',
  },
  {
    name: 'androidx.paging',
    platform: 'android',
    status: 'supported',
    implementationPct: 88,
    supportedVersions: '>=3.2.0 <4.0.0',
    visualProof: true,
    category: 'android-lists',
  },
  {
    name: 'androidx.hilt.navigation.compose',
    platform: 'android',
    status: 'partial',
    implementationPct: 76,
    supportedVersions: '>=1.1.0 <2.0.0',
    visualProof: false,
    category: 'android-architecture',
    missingNote: 'Requires DI graph bindings when running standalone preview',
  },
  {
    name: 'androidx.work',
    platform: 'android',
    status: 'light',
    implementationPct: 50,
    supportedVersions: '>=2.9.0 <3.0.0',
    visualProof: false,
    category: 'android-background',
    missingNote: 'Background WorkManager scheduling is simulated synchronously',
  },
  {
    name: 'androidx.webkit',
    platform: 'android',
    status: 'partial',
    implementationPct: 70,
    supportedVersions: '>=1.9.0 <2.0.0',
    visualProof: true,
    category: 'android-web',
    missingNote: 'WebView container bridged; Android System WebView engine requires emulator',
  },
  {
    name: 'androidx.security.crypto',
    platform: 'android',
    status: 'partial',
    implementationPct: 68,
    supportedVersions: '>=1.0.0 <2.0.0',
    visualProof: false,
    category: 'android-security',
    missingNote: 'EncryptedSharedPreferences backed by ephemeral store; Android Keystore requires emulator',
  },
  {
    name: 'androidx.media3.exoplayer',
    platform: 'android',
    status: 'light',
    implementationPct: 45,
    supportedVersions: '>=1.2.0 <2.0.0',
    visualProof: false,
    category: 'android-media',
    missingNote: 'Hardware MediaCodec playback requires Android emulator verification',
  },
  {
    name: 'androidx.camera.core',
    platform: 'android',
    status: 'unsupported',
    implementationPct: 10,
    supportedVersions: '>=1.3.0 <2.0.0',
    visualProof: false,
    category: 'android-hardware',
    missingNote: 'CameraX hardware capture requires Android emulator or physical device',
  },
  {
    name: 'androidx.biometric',
    platform: 'android',
    status: 'unsupported',
    implementationPct: 15,
    supportedVersions: '>=1.1.0 <2.0.0',
    visualProof: false,
    category: 'android-security',
    missingNote: 'Android BiometricPrompt requires emulator fingerprint/face enrollment',
  },
  {
    name: 'io.coil-kt:coil-compose',
    platform: 'android',
    status: 'supported',
    implementationPct: 92,
    supportedVersions: '>=2.5.0 <4.0.0',
    visualProof: true,
    category: 'android-media',
    aliases: ['coil.compose'],
  },
  {
    name: 'com.google.ar.core',
    platform: 'android',
    status: 'unsupported',
    implementationPct: 5,
    supportedVersions: '>=1.40.0 <2.0.0',
    visualProof: false,
    category: 'android-ar',
    missingNote: 'ARCore requires hardware camera and Play Services for AR',
  },
];

// Merge expanded 820+ RN/Expo ecosystem catalog without duplicating handcrafted entries or aliases
const BASE_REGISTRY_LOWER = new Set<string>();
for (const e of COMPAT_LIBRARY_REGISTRY) {
  BASE_REGISTRY_LOWER.add(e.name.toLowerCase());
  for (const a of e.aliases ?? []) {
    BASE_REGISTRY_LOWER.add(a.toLowerCase());
  }
}
const EXPANDED_CATALOG_ENTRIES = buildExpandedRnEcosystemEntries().filter((entry) => {
  const key = entry.name.toLowerCase();
  if (BASE_REGISTRY_LOWER.has(key)) return false;
  BASE_REGISTRY_LOWER.add(key);
  return true;
});
(COMPAT_LIBRARY_REGISTRY as CompatLibraryEntry[]).push(...EXPANDED_CATALOG_ENTRIES);

export interface ProofRollupTier {
  readonly tier: 'essentials' | 'top-100' | 'top-500' | 'top-1k';
  readonly totalEntries: number;
  readonly scoredEntries: number;
  readonly unscoredLightCount: number;
  readonly weightedCoveragePct: number;
  readonly visualProofCount: number;
}

export interface WeightedProofRollupReport {
  readonly totalCatalogSize: number;
  readonly rnCatalogSize: number;
  readonly tiers: readonly ProofRollupTier[];
  readonly unscoredLightNotice: string;
}

function computeWeightedCoverage(entries: readonly CompatLibraryEntry[]): {
  scoredEntries: number;
  unscoredLightCount: number;
  weightedCoveragePct: number;
  visualProofCount: number;
} {
  let num = 0;
  let den = 0;
  let scoredEntries = 0;
  let unscoredLightCount = 0;
  let visualProofCount = 0;

  for (const e of entries) {
    if (e.visualProof) visualProofCount += 1;
    if (e.status === 'light' || e.unscoredLight) {
      unscoredLightCount += 1;
      continue;
    }
    scoredEntries += 1;
    const imp = e.importanceWeight ?? (e.essential ? 3 : 2);
    const freq = e.frequencyWeight ?? (e.essential ? 3 : 2);
    const weight = imp * freq;
    num += weight * e.implementationPct;
    den += weight;
  }

  return {
    scoredEntries,
    unscoredLightCount,
    weightedCoveragePct: den > 0 ? Math.round((num / den) * 10) / 10 : 0,
    visualProofCount,
  };
}

export function computeWeightedProofRollups(
  entries: readonly CompatLibraryEntry[] = COMPAT_LIBRARY_REGISTRY
): WeightedProofRollupReport {
  const rnEntries = entries.filter((e) => e.platform === 'rn' || e.platform === 'cross');
  const essentials = rnEntries.filter((e) => e.essential || RN_ESSENTIALS_SET.has(e.name));
  const top100 = rnEntries.slice(0, 100);
  const top500 = rnEntries.slice(0, 500);
  const top1k = rnEntries.slice(0, 1000);

  const toTier = (
    tier: ProofRollupTier['tier'],
    slice: readonly CompatLibraryEntry[]
  ): ProofRollupTier => {
    const stats = computeWeightedCoverage(slice);
    return {
      tier,
      totalEntries: slice.length,
      ...stats,
    };
  };

  return {
    totalCatalogSize: entries.length,
    rnCatalogSize: rnEntries.length,
    tiers: [
      toTier('essentials', essentials),
      toTier('top-100', top100),
      toTier('top-500', top500),
      toTier('top-1k', top1k),
    ],
    unscoredLightNotice:
      'Packages marked `light` (pure-JS / zero-native-surface shims) are explicitly excluded from weighted native API coverage denominators.',
  };
}

export interface ManifestDropScanResult {
  readonly source: string;
  readonly totalDependencies: number;
  readonly matched: Array<{ name: string; version?: string; entry: CompatLibraryEntry }>;
  readonly unknown: Array<{ name: string; version?: string }>;
  readonly supportedCount: number;
  readonly partialCount: number;
  readonly lightCount: number;
  readonly unsupportedCount: number;
  readonly readinessPct: number;
}

/**
 * Browser-safe `package.json` / lockfile (`package-lock.json`, `yarn.lock`, `bun.lock`)
 * drop scanner returning per-dependency compatibility and weighted readiness score.
 */
export function scanPackageManifestText(
  text: string,
  filename = 'package.json'
): ManifestDropScanResult {
  const deps = new Map<string, string | undefined>();
  const lowerName = filename.toLowerCase();

  if (lowerName.endsWith('.json') || text.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Record<string, any>;
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
        if (parsed[field] && typeof parsed[field] === 'object') {
          for (const [k, v] of Object.entries(parsed[field] as Record<string, unknown>)) {
            if (!deps.has(k)) deps.set(k, typeof v === 'string' ? v : undefined);
          }
        }
      }
      // npm package-lock.json v2/v3 `packages` map
      if (parsed.packages && typeof parsed.packages === 'object') {
        for (const [pkgPath, meta] of Object.entries(parsed.packages as Record<string, any>)) {
          const nmIdx = pkgPath.lastIndexOf('node_modules/');
          if (nmIdx >= 0) {
            const name = pkgPath.slice(nmIdx + 'node_modules/'.length);
            if (name && !deps.has(name)) {
              deps.set(name, typeof meta?.version === 'string' ? meta.version : undefined);
            }
          }
        }
      }
    } catch {
      // fall through to text regex extraction (e.g. bun.lock JSONC)
    }
  }

  if (deps.size === 0) {
    // yarn.lock (quoted & unquoted headers) / bun.lock package spec extraction
    const pkgSpecRe = /(?:^|["'])(@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9._-]+)?)@[^\s"',:]+/gim;
    let m: RegExpExecArray | null;
    while ((m = pkgSpecRe.exec(text)) !== null) {
      const pkg = m[1]!;
      if (!deps.has(pkg)) deps.set(pkg, undefined);
    }
  }

  const matched: ManifestDropScanResult['matched'] = [];
  const unknown: ManifestDropScanResult['unknown'] = [];
  let supportedCount = 0;
  let partialCount = 0;
  let lightCount = 0;
  let unsupportedCount = 0;

  for (const [name, version] of deps.entries()) {
    const res = lookupLibraryCompat(name);
    if (res.found && res.entry) {
      matched.push({ name, version, entry: res.entry });
      if (res.entry.status === 'supported') supportedCount += 1;
      else if (res.entry.status === 'partial') partialCount += 1;
      else if (res.entry.status === 'light') lightCount += 1;
      else unsupportedCount += 1;
    } else {
      unknown.push({ name, version });
    }
  }

  const scoredEntries = matched.map((m) => m.entry);
  const weighted = computeWeightedCoverage(scoredEntries);
  const readinessPct =
    weighted.scoredEntries > 0
      ? weighted.weightedCoveragePct
      : matched.length > 0
        ? 100
        : 0;

  return {
    source: filename,
    totalDependencies: deps.size,
    matched,
    unknown,
    supportedCount,
    partialCount,
    lightCount,
    unsupportedCount,
    readinessPct,
  };
}

const REGISTRY_BY_NAME = new Map<string, CompatLibraryEntry>();
const REGISTRY_BY_LOWER = new Map<string, CompatLibraryEntry>();
const REGISTRY_ALIAS_MAP = new Map<string, CompatLibraryEntry>();

for (const entry of COMPAT_LIBRARY_REGISTRY) {
  REGISTRY_BY_NAME.set(entry.name, entry);
  REGISTRY_BY_LOWER.set(entry.name.toLowerCase(), entry);
  if (entry.aliases) {
    for (const alias of entry.aliases) {
      REGISTRY_ALIAS_MAP.set(alias.toLowerCase(), entry);
    }
  }
}

/**
 * Looks up compatibility details for a single library / framework package name.
 */
export function lookupLibraryCompat(packageName: string): LibraryLookupResult {
  const query = packageName.trim();
  if (!query) {
    return { found: false, query, related: [] };
  }

  const exact = REGISTRY_BY_NAME.get(query) ?? REGISTRY_BY_LOWER.get(query.toLowerCase());
  if (exact) {
    return {
      found: true,
      query,
      entry: exact,
      matchedBy: 'exact',
      related: findRelatedEntries(exact.name, exact.category),
    };
  }

  const alias = REGISTRY_ALIAS_MAP.get(query.toLowerCase());
  if (alias) {
    return {
      found: true,
      query,
      entry: alias,
      matchedBy: 'alias',
      related: findRelatedEntries(alias.name, alias.category),
    };
  }

  // Prefix / namespace match (e.g., `androidx.compose.material3.Button` -> `androidx.compose.material3`)
  const lower = query.toLowerCase();
  let bestPrefix: CompatLibraryEntry | undefined;
  for (const entry of COMPAT_LIBRARY_REGISTRY) {
    const entryLower = entry.name.toLowerCase();
    if (
      lower.startsWith(`${entryLower}.`) ||
      lower.startsWith(`${entryLower}/`) ||
      lower.startsWith(`${entryLower}:`)
    ) {
      if (!bestPrefix || entry.name.length > bestPrefix.name.length) {
        bestPrefix = entry;
      }
    }
  }

  if (bestPrefix) {
    return {
      found: true,
      query,
      entry: bestPrefix,
      matchedBy: 'prefix',
      related: findRelatedEntries(bestPrefix.name, bestPrefix.category),
    };
  }

  // Collect related suggestions via substring / token overlap
  const tokens = lower.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  const related = COMPAT_LIBRARY_REGISTRY.filter((entry) => {
    const nameLower = entry.name.toLowerCase();
    if (nameLower.includes(lower) || lower.includes(nameLower)) return true;
    return tokens.some((tok) => nameLower.includes(tok));
  }).slice(0, 6);

  return {
    found: false,
    query,
    related,
  };
}

function findRelatedEntries(excludeName: string, category: string): CompatLibraryEntry[] {
  return COMPAT_LIBRARY_REGISTRY.filter(
    (entry) => entry.name !== excludeName && entry.category === category
  ).slice(0, 5);
}

/**
 * Computes RN Essentials coverage percentage for a given set of installed packages
 * (or across the full registry when `installedPackages` is omitted).
 */
export function computeEssentialsCoveragePct(installedPackages?: Iterable<string>): number {
  const targets = installedPackages
    ? Array.from(new Set(installedPackages)).filter((pkg) => RN_ESSENTIALS_SET.has(pkg))
    : Array.from(RN_ESSENTIALS_PACKAGES);

  if (targets.length === 0) {
    return 100;
  }

  let scoreSum = 0;
  for (const name of targets) {
    const entry = REGISTRY_BY_NAME.get(name);
    if (!entry) continue;
    scoreSum += entry.implementationPct;
  }
  return Math.round(scoreSum / targets.length);
}

// ============================================================================
// Deep Native API Reach Scanner (`scanNativeApiReach`)
// ============================================================================

const SCAN_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.build',
  'build',
  'dist',
  'target',
  '.gradle',
  'DerivedData',
  'Pods',
  '.dart_tool',
  '.next',
  '.expo',
  'coverage',
  '.openpeach',
]);

const JS_TS_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const DEFAULT_MAX_FILES = 400;
const DEFAULT_MAX_FILE_BYTES = 256 * 1024;

function toPosixPath(p: string): string {
  return p.split(path.sep).join('/');
}

function collectFilesToScan(
  projectDir: string,
  sourcePath: string | undefined,
  maxFiles: number
): string[] {
  const target = sourcePath
    ? path.isAbsolute(sourcePath)
      ? sourcePath
      : path.resolve(projectDir, sourcePath)
    : projectDir;

  if (!fs.existsSync(target)) {
    throw new Error(`Scan target not found: ${target}`);
  }

  const stat = fs.statSync(target);
  if (stat.isFile()) {
    return [target];
  }

  const results: string[] = [];
  const queue: string[] = [target];

  while (queue.length > 0 && results.length < maxFiles) {
    const dir = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.isDirectory()) {
        if (!SCAN_SKIP_DIRS.has(entry.name)) {
          queue.push(path.join(dir, entry.name));
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (JS_TS_EXTENSIONS.has(ext) || ext === '.swift') {
          results.push(path.join(dir, entry.name));
        }
      }
    }
  }

  return results;
}

function computeLineNumber(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Strips JS/TS/Swift comments while preserving newlines so line numbers remain exact,
 * respecting single-quoted, double-quoted, and template string literals with escapes
 * so `//` or `/*` inside URLs/strings are never stripped.
 */
function stripCommentsPreserveLines(content: string): string {
  const out: string[] = [];
  const len = content.length;
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  const templateBraceDepths: number[] = [];

  while (i < len) {
    const ch = content[i]!;
    const next = i + 1 < len ? content[i + 1] : '';

    if (inSingle) {
      if (ch === '\\' && i + 1 < len) {
        out.push(ch, next!);
        i += 2;
        continue;
      }
      out.push(ch);
      if (ch === "'" || ch === '\n') inSingle = false;
      i += 1;
      continue;
    }

    if (inDouble) {
      if (ch === '\\' && i + 1 < len) {
        out.push(ch, next!);
        i += 2;
        continue;
      }
      out.push(ch);
      if (ch === '"' || ch === '\n') inDouble = false;
      i += 1;
      continue;
    }

    // Inside template literal text (not inside an active `${ ... }` expression)
    if (
      templateBraceDepths.length > 0 &&
      templateBraceDepths[templateBraceDepths.length - 1] === 0
    ) {
      if (ch === '\\' && i + 1 < len) {
        out.push(ch, next!);
        i += 2;
        continue;
      }
      if (ch === '`') {
        templateBraceDepths.pop();
        out.push(ch);
        i += 1;
        continue;
      }
      if (ch === '$' && next === '{') {
        templateBraceDepths[templateBraceDepths.length - 1] = 1;
        out.push(ch, next);
        i += 2;
        continue;
      }
      out.push(ch);
      i += 1;
      continue;
    }

    // Normal code (or inside a `${ ... }` template expression)
    if (ch === '/' && next === '/') {
      out.push(' ', ' ');
      i += 2;
      while (i < len && content[i] !== '\n') {
        out.push(' ');
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      while (i < len) {
        if (content[i] === '*' && i + 1 < len && content[i + 1] === '/') {
          out.push(' ', ' ');
          i += 2;
          break;
        }
        out.push(content[i] === '\n' ? '\n' : ' ');
        i += 1;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      out.push(ch);
      i += 1;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      out.push(ch);
      i += 1;
      continue;
    }

    if (ch === '`') {
      templateBraceDepths.push(0);
      out.push(ch);
      i += 1;
      continue;
    }

    if (templateBraceDepths.length > 0) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1]! += 1;
      } else if (ch === '}') {
        templateBraceDepths[templateBraceDepths.length - 1]! -= 1;
      }
    }

    out.push(ch);
    i += 1;
  }

  return out.join('');
}

function extractTargetFromStubMeta(meta: unknown): string | null {
  if (typeof meta === 'string') {
    const trimmed = meta.trim();
    if (trimmed.length > 0 && trimmed !== 'noop') return trimmed;
    return null;
  }
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
    const m = meta as Record<string, unknown>;
    for (const key of ['target', 'package', 'for', 'module', 'name'] as const) {
      const val = m[key];
      if (typeof val === 'string' && val.trim().length > 0) return val.trim();
    }
    if (m.packages && typeof m.packages === 'object' && !Array.isArray(m.packages)) {
      const pkgKeys = Object.keys(m.packages as Record<string, unknown>);
      if (pkgKeys.length > 0 && pkgKeys[0]!.trim().length > 0) {
        return pkgKeys[0]!.trim();
      }
    }
  }
  return null;
}

function extractStubTargetModule(packageName: string, pkgJson?: Record<string, unknown> | null): string {
  if (pkgJson) {
    for (const field of ['openpeachStub', 'peachStub', 'openpeach', 'peach'] as const) {
      const extracted = extractTargetFromStubMeta(pkgJson[field]);
      if (extracted) return extracted;
    }
  }
  // Support `@openpeach/stub-<target>` / `@peach/stub-<target>`
  const scopedStubMatch = /^@(?:openpeach|peach)\/stub-(.+)$/.exec(packageName);
  if (scopedStubMatch && scopedStubMatch[1]) {
    return scopedStubMatch[1];
  }
  // Strip optional scope: `@foo/openpeach-stub-bar` -> `bar`, `peach-stub-stripe` -> `stripe`
  const unscoped = packageName.includes('/') ? packageName.split('/')[1] ?? packageName : packageName;
  const stripped = unscoped.replace(/^(?:openpeach|peach)-stub-/, '');
  return stripped || unscoped;
}

function isStubPackageName(pkgName: string): boolean {
  if (/^@(?:openpeach|peach)\/stub-.+/.test(pkgName)) return true;
  const unscoped = pkgName.includes('/') ? pkgName.split('/')[1] ?? '' : pkgName;
  return /^openpeach-stub-.+/.test(unscoped) || /^peach-stub-.+/.test(unscoped);
}

function safeReadJson(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Discovers installed `openpeach-stub-*` / `peach-stub-*` packages in `package.json` and `node_modules`.
 */
export function discoverStubPackages(projectDir: string): DiscoveredStubPackage[] {
  const found = new Map<string, DiscoveredStubPackage>();

  const rootPkg = safeReadJson(path.join(projectDir, 'package.json'));
  if (rootPkg) {
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const) {
      const section = rootPkg[field];
      if (!section || typeof section !== 'object' || Array.isArray(section)) continue;
      for (const [depName, rawVersion] of Object.entries(section as Record<string, unknown>)) {
        if (!isStubPackageName(depName)) continue;
        const installedPkgJson = safeReadJson(path.join(projectDir, 'node_modules', depName, 'package.json'));
        found.set(depName, {
          packageName: depName,
          targetModule: extractStubTargetModule(depName, installedPkgJson),
          version: typeof rawVersion === 'string' ? rawVersion : undefined,
          source: 'package.json',
          answeredByStub: true,
          thirdParty: true,
        });
      }
    }
  }

  const nodeModulesDir = path.join(projectDir, 'node_modules');
  if (fs.existsSync(nodeModulesDir)) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(nodeModulesDir, { withFileTypes: true });
    } catch {
      entries = [];
    }

    const inspectPkgDir = (pkgName: string, fullDir: string) => {
      if (!isStubPackageName(pkgName) || found.has(pkgName)) return;
      const pkgJson = safeReadJson(path.join(fullDir, 'package.json'));
      found.set(pkgName, {
        packageName: pkgName,
        targetModule: extractStubTargetModule(pkgName, pkgJson),
        version: typeof pkgJson?.version === 'string' ? pkgJson.version : undefined,
        source: 'node_modules',
        answeredByStub: true,
        thirdParty: true,
      });
    };

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const fullPath = path.join(nodeModulesDir, entry.name);
      if (entry.name.startsWith('@')) {
        let scopedEntries: fs.Dirent[] = [];
        try {
          scopedEntries = fs.readdirSync(fullPath, { withFileTypes: true });
        } catch {
          scopedEntries = [];
        }
        for (const sub of scopedEntries) {
          if (!sub.isDirectory() && !sub.isSymbolicLink()) continue;
          inspectPkgDir(`${entry.name}/${sub.name}`, path.join(fullPath, sub.name));
        }
      } else {
        inspectPkgDir(entry.name, fullPath);
      }
    }
  }

  return Array.from(found.values()).sort((a, b) => a.packageName.localeCompare(b.packageName));
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchStubPackage(moduleName: string, stubs: DiscoveredStubPackage[]): DiscoveredStubPackage | undefined {
  const trimmed = moduleName.trim();
  const norm = normalizeToken(trimmed);
  if (!norm) return undefined;
  for (const stub of stubs) {
    if (trimmed === stub.targetModule || trimmed === stub.packageName) {
      return stub;
    }
    const targetNorm = normalizeToken(stub.targetModule);
    if (targetNorm && norm === targetNorm) {
      return stub;
    }
    // Check explicit prefix/scope stub convention (`openpeach-stub-<target>`, `peach-stub-<target>`, `@openpeach/stub-<target>`, `@peach/stub-<target>`)
    const pkgLower = stub.packageName.toLowerCase();
    const targetLower = trimmed.toLowerCase();
    if (
      pkgLower === `openpeach-stub-${targetLower}` ||
      pkgLower === `peach-stub-${targetLower}` ||
      pkgLower === `@openpeach/stub-${targetLower}` ||
      pkgLower === `@peach/stub-${targetLower}`
    ) {
      return stub;
    }
  }
  return undefined;
}

function parseReactMajorVersion(versionSpec: string | undefined): number | undefined {
  if (!versionSpec) return undefined;
  const match = /(\d+)(?:\.\d+)?/.exec(versionSpec.trim());
  if (!match) return undefined;
  const major = Number(match[1]);
  return Number.isFinite(major) ? major : undefined;
}

function scanReact18CompatIssuesInFile(
  content: string,
  relFile: string,
  issues: ReactCompatIssue[]
): void {
  const cleaned = stripCommentsPreserveLines(content);

  // 1. defaultProps assignments (`Component.defaultProps = ...` or `static defaultProps = ...`)
  const defaultPropsRe = /\b([A-Za-z_$][A-Za-z0-9_$]*)\.defaultProps\s*=|\bstatic\s+defaultProps\s*=/g;
  let m: RegExpExecArray | null;
  while ((m = defaultPropsRe.exec(cleaned)) !== null) {
    issues.push({
      kind: 'defaultProps',
      file: relFile,
      line: computeLineNumber(cleaned, m.index),
      snippet: m[0].trim(),
      message: 'Function component `defaultProps` is removed in React 19; use ES6 default parameter values instead.',
    });
  }

  // 2. String refs (`ref="foo"`, `ref={'foo'}`, `this.refs.foo`, `this.refs['foo']`)
  const stringRefRe = /\bref\s*=\s*(?:['"][^'"]+['"]|\{\s*['"][^'"]+['"]\s*\})|\bthis\.refs(?:\.[A-Za-z_$][A-Za-z0-9_$]*|\s*\[)/g;
  while ((m = stringRefRe.exec(cleaned)) !== null) {
    issues.push({
      kind: 'string-ref',
      file: relFile,
      line: computeLineNumber(cleaned, m.index),
      snippet: m[0].trim(),
      message: 'String refs (`ref="name"` / `this.refs`) are removed in React 19; migrate to `useRef` or callback refs.',
    });
  }

  // 3. Legacy context (`childContextTypes`, `contextTypes`, `getChildContext`)
  const legacyContextRe = /\b(?:childContextTypes|contextTypes|getChildContext)\b/g;
  while ((m = legacyContextRe.exec(cleaned)) !== null) {
    issues.push({
      kind: 'legacy-context',
      file: relFile,
      line: computeLineNumber(cleaned, m.index),
      snippet: m[0].trim(),
      message: 'Legacy React context API (`contextTypes` / `childContextTypes` / `getChildContext`) is removed in React 19; use `React.createContext`.',
    });
  }
}

/**
 * Generates a ready-to-copy `openpeach.config.ts` stub snippet conforming to
 * `OpenPeachConfig` (`packages: { '<pkg>': { modules, views } }`) accepted by `loadOpenPeachConfig`.
 */
export function generateSuggestedConfigSnippet(unknownNative: readonly UnknownNativeTarget[]): string {
  const grouped = new Map<
    string,
    {
      modules: Array<{ name: string; files: string[] }>;
      views: Array<{ name: string; files: string[] }>;
    }
  >();

  for (const item of unknownNative) {
    const pkgKey = item.name;
    let bucket = grouped.get(pkgKey);
    if (!bucket) {
      bucket = { modules: [], views: [] };
      grouped.set(pkgKey, bucket);
    }
    if (item.kind === 'module') {
      if (!bucket.modules.some((m) => m.name === item.name)) {
        bucket.modules.push({ name: item.name, files: item.files });
      }
    } else {
      const viewKey = item.viewName ?? item.name;
      if (!bucket.views.some((v) => v.name === viewKey)) {
        bucket.views.push({ name: viewKey, files: item.files });
      }
    }
  }

  const lines: string[] = [];
  lines.push(`// openpeach.config.ts — Generated native module & view stubs`);
  lines.push(`export default {`);
  lines.push(`  packages: {`);

  for (const [pkgName, entry] of grouped.entries()) {
    lines.push(`    ${JSON.stringify(pkgName)}: {`);
    if (entry.modules.length > 0) {
      lines.push(`      modules: {`);
      for (const mod of entry.modules) {
        if (mod.files.length > 0) {
          lines.push(`        // Referenced in: ${mod.files.slice(0, 3).join(', ')}`);
        }
        lines.push(`        ${JSON.stringify(mod.name)}: 'noop',`);
      }
      lines.push(`      },`);
    }
    if (entry.views.length > 0) {
      lines.push(`      views: {`);
      for (const view of entry.views) {
        if (view.files.length > 0) {
          lines.push(`        // Referenced in: ${view.files.slice(0, 3).join(', ')}`);
        }
        lines.push(`        ${JSON.stringify(view.name)}: 'noop',`);
      }
      lines.push(`      },`);
    }
    lines.push(`    },`);
  }

  lines.push(`  },`);
  lines.push(`};`);
  return lines.join('\n');
}

/**
 * Scans JS/TS and Swift sources for native API reach calls, third-party stub packages,
 * React 18 -> 19 compatibility warnings, and generates an `openpeach.config.ts` stub snippet
 * for unknown native modules/views.
 */
export function scanNativeApiReach(
  projectDirInput: string,
  options: ScanNativeApiReachOptions = {}
): NativeApiReachReport {
  const projectDir = path.resolve(projectDirInput);
  if (!fs.existsSync(projectDir)) {
    throw new Error(`Project directory not found: ${projectDir}`);
  }

  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const files = collectFilesToScan(projectDir, options.sourcePath, maxFiles);
  const stubPackages = discoverStubPackages(projectDir);

  const rawCalls: Array<{
    kind: NativeApiCallKind;
    moduleName: string;
    viewName?: string;
    file: string;
    line: number;
    rawMatch: string;
  }> = [];
  const swiftImports: Array<{ moduleName: string; file: string; line: number }> = [];
  const expoSwiftModules: Array<{ moduleName: string; file: string; line: number }> = [];
  const locallyRegisteredModules = new Set<string>();
  const reactIssues: ReactCompatIssue[] = [];

  for (const filePath of files) {
    let content: string;
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > maxFileBytes) continue;
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }

    const relFile = toPosixPath(path.relative(projectDir, filePath) || path.basename(filePath));
    const ext = path.extname(filePath).toLowerCase();
    const cleaned = stripCommentsPreserveLines(content);

    if (ext === '.swift') {
      // 1. Swift `import <Module>`
      const swiftImportRe =
        /^\s*(?:@\w+\s+)*(?:public\s+|internal\s+|private\s+|fileprivate\s+)?import\s+(?:(?:typealias|struct|class|enum|protocol|let|var|func)\s+)?([A-Za-z_][A-Za-z0-9_]*)/gm;
      let m: RegExpExecArray | null;
      while ((m = swiftImportRe.exec(cleaned)) !== null) {
        if (!m[1]) continue;
        const line = computeLineNumber(cleaned, m.index);
        swiftImports.push({ moduleName: m[1], file: relFile, line });
        rawCalls.push({
          kind: 'swift-import',
          moduleName: m[1],
          file: relFile,
          line,
          rawMatch: m[0].trim(),
        });
      }

      // 2. Expo Swift module `Name("...")` declarations
      const expoNameRe = /\bName\s*\(\s*"([^"]+)"\s*\)/g;
      while ((m = expoNameRe.exec(cleaned)) !== null) {
        if (!m[1]) continue;
        const line = computeLineNumber(cleaned, m.index);
        expoSwiftModules.push({ moduleName: m[1], file: relFile, line });
        rawCalls.push({
          kind: 'expo-swift-module',
          moduleName: m[1],
          file: relFile,
          line,
          rawMatch: m[0].trim(),
        });
      }
      continue;
    }

    // JS/TS files: detect locally registered native modules (`registerNativeModule('X', ...)`)
    const localRegRe = /\bregisterNativeModule(?:<[^>]*>)?\s*\(\s*['"]([^'"]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = localRegRe.exec(cleaned)) !== null) {
      if (m[1]) locallyRegisteredModules.add(m[1]);
    }

    // 1. TurboModuleRegistry.get('X') / TurboModuleRegistry.getEnforcing('X')
    const turboRe = /\bTurboModuleRegistry\.(?:get|getEnforcing)(?:<[^>]*>)?\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((m = turboRe.exec(cleaned)) !== null) {
      if (!m[1]) continue;
      rawCalls.push({
        kind: 'turbo-module',
        moduleName: m[1],
        file: relFile,
        line: computeLineNumber(cleaned, m.index),
        rawMatch: m[0].trim(),
      });
    }

    // 2. NativeModules.X / NativeModules['X'] / NativeModules["X"]
    const nativeModPropRe = /\bNativeModules(?:\?\.)?(?:\.([A-Za-z_$][A-Za-z0-9_$]*)|\[\s*['"]([^'"]+)['"]\s*\])/g;
    while ((m = nativeModPropRe.exec(cleaned)) !== null) {
      const modName = m[1] ?? m[2];
      if (!modName) continue;
      rawCalls.push({
        kind: 'native-module',
        moduleName: modName,
        file: relFile,
        line: computeLineNumber(cleaned, m.index),
        rawMatch: m[0].trim(),
      });
    }

    // 2b. Destructured `const { Foo, Bar: baz } = NativeModules`
    const nativeModDestructRe = /\{\s*([^}]+)\}\s*=\s*NativeModules\b/g;
    while ((m = nativeModDestructRe.exec(cleaned)) !== null) {
      const body = m[1] ?? '';
      const line = computeLineNumber(cleaned, m.index);
      for (const part of body.split(',')) {
        const keyMatch = /^\s*([A-Za-z_$][A-Za-z0-9_$]*)/.exec(part);
        if (keyMatch && keyMatch[1]) {
          rawCalls.push({
            kind: 'native-module',
            moduleName: keyMatch[1],
            file: relFile,
            line,
            rawMatch: `NativeModules.${keyMatch[1]}`,
          });
        }
      }
    }

    // 3. requireNativeModule('X') / requireOptionalNativeModule('X')
    const reqNativeModRe = /\brequire(?:Optional)?NativeModule(?:<[^>]*>)?\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((m = reqNativeModRe.exec(cleaned)) !== null) {
      if (!m[1]) continue;
      rawCalls.push({
        kind: 'expo-native-module',
        moduleName: m[1],
        file: relFile,
        line: computeLineNumber(cleaned, m.index),
        rawMatch: m[0].trim(),
      });
    }

    // 4. requireNativeComponent('X')
    const reqNativeCompRe = /\brequireNativeComponent(?:<[^>]*>)?\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((m = reqNativeCompRe.exec(cleaned)) !== null) {
      if (!m[1]) continue;
      rawCalls.push({
        kind: 'native-component',
        moduleName: m[1],
        viewName: m[1],
        file: relFile,
        line: computeLineNumber(cleaned, m.index),
        rawMatch: m[0].trim(),
      });
    }

    // 5. requireNativeView('M', 'V') / requireNativeView('M') / requireNativeViewManager('M', 'V')
    const reqNativeViewRe =
      /\brequireNativeView(?:Manager)?(?:<[^>]*>)?\s*\(\s*['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?\s*\)/g;
    while ((m = reqNativeViewRe.exec(cleaned)) !== null) {
      if (!m[1]) continue;
      rawCalls.push({
        kind: 'expo-native-view',
        moduleName: m[1],
        viewName: m[2] ?? m[1],
        file: relFile,
        line: computeLineNumber(cleaned, m.index),
        rawMatch: m[0].trim(),
      });
    }

    // 6. codegenNativeComponent('X')
    const codegenCompRe = /\bcodegenNativeComponent(?:<[^>]*>)?\s*\(\s*['"]([^'"]+)['"]/g;
    while ((m = codegenCompRe.exec(cleaned)) !== null) {
      if (!m[1]) continue;
      rawCalls.push({
        kind: 'codegen-native-component',
        moduleName: m[1],
        viewName: m[1],
        file: relFile,
        line: computeLineNumber(cleaned, m.index),
        rawMatch: m[0].trim(),
      });
    }

    // 7. React 18 -> 19 compatibility scan
    scanReact18CompatIssuesInFile(content, relFile, reactIssues);
  }

  // Classify each discovered call against built-ins, registry, local registrations, and stub packages
  const unknownMap = new Map<string, UnknownNativeTarget>();
  const calls: NativeApiReachCall[] = [];

  for (const raw of rawCalls) {
    let status: NativeApiReachCall['status'] = 'unknown';
    let answeredByStub: boolean | undefined;
    let thirdParty: boolean | undefined;
    let stubPackage: string | undefined;

    if (locallyRegisteredModules.has(raw.moduleName)) {
      status = 'registered-local';
    } else if (raw.kind === 'swift-import') {
      const lookup = lookupLibraryCompat(raw.moduleName);
      if (
        raw.moduleName === 'Swift' ||
        raw.moduleName === 'Darwin' ||
        raw.moduleName === 'Glibc' ||
        raw.moduleName === 'WASILibc' ||
        raw.moduleName === 'ExpoModulesCore' ||
        (lookup.found && lookup.entry && lookup.entry.status !== 'unsupported')
      ) {
        status = 'builtin';
      } else {
        const stub = matchStubPackage(raw.moduleName, stubPackages);
        if (stub) {
          status = 'stubbed';
          answeredByStub = true;
          thirdParty = true;
          stubPackage = stub.packageName;
        }
      }
    } else {
      const stub =
        matchStubPackage(raw.moduleName, stubPackages) ??
        (raw.viewName ? matchStubPackage(raw.viewName, stubPackages) : undefined);

      if (stub) {
        status = 'stubbed';
        answeredByStub = true;
        thirdParty = true;
        stubPackage = stub.packageName;
      } else if (
        BUILTIN_NATIVE_MODULE_NAMES.has(raw.moduleName) ||
        (raw.viewName && BUILTIN_NATIVE_MODULE_NAMES.has(raw.viewName))
      ) {
        status = 'builtin';
      } else {
        const lookup = lookupLibraryCompat(raw.moduleName);
        if (lookup.found && lookup.entry && lookup.entry.status !== 'unsupported') {
          status = 'builtin';
        }
      }
    }

    calls.push({
      ...raw,
      status,
      ...(answeredByStub ? { answeredByStub, thirdParty, stubPackage } : {}),
    });

    // Track unknown JS/TS native modules & views (and Expo Swift modules) for config stub codegen
    if (status === 'unknown' && raw.kind !== 'swift-import') {
      const isView =
        raw.kind === 'native-component' ||
        raw.kind === 'expo-native-view' ||
        raw.kind === 'codegen-native-component';
      const key = isView
        ? `view:${raw.moduleName}:${raw.viewName ?? raw.moduleName}`
        : `module:${raw.moduleName}`;
      const existing = unknownMap.get(key);
      if (existing) {
        existing.occurrences += 1;
        if (!existing.files.includes(raw.file)) existing.files.push(raw.file);
      } else {
        unknownMap.set(key, {
          name: raw.moduleName,
          kind: isView ? 'view' : 'module',
          ...(isView && raw.viewName && raw.viewName !== raw.moduleName ? { viewName: raw.viewName } : {}),
          occurrences: 1,
          files: [raw.file],
        });
      }
    }
  }

  // Build React 18 vs 19 compatibility warning
  const pkgJson = safeReadJson(path.join(projectDir, 'package.json'));
  const deps = {
    ...((pkgJson?.dependencies as Record<string, string> | undefined) ?? {}),
    ...((pkgJson?.peerDependencies as Record<string, string> | undefined) ?? {}),
  };
  const reactSpec = typeof deps.react === 'string' ? deps.react : undefined;
  const reactMajor = parseReactMajorVersion(reactSpec);

  let reactVersionWarning: ReactVersionCompatibilityWarning | undefined;
  if ((reactMajor !== undefined && reactMajor < 19) || reactIssues.length > 0) {
    const allIssues: ReactCompatIssue[] = [];
    if (reactMajor !== undefined && reactMajor < 19) {
      allIssues.push({
        kind: 'react-version',
        message: `Project declares react@${reactSpec} (React ${reactMajor}); OpenPeach bundles React 19 compatible primitives — check defaultProps, string refs, and legacy context usage.`,
      });
    }
    allIssues.push(...reactIssues);

    const hasBreakingPatterns = reactIssues.length > 0;
    const summaryParts: string[] = [];
    if (reactMajor !== undefined && reactMajor < 19) {
      summaryParts.push(`React ${reactMajor} (${reactSpec}) detected`);
    }
    if (hasBreakingPatterns) {
      const kinds = Array.from(new Set(reactIssues.map((i) => i.kind)));
      summaryParts.push(`${reactIssues.length} React 19 compat pattern(s) found (${kinds.join(', ')})`);
    }

    reactVersionWarning = {
      detectedVersion: reactSpec,
      majorVersion: reactMajor,
      targetRuntime: 'react-19',
      severity: hasBreakingPatterns ? 'warn' : 'info',
      summary: summaryParts.join(' — '),
      issues: allIssues,
    };
  }

  const unknownNative = Array.from(unknownMap.values()).sort((a, b) =>
    a.kind !== b.kind ? a.kind.localeCompare(b.kind) : a.name.localeCompare(b.name)
  );
  const suggestedConfigSnippet =
    unknownNative.length > 0 ? generateSuggestedConfigSnippet(unknownNative) : undefined;

  return {
    projectDir,
    filesScanned: files.length,
    calls,
    swiftImports,
    expoSwiftModules,
    locallyRegisteredModules: Array.from(locallyRegisteredModules).sort(),
    stubPackages,
    unknownNative,
    ...(reactVersionWarning ? { reactVersionWarning } : {}),
    ...(suggestedConfigSnippet ? { suggestedConfigSnippet } : {}),
  };
}
