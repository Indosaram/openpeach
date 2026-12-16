export {
  DEFAULT_SPRING,
  isNativeLoaded,
  getNativeLibraryPath,
  nativeEngineVersion,
  nativeStepSpring,
  fallbackStepSpring,
  nativeHash,
  nativeHashU32,
  nativeRgbaDiffCount,
} from './ffi.ts';
export type { SpringConfig, SpringState } from './ffi.ts';

export {
  stepSpring,
  measureText,
  setTextMeasurer,
  getTextMeasurer,
  computeLayout,
  getVisualRect,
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
  NodeStyle,
  PressEvent,
  SceneNodeInput,
  LayoutNode,
  TextLineMetric,
  TextMetrics,
  TextMeasurer,
  DamageReason,
  DamageRect,
  AccessibilityNode,
} from './scene.ts';

export {
  getCanvasKit,
  makeContinuousRoundedRectPath,
  measureTextWithSkia,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  decodePngToRgba,
  encodeRgbaToPng,
} from './skia-renderer.ts';
export type {
  SkiaTextMetrics,
  SkiaRenderOptions,
  SkiaRenderResult,
} from './skia-renderer.ts';

export { SF_SYMBOLS, resolveSFSymbolPath, buildIOSStatusBar } from './ios-chrome.ts';
export type { IOSStatusBarOptions } from './ios-chrome.ts';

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

export { lowerSwiftUIScene } from './swiftui-engine.ts';
export type {
  ResolvedImageAsset,
  SwiftUIImageResolver,
  SwiftUILowerOptions,
} from './swiftui-engine.ts';

export { FrameLoop, DEVICE_PROFILES } from './frameloop.ts';
export type { DeviceProfile, InputEvent, FrameLoopOptions, FrameSnapshot } from './frameloop.ts';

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
  compileAndRunLandmarksApp,
  resolveLandmarkAssetPath,
  buildLandmarksSceneNode,
  renderLandmarksAppWithSkia,
} from './landmarks-runner.ts';
export type {
  SwiftUISceneStyle,
  SwiftUISceneNode,
  SwiftUIScenePayload,
  LandmarksBuildResult,
  LandmarksRenderOptions,
  LandmarksRenderOutput,
} from './landmarks-runner.ts';
