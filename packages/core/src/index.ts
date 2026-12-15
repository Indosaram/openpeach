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
  Rect,
  PresentationTransform,
  NodeStyle,
  PressEvent,
  SceneNodeInput,
  LayoutNode,
  TextMetrics,
  DamageReason,
  DamageRect,
  AccessibilityNode,
} from './scene.ts';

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
