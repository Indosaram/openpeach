/**
 * @openpeach/react-native — Unified RN / Expo Bridge Module Registry
 *
 * Single declarative source of truth mapping canonical React Native and Expo
 * package names to their authoritative OpenPeach bridge entrypoints.
 *
 * Consumed by:
 *   - `bundler.ts` (`createMetroCompatPlugin`, `createCommunityStubFallbackPlugin`)
 *   - `project-resolver.ts` (`CORE_SHIMMED_PACKAGES`, `createProjectResolverPlugin`)
 *
 * Invariants:
 *   1. Any package with `status: 'implemented'` and a non-null `entrypoint` ALWAYS
 *      takes precedence over `openpeach-project-adapter` inline stubs, local
 *      `node_modules` resolution, and `openpeach-rn-community-stub` fallback proxies.
 *   2. Every implemented entrypoint file path is marked `external: true` during
 *      `Bun.build` so bundled app code shares the exact host singleton instances
 *      (e.g. `mockBridgeBus`, Skia font registry, storage backends).
 *   3. Wave 2 slots are declared up front with `status: 'planned'` and
 *      `entrypoint: null` so Wave 2 bridges can be activated in one place without
 *      touching bundler precedence logic.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../../../core/src/package-paths.ts';

export type BridgeStatus = 'implemented' | 'planned';

export type BridgeCategory =
  | 'expo-core'
  | 'storage'
  | 'navigation'
  | 'animation'
  | 'gesture'
  | 'graphics'
  | 'expo-sdk';

export interface BridgeRegistryEntry {
  /** Canonical npm package name (e.g. `'expo-image'`, `'@react-native-async-storage/async-storage'`). */
  packageName: string;
  /** Whether an authoritative bridge entrypoint is live (`'implemented'`) or reserved for Wave 2 (`'planned'`). */
  status: BridgeStatus;
  /** Rollout wave (`1` = currently live bridges, `2` = planned ecosystem bridges). */
  wave: 1 | 2;
  /** Logical subsystem grouping. */
  category: BridgeCategory;
  /** Absolute path to the authoritative bridge module on disk, or `null` while `'planned'`. */
  entrypoint: string | null;
  /**
   * Optional exported namespace object inside `entrypoint` (e.g. `'ExpoImage'`)
   * from which `namedExports` are destructured and re-exported.
   * When omitted, `namedExports` are imported directly from `entrypoint`.
   */
  exportNamespace?: string;
  /** Named symbols re-exported by the generated virtual bridge facade. */
  namedExports?: readonly string[];
  /** Exported symbol from `entrypoint` used as the module's `default` export. */
  defaultExport?: string;
  /** Whether subpath imports like `<packageName>/...` should also match this entry. */
  matchSubpaths?: boolean;
  /** Human-readable summary of the bridge responsibility. */
  description: string;
}

export type ImplementedBridgeRegistryEntry = BridgeRegistryEntry & {
  status: 'implemented';
  entrypoint: string;
};

function resolveBridgePath(filename: string): string {
  const localCandidate = path.resolve(import.meta.dir, `./${filename}`);
  if (fs.existsSync(localCandidate)) {
    return localCandidate;
  }
  const pkgRoot = resolvePackageRoot();
  const repoCandidate = path.join(pkgRoot, 'packages/react-native/src/bridges', filename);
  if (fs.existsSync(repoCandidate)) {
    return repoCandidate;
  }
  const distCandidate = path.join(pkgRoot, 'dist/bridges', filename);
  if (fs.existsSync(distCandidate)) {
    return distCandidate;
  }
  return repoCandidate;
}

export const EXPO_CORE_BRIDGE_PATH = resolveBridgePath('expo-core.ts');
export const STORAGE_BRIDGE_PATH = resolveBridgePath('storage.ts');
export const EXPO_ROUTER_BRIDGE_PATH = resolveBridgePath('expo-router.ts');
export const REANIMATED_BRIDGE_PATH = resolveBridgePath('reanimated.ts');
export const GESTURE_HANDLER_BRIDGE_PATH = resolveBridgePath('gesture-handler.ts');
export const SVG_BRIDGE_PATH = resolveBridgePath('svg.ts');
export const EXPO_EXTENDED_BRIDGE_PATH = resolveBridgePath('expo-extended.ts');

/**
 * Authoritative declarative registry of RN / Expo bridges.
 *
 * Wave 1 (`status: 'implemented'`):
 *   - `expo-image`, `expo-font`, `expo-image-picker`, `expo-location` -> `bridges/expo-core.ts`
 *   - `@react-native-async-storage/async-storage`, `expo-secure-store` -> `bridges/storage.ts`
 *
 * Wave 2 (`status: 'planned'`, extensible slots):
 *   - `expo-router`, `react-native-reanimated`, `react-native-gesture-handler`, `react-native-svg`
 *   - 10 Expo SDKs: `expo-camera`, `expo-haptics`, `expo-notifications`, `expo-file-system`,
 *     `expo-av`, `expo-constants`, `expo-device`, `expo-clipboard`, `expo-sharing`, `expo-linking`
 */
export const DEFAULT_BRIDGE_REGISTRY_ENTRIES: readonly BridgeRegistryEntry[] = [
  // --------------------------------------------------------------------------
  // Wave 1: Implemented Authoritative Bridges
  // --------------------------------------------------------------------------
  {
    packageName: 'expo-image',
    status: 'implemented',
    wave: 1,
    category: 'expo-core',
    entrypoint: EXPO_CORE_BRIDGE_PATH,
    exportNamespace: 'ExpoImage',
    namedExports: ['Image'],
    defaultExport: 'ExpoImage',
    description: 'High-fidelity Image component backed by OpenPeach Scene IR & Skia renderer.',
  },
  {
    packageName: 'expo-font',
    status: 'implemented',
    wave: 1,
    category: 'expo-core',
    entrypoint: EXPO_CORE_BRIDGE_PATH,
    exportNamespace: 'ExpoFont',
    namedExports: ['useFonts', 'loadAsync', 'isLoaded', 'isLoading'],
    defaultExport: 'ExpoFont',
    description: 'Custom font loading bridge wired to Skia font registry and MockBridgeBus.',
  },
  {
    packageName: 'expo-image-picker',
    status: 'implemented',
    wave: 1,
    category: 'expo-core',
    entrypoint: EXPO_CORE_BRIDGE_PATH,
    exportNamespace: 'ExpoImagePicker',
    namedExports: [
      'MediaTypeOptions',
      'PermissionStatus',
      'requestMediaLibraryPermissionsAsync',
      'getMediaLibraryPermissionsAsync',
      'requestCameraPermissionsAsync',
      'getCameraPermissionsAsync',
      'launchImageLibraryAsync',
      'launchCameraAsync',
    ],
    defaultExport: 'ExpoImagePicker',
    description: 'Media library & camera picker bridge wired to MockBridgeBus.',
  },
  {
    packageName: 'expo-location',
    status: 'implemented',
    wave: 1,
    category: 'expo-core',
    entrypoint: EXPO_CORE_BRIDGE_PATH,
    exportNamespace: 'ExpoLocation',
    namedExports: [
      'PermissionStatus',
      'Accuracy',
      'requestForegroundPermissionsAsync',
      'getForegroundPermissionsAsync',
      'getCurrentPositionAsync',
      'watchPositionAsync',
    ],
    defaultExport: 'ExpoLocation',
    description: 'Foreground location & watcher bridge wired to MockBridgeBus and Geolocation API.',
  },
  {
    packageName: '@react-native-async-storage/async-storage',
    status: 'implemented',
    wave: 1,
    category: 'storage',
    entrypoint: STORAGE_BRIDGE_PATH,
    namedExports: [
      'AsyncStorage',
      'getItem',
      'setItem',
      'removeItem',
      'mergeItem',
      'multiGet',
      'multiSet',
      'multiRemove',
      'multiMerge',
      'getAllKeys',
      'clear',
      'resetStorageBridges',
    ],
    defaultExport: 'AsyncStorage',
    description: 'Persistent key-value AsyncStorage bridge with Bun/Web storage backends.',
  },
  {
    packageName: '@react-native-community/async-storage',
    status: 'implemented',
    wave: 1,
    category: 'storage',
    entrypoint: STORAGE_BRIDGE_PATH,
    namedExports: [
      'AsyncStorage',
      'getItem',
      'setItem',
      'removeItem',
      'mergeItem',
      'multiGet',
      'multiSet',
      'multiRemove',
      'multiMerge',
      'getAllKeys',
      'clear',
      'resetStorageBridges',
    ],
    defaultExport: 'AsyncStorage',
    description: 'Legacy @react-native-community/async-storage alias backed by AsyncStorage bridge.',
  },
  {
    packageName: 'react-native-mmkv',
    status: 'implemented',
    wave: 1,
    category: 'storage',
    entrypoint: STORAGE_BRIDGE_PATH,
    namedExports: [
      'MMKV',
      'Mode',
      'createMMKV',
      'useMMKV',
      'useMMKVString',
      'useMMKVNumber',
      'useMMKVBoolean',
      'useMMKVObject',
      'useMMKVBuffer',
    ],
    defaultExport: 'MMKV',
    description: 'In-memory synchronous MMKV key-value store bridge and hooks.',
  },
  {
    packageName: 'expo-secure-store',
    status: 'implemented',
    wave: 1,
    category: 'storage',
    entrypoint: STORAGE_BRIDGE_PATH,
    namedExports: [
      'SecureStore',
      'isAvailableAsync',
      'getItemAsync',
      'setItemAsync',
      'deleteItemAsync',
      'SecureStoreInvalidKeyError',
      'resetStorageBridges',
    ],
    defaultExport: 'SecureStore',
    description: 'Namespace-isolated SecureStore bridge with key validation.',
  },

  // --------------------------------------------------------------------------
  // Wave 2: Extensible Slots — Core RN / Expo Ecosystem Libraries
  // --------------------------------------------------------------------------
  {
    packageName: 'expo-router',
    status: 'implemented',
    wave: 2,
    category: 'navigation',
    entrypoint: EXPO_ROUTER_BRIDGE_PATH,
    namedExports: [
      'ExpoRouter',
      'ExpoRouterProvider',
      'ExpoRouterStore',
      'createExpoRouterStore',
      'expoRouterStore',
      'resetExpoRouterStore',
      'router',
      'Stack',
      'Tabs',
      'Slot',
      'Link',
      'Redirect',
      'Unmatched',
      'NativeTabs',
      'useRouter',
      'useLocalSearchParams',
      'useGlobalSearchParams',
      'usePathname',
      'useSegments',
      'useFocusEffect',
      'useNavigation',
      'useRootNavigationState',
      'matchExpoRoute',
      'parseHref',
      'parseDeepLinkToHref',
      'normalizePathname',
      'DefaultTheme',
      'DarkTheme',
      'ThemeProvider',
      'useTheme',
    ],
    defaultExport: 'ExpoRouter',
    matchSubpaths: true,
    description: 'File-based navigation, nested _layout composition, and Linking-synced Expo Router bridge.',
  },
  {
    packageName: 'react-native-reanimated',
    status: 'implemented',
    wave: 2,
    category: 'animation',
    entrypoint: REANIMATED_BRIDGE_PATH,
    namedExports: [
      'REANIMATED_SHARED_VALUE_BRAND',
      'REANIMATED_ANIMATION_BRAND',
      'REANIMATED_STYLE_BRAND',
      'Extrapolation',
      'Extrapolate',
      'ReduceMotion',
      'Easing',
      'interpolate',
      'interpolateColor',
      'stepReanimatedClock',
      'attachReanimatedFrameLoop',
      'detachReanimatedFrameLoop',
      'getActiveReanimatedCount',
      'resetReanimatedEngine',
      'isAnimationDescriptor',
      'isSharedValue',
      'isReanimatedStyleHandle',
      'withTiming',
      'withSpring',
      'withDecay',
      'withSequence',
      'withDelay',
      'withRepeat',
      'makeMutable',
      'cancelAnimation',
      'useSharedValue',
      'useDerivedValue',
      'useAnimatedStyle',
      'useAnimatedProps',
      'runOnJS',
      'runOnUI',
      'createAnimatedComponent',
      'clamp',
      'useAnimatedRef',
      'useScrollViewOffset',
      'scrollTo',
      'useAnimatedReaction',
      'useHandler',
      'useEvent',
      'AnimatedView',
      'AnimatedText',
      'AnimatedImage',
      'AnimatedScrollView',
      'Animated',
    ],
    defaultExport: 'Animated',
    description: 'Wave 2 bridge: FrameLoop-driven shared values, animated styles, and spring/timing engine.',
  },
  {
    packageName: 'react-native-gesture-handler',
    status: 'implemented',
    wave: 2,
    category: 'gesture',
    entrypoint: GESTURE_HANDLER_BRIDGE_PATH,
    namedExports: [
      'Directions',
      'State',
      'TapGestureBuilder',
      'PanGestureBuilder',
      'PinchGestureBuilder',
      'RotationGestureBuilder',
      'LongPressGestureBuilder',
      'FlingGestureBuilder',
      'ComposedGesture',
      'Gesture',
      'createGestureRunner',
      'getOrCreateGestureRunner',
      'dispatchGesturePointerEvent',
      'GestureHandlerRootView',
      'GestureDetector',
      'PanGestureHandler',
      'useTapGesture',
      'usePanGesture',
      'usePinchGesture',
      'useRotationGesture',
      'useLongPressGesture',
      'useFlingGesture',
      'useSimultaneousGestures',
      'useExclusiveGestures',
      'useRaceGestures',
      'TouchableOpacity',
      'TouchableHighlight',
      'TouchableWithoutFeedback',
      'RectButton',
      'BorderlessButton',
      'BaseButton',
      'ScrollView',
      'FlatList',
      'TextInput',
    ],
    description: 'Wave 2 bridge: multi-touch Gesture builders (Tap/Pan/Pinch/Rotation/LongPress/Fling) and combinators.',
  },
  {
    packageName: 'react-native-svg',
    status: 'implemented',
    wave: 2,
    category: 'graphics',
    entrypoint: SVG_BRIDGE_PATH,
    namedExports: [
      'Svg',
      'Path',
      'Rect',
      'Circle',
      'Ellipse',
      'Line',
      'Polyline',
      'Polygon',
      'G',
      'Defs',
      'LinearGradient',
      'RadialGradient',
      'Stop',
      'ClipPath',
      'Text',
      'TSpan',
      'SvgXml',
      'parseSvgXml',
      'parseSvgXmlToVectorDrawList',
      'lowerSvgReactTreeToVectorDrawList',
      'parseViewBox',
      'parseSvgPoints',
      'parseSvgTransform',
    ],
    defaultExport: 'Svg',
    matchSubpaths: true,
    description: 'Wave 2 bridge: vector SVG primitives and SvgXml lowered to OpenPeach CanvasKit VectorDrawList.',
  },

  // --------------------------------------------------------------------------
  // Wave 2: Implemented 10 High-Frequency Expo / RN SDK Bridges (expo-extended.ts)
  // --------------------------------------------------------------------------
  {
    packageName: 'expo-camera',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoCamera',
    namedExports: [
      'CameraView',
      'CameraType',
      'PermissionStatus',
      'useCameraPermissions',
      'getCameraPermissionsAsync',
      'requestCameraPermissionsAsync',
      'takePictureAsync',
    ],
    defaultExport: 'ExpoCamera',
    description: 'CameraView, useCameraPermissions, and mock-frame takePictureAsync bridge.',
  },
  {
    packageName: 'expo-haptics',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoHaptics',
    namedExports: [
      'ImpactFeedbackStyle',
      'NotificationFeedbackType',
      'impactAsync',
      'notificationAsync',
      'selectionAsync',
    ],
    defaultExport: 'ExpoHaptics',
    description: 'Haptic feedback bridge wired to MockBridgeBus + optional Web Vibration API.',
  },
  {
    packageName: 'expo-notifications',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoNotifications',
    namedExports: [
      'PermissionStatus',
      'DEFAULT_ACTION_IDENTIFIER',
      'setNotificationHandler',
      'getPermissionsAsync',
      'requestPermissionsAsync',
      'scheduleNotificationAsync',
      'cancelScheduledNotificationAsync',
      'cancelAllScheduledNotificationsAsync',
      'getAllScheduledNotificationsAsync',
      'addNotificationReceivedListener',
      'addNotificationResponseReceivedListener',
      'triggerMockNotificationResponse',
    ],
    defaultExport: 'ExpoNotifications',
    description: 'Local & push notification scheduling and listener bridge wired to MockBridgeBus.',
  },
  {
    packageName: 'expo-file-system',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoFileSystem',
    namedExports: [
      'EncodingType',
      'documentDirectory',
      'cacheDirectory',
      'writeAsStringAsync',
      'readAsStringAsync',
      'getInfoAsync',
      'makeDirectoryAsync',
      'deleteAsync',
      'copyAsync',
      'readDirectoryAsync',
    ],
    defaultExport: 'ExpoFileSystem',
    description: 'previewId-isolated virtual filesystem bridge (zero host disk I/O).',
  },
  {
    packageName: 'expo-av',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoAV',
    namedExports: ['Audio', 'Video', 'ResizeMode'],
    defaultExport: 'ExpoAV',
    description: 'Audio.Sound and Video playback state machine bridge wired to MockBridgeBus.',
  },
  {
    packageName: 'expo-audio',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoAudio',
    namedExports: [
      'Audio',
      'useAudioPlayer',
      'createAudioPlayer',
      'getPermissionsAsync',
      'requestPermissionsAsync',
    ],
    defaultExport: 'ExpoAudio',
    description: 'Modern expo-audio player hook & state machine bridge wired to MockBridgeBus.',
  },
  {
    packageName: 'expo-constants',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoConstants',
    namedExports: [
      'ExecutionEnvironment',
      'executionEnvironment',
      'appOwnership',
      'expoConfig',
      'manifest2',
      'deviceName',
      'statusBarHeight',
      'systemFonts',
    ],
    defaultExport: 'ExpoConstants',
    description: 'App manifest, statusBarHeight, systemFonts, and runtime constants bridge.',
  },
  {
    packageName: 'expo-device',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoDevice',
    namedExports: [
      'DeviceType',
      'isDevice',
      'brand',
      'manufacturer',
      'modelName',
      'osName',
      'osVersion',
      'deviceType',
      'getDeviceTypeAsync',
    ],
    defaultExport: 'ExpoDevice',
    description: 'Device model, OS version, and form-factor metadata bridge.',
  },
  {
    packageName: 'expo-clipboard',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoClipboard',
    namedExports: ['setStringAsync', 'getStringAsync', 'hasStringAsync', 'addClipboardListener'],
    defaultExport: 'ExpoClipboard',
    description: 'Clipboard bridge backed by MockBridgeBus and previewId state.',
  },
  {
    packageName: 'expo-sharing',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'ExpoSharing',
    namedExports: ['isAvailableAsync', 'shareAsync'],
    defaultExport: 'ExpoSharing',
    description: 'Share sheet bridge emitting share previews to MockBridgeBus & Mock Panel.',
  },
  {
    packageName: '@react-native-community/netinfo',
    status: 'implemented',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: EXPO_EXTENDED_BRIDGE_PATH,
    exportNamespace: 'NetInfo',
    namedExports: ['NetInfoStateType', 'fetch', 'addEventListener', 'useNetInfo'],
    defaultExport: 'NetInfo',
    description: 'Network connectivity bridge (fetch, addEventListener, useNetInfo) driven by Mock Panel.',
  },
  {
    packageName: 'expo-linking',
    status: 'planned',
    wave: 2,
    category: 'expo-sdk',
    entrypoint: null,
    description: 'Wave 2 slot: URL creation, parsing, and deep-link listener bridge.',
  },
];

const mutableBridgeRegistry = new Map<string, BridgeRegistryEntry>(
  DEFAULT_BRIDGE_REGISTRY_ENTRIES.map((entry) => [entry.packageName, { ...entry }])
);

/** Read-only view of the unified RN/Expo bridge registry. */
export const BRIDGE_REGISTRY: ReadonlyMap<string, BridgeRegistryEntry> = mutableBridgeRegistry;

/**
 * Extracts the canonical npm package name from a bare module specifier
 * (e.g. `'expo-router/entry'` -> `'expo-router'`, `'@scope/pkg/sub'` -> `'@scope/pkg'`).
 */
export function extractCanonicalPackageName(specifier: string): string | null {
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('node:')
  ) {
    return null;
  }
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) {
    if (parts.length < 2 || !parts[1]) return null;
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] || null;
}

/**
 * Looks up a registry entry for an exact package name or (when `matchSubpaths` is true)
 * a subpath import under that package.
 */
export function getBridgeEntry(specifier: string): BridgeRegistryEntry | undefined {
  const exact = mutableBridgeRegistry.get(specifier);
  if (exact) return exact;

  const pkgName = extractCanonicalPackageName(specifier);
  if (!pkgName || pkgName === specifier) return undefined;

  const pkgEntry = mutableBridgeRegistry.get(pkgName);
  if (pkgEntry?.matchSubpaths) {
    return pkgEntry;
  }
  return undefined;
}

/**
 * Returns the registry entry ONLY if it has an authoritative implemented bridge entrypoint.
 */
export function getImplementedBridgeEntry(
  specifier: string
): ImplementedBridgeRegistryEntry | undefined {
  const entry = getBridgeEntry(specifier);
  if (!entry || entry.status !== 'implemented' || !entry.entrypoint) {
    return undefined;
  }
  return entry as ImplementedBridgeRegistryEntry;
}

/** Returns `true` if `specifier` is backed by an implemented bridge in the unified registry. */
export function hasImplementedBridge(specifier: string): boolean {
  return getImplementedBridgeEntry(specifier) !== undefined;
}

/** Returns `true` if `specifier` exists in the unified registry (implemented or Wave 2 planned slot). */
export function isRegisteredBridgePackage(specifier: string): boolean {
  return getBridgeEntry(specifier) !== undefined;
}

/** Lists all canonical package names currently backed by an implemented bridge. */
export function listImplementedBridgePackages(): string[] {
  const out: string[] = [];
  for (const entry of mutableBridgeRegistry.values()) {
    if (entry.status === 'implemented' && entry.entrypoint) {
      out.push(entry.packageName);
    }
  }
  return out;
}

/** Lists all canonical package names in the registry (both Wave 1 implemented and Wave 2 planned). */
export function listRegisteredBridgePackages(): string[] {
  return Array.from(mutableBridgeRegistry.keys());
}

/**
 * Returns the deduplicated set of absolute bridge entrypoint paths that must be
 * marked `external: true` during `Bun.build` so bundled modules share host singletons.
 */
export function getImplementedBridgeEntrypoints(): Set<string> {
  const paths = new Set<string>();
  for (const entry of mutableBridgeRegistry.values()) {
    if (entry.status === 'implemented' && entry.entrypoint) {
      paths.add(path.resolve(entry.entrypoint));
    }
  }
  return paths;
}

/**
 * Registers or updates a bridge entry (e.g. activating a Wave 2 slot or registering
 * a custom bridge in tests). Validates that implemented entries provide a non-empty entrypoint.
 */
export function registerBridgeEntry(entry: BridgeRegistryEntry): void {
  if (!entry.packageName || typeof entry.packageName !== 'string') {
    throw new Error('registerBridgeEntry: packageName must be a non-empty string');
  }
  if (entry.status === 'implemented' && !entry.entrypoint) {
    throw new Error(
      `registerBridgeEntry: implemented bridge "${entry.packageName}" must specify a non-null entrypoint`
    );
  }
  mutableBridgeRegistry.set(entry.packageName, {
    ...entry,
    entrypoint: entry.entrypoint ? path.resolve(entry.entrypoint) : null,
  });
}

/** Restores the registry to its built-in default entries (useful in tests). */
export function resetBridgeRegistry(): void {
  mutableBridgeRegistry.clear();
  for (const entry of DEFAULT_BRIDGE_REGISTRY_ENTRIES) {
    mutableBridgeRegistry.set(entry.packageName, { ...entry });
  }
}

/**
 * Generates the ESM facade source code loaded by `Bun.build` for an implemented
 * registry bridge, delegating to the externalized host singleton entrypoint.
 */
export function generateBridgeWrapperSource(entry: ImplementedBridgeRegistryEntry): string {
  const targetLiteral = JSON.stringify(path.resolve(entry.entrypoint));

  if (entry.exportNamespace) {
    const ns = entry.exportNamespace;
    const namedList =
      entry.namedExports && entry.namedExports.length > 0
        ? `export const { ${entry.namedExports.join(', ')} } = ${ns};\n`
        : '';
    const defaultName = entry.defaultExport ?? ns;
    return `import { ${ns} } from ${targetLiteral};\n${namedList}export default ${defaultName};\n`;
  }

  if (entry.namedExports && entry.namedExports.length > 0) {
    const imports = entry.namedExports.join(', ');
    const defaultExportLine = entry.defaultExport
      ? `export default ${entry.defaultExport};\n`
      : '';
    return `import { ${imports} } from ${targetLiteral};\nexport { ${imports} };\n${defaultExportLine}`;
  }

  const hostMod = require(path.resolve(entry.entrypoint)) as Record<string, unknown>;
  const exportNames = Object.keys(hostMod).filter(
    (k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && k !== 'default'
  );
  const namedReExports =
    exportNames.length > 0 ? `export const { ${exportNames.join(', ')} } = __openpeachBridge;\n` : '';
  return `import * as __openpeachBridge from ${targetLiteral};\n${namedReExports}export default __openpeachBridge.default ?? __openpeachBridge;\n`;
}
