export {
  DEFAULT_SPRING,
  isNativeLoaded,
  getNativeLibraryPath,
  nativeEngineVersion,
  nativeStepSpring,
  fallbackStepSpring,
  fallbackHashU32,
  fallbackHash,
  fallbackRgbaDiffCount,
  nativeHash,
  nativeHashU32,
  nativeRgbaDiffCount,
  createPureTsEngine,
} from './ffi.ts';
export type { SpringConfig, SpringState, OpenPeachEngine } from './ffi.ts';

export {
  DYNAMIC_TYPE_MIN_SCALE,
  DYNAMIC_TYPE_MAX_SCALE,
  DEFAULT_DYNAMIC_TYPE_SCALE,
  DEFAULT_THEME_ENVIRONMENT,
  LIGHT_THEME_TOKENS,
  DARK_THEME_TOKENS,
  SEMANTIC_THEME_TOKENS,
  clampDynamicTypeScale,
  normalizeThemeEnvironment,
  getThemeTokens,
  getStatusBarStyleForColorScheme,
  isSemanticColorToken,
  resolveSemanticColor,
  scaleFontSize,
} from './theme-tokens.ts';
export type {
  ColorScheme,
  ThemeEnvironment,
  SemanticColorTokens,
  SemanticColorTokenName,
} from './theme-tokens.ts';

export {
  stepSpring,
  measureText,
  setTextMeasurer,
  getTextMeasurer,
  normalizePaintStyle,
  normalizeVectorDrawOp,
  normalizeVectorDrawList,
  parseGridTrackTemplate,
  resolveGridTrackSizes,
  computeLayout,
  getVisualRect,
  getVisualRectWithAncestors,
  getVisualRectInScene,
  composeNodeTransform,
  mapPointIntoChildren,
  computeDamageRects,
  hitTest,
  findByTestId,
  buildAccessibilityTree,
} from './scene.ts';
export type {
  GlassMaterial,
  GlassEffectDescriptor,
  LinearGradientStyle,
  Rect,
  PresentationTransform,
  TimingEasing,
  TimingAnimationConfig,
  VectorViewBox,
  VectorGradientStop,
  VectorLinearGradient,
  VectorRadialGradient,
  LinearGradient,
  RadialGradient,
  VectorSolidPaint,
  VectorPaint,
  StrokeLineCap,
  StrokeLineJoin,
  VectorFillRule,
  PaintStyle,
  VectorTransform,
  VectorPathOp,
  VectorRectOp,
  VectorCircleOp,
  VectorEllipseOp,
  VectorLineOp,
  VectorPolylineOp,
  VectorPolygonOp,
  VectorTextOp,
  VectorClipPathOp,
  VectorGroupOp,
  VectorDrawOp,
  VectorDrawList,
  KeyboardAvoidingConfig,
  SceneNodeProps,
  GridAlignItems,
  GridTrackSpec,
  NodeStyle,
  PressEvent,
  SceneNodeInput,
  LayoutNode,
  SceneNode,
  ComputeLayoutOptions,
  TextLineMetric,
  TextMetrics,
  TextMeasurer,
  DamageReason,
  DamageRect,
  AccessibilityNode,
  AffineMatrix2D,
  PresentedNodeLike,
} from './scene.ts';

export {
  getCanvasKit,
  getSkiaFontProvider,
  reloadSkiaDefaultFonts,
  getLastDefaultFontLoadResult,
  registerSkiaFont,
  getRegisteredSkiaFonts,
  clearRegisteredSkiaFonts,
  makeContinuousRoundedRectPath,
  continuousRoundedRectCommands,
  computePresentationTransformMatrix,
  applyPresentationTransform,
  drawVectorDrawList,
  measureTextWithSkia,
  computeCaretXWithSkia,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  shouldUseNativeCompositor,
  createNativeOpcmCompositor,
  renderOpcmWithSkia,
  decodePngToRgba,
  encodeRgbaToPng,
} from './skia-renderer.ts';
export type {
  SkiaTextMetrics,
  SkiaRenderOptions,
  SkiaRenderResult,
  OpcmRenderOptions,
  OpcmRenderResult,
} from './skia-renderer.ts';
export {
  OP_COMP_STATUS,
  OP_COMP_BACKEND,
  OP_COMP_FLAG,
  OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
  OP_COMP_STATS_BYTE_LENGTH,
  OP_TOUCH_PHASE,
  OP_GESTURE_STATE,
  OP_FLEX_FLAG,
  isNativeCompositorAvailable,
  isNativeFrameLoopAvailable,
  getNativeCompositorLibraryPath,
  NativeCompositorSession,
  NativeFrameLoopSession,
} from './compositor-ffi.ts';
export type {
  OpCompBackendHint,
  NativeCompositorBackendName,
  NativeCompositorStats,
  NativeCompositorCreateOptions,
  NativeFlexNodeInput,
  NativeLayoutRect,
  NativeFrameTelemetry,
  NativeFrameBatchSummary,
} from './compositor-ffi.ts';
export {
  createSkiaTextMeasurer,
  DEFAULT_MEASURE_CACHE_MAX,
  type SkiaTextMeasurerOptions,
} from './skia-text-measurer.ts';
export { readProjectFontFace, resolveProjectFont, setProjectFonts } from './project-fonts.ts';
export type { ProjectManifest, ProjectFontFace, ProjectFontInstance } from './project-fonts.ts';

export {
  FocusManager,
  getFocusNodeKey,
  isFocusableNode,
  findNodeKeyInTree,
  findNodeByFocusKey,
} from './focus-manager.ts';
export type {
  FocusState,
  KeyInputPayload,
  KeyHandleResult,
} from './focus-manager.ts';

export {
  IOS_KEYBOARD_PORTRAIT_HEIGHT,
  IOS_KEYBOARD_LANDSCAPE_HEIGHT,
  VIRTUAL_KEYBOARD_ROOT_TEST_ID,
  VirtualKeyboardController,
  computeVirtualKeyboardHeight,
  computeVirtualKeyboardFrame,
  isVirtualKeyboardNodeTestId,
  resolveVirtualKeyboardKeyTap,
  buildVirtualKeyboardOverlay,
  globalVirtualKeyboardController,
} from './virtual-keyboard.ts';
export type {
  VirtualKeyboardMode,
  VirtualKeyboardState,
  VirtualKeyboardOverlayOptions,
  VirtualKeyboardKeyAction,
  KeyboardEventName,
  KeyboardCoordinates,
  KeyboardEventPayload,
  KeyboardControllerListener,
} from './virtual-keyboard.ts';

export {
  DEVICE_PRESETS,
  DEFAULT_DEVICE_PRESET_ID,
  VALID_DEVICE_PRESET_IDS,
  VALID_FOLDABLE_POSTURES,
  IPHONE_12_PRO_DEVICE_MEASUREMENT,
  GALAXY_NOTE20_DEVICE_MEASUREMENT,
  IOS_NAVIGATION_BAR_MEASUREMENTS,
  REFERENCE_DEVICE_METRICS,
  UnknownDevicePresetError,
  isDevicePresetId,
  resolveDevicePreset,
  resolveDevicePresetWithOptions,
  listDevicePresets,
} from './device-presets.ts';
export type {
  DevicePresetId,
  DeviceOS,
  DeviceFormFactor,
  FoldablePosture,
  DeviceFoldableSpec,
  FoldPaneBounds,
  FoldBounds,
  DeviceResolutionOptions,
  ResolvedDevicePreset,
  SafeAreaInsets,
  DeviceCutoutSpec,
  DeviceHomeIndicatorSpec,
  DeviceSplitViewSpec,
  DevicePreset,
  IOSNavigationBarMeasurement,
  ReferenceDeviceId,
  ReferenceDeviceMetrics,
} from './device-presets.ts';

export {
  ALL_DEVICE_SETTINGS_KEYS,
  FONT_SIZE_MIN,
  FONT_SIZE_STANDARD_MAX,
  FONT_SIZE_MAX,
  DEFAULT_FONT_SIZE,
  DYNAMIC_TYPE_SCALE_PRESETS,
  DEFAULT_DEVICE_SETTINGS,
  DeviceSettingsValidationError,
  validateDeviceSettingsPatch,
  DeviceSettingsStore,
  parseSettingsCliFlags,
  toEffectiveThemeEnvironment,
} from './device-settings.ts';
export type {
  DeviceSettings,
  DeviceOrientation,
  LandscapeSide,
  ColorSchemePreference,
  A11yMode,
  A11yDepth,
  DeviceSettingsKey,
  DeviceSettingsValidationResult,
  DeviceSettingsListener,
  DeviceSettingsLayers,
  ResetDeviceSettingsOptions,
  ParsedSettingsCliFlags,
  EffectiveThemeEnvironment,
} from './device-settings.ts';

export {
  ALLOWED_OPENPEACH_CONFIG_KEYS,
  OPENPEACH_CONFIG_FILENAMES,
  CONFIG_URL_PARAM_KEY,
  OpenPeachConfigError,
  satisfiesSemverRange,
  findOpenPeachConfigFile,
  loadOpenPeachConfig,
  resolveModuleOverride,
  resolvePackageNativeStub,
  applyNetworkRemap,
  mergeOpenPeachConfig,
  serializeConfigForUrl,
  parseConfigFromUrl,
  checkConfigApplicabilityWarnings,
} from './openpeach-config.ts';
export type {
  OpenPeachConfig,
  PeachConfig,
  ModuleOverrideEntry,
  PackageStubObject,
  PackageStubEntry,
  OpenPeachOpenConfig,
  OpenPeachNetworkConfig,
  OpenPeachVersionsConfig,
  DiscoveredPackageStubSource,
  OpenPeachConfigWarning,
  LoadedOpenPeachConfig,
  ResolvedModuleOverride,
  ResolvedPackageNativeStub,
  OpenPeachAppKind,
} from './openpeach-config.ts';

export {
  SF_SYMBOLS,
  IPHONE_12_PRO_STATUS_BAR_MEASUREMENT,
  resolveSFSymbolPath,
  buildIOSStatusBar,
  buildDynamicIsland,
  buildIPadOSStatusBar,
  buildPixelStatusBar,
  buildHomeIndicator,
  buildDeviceStatusBar,
  buildDeviceChromeOverlay,
  buildIOSLaunchScreen,
  IOS_TAB_BAR_HEIGHT,
  ELEMENTS_HEADER_BAR_HEIGHT_PT,
  ELEMENTS_HEADER_LANDSCAPE_BAR_HEIGHT_PT,
  ELEMENTS_HEADER_PAD_BAR_HEIGHT_PT,
  ELEMENTS_HEADER_MODAL_BAR_HEIGHT_PT,
  resolveNavigationHeaderMetrics,
  buildIOSTabBar,
  buildIOSBackdrop,
  buildIOSSheetCard,
  buildIOSAlertDialog,
} from './ios-chrome.ts';
export type {
  IOSStatusBarOptions,
  LiveActivityIslandMode,
  LiveActivityIslandSpec,
  DeviceChromeOptions,
  NavigationHeaderKind,
  NavigationHeaderPresentation,
  NavigationHeaderMetricsOptions,
  NavigationHeaderMetrics,
  IOSTabBarItem,
  IOSTabBarOptions,
  IOSBackdropOptions,
  IOSSheetCardOptions,
  IOSAlertButtonSpec,
  IOSAlertDialogOptions,
} from './ios-chrome.ts';
export { makeInfoPlist, parseLaunchScreenFromInfoPlist } from './info-plist.ts';
export type { LaunchScreenSpec } from './info-plist.ts';

export {
  OverlayStack,
  composeSceneWithOverlays,
  NavigationStackController,
  TabViewController,
} from './overlay-stack.ts';
export type {
  OverlayKind,
  OverlayEntry,
  ComposeOverlaysOptions,
  NavigationRoute,
  TabDefinition,
} from './overlay-stack.ts';

export {
  DEFAULT_OSM_TILE_URL,
  DEFAULT_CARTO_TILE_URL,
  DEFAULT_MAP_TILE_URL,
  DEFAULT_MAP_USER_AGENT,
  DEFAULT_MAP_ATTRIBUTION,
  MapTileCache,
  latLonToTileXY,
  tileXYToLatLon,
  computeWebMercatorZoom,
  resolveMapTile,
  handleMapTileProxyRequest,
  renderTileMapWithSkia,
} from './map-renderer.ts';
export type {
  MapTileStyle,
  MapRegion,
  TileMapRenderOptions,
  TileMapRenderResult,
  MapTileResolveOptions,
  MapTileResolveResult,
  MapTileProxyOptions,
  MapTileCacheOptions,
  MapTileFetchResult,
} from './map-renderer.ts';

export type {
  ResolvedImageAsset,
  SwiftUIImageResolver,
  SwiftUISceneStyle,
  SwiftUISceneNode,
  SwiftUIScenePayload,
} from './swiftui-project-runtime.ts';

export { FrameLoop, DEVICE_PROFILES, renderEnvironmentForDevice } from './frameloop.ts';
export type {
  RenderEnvironment,
  DeviceProfile,
  InputEvent,
  FrameLoopOptions,
  FrameSnapshot,
  FrameTickCallback,
  TimingTrackState,
} from './frameloop.ts';

export { GestureRecognizer, MultiTouchGestureTracker } from './gestures.ts';
export type {
  GestureState,
  SwipeDirection,
  TapGestureEvent,
  LongPressGestureEvent,
  PanGestureEvent,
  SwipeGestureEvent,
  GestureRecognizerConfig,
  GestureRecognizerCallbacks,
  GestureRecognizerSnapshot,
  PointerPoint,
  PinchGestureEvent,
  RotationGestureEvent,
  FlingGestureEvent,
  MultiTouchGestureCallbacks,
  MultiTouchGestureConfig,
} from './gestures.ts';

export {
  DEFAULT_SCROLL_PHYSICS,
  applyRubberBand,
  applyRubberBandDrag,
  stepScrollMomentum,
  computeVirtualWindow,
} from './scroll-physics.ts';
export type {
  ScrollPhysicsConfig,
  ScrollMomentumState,
  VirtualWindowInput,
  VirtualWindowResult,
} from './scroll-physics.ts';

export {
  DeferredSDKRegistry,
  ByteRangeSliceLoader,
  SDKByteBudgetError,
} from './deferred-sdk.ts';
export type {
  SDKModuleTier,
  ByteRange,
  DeferredModuleDescriptor,
  DeferredModuleSummary,
  ByteBudgetReport,
  DeferredSDKRegistryOptions,
} from './deferred-sdk.ts';

export { QARunner } from './qa.ts';
export type { QATraceEntry, Point } from './qa.ts';

export {
  createXcassetsImageResolver,
  createAssetCatalogsImageResolver,
  loadSwiftUIProject,
  getSwiftUIProjectScene,
  renderSwiftUISceneWithSkia,
} from './swiftui-project-runtime.ts';
export type {
  SwiftUIProjectRuntime,
  RenderSwiftUISceneOptions,
  RenderedSwiftUIScene,
} from './swiftui-project-runtime.ts';

export {
  scanSwiftUIProject,
  deriveSwiftPackageIdentity,
  parsePackageResolved,
  parsePackageSwiftDependencies,
  parsePbxprojSwiftPackages,
  scanSwiftPackageDependencies,
  SwiftProjectNotFoundError,
} from './swiftui-project-scanner.ts';
export type {
  SwiftProjectType,
  ScannedAssetVariant,
  ScannedAssetImageset,
  ScannedJsonResource,
  SwiftPackageRequirementKind,
  SwiftPackageRequirement,
  SwiftPackageResolvedPin,
  ScannedSwiftPackageDependency,
  SwiftPackageDiagnosticCode,
  SwiftPackageDiagnostic,
  ScannedSwiftUIProject,
} from './swiftui-project-scanner.ts';

export {
  sanitizeSwiftAssetIdentifier,
  sanitizeSwiftNamespaceIdentifier,
  readCatalogProvidesNamespace,
  parseColorset,
  catalogImageFiles,
  generateAssetSymbolsSwift,
  isTemplateImageset,
  readCatalogImage,
  svgWithIntrinsicSize,
} from './xcassets-codegen.ts';
export type {
  AssetColorSpace,
  AssetColorAppearance,
  ScannedAssetColorComponents,
  ScannedAssetColorVariant,
  ScannedAssetColorset,
  AssetSymbolImageInput,
  AssetSymbolCodegenInput,
  AssetSymbolCodegenOptions,
} from './xcassets-codegen.ts';

export {
  parsePbxprojTargets,
  classifyNonAppMainEntryFile,
} from './xcode-targets.ts';
export type {
  XcodeTargetKind,
  ParsedXcodeTarget,
  ParsedXcodeTargetsResult,
} from './xcode-targets.ts';

export {
  parseXcworkspace,
  parseXcworkspaceXml,
  discoverXcodeSchemes,
  parseXcscheme,
  parseXcconfig,
  resolveXcodeBuildSettings,
  expandInfoPlistVariables,
  parseCartfileResolved,
  parseCartfileResolvedContent,
  discoverRustFfiCrates,
  buildRustFfiCrateToWasm,
  probeSwiftWasm64Support,
  aggregateSwiftMissingApis,
} from './xcode-workspace.ts';
export {
  parsePodfile,
  parsePodfileLock,
  parsePodspec,
  resolveCocoaPodsProject,
} from './cocoapods-resolver.ts';
export type {
  ParsedPodfile,
  ParsedPodfileLock,
  ParsedPodspec,
  ResolvedCocoaPod,
  ResolvedCocoaPodsProject,
} from './cocoapods-resolver.ts';
export {
  InterfaceBuilderCompileError,
  parseInterfaceBuilderXml,
  compileInterfaceBuilderToSwift,
  compileInterfaceBuilderFile,
} from './ib-compiler.ts';
export type {
  IbViewNode,
  IbViewController,
  ParsedInterfaceBuilderDoc,
} from './ib-compiler.ts';
export { WasmPointerMarshaller, WASM64_MAX_HOST_PTR } from './swiftwasm-runtime.ts';
export {
  OBJC_DEAD_STRIP_PRESERVE_SYMBOLS,
  resolveSwiftWasmTarget,
  buildUnifiedNativeObjCPlan,
} from './swiftwasm-builder.ts';
export {
  ShaderRefusalError,
  SPIRV_CROSS_MSL_CORPUS,
  parseMslToAst,
  compileMslToWgsl,
  compileMetallibAirToWgsl,
  runSpirvCrossMslBenchmark,
} from './shader-compiler.ts';
export type {
  CompiledWgslResult,
  MslAttribute,
  MslTypeNode,
  MslFieldDecl,
  MslStructDecl,
  MslGlobalConstDecl,
  MslParamDecl,
  MslFunctionDecl,
  MslTopLevelDecl,
  MslAstModule,
  MslBlockStmt,
  MslStmt,
  MslExpr,
} from './shader-compiler.ts';
export {
  MH_MAGIC_64,
  FAT_MAGIC_BE,
  LC_SEGMENT_64,
  LC_SYMTAB,
  ARM64_RELOC_UNSIGNED,
  ARM64_RELOC_BRANCH26,
  ARM64_RELOC_PAGE21,
  ARM64_RELOC_PAGEOFF12,
  ARM64_RELOC_ADDEND,
  decodeAArch64Instruction,
  parseArm64MachO,
  createArm64HostImports,
  liftArm64BinaryToWasm,
  liftXcframeworkArm64ToWasm,
  generateSwiftInterfaceStandIn,
} from './arm64-wasm-lifter.ts';
export type {
  MachOSymbol,
  MachODataSection,
  MachOTextReloc,
  MachOAllSymbolInfo,
  ParsedArm64MachO,
  Arm64AddrMode,
  DecodedAArch64Inst,
  Arm64LiftOptions,
  Arm64LiftResult,
} from './arm64-wasm-lifter.ts';
export {
  isNative3DRendererAvailable,
  render3DSceneSoftware,
  encodeRgbaToPng as encode3DRgbaToPng,
  encodeRgbaToPngDataUrl,
  render3DSceneDescriptorToRgba,
  build3DSceneLayerNode,
} from './scene3d-bridge.ts';
export type {
  Scene3DCameraDescriptor,
  Scene3DLightDescriptor,
  Scene3DTextureDescriptor,
  Scene3DMaterialDescriptor,
  Scene3DIndexedMeshData,
  Scene3DGltfDescriptor,
  Scene3DMeshGeometryDescriptor,
  Scene3DNodeDescriptor,
  Scene3DRenderDescriptor,
  Scene3DRenderResult,
  Build3DSceneLayerOptions,
} from './scene3d-bridge.ts';
export type {
  ParsedXcworkspace,
  ParsedXcodeScheme,
  ResolvedXcodeBuildSettings,
  CartfileResolvedEntry,
  ParsedCarthageResult,
  DiscoveredRustFfiCrate,
  BuildRustFfiResult,
  SwiftWasm64ProbeResult,
  SwiftMissingApiReport,
} from './xcode-workspace.ts';

export {
  computeSwiftLiteralPatch,
  applyLiteralPatchToScene,
  SwiftStatePreservationStore,
} from './swift-live-patch.ts';
export type {
  SwiftLiteralKind,
  SwiftLiteralChange,
  SwiftLiteralPatchResult,
  ApplyLiteralPatchResult,
  SwiftViewNodeStateSnapshot,
  SwiftStateRestorePayload,
  SwiftStateApplyResult,
} from './swift-live-patch.ts';

export {
  SHARED_SWIFTWASM_CACHE_ENV,
  DEFAULT_SWIFTWASM_COMPILER_FLAGS,
  CORE_SDK_TARGETS,
  OPTIONAL_APPLE_FRAMEWORK_TARGETS,
  KNOWN_INCOMPATIBLE_SWIFT_PACKAGES,
  resolveSharedSwiftWasmCacheDir,
  computeProjectSwiftWasmContentHash,
  computeSwiftWasmContentHash,
  acquireBuildLock,
  acquireBuildLockAsync,
  withBuildLock,
  withBuildLockAsync,
  discoverAvailableSdkTargets,
  detectAppSwiftLanguageMode,
  resolveExternalSwiftDependencies,
  generatePackageSwift,
  prepareEphemeralSwiftWasmPackage,
  buildSwiftWasmProject,
  buildSwiftWasmProjectAsync,
  SwiftWasmBuildError,
} from './swiftwasm-builder.ts';
export type {
  BuildLockOptions,
  BuildLockHandle,
  SwiftWasmContentHashInput,
  SwiftLanguageMode,
  AppleFrameworkTargetSpec,
  DiscoveredSdkTarget,
  ExternalPackageCompatibilityRule,
  ResolvedSwiftPackageEntry,
  ResolvedExternalDependenciesResult,
  PreparedEphemeralSwiftWasmPackage,
  SwiftCompilerDiagnostic,
  BuildSwiftWasmOptions,
  SwiftWasmBuildResult,
} from './swiftwasm-builder.ts';

export {
  WASM_CACHE_DB_NAME,
  WASM_CACHE_STORE_NAME,
  OPENPEACH_HOST_MODULE_NAME,
  OPENPEACH_HOST_DEFAULT_FUNCTIONS,
  sanitizePreviewId,
  buildWasmCacheDbName,
  createDefaultOpenPeachHostImports,
  normalizeEtag,
  extractSha256FromEtag,
  buildWasmCacheKey,
  computeSha256Hex,
  assertValidWasmCacheBytes,
  MemoryWasmByteCache,
  IndexedDBWasmByteCache,
  createIndexedDBWasmByteCache,
  loadSwiftWasmWithCache,
  instantiateSwiftWasmLandmarks,
  instantiateSwiftWasmApp,
  createMockBusMediaBridge,
  createMockBusSensorBridge,
} from './swiftwasm-runtime.ts';
export type {
  OpenPeachHostImports,
  IndexedDBWasmCacheOptions,
  SwiftWasmBootTelemetry,
  WasmByteCacheEntry,
  WasmByteCacheStore,
  LoadSwiftWasmOptions,
  LoadedSwiftWasmResult,
  InstantiateSwiftWasmOptions,
  SwiftWasmEventSuccessResult,
  SwiftWasmEventErrorResult,
  SwiftWasmEventResult,
  SwiftWasmAppHandle,
  SwiftWasmLandmarksHandle,
  SwiftWasmMediaBridge,
  SwiftWasmMediaPickRequest,
  SwiftWasmMediaPickResponse,
  SwiftWasmMediaAssetPayload,
  SwiftWasmVideoCommandRequest,
  MockBridgeBusMediaAdapter,
  SwiftWasmSensorReadRequest,
  SwiftWasmBleScanRequest,
  SwiftWasmSensorBridge,
  MockBridgeBusSensorAdapter,
} from './swiftwasm-runtime.ts';

export {
  resolvePackageRoot,
  resolveBundledFontsDir,
  resolveWebPublicDir,
  resolveEngineWasmPath,
  resolveCanvasKitPaths,
} from './package-paths.ts';
export type { CanvasKitPaths } from './package-paths.ts';

export {
  SF_SYMBOL_VECTOR_PATHS,
  resolveSfSymbolPath,
  resolveSfSymbolLayers,
} from './sf-symbols.ts';
export type {
  SfSymbolLayerRole,
  SfSymbolRenderingMode,
  SfSymbolVectorLayer,
  SfSymbolVectorSpec,
  ResolvedSfSymbolLayer,
} from './sf-symbols.ts';

export {
  resolveDefaultFontEntries,
  resolveDefaultFontPath,
  resolveActiveDefaultFontFamily,
  getCrossPlatformFontCalibration,
  loadDefaultFonts,
  attachSkiaFontProvider,
  CJK_FONT_SPECS,
  detectCjkScripts,
  computeFontSha256,
  verifyFontSha256,
  resolveCjkFontCacheDir,
  loadCachedCjkFontsSync,
  ensureCjkFontsLoaded,
  clearLoadedCjkFonts,
  discoverProjectFonts,
  unregisterSkiaFont,
  registerScopedSkiaFont,
  getScopedSkiaFonts,
  releaseScopedSkiaFonts,
  onCustomFontRegistryChange,
  EXTENDED_SYSTEM_FONT_ALIASES,
  resolveExtendedSystemFontAlias,
} from './font-registry.ts';
export type {
  SkiaFontProviderTarget,
  DefaultFontRole,
  FontSourceKind,
  ResolvedFontEntry,
  LoadDefaultFontsOptions,
  LoadedDefaultFont,
  LoadDefaultFontsResult,
  CrossPlatformFontCalibration,
  ExtendedSystemFontAlias,
  CjkScriptId,
  CjkFontSpec,
  CjkScriptDetection,
  EnsureCjkFontsOptions,
  EnsureCjkFontsResult,
} from './font-registry.ts';

export {
  EMBEDDED_SWIFT_SDK,
  FULL_SWIFT_SDK,
  normalizeSwiftWasmProfile,
  detectEmbeddedSwiftIncompatibilities,
  isEmbeddedSwiftSdkAvailable,
  generateEmbeddedPackageSwift,
  validateEmbeddedWasmCAbiBoundary,
} from './swiftwasm-embedded.ts';
export type {
  SwiftWasmBuildProfile,
  EmbeddedFallbackCode,
  EmbeddedFallbackDiagnostic,
  EmbeddedCompatibilityIssue,
  EmbeddedCompatibilityReport,
  EmbeddedCAbiValidationResult,
} from './swiftwasm-embedded.ts';

export {
  DeferredPackLoader,
  DeferredPackVersionMismatchError,
  DeferredPackIntegrityError,
  DeferredPackRangeError,
  computeBrowserSha256Hex,
} from './deferred-pack-client.ts';
export type {
  DeferredPackTier,
  DeferredPackEntryKind,
  DeferredPackEntry,
  DeferredPackManifest,
  DeferredPackFetchMetrics,
  DeferredPackLoaderOptions,
} from './deferred-pack-client.ts';

export {
  PHASE_B_MAX_INITIAL_GZIP_BYTES,
  computeSplitManifestSha256,
  buildICULocaleDataBinary,
  buildSplitSdkPack,
  buildEmbeddedRuntimePack,
  evaluateSplitSdkBudget,
  parseByteRangeHeader,
  createDeferredPackResponse,
  verifyDeferredPackChunk,
} from './split-sdk-pack.ts';
export type {
  SdkTier,
  SdkModuleEntry,
  SplitSdkManifest,
  SplitSdkPack,
  SplitSdkBudgetOptions,
  SplitSdkBudgetSummary,
  BuildEmbeddedRuntimePackOptions,
  EmbeddedRuntimePack,
} from './split-sdk-pack.ts';

export {
  PREVIEW_MANIFEST_VERSION,
  PREVIEW_MANIFEST_FILENAME,
  parsePreviewManifest,
  upsertPreviewManifestEntry,
} from './preview-manifest.ts';
export type {
  PreviewManifestEntry,
  PreviewManifestV1,
} from './preview-manifest.ts';

export {
  LOCATION_HOST_CHANNEL,
  WEATHER_HOST_CHANNEL,
  LOCATION_WEATHER_CONTRACT_VERSION,
  LOCATION_PRESETS,
  DEFAULT_WEATHER_FIXTURES,
  validateCoordinates,
  findNearestLocationPreset,
  resolveDeterministicPlacemark,
  createLocationWeatherBridge,
  createMockBusLocationWeatherBridge,
} from './location-weather-bridge.ts';
export type {
  LocationAuthorizationStatus,
  LocationPresetId,
  DeterministicPlacemarkPayload,
  LocationPresetDefinition,
  WeatherCurrentFixture,
  WeatherHourFixture,
  WeatherDayFixture,
  WeatherAttributionFixture,
  WeatherFixturePayload,
  LocationCoordinateValidationResult,
  LocationQueryRequest,
  LocationQuerySuccessResponse,
  LocationWeatherErrorResponse,
  LocationQueryResponse,
  WeatherQueryRequest,
  WeatherQuerySuccessResponse,
  WeatherQueryResponse,
  SwiftWasmLocationWeatherBridge,
  LocationWeatherBridgeOptions,
  MockBridgeBusLocationAdapter,
} from './location-weather-bridge.ts';



