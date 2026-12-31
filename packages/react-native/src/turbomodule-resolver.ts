/**
 * @openpeach/react-native — TurboModule & ExpoModulesCore Host Module Resolver
 *
 * Resolves `expo-router` and Expo / React Native JS+native modules (`expo-image`,
 * `expo-font`, `@react-native-async-storage/async-storage`, `expo-secure-store`,
 * `react-native-mmkv`, `react-native-reanimated`, `react-native-gesture-handler`,
 * `react-native-svg`, and Expo SDK modules) through TurboModule (`__turboModuleProxy` /
 * `TurboModuleRegistry`) and `ExpoModulesCore` (`globalThis.expo.modules`) host
 * bindings without relying on legacy `bridges/registry.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../../core/src/package-paths.ts';

export type TurboExpoBindingKind = 'turbomodule' | 'expo-modules-core';

export interface TurboExpoModuleBinding {
  /** Canonical npm package name (e.g. `'expo-image'`, `'@react-native-async-storage/async-storage'`). */
  readonly packageName: string;
  /** Host dispatch architecture (`'turbomodule'` or `'expo-modules-core'`). */
  readonly bindingKind: TurboExpoBindingKind;
  /** Native module name registered in `__turboModuleProxy` or `globalThis.expo.modules`. */
  readonly nativeModuleName: string;
  /** Absolute path to the host runtime implementation (marked `external: true` during bundling). */
  readonly hostModulePath: string;
  /** Optional namespace object inside `hostModulePath` holding the module API. */
  readonly exportNamespace?: string;
  /** Named symbols exported by the resolved module. */
  readonly namedExports?: readonly string[];
  /** Exported symbol used as the module's `default` export. */
  readonly defaultExport?: string;
  /** Whether subpath imports like `<packageName>/...` resolve through this binding. */
  readonly matchSubpaths?: boolean;
}

function resolveHostRuntimePath(relativeFromRuntime: string): string {
  const localCandidate = path.resolve(import.meta.dir, './runtime', relativeFromRuntime);
  if (fs.existsSync(localCandidate)) {
    return localCandidate;
  }
  const pkgRoot = resolvePackageRoot();
  const repoCandidate = path.join(
    pkgRoot,
    'packages/react-native/src/runtime',
    relativeFromRuntime,
  );
  if (fs.existsSync(repoCandidate)) {
    return repoCandidate;
  }
  return path.join(pkgRoot, 'dist/runtime', relativeFromRuntime);
}

const HOST_RN_RUNTIME_PATH = (() => {
  const local = path.resolve(import.meta.dir, './index.ts');
  if (fs.existsSync(local)) return local;
  return path.join(resolvePackageRoot(), 'packages/react-native/src/index.ts');
})();

const HOST_EXPO_CORE_PATH = resolveHostRuntimePath('expo-core.ts');
const HOST_STORAGE_PATH = resolveHostRuntimePath('storage.ts');
const HOST_EXPO_ROUTER_PATH = resolveHostRuntimePath('expo-router.ts');
const HOST_REANIMATED_PATH = resolveHostRuntimePath('reanimated.ts');
const HOST_GESTURE_HANDLER_PATH = resolveHostRuntimePath('gesture-handler.ts');
const HOST_SVG_PATH = resolveHostRuntimePath('svg.ts');
const HOST_EXPO_EXTENDED_PATH = resolveHostRuntimePath('expo-extended.ts');
const HOST_SQLITE_PATH = resolveHostRuntimePath('sqlite.ts');
const HOST_MAPS_PATH = resolveHostRuntimePath('maps.ts');
const HOST_WEBVIEW_PATH = resolveHostRuntimePath('webview.ts');
const HOST_VISUAL_PRIMITIVES_PATH = resolveHostRuntimePath('visual-primitives.ts');
const HOST_NAV_SHEETS_PATH = resolveHostRuntimePath('navigation-and-sheets.ts');
const HOST_SECURITY_AUTH_PATH = resolveHostRuntimePath('security-and-auth.ts');

/**
 * Authoritative TurboModule and `ExpoModulesCore` host binding table consumed by
 * `bundler.ts` and `project-resolver.ts`.
 */
export const DEFAULT_TURBO_EXPO_BINDINGS: readonly TurboExpoModuleBinding[] = [
  // ExpoModulesCore host bindings
  {
    packageName: 'expo-router',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoRouter',
    hostModulePath: HOST_EXPO_ROUTER_PATH,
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
      'ErrorBoundary',
      'NativeTabs',
      'useRouter',
      'useLocalSearchParams',
      'useGlobalSearchParams',
      'usePathname',
      'useSegments',
      'useFocusEffect',
      'useNavigation',
      'useRootNavigationState',
      'useLoaderData',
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
  },
  {
    packageName: 'expo-image',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoImage',
    hostModulePath: HOST_EXPO_CORE_PATH,
    exportNamespace: 'ExpoImage',
    namedExports: ['Image'],
    defaultExport: 'ExpoImage',
  },
  {
    packageName: 'expo-font',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoFontLoader',
    hostModulePath: HOST_EXPO_CORE_PATH,
    exportNamespace: 'ExpoFont',
    namedExports: ['useFonts', 'loadAsync', 'isLoaded', 'isLoading'],
    defaultExport: 'ExpoFont',
  },
  {
    packageName: 'expo-image-picker',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExponentImagePicker',
    hostModulePath: HOST_EXPO_CORE_PATH,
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
  },
  {
    packageName: 'expo-location',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoLocation',
    hostModulePath: HOST_EXPO_CORE_PATH,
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
  },
  {
    packageName: 'expo-secure-store',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoSecureStore',
    hostModulePath: HOST_STORAGE_PATH,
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
  },

  // TurboModule host bindings (Storage, Animation, Gesture, Vector Graphics)
  {
    packageName: '@react-native-async-storage/async-storage',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNCAsyncStorage',
    hostModulePath: HOST_STORAGE_PATH,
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
  },
  {
    packageName: '@react-native-community/async-storage',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNCAsyncStorage',
    hostModulePath: HOST_STORAGE_PATH,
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
  },
  {
    packageName: 'react-native-mmkv',
    bindingKind: 'turbomodule',
    nativeModuleName: 'MMKV',
    hostModulePath: HOST_STORAGE_PATH,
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
  },
  {
    packageName: 'react-native-reanimated',
    bindingKind: 'turbomodule',
    nativeModuleName: 'ReanimatedModule',
    hostModulePath: HOST_REANIMATED_PATH,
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
      'useAnimatedScrollHandler',
      'useReducedMotion',
      'scrollTo',
      'useAnimatedReaction',
      'useHandler',
      'useEvent',
      'FadeIn',
      'FadeOut',
      'FadeInDown',
      'FadeInUp',
      'FadeOutDown',
      'FadeOutUp',
      'SlideInRight',
      'SlideOutRight',
      'SlideInLeft',
      'SlideOutLeft',
      'SlideInUp',
      'SlideInDown',
      'SlideOutUp',
      'SlideOutDown',
      'ZoomIn',
      'ZoomOut',
      'Layout',
      'LinearTransition',
      'CurvedTransition',
      'SequencedTransition',
      'AnimatedView',
      'AnimatedText',
      'AnimatedImage',
      'AnimatedScrollView',
      'addWhitelistedUIProps',
      'addWhitelistedNativeProps',
      'Animated',
    ],
    defaultExport: 'Animated',
  },
  {
    packageName: 'react-native-gesture-handler',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNGestureHandlerModule',
    hostModulePath: HOST_GESTURE_HANDLER_PATH,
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
  },
  {
    packageName: 'react-native-svg',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNSVGSvgViewModule',
    hostModulePath: HOST_SVG_PATH,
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
  },

  // ExpoModulesCore Extended SDK Modules
  {
    packageName: 'expo-camera',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoCamera',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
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
  },
  {
    packageName: 'expo-haptics',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoHaptics',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
    exportNamespace: 'ExpoHaptics',
    namedExports: [
      'ImpactFeedbackStyle',
      'NotificationFeedbackType',
      'impactAsync',
      'notificationAsync',
      'selectionAsync',
    ],
    defaultExport: 'ExpoHaptics',
  },
  {
    packageName: 'expo-notifications',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoNotifications',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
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
  },
  {
    packageName: 'expo-file-system',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoFileSystem',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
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
  },
  {
    packageName: 'expo-av',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoAV',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
    exportNamespace: 'ExpoAV',
    namedExports: ['Audio', 'Video', 'ResizeMode'],
    defaultExport: 'ExpoAV',
  },
  {
    packageName: 'expo-audio',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoAudio',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
    exportNamespace: 'ExpoAudio',
    namedExports: [
      'Audio',
      'useAudioPlayer',
      'createAudioPlayer',
      'getPermissionsAsync',
      'requestPermissionsAsync',
    ],
    defaultExport: 'ExpoAudio',
  },
  {
    packageName: 'expo-constants',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExponentConstants',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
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
  },
  {
    packageName: 'expo-device',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoDevice',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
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
  },
  {
    packageName: 'expo-clipboard',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoClipboard',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
    exportNamespace: 'ExpoClipboard',
    namedExports: [
      'setStringAsync',
      'getStringAsync',
      'hasStringAsync',
      'addClipboardListener',
    ],
    defaultExport: 'ExpoClipboard',
  },
  {
    packageName: 'expo-sharing',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoSharing',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
    exportNamespace: 'ExpoSharing',
    namedExports: ['isAvailableAsync', 'shareAsync'],
    defaultExport: 'ExpoSharing',
  },
  {
    packageName: '@react-native-community/netinfo',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNCNetInfo',
    hostModulePath: HOST_EXPO_EXTENDED_PATH,
    exportNamespace: 'NetInfo',
    namedExports: ['NetInfoStateType', 'fetch', 'addEventListener', 'useNetInfo'],
    defaultExport: 'NetInfo',
  },

  // Production Top-100 Runtime Modules (SQLite, Maps, WebView, Visual Primitives, Nav/Sheets, Security/Auth)
  {
    packageName: 'expo-sqlite',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoSQLite',
    hostModulePath: HOST_SQLITE_PATH,
    namedExports: [
      'SQLiteDatabase',
      'SQLiteStatement',
      'openDatabaseSync',
      'openDatabaseAsync',
      'deleteDatabaseSync',
      'deleteDatabaseAsync',
      'SQLiteProvider',
      'useSQLiteContext',
      'resetSQLiteDatabases',
    ],
    defaultExport: 'ExpoSQLite',
    matchSubpaths: true,
  },
  {
    packageName: 'react-native-maps',
    bindingKind: 'turbomodule',
    nativeModuleName: 'AIRMap',
    hostModulePath: HOST_MAPS_PATH,
    namedExports: [
      'MapView',
      'Marker',
      'Callout',
      'Polyline',
      'Polygon',
      'Circle',
      'UrlTile',
      'LocalTile',
      'Overlay',
      'Heatmap',
      'Geojson',
      'PROVIDER_GOOGLE',
      'PROVIDER_DEFAULT',
      'MAP_TYPES',
    ],
    defaultExport: 'MapView',
    matchSubpaths: true,
  },
  {
    packageName: 'react-native-webview',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNCWebView',
    hostModulePath: HOST_WEBVIEW_PATH,
    namedExports: ['WebView'],
    defaultExport: 'WebView',
    matchSubpaths: true,
  },
  {
    packageName: 'expo-linear-gradient',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoLinearGradient',
    hostModulePath: HOST_VISUAL_PRIMITIVES_PATH,
    exportNamespace: 'ExpoLinearGradientModule',
    namedExports: ['LinearGradient', 'buildLinearGradientStyle'],
    defaultExport: 'ExpoLinearGradientModule',
  },
  {
    packageName: 'react-native-linear-gradient',
    bindingKind: 'turbomodule',
    nativeModuleName: 'BVLinearGradient',
    hostModulePath: HOST_VISUAL_PRIMITIVES_PATH,
    namedExports: ['LinearGradient', 'buildLinearGradientStyle'],
    defaultExport: 'LinearGradient',
  },
  {
    packageName: '@react-native-masked-view/masked-view',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNCMaskedView',
    hostModulePath: HOST_VISUAL_PRIMITIVES_PATH,
    namedExports: ['MaskedView'],
    defaultExport: 'MaskedView',
  },
  {
    packageName: 'lottie-react-native',
    bindingKind: 'turbomodule',
    nativeModuleName: 'LottieAnimationView',
    hostModulePath: HOST_VISUAL_PRIMITIVES_PATH,
    namedExports: ['LottieView', 'parseLottieAnimation'],
    defaultExport: 'LottieView',
  },
  {
    packageName: '@shopify/react-native-skia',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNSkia',
    hostModulePath: HOST_VISUAL_PRIMITIVES_PATH,
    exportNamespace: 'ReactNativeSkia',
    namedExports: [
      'Skia',
      'Canvas',
      'Rect',
      'RoundedRect',
      'Circle',
      'Oval',
      'Path',
      'Line',
      'Text',
      'Group',
      'LinearGradient',
      'RadialGradient',
      'Paint',
      'Fill',
      'Shadow',
      'Blur',
      'Image',
      'vec',
      'useFont',
      'useImage',
      'useCanvasRef',
      'useValue',
      'lowerSkiaChildrenToVectorOps',
    ],
    defaultExport: 'ReactNativeSkia',
  },
  {
    packageName: 'react-native-view-shot',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNViewShot',
    hostModulePath: HOST_VISUAL_PRIMITIVES_PATH,
    exportNamespace: 'ViewShotModule',
    namedExports: ['ViewShot', 'captureRef', 'captureScreen', 'releaseCapture', 'getCapturedViewShot'],
    defaultExport: 'ViewShot',
  },
  {
    packageName: '@gorhom/bottom-sheet',
    bindingKind: 'turbomodule',
    nativeModuleName: 'GorhomBottomSheet',
    hostModulePath: HOST_NAV_SHEETS_PATH,
    exportNamespace: 'GorhomBottomSheet',
    namedExports: [
      'BottomSheet',
      'BottomSheetModal',
      'BottomSheetModalProvider',
      'BottomSheetView',
      'BottomSheetScrollView',
      'BottomSheetFlatList',
      'BottomSheetSectionList',
      'BottomSheetTextInput',
      'BottomSheetBackdrop',
      'BottomSheetHandle',
      'BottomSheetFooter',
      'useBottomSheet',
      'useBottomSheetModal',
      'useBottomSheetDynamicSnapPoints',
    ],
    defaultExport: 'BottomSheet',
  },
  {
    packageName: 'react-native-pager-view',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNCViewPager',
    hostModulePath: HOST_NAV_SHEETS_PATH,
    namedExports: ['PagerView'],
    defaultExport: 'PagerView',
  },
  {
    packageName: '@react-navigation/drawer',
    bindingKind: 'turbomodule',
    nativeModuleName: 'ReactNavigationDrawer',
    hostModulePath: HOST_NAV_SHEETS_PATH,
    exportNamespace: 'ReactNavigationDrawer',
    namedExports: [
      'createDrawerNavigator',
      'DrawerContentScrollView',
      'DrawerItemList',
      'DrawerItem',
      'useDrawerStatus',
      'useDrawerProgress',
      'DrawerStatusContext',
    ],
    defaultExport: 'ReactNavigationDrawer',
  },
  {
    packageName: '@react-navigation/material-top-tabs',
    bindingKind: 'turbomodule',
    nativeModuleName: 'ReactNavigationMaterialTopTabs',
    hostModulePath: HOST_NAV_SHEETS_PATH,
    exportNamespace: 'ReactNavigationMaterialTopTabs',
    namedExports: ['createMaterialTopTabNavigator'],
    defaultExport: 'ReactNavigationMaterialTopTabs',
  },
  {
    packageName: '@react-native-community/datetimepicker',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNDateTimePicker',
    hostModulePath: HOST_NAV_SHEETS_PATH,
    exportNamespace: 'RNDateTimePickerModule',
    namedExports: ['DateTimePicker', 'DateTimePickerAndroid'],
    defaultExport: 'DateTimePicker',
  },
  {
    packageName: 'react-native-keyboard-controller',
    bindingKind: 'turbomodule',
    nativeModuleName: 'KeyboardController',
    hostModulePath: HOST_NAV_SHEETS_PATH,
    exportNamespace: 'RNKeyboardControllerModule',
    namedExports: [
      'KeyboardProvider',
      'KeyboardAvoidingView',
      'KeyboardAwareScrollView',
      'KeyboardStickyView',
      'KeyboardToolbar',
      'useKeyboardHandler',
      'useReanimatedKeyboardAnimation',
      'KeyboardController',
      'KeyboardEvents',
      'AndroidSoftInputModes',
    ],
    defaultExport: 'RNKeyboardControllerModule',
  },
  {
    packageName: 'react-native-video',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RCTVideo',
    hostModulePath: HOST_NAV_SHEETS_PATH,
    exportNamespace: 'RNVideoModule',
    namedExports: ['Video', 'ResizeMode'],
    defaultExport: 'Video',
  },
  {
    packageName: 'expo-crypto',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoCrypto',
    hostModulePath: HOST_SECURITY_AUTH_PATH,
    exportNamespace: 'ExpoCrypto',
    namedExports: [
      'CryptoDigestAlgorithm',
      'CryptoEncoding',
      'digestStringAsync',
      'digest',
      'randomUUID',
      'getRandomBytes',
      'getRandomBytesAsync',
      'getRandomValues',
    ],
    defaultExport: 'ExpoCrypto',
  },
  {
    packageName: 'react-native-keychain',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNKeychainManager',
    hostModulePath: HOST_SECURITY_AUTH_PATH,
    exportNamespace: 'Keychain',
    namedExports: [
      'ACCESSIBLE',
      'ACCESS_CONTROL',
      'AUTHENTICATION_TYPE',
      'BIOMETRY_TYPE',
      'SECURITY_LEVEL',
      'STORAGE_TYPE',
      'setGenericPassword',
      'getGenericPassword',
      'resetGenericPassword',
      'hasGenericPassword',
      'getAllGenericPasswordServices',
      'setInternetCredentials',
      'getInternetCredentials',
      'resetInternetCredentials',
      'hasInternetCredentials',
      'getSupportedBiometryType',
      'canImplyAuthentication',
      'resetKeychainStore',
    ],
    defaultExport: 'Keychain',
  },
  {
    packageName: 'expo-auth-session',
    bindingKind: 'expo-modules-core',
    nativeModuleName: 'ExpoAuthSession',
    hostModulePath: HOST_SECURITY_AUTH_PATH,
    exportNamespace: 'ExpoAuthSession',
    namedExports: [
      'ResponseType',
      'Prompt',
      'CodeChallengeMethod',
      'makeRedirectUri',
      'AuthRequest',
      'useAuthRequest',
      'useAutoDiscovery',
      'fetchDiscoveryAsync',
      'exchangeCodeAsync',
      'refreshAsync',
      'revokeAsync',
      'dismiss',
      'setMockAuthSessionResponse',
      'queueMockAuthSessionResponse',
      'triggerMockAuthSessionResponse',
      'resetAuthSessionMocks',
    ],
    defaultExport: 'ExpoAuthSession',
    matchSubpaths: true,
  },
  {
    packageName: 'react-native-permissions',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNPermissions',
    hostModulePath: HOST_SECURITY_AUTH_PATH,
    exportNamespace: 'RNPermissions',
    namedExports: [
      'PERMISSIONS',
      'RESULTS',
      'check',
      'request',
      'checkMultiple',
      'requestMultiple',
      'checkNotifications',
      'requestNotifications',
      'openSettings',
      'openPhotoPicker',
      'setMockPermissionResult',
      'getOpenSettingsCallCount',
      'resetPermissionsState',
    ],
    defaultExport: 'RNPermissions',
  },
  {
    packageName: 'react-native-fs',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNFSManager',
    hostModulePath: HOST_SECURITY_AUTH_PATH,
    exportNamespace: 'RNFS',
    namedExports: [
      'DocumentDirectoryPath',
      'CachesDirectoryPath',
      'TemporaryDirectoryPath',
      'MainBundlePath',
      'LibraryDirectoryPath',
      'ExternalDirectoryPath',
      'DownloadDirectoryPath',
      'mkdir',
      'exists',
      'writeFile',
      'appendFile',
      'readFile',
      'unlink',
      'readdir',
      'readDir',
      'stat',
      'copyFile',
      'moveFile',
      'hash',
      'resetReactNativeFS',
    ],
    defaultExport: 'RNFS',
  },
  {
    packageName: '@dr.pogodin/react-native-fs',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNFSManager',
    hostModulePath: HOST_SECURITY_AUTH_PATH,
    exportNamespace: 'RNFS',
    namedExports: [
      'DocumentDirectoryPath',
      'CachesDirectoryPath',
      'TemporaryDirectoryPath',
      'MainBundlePath',
      'LibraryDirectoryPath',
      'ExternalDirectoryPath',
      'DownloadDirectoryPath',
      'mkdir',
      'exists',
      'writeFile',
      'appendFile',
      'readFile',
      'unlink',
      'readdir',
      'readDir',
      'stat',
      'copyFile',
      'moveFile',
      'hash',
      'resetReactNativeFS',
    ],
    defaultExport: 'RNFS',
  },
  {
    packageName: '@sentry/react-native',
    bindingKind: 'turbomodule',
    nativeModuleName: 'RNSentry',
    hostModulePath: HOST_SECURITY_AUTH_PATH,
    exportNamespace: 'Sentry',
    namedExports: [
      'init',
      'captureException',
      'captureMessage',
      'captureEvent',
      'addBreadcrumb',
      'setUser',
      'setTag',
      'setTags',
      'setExtra',
      'setExtras',
      'setContext',
      'withScope',
      'configureScope',
      'getCurrentScope',
      'wrap',
      'ErrorBoundary',
      'TouchEventBoundary',
      'ReactNavigationInstrumentation',
      'reactNavigationIntegration',
      'mobileReplayIntegration',
      'getSentryCapturedEvents',
      'getSentryBreadcrumbs',
      'getSentryInitOptions',
      'resetSentryState',
    ],
    defaultExport: 'Sentry',
  },
];

const mutableBindings = new Map<string, TurboExpoModuleBinding>(
  DEFAULT_TURBO_EXPO_BINDINGS.map((b) => [b.packageName, { ...b }]),
);

function extractCanonicalPackageName(specifier: string): string | null {
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('node:') ||
    /^[A-Za-z]:[\\/]/.test(specifier)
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
 * Resolves a package specifier to its TurboModule or `ExpoModulesCore` host binding.
 */
export function resolveTurboExpoModuleBinding(
  specifier: string,
): TurboExpoModuleBinding | undefined {
  const exact = mutableBindings.get(specifier);
  if (exact) return exact;

  const pkgName = extractCanonicalPackageName(specifier);
  if (!pkgName || pkgName === specifier) return undefined;

  const pkgBinding = mutableBindings.get(pkgName);
  if (pkgBinding?.matchSubpaths) {
    return pkgBinding;
  }
  return undefined;
}

export function hasTurboExpoModuleBinding(specifier: string): boolean {
  return resolveTurboExpoModuleBinding(specifier) !== undefined;
}

export function listTurboExpoModulePackages(): string[] {
  return Array.from(mutableBindings.keys());
}

export function getTurboExpoHostEntrypoints(): Set<string> {
  const paths = new Set<string>();
  for (const binding of mutableBindings.values()) {
    paths.add(path.resolve(binding.hostModulePath));
  }
  return paths;
}

export function registerTurboExpoModuleBinding(binding: TurboExpoModuleBinding): void {
  mutableBindings.set(binding.packageName, {
    ...binding,
    hostModulePath: path.resolve(binding.hostModulePath),
  });
}

export function resetTurboExpoModuleBindings(): void {
  mutableBindings.clear();
  for (const binding of DEFAULT_TURBO_EXPO_BINDINGS) {
    mutableBindings.set(binding.packageName, { ...binding });
  }
}

/**
 * Generates the ESM module wrapper loaded by `Bun.build` that resolves the
 * package through `globalThis.__turboModuleProxy` (for TurboModules) or
 * `globalThis.expo.modules` (for `ExpoModulesCore` modules), registering the
 * externalized host singleton on the active host proxy when not already bound.
 */
export function generateTurboExpoModuleWrapperSource(binding: TurboExpoModuleBinding): string {
  const targetLiteral = JSON.stringify(path.resolve(binding.hostModulePath));
  const rnRuntimeLiteral = JSON.stringify(HOST_RN_RUNTIME_PATH);
  const nativeNameLiteral = JSON.stringify(binding.nativeModuleName);
  const bindingKindLiteral = JSON.stringify(binding.bindingKind);
  const archLiteral = JSON.stringify(
    binding.bindingKind === 'expo-modules-core' ? 'expo' : 'turbomodule',
  );

  const registerHelper = `
import { NativeModules as __opNativeModules, registerNativeModule as __opRegisterNativeModule } from ${rnRuntimeLiteral};
const __g = globalThis;
const __bindHostModule = (hostApi) => {
  if (!__opNativeModules[${nativeNameLiteral}]) {
    __opRegisterNativeModule(${nativeNameLiteral}, hostApi, {
      architecture: ${archLiteral},
      sourcePath: ${targetLiteral},
    });
  }
  if (${bindingKindLiteral} === 'expo-modules-core') {
    if (__g.expo && __g.expo.modules) {
      const bound = __g.expo.modules[${nativeNameLiteral}];
      if (bound) return bound;
    }
    return __opNativeModules[${nativeNameLiteral}] ?? hostApi;
  }
  if (typeof __g.__turboModuleProxy === 'function') {
    const resolved = __g.__turboModuleProxy(${nativeNameLiteral});
    if (resolved) return resolved;
  }
  return __opNativeModules[${nativeNameLiteral}] ?? hostApi;
};
`;

  if (binding.exportNamespace) {
    const ns = binding.exportNamespace;
    const namedList =
      binding.namedExports && binding.namedExports.length > 0
        ? `export const { ${binding.namedExports.join(', ')} } = __hostMod;\n`
        : '';
    const defaultExpr =
      binding.defaultExport && binding.defaultExport !== ns
        ? `__hostMod.${binding.defaultExport} ?? __hostMod`
        : '__hostMod';
    return (
      `import { ${ns} as __rawHostNs } from ${targetLiteral};\n` +
      registerHelper +
      `const __hostMod = __bindHostModule(__rawHostNs);\n` +
      namedList +
      `export default ${defaultExpr};\n`
    );
  }

  if (binding.namedExports && binding.namedExports.length > 0) {
    const imports = binding.namedExports.join(', ');
    const defaultName = binding.defaultExport;
    const defaultExportLine = defaultName
      ? `export default __hostMod.${defaultName} ?? __rawDefault;\n`
      : '';
    return (
      `import * as __rawHostAll from ${targetLiteral};\n` +
      registerHelper +
      `const __hostMod = __bindHostModule(__rawHostAll);\n` +
      `const __rawDefault = ${defaultName ? `__rawHostAll.${defaultName}` : '__rawHostAll'};\n` +
      `export const { ${imports} } = __hostMod;\n` +
      defaultExportLine
    );
  }

  return (
    `import * as __rawHostAll from ${targetLiteral};\n` +
    registerHelper +
    `const __hostMod = __bindHostModule(__rawHostAll);\n` +
    `export default __hostMod.default ?? __hostMod;\n`
  );
}
