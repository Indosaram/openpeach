/**
 * OpenPeach Browser-Native Runtime Bundle
 *
 * Runs entirely inside the browser (zero macOS host binary):
 * 1. `createBrowserLandmarksRuntime()`: Instantiates official Swift 6.4.3 Wasm
 *    (`openpeach_landmarks.wasm` compiled from unmodified `external-apps/SwiftUI-Landmarks`),
 *    lowers live SwiftUI SceneTrees via `lowerSwiftUIScene`, computes Yoga/Flex layout via
 *    `computeLayout`, and handles real-time pointer tap/scroll/back round-trips into Wasm.
 * 2. `createBrowserStickerSmashRuntime()`: Runs interactive StickerSmash RN state machine
 *    and native module bridge (`ExpoImagePicker`, `ExpoHaptics`, `ExpoMediaLibrary`) in-browser
 *    using the generic `computeLayout` + `buildIOSStatusBar` engine.
 */

import React from 'react';
import * as ReactJSXRuntime from 'react/jsx-runtime';
import * as ReactJSXDevRuntime from 'react/jsx-dev-runtime';
import {
  buildAccessibilityTree,
  computeLayout,
  hitTest,
  mapPointIntoChildren,
  setTextMeasurer,
  type SceneNode,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import { createSkiaTextMeasurer } from '../../core/src/skia-text-measurer.ts';
import { setProjectFonts, type ProjectFontFace } from '../../core/src/project-fonts.ts';
import { encodedImageSize } from '../../core/src/encoded-image-size.ts';
import { launchCModules } from './c-module-launch.ts';
import { base64ToBytes, bytesToDataUrl } from './base64.ts';
import { attachHardwareKeys } from './hardware-keys.ts';
import { attachWheel } from './wheel-scroll.ts';
import { loadPageImages, pageCanvas, pageCompositor, pageOrientation, requestPageFrame, showPageProblem, type ServedProjectManifest } from './served-page.ts';
import { SvgRasterizer } from './svg-rasterizer.ts';
import { isWebViewApp, WebViewHost, type WebViewAppHandle } from './web-view-host.ts';
import { WebViewStage } from './web-view-stage.ts';
import {
  buildCaptureFilename,
  DESKTOP_TOOLBAR_PRESETS,
  DEVICE_TOOLBAR_PRESETS,
  FrameTimeTracker,
  generateQrSvg,
  getOrientedPreset,
  hitTestSceneTree,
  isDesktopDevicePreset,
  resolveDesktopToolbarPreset,
  resolveToolbarPreset,
} from './inspector-controller.ts';
import { FocusManager, findNodeByFocusKey, findNodeKeyInTree, isFocusableNode } from '../../core/src/focus-manager.ts';
import {
  buildVirtualKeyboardOverlay,
  computeVirtualKeyboardFrame,
  computeVirtualKeyboardHeight,
  globalVirtualKeyboardController,
  isVirtualKeyboardNodeTestId,
  resolveVirtualKeyboardKeyTap,
  type VirtualKeyboardMode,
} from '../../core/src/virtual-keyboard.ts';
import { GestureRecognizer } from '../../core/src/gestures.ts';
import {
  applyRubberBandDrag,
  computeVirtualWindow,
  stepScrollMomentum,
  type ScrollMomentumState,
  type ScrollPhysicsConfig,
} from '../../core/src/scroll-physics.ts';
import {
  buildDeviceChromeOverlay,
  buildDeviceStatusBar,
  buildDynamicIsland,
  buildHomeIndicator,
  buildIOSAlertDialog,
  buildIOSSheetCard,
  buildIOSStatusBar,
  buildIOSTabBar,
  IOS_TAB_BAR_HEIGHT,
  SF_SYMBOLS,
} from '../../core/src/ios-chrome.ts';
import {
  DEFAULT_DEVICE_PRESET_ID,
  DEVICE_PRESETS,
  VALID_DEVICE_PRESET_IDS,
  listDevicePresets,
  resolveDevicePreset,
  resolveDevicePresetWithOptions,
  type DevicePreset,
  type DevicePresetId,
} from '../../core/src/device-presets.ts';
import {
  DEFAULT_DEVICE_SETTINGS,
  DeviceSettingsStore,
  toEffectiveThemeEnvironment,
} from '../../core/src/device-settings.ts';
import {
  createA11yDomMirror,
  installGlobalA11yMirrorHandle,
} from './a11y-dom-mirror.ts';
import {
  createTestBridge,
  installOpenPeachTestBridge,
} from './test-bridge.ts';
import {
  BUILTIN_WEBGPU_PIPELINE_DESCRIPTORS,
  LiquidGlassSpringLens,
  RetainedLayerTexturePool,
  WebGpuCompositor,
  evaluateSdfContinuousRoundedRect,
  resolveBrowserCompositorBackend,
} from './webgpu-compositor.ts';
import { GpuPipelinePrecompiler } from './pipeline-precompiler.ts';
import {
  SymbolLibraryRegistry,
  generateSymbolReplacementSnippet,
} from './symbol-library.ts';
import {
  computeDynamicTileFps,
  mountCanvasBoard,
} from './canvas-board.ts';
import {
  OPENPEACH_SIMULATOR_TAG,
  buildEmbedIframeSrc,
  createOpenPeachSimulatorClass,
  defineOpenPeachSimulatorElement,
  validateEmbedConfig,
} from './embed-element.ts';
import {
  AgentDevtoolController,
  captureCroppedNodeScreenshot,
  createHttpAgentDevtoolTransport,
  formatInspectedNodeContext,
  mountAgentDevtoolPanel,
} from './agent-devtool-panel.ts';
import {
  AgentCursorController,
  CUPERTINO_SYMBOLS,
  CanvasBoardController,
  MATERIAL_SYMBOLS,
  ThreeDStageController,
  TouchIndicatorController,
  applyThreeDStageModePatch,
  applyThreeDStageToElement,
  renderAgentCursorSvg,
  renderCanvasBoardSvg,
  renderTouchIndicatorsSvg,
} from './canvas-controller.ts';
import {
  WorkerOrchestrator,
  detectSharedArrayBufferSupport,
  probeWebGpuGraphiteSupport,
} from './worker-orchestrator.ts';
import {
  NavigationStackController,
  TabViewController,
  type NavigationRoute,
  type TabDefinition,
} from '../../core/src/overlay-stack.ts';
import type { SwiftUIScenePayload } from '../../core/src/swiftui-project-runtime.ts';
import {
  clampDynamicTypeScale,
  DARK_THEME_TOKENS,
  getStatusBarStyleForColorScheme,
  getThemeTokens,
  LIGHT_THEME_TOKENS,
  normalizeThemeEnvironment,
  type ColorScheme,
  type ThemeEnvironment,
} from '../../core/src/theme-tokens.ts';
import {
  createIndexedDBWasmByteCache,
  instantiateSwiftWasmApp,
  instantiateSwiftWasmLandmarks,
  loadSwiftWasmWithCache,
  sanitizePreviewId,
  WASM_CACHE_DB_NAME,
  WASM_CACHE_STORE_NAME,
  type OpenPeachHostImports,
  type SwiftWasmBootTelemetry,
  type SwiftWasmImageInfoEntry,
  type SwiftWasmLandmarksHandle,
  type WasmByteCacheStore,
} from '../../core/src/swiftwasm-runtime.ts';
import {
  DeferredPackLoader,
  DeferredPackVersionMismatchError,
  DeferredPackIntegrityError,
  DeferredPackRangeError,
  computeBrowserSha256Hex,
  type DeferredPackFetchMetrics,
  type DeferredPackLoaderOptions,
  type DeferredPackManifest,
} from '../../core/src/deferred-pack-client.ts';
import { SceneCommitApplier, type ResolvedImage } from '../../core/src/scene-commit.ts';
import {
  OP_ROLE,
  OP_SCREEN_METRICS,
  OP_STATUS,
  OP_STYLE,
  OP_TICK,
  OP_TOUCH_PHASE,
  screenMetricsFromDevicePreset,
  writeScreenMetrics,
  type ScreenOrientation,
} from '../../core/src/scene-commit-format.ts';
import * as ReactNativeRuntime from '../../react-native/src/index.ts';
import { createFabricRoot, type FabricRoot } from '../../react-native/src/fabric-renderer.ts';
import * as MockBusBridge from '../../react-native/src/runtime/mock-bus.ts';
import * as ExpoCoreBridge from '../../react-native/src/runtime/expo-core.ts';
import * as StorageBridge from '../../react-native/src/runtime/storage.ts';
import * as ExpoRouterBridge from '../../react-native/src/runtime/expo-router.ts';
import * as ReanimatedBridge from '../../react-native/src/runtime/reanimated.ts';
import * as GestureHandlerBridge from '../../react-native/src/runtime/gesture-handler.ts';
import * as SvgBridge from '../../react-native/src/runtime/svg.ts';
import * as ExpoExtendedBridge from '../../react-native/src/runtime/expo-extended.ts';
import {
  ExpoImagePicker,
  ExpoLocation,
  Linking,
} from '../../react-native/src/runtime/expo-core.ts';
import {
  mockBridgeBus,
  resetMockBridgeBus,
  type BridgePermissionKey,
  type ImagePickerAsset,
  type MockBridgeState,
} from '../../react-native/src/runtime/mock-bus.ts';
import {
  AsyncStorage,
  SecureStore,
} from '../../react-native/src/runtime/storage.ts';
import {
  BLE_PRESET_PERIPHERALS,
  createMockPanelController,
  GPS_PRESETS,
  NETWORK_PRESETS,
  MOCK_IMAGE_SAMPLES,
  MockPanelController,
  SENSOR_PRESETS,
  validateDeepLinkUrl,
  type MockPanelState,
  type NetworkPresetId,
  type SensorPresetId,
} from './mock-panel-controller.ts';
import {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_ROUTES,
  DAEMON_STORAGE_KEYS,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DaemonClient,
  DaemonRequestError,
  DirectWorkerClient,
  WS_TOKEN_SUBPROTOCOL_PREFIX,
  createDaemonClient,
  createDirectWorkerClient,
  detectDaemonConfig,
  isLoopbackHostname,
  normalizeDaemonBaseUrl,
  readNdjsonStream,
  type DaemonBrowserEnv,
  type DaemonCapabilities,
  type DaemonClientListener,
  type DaemonClientOptions,
  type DaemonClientState,
  type DaemonConnectionStatus,
  type DaemonHealthResponse,
  type DaemonMode,
  type DaemonPairingConfig,
  type DaemonProjectEntry,
  type DaemonProjectListResponse,
  type WindowDaemonBootstrap,
} from './daemon-client.ts';
import {
  NATIVE_BUILD_STEPS,
  NativeBuildController,
  copyTextToClipboard,
  createNativeBuildController,
  extractCommandText,
  formatBackendDisplayName,
  formatElapsedDuration,
  formatRemoteTestStatusMessage,
  mapPhaseToStep,
  mountNativeBuildStudio,
  resolveEffectiveBackendPreview,
  type BackendResolutionPreview,
  type MountedNativeBuildStudio,
  type MountNativeBuildStudioOptions,
  type NativeBuildListener,
  type NativeBuildLogLine,
  type NativeBuildRunStatus,
  type NativeBuildState,
  type NativeBuildStep,
  type NativeBuildStepStatus,
} from './native-build-controller.ts';
import {
  DEFAULT_PREVIEW_MANIFEST_URL,
  PREVIEW_MANIFEST_FILENAME,
  PreviewHubController,
  assertSafePreviewNavigationUrl,
  filterPreviewEntries,
  mountPreviewHub,
  parsePreviewManifest,
  resolveManifestUrl,
  validatePreviewNavigationUrl,
  type MountPreviewHubOptions,
  type MountedPreviewHub,
  type OpenPeachConsoleConfig,
  type PreviewHubBrowserEnv,
  type PreviewHubClipboardLike,
  type PreviewHubControllerOptions,
  type PreviewHubFetchLike,
  type PreviewHubListener,
  type PreviewHubState,
  type PreviewManifestEntry,
  type PreviewManifestV1,
  type ResolvedManifestTarget,
} from './preview-hub-controller.ts';
import {
  DEFAULT_GITHUB_WORKFLOW_ID,
  GITHUB_API_BASE_URL,
  GITHUB_OAUTH_AUTHORIZE_URL,
  GITHUB_SCOPE_HINT,
  GITHUB_STORAGE_KEYS,
  GitHubApiError,
  GitHubDispatchClient,
  buildPkceAuthUrl,
  exchangePkceCode,
  generatePkcePair,
  mountGitHubDispatchPanel,
  parseRepoSlug,
  resolveGitHubOAuthConfig,
  validateGitHubHtmlUrl,
  type BuildPkceAuthUrlParams,
  type ExchangePkceCodeParams,
  type ExchangePkceCodeResult,
  type GitHubDispatchClientOptions,
  type GitHubDispatchWorkflowParams,
  type GitHubDispatchWorkflowResult,
  type GitHubFetchLike,
  type GitHubListRecentRunsParams,
  type GitHubOAuthConsoleConfig,
  type GitHubPkcePair,
  type GitHubPollRunStatusParams,
  type GitHubSessionStorageLike,
  type GitHubUserProfile,
  type GitHubWorkflowDispatchInputs,
  type GitHubWorkflowRunSummary,
  type MountGitHubDispatchPanelOptions,
  type MountedGitHubDispatchPanel,
  type ResolvedGitHubOAuthConfig,
} from './github-dispatch-client.ts';
import { LatestFrameQueue, LivePreview, encodePreviewImage } from './live-preview.ts';
import {
  SceneDeltaEncoder,
  compactDamageRects,
  type CompactDamagePayload,
  type SceneDelta,
} from './scene-delta.ts';
import { openStudioAccess } from './studio-ui-controller.ts';
import { mountIosStudioPanel } from './studio-ui-panel.ts';

export {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_ROUTES,
  DAEMON_STORAGE_KEYS,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DEFAULT_GITHUB_WORKFLOW_ID,
  DEFAULT_PREVIEW_MANIFEST_URL,
  DaemonClient,
  DaemonRequestError,
  DirectWorkerClient,
  GITHUB_API_BASE_URL,
  GITHUB_OAUTH_AUTHORIZE_URL,
  GITHUB_SCOPE_HINT,
  GITHUB_STORAGE_KEYS,
  GitHubApiError,
  GitHubDispatchClient,
  NATIVE_BUILD_STEPS,
  NativeBuildController,
  PREVIEW_MANIFEST_FILENAME,
  PreviewHubController,
  SceneDeltaEncoder,
  compactDamageRects,
  WS_TOKEN_SUBPROTOCOL_PREFIX,
  assertSafePreviewNavigationUrl,
  buildPkceAuthUrl,
  copyTextToClipboard,
  createDaemonClient,
  createDirectWorkerClient,
  createNativeBuildController,
  detectDaemonConfig,
  exchangePkceCode,
  extractCommandText,
  filterPreviewEntries,
  formatBackendDisplayName,
  formatElapsedDuration,
  formatRemoteTestStatusMessage,
  generatePkcePair,
  isLoopbackHostname,
  mapPhaseToStep,
  mountGitHubDispatchPanel,
  mountNativeBuildStudio,
  mountPreviewHub,
  normalizeDaemonBaseUrl,
  parsePreviewManifest,
  parseRepoSlug,
  readNdjsonStream,
  resolveEffectiveBackendPreview,
  resolveGitHubOAuthConfig,
  resolveManifestUrl,
  validateGitHubHtmlUrl,
  validatePreviewNavigationUrl,
  type BackendResolutionPreview,
  type BuildPkceAuthUrlParams,
  type DaemonBrowserEnv,
  type DaemonCapabilities,
  type DaemonClientListener,
  type DaemonClientOptions,
  type DaemonClientState,
  type DaemonConnectionStatus,
  type DaemonHealthResponse,
  type DaemonMode,
  type DaemonPairingConfig,
  type DaemonProjectEntry,
  type DaemonProjectListResponse,
  type ExchangePkceCodeParams,
  type ExchangePkceCodeResult,
  type GitHubDispatchClientOptions,
  type GitHubDispatchWorkflowParams,
  type GitHubDispatchWorkflowResult,
  type GitHubFetchLike,
  type GitHubListRecentRunsParams,
  type GitHubOAuthConsoleConfig,
  type GitHubPkcePair,
  type GitHubPollRunStatusParams,
  type GitHubSessionStorageLike,
  type GitHubUserProfile,
  type GitHubWorkflowDispatchInputs,
  type GitHubWorkflowRunSummary,
  type MountGitHubDispatchPanelOptions,
  type MountNativeBuildStudioOptions,
  type MountPreviewHubOptions,
  type MountedGitHubDispatchPanel,
  type MountedNativeBuildStudio,
  type MountedPreviewHub,
  type NativeBuildListener,
  type NativeBuildLogLine,
  type NativeBuildRunStatus,
  type NativeBuildState,
  type NativeBuildStep,
  type NativeBuildStepStatus,
  type OpenPeachConsoleConfig,
  type PreviewHubBrowserEnv,
  type PreviewHubClipboardLike,
  type PreviewHubControllerOptions,
  type PreviewHubFetchLike,
  type PreviewHubListener,
  type PreviewHubState,
  type PreviewManifestEntry,
  type PreviewManifestV1,
  type ResolvedGitHubOAuthConfig,
  type CompactDamagePayload,
  type SceneDelta,
  type ResolvedManifestTarget,
  type WindowDaemonBootstrap,
};

export interface LandmarkRecord {
  id: number;
  name: string;
  park: string;
  state: string;
  description: string;
  isFavorite: boolean;
  imageName: string;
  coordinates: { latitude: number; longitude: number };
}

export interface BrowserRenderResult {
  target:
    | 'landmarks-wasm'
    | 'stickersmash-rn'
    | 'c1-showcase'
    | 'c3-demo'
    | 'rn-static'
    | 'swiftui-static'
    | 'swiftwasm-framework';
  screen: string;
  scene: any;
  accessibilityTree: any;
  frameNumber: number;
  sceneHash: string;
  needsFrame?: boolean;
  state: Record<string, unknown>;
}

export interface NativeBridgeCall {
  id: number;
  module: string;
  method: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  timestampMs: number;
}

function hashString(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function findNodeByTestID(node: any, testID: string): any | null {
  if (!node) return null;
  if (node.testID === testID) return node;
  if (Array.isArray(node.children)) {
    for (const ch of node.children) {
      const found = findNodeByTestID(ch, testID);
      if (found) return found;
    }
  }
  return null;
}

function collectHitPath(node: any, x: number, y: number, out: any[] = []): any[] {
  if (!node) return out;
  const r = node.presentationRect || node.modelRect;
  if (!r) return out;
  // Undo this node's presentation transform: its rect and its children's rects are laid out
  // in the untransformed space.
  const local = mapPointIntoChildren(node, x, y);
  if (!local) return out;
  const inside = local.x >= r.x && local.x <= r.x + r.width && local.y >= r.y && local.y <= r.y + r.height;
  if (inside) {
    out.push(node);
  }
  if (Array.isArray(node.children)) {
    for (const ch of node.children) {
      collectHitPath(ch, local.x, local.y, out);
    }
  }
  return out;
}

function extractFirstText(node: any): string | null {
  if (!node) return null;
  if (typeof node.text === 'string' && node.text.trim().length > 0) return node.text.trim();
  if (Array.isArray(node.children)) {
    for (const ch of node.children) {
      const t = extractFirstText(ch);
      if (t) return t;
    }
  }
  return null;
}

async function fetchImageAssetWithDimensions(
  url: string
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const mimeType = resp.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg';
    const dims = encodedImageSize(bytes);
    const dataUrl = bytesToDataUrl(bytes, mimeType);
    return {
      dataUrl,
      width: dims?.width ?? 0,
      height: dims?.height ?? 0,
    };
  } catch {
    return null;
  }
}

async function fetchAsDataUrl(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function hydrateBrowserImages(
  node: any,
  imageCache: Map<string, string>
): any {
  if (!node || typeof node !== 'object') return node;
  const clone: any = { ...node };
  if (typeof clone.imagePath === 'string' && !clone.imageBase64) {
    const cached = imageCache.get(clone.imagePath);
    if (cached) {
      clone.imageBase64 = cached;
    }
  }
  if (Array.isArray(clone.children)) {
    clone.children = clone.children.map((ch: any) => hydrateBrowserImages(ch, imageCache));
  }
  return clone;
}

export interface BrowserScrollControllerOptions {
  minScroll?: number;
  maxScroll?: number;
  viewportSize?: number;
  physics?: ScrollPhysicsConfig;
}

export interface BrowserScrollController {
  handleWheel(deltaY: number, dtMs?: number): ScrollMomentumState;
  handleTouchStart(y: number, timestampMs?: number): ScrollMomentumState;
  handleTouchMove(y: number, timestampMs?: number): ScrollMomentumState;
  handleTouchEnd(timestampMs?: number): ScrollMomentumState;
  isCoasting(): boolean;
  arrest(y?: number, timestampMs?: number): ScrollMomentumState;
  step(dtMs?: number): ScrollMomentumState;
  setBounds(maxScroll: number, viewportSize?: number): void;
  reset(offset?: number): void;
  getState(): ScrollMomentumState;
}

/**
 * Browser-side wheel + touch-drag inertial scroll controller with iOS rubber-banding.
 */
export function createBrowserScrollController(
  options: BrowserScrollControllerOptions = {}
): BrowserScrollController {
  let state: ScrollMomentumState = {
    offset: 0,
    velocity: 0,
    minScroll: options.minScroll ?? 0,
    maxScroll: Math.max(options.minScroll ?? 0, options.maxScroll ?? 480),
    viewportSize: options.viewportSize ?? resolveDevicePreset().height,
    settled: true,
    dragging: false,
  };
  const physics = options.physics ?? {};
  let lastTouchY = 0;
  let lastTouchTs = 0;
  let trackedVelocity = 0;

  return {
    handleWheel(deltaY: number, dtMs = 16.6667): ScrollMomentumState {
      const safeDtSec = Math.max(1 / 240, (dtMs > 0 ? dtMs : 16.6667) / 1000);
      const nextOffset = applyRubberBandDrag(
        state.offset,
        deltaY,
        state.minScroll,
        state.maxScroll,
        state.viewportSize,
        physics.rubberBandFactor
      );
      const impulseVel = (deltaY / safeDtSec) * 0.35;
      state = {
        ...state,
        offset: nextOffset,
        velocity: state.velocity * 0.5 + impulseVel,
        settled: false,
        dragging: false,
      };
      return { ...state };
    },
    handleTouchStart(y: number, timestampMs = Date.now()): ScrollMomentumState {
      lastTouchY = y;
      lastTouchTs = timestampMs;
      trackedVelocity = 0;
      state = {
        ...state,
        velocity: 0,
        settled: false,
        dragging: true,
      };
      return { ...state };
    },
    handleTouchMove(y: number, timestampMs = Date.now()): ScrollMomentumState {
      // Dragging finger down (y increases) scrolls content toward y=0 (negative scroll delta)
      const deltaY = lastTouchY - y;
      const dtMs = Math.max(1, timestampMs - lastTouchTs);
      const instVel = (deltaY / dtMs) * 1000;
      trackedVelocity = trackedVelocity * 0.35 + instVel * 0.65;
      lastTouchY = y;
      lastTouchTs = timestampMs;

      const nextOffset = applyRubberBandDrag(
        state.offset,
        deltaY,
        state.minScroll,
        state.maxScroll,
        state.viewportSize,
        physics.rubberBandFactor
      );
      state = {
        ...state,
        offset: nextOffset,
        velocity: trackedVelocity,
        settled: false,
        dragging: true,
      };
      return { ...state };
    },
    handleTouchEnd(timestampMs = Date.now()): ScrollMomentumState {
      const idleMs = Math.max(0, timestampMs - lastTouchTs);
      const releaseVelocity = idleMs > 120 ? 0 : trackedVelocity;
      const inBounds = state.offset >= state.minScroll && state.offset <= state.maxScroll;
      state = {
        ...state,
        velocity: releaseVelocity,
        settled: releaseVelocity === 0 && inBounds,
        dragging: false,
      };
      return { ...state };
    },
    isCoasting(): boolean {
      return !state.settled && !state.dragging && Math.abs(state.velocity) > 0;
    },
    arrest(y?: number, timestampMs = Date.now()): ScrollMomentumState {
      if (typeof y === 'number') {
        lastTouchY = y;
        lastTouchTs = timestampMs;
      }
      trackedVelocity = 0;
      state = {
        ...state,
        velocity: 0,
        settled: true,
        dragging: false,
      };
      return { ...state };
    },
    step(dtMs = 16.6667): ScrollMomentumState {
      if (state.settled || state.dragging) return { ...state };
      state = stepScrollMomentum(state, dtMs / 1000, physics);
      return { ...state };
    },
    setBounds(maxScroll: number, viewportSize?: number): void {
      state = {
        ...state,
        maxScroll: Math.max(state.minScroll, maxScroll),
        viewportSize: viewportSize ?? state.viewportSize,
      };
    },
    reset(offset = 0): void {
      trackedVelocity = 0;
      state = {
        ...state,
        offset,
        velocity: 0,
        settled: true,
        dragging: false,
      };
    },
    getState(): ScrollMomentumState {
      return { ...state };
    },
  };
}

/**
 * Core `resolveDevicePreset` keeps only the id of a preset object. The toolbar's iPhone SE and iPad
 * Air share an id with a larger device, so a preset object is used as it is here.
 */
function toDevicePreset(device?: DevicePresetId | DevicePreset): DevicePreset {
  return typeof device === 'object' ? device : resolveDevicePreset(device);
}

/** Takes the last framework app's web views and keyboard off the page, which shows one app at a time. */
let leaveFrameworkPage = () => {};
/** Sets the wheel's finger apart from the pointers of the browser, which the page hands on by their ids. */
const WHEEL_TOUCH_ID = 900_000;

export async function createBrowserLandmarksRuntime(options?: {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  wasmUrl?: string;
  expectedEtag?: string | null;
  expectedSha256?: string | null;
  cache?: WasmByteCacheStore | null;
  revalidateEtag?: boolean;
  colorScheme?: ColorScheme;
  dynamicTypeScale?: number;
}) {
  leaveFrameworkPage();
  const bootStartMs =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  let activePreset = toDevicePreset(options?.device);
  let width = options?.width ?? activePreset.width;
  let height = options?.height ?? activePreset.height;
  const wasmUrl = options?.wasmUrl ?? '/openpeach_landmarks.wasm';
  const wasmCache = options?.cache !== undefined ? options.cache : createIndexedDBWasmByteCache();

  // Overlap Skia text measurer init, SwiftWasm load/compile, and JSON+image preloads;
  // join all three strictly before SwiftWasm instantiation so op_text_measure and op_image_info are ready.
  const [, loadedWasm, { landmarkJsonText, landmarks, imageCache, imageInfoCache }] = await Promise.all([
    ensureBrowserSkiaTextMeasurer(),
    loadSwiftWasmWithCache({
      url: wasmUrl,
      expectedEtag: options?.expectedEtag,
      cache: wasmCache,
      revalidateEtag: options?.revalidateEtag ?? true,
    }),
    (async () => {
      const dataResp = await fetch('/assets/landmarks/landmarkData.json');
      if (!dataResp.ok) {
        throw new Error(`Failed to fetch /assets/landmarks/landmarkData.json (HTTP ${dataResp.status})`);
      }
      const landmarkJsonText = await dataResp.text();
      const landmarks: LandmarkRecord[] = JSON.parse(landmarkJsonText);
      const imageCache = new Map<string, string>();
      const imageInfoCache = new Map<string, { dataUrl: string; width: number; height: number }>();
      await Promise.all(
        landmarks.map(async (lm) => {
          const url = `/assets/landmarks/images/${lm.imageName}.jpg`;
          const asset = await fetchImageAssetWithDimensions(url);
          if (asset) {
            imageCache.set(lm.imageName, asset.dataUrl);
            imageCache.set(url, asset.dataUrl);
            imageInfoCache.set(lm.imageName, asset);
            imageInfoCache.set(url, asset);
          }
        })
      );
      return { landmarkJsonText, landmarks, imageCache, imageInfoCache };
    })(),
  ]);

  const landmarkByName = new Map<string, LandmarkRecord>();
  const landmarkById = new Map<number, LandmarkRecord>();
  for (const lm of landmarks) {
    landmarkByName.set(lm.name, lm);
    landmarkById.set(lm.id, lm);
  }

  const instStartMs =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

  const wasmHandle = await instantiateSwiftWasmLandmarks({
    wasmModule: loadedWasm.module,
    wasmBytes: loadedWasm.module ? undefined : loadedWasm.bytes,
    files: { 'landmarkData.json': landmarkJsonText },
    resolveImageInfo: (name) => {
      const asset = imageInfoCache.get(name);
      if (!asset) return null;
      return {
        width: asset.width,
        height: asset.height,
        scale: 1,
        imageBase64: asset.dataUrl,
      };
    },
  });

  const instEndMs =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  const instDurationMs = instEndMs - instStartMs;

  let frameNumber = 0;
  let theme: ThemeEnvironment = normalizeThemeEnvironment({
    colorScheme: options?.colorScheme,
    dynamicTypeScale: options?.dynamicTypeScale,
  });
  const scrollController = createBrowserScrollController({
    minScroll: 0,
    maxScroll: 480,
    viewportSize: height,
  });
  let scrollY = 0;
  let arrestedCoastingTap = false;
  let arrestedCoastingTapTs = 0;
  const isArrestedTapFresh = (): boolean => {
    if (!arrestedCoastingTap) return false;
    if (arrestedCoastingTapTs >= 1e11 && Date.now() - arrestedCoastingTapTs > 500) {
      arrestedCoastingTap = false;
      return false;
    }
    return true;
  };
  let lastPayload: SwiftUIScenePayload = wasmHandle.hasCommitChannel()
    ? { sdk: 'OpenPeachSDK', app: 'Landmarks', screen: 'list', root: { type: 'view', children: [] } }
    : wasmHandle.render();
  let lastLayoutTree: any = null;
  let lastCommitFavoritesOnly = false;
  type InteractiveRect = { x: number; y: number; width: number; height: number; cx: number; cy: number };
  type CommittedSceneMeta = {
    screen: string;
    currentScreenId: string;
    isFavoritesOnly: boolean;
    visibleRowCount: number;
    rects: Record<string, InteractiveRect>;
  };
  let lastCommitMeta: CommittedSceneMeta | null = null;
  const interactionLog: Array<{ action: string; detail: string; screen: string; ts: number }> = [];

  function toInteractiveRect(r: { x: number; y: number; width: number; height: number }): InteractiveRect {
    return {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      cx: r.x + r.width / 2,
      cy: r.y + r.height / 2,
    };
  }

  function inspectCommittedScene(tree: SceneNode | null): CommittedSceneMeta {
    const rects: Record<string, InteractiveRect> = {};
    let toggleFound = false;
    let toggleIsOn = lastCommitFavoritesOnly;
    let backButtonRect: InteractiveRect | null = null;
    let rowIdx = 0;
    const textValues: string[] = [];

    const walk = (n: SceneNode | undefined) => {
      if (!n || typeof n !== 'object') return;
      if (n.style?.hidden === true) return;
      const r = n.presentationRect || n.modelRect;
      const sem = n.semantics;

      if (typeof n.text === 'string' && n.text.length > 0) {
        textValues.push(n.text);
      }

      if (sem) {
        if (sem.role === OP_ROLE.TOGGLE) {
          toggleFound = true;
          if (typeof sem.boolValue === 'boolean') {
            toggleIsOn = sem.boolValue;
          }
          if (r && !rects['row-favorites-toggle']) {
            rects['row-favorites-toggle'] = toInteractiveRect(r);
          }
        } else if (sem.role === OP_ROLE.SWITCH) {
          toggleFound = true;
          if (typeof sem.boolValue === 'boolean') {
            toggleIsOn = sem.boolValue;
          }
          if (r && !rects['favorites-only-switch']) {
            rects['favorites-only-switch'] = toInteractiveRect(r);
          }
        } else if (sem.role === OP_ROLE.NAVIGATION_LINK && r) {
          const interactive = toInteractiveRect(r);
          rects[`landmark-row-${rowIdx}`] = interactive;
          const label = sem.title ?? extractFirstText(n);
          if (label) {
            rects[`row:${label}`] = interactive;
          }
          rowIdx += 1;
        } else if (sem.role === OP_ROLE.BACK_BUTTON && r && !backButtonRect) {
          backButtonRect = toInteractiveRect(r);
        }
      }

      if (Array.isArray(n.children)) {
        for (const ch of n.children) walk(ch);
      }
    };

    walk(tree ?? undefined);

    if (backButtonRect) {
      rects['detail-back-button'] = backButtonRect;
      let matchedLandmark: LandmarkRecord | null = null;
      for (const text of textValues) {
        const hit = landmarkByName.get(text);
        if (hit) {
          matchedLandmark = hit;
          break;
        }
      }
      const detailId = matchedLandmark ? `detail:${matchedLandmark.id}` : 'detail';
      return {
        screen: detailId,
        currentScreenId: detailId,
        isFavoritesOnly: lastCommitFavoritesOnly,
        visibleRowCount: 0,
        rects,
      };
    }

    if (toggleFound) {
      lastCommitFavoritesOnly = toggleIsOn;
      if (!rects['favorites-only-switch'] && rects['row-favorites-toggle']) {
        rects['favorites-only-switch'] = rects['row-favorites-toggle'];
      }
      const screen = toggleIsOn ? 'favorites' : 'list';
      return {
        screen,
        currentScreenId: 'list',
        isFavoritesOnly: toggleIsOn,
        visibleRowCount: rowIdx,
        rects,
      };
    }

    let matchedLandmark: LandmarkRecord | null = null;
    for (const text of textValues) {
      const hit = landmarkByName.get(text);
      if (hit) {
        matchedLandmark = hit;
        break;
      }
    }
    const detailId = matchedLandmark ? `detail:${matchedLandmark.id}` : 'detail';
    return {
      screen: detailId,
      currentScreenId: detailId,
      isFavoritesOnly: lastCommitFavoritesOnly,
      visibleRowCount: rowIdx,
      rects,
    };
  }

  function dispatchCommitTap(x: number, y: number): BrowserRenderResult {
    const prevScreen = lastCommitMeta?.screen ?? 'list';
    const t =
      (typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()) / 1000;
    wasmHandle.dispatchTouch(OP_TOUCH_PHASE.BEGAN, x, y, t, 1);
    wasmHandle.dispatchTouch(OP_TOUCH_PHASE.ENDED, x, y, t + 0.016, 1);
    wasmHandle.runLoopTick({ timestamp: t + 0.016 });
    const nextFrame = buildFrame(lastPayload);
    if (nextFrame.screen !== prevScreen) {
      scrollController.reset(0);
      scrollY = 0;
    }
    return nextFrame;
  }

  const nowElapsed = () =>
    (typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()) - bootStartMs;

  const bootTelemetry: SwiftWasmBootTelemetry = {
    ...loadedWasm.telemetry,
    wasmCompileMs: Number(
      (loadedWasm.telemetry.cacheHit
        ? instDurationMs
        : loadedWasm.telemetry.wasmCompileMs + instDurationMs
      ).toFixed(2)
    ),
    firstFrameMs: Number(nowElapsed().toFixed(2)),
  };

  function publishTelemetry() {
    if (typeof window !== 'undefined') {
      (window as any).__OPENPEACH_WASM_TELEMETRY__ = { ...bootTelemetry };
      if ((window as any).OpenPeachBrowserRuntime) {
        (window as any).OpenPeachBrowserRuntime.lastBootTelemetry = { ...bootTelemetry };
      }
    }
  }
  publishTelemetry();

  function buildFrame(payload: SwiftUIScenePayload): BrowserRenderResult {
    lastPayload = payload;
    frameNumber += 1;
    let lowered: any;
    if (wasmHandle.hasCommitChannel()) {
      if (wasmHandle.getCommitApplier().sequence === 0) {
        wasmHandle.runLoopTick();
      }
      lowered = wasmHandle.getCommitScene() ?? { type: 'View', style: { width, height }, children: [] };
    } else {
      const collectTexts = (n: any, out: string[] = []): string[] => {
        if (!n || typeof n !== 'object') return out;
        if (typeof n.text === 'string' && n.text.length > 0) out.push(n.text);
        if (Array.isArray(n.children)) {
          for (const ch of n.children) collectTexts(ch, out);
        }
        return out;
      };
      const screenName = payload.screen || 'list';
      const isDetail = screenName.startsWith('detail:');
      const allTexts = collectTexts(payload.root);
      if (isDetail) {
        lowered = {
          type: 'View',
          testID: 'landmarks-detail-root',
          style: { width, height, backgroundColor: '#FFFFFF', flexDirection: 'column', paddingTop: 62, paddingHorizontal: 16 },
          children: [
            {
              type: 'View',
              testID: 'detail-back-button',
              style: { height: 44, width: 120, justifyContent: 'center' },
              children: [{ type: 'Text', text: 'Landmarks', style: { fontSize: 17, color: '#007AFF' }, children: [] }],
            },
            {
              type: 'View',
              testID: 'detail-content-vstack',
              style: { flexDirection: 'column', gap: 8, paddingTop: 12 },
              children: allTexts.slice(0, 12).map((t, idx) => ({
                type: 'Text',
                testID: `detail-text-${idx}`,
                text: t,
                style: { fontSize: idx === 0 ? 28 : 15, color: '#000000' },
                children: [],
              })),
            },
          ],
        };
      } else {
        const seenNames = new Set<string>();
        const visibleNames: string[] = [];
        for (const t of allTexts) {
          if (landmarkByName.has(t) && !seenNames.has(t)) {
            seenNames.add(t);
            visibleNames.push(t);
          }
        }
        lowered = {
          type: 'View',
          testID: 'landmarks-list-root',
          style: { width, height, backgroundColor: '#F2F2F7', flexDirection: 'column', paddingTop: 62, paddingHorizontal: 16 },
          children: [
            {
              type: 'Text',
              testID: 'landmarks-nav-title',
              text: 'Landmarks',
              style: { fontSize: 34, fontWeight: '700', color: '#000000', marginBottom: 12 },
              children: [],
            },
            {
              type: 'View',
              testID: 'landmarks-list-card-wrapper',
              style: { backgroundColor: '#FFFFFF', borderRadius: 12, flexDirection: 'column', paddingHorizontal: 16 },
              children: [
                {
                  type: 'View',
                  testID: 'row-favorites-toggle',
                  style: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
                  children: [
                    { type: 'Text', text: 'Favorites only', style: { fontSize: 17, color: '#000000' }, children: [] },
                    {
                      type: 'View',
                      testID: 'favorites-only-switch',
                      style: {
                        width: 51,
                        height: 31,
                        borderRadius: 16,
                        backgroundColor: wasmHandle.isFavoritesOnly() ? '#34C759' : '#E9E9EA',
                      },
                      children: [],
                    },
                  ],
                },
                ...visibleNames.map((name, idx) => ({
                  type: 'View',
                  testID: `landmark-row-${idx}`,
                  style: { height: 52, flexDirection: 'row', alignItems: 'center' },
                  children: [
                    { type: 'Text', text: name, style: { fontSize: 17, color: '#000000' }, children: [] },
                  ],
                })),
              ],
            },
          ],
        };
      }
    }

    // Apply scroll offset to list card or detail scroll content
    if (scrollY !== 0) {
      const scrollTarget =
        findNodeByTestID(lowered, 'landmarks-list-card-wrapper') ||
        findNodeByTestID(lowered, 'detail-content-vstack');
      if (scrollTarget) {
        // computeLayout derives presentationTransform from style, so the offset goes there
        const targetStyle = scrollTarget.style ?? {};
        scrollTarget.style = {
          ...targetStyle,
          translateY: (typeof targetStyle.translateY === 'number' ? targetStyle.translateY : 0) - scrollY,
        };
      }
    }

    const hydrated = hydrateBrowserImages(lowered, imageCache);
    const laidOut = computeLayout(hydrated, { x: 0, y: 0, width, height }, { theme });
    lastLayoutTree = laidOut;
    const commitMeta = wasmHandle.hasCommitChannel() ? inspectCommittedScene(laidOut) : null;
    lastCommitMeta = commitMeta;
    const resolvedScreen = commitMeta ? commitMeta.screen : payload.screen || 'list';
    const resolvedFavorites = commitMeta ? commitMeta.isFavoritesOnly : wasmHandle.isFavoritesOnly();
    const resolvedScreenId = commitMeta ? commitMeta.currentScreenId : wasmHandle.currentScreenId();
    const resolvedRowCount = commitMeta ? commitMeta.visibleRowCount : countVisibleRows(laidOut);
    const accessibilityTree = buildAccessibilityTree(laidOut);
    const sceneHash = hashString(
      JSON.stringify({
        screen: resolvedScreen,
        fav: resolvedFavorites,
        scrollY,
        colorScheme: theme.colorScheme,
        dynamicTypeScale: theme.dynamicTypeScale,
        a11yCount: accessibilityTree?.children?.length ?? 0,
      })
    );

    if (frameNumber === 1) {
      bootTelemetry.firstFrameMs = Number(nowElapsed().toFixed(2));
      publishTelemetry();
    }

    return {
      target: 'landmarks-wasm',
      screen: resolvedScreen,
      scene: laidOut,
      accessibilityTree,
      frameNumber,
      sceneHash,
      state: {
        runtime: 'swift-6.4.3-wasm-browser',
        screen: resolvedScreen,
        isFavoritesOnly: resolvedFavorites,
        currentScreenId: resolvedScreenId,
        visibleRowCount: resolvedRowCount,
        scrollY,
        theme: { ...theme },
        bootTelemetry: { ...bootTelemetry },
        interactionLog: interactionLog.slice(-12),
      },
    };
  }

  function countVisibleRows(tree: any): number {
    if (wasmHandle.hasCommitChannel()) {
      return inspectCommittedScene(tree).visibleRowCount;
    }
    let count = 0;
    const walk = (n: any) => {
      if (!n) return;
      if (typeof n.testID === 'string' && n.testID.startsWith('landmark-row-')) {
        count += 1;
      }
      if (Array.isArray(n.children)) {
        for (const ch of n.children) walk(ch);
      }
    };
    walk(tree);
    return count;
  }

  function getInteractiveRects() {
    if (!lastLayoutTree) return {};
    if (wasmHandle.hasCommitChannel()) {
      return { ...(lastCommitMeta ?? inspectCommittedScene(lastLayoutTree)).rects };
    }
    const rects: Record<string, { x: number; y: number; width: number; height: number; cx: number; cy: number }> = {};
    const walk = (n: any) => {
      if (!n) return;
      const r = n.presentationRect || n.modelRect;
      if (r && typeof n.testID === 'string') {
        const key = n.testID;
        if (
          key === 'row-favorites-toggle' ||
          key === 'favorites-only-switch' ||
          key === 'detail-back-button' ||
          key === 'detail-back-button-wrapper' ||
          key.startsWith('landmark-row-')
        ) {
          rects[key] = {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            cx: r.x + r.width / 2,
            cy: r.y + r.height / 2,
          };
          if (key.startsWith('landmark-row-')) {
            const label = extractFirstText(n);
            if (label) {
              rects[`row:${label}`] = rects[key];
            }
          }
        }
      }
      if (Array.isArray(n.children)) {
        for (const ch of n.children) walk(ch);
      }
    };
    walk(lastLayoutTree);
    return rects;
  }

  return {
    width,
    height,
    getBootTelemetry(): SwiftWasmBootTelemetry {
      return { ...bootTelemetry };
    },
    getTheme(): ThemeEnvironment {
      return { ...theme };
    },
    setTheme(next: Partial<ThemeEnvironment>): BrowserRenderResult {
      theme = normalizeThemeEnvironment({
        colorScheme: next.colorScheme ?? theme.colorScheme,
        dynamicTypeScale: next.dynamicTypeScale ?? theme.dynamicTypeScale,
      });
      if (wasmHandle.hasCommitChannel()) {
        wasmHandle.setScreenConfig({ colorScheme: theme.colorScheme });
        wasmHandle.runLoopTick();
      }
      return buildFrame(lastPayload);
    },
    render(): BrowserRenderResult {
      return wasmHandle.hasCommitChannel()
        ? buildFrame(lastPayload)
        : buildFrame(wasmHandle.render());
    },
    toggleFavorites(): BrowserRenderResult {
      scrollController.reset(0);
      scrollY = 0;
      if (wasmHandle.hasCommitChannel()) {
        const sw = getInteractiveRects()['favorites-only-switch'];
        const res = sw ? dispatchCommitTap(sw.cx, sw.cy) : buildFrame(lastPayload);
        interactionLog.push({
          action: 'toggleFavorites',
          detail: `isFavoritesOnly=${res.state.isFavoritesOnly}`,
          screen: res.screen,
          ts: Date.now(),
        });
        return res;
      }
      const payload = wasmHandle.toggleFavorites();
      interactionLog.push({
        action: 'toggleFavorites',
        detail: `isFavoritesOnly=${wasmHandle.isFavoritesOnly()}`,
        screen: payload.screen || 'list',
        ts: Date.now(),
      });
      return buildFrame(payload);
    },
    selectLandmark(id: number): BrowserRenderResult {
      scrollController.reset(0);
      scrollY = 0;
      const lm = landmarkById.get(id);
      if (wasmHandle.hasCommitChannel()) {
        const rowRect = lm ? getInteractiveRects()[`row:${lm.name}`] : undefined;
        const res = rowRect ? dispatchCommitTap(rowRect.cx, rowRect.cy) : buildFrame(lastPayload);
        interactionLog.push({
          action: 'selectLandmark',
          detail: `${id} (${lm?.name ?? 'unknown'})`,
          screen: res.screen,
          ts: Date.now(),
        });
        return res;
      }
      const payload = wasmHandle.selectLandmark(id);
      interactionLog.push({
        action: 'selectLandmark',
        detail: `${id} (${lm?.name ?? 'unknown'})`,
        screen: payload.screen || `detail:${id}`,
        ts: Date.now(),
      });
      return buildFrame(payload);
    },
    navigateBack(): BrowserRenderResult {
      scrollController.reset(0);
      scrollY = 0;
      if (wasmHandle.hasCommitChannel()) {
        const backRect = getInteractiveRects()['detail-back-button'];
        const res = backRect ? dispatchCommitTap(backRect.cx, backRect.cy) : buildFrame(lastPayload);
        interactionLog.push({
          action: 'navigateBack',
          detail: 'popDetail',
          screen: res.screen,
          ts: Date.now(),
        });
        return res;
      }
      const payload = wasmHandle.navigateBack();
      interactionLog.push({
        action: 'navigateBack',
        detail: 'popDetail',
        screen: payload.screen || 'list',
        ts: Date.now(),
      });
      return buildFrame(payload);
    },
    scrollBy(deltaY: number): BrowserRenderResult {
      const st = scrollController.handleWheel(deltaY);
      scrollY = st.offset;
      interactionLog.push({
        action: 'scroll',
        detail: `scrollY=${scrollY}`,
        screen: lastPayload.screen || 'list',
        ts: Date.now(),
      });
      return buildFrame(lastPayload);
    },
    handleWheel(deltaY: number, dtMs?: number): BrowserRenderResult {
      const st = scrollController.handleWheel(deltaY, dtMs);
      scrollY = st.offset;
      return buildFrame(lastPayload);
    },
    handleTouchStart(y: number, timestampMs?: number): void {
      if (scrollController.isCoasting()) {
        const st = scrollController.arrest(y, timestampMs);
        scrollY = st.offset;
        arrestedCoastingTap = true;
        arrestedCoastingTapTs = timestampMs ?? Date.now();
      } else {
        arrestedCoastingTap = false;
        scrollController.handleTouchStart(y, timestampMs);
      }
    },
    handleTouchMove(y: number, timestampMs?: number): BrowserRenderResult {
      arrestedCoastingTap = false;
      const st = scrollController.handleTouchMove(y, timestampMs);
      scrollY = st.offset;
      return buildFrame(lastPayload);
    },
    handleTouchEnd(timestampMs?: number): BrowserRenderResult {
      if (arrestedCoastingTap) {
        const st = scrollController.arrest();
        scrollY = st.offset;
        return buildFrame(lastPayload);
      }
      const st = scrollController.handleTouchEnd(timestampMs);
      scrollY = st.offset;
      return buildFrame(lastPayload);
    },
    stepScroll(dtMs = 16.6667): BrowserRenderResult | null {
      const before = scrollController.getState();
      if (before.settled || before.dragging) {
        if (!before.dragging) {
          arrestedCoastingTap = false;
        }
        return null;
      }
      const after = scrollController.step(dtMs);
      scrollY = after.offset;
      return buildFrame(lastPayload);
    },
    isScrolling(): boolean {
      return scrollController.isCoasting();
    },
    getScrollState(): ScrollMomentumState {
      return scrollController.getState();
    },
    handleTap(x: number, y: number): BrowserRenderResult | null {
      if (!lastLayoutTree) return null;
      if (wasmHandle.hasCommitChannel()) {
        if (scrollController.isCoasting() || isArrestedTapFresh()) {
          if (scrollController.isCoasting()) {
            const st = scrollController.arrest();
            scrollY = st.offset;
          }
          arrestedCoastingTap = false;
          return null;
        }
        const res = dispatchCommitTap(x, y);
        interactionLog.push({
          action: 'tap',
          detail: `(${Math.round(x)}, ${Math.round(y)})`,
          screen: res.screen,
          ts: Date.now(),
        });
        return res;
      }
      const hits = collectHitPath(lastLayoutTree, x, y);
      // Inspect deepest hit first
      for (let i = hits.length - 1; i >= 0; i--) {
        const hit = hits[i];
        const tid = hit.testID as string | undefined;
        if (!tid) continue;

        if (
          tid === 'favorites-only-switch' ||
          tid === 'favorites-only-switch-wrapper' ||
          tid === 'row-favorites-toggle'
        ) {
          arrestedCoastingTap = false;
          return this.toggleFavorites();
        }

        if (
          tid === 'detail-back-button' ||
          tid === 'detail-back-button-wrapper' ||
          tid === 'detail-back-chevron'
        ) {
          arrestedCoastingTap = false;
          return this.navigateBack();
        }

        if (tid.startsWith('landmark-row-')) {
          if (scrollController.isCoasting() || isArrestedTapFresh()) {
            if (scrollController.isCoasting()) {
              const st = scrollController.arrest();
              scrollY = st.offset;
            }
            arrestedCoastingTap = false;
            return null;
          }
          const name = extractFirstText(hit);
          if (name && landmarkByName.has(name)) {
            return this.selectLandmark(landmarkByName.get(name)!.id);
          }
        }
      }
      const tappedListArea = hits.some(
        (h) => h.testID === 'landmarks-list-card-wrapper' || h.testID === 'detail-content-vstack'
      );
      if (tappedListArea && (scrollController.isCoasting() || isArrestedTapFresh())) {
        if (scrollController.isCoasting()) {
          const st = scrollController.arrest();
          scrollY = st.offset;
        }
        arrestedCoastingTap = false;
      }
      return null;
    },
    getInteractiveRects,
    setDevice(nextDevice: DevicePresetId | DevicePreset): BrowserRenderResult {
      activePreset = toDevicePreset(nextDevice);
      width = activePreset.width;
      height = activePreset.height;
      scrollController.setBounds(scrollController.getState().maxScroll, height);
      if (wasmHandle.hasCommitChannel()) {
        wasmHandle.setScreenConfig({ device: activePreset });
        wasmHandle.runLoopTick();
      }
      return buildFrame(lastPayload);
    },
    getDevice(): DevicePreset {
      return activePreset;
    },
    getState() {
      const meta = wasmHandle.hasCommitChannel()
        ? lastCommitMeta ?? (lastLayoutTree ? inspectCommittedScene(lastLayoutTree) : null)
        : null;
      return {
        runtime: 'swift-6.4.3-wasm-browser',
        device: activePreset.id,
        safeArea: activePreset.safeArea,
        screen: meta ? meta.screen : lastPayload.screen || 'list',
        isFavoritesOnly: meta ? meta.isFavoritesOnly : wasmHandle.isFavoritesOnly(),
        currentScreenId: meta ? meta.currentScreenId : wasmHandle.currentScreenId(),
        visibleRowCount: meta ? meta.visibleRowCount : lastLayoutTree ? countVisibleRows(lastLayoutTree) : 0,
        scrollY,
        interactionLog: interactionLog.slice(-12),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Interactive Browser React Native StickerSmash Runtime (P3)
// ---------------------------------------------------------------------------

export async function createBrowserStickerSmashRuntime(options?: {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  colorScheme?: ColorScheme;
  dynamicTypeScale?: number;
}) {
  leaveFrameworkPage();
  let activePreset = toDevicePreset(options?.device);
  let width = options?.width ?? activePreset.width;
  let height = options?.height ?? activePreset.height;
  let theme: ThemeEnvironment = normalizeThemeEnvironment({
    colorScheme: options?.colorScheme,
    dynamicTypeScale: options?.dynamicTypeScale,
  });

  const [, bgDataUrl, emoji1, emoji2, emoji3] = await Promise.all([
    ensureBrowserSkiaTextMeasurer(),
    fetchAsDataUrl('/assets/stickersmash/background-image.png'),
    fetchAsDataUrl('/assets/stickersmash/emoji1.png'),
    fetchAsDataUrl('/assets/stickersmash/emoji2.png'),
    fetchAsDataUrl('/assets/stickersmash/emoji3.png'),
  ]);

  const emojis = [
    { id: 'emoji1', dataUrl: emoji1 },
    { id: 'emoji2', dataUrl: emoji2 },
    { id: 'emoji3', dataUrl: emoji3 },
  ];

  let frameNumber = 0;
  let showAppOptions = false;
  let isModalVisible = false;
  let selectedPhotoLabel = 'Default Beach Photo';
  let pickedEmoji: string | null = null;
  let savedCount = 0;
  let lastLayoutTree: any = null;
  let nextBridgeId = 1;
  const bridgeCalls: NativeBridgeCall[] = [];

  function invokeNativeBridge(
    module: string,
    method: string,
    args: Record<string, unknown>,
    result: Record<string, unknown>
  ): NativeBridgeCall {
    const call: NativeBridgeCall = {
      id: nextBridgeId++,
      module,
      method,
      args,
      result,
      timestampMs: Date.now(),
    };
    bridgeCalls.push(call);
    return call;
  }

  function buildScene(): BrowserRenderResult {
    frameNumber += 1;

    const imageContainer: SceneNodeInput = {
      type: 'View',
      testID: 'stickersmash-image-container',
      style: {
        width: 320,
        height: 440,
        borderRadius: 18,
        cornerCurve: 'continuous',
        overflow: 'hidden',
        backgroundColor: '#1b1e23',
      },
      children: [
        {
          type: 'Image',
          testID: 'stickersmash-photo',
          imageBase64: bgDataUrl ?? undefined,
          style: {
            width: 320,
            height: 440,
            borderRadius: 18,
            objectFit: 'cover',
          },
        } as any,
        ...(pickedEmoji
          ? [
              {
                type: 'Image',
                testID: 'stickersmash-picked-emoji',
                imageBase64: pickedEmoji,
                style: {
                  position: 'absolute',
                  left: 120,
                  top: 170,
                  width: 80,
                  height: 80,
                },
              } as any,
            ]
          : []),
      ],
    };

    const footerChildren: SceneNodeInput[] = !showAppOptions
      ? [
          {
            type: 'View',
            testID: 'choose-photo-btn-wrapper',
            style: {
              width: 320,
              height: 68,
              borderRadius: 18,
              borderWidth: 4,
              borderColor: '#ffd33d',
              padding: 3,
              alignItems: 'center',
              justifyContent: 'center',
            },
            children: [
              {
                type: 'View',
                testID: 'choose-photo-btn',
                style: {
                  width: 306,
                  height: 54,
                  borderRadius: 10,
                  backgroundColor: '#ffffff',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                },
                children: [
                  {
                    type: 'Text',
                    testID: 'choose-photo-label',
                    text: 'Choose a photo',
                    style: {
                      fontSize: 16,
                      fontWeight: '600',
                      color: '#25292e',
                      textAlign: 'center',
                    },
                  },
                ],
              },
            ],
          },
          {
            type: 'View',
            testID: 'use-this-photo-btn',
            style: {
              width: 320,
              height: 56,
              alignItems: 'center',
              justifyContent: 'center',
              marginTop: 12,
            },
            children: [
              {
                type: 'Text',
                testID: 'use-this-photo-label',
                text: 'Use this photo',
                style: {
                  fontSize: 16,
                  color: '#ffffff',
                },
              },
            ],
          },
        ]
      : [
          {
            type: 'View',
            testID: 'options-row',
            style: {
              width: 320,
              height: 92,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-around',
            },
            children: [
              {
                type: 'View',
                testID: 'reset-btn',
                style: {
                  width: 72,
                  height: 64,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 12,
                  backgroundColor: '#31363f',
                },
                children: [
                  {
                    type: 'Text',
                    text: 'Reset',
                    style: { fontSize: 14, fontWeight: '600', color: '#ffffff', textAlign: 'center' },
                  },
                ],
              },
              {
                type: 'View',
                testID: 'add-sticker-btn',
                style: {
                  width: 84,
                  height: 84,
                  borderRadius: 42,
                  borderWidth: 4,
                  borderColor: '#ffd33d',
                  backgroundColor: '#ffffff',
                  alignItems: 'center',
                  justifyContent: 'center',
                },
                children: [
                  {
                    type: 'Text',
                    text: '+',
                    style: { fontSize: 34, fontWeight: '600', color: '#25292e' },
                  },
                ],
              },
              {
                type: 'View',
                testID: 'save-btn',
                style: {
                  width: 88,
                  height: 64,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 12,
                  backgroundColor: '#31363f',
                },
                children: [
                  {
                    type: 'Text',
                    text: savedCount > 0 ? `Saved (${savedCount})` : 'Save',
                    style: { fontSize: 13, fontWeight: '600', color: '#ffffff', textAlign: 'center' },
                  },
                ],
              },
            ],
          },
        ];

    const modalNode: SceneNodeInput | null = isModalVisible
      ? {
          type: 'View',
          testID: 'emoji-picker-modal',
          style: {
            position: 'absolute',
            left: 0,
            top: height - 240,
            width,
            height: 240,
            backgroundColor: '#25292e',
            borderRadius: 18,
            borderWidth: 1,
            borderColor: '#464c55',
            padding: 16,
            gap: 16,
          },
          children: [
            {
              type: 'View',
              style: {
                width: width - 32,
                height: 36,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
              },
              children: [
                {
                  type: 'Text',
                  text: 'Choose a sticker',
                  style: { fontSize: 16, fontWeight: '600', color: '#ffffff' },
                },
                {
                  type: 'View',
                  testID: 'close-modal-btn',
                  style: {
                    width: 60,
                    height: 30,
                    borderRadius: 8,
                    backgroundColor: '#464c55',
                    alignItems: 'center',
                    justifyContent: 'center',
                  },
                  children: [
                    {
                      type: 'Text',
                      text: 'Close',
                      style: { fontSize: 13, color: '#ffffff' },
                    },
                  ],
                },
              ],
            },
            {
              type: 'View',
              style: {
                width: width - 32,
                height: 110,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-around',
              },
              children: emojis.map((em) => ({
                type: 'View',
                testID: `pick-${em.id}`,
                style: {
                  width: 84,
                  height: 84,
                  borderRadius: 12,
                  backgroundColor: '#31363f',
                  alignItems: 'center',
                  justifyContent: 'center',
                },
                children: [
                  {
                    type: 'Image',
                    imageBase64: em.dataUrl ?? undefined,
                    style: { width: 64, height: 64 },
                  } as any,
                ],
              })),
            },
          ],
        }
      : null;

    const root: SceneNodeInput = {
      type: 'View',
      testID: 'stickersmash-root',
      style: {
        width,
        height,
        backgroundColor: '#25292e',
        flexDirection: 'column',
        alignItems: 'center',
      },
      children: [
        ...buildDeviceChromeOverlay({
          device: activePreset,
          width,
          height,
          style: 'light',
          includeCutout: true,
          includeHomeIndicator: true,
        }),
        { type: 'View', testID: 'stickersmash-top-spacer', style: { width, height: activePreset.safeArea.top + 29 } },
        imageContainer,
        {
          type: 'View',
          testID: 'stickersmash-footer',
          style: {
            width: 320,
            marginTop: 56,
            alignItems: 'center',
          },
          children: footerChildren,
        },
        ...(modalNode ? [modalNode] : []),
      ],
    };

    const laidOut = computeLayout(root, { x: 0, y: 0, width, height });
    lastLayoutTree = laidOut;
    const accessibilityTree = buildAccessibilityTree(laidOut);
    const sceneHash = hashString(
      JSON.stringify({
        showAppOptions,
        isModalVisible,
        pickedEmoji: Boolean(pickedEmoji),
        savedCount,
        bridgeCount: bridgeCalls.length,
      })
    );

    return {
      target: 'stickersmash-rn',
      screen: showAppOptions ? (isModalVisible ? 'emoji-picker' : 'editor-options') : 'home',
      scene: laidOut,
      accessibilityTree,
      frameNumber,
      sceneHash,
      state: {
        runtime: 'rn-stickersmash-browser',
        showAppOptions,
        isModalVisible,
        selectedPhotoLabel,
        hasPickedEmoji: Boolean(pickedEmoji),
        savedCount,
        bridgeCallCount: bridgeCalls.length,
        bridgeCalls: bridgeCalls.slice(-10),
      },
    };
  }

  function getInteractiveRects() {
    if (!lastLayoutTree) return {};
    const targets = [
      'choose-photo-btn',
      'use-this-photo-btn',
      'reset-btn',
      'add-sticker-btn',
      'save-btn',
      'close-modal-btn',
      'pick-emoji1',
      'pick-emoji2',
      'pick-emoji3',
    ];
    const rects: Record<string, { x: number; y: number; width: number; height: number; cx: number; cy: number }> = {};
    for (const id of targets) {
      const node = findNodeByTestID(lastLayoutTree, id);
      const r = node?.presentationRect || node?.modelRect;
      if (r) {
        rects[id] = {
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          cx: r.x + r.width / 2,
          cy: r.y + r.height / 2,
        };
      }
    }
    return rects;
  }

  return {
    width,
    height,
    render(): BrowserRenderResult {
      return buildScene();
    },
    handleTap(x: number, y: number): BrowserRenderResult | null {
      if (!lastLayoutTree) return null;
      const hits = collectHitPath(lastLayoutTree, x, y);
      for (let i = hits.length - 1; i >= 0; i--) {
        const tid = hits[i].testID as string | undefined;
        if (!tid) continue;

        if (tid === 'choose-photo-btn' || tid === 'choose-photo-btn-wrapper') {
          invokeNativeBridge(
            'ExpoImagePicker',
            'launchImageLibraryAsync',
            { allowsEditing: true, quality: 1 },
            { canceled: false, assets: [{ uri: '/assets/stickersmash/background-image.png' }] }
          );
          invokeNativeBridge('ExpoHaptics', 'impactAsync', { style: 'Medium' }, { ok: true });
          selectedPhotoLabel = 'Picked Library Photo';
          showAppOptions = true;
          return buildScene();
        }
        if (tid === 'use-this-photo-btn' || tid === 'use-this-photo-label') {
          invokeNativeBridge('ExpoHaptics', 'impactAsync', { style: 'Light' }, { ok: true });
          showAppOptions = true;
          return buildScene();
        }
        if (tid === 'add-sticker-btn') {
          invokeNativeBridge('ExpoHaptics', 'selectionAsync', {}, { ok: true });
          isModalVisible = true;
          return buildScene();
        }
        if (tid === 'close-modal-btn') {
          isModalVisible = false;
          return buildScene();
        }
        if (tid.startsWith('pick-emoji')) {
          const picked = emojis.find((e) => `pick-${e.id}` === tid);
          if (picked && picked.dataUrl) {
            pickedEmoji = picked.dataUrl;
            isModalVisible = false;
            invokeNativeBridge('ExpoHaptics', 'selectionAsync', { sticker: picked.id }, { ok: true });
            return buildScene();
          }
        }
        if (tid === 'reset-btn') {
          invokeNativeBridge('ExpoHaptics', 'impactAsync', { style: 'Light' }, { ok: true });
          showAppOptions = false;
          isModalVisible = false;
          pickedEmoji = null;
          return buildScene();
        }
        if (tid === 'save-btn') {
          savedCount += 1;
          invokeNativeBridge(
            'ExpoMediaLibrary',
            'saveToLibraryAsync',
            { uri: 'openpeach://canvas-snapshot.png' },
            { saved: true, count: savedCount }
          );
          return buildScene();
        }
      }
      return null;
    },
    getInteractiveRects,
    getTheme(): ThemeEnvironment {
      return { ...theme };
    },
    setTheme(next: Partial<ThemeEnvironment>): BrowserRenderResult {
      theme = normalizeThemeEnvironment({
        colorScheme: next.colorScheme ?? theme.colorScheme,
        dynamicTypeScale: next.dynamicTypeScale ?? theme.dynamicTypeScale,
      });
      return buildScene();
    },
    getState() {
      return {
        runtime: 'rn-stickersmash-browser',
        showAppOptions,
        isModalVisible,
        selectedPhotoLabel,
        hasPickedEmoji: Boolean(pickedEmoji),
        savedCount,
        theme: { ...theme },
        bridgeCallCount: bridgeCalls.length,
        bridgeCalls: bridgeCalls.slice(-10),
        device: activePreset.id,
        safeArea: activePreset.safeArea,
      };
    },
    setDevice(nextDevice: DevicePresetId | DevicePreset): BrowserRenderResult {
      activePreset = toDevicePreset(nextDevice);
      width = activePreset.width;
      height = activePreset.height;
      return buildScene();
    },
    getDevice(): DevicePreset {
      return activePreset;
    },
  };
}

export type BrowserKeyboardEvent =
  | {
      type: 'key';
      key: string;
      shiftKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      altKey?: boolean;
    }
  | { type: 'compositionupdate'; value: string }
  | { type: 'compositionend'; value: string }
  | { type: 'blur' };

export interface BrowserKeyboardBridge {
  syncFocus: (scene: any) => boolean;
  focus: () => void;
  blur: () => void;
  isComposing: () => boolean;
  destroy: () => void;
}

function findFocusedTextInput(node: any): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'TextInput' && node.focused) return node;
  if (Array.isArray(node.children)) {
    for (const ch of node.children) {
      const found = findFocusedTextInput(ch);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Bridges a hidden browser `<input>` element to OpenPeach keyboard & IME events
 * (`keydown`, `input`, `compositionstart`, `compositionupdate`, `compositionend`,
 * `Backspace`, `Delete`, `Enter`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `Escape`,
 * and blur on outside tap).
 */
export function createBrowserKeyboardBridge(options: {
  inputElement: HTMLInputElement;
  onEvent: (event: BrowserKeyboardEvent) => void;
}): BrowserKeyboardBridge {
  const { inputElement, onEvent } = options;
  let composing = false;
  let lastCommittedComposition = '';
  let lastCommittedAt = 0;

  const SPECIAL_KEYS = new Set([
    'Backspace',
    'Delete',
    'Enter',
    'Escape',
    'ArrowLeft',
    'ArrowRight',
    'Home',
    'End',
  ]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (composing || e.isComposing || e.keyCode === 229) {
      return;
    }
    if (SPECIAL_KEYS.has(e.key)) {
      e.preventDefault();
      onEvent({
        type: 'key',
        key: e.key,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
      });
      if (e.key === 'Escape') {
        inputElement.blur();
      }
      inputElement.value = '';
    }
  };

  const onCompositionStart = () => {
    composing = true;
  };

  const onCompositionUpdate = (e: CompositionEvent) => {
    composing = true;
    onEvent({ type: 'compositionupdate', value: typeof e.data === 'string' ? e.data : '' });
  };

  const onCompositionEnd = (e: CompositionEvent) => {
    composing = false;
    const data = typeof e.data === 'string' ? e.data : inputElement.value;
    lastCommittedComposition = data;
    lastCommittedAt = Date.now();
    inputElement.value = '';
    if (data.length > 0) {
      onEvent({ type: 'compositionend', value: data });
    } else {
      onEvent({ type: 'compositionupdate', value: '' });
    }
  };

  const onInput = (e: Event) => {
    const ie = e as InputEvent;
    if (composing || ie.isComposing) {
      return;
    }
    const text = inputElement.value;
    inputElement.value = '';
    if (!text) return;

    // Avoid double-committing if browser fires `input` immediately after `compositionend`
    if (text === lastCommittedComposition && Date.now() - lastCommittedAt < 50) {
      lastCommittedComposition = '';
      return;
    }

    if (text.length === 1) {
      onEvent({ type: 'key', key: text });
    } else {
      onEvent({ type: 'compositionend', value: text });
    }
  };

  inputElement.addEventListener('keydown', onKeyDown);
  inputElement.addEventListener('compositionstart', onCompositionStart);
  inputElement.addEventListener('compositionupdate', onCompositionUpdate);
  inputElement.addEventListener('compositionend', onCompositionEnd);
  inputElement.addEventListener('input', onInput);

  return {
    syncFocus(scene: any): boolean {
      const focused = findFocusedTextInput(scene);
      if (focused) {
        if (document.activeElement !== inputElement) {
          inputElement.focus({ preventScroll: true });
        }
        return true;
      }
      if (document.activeElement === inputElement) {
        inputElement.blur();
      }
      return false;
    },
    focus() {
      inputElement.focus({ preventScroll: true });
    },
    blur() {
      composing = false;
      inputElement.value = '';
      if (document.activeElement === inputElement) {
        inputElement.blur();
      }
    },
    isComposing() {
      return composing;
    },
    destroy() {
      inputElement.removeEventListener('keydown', onKeyDown);
      inputElement.removeEventListener('compositionstart', onCompositionStart);
      inputElement.removeEventListener('compositionupdate', onCompositionUpdate);
      inputElement.removeEventListener('compositionend', onCompositionEnd);
      inputElement.removeEventListener('input', onInput);
    },
  };
}

// ---------------------------------------------------------------------------
// C1 Interactive Showcase Browser Runtime (TextInput, FlatList, Modal/Alert,
// 3-Level NavigationStack + TabView, and Tap/LongPress/Pan/Swipe Gestures)
// ---------------------------------------------------------------------------

const C1_NAV_ROUTES: NavigationRoute[] = [
  { id: 'root', title: 'Explore' },
  { id: 'level-1', title: 'National Parks' },
  { id: 'level-2', title: 'Yosemite Valley' },
  { id: 'level-3', title: 'Mist Trail' },
];

const C1_TABS: TabDefinition[] = [
  { id: 'explore', title: 'Explore', systemImage: 'house.fill' },
  { id: 'gestures', title: 'Gestures', systemImage: 'star.fill' },
  { id: 'profile', title: 'Profile', systemImage: 'person.fill' },
];

const C1_PLACES = Array.from({ length: 60 }, (_, idx) => ({
  id: `place-${idx + 1}`,
  title:
    idx === 0
      ? 'OpenPeach Valley'
      : idx === 1
        ? 'Turtle Rock Overlook'
        : `Sierra Trailhead #${idx + 1}`,
  subtitle: `Elevation ${1200 + idx * 45}m · OpenPeach C1 List`,
}));

export async function createBrowserC1ShowcaseRuntime(options?: {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  colorScheme?: ColorScheme;
  dynamicTypeScale?: number;
}) {
  leaveFrameworkPage();
  await ensureBrowserSkiaTextMeasurer();
  let activePreset = toDevicePreset(options?.device);
  let width = options?.width ?? activePreset.width;
  let height = options?.height ?? activePreset.height;
  let theme: ThemeEnvironment = normalizeThemeEnvironment({
    colorScheme: options?.colorScheme,
    dynamicTypeScale: options?.dynamicTypeScale,
  });
  const navBarHeight = 48;
  let statusBarHeight = activePreset.statusBarHeight;
  const listViewportHeight = 420;
  const rowHeight = 56;
  const rowGap = 8;

  const focusManager = new FocusManager();
  let kbdShifted = false;
  let kbdMode: VirtualKeyboardMode = 'letters';
  const nav = new NavigationStackController(C1_NAV_ROUTES[0]!);
  const tabCtrl = new TabViewController(C1_TABS, 'explore');
  const scrollController = createBrowserScrollController({
    minScroll: 0,
    maxScroll: Math.max(0, C1_PLACES.length * (rowHeight + rowGap) - listViewportHeight),
    viewportSize: listViewportHeight,
  });

  let frameNumber = 0;
  let searchText = '';
  let scrollY = 0;
  let modalOpen = false;
  let alertOpen = false;
  let backgroundTapCount = 0;
  let tapCount = 0;
  let longPressCount = 0;
  let lastSwipeDirection = '';
  let panDelta = { x: 0, y: 0 };
  let virtualRenderedCount = 0;
  let virtualTotalCount = C1_PLACES.length;
  let lastLayoutTree: any = null;
  const gestureLog: string[] = [];
  let activePointerHitTestID: string | null = null;
  let pointerDownOnList = false;
  let arrestedCoastingTap = false;
  let arrestedCoastingTapTs = 0;
  let lastActivatedRowId: string | null = null;
  let rowActivationCount = 0;
  const isArrestedTapFresh = (): boolean => {
    if (!arrestedCoastingTap) return false;
    // Expire stale real-clock arrests (> 500ms) while preserving deterministic synthetic timestamps (< 1e11).
    if (arrestedCoastingTapTs >= 1e11 && Date.now() - arrestedCoastingTapTs > 500) {
      arrestedCoastingTap = false;
      return false;
    }
    return true;
  };

  const gestureRecognizer = new GestureRecognizer({
    onTap: (e) => {
      if (activePointerHitTestID === 'c1-gesture-pad') {
        tapCount += 1;
        gestureLog.push(`Tap (${Math.round(e.x)}, ${Math.round(e.y)})`);
      }
    },
    onLongPress: (e) => {
      if (activePointerHitTestID === 'c1-gesture-pad') {
        longPressCount += 1;
        gestureLog.push(`LongPress (${Math.round(e.durationMs)}ms)`);
      }
    },
    onPanMove: (e) => {
      if (activePointerHitTestID === 'c1-gesture-pad') {
        panDelta = { x: Math.round(e.deltaX), y: Math.round(e.deltaY) };
      }
    },
    onPanEnd: (e) => {
      if (activePointerHitTestID === 'c1-gesture-pad') {
        panDelta = { x: Math.round(e.deltaX), y: Math.round(e.deltaY) };
        gestureLog.push(`Pan end (${panDelta.x}, ${panDelta.y})`);
      }
    },
    onSwipe: (e) => {
      if (activePointerHitTestID === 'c1-gesture-pad') {
        lastSwipeDirection = e.direction;
        gestureLog.push(`Swipe ${e.direction}`);
      }
    },
  });

  function isNodeOrAncestor(node: any, x: number, y: number, targetTestID: string): boolean {
    if (!node) return false;
    const hits = collectHitPath(node, x, y);
    return hits.some((h) => h.testID === targetTestID);
  }

  function buildExploreContent(): SceneNodeInput {
    if (nav.depth > 0) {
      const breadcrumb = nav.path
        .map((id) => C1_NAV_ROUTES.find((r) => r.id === id)?.title ?? id)
        .join(' › ');
      return {
        type: 'View',
        testID: 'c1-nav-detail-screen',
        style: {
          flex: 1,
          padding: 16,
          gap: 16,
          backgroundColor: '#F2F2F7',
        },
        children: [
          {
            type: 'View',
            style: {
              backgroundColor: '#FFFFFF',
              borderRadius: 16,
              padding: 18,
              gap: 10,
              borderWidth: 1,
              borderColor: '#E5E5EA',
            },
            children: [
              {
                type: 'Text',
                text: `Navigation Depth ${nav.depth} / 3`,
                style: { fontSize: 13, fontWeight: '600', color: '#007AFF' },
              },
              {
                type: 'Text',
                text: nav.current.title,
                style: { fontSize: 22, fontWeight: '700', color: '#1C1C1E' },
              },
              {
                type: 'Text',
                text: breadcrumb,
                style: { fontSize: 13, color: '#636366' },
              },
            ],
          },
          {
            type: 'View',
            style: {
              flexDirection: 'row',
              gap: 10,
            },
            children: [
              ...(nav.depth < 3
                ? [
                    {
                      type: 'Button',
                      testID: 'c1-nav-push-btn',
                      style: {
                        flex: 1,
                        height: 44,
                        borderRadius: 12,
                        backgroundColor: '#007AFF',
                        alignItems: 'center',
                        justifyContent: 'center',
                      },
                      children: [
                        {
                          type: 'Text',
                          text: `Push Level ${nav.depth + 1}`,
                          style: { fontSize: 15, fontWeight: '600', color: '#FFFFFF' },
                        },
                      ],
                    } as SceneNodeInput,
                  ]
                : []),
              {
                type: 'Button',
                testID: 'c1-nav-pop-btn',
                style: {
                  flex: 1,
                  height: 44,
                  borderRadius: 12,
                  backgroundColor: '#E5E5EA',
                  alignItems: 'center',
                  justifyContent: 'center',
                },
                children: [
                  {
                    type: 'Text',
                    text: 'Pop Back',
                    style: { fontSize: 15, fontWeight: '600', color: '#1C1C1E' },
                  },
                ],
              },
            ],
          },
        ],
      };
    }

    const q = searchText.trim().toLowerCase();
    const filtered = q
      ? C1_PLACES.filter(
          (p) => p.title.toLowerCase().includes(q) || p.subtitle.toLowerCase().includes(q)
        )
      : C1_PLACES;
    virtualTotalCount = filtered.length;

    const maxScroll = Math.max(0, filtered.length * (rowHeight + rowGap) - listViewportHeight);
    scrollController.setBounds(maxScroll, listViewportHeight);
    if (scrollY > maxScroll) {
      scrollY = maxScroll;
      scrollController.reset(scrollY);
    }

    const win = computeVirtualWindow({
      itemCount: filtered.length,
      scrollOffset: scrollY,
      viewportSize: listViewportHeight,
      itemSize: rowHeight,
      gap: rowGap,
      overscan: 80,
    });
    virtualRenderedCount = win.visibleCount;

    const listChildren: SceneNodeInput[] = [];
    if (win.leadingSpacerSize > 0) {
      listChildren.push({
        type: 'View',
        testID: 'c1-list-leading-spacer',
        style: { height: win.leadingSpacerSize },
        children: [],
      });
    }
    for (let i = win.startIndex; i <= win.endIndex && i < filtered.length; i++) {
      const item = filtered[i]!;
      listChildren.push({
        type: 'View',
        testID: `c1-row-${i}`,
        style: {
          height: rowHeight,
          backgroundColor: '#FFFFFF',
          borderRadius: 12,
          paddingHorizontal: 14,
          justifyContent: 'center',
          borderWidth: 1,
          borderColor: '#E5E5EA',
        },
        children: [
          {
            type: 'Text',
            text: item.title,
            style: { fontSize: 15, fontWeight: '600', color: '#1C1C1E' },
          },
          {
            type: 'Text',
            text: item.subtitle,
            style: { fontSize: 12, color: '#8E8E93' },
          },
        ],
      });
    }
    if (win.trailingSpacerSize > 0) {
      listChildren.push({
        type: 'View',
        testID: 'c1-list-trailing-spacer',
        style: { height: win.trailingSpacerSize },
        children: [],
      });
    }

    const isInputFocused = focusManager.focusedTestID === 'c1-search-input';

    return {
      type: 'View',
      testID: 'c1-explore-content',
      style: {
        flex: 1,
        paddingHorizontal: 16,
        paddingTop: 12,
        gap: 12,
        backgroundColor: '#F2F2F7',
      },
      children: [
        {
          type: 'TextInput',
          testID: 'c1-search-input',
          text: searchText,
          placeholder: 'Search places...',
          editable: true,
          focused: isInputFocused,
          onChangeText: (next: string) => {
            searchText = next;
          },
          style: {
            width: width - 32,
            height: 44,
            borderRadius: 12,
            paddingHorizontal: 14,
            backgroundColor: '#FFFFFF',
            borderWidth: isInputFocused ? 2 : 1,
            borderColor: isInputFocused ? '#007AFF' : '#D1D1D6',
            fontSize: 15,
            color: '#1C1C1E',
          },
          children: [],
        } as SceneNodeInput,
        {
          type: 'View',
          style: {
            flexDirection: 'row',
            gap: 8,
            height: 40,
          },
          children: [
            {
              type: 'Button',
              testID: 'c1-open-modal-btn',
              style: {
                flex: 1,
                height: 40,
                borderRadius: 10,
                backgroundColor: '#007AFF',
                alignItems: 'center',
                justifyContent: 'center',
              },
              children: [
                {
                  type: 'Text',
                  text: 'Modal',
                  style: { fontSize: 14, fontWeight: '600', color: '#FFFFFF' },
                },
              ],
            },
            {
              type: 'Button',
              testID: 'c1-open-alert-btn',
              style: {
                flex: 1,
                height: 40,
                borderRadius: 10,
                backgroundColor: '#5856D6',
                alignItems: 'center',
                justifyContent: 'center',
              },
              children: [
                {
                  type: 'Text',
                  text: 'Alert',
                  style: { fontSize: 14, fontWeight: '600', color: '#FFFFFF' },
                },
              ],
            },
            {
              type: 'Button',
              testID: 'c1-nav-push-btn',
              style: {
                flex: 1,
                height: 40,
                borderRadius: 10,
                backgroundColor: '#34C759',
                alignItems: 'center',
                justifyContent: 'center',
              },
              children: [
                {
                  type: 'Text',
                  text: 'Push L1',
                  style: { fontSize: 14, fontWeight: '600', color: '#FFFFFF' },
                },
              ],
            },
          ],
        },
        {
          type: 'View',
          style: {
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
          },
          children: [
            {
              type: 'Text',
              text: `Virtualized List (${filtered.length} items)`,
              style: { fontSize: 13, fontWeight: '600', color: '#636366' },
            },
            {
              type: 'Text',
              text: `y=${Math.round(scrollY)} · ${virtualRenderedCount}/${virtualTotalCount}`,
              style: { fontSize: 12, color: '#8E8E93' },
            },
          ],
        },
        {
          type: 'ScrollView',
          testID: 'c1-flatlist',
          scrollOffset: scrollY,
          style: {
            height: listViewportHeight,
            overflow: 'hidden',
            borderRadius: 14,
            backgroundColor: '#F2F2F7',
          },
          children: [
            {
              type: 'View',
              testID: 'c1-flatlist-inner',
              style: {
                flexDirection: 'column',
                gap: rowGap,
              },
              children: listChildren,
            } as any,
          ],
        },
      ],
    };
  }

  function buildGesturesContent(): SceneNodeInput {
    const recentLogs = gestureLog.slice(-5);
    return {
      type: 'View',
      testID: 'c1-gestures-screen',
      style: {
        flex: 1,
        padding: 16,
        gap: 14,
        backgroundColor: '#F2F2F7',
      },
      children: [
        {
          type: 'View',
          testID: 'c1-gesture-pad',
          style: {
            height: 250,
            borderRadius: 20,
            backgroundColor: '#EBF3FF',
            borderWidth: 2,
            borderColor: '#007AFF',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            gap: 10,
          },
          children: [
            {
              type: 'Text',
              text: 'Interactive Gesture Pad',
              style: { fontSize: 18, fontWeight: '700', color: '#007AFF' },
            },
            {
              type: 'Text',
              text: 'Hold >= 500ms for LongPress or Drag to Swipe',
              style: { fontSize: 13, color: '#3A3A3C', textAlign: 'center' },
            },
            {
              type: 'Text',
              testID: 'c1-gesture-summary',
              text: `LongPress: ${longPressCount}  ·  Swipe: ${lastSwipeDirection || 'none'}`,
              style: { fontSize: 15, fontWeight: '600', color: '#1C1C1E' },
            },
            {
              type: 'Text',
              text: `Pan: (${panDelta.x}, ${panDelta.y})  ·  Taps: ${tapCount}`,
              style: { fontSize: 13, color: '#636366' },
            },
          ],
        },
        {
          type: 'View',
          style: {
            backgroundColor: '#FFFFFF',
            borderRadius: 16,
            padding: 16,
            gap: 8,
            borderWidth: 1,
            borderColor: '#E5E5EA',
          },
          children: [
            {
              type: 'Text',
              text: 'Gesture Event Log',
              style: { fontSize: 14, fontWeight: '700', color: '#1C1C1E' },
            },
            ...(recentLogs.length > 0
              ? recentLogs.map((entry, idx) => ({
                  type: 'Text',
                  testID: `c1-gesture-log-${idx}`,
                  text: `• ${entry}`,
                  style: { fontSize: 13, color: '#3A3A3C' },
                }))
              : [
                  {
                    type: 'Text',
                    text: 'No gestures recorded yet.',
                    style: { fontSize: 13, color: '#8E8E93' },
                  },
                ]),
          ],
        },
      ],
    };
  }

  function buildProfileContent(): SceneNodeInput {
    return {
      type: 'View',
      testID: 'c1-profile-screen',
      style: {
        flex: 1,
        padding: 16,
        gap: 12,
        backgroundColor: '#F2F2F7',
      },
      children: [
        {
          type: 'View',
          style: {
            backgroundColor: '#FFFFFF',
            borderRadius: 16,
            padding: 18,
            gap: 8,
            borderWidth: 1,
            borderColor: '#E5E5EA',
          },
          children: [
            {
              type: 'Text',
              text: 'OpenPeach C1 Engine Status',
              style: { fontSize: 18, fontWeight: '700', color: '#1C1C1E' },
            },
            {
              type: 'Text',
              text: 'Reconciler · FocusManager · ScrollPhysics · OverlayStack · Gestures',
              style: { fontSize: 13, color: '#636366' },
            },
          ],
        },
      ],
    };
  }

  function buildScene(): BrowserRenderResult {
    frameNumber += 1;
    const activeTabId = tabCtrl.activeTab.id;
    const tokens = getThemeTokens(theme.colorScheme);
    const isDark = theme.colorScheme === 'dark';

    const navBar: SceneNodeInput = {
      type: 'View',
      testID: 'c1-nav-bar',
      style: {
        width,
        height: navBarHeight,
        backgroundColor: tokens.systemBackground,
        borderBottomWidth: 1,
        borderColor: isDark ? tokens.separator : '#E5E5EA',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
      },
      children: [
        nav.canGoBack && activeTabId === 'explore'
          ? {
              type: 'Button',
              testID: 'c1-nav-back-btn',
              style: { width: 70, height: 32, justifyContent: 'center' },
              children: [
                {
                  type: 'Text',
                  text: '‹ Back',
                  style: { fontSize: 16, fontWeight: '600', color: tokens.systemBlue },
                },
              ],
            }
          : { type: 'View', style: { width: 70, height: 32 }, children: [] },
        {
          type: 'Text',
          testID: 'c1-nav-title',
          text:
            activeTabId === 'explore'
              ? nav.current.title
              : activeTabId === 'gestures'
                ? 'Gestures'
                : 'Profile',
          style: { fontSize: 17, fontWeight: '700', color: isDark ? tokens.label : '#1C1C1E' },
        },
        { type: 'View', style: { width: 70, height: 32 }, children: [] },
      ],
    };

    const bodyNode =
      activeTabId === 'explore'
        ? buildExploreContent()
        : activeTabId === 'gestures'
          ? buildGesturesContent()
          : buildProfileContent();

    const tabBar = buildIOSTabBar({
      width,
      activeTabId,
      colorScheme: theme.colorScheme,
      tabs: C1_TABS.map((t) => ({
        id: t.id,
        title: t.title,
        systemImage: t.systemImage,
      })),
    });

    const overlays: SceneNodeInput[] = [];
    if (modalOpen) {
      overlays.push(
        buildIOSSheetCard({
          width,
          height,
          sheetHeight: 260,
          title: 'Quick Actions Sheet',
          colorScheme: theme.colorScheme,
          testID: 'c1-modal-sheet',
          zIndex: 1050,
          onDismiss: () => {
            modalOpen = false;
          },
          children: [
            {
              type: 'View',
              style: {
                width,
                paddingHorizontal: 20,
                paddingTop: 12,
                gap: 18,
              },
              children: [
                {
                  type: 'Text',
                  text: 'Background taps are trapped by the sheet backdrop.',
                  style: {
                    width: width - 40,
                    fontSize: 15,
                    color: isDark ? tokens.secondaryLabel : '#3A3A3C',
                    lineHeight: 21,
                  },
                },
                {
                  type: 'Button',
                  testID: 'c1-modal-dismiss-btn',
                  style: {
                    width: width - 40,
                    height: 46,
                    borderRadius: 12,
                    paddingHorizontal: 24,
                    backgroundColor: tokens.systemBlue,
                    alignItems: 'center',
                    justifyContent: 'center',
                  },
                  children: [
                    {
                      type: 'Text',
                      text: 'Done',
                      style: { fontSize: 16, fontWeight: '600', color: '#FFFFFF', textAlign: 'center' },
                    },
                  ],
                },
              ],
            },
          ],
        }) as unknown as SceneNodeInput
      );
    }

    if (alertOpen) {
      overlays.push(
        buildIOSAlertDialog({
          width,
          height,
          title: 'Confirm Action',
          message: 'Overlay alerts trap background taps until dismissed.',
          colorScheme: theme.colorScheme,
          testID: 'c1-alert-dialog',
          zIndex: 1100,
          buttons: [
            {
              text: 'OK',
              style: 'default',
              onPress: () => {
                alertOpen = false;
              },
            },
            {
              text: 'Cancel',
              style: 'cancel',
              onPress: () => {
                alertOpen = false;
              },
            },
          ],
          onDismiss: () => {
            alertOpen = false;
          },
        }) as unknown as SceneNodeInput
      );
    }

    const statusBarStyle = getStatusBarStyleForColorScheme(theme.colorScheme);
    const statusBarNodes: SceneNodeInput[] =
      activePreset.id === 'iphone-17-pro'
        ? [
            buildIOSStatusBar({
              width,
              style: statusBarStyle,
              colorScheme: theme.colorScheme,
            }) as unknown as SceneNodeInput,
            buildDynamicIsland({ width }) as unknown as SceneNodeInput,
            buildHomeIndicator({
              device: activePreset,
              width,
              height,
              style: statusBarStyle,
            }) as unknown as SceneNodeInput,
          ]
        : [
            {
              type: 'View',
              testID: 'device-safe-area-top',
              style: { width, height: statusBarHeight },
            } as unknown as SceneNodeInput,
            ...(buildDeviceChromeOverlay({
              device: activePreset,
              width,
              height,
              style: statusBarStyle,
              includeCutout: true,
              includeHomeIndicator: true,
            }) as unknown as SceneNodeInput[]),
          ];

    const keyboardVisible = focusManager.focusedNodeKey !== null && !modalOpen && !alertOpen;
    const keyboardHeight = keyboardVisible ? computeVirtualKeyboardHeight(width, height) : 0;
    const keyboardFrame = computeVirtualKeyboardFrame(width, height, keyboardVisible);
    const virtualKeyboardNodes: SceneNodeInput[] = keyboardVisible
      ? [
          buildVirtualKeyboardOverlay({
            width,
            height,
            colorScheme: theme.colorScheme,
            shifted: kbdShifted,
            mode: kbdMode,
          }),
        ]
      : [];

    const root: SceneNodeInput = {
      type: 'View',
      testID: 'c1-showcase-root',
      theme,
      style: {
        width,
        height,
        backgroundColor: tokens.systemGroupedBackground,
        flexDirection: 'column',
      },
      children: [
        ...statusBarNodes,
        navBar,
        {
          type: 'View',
          props: {
            keyboardAvoiding: {
              behavior: 'padding',
              enabled: true,
              keyboardVerticalOffset: 0,
            },
          },
          style: {
            width,
            height: Math.max(200, height - statusBarHeight - navBarHeight - IOS_TAB_BAR_HEIGHT),
            overflow: 'hidden',
          },
          children: [bodyNode],
        },
        tabBar as unknown as SceneNodeInput,
        ...virtualKeyboardNodes,
        ...overlays,
      ],
    };

    const laidOut = computeLayout(
      root,
      { x: 0, y: 0, width, height },
      {
        theme,
        keyboardFrame: keyboardVisible ? keyboardFrame : undefined,
        keyboardHeight,
      }
    );
    focusManager.syncNodeFocusProps(laidOut);
    lastLayoutTree = laidOut;
    const accessibilityTree = buildAccessibilityTree(laidOut);
    const sceneHash = hashString(
      JSON.stringify({
        activeTabId,
        navDepth: nav.depth,
        searchText,
        keyboardVisible,
        kbdShifted,
        kbdMode,
        scrollY: Math.round(scrollY),
        modalOpen,
        alertOpen,
        longPressCount,
        lastSwipeDirection,
        colorScheme: theme.colorScheme,
        dynamicTypeScale: theme.dynamicTypeScale,
      })
    );

    return {
      target: 'c1-showcase',
      screen: `${activeTabId}:depth-${nav.depth}`,
      scene: laidOut,
      accessibilityTree,
      frameNumber,
      sceneHash,
      state: {
        runtime: 'c1-showcase-browser',
        activeTab: activeTabId,
        navDepth: nav.depth,
        navPath: nav.path,
        searchText,
        inputFocused: focusManager.focusedTestID === 'c1-search-input',
        keyboardVisible,
        keyboardHeight,
        keyboardFrame,
        scrollY: Math.round(scrollY),
        virtualRenderedCount,
        virtualTotalCount,
        modalOpen,
        alertOpen,
        backgroundTapCount,
        lastActivatedRowId,
        rowActivationCount,
        tapCount,
        longPressCount,
        lastSwipeDirection,
        panDelta,
      },
    };
  }

  function getInteractiveRects() {
    if (!lastLayoutTree) return {};
    const ids = [
      'c1-search-input',
      'c1-flatlist',
      'c1-open-modal-btn',
      'c1-open-alert-btn',
      'c1-modal-dismiss-btn',
      'ios-alert-btn-0',
      'ios-alert-btn-1',
      'c1-nav-push-btn',
      'c1-nav-pop-btn',
      'c1-nav-back-btn',
      'tab-item-explore',
      'tab-item-gestures',
      'tab-item-profile',
      'c1-gesture-pad',
    ];
    const rects: Record<string, { x: number; y: number; width: number; height: number; cx: number; cy: number }> = {};
    for (const id of ids) {
      const node = findNodeByTestID(lastLayoutTree, id);
      const r = node?.presentationRect || node?.modelRect;
      if (r) {
        rects[id] = {
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          cx: r.x + r.width / 2,
          cy: r.y + r.height / 2,
        };
      }
    }
    return rects;
  }

  function findAncestorPath(root: any, target: any): any[] {
    if (!root) return [];
    const path: any[] = [];
    const dfs = (n: any): boolean => {
      if (n === target) {
        path.push(n);
        return true;
      }
      if (Array.isArray(n.children)) {
        for (const ch of n.children) {
          if (dfs(ch)) {
            path.push(n);
            return true;
          }
        }
      }
      return false;
    };
    dfs(root);
    return path;
  }

  function handleTap(x: number, y: number): BrowserRenderResult | null {
    if (!lastLayoutTree) return null;
    const hit = hitTest(lastLayoutTree, x, y, true);
    if (!hit) return null;

    const currentFocused = findNodeByFocusKey(lastLayoutTree, focusManager.focusedNodeKey);
    const hitAncestors = findAncestorPath(lastLayoutTree, hit);
    const hitHasId = (id: string) => hitAncestors.some((n) => n.testID === id);

    // Overlay hit handling (strictly respects trapsHitTest from hitTest())
    if (hitHasId('c1-modal-sheet-backdrop') || hitHasId('c1-modal-dismiss-btn')) {
      arrestedCoastingTap = false;
      modalOpen = false;
      focusManager.blur(currentFocused);
      return buildScene();
    }
    if (hitHasId('c1-alert-dialog-backdrop') || hitHasId('ios-alert-btn-0') || hitHasId('ios-alert-btn-1')) {
      arrestedCoastingTap = false;
      alertOpen = false;
      focusManager.blur(currentFocused);
      return buildScene();
    }
    if (modalOpen || alertOpen) {
      arrestedCoastingTap = false;
      for (const n of hitAncestors) {
        if (typeof n.onPress === 'function') {
          n.onPress({ x, y, frameNumber });
          return buildScene();
        }
      }
      return buildScene();
    }

    // Virtual iOS keyboard overlay key handling (keeps TextInput focused)
    if (hitAncestors.some((n) => isVirtualKeyboardNodeTestId(n.testID))) {
      arrestedCoastingTap = false;
      for (const n of hitAncestors) {
        const action = resolveVirtualKeyboardKeyTap(n.testID, { shifted: kbdShifted });
        if (!action) continue;
        const now = Date.now();
        if (action.type === 'insertText') {
          focusManager.handleKeyDown(currentFocused, { key: action.text }, now);
          if (kbdShifted) kbdShifted = false;
        } else if (action.type === 'backspace') {
          focusManager.handleKeyDown(currentFocused, { key: 'Backspace' }, now);
        } else if (action.type === 'return') {
          focusManager.handleKeyDown(currentFocused, { key: 'Enter' }, now);
        } else if (action.type === 'dismiss') {
          focusManager.blur(currentFocused);
          kbdShifted = false;
          globalVirtualKeyboardController.notifyHide(width, height);
        } else if (action.type === 'shift') {
          kbdShifted = !kbdShifted;
        } else if (action.type === 'toggleMode') {
          kbdMode = kbdMode === 'letters' ? 'numbers' : 'letters';
        }
        return buildScene();
      }
      return buildScene();
    }

    // Coasting-tap arrest parity: tapping inside a coasting list arrests deceleration
    // and suppresses row activation for that gesture.
    if (hitHasId('c1-flatlist')) {
      if (scrollController.isCoasting() || isArrestedTapFresh()) {
        if (scrollController.isCoasting()) {
          const st = scrollController.arrest();
          scrollY = st.offset;
        }
        arrestedCoastingTap = false;
        return null;
      }
    } else {
      arrestedCoastingTap = false;
    }

    if (hitHasId('c1-search-input')) {
      backgroundTapCount += 1;
      const inputNode = findNodeByTestID(lastLayoutTree, 'c1-search-input');
      if (inputNode && isFocusableNode(inputNode)) {
        const key = findNodeKeyInTree(lastLayoutTree, inputNode) ?? undefined;
        focusManager.focus(inputNode, key, Date.now(), currentFocused);
        globalVirtualKeyboardController.notifyShow(width, height, () => {
          const focused = lastLayoutTree
            ? findNodeByFocusKey(lastLayoutTree, focusManager.focusedNodeKey)
            : null;
          focusManager.blur(focused);
          kbdShifted = false;
          globalVirtualKeyboardController.notifyHide(width, height);
          buildScene();
        });
      }
      return buildScene();
    }

    if (focusManager.focusedNodeKey !== null) {
      focusManager.blur(currentFocused);
      kbdShifted = false;
      globalVirtualKeyboardController.notifyHide(width, height);
    }

    if (hitHasId('c1-open-modal-btn')) {
      modalOpen = true;
      return buildScene();
    }
    if (hitHasId('c1-open-alert-btn')) {
      alertOpen = true;
      return buildScene();
    }
    if (hitHasId('c1-nav-push-btn')) {
      const nextRoute = C1_NAV_ROUTES[nav.depth + 1];
      if (nextRoute) nav.push(nextRoute);
      return buildScene();
    }
    if (hitHasId('c1-nav-pop-btn') || hitHasId('c1-nav-back-btn')) {
      nav.pop();
      return buildScene();
    }
    if (hitHasId('tab-item-explore')) {
      tabCtrl.selectTab('explore');
      return buildScene();
    }
    if (hitHasId('tab-item-gestures')) {
      tabCtrl.selectTab('gestures');
      return buildScene();
    }
    if (hitHasId('tab-item-profile')) {
      tabCtrl.selectTab('profile');
      return buildScene();
    }
    if (hitHasId('c1-gesture-pad')) {
      return buildScene();
    }

    const rowHit =
      hitAncestors.find(
        (n) => typeof n.testID === 'string' && n.testID.startsWith('c1-row-')
      ) ??
      (hitHasId('c1-flatlist')
        ? collectHitPath(lastLayoutTree, x, y).find(
            (n) => typeof n.testID === 'string' && n.testID.startsWith('c1-row-')
          )
        : undefined);
    if (rowHit) {
      lastActivatedRowId = rowHit.testID;
      rowActivationCount += 1;
    }

    backgroundTapCount += 1;
    return buildScene();
  }

  return {
    width,
    height,
    render(): BrowserRenderResult {
      return buildScene();
    },
    handleTap,
    handleInput(evt: BrowserKeyboardEvent): BrowserRenderResult | null {
      if (!lastLayoutTree) return null;
      const focusedNode = findNodeByFocusKey(lastLayoutTree, focusManager.focusedNodeKey);
      const now = Date.now();
      if (evt.type === 'key') {
        focusManager.handleKeyDown(focusedNode, evt, now);
      } else if (evt.type === 'compositionupdate') {
        focusManager.handleCompositionUpdate(focusedNode, evt.value, now);
      } else if (evt.type === 'compositionend') {
        focusManager.handleCompositionEnd(focusedNode, evt.value, now);
      } else if (evt.type === 'blur') {
        focusManager.blur(focusedNode);
      }
      return buildScene();
    },
    handlePointerDown(x: number, y: number, timestampMs = Date.now()): BrowserRenderResult | null {
      if (!lastLayoutTree) return null;
      pointerDownOnList = !modalOpen && !alertOpen && isNodeOrAncestor(lastLayoutTree, x, y, 'c1-flatlist');
      activePointerHitTestID =
        !modalOpen && !alertOpen && isNodeOrAncestor(lastLayoutTree, x, y, 'c1-gesture-pad')
          ? 'c1-gesture-pad'
          : null;
      if (pointerDownOnList) {
        if (scrollController.isCoasting()) {
          const st = scrollController.arrest(y, timestampMs);
          scrollY = st.offset;
          arrestedCoastingTap = true;
          arrestedCoastingTapTs = timestampMs;
        } else {
          arrestedCoastingTap = false;
          scrollController.handleTouchStart(y, timestampMs);
        }
      } else {
        arrestedCoastingTap = false;
      }
      if (activePointerHitTestID) {
        gestureRecognizer.pointerDown(x, y, timestampMs);
      }
      return null;
    },
    handlePointerMove(x: number, y: number, timestampMs = Date.now()): BrowserRenderResult | null {
      if (pointerDownOnList) {
        arrestedCoastingTap = false;
        const st = scrollController.handleTouchMove(y, timestampMs);
        scrollY = st.offset;
        return buildScene();
      }
      if (activePointerHitTestID) {
        gestureRecognizer.pointerMove(x, y, timestampMs);
        return buildScene();
      }
      return null;
    },
    handlePointerUp(x: number, y: number, timestampMs = Date.now()): BrowserRenderResult | null {
      let changed = false;
      if (pointerDownOnList) {
        if (arrestedCoastingTap) {
          const st = scrollController.arrest();
          scrollY = st.offset;
        } else {
          const st = scrollController.handleTouchEnd(timestampMs);
          scrollY = st.offset;
        }
        pointerDownOnList = false;
        changed = true;
      }
      if (activePointerHitTestID) {
        gestureRecognizer.pointerUp(x, y, timestampMs);
        activePointerHitTestID = null;
        changed = true;
      }
      return changed ? buildScene() : null;
    },
    handlePointerCancel(timestampMs = Date.now()): BrowserRenderResult | null {
      pointerDownOnList = false;
      arrestedCoastingTap = false;
      if (activePointerHitTestID) {
        gestureRecognizer.pointerCancel(timestampMs);
        activePointerHitTestID = null;
        return buildScene();
      }
      return null;
    },
    tickGestures(timestampMs = Date.now()): BrowserRenderResult | null {
      if (!activePointerHitTestID) return null;
      const before = longPressCount;
      gestureRecognizer.tick(timestampMs);
      return longPressCount !== before ? buildScene() : null;
    },
    scrollBy(deltaY: number): BrowserRenderResult {
      const st = scrollController.handleWheel(deltaY);
      scrollY = st.offset;
      return buildScene();
    },
    stepScroll(dtMs = 16.6667): BrowserRenderResult | null {
      const before = scrollController.getState();
      if (before.settled || before.dragging) {
        if (!pointerDownOnList && !before.dragging) {
          arrestedCoastingTap = false;
        }
        return null;
      }
      const after = scrollController.step(dtMs);
      scrollY = after.offset;
      return buildScene();
    },
    isScrolling(): boolean {
      return scrollController.isCoasting();
    },
    getScrollState(): ScrollMomentumState {
      return scrollController.getState();
    },
    getInteractiveRects,
    setDevice(nextDevice: DevicePresetId | DevicePreset): BrowserRenderResult {
      activePreset = toDevicePreset(nextDevice);
      width = activePreset.width;
      height = activePreset.height;
      statusBarHeight = activePreset.statusBarHeight;
      return buildScene();
    },
    getDevice(): DevicePreset {
      return activePreset;
    },
    getTheme(): ThemeEnvironment {
      return { ...theme };
    },
    setTheme(next: Partial<ThemeEnvironment>): BrowserRenderResult {
      theme = normalizeThemeEnvironment({
        colorScheme: next.colorScheme ?? theme.colorScheme,
        dynamicTypeScale: next.dynamicTypeScale ?? theme.dynamicTypeScale,
      });
      return buildScene();
    },
    getState() {
      return {
        runtime: 'c1-showcase-browser',
        device: activePreset.id,
        safeArea: activePreset.safeArea,
        activeTab: tabCtrl.activeTab.id,
        navDepth: nav.depth,
        searchText,
        scrollY: Math.round(scrollY),
        modalOpen,
        alertOpen,
        lastActivatedRowId,
        rowActivationCount,
        longPressCount,
        lastSwipeDirection,
        theme: { ...theme },
      };
    },
  };
}

// ============================================================================
// C3 Bridges & Mock Control Panel Studio Runtime (`?app=c3-demo` / `?target=c3-demo`)
// ============================================================================

const C3_ASYNC_STORAGE_KEY = 'c3:persisted-note';
const C3_SECURE_STORE_KEY = 'c3_persisted_token';

function c3LatLonToTileXY(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const n = Math.pow(2, zoom);
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

function resolveC3LocationLabel(lat: number, lon: number): string {
  for (const preset of GPS_PRESETS) {
    if (
      Math.abs(preset.latitude - lat) < 0.01 &&
      Math.abs(preset.longitude - lon) < 0.01
    ) {
      return preset.label;
    }
  }
  return 'Custom';
}

async function rasterizeImageUriToPngBase64(
  uri: string,
  targetW = 240,
  targetH = 180
): Promise<string | null> {
  if (!uri) return null;
  if (uri.startsWith('data:image/png;base64,') || uri.startsWith('data:image/jpeg;base64,')) {
    return uri;
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return null;
  }
  return await new Promise<string | null>((resolve) => {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0, targetW, targetH);
          resolve(canvas.toDataURL('image/png'));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = uri;
    } catch {
      resolve(null);
    }
  });
}

function drawOfflineFallbackVectorMap(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  lat: number,
  lon: number,
  dark: boolean
): void {
  const seed = Math.abs(Math.round(lat * 1000) * 31 + Math.round(lon * 1000) * 17);
  ctx.fillStyle = dark ? '#182230' : '#EBF2F7';
  ctx.fillRect(0, 0, w, h);

  // Water body band
  ctx.fillStyle = dark ? '#1D3557' : '#BDE0FE';
  ctx.beginPath();
  ctx.moveTo(0, h * (0.62 + ((seed % 7) * 0.02)));
  ctx.bezierCurveTo(w * 0.3, h * 0.45, w * 0.65, h * 0.85, w, h * 0.58);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  // Park blocks
  ctx.fillStyle = dark ? '#1E3A2F' : '#CDEAC0';
  ctx.fillRect(36 + (seed % 40), 28, 128, 72);
  ctx.fillRect(w - 190 - (seed % 30), 42, 134, 80);

  // Subtle Web Mercator street grid
  ctx.strokeStyle = dark ? 'rgba(148,163,184,0.22)' : 'rgba(100,116,139,0.22)';
  ctx.lineWidth = 2;
  for (let gx = 48; gx < w; gx += 64) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, h);
    ctx.stroke();
  }
  for (let gy = 40; gy < h; gy += 56) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  }

  // Arterial highway
  ctx.strokeStyle = dark ? '#F59E0B' : '#FBBF24';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.36);
  ctx.quadraticCurveTo(w * 0.5, h * 0.54, w, h * 0.28);
  ctx.stroke();
}

async function renderC3MapCanvasPng(params: {
  latitude: number;
  longitude: number;
  label: string;
  offlineMode: boolean;
  dark: boolean;
  tileProxyBaseUrl: string;
}): Promise<{
  dataUrl: string;
  renderMode: 'live-tiles' | 'offline-fallback';
  tilesLoaded: number;
  tileSources: string[];
  attribution: string;
}> {
  const w = 704;
  const h = 324;
  const zoom = 12;

  if (typeof document === 'undefined') {
    return {
      dataUrl: '',
      renderMode: 'offline-fallback',
      tilesLoaded: 0,
      tileSources: [],
      attribution: 'Offline Map Fallback',
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      dataUrl: '',
      renderMode: 'offline-fallback',
      tilesLoaded: 0,
      tileSources: [],
      attribution: 'Offline Map Fallback',
    };
  }

  const centerTile = c3LatLonToTileXY(params.latitude, params.longitude, zoom);
  const centerTx = Math.floor(centerTile.x);
  const centerTy = Math.floor(centerTile.y);
  const maxCoord = Math.pow(2, zoom);

  let tilesLoaded = 0;
  let onlineTilesLoaded = 0;
  const tileSources: string[] = [];

  // Always draw offline vector base first so there are never blank gaps
  drawOfflineFallbackVectorMap(ctx, w, h, params.latitude, params.longitude, params.dark);

  const offsets: Array<[number, number]> = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      offsets.push([dx, dy]);
    }
  }

  const tilePromises = offsets.map(async ([dx, dy]) => {
    const tx = ((centerTx + dx) % maxCoord + maxCoord) % maxCoord;
    const ty = centerTy + dy;
    if (ty < 0 || ty >= maxCoord) return null;

    const query = params.offlineMode ? '?style=standard&offline=1' : '?style=standard';
    const url = `${params.tileProxyBaseUrl.replace(/\/+$/, '')}/${zoom}/${tx}/${ty}.png${query}`;
    try {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const sourceHeader = resp.headers.get('X-OpenPeach-Tile-Source') || 'network';
      const blob = await resp.blob();
      if (blob.size < 64) return null;
      const bitmap = await createImageBitmap(blob);
      const drawX = Math.round(w / 2 + (centerTx + dx - centerTile.x) * 256);
      const drawY = Math.round(h / 2 + (centerTy + dy - centerTile.y) * 256);
      return { bitmap, drawX, drawY, sourceHeader };
    } catch {
      return null;
    }
  });

  const resolvedTiles = await Promise.all(tilePromises);
  for (const tile of resolvedTiles) {
    if (!tile) continue;
    try {
      ctx.drawImage(tile.bitmap, tile.drawX, tile.drawY, 256, 256);
      tile.bitmap.close?.();
      tilesLoaded += 1;
      tileSources.push(tile.sourceHeader);
      if (!params.offlineMode && tile.sourceHeader !== 'synthesized') {
        onlineTilesLoaded += 1;
      }
    } catch {
      // ignore draw error
    }
  }

  const renderMode: 'live-tiles' | 'offline-fallback' =
    !params.offlineMode && onlineTilesLoaded > 0 ? 'live-tiles' : 'offline-fallback';
  const attribution =
    renderMode === 'live-tiles' ? '© OpenStreetMap' : 'Offline Map Fallback';

  // Center location halo + pin
  const cx = w / 2;
  const cy = h / 2;
  ctx.fillStyle = 'rgba(0, 122, 255, 0.22)';
  ctx.beginPath();
  ctx.arc(cx, cy, 26, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(cx, cy, 12, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#007AFF';
  ctx.beginPath();
  ctx.arc(cx, cy, 8, 0, Math.PI * 2);
  ctx.fill();

  // Top-left live/offline badge pill
  const topLabel = `${params.label} · z${zoom} · ${renderMode === 'live-tiles' ? 'Live Tiles' : 'Offline Fallback'}`;
  ctx.font = '600 18px -apple-system, BlinkMacSystemFont, sans-serif';
  const topMetrics = ctx.measureText(topLabel);
  const topPillW = Math.ceil(topMetrics.width) + 46;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
  ctx.beginPath();
  ctx.roundRect(14, 14, topPillW, 34, 17);
  ctx.fill();
  ctx.fillStyle = renderMode === 'live-tiles' ? '#4ADE80' : '#FBBF24';
  ctx.beginPath();
  ctx.arc(30, 31, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText(topLabel, 44, 37);

  // Bottom-right attribution pill
  ctx.font = '600 16px -apple-system, BlinkMacSystemFont, sans-serif';
  const attrMetrics = ctx.measureText(attribution);
  const attrW = Math.ceil(attrMetrics.width) + 26;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.76)';
  ctx.beginPath();
  ctx.roundRect(w - attrW - 12, h - 38, attrW, 26, 8);
  ctx.fill();
  ctx.fillStyle = '#E2E8F0';
  ctx.fillText(attribution, w - attrW + 1, h - 19);

  return {
    dataUrl: canvas.toDataURL('image/png'),
    renderMode,
    tilesLoaded,
    tileSources,
    attribution,
  };
}

export async function createBrowserC3DemoRuntime(options?: {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  colorScheme?: ColorScheme;
  dynamicTypeScale?: number;
  tileProxyBaseUrl?: string;
  onRender?: (result: BrowserRenderResult) => void;
}) {
  leaveFrameworkPage();
  await ensureBrowserSkiaTextMeasurer();
  let activePreset = toDevicePreset(options?.device);
  let width = options?.width ?? activePreset.width;
  let height = options?.height ?? activePreset.height;
  let theme: ThemeEnvironment = normalizeThemeEnvironment({
    colorScheme: options?.colorScheme,
    dynamicTypeScale: options?.dynamicTypeScale,
  });
  let statusBarHeight = activePreset.statusBarHeight;
  const tileProxyBaseUrl = options?.tileProxyBaseUrl ?? '/api/map-tiles';
  const onRender = options?.onRender;

  let frameNumber = 0;
  let lastLayoutTree: any = null;
  let disposed = false;

  // Storage state
  let asyncStorageValue: string | null = null;
  let secureStoreValue: string | null = null;
  let storageRestoredOnBoot = false;
  let storageStatusText = 'Ready';

  // Location & MapView state
  let locationPermission: 'granted' | 'denied' | 'undetermined' = 'granted';
  let locationError: string | null = null;
  let coords = { latitude: 37.5665, longitude: 126.978 }; // Default Seoul
  let locationLabel = 'Seoul';
  let offlineMapMode = false;
  let mapImageBase64 = '';
  let mapRenderMode: 'live-tiles' | 'offline-fallback' = 'live-tiles';
  let mapTilesLoaded = 0;
  let mapAttribution = '© OpenStreetMap';
  let mapRequestSerial = 0;
  let pickRequestSerial = 0;
  let storageDemoQueue: Promise<void> = Promise.resolve();

  // Image Picker state
  let pickedImageUri: string | null = null;
  let pickedImageBase64: string | null = null;
  let pickedImageLabel = 'No photo selected';
  let pickedImageCount = 0;
  let lastSeenBusImageUri: string | null = null;

  // Deep Link state
  let lastDeepLink: string | null = null;
  let deepLinkHistory: string[] = [];

  function emitFrame(): BrowserRenderResult {
    const res = render();
    if (!disposed && onRender) {
      onRender(res);
    }
    return res;
  }

  async function refreshMapView(): Promise<void> {
    if (disposed || locationPermission === 'denied') return;
    const serial = ++mapRequestSerial;
    const mapRes = await renderC3MapCanvasPng({
      latitude: coords.latitude,
      longitude: coords.longitude,
      label: locationLabel,
      offlineMode: offlineMapMode,
      dark: theme.colorScheme === 'dark',
      tileProxyBaseUrl,
    });
    if (disposed || serial !== mapRequestSerial) return;
    mapImageBase64 = mapRes.dataUrl;
    mapRenderMode = mapRes.renderMode;
    mapTilesLoaded = mapRes.tilesLoaded;
    mapAttribution = mapRes.attribution;
    emitFrame();
  }

  async function applyPickedAsset(asset: ImagePickerAsset): Promise<void> {
    pickedImageUri = asset.uri;
    pickedImageLabel = `${asset.fileName ?? 'photo.png'} (${asset.width}×${asset.height})`;
    pickedImageCount += 1;
    const serial = ++pickRequestSerial;
    const png = await rasterizeImageUriToPngBase64(asset.uri, 240, 180);
    if (disposed || serial !== pickRequestSerial) return;
    pickedImageBase64 = png;
    emitFrame();
  }

  async function pickPhotoViaBridge(): Promise<void> {
    try {
      const perm = await ExpoImagePicker.getMediaLibraryPermissionsAsync();
      if (perm.status === 'undetermined') {
        await ExpoImagePicker.requestMediaLibraryPermissionsAsync();
      }
      const res = await ExpoImagePicker.launchImageLibraryAsync();
      if (!res.canceled && res.assets.length > 0) {
        await applyPickedAsset(res.assets[0]!);
      }
    } catch {
      // Permission denied or canceled — never crash
      emitFrame();
    }
  }

  function enqueueStorageDemo(op: () => Promise<void>): Promise<void> {
    const run = storageDemoQueue.then(op);
    storageDemoQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function saveDemoStorage(): Promise<void> {
    return enqueueStorageDemo(async () => {
      const noteVal = 'openpeach-c3-note-v1';
      const tokenVal = 'sec-token-4242';
      await AsyncStorage.setItem(C3_ASYNC_STORAGE_KEY, noteVal);
      await SecureStore.setItemAsync(C3_SECURE_STORE_KEY, tokenVal);
      asyncStorageValue = await AsyncStorage.getItem(C3_ASYNC_STORAGE_KEY);
      secureStoreValue = await SecureStore.getItemAsync(C3_SECURE_STORE_KEY);
      storageStatusText = 'Saved';
      emitFrame();
    });
  }

  function clearDemoStorage(): Promise<void> {
    return enqueueStorageDemo(async () => {
      await AsyncStorage.removeItem(C3_ASYNC_STORAGE_KEY);
      await SecureStore.deleteItemAsync(C3_SECURE_STORE_KEY);
      asyncStorageValue = null;
      secureStoreValue = null;
      storageRestoredOnBoot = false;
      storageStatusText = 'Cleared';
      emitFrame();
    });
  }

  async function syncLocationPermissionFromBus(
    nextPerm: 'granted' | 'denied' | 'undetermined'
  ): Promise<void> {
    locationPermission = nextPerm;
    if (nextPerm === 'denied') {
      let deniedMessage: string | null = null;
      try {
        await ExpoLocation.getCurrentPositionAsync();
      } catch (err) {
        deniedMessage = err instanceof Error ? err.message : 'Location permission denied';
      }
      if (disposed || locationPermission !== 'denied') return;
      if (deniedMessage !== null) locationError = deniedMessage;
      emitFrame();
    } else {
      locationError = null;
      const busLoc = mockBridgeBus.getLocationOverride();
      if (busLoc) {
        coords = { latitude: busLoc.latitude, longitude: busLoc.longitude };
        locationLabel = resolveC3LocationLabel(coords.latitude, coords.longitude);
      }
      emitFrame();
      void refreshMapView();
    }
  }

  // 1. Restore persisted AsyncStorage + SecureStore on boot
  try {
    const [restoredNote, restoredToken] = await Promise.all([
      AsyncStorage.getItem(C3_ASYNC_STORAGE_KEY),
      SecureStore.getItemAsync(C3_SECURE_STORE_KEY),
    ]);
    asyncStorageValue = restoredNote;
    secureStoreValue = restoredToken;
    if (restoredNote || restoredToken) {
      storageRestoredOnBoot = true;
      storageStatusText = 'Restored';
    }
  } catch {
    // non-fatal
  }

  // 2. Initialize location permission & watchPositionAsync
  const initialPerm = await ExpoLocation.getForegroundPermissionsAsync();
  if (initialPerm.status === 'undetermined') {
    const reqPerm = await ExpoLocation.requestForegroundPermissionsAsync();
    locationPermission = reqPerm.status;
  } else {
    locationPermission = initialPerm.status;
  }

  let locWatchSub: { remove: () => void } | null = null;
  if (locationPermission !== 'denied') {
    if (!mockBridgeBus.getLocationOverride()) {
      mockBridgeBus.setLocation({
        latitude: coords.latitude,
        longitude: coords.longitude,
      });
    } else {
      const ov = mockBridgeBus.getLocationOverride()!;
      coords = { latitude: ov.latitude, longitude: ov.longitude };
      locationLabel = resolveC3LocationLabel(coords.latitude, coords.longitude);
    }
    try {
      locWatchSub = await ExpoLocation.watchPositionAsync({}, (loc) => {
        if (disposed) return;
        if (mockBridgeBus.getPermission('location') === 'denied') return;
        coords = {
          latitude: loc.coords.latitude,
          longitude: loc.coords.longitude,
        };
        locationLabel = resolveC3LocationLabel(coords.latitude, coords.longitude);
        locationError = null;
        emitFrame();
        void refreshMapView();
      });
    } catch (err) {
      locationError = err instanceof Error ? err.message : 'Location permission denied';
    }
  } else {
    locationError = 'Location permission denied';
  }

  // 3. Subscribe to Linking deep-link events
  const linkSub = Linking.addEventListener('url', (event) => {
    if (disposed) return;
    lastDeepLink = event.url;
    deepLinkHistory = [...deepLinkHistory, event.url];
    emitFrame();
  });

  // 4. Subscribe to MockBridgeBus state changes (permissions, location, mock photo selection)
  const onBusState = (busState: MockBridgeState) => {
    if (disposed) return;
    if (busState.permissions.location !== locationPermission) {
      void syncLocationPermissionFromBus(busState.permissions.location);
    }
    if (
      busState.location &&
      busState.permissions.location !== 'denied' &&
      (Math.abs(busState.location.latitude - coords.latitude) > 1e-6 ||
        Math.abs(busState.location.longitude - coords.longitude) > 1e-6)
    ) {
      coords = {
        latitude: busState.location.latitude,
        longitude: busState.location.longitude,
      };
      locationLabel = resolveC3LocationLabel(coords.latitude, coords.longitude);
      emitFrame();
      void refreshMapView();
    }
    const firstImg = busState.imagePickerAssets?.[0];
    if (firstImg && firstImg.uri !== lastSeenBusImageUri) {
      lastSeenBusImageUri = firstImg.uri;
      void pickPhotoViaBridge();
    }
  };
  const unsubBus = mockBridgeBus.subscribe(onBusState);
  onBusState(mockBridgeBus.getState());

  function buildScene(): SceneNodeInput {
    const tokens = getThemeTokens(theme.colorScheme);
    const dark = theme.colorScheme === 'dark';
    const cardBg = dark ? '#1C1C1E' : '#FFFFFF';
    const cardBorder = dark ? '#2C2C2E' : '#E5E7EB';
    const subCardBg = dark ? '#2C2C2E' : '#F3F4F6';
    const primaryText = dark ? '#F8FAFC' : '#0F172A';
    const mutedText = dark ? '#94A3B8' : '#475569';
    const accentBlue = '#007AFF';
    const permGranted = locationPermission !== 'denied';

    const mapWidth = Math.max(240, width - 48);
    const mapInnerNode: SceneNodeInput = permGranted
      ? {
          type: 'View',
          testID: 'c3-mapview',
          accessibilityLabel: `MapView centered at ${locationLabel} ${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)}`,
          style: {
            width: mapWidth,
            height: 162,
            borderRadius: 10,
            overflow: 'hidden',
            backgroundColor: dark ? '#182230' : '#EBF2F7',
            borderWidth: 1,
            borderColor: cardBorder,
          },
          imageBase64: mapImageBase64 || undefined,
          children: [],
        }
      : {
          type: 'View',
          testID: 'c3-permission-denied-banner',
          accessibilityLabel: 'Location Permission Denied Fallback',
          style: {
            width: mapWidth,
            height: 162,
            borderRadius: 10,
            padding: 14,
            gap: 8,
            justifyContent: 'center',
            alignItems: 'center',
            backgroundColor: dark ? '#3B1219' : '#FEF2F2',
            borderWidth: 1,
            borderColor: dark ? '#991B1B' : '#FCA5A5',
          },
          children: [
            {
              type: 'View',
              style: {
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 999,
                backgroundColor: '#EF4444',
              },
              children: [
                {
                  type: 'Text',
                  text: 'LOCATION PERMISSION DENIED',
                  style: { fontSize: 11, fontWeight: '700', color: '#FFFFFF' },
                },
              ],
            },
            {
              type: 'Text',
              text: locationError || 'Location permission denied',
              style: {
                fontSize: 14,
                fontWeight: '700',
                color: dark ? '#FECACA' : '#991B1B',
                textAlign: 'center',
              },
            },
            {
              type: 'Text',
              text: 'Grant Location in Mock Control Panel to resume GPS & MapView tiles.',
              style: {
                fontSize: 12,
                color: dark ? '#FCA5A5' : '#B91C1C',
                textAlign: 'center',
              },
            },
          ],
        };

    const root: SceneNodeInput = {
      type: 'View',
      testID: 'c3-demo-root',
      style: {
        width,
        height,
        backgroundColor: tokens.systemBackground,
        flexDirection: 'column',
      },
      children: [
        buildDeviceStatusBar({
          device: activePreset,
          width,
          height,
          style: getStatusBarStyleForColorScheme(theme.colorScheme),
          time: '9:41',
        }),
        {
          type: 'View',
          testID: 'c3-content',
          style: {
            flex: 1,
            paddingHorizontal: 14,
            paddingTop: 6,
            paddingBottom: 8,
            gap: 10,
          },
          children: [
            // Header
            {
              type: 'View',
              style: {
                height: 36,
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
              },
              children: [
                {
                  type: 'Text',
                  testID: 'c3-title',
                  text: 'C3 Bridges Studio',
                  style: { fontSize: 20, fontWeight: '700', color: primaryText },
                },
                {
                  type: 'View',
                  testID: 'c3-toggle-offline-map',
                  accessibilityRole: 'button',
                  accessibilityLabel: offlineMapMode ? 'Switch to Live Map' : 'Switch to Offline Map',
                  style: {
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 999,
                    backgroundColor: offlineMapMode ? '#F59E0B' : subCardBg,
                    borderWidth: 1,
                    borderColor: offlineMapMode ? '#D97706' : cardBorder,
                  },
                  children: [
                    {
                      type: 'Text',
                      text: offlineMapMode ? 'Offline Map: ON' : 'Live Tile Map',
                      style: {
                        fontSize: 11,
                        fontWeight: '600',
                        color: offlineMapMode ? '#FFFFFF' : primaryText,
                      },
                    },
                  ],
                },
              ],
            },

            // Card 1: Location + Live Tile MapView
            {
              type: 'View',
              testID: 'c3-location-card',
              style: {
                backgroundColor: cardBg,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: cardBorder,
                padding: 10,
                gap: 6,
              },
              children: [
                {
                  type: 'View',
                  style: {
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  },
                  children: [
                    {
                      type: 'Text',
                      text: 'Location & MapView',
                      style: { fontSize: 13, fontWeight: '700', color: primaryText },
                    },
                    {
                      type: 'View',
                      testID: 'c3-location-status-badge',
                      style: {
                        width: 80,
                        height: 22,
                        borderRadius: 999,
                        justifyContent: 'center',
                        alignItems: 'center',
                        backgroundColor: permGranted ? '#16A34A' : '#DC2626',
                      },
                      children: [
                        {
                          type: 'Text',
                          text: permGranted ? 'GRANTED' : 'DENIED',
                          style: {
                            width: 72,
                            fontSize: 10,
                            fontWeight: '700',
                            color: '#FFFFFF',
                            textAlign: 'center',
                          },
                        },
                      ],
                    },
                  ],
                },
                {
                  type: 'Text',
                  testID: 'c3-location-coords',
                  text: permGranted
                    ? `${locationLabel} · ${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)} (${mapRenderMode === 'live-tiles' ? 'Live Tiles' : 'Offline Fallback'})`
                    : 'Permission denied — fallback UI active',
                  style: { fontSize: 12, fontWeight: '500', color: mutedText },
                },
                mapInnerNode,
              ],
            },

            // Card 2: AsyncStorage & SecureStore
            {
              type: 'View',
              testID: 'c3-storage-card',
              style: {
                backgroundColor: cardBg,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: cardBorder,
                padding: 10,
                gap: 6,
              },
              children: [
                {
                  type: 'View',
                  style: {
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  },
                  children: [
                    {
                      type: 'Text',
                      text: `Storage (${storageStatusText})`,
                      style: { fontSize: 13, fontWeight: '700', color: primaryText },
                    },
                    {
                      type: 'View',
                      style: { flexDirection: 'row', gap: 6 },
                      children: [
                        {
                          type: 'View',
                          testID: 'c3-save-storage-btn',
                          accessibilityRole: 'button',
                          accessibilityLabel: 'Save Storage',
                          style: {
                            paddingHorizontal: 10,
                            paddingVertical: 4,
                            borderRadius: 8,
                            backgroundColor: accentBlue,
                          },
                          children: [
                            {
                              type: 'Text',
                              text: 'Save',
                              style: { fontSize: 11, fontWeight: '600', color: '#FFFFFF' },
                            },
                          ],
                        },
                        {
                          type: 'View',
                          testID: 'c3-clear-storage-btn',
                          accessibilityRole: 'button',
                          accessibilityLabel: 'Clear Storage',
                          style: {
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 8,
                            backgroundColor: subCardBg,
                          },
                          children: [
                            {
                              type: 'Text',
                              text: 'Clear',
                              style: { fontSize: 11, fontWeight: '600', color: mutedText },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
                {
                  type: 'View',
                  testID: 'c3-async-storage-row',
                  style: {
                    paddingHorizontal: 8,
                    paddingVertical: 5,
                    borderRadius: 8,
                    backgroundColor: subCardBg,
                  },
                  children: [
                    {
                      type: 'Text',
                      text: `AsyncStorage: ${asyncStorageValue ?? '(empty)'}`,
                      style: { fontSize: 12, fontWeight: '500', color: primaryText },
                    },
                  ],
                },
                {
                  type: 'View',
                  testID: 'c3-secure-store-row',
                  style: {
                    paddingHorizontal: 8,
                    paddingVertical: 5,
                    borderRadius: 8,
                    backgroundColor: subCardBg,
                  },
                  children: [
                    {
                      type: 'Text',
                      text: `SecureStore: ${secureStoreValue ?? '(empty)'}`,
                      style: { fontSize: 12, fontWeight: '500', color: primaryText },
                    },
                  ],
                },
              ],
            },

            // Card 3: Image Picker
            {
              type: 'View',
              testID: 'c3-image-card',
              style: {
                backgroundColor: cardBg,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: cardBorder,
                padding: 10,
                gap: 8,
              },
              children: [
                {
                  type: 'View',
                  style: {
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  },
                  children: [
                    {
                      type: 'Text',
                      text: 'Image Picker',
                      style: { fontSize: 13, fontWeight: '700', color: primaryText },
                    },
                    {
                      type: 'View',
                      testID: 'c3-pick-photo-btn',
                      accessibilityRole: 'button',
                      accessibilityLabel: 'Pick Photo',
                      style: {
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 8,
                        backgroundColor: accentBlue,
                      },
                      children: [
                        {
                          type: 'Text',
                          text: 'Pick Photo',
                          style: { fontSize: 11, fontWeight: '600', color: '#FFFFFF' },
                        },
                      ],
                    },
                  ],
                },
                {
                  type: 'View',
                  style: { flexDirection: 'row', gap: 10, alignItems: 'center' },
                  children: [
                    {
                      type: 'View',
                      testID: 'c3-picked-image',
                      accessibilityLabel: pickedImageLabel,
                      style: {
                        width: 112,
                        height: 76,
                        borderRadius: 8,
                        overflow: 'hidden',
                        backgroundColor: subCardBg,
                        borderWidth: 1,
                        borderColor: cardBorder,
                        justifyContent: 'center',
                        alignItems: 'center',
                      },
                      imageBase64: pickedImageBase64 || undefined,
                      children: pickedImageBase64
                        ? []
                        : [
                            {
                              type: 'Text',
                              text: 'No Image',
                              style: { fontSize: 11, color: mutedText },
                            },
                          ],
                    },
                    {
                      type: 'View',
                      style: { flex: 1, gap: 4 },
                      children: [
                        {
                          type: 'Text',
                          testID: 'c3-picked-image-label',
                          text: pickedImageLabel,
                          style: { fontSize: 12, fontWeight: '600', color: primaryText },
                        },
                        {
                          type: 'Text',
                          text: 'Select a sample in Mock Panel or tap Pick Photo.',
                          style: { fontSize: 11, color: mutedText },
                        },
                      ],
                    },
                  ],
                },
              ],
            },

            // Card 4: Deep Link (Linking)
            {
              type: 'View',
              testID: 'c3-deeplink-card',
              style: {
                backgroundColor: cardBg,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: cardBorder,
                padding: 10,
                gap: 6,
              },
              children: [
                {
                  type: 'View',
                  style: {
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  },
                  children: [
                    {
                      type: 'Text',
                      text: 'Deep Link (Linking)',
                      style: { fontSize: 13, fontWeight: '700', color: primaryText },
                    },
                    {
                      type: 'Text',
                      testID: 'c3-deeplink-count',
                      text: `${deepLinkHistory.length} received`,
                      style: { fontSize: 11, fontWeight: '600', color: accentBlue },
                    },
                  ],
                },
                {
                  type: 'View',
                  testID: 'c3-deeplink-value',
                  style: {
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    backgroundColor: subCardBg,
                  },
                  children: [
                    {
                      type: 'Text',
                      text: lastDeepLink ?? 'Waiting for deep link (e.g. myapp://profile/42)',
                      style: {
                        fontSize: 12,
                        fontWeight: lastDeepLink ? '700' : '400',
                        color: lastDeepLink ? accentBlue : mutedText,
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
        ...buildDeviceChromeOverlay({
          device: activePreset,
          width,
          height,
          style: getStatusBarStyleForColorScheme(theme.colorScheme),
        }),
      ],
    };

    return root;
  }

  function render(): BrowserRenderResult {
    frameNumber += 1;
    const raw = buildScene();
    const layout = computeLayout(raw, { x: 0, y: 0, width, height });
    lastLayoutTree = layout;
    const accessibilityTree = buildAccessibilityTree(layout);
    const sceneHash = hashString(
      JSON.stringify({
        locationPermission,
        coords,
        locationLabel,
        offlineMapMode,
        mapRenderMode,
        mapTilesLoaded,
        mapHash: mapImageBase64 ? hashString(mapImageBase64.slice(0, 512) + mapImageBase64.length) : '',
        asyncStorageValue,
        secureStoreValue,
        pickedImageLabel,
        pickedImageHash: pickedImageBase64 ? hashString(pickedImageBase64.slice(0, 512) + pickedImageBase64.length) : '',
        lastDeepLink,
        deepLinkCount: deepLinkHistory.length,
        theme,
      })
    );

    return {
      target: 'c3-demo',
      screen: 'c3-bridges-studio',
      scene: layout,
      accessibilityTree,
      frameNumber,
      sceneHash,
      state: {
        locationPermission,
        locationError,
        coords: { ...coords },
        locationLabel,
        offlineMapMode,
        mapRenderMode,
        mapTilesLoaded,
        mapAttribution,
        mapImagePresent: mapImageBase64.length > 100,
        mapImageHash: mapImageBase64 ? hashString(mapImageBase64) : '',
        asyncStorageValue,
        secureStoreValue,
        storageRestoredOnBoot,
        storageStatusText,
        pickedImageUri,
        pickedImageLabel,
        pickedImagePresent: Boolean(pickedImageBase64 && pickedImageBase64.length > 100),
        pickedImageHash: pickedImageBase64 ? hashString(pickedImageBase64) : '',
        pickedImageCount,
        lastDeepLink,
        deepLinkCount: deepLinkHistory.length,
        colorScheme: theme.colorScheme,
        dynamicTypeScale: theme.dynamicTypeScale,
        deviceId: activePreset.id,
      },
    };
  }

  function getInteractiveRects(): Record<string, { x: number; y: number; width: number; height: number }> {
    const rects: Record<string, { x: number; y: number; width: number; height: number }> = {};
    if (!lastLayoutTree) return rects;
    const ids = [
      'c3-toggle-offline-map',
      'c3-save-storage-btn',
      'c3-clear-storage-btn',
      'c3-pick-photo-btn',
      'c3-mapview',
      'c3-permission-denied-banner',
      'c3-picked-image',
      'c3-deeplink-value',
    ];
    for (const id of ids) {
      const node = findNodeByTestID(lastLayoutTree, id);
      const r = node?.presentationRect || node?.modelRect;
      if (r) {
        rects[id] = { x: r.x, y: r.y, width: r.width, height: r.height };
      }
    }
    return rects;
  }

  function handleTap(x: number, y: number): BrowserRenderResult {
    if (!lastLayoutTree) return render();
    const hits = collectHitPath(lastLayoutTree, x, y);
    const hasHit = (id: string) => hits.some((h) => h.testID === id);

    if (hasHit('c3-save-storage-btn')) {
      void saveDemoStorage();
    } else if (hasHit('c3-clear-storage-btn')) {
      void clearDemoStorage();
    } else if (hasHit('c3-pick-photo-btn')) {
      void pickPhotoViaBridge();
    } else if (hasHit('c3-toggle-offline-map')) {
      offlineMapMode = !offlineMapMode;
      void refreshMapView();
    }
    return render();
  }

  function setOfflineMapMode(enabled: boolean): BrowserRenderResult {
    offlineMapMode = enabled;
    void refreshMapView();
    return render();
  }

  function setTheme(next: Partial<ThemeEnvironment>): BrowserRenderResult {
    theme = normalizeThemeEnvironment({
      colorScheme: next.colorScheme ?? theme.colorScheme,
      dynamicTypeScale: next.dynamicTypeScale ?? theme.dynamicTypeScale,
    });
    void refreshMapView();
    return render();
  }

  function setDevice(device: DevicePresetId | DevicePreset): BrowserRenderResult {
    activePreset = toDevicePreset(device);
    width = activePreset.width;
    height = activePreset.height;
    statusBarHeight = activePreset.statusBarHeight;
    return render();
  }

  function dispose(): void {
    disposed = true;
    locWatchSub?.remove();
    linkSub.remove();
    unsubBus();
  }

  // Trigger initial live tile MapView render asynchronously
  if (locationPermission !== 'denied') {
    void refreshMapView();
  }

  return {
    render,
    handleTap,
    setTheme,
    setDevice,
    setOfflineMapMode,
    saveDemoStorage,
    clearDemoStorage,
    pickPhotoViaBridge,
    refreshMapView,
    getInteractiveRects,
    dispose,
  };
}

export function mountMockControlPanel(
  controller: MockPanelController = createMockPanelController(mockBridgeBus)
): MockPanelController {
  if (typeof document === 'undefined') {
    return controller;
  }

  const panelEl = document.getElementById('mock-control-panel');
  const toggleBtn = document.getElementById('btn-toggle-mock-panel');
  const closeBtn = document.getElementById('btn-close-mock-panel');
  const gpsPresetsEl = document.getElementById('mock-gps-presets');
  const gpsLatInput = document.getElementById('mock-gps-lat') as HTMLInputElement | null;
  const gpsLngInput = document.getElementById('mock-gps-lng') as HTMLInputElement | null;
  const gpsApplyBtn = document.getElementById('mock-gps-apply');
  const gpsCurrentEl = document.getElementById('mock-gps-current');
  const gpsErrorEl = document.getElementById('mock-gps-error');
  const permsContainer = document.getElementById('mock-permissions-list');
  const samplesContainer = document.getElementById('mock-image-samples');
  const uploadInput = document.getElementById('mock-image-upload') as HTMLInputElement | null;
  const imagePreviewEl = document.getElementById('mock-image-preview') as HTMLImageElement | null;
  const imageCaptionEl = document.getElementById('mock-image-caption');
  const imageErrorEl = document.getElementById('mock-image-error');
  const deepLinkInput = document.getElementById('mock-deeplink-input') as HTMLInputElement | null;
  const deepLinkTriggerBtn = document.getElementById('mock-deeplink-trigger');
  const deepLinkErrorEl = document.getElementById('mock-deeplink-error');
  const deepLinkLastEl = document.getElementById('mock-deeplink-last');
  const callLogEl = document.getElementById('mock-call-log');
  const callLogCountEl = document.getElementById('mock-call-log-count');
  const callLogClearBtn = document.getElementById('mock-call-log-clear');
  // Wave 2 Expo SDK Mock Panel DOM controls
  const networkPresetsEl = document.getElementById('mock-network-presets');
  const networkStatusEl = document.getElementById('mock-network-status');
  const notifTitleInput = document.getElementById('mock-notif-title') as HTMLInputElement | null;
  const notifBodyInput = document.getElementById('mock-notif-body') as HTMLInputElement | null;
  const notifTriggerBtn = document.getElementById('mock-notif-trigger');
  const notifErrorEl = document.getElementById('mock-notif-error');
  const notifCountEl = document.getElementById('mock-notif-count');
  const clipboardInput = document.getElementById('mock-clipboard-input') as HTMLInputElement | null;
  const clipboardApplyBtn = document.getElementById('mock-clipboard-apply');
  const clipboardCurrentEl = document.getElementById('mock-clipboard-current');
  const cameraSamplesEl = document.getElementById('mock-camera-samples');
  const cameraCurrentEl = document.getElementById('mock-camera-current');
  const sdkEventsEl = document.getElementById('mock-sdk-events');
  const sdkEventsCountsEl = document.getElementById('mock-sdk-events-counts');
  // Wave 3c CoreMotion & CoreBluetooth Mock Panel DOM controls
  const sensorSummaryEl = document.getElementById('mock-sensor-summary');
  const sensorPresetsEl = document.getElementById('mock-sensor-presets');
  const accelXInput = document.getElementById('mock-accel-x') as HTMLInputElement | null;
  const accelYInput = document.getElementById('mock-accel-y') as HTMLInputElement | null;
  const accelZInput = document.getElementById('mock-accel-z') as HTMLInputElement | null;
  const gyroXInput = document.getElementById('mock-gyro-x') as HTMLInputElement | null;
  const gyroYInput = document.getElementById('mock-gyro-y') as HTMLInputElement | null;
  const gyroZInput = document.getElementById('mock-gyro-z') as HTMLInputElement | null;
  const bleAddHrBtn = document.getElementById('mock-ble-add-hr');
  const bleCountEl = document.getElementById('mock-ble-count');
  const bleListEl = document.getElementById('mock-ble-list');

  // Render Sensor preset buttons (Flat / Portrait / Tilt / Shake!)
  if (sensorPresetsEl) {
    sensorPresetsEl.innerHTML = '';
    for (const preset of SENSOR_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mock-chip';
      btn.dataset.sensorPreset = preset.id;
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        controller.applySensorPreset(preset.id as SensorPresetId);
      });
      sensorPresetsEl.appendChild(btn);
    }
  }

  const pushAccelFromSliders = () => {
    controller.setSensorReading('accelerometer', {
      x: Number(accelXInput?.value ?? 0),
      y: Number(accelYInput?.value ?? 0),
      z: Number(accelZInput?.value ?? -1),
    });
  };
  accelXInput?.addEventListener('input', pushAccelFromSliders);
  accelYInput?.addEventListener('input', pushAccelFromSliders);
  accelZInput?.addEventListener('input', pushAccelFromSliders);

  const pushGyroFromSliders = () => {
    controller.setSensorReading('gyroscope', {
      x: Number(gyroXInput?.value ?? 0),
      y: Number(gyroYInput?.value ?? 0),
      z: Number(gyroZInput?.value ?? 0),
    });
  };
  gyroXInput?.addEventListener('input', pushGyroFromSliders);
  gyroYInput?.addEventListener('input', pushGyroFromSliders);
  gyroZInput?.addEventListener('input', pushGyroFromSliders);

  bleAddHrBtn?.addEventListener('click', () => {
    const preset = BLE_PRESET_PERIPHERALS[0];
    if (preset) {
      controller.addMockBlePeripheral(preset);
    }
  });

  // Render Network preset buttons (Wi-Fi / Cellular / Offline)
  if (networkPresetsEl) {
    networkPresetsEl.innerHTML = '';
    for (const preset of NETWORK_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mock-chip';
      btn.dataset.networkPreset = preset.id;
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        controller.setNetworkPreset(preset.id as NetworkPresetId);
      });
      networkPresetsEl.appendChild(btn);
    }
  }

  // Render Camera mock frame sample chips
  if (cameraSamplesEl) {
    cameraSamplesEl.innerHTML = '';
    for (const sample of MOCK_IMAGE_SAMPLES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mock-chip';
      btn.dataset.cameraSample = sample.id;
      btn.textContent = sample.label;
      btn.addEventListener('click', () => {
        controller.setCameraFramePreset(sample.id);
      });
      cameraSamplesEl.appendChild(btn);
    }
  }

  // Render GPS preset buttons
  if (gpsPresetsEl) {
    gpsPresetsEl.innerHTML = '';
    for (const preset of GPS_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mock-chip';
      btn.dataset.gpsPreset = preset.id;
      btn.textContent = `${preset.label}`;
      btn.title = `${preset.latitude}, ${preset.longitude}`;
      btn.addEventListener('click', () => {
        controller.selectLocationPreset(preset.id);
      });
      gpsPresetsEl.appendChild(btn);
    }
  }

  // Render sample image buttons
  if (samplesContainer) {
    samplesContainer.innerHTML = '';
    for (const sample of MOCK_IMAGE_SAMPLES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mock-sample-btn';
      btn.dataset.mockSample = sample.id;

      const thumb = document.createElement('img');
      thumb.src = sample.asset.uri;
      thumb.alt = sample.label;
      thumb.className = 'mock-sample-thumb';

      const label = document.createElement('span');
      label.textContent = sample.label;

      btn.appendChild(thumb);
      btn.appendChild(label);
      btn.addEventListener('click', () => {
        controller.selectSampleImage(sample.id);
      });
      samplesContainer.appendChild(btn);
    }
  }

  // Wire panel toggle & close buttons
  toggleBtn?.addEventListener('click', () => {
    controller.toggle();
  });
  closeBtn?.addEventListener('click', () => {
    controller.close();
  });

  // Wire custom GPS apply
  gpsApplyBtn?.addEventListener('click', () => {
    controller.setCustomLocation(gpsLatInput?.value ?? '', gpsLngInput?.value ?? '');
  });

  // Wire permission toggle buttons (all 5 permissions)
  if (permsContainer) {
    permsContainer.querySelectorAll<HTMLButtonElement>('[data-mock-perm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.mockPerm as BridgePermissionKey | undefined;
        if (
          key === 'location' ||
          key === 'camera' ||
          key === 'mediaLibrary' ||
          key === 'microphone' ||
          key === 'notifications'
        ) {
          controller.togglePermission(key);
        }
      });
    });
  }

  // Wire Push Notification trigger
  notifTriggerBtn?.addEventListener('click', () => {
    controller.triggerMockPushNotification(
      notifTitleInput?.value ?? '',
      notifBodyInput?.value ?? ''
    );
  });

  // Wire Clipboard inspector apply
  clipboardApplyBtn?.addEventListener('click', () => {
    controller.setClipboardText(clipboardInput?.value ?? '');
  });

  // Wire custom file upload handler
  uploadInput?.addEventListener('change', () => {
    const file = uploadInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      controller.handleCustomImageUpload({
        name: file.name,
        type: file.type,
        size: file.size,
        dataUrl: typeof reader.result === 'string' ? reader.result : '',
      });
    };
    reader.readAsDataURL(file);
  });

  // Wire deep-link URL input & trigger button
  deepLinkInput?.addEventListener('input', () => {
    controller.setDeepLinkInput(deepLinkInput.value);
  });
  deepLinkInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      controller.triggerDeepLink(deepLinkInput.value);
    }
  });
  deepLinkTriggerBtn?.addEventListener('click', () => {
    controller.triggerDeepLink(deepLinkInput?.value ?? '');
  });

  // Wire call log clear button
  callLogClearBtn?.addEventListener('click', () => {
    controller.clearCallLog();
  });

  const renderState = (state: MockPanelState) => {
    if (panelEl) {
      panelEl.classList.toggle('open', state.isOpen);
      panelEl.setAttribute('aria-hidden', state.isOpen ? 'false' : 'true');
    }
    if (document.body) {
      document.body.dataset.mockPanelOpen = state.isOpen ? 'true' : 'false';
    }
    if (toggleBtn) {
      toggleBtn.classList.toggle('active', state.isOpen);
      toggleBtn.setAttribute('aria-expanded', state.isOpen ? 'true' : 'false');
    }

    // GPS presets + current coords
    if (gpsPresetsEl) {
      gpsPresetsEl.querySelectorAll<HTMLButtonElement>('[data-gps-preset]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.gpsPreset === state.activeLocationPreset);
      });
    }
    if (state.location) {
      if (gpsLatInput && document.activeElement !== gpsLatInput) {
        gpsLatInput.value = String(state.location.latitude);
      }
      if (gpsLngInput && document.activeElement !== gpsLngInput) {
        gpsLngInput.value = String(state.location.longitude);
      }
      if (gpsCurrentEl) {
        gpsCurrentEl.textContent = `${state.location.latitude.toFixed(4)}, ${state.location.longitude.toFixed(4)}`;
      }
    } else if (gpsCurrentEl) {
      gpsCurrentEl.textContent = 'Default (device/unset)';
    }
    if (gpsErrorEl) {
      gpsErrorEl.textContent = state.locationError ?? '';
      gpsErrorEl.style.display = state.locationError ? 'block' : 'none';
    }

    // Permissions
    if (permsContainer) {
      permsContainer.querySelectorAll<HTMLButtonElement>('[data-mock-perm]').forEach((btn) => {
        const key = btn.dataset.mockPerm as BridgePermissionKey | undefined;
        if (!key) return;
        const status = state.permissions[key] ?? 'undetermined';
        btn.dataset.status = status;
        btn.classList.toggle('perm-granted', status === 'granted');
        btn.classList.toggle('perm-denied', status === 'denied');
        const badge = btn.querySelector('.perm-badge');
        if (badge) {
          badge.textContent = status;
        }
      });
    }

    // Mock image picker samples + preview
    if (samplesContainer) {
      samplesContainer.querySelectorAll<HTMLButtonElement>('[data-mock-sample]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mockSample === state.selectedImageId);
      });
    }
    if (imagePreviewEl && imageCaptionEl) {
      if (state.selectedImageAsset) {
        imagePreviewEl.src = state.selectedImageAsset.uri;
        imagePreviewEl.style.display = 'block';
        imageCaptionEl.textContent = `${state.selectedImageAsset.fileName ?? 'image'} (${state.selectedImageAsset.width}×${state.selectedImageAsset.height})`;
      } else {
        imagePreviewEl.style.display = 'none';
        imageCaptionEl.textContent = 'No mock photo selected';
      }
    }
    if (imageErrorEl) {
      imageErrorEl.textContent = state.imageError ?? '';
      imageErrorEl.style.display = state.imageError ? 'block' : 'none';
    }

    // Deep-link input & inline validation warning
    if (deepLinkInput && document.activeElement !== deepLinkInput) {
      deepLinkInput.value = state.deepLinkInput;
    }
    if (deepLinkErrorEl) {
      deepLinkErrorEl.textContent = state.deepLinkError ?? '';
      deepLinkErrorEl.style.display = state.deepLinkError ? 'block' : 'none';
    }
    if (deepLinkLastEl) {
      deepLinkLastEl.textContent = state.lastDeepLink
        ? `Last: ${state.lastDeepLink}`
        : 'No deep link triggered yet';
    }

    // Network (NetInfo) controls
    if (networkStatusEl) {
      networkStatusEl.textContent = state.network.isConnected
        ? `Online · ${state.network.type}`
        : 'Offline · none';
    }
    if (networkPresetsEl) {
      const activeNetId = !state.network.isConnected
        ? 'offline'
        : state.network.type === 'cellular'
          ? 'cellular'
          : 'wifi';
      networkPresetsEl.querySelectorAll<HTMLButtonElement>('[data-network-preset]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.networkPreset === activeNetId);
      });
    }

    // Push Notification status & inline validation
    if (notifCountEl) {
      notifCountEl.textContent = `${state.notifications.length} sent`;
    }
    if (notifErrorEl) {
      notifErrorEl.textContent = state.notificationError ?? '';
      notifErrorEl.style.display = state.notificationError ? 'block' : 'none';
    }

    // Clipboard inspector
    if (clipboardInput && document.activeElement !== clipboardInput) {
      clipboardInput.value = state.clipboardText;
    }
    if (clipboardCurrentEl) {
      clipboardCurrentEl.textContent = state.clipboardText
        ? `${state.clipboardText.length} chars`
        : 'Empty';
    }

    // Camera mock frame selector
    if (cameraSamplesEl) {
      cameraSamplesEl.querySelectorAll<HTMLButtonElement>('[data-camera-sample]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cameraSample === state.selectedCameraFrameId);
      });
    }
    if (cameraCurrentEl) {
      cameraCurrentEl.textContent = state.cameraFrame
        ? `${state.cameraFrame.width}×${state.cameraFrame.height} (${state.cameraFrame.facing ?? 'back'})`
        : 'Default frame';
    }

    // Haptics / Share / FileSystem event log
    if (sdkEventsCountsEl) {
      sdkEventsCountsEl.textContent = `${state.hapticLog.length} haptics · ${state.shareLog.length} shares · ${state.virtualFileCount} files`;
    }

    // Sensors (CoreMotion & CoreBluetooth) controls
    if (sensorSummaryEl) {
      const a = state.sensors.accelerometer;
      sensorSummaryEl.textContent = `Accel (${a.x.toFixed(2)}, ${a.y.toFixed(2)}, ${a.z.toFixed(2)})`;
    }
    if (accelXInput && document.activeElement !== accelXInput) {
      accelXInput.value = String(state.sensors.accelerometer.x);
    }
    if (accelYInput && document.activeElement !== accelYInput) {
      accelYInput.value = String(state.sensors.accelerometer.y);
    }
    if (accelZInput && document.activeElement !== accelZInput) {
      accelZInput.value = String(state.sensors.accelerometer.z);
    }
    if (gyroXInput && document.activeElement !== gyroXInput) {
      gyroXInput.value = String(state.sensors.gyroscope.x);
    }
    if (gyroYInput && document.activeElement !== gyroYInput) {
      gyroYInput.value = String(state.sensors.gyroscope.y);
    }
    if (gyroZInput && document.activeElement !== gyroZInput) {
      gyroZInput.value = String(state.sensors.gyroscope.z);
    }
    if (bleCountEl) {
      bleCountEl.textContent = `${state.blePeripherals.length} BLE device${state.blePeripherals.length === 1 ? '' : 's'}`;
    }
    if (bleListEl) {
      bleListEl.innerHTML = '';
      for (const p of state.blePeripherals) {
        const row = document.createElement('div');
        row.className = 'mock-ble-row';
        row.dataset.bleId = p.id;
        row.style.cssText = 'border:1px solid #334155;border-radius:6px;padding:6px;font-size:11px;';

        const header = document.createElement('div');
        header.textContent = `${p.name ?? p.id} (${p.services.join(',')}) · ${p.rssi}dBm · ${p.connected ? 'Connected' : 'Disconnected'}`;
        row.appendChild(header);

        const actions = document.createElement('div');
        actions.className = 'input-row';
        actions.style.marginTop = '4px';

        const advBtn = document.createElement('button');
        advBtn.type = 'button';
        advBtn.textContent = p.advertising === false ? 'Adv: OFF' : 'Adv: ON';
        advBtn.addEventListener('click', () => controller.toggleBlePeripheralAdvertising(p.id));
        actions.appendChild(advBtn);

        const connBtn = document.createElement('button');
        connBtn.type = 'button';
        connBtn.textContent = p.connected ? 'Disconnect' : 'Connect';
        connBtn.addEventListener('click', () => controller.setBlePeripheralConnected(p.id, !p.connected));
        actions.appendChild(connBtn);

        const payloadInput = document.createElement('input');
        payloadInput.type = 'text';
        payloadInput.value = p.notifyValue ?? 'hex:0048';
        payloadInput.style.width = '72px';
        actions.appendChild(payloadInput);

        const notifyBtn = document.createElement('button');
        notifyBtn.type = 'button';
        notifyBtn.textContent = 'Notify';
        notifyBtn.addEventListener('click', () =>
          controller.emitBleNotification(p.id, payloadInput.value, p.characteristics[0]?.uuid)
        );
        actions.appendChild(notifyBtn);

        row.appendChild(actions);
        bleListEl.appendChild(row);
      }
    }
    if (sdkEventsEl) {
      const lines: string[] = [];
      for (const h of state.hapticLog.slice(-6).reverse()) {
        lines.push(`[HAPTIC] ${h.kind}:${h.style}`);
      }
      for (const s of state.shareLog.slice(-6).reverse()) {
        lines.push(`[SHARE] ${s.url ?? s.title ?? 'item'}`);
      }
      for (const f of Object.values(state.virtualFiles).slice(-6)) {
        lines.push(`[VFS] ${f.path} (${f.size}B)`);
      }
      sdkEventsEl.textContent =
        lines.length > 0 ? lines.join('\n') : 'No haptics, share, or virtual FS events yet.';
    }

    // Live native bridge call log stream
    if (callLogCountEl) {
      callLogCountEl.textContent = String(state.callLog.length);
    }
    if (callLogEl) {
      if (state.callLog.length === 0) {
        callLogEl.textContent = 'Waiting for native bridge calls...';
      } else {
        const lines = state.callLog
          .slice(-40)
          .reverse()
          .map((entry) => {
            const time = new Date(entry.timestamp).toISOString().slice(11, 19);
            const tag = entry.status === 'error' ? 'ERR' : 'OK';
            const detail =
              entry.status === 'error'
                ? entry.error ?? 'error'
                : entry.args && entry.args.length > 0
                  ? JSON.stringify(entry.args)
                  : entry.result !== undefined
                    ? JSON.stringify(entry.result)
                    : '';
            const trimmedDetail = detail.length > 72 ? `${detail.slice(0, 69)}...` : detail;
            return `[${time}] ${tag} ${entry.module}.${entry.method} ${trimmedDetail}`.trim();
          });
        callLogEl.textContent = lines.join('\n');
      }
    }
  };

  controller.subscribe(renderState);
  renderState(controller.getState());

  if (typeof window !== 'undefined') {
    (window as any).__OPENPEACH_MOCK_PANEL__ = controller;
  }

  return controller;
}

export interface BrowserVideoOverlaySyncResult {
  mountedCount: number;
  headless: boolean;
  urls: string[];
}

/**
 * Optional browser `<video>` surface hookup for SwiftUI `VideoPlayer` nodes.
 * Headless-safe: cleanly returns a no-op result when `document` is absent (Bun / headless tests).
 */
export function syncVideoSurfaceOverlays(
  sceneRoot: {
    type?: string;
    testID?: string;
    style?: { width?: number; height?: number; translateX?: number; translateY?: number };
    meta?: Record<string, unknown>;
    children?: unknown[];
  } | null,
  containerEl?: HTMLElement | null
): BrowserVideoOverlaySyncResult {
  if (typeof document === 'undefined' || !containerEl || !sceneRoot) {
    return { mountedCount: 0, headless: typeof document === 'undefined', urls: [] };
  }

  const videoNodes: Array<{
    url: string;
    isPlaying: boolean;
    currentTime: number;
    isMuted: boolean;
    width: number;
    height: number;
  }> = [];

  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (
      node.testID === 'swiftui-video-player' &&
      node.meta?.status === 'ready' &&
      typeof node.meta?.videoUrl === 'string' &&
      node.meta.videoUrl.length > 0
    ) {
      videoNodes.push({
        url: node.meta.videoUrl,
        isPlaying: Boolean(node.meta.isPlaying),
        currentTime: typeof node.meta.currentTime === 'number' ? node.meta.currentTime : 0,
        isMuted: Boolean(node.meta.isMuted),
        width: typeof node.style?.width === 'number' ? node.style.width : 320,
        height: typeof node.style?.height === 'number' ? node.style.height : 180,
      });
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    }
  };
  visit(sceneRoot);

  const existing = Array.from(containerEl.querySelectorAll<HTMLVideoElement>('video[data-openpeach-video]'));
  for (let i = videoNodes.length; i < existing.length; i++) {
    existing[i]?.remove();
  }

  const urls: string[] = [];
  for (let i = 0; i < videoNodes.length; i++) {
    const spec = videoNodes[i]!;
    urls.push(spec.url);
    let el = existing[i];
    if (!el) {
      el = document.createElement('video');
      el.dataset.openpeachVideo = String(i);
      el.playsInline = true;
      el.controls = false;
      el.style.position = 'absolute';
      el.style.pointerEvents = 'none';
      el.style.borderRadius = '12px';
      el.style.objectFit = 'contain';
      containerEl.appendChild(el);
    }
    if (el.src !== spec.url) {
      el.src = spec.url;
    }
    el.muted = spec.isMuted;
    el.style.width = `${spec.width}px`;
    el.style.height = `${Math.max(0, spec.height - 44)}px`;
    if (Math.abs((el.currentTime || 0) - spec.currentTime) > 0.5) {
      try {
        el.currentTime = spec.currentTime;
      } catch {
        // Ignore seek errors before browser metadata load
      }
    }
    if (spec.isPlaying && el.paused) {
      el.play?.().catch(() => {});
    } else if (!spec.isPlaying && !el.paused) {
      el.pause?.();
    }
  }

  return { mountedCount: videoNodes.length, headless: false, urls };
}

function registerBrowserHostModules(): Record<string, unknown> {
  const hostModules: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': ReactJSXRuntime,
    'react/jsx-dev-runtime': ReactJSXDevRuntime,
    'react-native': ReactNativeRuntime,
    '@openpeach/react-native': ReactNativeRuntime,
    '__bridge__:mock-bus': MockBusBridge,
    '__bridge__:expo-core': ExpoCoreBridge,
    '__bridge__:storage': StorageBridge,
    '__bridge__:expo-router': ExpoRouterBridge,
    '__bridge__:reanimated': ReanimatedBridge,
    '__bridge__:gesture-handler': GestureHandlerBridge,
    '__bridge__:svg': SvgBridge,
    '__bridge__:expo-extended': ExpoExtendedBridge,
  };
  (globalThis as any).__OPENPEACH_HOST_MODULES__ = hostModules;
  return hostModules;
}

registerBrowserHostModules();

const BROWSER_FONT_GROUPS: Array<{ files: string[]; families: string[] }> = [
  {
    files: ['fonts/Inter-Variable.ttf', 'fonts/SFNS.ttf'],
    families: ['SF Pro', 'SF Pro Text', 'SF Pro Display', 'Inter', '-apple-system', 'BlinkMacSystemFont', 'system-ui', 'sans-serif'],
  },
  {
    files: ['fonts/JetBrainsMono-Variable.ttf', 'fonts/SFNSMono.ttf'],
    families: ['SF Mono', 'SFMono-Regular', 'JetBrains Mono', 'ui-monospace', 'monospace'],
  },
];

const TEMPLATE_IMAGES_FILE = 'OpenPeachTemplateImages.txt';

/** The project `openpeach run` serves; null when no such server is behind the page. */
async function fetchProjectManifest(): Promise<ServedProjectManifest | null> {
  if (typeof document === 'undefined' || (window as any).__OPENPEACH_STATIC_CONFIG__?.mode === 'static') return null;
  const resp = await fetch(new URL('/assets/project/manifest.json', location.href).href);
  return resp.ok ? ((await resp.json()) as ServedProjectManifest) : null;
}

let browserTextMeasurerReady: Promise<void> | null = null;

/**
 * Loads CanvasKit + the compositor worker's fonts in the page and installs a Skia text
 * measurer, so `computeLayout` sizes text with the same paragraphs the compositor paints.
 * Outside a browser DOM (Bun tests) the currently installed measurer is left untouched.
 */
function ensureBrowserSkiaTextMeasurer(): Promise<void> {
  if (typeof document === 'undefined') return Promise.resolve();
  browserTextMeasurerReady ??= installBrowserSkiaTextMeasurer().catch((err) => {
    browserTextMeasurerReady = null;
    console.warn('[OpenPeach] Skia text measurer unavailable; text layout falls back to estimates:', err);
  });
  return browserTextMeasurerReady;
}

async function installBrowserSkiaTextMeasurer(): Promise<void> {
  const rawConfig = (window as any).__OPENPEACH_STATIC_CONFIG__;
  const staticConfig = rawConfig && rawConfig.mode === 'static' ? rawConfig : null;
  const rawBase = (staticConfig && typeof staticConfig.baseUrl === 'string' && staticConfig.baseUrl.trim()) || '/';
  const baseHref = new URL(rawBase.endsWith('/') ? rawBase : `${rawBase}/`, location.href).href;
  const resolveAsset = (relPath: string) => {
    const str = String(relPath || '');
    if (/^(?:https?:|data:|blob:)/.test(str)) return str;
    if (str.startsWith('/')) return new URL(str, baseHref).href;
    return new URL(str.replace(/^\.\//, ''), baseHref).href;
  };
  const assets = staticConfig?.assets ?? {};
  const configuredFonts: string[] = Array.isArray(assets.fonts) ? assets.fonts : [];
  const resolveFontAsset = (fallbackRel: string) => {
    const baseName = fallbackRel.split('/').pop() || fallbackRel;
    const matched = configuredFonts.find((f) => typeof f === 'string' && f.endsWith(`/${baseName}`) || f === baseName);
    return resolveAsset(matched || fallbackRel);
  };

  const loadFontGroup = async (group: (typeof BROWSER_FONT_GROUPS)[number]): Promise<ArrayBuffer | null> => {
    for (const file of group.files) {
      const resp = await fetch(resolveFontAsset(file)).catch(() => null);
      if (!resp || !resp.ok) continue;
      const buf = await resp.arrayBuffer();
      if (buf.byteLength > 0) return buf;
    }
    return null;
  };

  // Start font downloads immediately in parallel with CanvasKit script + WASM compilation.
  const fontsPromise = Promise.all(BROWSER_FONT_GROUPS.map(loadFontGroup));
  const ckPromise = (async () => {
    if (typeof (globalThis as any).CanvasKitInit !== 'function') {
      await loadStaticScript(resolveAsset(assets.canvaskitJsUrl || 'canvaskit/canvaskit.js'));
    }
    return (globalThis as any).CanvasKitInit({
      locateFile: (file: string) =>
        file === 'canvaskit.wasm' && assets.canvaskitWasmUrl
          ? resolveAsset(assets.canvaskitWasmUrl)
          : resolveAsset(`canvaskit/${file}`),
    });
  })();

  const [ck, fontBuffers] = await Promise.all([ckPromise, fontsPromise]);

  const provider = ck.TypefaceFontProvider.Make();
  let loadedFont = false;
  for (let i = 0; i < BROWSER_FONT_GROUPS.length; i++) {
    const buf = fontBuffers[i];
    if (!buf) continue;
    for (const family of BROWSER_FONT_GROUPS[i]!.families) provider.registerFont(buf, family);
    loadedFont = true;
  }
  if (!loadedFont) {
    provider.delete();
    throw new Error('no fonts could be loaded from /fonts/');
  }
  // compositor-worker.js registers the same files under the same names.
  const projectFonts: ProjectFontFace[] = [];
  for (const font of (await fetchProjectManifest())?.fonts ?? []) {
    const resp = await fetch(new URL(font.url, location.href).href);
    if (!resp.ok) {
      console.warn(`[OpenPeach] project font ${font.url} failed to load (HTTP ${resp.status})`);
      continue;
    }
    const buf = await resp.arrayBuffer();
    for (const name of font.names) provider.registerFont(buf, name);
    projectFonts.push(font);
  }
  setProjectFonts(projectFonts);
  setTextMeasurer(createSkiaTextMeasurer(ck, provider));
}

async function loadStaticScript(url: string): Promise<void> {
  if (typeof document === 'undefined') {
    throw new Error(`Cannot load static bundle "${url}" outside a browser DOM.`);
  }
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.async = false;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load static app bundle: ${url}`));
    document.head.appendChild(script);
  });
}

interface StaticSdkAppInstance {
  state?: unknown;
  render: (environment?: Record<string, unknown>) => any;
}

function resolveStaticSdkApp(mod: any): StaticSdkAppInstance | null {
  if (!mod || typeof mod !== 'object') return null;
  if (typeof mod.render === 'function') {
    return mod as StaticSdkAppInstance;
  }
  const candidateKeys = ['createCounterApp', 'createApp', 'createOpenPeachApp'];
  for (const key of Object.keys(mod)) {
    if (key.startsWith('create') && key.endsWith('App') && !candidateKeys.includes(key)) {
      candidateKeys.push(key);
    }
  }
  for (const key of candidateKeys) {
    const factory = mod[key];
    if (typeof factory === 'function') {
      const inst = factory();
      if (inst && typeof inst === 'object' && typeof inst.render === 'function') {
        return inst as StaticSdkAppInstance;
      }
    }
  }
  return null;
}

function resolveStaticComponent(mod: any): React.ComponentType<any> {
  if (typeof mod === 'function') return mod;
  if (mod && typeof mod.default === 'function') return mod.default;
  if (mod && typeof mod.App === 'function') return mod.App;
  if (mod && typeof mod.Root === 'function') return mod.Root;
  if (mod && mod.default && typeof mod.default.default === 'function') return mod.default.default;
  const registeredRoot = (globalThis as Record<string, unknown>).__openpeachRegisteredRoot;
  if (typeof registeredRoot === 'function') return registeredRoot as React.ComponentType<any>;
  throw new Error(
    'Static React Native bundle did not export a root React component (expected default, App, Root export, or registerRootComponent/AppRegistry).'
  );
}

function invokeNodePressHandler(node: any, x: number, y: number): boolean {
  if (!node || typeof node !== 'object') return false;
  const event = {
    nativeEvent: { locationX: x, locationY: y, pageX: x, pageY: y, timestamp: Date.now() },
    persist() {},
    preventDefault() {},
    stopPropagation() {},
  };
  const handlers = [node.onPress, node.onClick, node.props?.onPress, node.props?.onClick];
  for (const fn of handlers) {
    if (typeof fn === 'function') {
      fn(event);
      return true;
    }
  }
  return false;
}

export interface BrowserReactNativeAppRuntimeOptions {
  appBundleUrl?: string;
  appModule?: unknown;
  previewId?: string;
  appName?: string;
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  colorScheme?: ColorScheme;
  dynamicTypeScale?: number;
  onFrame?: (result: BrowserRenderResult) => void;
}

/**
 * Client-side React Native / Expo runtime for self-contained `openpeach build` static exports.
 * Executes the bundled RN app directly in the browser via OpenPeach's React Fiber reconciler,
 * `MockBridgeBus`, `expo-router`, `reanimated`, `svg`, and `previewId`-isolated `storage.ts`
 * with zero backend server or WebSocket connection.
 */
export async function createBrowserReactNativeAppRuntime(
  options: BrowserReactNativeAppRuntimeOptions = {}
) {
  leaveFrameworkPage();
  await ensureBrowserSkiaTextMeasurer();
  registerBrowserHostModules();

  const sanitizedPreviewId = sanitizePreviewId(options.previewId || 'default') || 'default';
  (globalThis as any).__OPENPEACH_PREVIEW_ID__ = sanitizedPreviewId;

  let activePreset = toDevicePreset(options.device);
  let width = options.width ?? activePreset.width;
  let height = options.height ?? activePreset.height;
  let theme: ThemeEnvironment = normalizeThemeEnvironment({
    colorScheme: options.colorScheme,
    dynamicTypeScale: options.dynamicTypeScale,
  });

  if (options.appBundleUrl && !options.appModule) {
    (globalThis as any).__OPENPEACH_STATIC_APP_MODULE__ = undefined;
    (globalThis as any).__openpeachRegisteredRoot = undefined;
    await Promise.all([ensureBrowserSkiaTextMeasurer(), loadStaticScript(options.appBundleUrl)]);
  } else {
    await ensureBrowserSkiaTextMeasurer();
  }

  const rawModule =
    options.appModule !== undefined
      ? options.appModule
      : (globalThis as any).__OPENPEACH_STATIC_APP_MODULE__;
  const sdkApp = resolveStaticSdkApp(rawModule);
  const AppComponent = sdkApp ? null : resolveStaticComponent(rawModule);

  let frameNumber = 0;
  let scrollY = 0;
  let lastLayoutTree: any = null;
  let lastResult: BrowserRenderResult | null = null;
  const focusManager = new FocusManager();
  let kbdShifted = false;
  let kbdMode: VirtualKeyboardMode = 'letters';
  const listeners = new Set<(res: BrowserRenderResult) => void>();
  if (typeof options.onFrame === 'function') {
    listeners.add(options.onFrame);
  }

  const scrollController = createBrowserScrollController({
    minScroll: 0,
    maxScroll: 480,
    viewportSize: height,
  });

  let root: FabricRoot | null = null;

  function buildFrame(rawScene: any): BrowserRenderResult {
    frameNumber += 1;
    const isDark = theme.colorScheme === 'dark';
    const rootBg = isDark ? '#0B0F19' : '#FFFFFF';
    const contentNode: SceneNodeInput = rawScene
      ? {
          ...rawScene,
          style: {
            width,
            minHeight: height,
            ...(rawScene.style || {}),
          },
        }
      : {
          type: 'view',
          testID: 'static-rn-empty',
          style: { width, height, backgroundColor: rootBg },
          children: [],
        };

    // Status bar, hardware cutout and home indicator / gesture bar for the active device preset.
    const deviceChrome = buildDeviceChromeOverlay({
      device: activePreset,
      width,
      height,
      style: getStatusBarStyleForColorScheme(theme.colorScheme),
    });

    const keyboardVisible = focusManager.focusedNodeKey !== null;
    const keyboardFrame = computeVirtualKeyboardFrame(width, height, keyboardVisible);
    const keyboardHeight = keyboardVisible ? keyboardFrame.height : 0;
    const virtualKeyboardNodes: SceneNodeInput[] = keyboardVisible
      ? [
          buildVirtualKeyboardOverlay({
            width,
            height,
            colorScheme: theme.colorScheme,
            shifted: kbdShifted,
            mode: kbdMode,
          }),
        ]
      : [];

    const viewportRoot: SceneNodeInput = {
      type: 'view',
      testID: 'static-rn-viewport',
      style: {
        width,
        height,
        backgroundColor: rootBg,
        overflow: 'hidden',
      },
      children: [
        {
          type: 'view',
          testID: 'static-rn-scroll-content',
          style: {
            translateY: -scrollY,
            position: 'absolute',
            top: 0,
            left: 0,
            width,
            minHeight: height,
          },
          children: [contentNode],
        },
        ...virtualKeyboardNodes,
        ...deviceChrome,
      ],
    };

    const laidOut = computeLayout(
      viewportRoot,
      { x: 0, y: 0, width, height },
      {
        theme,
        keyboardFrame: keyboardVisible ? keyboardFrame : undefined,
        keyboardHeight,
      }
    );
    focusManager.syncNodeFocusProps(laidOut);
    lastLayoutTree = laidOut;
    const accessibilityTree = buildAccessibilityTree(laidOut);
    const sceneHash = hashString(
      JSON.stringify({
        frameNumber,
        previewId: sanitizedPreviewId,
        width,
        height,
        scrollY,
        keyboardVisible,
        colorScheme: theme.colorScheme,
        dynamicTypeScale: theme.dynamicTypeScale,
        a11yCount: accessibilityTree?.children?.length ?? 0,
      })
    );

    const result: BrowserRenderResult = {
      target: 'rn-static',
      screen: options.appName || 'rn-static',
      scene: laidOut,
      accessibilityTree,
      frameNumber,
      sceneHash,
      state: {
        mode: 'static',
        platform: 'rn',
        previewId: sanitizedPreviewId,
        appName: options.appName || 'rn-static',
        device: activePreset.id,
        theme,
        scrollY,
        keyboardVisible,
        keyboardHeight,
        keyboardFrame,
        errors: root ? root.getErrors().length : 0,
      },
    };
    lastResult = result;
    return result;
  }

  function getCurrentRawScene(): any {
    if (sdkApp) {
      return sdkApp.render({
        device: activePreset.id,
        width,
        height,
        scale: activePreset.scale,
        safeArea: activePreset.safeArea,
        colorScheme: theme.colorScheme,
        dynamicTypeScale: theme.dynamicTypeScale,
      });
    }
    return root ? root.getSceneTree() : null;
  }

  function emitCurrentFrame(): BrowserRenderResult {
    const res = buildFrame(getCurrentRawScene());
    for (const listener of listeners) {
      try {
        listener(res);
      } catch {
        // Ignore subscriber errors
      }
    }
    return res;
  }

  let initialized = false;
  function mountRoot(): FabricRoot | null {
    if (sdkApp || !AppComponent) {
      initialized = true;
      return null;
    }
    initialized = false;
    const next = createFabricRoot({
      safeArea: activePreset.safeArea,
      window: { width, height, scale: activePreset.scale },
      onCommit() {
        if (initialized) {
          emitCurrentFrame();
        }
      },
    });
    next.render(React.createElement(AppComponent, null));
    initialized = true;
    return next;
  }

  ExpoExtendedBridge.applyDeviceToExpoBridges(activePreset);
  if (!ReactNativeRuntime.NativeModules.RNDeviceInfo) {
    const deviceInfoBase: Record<string, unknown> = {
      appName: 'OpenPeachApp',
      appVersion: '1.0.0',
      brand: 'Apple',
      buildNumber: '1',
      bundleId: 'com.openpeach.app',
      deviceId: activePreset.modelName ?? 'iPhone17,1',
      deviceType: 'Handset',
      isTablet: false,
      model: activePreset.modelName ?? 'iPhone 17 Pro',
      systemName: 'iOS',
      systemVersion: activePreset.osVersion ?? '18.0',
      getUniqueId: async () => 'openpeach-device-0001',
      getUniqueIdSync: () => 'openpeach-device-0001',
      getDeviceId: () => activePreset.modelName ?? 'iPhone17,1',
      getSystemName: () => 'iOS',
      getSystemVersion: () => activePreset.osVersion ?? '18.0',
      getModel: () => activePreset.modelName ?? 'iPhone 17 Pro',
      getBrand: () => 'Apple',
      getBundleId: () => 'com.openpeach.app',
      getVersion: () => '1.0.0',
      getBuildNumber: () => '1',
      getApplicationName: () => 'OpenPeachApp',
      getDeviceName: async () => activePreset.modelName ?? 'iPhone 17 Pro',
      getDeviceNameSync: () => activePreset.modelName ?? 'iPhone 17 Pro',
      getDeviceType: () => 'Handset',
      isEmulator: async () => true,
      isEmulatorSync: () => true,
      isTabletSync: () => false,
      hasNotch: () => true,
      hasDynamicIsland: () => true,
      addListener: () => {},
      removeListeners: () => {},
    };
    const rnDeviceInfoProxy = new Proxy(deviceInfoBase, {
      get(target, prop) {
        if (typeof prop === 'string' && prop in target) return target[prop];
        if (typeof prop === 'symbol' || prop === 'then') return undefined;
        return typeof prop === 'string' && prop.endsWith('Sync')
          ? () => ''
          : async () => '';
      },
    });
    ReactNativeRuntime.registerNativeModule('RNDeviceInfo', rnDeviceInfoProxy);
  }
  root = mountRoot();
  const initialResult = buildFrame(getCurrentRawScene());

  function getInteractiveRects(): Record<string, { x: number; y: number; width: number; height: number }> {
    const rects: Record<string, { x: number; y: number; width: number; height: number }> = {};
    const visit = (node: any) => {
      if (!node || typeof node !== 'object') return;
      const r = node.presentationRect || node.modelRect;
      if (typeof node.testID === 'string' && node.testID.length > 0 && r) {
        rects[node.testID] = { x: r.x, y: r.y, width: r.width, height: r.height };
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) visit(ch);
      }
    };
    visit(lastLayoutTree);
    return rects;
  }

  return {
    getInteractiveRects,
    getSnapshot(): BrowserRenderResult {
      return lastResult || initialResult;
    },
    subscribe(listener: (res: BrowserRenderResult) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    tap(x: number, y: number): BrowserRenderResult {
      if (lastLayoutTree) {
        const hitPath = collectHitPath(lastLayoutTree, x, y);
        const currentFocused = findNodeByFocusKey(lastLayoutTree, focusManager.focusedNodeKey);

        // Handle virtual iOS keyboard key taps without blurring focused TextInput
        if (hitPath.some((n) => isVirtualKeyboardNodeTestId(n?.testID))) {
          for (let i = hitPath.length - 1; i >= 0; i--) {
            const action = resolveVirtualKeyboardKeyTap(hitPath[i]?.testID, {
              shifted: kbdShifted,
            });
            if (!action) continue;
            const now = Date.now();
            if (action.type === 'insertText') {
              focusManager.handleKeyDown(currentFocused, { key: action.text }, now);
              if (kbdShifted) kbdShifted = false;
            } else if (action.type === 'backspace') {
              focusManager.handleKeyDown(currentFocused, { key: 'Backspace' }, now);
            } else if (action.type === 'return') {
              focusManager.handleKeyDown(currentFocused, { key: 'Enter' }, now);
            } else if (action.type === 'dismiss') {
              focusManager.blur(currentFocused);
              kbdShifted = false;
              globalVirtualKeyboardController.notifyHide(width, height);
            } else if (action.type === 'shift') {
              kbdShifted = !kbdShifted;
            } else if (action.type === 'toggleMode') {
              kbdMode = kbdMode === 'letters' ? 'numbers' : 'letters';
            }
            return emitCurrentFrame();
          }
          return emitCurrentFrame();
        }

        // Check if a focusable TextInput was tapped
        let focusedTarget: any = null;
        for (let i = hitPath.length - 1; i >= 0; i--) {
          if (isFocusableNode(hitPath[i])) {
            focusedTarget = hitPath[i];
            break;
          }
        }
        if (focusedTarget) {
          const key = findNodeKeyInTree(lastLayoutTree, focusedTarget) ?? undefined;
          focusManager.focus(focusedTarget, key, Date.now(), currentFocused);
          globalVirtualKeyboardController.notifyShow(width, height, () => {
            const focused = lastLayoutTree
              ? findNodeByFocusKey(lastLayoutTree, focusManager.focusedNodeKey)
              : null;
            focusManager.blur(focused);
            kbdShifted = false;
            globalVirtualKeyboardController.notifyHide(width, height);
            emitCurrentFrame();
          });
        } else if (focusManager.focusedNodeKey !== null) {
          focusManager.blur(currentFocused);
          kbdShifted = false;
          globalVirtualKeyboardController.notifyHide(width, height);
        }

        for (let i = hitPath.length - 1; i >= 0; i--) {
          if (invokeNodePressHandler(hitPath[i], x, y)) {
            break;
          }
        }
      }
      return emitCurrentFrame();
    },
    scrollBy(deltaY: number): BrowserRenderResult {
      const next = scrollController.handleWheel(deltaY);
      scrollY = Math.round(next.offset);
      return emitCurrentFrame();
    },
    handleTouchStart(y: number, ts = Date.now()) {
      scrollController.handleTouchStart(y, ts);
    },
    handleTouchMove(y: number, ts = Date.now()): BrowserRenderResult {
      const next = scrollController.handleTouchMove(y, ts);
      scrollY = Math.round(next.offset);
      return emitCurrentFrame();
    },
    handleTouchEnd(ts = Date.now()): BrowserRenderResult {
      const next = scrollController.handleTouchEnd(ts);
      scrollY = Math.round(next.offset);
      return emitCurrentFrame();
    },
    stepScroll(dtMs = 16.6667): BrowserRenderResult | null {
      const st = scrollController.step(dtMs);
      const nextY = Math.round(st.offset);
      if (nextY === scrollY && st.settled) return null;
      scrollY = nextY;
      return emitCurrentFrame();
    },
    setDevice(nextDevice: DevicePresetId | DevicePreset): BrowserRenderResult {
      const prevSafeArea = activePreset.safeArea;
      activePreset = toDevicePreset(nextDevice);
      ExpoExtendedBridge.applyDeviceToExpoBridges(activePreset);
      width = activePreset.width;
      height = activePreset.height;
      scrollController.setBounds(480, height);
      ReactNativeRuntime.setWindowDimensions({ width, height, scale: activePreset.scale });
      const nextSafeArea = activePreset.safeArea;
      if (
        nextSafeArea.top !== prevSafeArea.top ||
        nextSafeArea.bottom !== prevSafeArea.bottom ||
        nextSafeArea.left !== prevSafeArea.left ||
        nextSafeArea.right !== prevSafeArea.right
      ) {
        // SafeAreaView insets are bound when the root mounts, so remount the app for the new device.
        initialized = false;
        root?.unmount();
        root = mountRoot();
      }
      return emitCurrentFrame();
    },
    setTheme(patch: { colorScheme?: ColorScheme; dynamicTypeScale?: number }): BrowserRenderResult {
      theme = normalizeThemeEnvironment({
        colorScheme: patch.colorScheme ?? theme.colorScheme,
        dynamicTypeScale: patch.dynamicTypeScale ?? theme.dynamicTypeScale,
      });
      return emitCurrentFrame();
    },
    destroy() {
      listeners.clear();
      if (root && !root.isUnmounted()) {
        root.unmount();
      }
    },
  };
}

/**
 * `openpeach_host` imports for static SwiftWasm exports: every bridge call is logged to
 * `MockBridgeBus` (with the current mock state as its result) and returns 0. Framework imports
 * (`op_commit`, `op_screen_metrics`, `op_text_measure`, ...) are left to the SwiftWasm runtime,
 * which merges these overrides over its own.
 */
export function createStaticSwiftWasmHostImports(previewId: string) {
  return {
    db_exec: () => {
      mockBridgeBus.recordCall({
        module: 'storage',
        method: 'swiftdata.db_exec',
        args: [{ previewId }],
        status: 'ok',
        result: { ok: true },
      });
      return 0;
    },
    db_query: () => {
      mockBridgeBus.recordCall({
        module: 'storage',
        method: 'swiftdata.db_query',
        args: [{ previewId }],
        status: 'ok',
        result: { ok: true },
      });
      return 0;
    },
    sensor_read: () => {
      mockBridgeBus.recordCall({
        module: 'sensors',
        method: 'sensor_read',
        args: [],
        status: 'ok',
        result: mockBridgeBus.getState().sensors,
      });
      return 0;
    },
    ble_scan: () => {
      mockBridgeBus.recordCall({
        module: 'ble',
        method: 'ble_scan',
        args: [],
        status: 'ok',
        result: mockBridgeBus.getState().blePeripherals,
      });
      return 0;
    },
    media_pick: () => {
      mockBridgeBus.recordCall({
        module: 'image-picker',
        method: 'media_pick',
        args: [],
        status: 'ok',
        result: mockBridgeBus.getState().imagePickerAssets,
      });
      return 0;
    },
  } satisfies Partial<OpenPeachHostImports>;
}

/** Rects of every node with a `testID` in a laid-out scene, keyed by `testID`. */
function collectInteractiveRects(tree: any): Record<string, { x: number; y: number; width: number; height: number }> {
  const rects: Record<string, { x: number; y: number; width: number; height: number }> = {};
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return;
    const r = node.presentationRect || node.modelRect;
    if (typeof node.testID === 'string' && node.testID.length > 0 && r) {
      rects[node.testID] = { x: r.x, y: r.y, width: r.width, height: r.height };
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) visit(ch);
    }
  };
  visit(tree);
  return rects;
}

export function createDeferredPackLoader(
  options?: DeferredPackLoaderOptions
): DeferredPackLoader {
  return new DeferredPackLoader(options);
}

export interface BrowserFrameworkRuntimeOptions {
  wasmUrl?: string;
  wasmBytes?: ArrayBuffer | Uint8Array;
  wasmModule?: WebAssembly.Module;
  previewId?: string;
  appName?: string;
  device?: DevicePresetId | DevicePreset;
  orientation?: ScreenOrientation;
  width?: number;
  height?: number;
  colorScheme?: ColorScheme;
  dynamicTypeScale?: number;
  files?: Record<string, string | Uint8Array>;
  /** Arguments the app starts with (`ProcessInfo.arguments`); default: the server's command line after `--`. */
  launchArguments?: readonly string[];
  expectedEtag?: string | null;
  expectedSha256?: string | null;
  revalidateEtag?: boolean;
  cache?: WasmByteCacheStore | null;
  commitApplier?: SceneCommitApplier;
  clockNow?: () => number;
  resolveImage?: (imageId: number) => ResolvedImage | null | undefined;
  resolveImageInfo?: (name: string) => SwiftWasmImageInfoEntry | null | undefined;
  registerFont?: (bytes: Uint8Array) => string | null | undefined;
  /** Optional Phase B HTTP Range deferred pack loader instance. */
  deferredPackLoader?: DeferredPackLoader;
  /** Optional manifest URL to instantiate a `DeferredPackLoader` on demand (e.g. `/sdk/manifest.json`). */
  deferredPackManifestUrl?: string;
  /** Optional expected manifest SHA-256 hash to guard against stale/mismatched deferred packs. */
  expectedDeferredPackManifestSha256?: string;
  /** Optional pre-created WebAudio procedural SFX engine instance. */
  audioEngine?: OpenPeachWebAudioEngine;
  /** `openpeach_host` bridge imports merged over the runtime's own (e.g. `createStaticSwiftWasmHostImports`). */
  hostImports?: Partial<OpenPeachHostImports>;
  /**
   * Restarts the page's `tick` loop after `needsFrame()` turned true between two ticks. The default is
   * the loop of the page the dev server serves.
   */
  requestFrame?: () => void;
}

// ============================================================================
// WebAudio Procedural Game SFX Engine (`OpenPeachWebAudioEngine`)
// ============================================================================

export type WebAudioCommandOp = 'sfx' | 'tone' | 'play' | 'stop';

export interface WebAudioCommand {
  op: WebAudioCommandOp;
  name?: string;
  freq?: number;
  duration?: number;
  wave?: OscillatorType;
  volume?: number;
  pitch?: number;
}

export interface WebAudioPlayedCommand extends WebAudioCommand {
  resolvedPreset?: string;
  muted: boolean;
  synthesized: boolean;
  timestampMs: number;
}

export interface OpenPeachWebAudioEngine {
  readonly playedCommands: WebAudioPlayedCommand[];
  unlock(): boolean;
  isUnlocked(): boolean;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  handleCommand(rawJsonOrObj: string | Record<string, unknown> | null | undefined): boolean;
  getLog(): WebAudioPlayedCommand[];
  clearLog(): void;
}

const KNOWN_SFX_PRESETS = new Set([
  'jump',
  'boost',
  'trick',
  'land',
  'crash',
  'coin',
  'score',
  'chime',
  'pop',
]);

const VALID_WAVE_TYPES = new Set<OscillatorType>(['sine', 'square', 'sawtooth', 'triangle']);

function normalizeWaveType(wave: unknown, fallback: OscillatorType = 'triangle'): OscillatorType {
  if (typeof wave === 'string' && VALID_WAVE_TYPES.has(wave as OscillatorType)) {
    return wave as OscillatorType;
  }
  return fallback;
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function resolvePlayFilenamePreset(name?: string): string {
  if (!name || typeof name !== 'string') return 'chime';
  const base = name.split('/').pop()?.split('\\').pop() ?? name;
  const stem = base.replace(/\.[^.]+$/, '').trim().toLowerCase();
  if (KNOWN_SFX_PRESETS.has(stem)) return stem;
  for (const preset of KNOWN_SFX_PRESETS) {
    if (stem.includes(preset)) return preset;
  }
  return 'chime';
}

/**
 * Procedural WebAudio SFX engine for OpenPeach games.
 * Synthesizes crisp zero-asset arcade sound effects via OscillatorNode + GainNode
 * envelopes, unlocks cleanly on first iOS Safari pointer gesture, and gracefully
 * no-ops in non-browser/test environments while recording `playedCommands`.
 */
export function createWebAudioEngine(): OpenPeachWebAudioEngine {
  let ctx: AudioContext | null = null;
  let muted = false;
  let unlocked = false;
  const playedCommands: WebAudioPlayedCommand[] = [];
  const activeOscillators = new Set<OscillatorNode>();

  function getAudioContextCtor(): (new () => AudioContext) | null {
    const g = globalThis as unknown as {
      AudioContext?: new () => AudioContext;
      webkitAudioContext?: new () => AudioContext;
    };
    return g.AudioContext ?? g.webkitAudioContext ?? null;
  }

  function ensureContext(): AudioContext | null {
    if (ctx) return ctx;
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;
    try {
      ctx = new Ctor();
      return ctx;
    } catch {
      return null;
    }
  }

  function unlock(): boolean {
    const audioCtx = ensureContext();
    if (!audioCtx) {
      return false;
    }
    try {
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        void audioCtx.resume().catch(() => {});
      }
      // Play a silent 1-sample buffer to satisfy iOS Safari autoplay unlock
      if (!unlocked && typeof audioCtx.createBuffer === 'function' && typeof audioCtx.createBufferSource === 'function') {
        const silent = audioCtx.createBuffer(1, 1, 22050);
        const src = audioCtx.createBufferSource();
        src.buffer = silent;
        src.connect(audioCtx.destination);
        src.start(0);
      }
      unlocked = true;
      return true;
    } catch {
      return false;
    }
  }

  function stopAll(): void {
    for (const osc of activeOscillators) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Ignore already-stopped oscillators
      }
    }
    activeOscillators.clear();
  }

  function scheduleTone(
    audioCtx: AudioContext,
    opts: {
      freqStart: number;
      freqEnd?: number;
      duration: number;
      wave: OscillatorType;
      volume: number;
      delay?: number;
      pitch?: number;
    }
  ): void {
    const pitch = clampNumber(opts.pitch, 0.25, 4.0, 1.0);
    const dur = clampNumber(opts.duration, 0.015, 4.0, 0.14);
    const vol = clampNumber(opts.volume, 0.001, 1.0, 0.22);
    const delay = clampNumber(opts.delay, 0, 2.0, 0);
    const t0 = audioCtx.currentTime + delay;

    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.type = opts.wave;
    const f0 = Math.max(20, opts.freqStart * pitch);
    osc.frequency.setValueAtTime(f0, t0);
    if (opts.freqEnd !== undefined) {
      const f1 = Math.max(20, opts.freqEnd * pitch);
      osc.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
    }

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.012, dur * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(gain);
    gain.connect(audioCtx.destination);

    activeOscillators.add(osc);
    osc.onended = () => {
      activeOscillators.delete(osc);
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    };

    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  function synthesizePreset(
    audioCtx: AudioContext,
    preset: string,
    volume: number,
    pitch: number
  ): void {
    switch (preset) {
      case 'jump':
        // Upward frequency sweep (240Hz -> 520Hz, 0.14s, triangle)
        scheduleTone(audioCtx, {
          freqStart: 240,
          freqEnd: 520,
          duration: 0.14,
          wave: 'triangle',
          volume,
          pitch,
        });
        break;
      case 'boost':
        // Energetic dual-tone sweep (300Hz -> 880Hz, 0.22s, sawtooth + triangle)
        scheduleTone(audioCtx, {
          freqStart: 300,
          freqEnd: 880,
          duration: 0.22,
          wave: 'sawtooth',
          volume: volume * 0.7,
          pitch,
        });
        scheduleTone(audioCtx, {
          freqStart: 450,
          freqEnd: 1120,
          duration: 0.2,
          wave: 'triangle',
          volume: volume * 0.65,
          delay: 0.02,
          pitch,
        });
        break;
      case 'trick':
        // Celebratory bright arpeggio (523Hz -> 659Hz -> 784Hz, 0.18s)
        scheduleTone(audioCtx, {
          freqStart: 523.25,
          duration: 0.07,
          wave: 'triangle',
          volume: volume * 0.85,
          delay: 0,
          pitch,
        });
        scheduleTone(audioCtx, {
          freqStart: 659.25,
          duration: 0.07,
          wave: 'triangle',
          volume: volume * 0.9,
          delay: 0.055,
          pitch,
        });
        scheduleTone(audioCtx, {
          freqStart: 783.99,
          duration: 0.09,
          wave: 'sine',
          volume,
          delay: 0.11,
          pitch,
        });
        break;
      case 'land':
        // Warm chord chime (440Hz + 659Hz, 0.16s, sine + triangle)
        scheduleTone(audioCtx, {
          freqStart: 440,
          duration: 0.16,
          wave: 'sine',
          volume: volume * 0.8,
          pitch,
        });
        scheduleTone(audioCtx, {
          freqStart: 659.25,
          duration: 0.16,
          wave: 'triangle',
          volume: volume * 0.6,
          pitch,
        });
        break;
      case 'crash':
        // Low thud / downward sweep (180Hz -> 65Hz, 0.2s, sawtooth)
        scheduleTone(audioCtx, {
          freqStart: 180,
          freqEnd: 65,
          duration: 0.2,
          wave: 'sawtooth',
          volume: volume * 0.95,
          pitch,
        });
        scheduleTone(audioCtx, {
          freqStart: 110,
          freqEnd: 42,
          duration: 0.18,
          wave: 'square',
          volume: volume * 0.5,
          pitch,
        });
        break;
      case 'coin':
        // Crisp arcade coin ding (988Hz -> 1319Hz)
        scheduleTone(audioCtx, {
          freqStart: 987.77,
          duration: 0.06,
          wave: 'triangle',
          volume: volume * 0.85,
          delay: 0,
          pitch,
        });
        scheduleTone(audioCtx, {
          freqStart: 1318.51,
          duration: 0.11,
          wave: 'sine',
          volume,
          delay: 0.055,
          pitch,
        });
        break;
      case 'score':
        // Bright rising score tone (659Hz -> 880Hz)
        scheduleTone(audioCtx, {
          freqStart: 659.25,
          freqEnd: 880,
          duration: 0.14,
          wave: 'triangle',
          volume,
          pitch,
        });
        break;
      case 'pop':
        // Quick percussive pop
        scheduleTone(audioCtx, {
          freqStart: 420,
          freqEnd: 180,
          duration: 0.06,
          wave: 'sine',
          volume,
          pitch,
        });
        break;
      case 'chime':
      default:
        // Bright chime fallback
        scheduleTone(audioCtx, {
          freqStart: 880,
          duration: 0.16,
          wave: 'sine',
          volume: volume * 0.8,
          pitch,
        });
        scheduleTone(audioCtx, {
          freqStart: 1318.51,
          duration: 0.16,
          wave: 'triangle',
          volume: volume * 0.5,
          delay: 0.02,
          pitch,
        });
        break;
    }
  }

  function handleCommand(rawJsonOrObj: string | Record<string, unknown> | null | undefined): boolean {
    if (rawJsonOrObj == null) return false;
    let parsed: Record<string, unknown>;
    if (typeof rawJsonOrObj === 'string') {
      try {
        const res = JSON.parse(rawJsonOrObj);
        if (!res || typeof res !== 'object') return false;
        parsed = res as Record<string, unknown>;
      } catch {
        return false;
      }
    } else if (typeof rawJsonOrObj === 'object') {
      parsed = rawJsonOrObj;
    } else {
      return false;
    }

    const rawOp = typeof parsed.op === 'string' ? parsed.op.trim().toLowerCase() : 'sfx';
    const op: WebAudioCommandOp =
      rawOp === 'sfx' || rawOp === 'tone' || rawOp === 'play' || rawOp === 'stop'
        ? rawOp
        : 'sfx';
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : undefined;
    const freq = typeof parsed.freq === 'number' && Number.isFinite(parsed.freq) ? parsed.freq : undefined;
    const duration =
      typeof parsed.duration === 'number' && Number.isFinite(parsed.duration) ? parsed.duration : undefined;
    const wave =
      typeof parsed.wave === 'string' && VALID_WAVE_TYPES.has(parsed.wave as OscillatorType)
        ? (parsed.wave as OscillatorType)
        : undefined;
    const volume = clampNumber(parsed.volume, 0.01, 1.0, 0.24);
    const pitch = clampNumber(parsed.pitch, 0.25, 4.0, 1.0);

    let resolvedPreset: string | undefined;
    if (op === 'sfx') {
      const candidate = (name ?? 'chime').toLowerCase();
      resolvedPreset = KNOWN_SFX_PRESETS.has(candidate) ? candidate : 'chime';
    } else if (op === 'play') {
      resolvedPreset = resolvePlayFilenamePreset(name);
    }

    let synthesized = false;
    if (op === 'stop') {
      stopAll();
    } else if (!muted) {
      const audioCtx = ensureContext();
      if (audioCtx) {
        try {
          if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
            void audioCtx.resume().catch(() => {});
          }
          if (op === 'tone') {
            scheduleTone(audioCtx, {
              freqStart: clampNumber(freq, 20, 12000, 440),
              duration: clampNumber(duration, 0.015, 4.0, 0.14),
              wave: normalizeWaveType(wave, 'sine'),
              volume,
              pitch,
            });
          } else {
            synthesizePreset(audioCtx, resolvedPreset ?? 'chime', volume, pitch);
          }
          synthesized = true;
        } catch {
          synthesized = false;
        }
      }
    }

    playedCommands.push({
      op,
      ...(name !== undefined ? { name } : {}),
      ...(freq !== undefined ? { freq } : {}),
      ...(duration !== undefined ? { duration } : {}),
      ...(wave !== undefined ? { wave } : {}),
      volume,
      pitch,
      ...(resolvedPreset !== undefined ? { resolvedPreset } : {}),
      muted,
      synthesized,
      timestampMs: Date.now(),
    });
    if (playedCommands.length > 256) {
      playedCommands.splice(0, playedCommands.length - 256);
    }
    return true;
  }

  return {
    playedCommands,
    unlock,
    isUnlocked: () => unlocked,
    setMuted(nextMuted: boolean) {
      muted = Boolean(nextMuted);
      if (muted) stopAll();
    },
    isMuted: () => muted,
    handleCommand,
    getLog: () => playedCommands.slice(),
    clearLog() {
      playedCommands.length = 0;
    },
  };
}

/** A module with nothing but its memory, which stands in for an app that can't start. */
// prettier-ignore
const EMPTY_APP_WASM = Uint8Array.of(
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic, version 1
  0x05, 0x03, 0x01, 0x00, 0x00, // memory section: one memory of 0 pages
  0x07, 0x0a, 0x01, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, // export section: "memory"
);

/** `UIView.layoutMargins` of a view controller's root view in compact width, in points. */
const REFUSAL_MARGIN = 16;
/** `UIFont.labelFontSize`, in points. */
const REFUSAL_FONT_SIZE = 17;

/** Fills the app's screen with the reason it isn't running. */
function refusalScene(refusal: string, colorScheme: ColorScheme, width: number, height: number): SceneNodeInput {
  const tokens = getThemeTokens(colorScheme);
  return {
    type: 'View',
    key: 'app-refusal',
    accessibilityRole: 'alert',
    style: { width, height, justifyContent: 'center', padding: REFUSAL_MARGIN, backgroundColor: tokens.systemBackground },
    children: [
      {
        type: 'Text',
        key: 'app-refusal-text',
        text: refusal,
        style: { color: tokens.label, fontSize: REFUSAL_FONT_SIZE, textAlign: 'center' },
      },
    ],
  };
}

/**
 * Framework-pipeline browser runtime (Track T7): instantiates an OpenPeachSDK Wasm app
 * via `instantiateSwiftWasmApp`, applies binary `CATransaction.commit()` buffers into
 * `SceneCommitApplier` for the Skia renderer (`computeLayout`), and forwards pointer/touch
 * events directly to the SDK's `op_dispatch_touch` export.
 */
export async function createBrowserFrameworkRuntime(
  options: BrowserFrameworkRuntimeOptions
) {
  leaveFrameworkPage();
  const bootStartMs =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  const sanitizedPreviewId = sanitizePreviewId(options.previewId || 'default') || 'default';

  let activePreset = toDevicePreset(options.device);
  let orientation: ScreenOrientation = options.orientation ?? 'portrait';
  let width = options.width ?? (orientation === 'portrait' ? activePreset.width : activePreset.height);
  let height = options.height ?? (orientation === 'portrait' ? activePreset.height : activePreset.width);
  let theme: ThemeEnvironment = normalizeThemeEnvironment({
    colorScheme: options.colorScheme,
    dynamicTypeScale: options.dynamicTypeScale,
  });

  let { resolveImageInfo } = options;
  // Read for every boot, so a reload and an HMR restart start the app like the first run did.
  const project = await fetchProjectManifest();
  if (project?.problem) showPageProblem(project.problem);
  const imageScales = project?.imageScales ?? {};
  // The page lists the project's images once, so it lacks those added while the app runs.
  if (Object.keys(imageScales).some((name) => !resolveImageInfo?.(name))) {
    const images = await loadPageImages(Object.keys(imageScales));
    if (images) resolveImageInfo = (name) => images.get(name);
  }
  const svgRasterizer = new SvgRasterizer();
  if (resolveImageInfo) {
    await Promise.all(Object.keys(imageScales).map((name) => svgRasterizer.load(resolveImageInfo(name)?.imageBase64)));
  }

  const deferredPackLoader =
    options.deferredPackLoader ??
    (options.deferredPackManifestUrl
      ? new DeferredPackLoader({
          manifestUrl: options.deferredPackManifestUrl,
          expectedManifestSha256: options.expectedDeferredPackManifestSha256,
        })
      : undefined);

  if (deferredPackLoader && typeof window !== 'undefined') {
    (window as any).__OPENPEACH_DEFERRED_PACK_LOADER__ = deferredPackLoader;
  }

  const audioEngine: OpenPeachWebAudioEngine =
    options.audioEngine ??
    (typeof window !== 'undefined' && (window as any).__openpeachAudio
      ? ((window as any).__openpeachAudio as OpenPeachWebAudioEngine)
      : createWebAudioEngine());

  if (typeof window !== 'undefined') {
    (window as any).__openpeachAudio = audioEngine;
  }

  const cModules = project?.hostsCModules ? await launchCModules() : null;
  const refusal = cModules && 'refusal' in cModules ? cModules.refusal : null;
  const requestFrame = options.requestFrame ?? requestPageFrame;
  let lastTickNeedsFrame = false;
  const wake = () => {
    lastTickNeedsFrame = true;
    requestFrame();
  };

  // Overlap Skia text measurer load/compile with SwiftWasm fetch/compile when loading by URL;
  // join both strictly before instantiation so every op_text_measure sees the Skia measurer.
  let preloadedWasmModule = options.wasmModule;
  let preloadedWasmBytes = options.wasmBytes;
  if (refusal === null && !preloadedWasmModule && !preloadedWasmBytes && options.wasmUrl) {
    const [, loaded] = await Promise.all([
      ensureBrowserSkiaTextMeasurer(),
      loadSwiftWasmWithCache({
        url: options.wasmUrl,
        expectedEtag: options.expectedEtag,
        expectedSha256: options.expectedSha256,
        revalidateEtag: options.revalidateEtag,
        cache:
          options.cache !== undefined
            ? options.cache
            : createIndexedDBWasmByteCache({ previewId: sanitizedPreviewId }),
      }),
    ]);
    preloadedWasmModule = loaded.module;
    preloadedWasmBytes = loaded.module ? undefined : loaded.bytes;
  } else {
    await ensureBrowserSkiaTextMeasurer();
  }

  const wasmHandle = await instantiateSwiftWasmApp({
    ...(refusal === null
      ? { wasmModule: preloadedWasmModule, wasmBytes: preloadedWasmBytes, url: options.wasmUrl }
      : { wasmBytes: EMPTY_APP_WASM }),
    cModuleTransport: cModules && 'transport' in cModules ? cModules.transport : undefined,
    onCModuleCallback: wake,
    previewId: sanitizedPreviewId,
    expectedEtag: options.expectedEtag,
    expectedSha256: options.expectedSha256,
    revalidateEtag: options.revalidateEtag,
    cache: options.cache,
    // UIImage(named:) reads which catalog images are templates from this file.
    files: { ...options.files, [TEMPLATE_IMAGES_FILE]: (project?.templateImages ?? []).join('\n') },
    // Without a resolver of the caller's own, the app's runtime maps the image ids it handed out.
    commitApplier:
      options.commitApplier ??
      (options.resolveImage ? new SceneCommitApplier({ resolveImage: options.resolveImage }) : undefined),
    device: activePreset,
    orientation,
    colorScheme: theme.colorScheme,
    clockNow: options.clockNow,
    resolveImageInfo:
      resolveImageInfo &&
      ((name) => {
        const info = resolveImageInfo(name);
        const scale = imageScales[name] ?? 1;
        return info && scale !== 1 ? { ...info, width: info.width / scale, height: info.height / scale, scale } : info;
      }),
    registerFont: options.registerFont,
    deferredPackLoader,
    hostImports: options.hostImports,
    // The core host writes metrics for the preset's id; this app must see the exact device instead.
    // This option is the one that hands a host import the instance's memory.
    swiftDataHost: {
      createWasmHostImports: (getMemoryU8) => ({
        op_screen_metrics: (outPtr: number): number => {
          const memory = getMemoryU8();
          const offset = outPtr >>> 0;
          if (offset + OP_SCREEN_METRICS.SIZE > memory.byteLength) {
            return OP_STATUS.INVALID;
          }
          writeScreenMetrics(
            new DataView(memory.buffer, memory.byteOffset, memory.byteLength),
            offset,
            screenMetricsFromDevicePreset(activePreset, {
              orientation,
              userInterfaceStyle: theme.colorScheme === 'dark' ? OP_STYLE.DARK : OP_STYLE.LIGHT,
            })
          );
          return OP_STATUS.OK;
        },
      }),
    },
    ...({
      onAudioCommand: (cmd: string | Record<string, unknown>) => audioEngine.handleCommand(cmd),
    } as Record<string, unknown>),
    launchArguments: options.launchArguments ?? project?.launchArguments ?? [],
  });

  const commitApplier = wasmHandle.getCommitApplier();
  const canvas = pageCanvas();
  const webViews = canvas && isWebViewApp(wasmHandle) ? hostWebViews(canvas, wasmHandle) : null;
  if (canvas) {
    const detachKeys = attachHardwareKeys(canvas, {
      key(phase, usage, modifiers, timestamp) {
        const isHandled = wasmHandle.dispatchKey(phase, usage, modifiers, timestamp) !== 0;
        wake();
        return isHandled;
      },
      insertText(text) {
        wasmHandle.insertText(text);
        wake();
      },
      deleteBackward() {
        wasmHandle.deleteBackward();
        wake();
      },
    });
    const detachWheel = attachWheel(
      canvas,
      () => ({ width, height }),
      (phase, x, y) => {
        const phases = { began: OP_TOUCH_PHASE.BEGAN, moved: OP_TOUCH_PHASE.MOVED, cancelled: OP_TOUCH_PHASE.CANCELLED };
        wasmHandle.dispatchTouch(phases[phase], x, y, clockNow(), WHEEL_TOUCH_ID);
        wake();
      }
    );
    leaveFrameworkPage = () => {
      detachKeys();
      detachWheel();
      webViews?.close();
      leaveFrameworkPage = () => {};
    };
  }

  function hostWebViews(canvas: HTMLCanvasElement, app: WebViewAppHandle): WebViewHost {
    return new WebViewHost({
      app: { poll: () => app.pollWebViews(), deliver: (events) => app.deliverWebViews(events), wake },
      preview: sanitizedPreviewId,
      colorScheme: theme.colorScheme,
      makeStage(picture) {
        const images = new Map<number, Uint8Array>();
        for (const name of Object.keys(imageScales)) {
          const info = resolveImageInfo?.(name);
          if (info?.id && info.imageBase64) images.set(info.id, base64ToBytes(info.imageBase64.replace(/^data:[^,]*,/, '')));
        }
        return new WebViewStage({ canvas, size: { width, height }, compositor: pageCompositor(), images, picture });
      },
    });
  }

  let frameNumber = 0;
  let lastLayoutTree: any = null;

  function runTick(frameClock?: Parameters<typeof wasmHandle.runLoopTick>[0]): boolean {
    const tickBits = Number(wasmHandle.runLoopTick(frameClock) ?? 0);
    lastTickNeedsFrame = (tickBits & OP_TICK.NEEDS_FRAME) !== 0;
    webViews?.pump();
    return lastTickNeedsFrame;
  }

  // Flush the initial run-loop turn so the SDK commits its first layer tree.
  runTick();

  const clockNow =
    options.clockNow ??
    (() =>
      (typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()) / 1000);

  function buildFrame(
    presentationTime?: number,
    needsFrame: boolean = lastTickNeedsFrame
  ): BrowserRenderResult {
    frameNumber += 1;
    const committedTree = commitApplier.toSceneInput(
      presentationTime !== undefined ? { time: presentationTime } : {}
    );
    const sceneInput: SceneNodeInput = committedTree ?? {
      type: 'View',
      key: 'framework-empty-root',
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width,
        height,
      },
      children: refusal === null ? [] : [refusalScene(refusal, theme.colorScheme, width, height)],
    };
    const laidOut = computeLayout(sceneInput, { x: 0, y: 0, width, height }, { theme });
    svgRasterizer.rasterizeScene(laidOut, Math.max(activePreset.scale, globalThis.devicePixelRatio ?? 1));
    lastLayoutTree = laidOut;
    const accessibilityTree = buildAccessibilityTree(laidOut);
    if (webViews) accessibilityTree?.children.push(...webViews.accessibility());
    const sceneHash = hashString(
      JSON.stringify({
        frameNumber,
        previewId: sanitizedPreviewId,
        sequence: commitApplier.sequence,
        layerCount: commitApplier.layerCount,
        width,
        height,
        orientation,
        colorScheme: theme.colorScheme,
        a11yCount: accessibilityTree?.children?.length ?? 0,
      })
    );

    return {
      target: 'swiftwasm-framework',
      screen: options.appName || 'framework',
      scene: webViews?.part(laidOut) ?? laidOut,
      accessibilityTree,
      frameNumber,
      sceneHash,
      needsFrame,
      state: {
        mode: 'framework',
        pipeline: 'framework',
        previewId: sanitizedPreviewId,
        appName: options.appName || 'framework',
        device: activePreset.id,
        orientation,
        theme,
        sequence: commitApplier.sequence,
        layerCount: commitApplier.layerCount,
        needsFrame,
        bootDurationMs: Number(
          (
            (typeof performance !== 'undefined' && typeof performance.now === 'function'
              ? performance.now()
              : Date.now()) - bootStartMs
          ).toFixed(2)
        ),
      },
    };
  }

  function dispatchTouchAndRender(
    phase: number,
    x: number,
    y: number,
    timestamp?: number,
    touchId = 1
  ): BrowserRenderResult {
    const t = timestamp ?? clockNow();
    wasmHandle.dispatchTouch(phase, x, y, t, touchId);
    const needs = runTick({ timestamp: t });
    return buildFrame(t, needs);
  }

  return {
    commitApplier,
    wasmHandle,
    deferredPackLoader,
    audioEngine,
    unlockAudio: () => audioEngine.unlock(),
    setAudioMuted: (muted: boolean) => audioEngine.setMuted(muted),
    isAudioMuted: () => audioEngine.isMuted(),
    getAudioLog: () => audioEngine.getLog(),
    async loadDeferredChunk(entryName: string): Promise<Uint8Array> {
      if (!deferredPackLoader) {
        throw new Error(
          `No DeferredPackLoader configured for runtime; cannot load deferred chunk "${entryName}".`
        );
      }
      return deferredPackLoader.fetchChunk(entryName);
    },
    bootTelemetry: wasmHandle.getBootTelemetry(),
    needsFrame: () => lastTickNeedsFrame,
    getInteractiveRects: () => collectInteractiveRects(lastLayoutTree),
    getSnapshot(presentationTime?: number): BrowserRenderResult {
      return buildFrame(presentationTime, lastTickNeedsFrame);
    },
    tick(timestamp?: number): BrowserRenderResult {
      const t = timestamp ?? clockNow();
      const needs = runTick({ timestamp: t });
      return buildFrame(t, needs);
    },
    dispatchTouch: dispatchTouchAndRender,
    pointerDown(x: number, y: number, touchId = 1, timestamp?: number): BrowserRenderResult {
      return dispatchTouchAndRender(OP_TOUCH_PHASE.BEGAN, x, y, timestamp, touchId);
    },
    pointerMove(x: number, y: number, touchId = 1, timestamp?: number): BrowserRenderResult {
      return dispatchTouchAndRender(OP_TOUCH_PHASE.MOVED, x, y, timestamp, touchId);
    },
    pointerUp(x: number, y: number, touchId = 1, timestamp?: number): BrowserRenderResult {
      return dispatchTouchAndRender(OP_TOUCH_PHASE.ENDED, x, y, timestamp, touchId);
    },
    pointerCancel(x: number, y: number, touchId = 1, timestamp?: number): BrowserRenderResult {
      return dispatchTouchAndRender(OP_TOUCH_PHASE.CANCELLED, x, y, timestamp, touchId);
    },
    tap(x: number, y: number, touchId = 1): BrowserRenderResult {
      const t = clockNow();
      wasmHandle.dispatchTouch(OP_TOUCH_PHASE.BEGAN, x, y, t, touchId);
      wasmHandle.dispatchTouch(OP_TOUCH_PHASE.ENDED, x, y, t + 0.016, touchId);
      const needs = runTick({ timestamp: t + 0.016 });
      return buildFrame(t + 0.016, needs);
    },
    dispatchKey(phase: number, keyCode: number, modifiers = 0, timestamp?: number): BrowserRenderResult {
      const t = timestamp ?? clockNow();
      wasmHandle.dispatchKey(phase, keyCode, modifiers, t);
      const needs = runTick({ timestamp: t });
      return buildFrame(t, needs);
    },
    insertText(text: string): BrowserRenderResult {
      wasmHandle.insertText(text);
      const needs = runTick();
      return buildFrame(undefined, needs);
    },
    deleteBackward(): BrowserRenderResult {
      wasmHandle.deleteBackward();
      const needs = runTick();
      return buildFrame(undefined, needs);
    },
    setDevice(
      nextDevice: DevicePresetId | DevicePreset,
      nextOrientation?: ScreenOrientation
    ): BrowserRenderResult {
      activePreset = toDevicePreset(nextDevice);
      if (nextOrientation !== undefined) {
        orientation = nextOrientation;
      } else {
        // The page's button for turning the device sets the device again and says only in its own state how it is held.
        const held = pageOrientation();
        if (held && (held === 'landscape') !== (orientation !== 'portrait')) {
          orientation = held === 'landscape' ? 'landscapeRight' : 'portrait';
        }
      }
      width = orientation === 'portrait' ? activePreset.width : activePreset.height;
      height = orientation === 'portrait' ? activePreset.height : activePreset.width;
      webViews?.forStage((stage) => stage.setSize(width, height));
      wasmHandle.setScreenConfig({ device: activePreset, orientation, colorScheme: theme.colorScheme });
      const needs = runTick();
      return buildFrame(undefined, needs);
    },
    setOrientation(nextOrientation: ScreenOrientation): BrowserRenderResult {
      orientation = nextOrientation;
      width = orientation === 'portrait' ? activePreset.width : activePreset.height;
      height = orientation === 'portrait' ? activePreset.height : activePreset.width;
      webViews?.forStage((stage) => stage.setSize(width, height));
      wasmHandle.setScreenConfig({ device: activePreset, orientation, colorScheme: theme.colorScheme });
      const needs = runTick();
      return buildFrame(undefined, needs);
    },
    setTheme(patch: { colorScheme?: ColorScheme; dynamicTypeScale?: number }): BrowserRenderResult {
      theme = normalizeThemeEnvironment({
        colorScheme: patch.colorScheme ?? theme.colorScheme,
        dynamicTypeScale: patch.dynamicTypeScale ?? theme.dynamicTypeScale,
      });
      webViews?.setColorScheme(theme.colorScheme);
      wasmHandle.setScreenConfig({ device: activePreset, orientation, colorScheme: theme.colorScheme });
      const needs = runTick();
      return buildFrame(undefined, needs);
    },
  };
}

export interface MountStudioRemoteConsoleOptions extends MountNativeBuildStudioOptions {
  previewHubController?: PreviewHubController;
  previewHubAutoLoad?: boolean;
  githubClient?: GitHubDispatchClient;
  githubOAuthConfig?: GitHubOAuthConsoleConfig | null;
  defaultWorkflowId?: string;
  defaultRef?: string;
  defaultDevice?: string;
  defaultBackend?: string;
}

export interface MountedStudioRemoteConsole {
  nativeBuildStudio: MountedNativeBuildStudio;
  previewHub: MountedPreviewHub | null;
  githubDispatch: MountedGitHubDispatchPanel | null;
  setPreviewHubOpen: (open: boolean) => void;
  dispose: () => void;
}

/**
 * Mounts Native Build Studio, Preview Hub (`#preview-hub-drawer`), and
 * GitHub Actions Dispatch (`#native-gh-dispatch-root`) with 3-way right-rail
 * mutual exclusion across Mock Controls, Native Build, and Preview Hub drawers.
 */
export function mountStudioRemoteConsole(
  options: MountStudioRemoteConsoleOptions = {}
): MountedStudioRemoteConsole {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const nativeBuildStudio = mountNativeBuildStudio(options);
  const cleanups: Array<() => void> = [];

  if (!doc) {
    return {
      nativeBuildStudio,
      previewHub: null,
      githubDispatch: null,
      setPreviewHubOpen: () => {},
      dispose: () => nativeBuildStudio.dispose(),
    };
  }

  const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    doc.getElementById(id) as T | null;

  const on = (el: EventTarget | null, type: string, handler: EventListener) => {
    if (!el) return;
    el.addEventListener(type, handler);
    cleanups.push(() => el.removeEventListener(type, handler));
  };

  const mockPanelEl = byId('mock-control-panel');
  const btnToggleMockEl = byId('btn-toggle-mock-panel');
  const btnToggleNativeEl = byId('btn-toggle-native-build');
  const previewDrawerEl = byId('preview-hub-drawer');
  const previewRootEl = byId('preview-hub-root');
  const btnTogglePreviewEl = byId<HTMLButtonElement>('btn-toggle-preview-hub');
  const btnClosePreviewEl = byId<HTMLButtonElement>('btn-close-preview-hub');

  let previewDrawerOpen = false;
  const setPreviewHubOpen = (open: boolean): void => {
    previewDrawerOpen = open;
    if (previewDrawerEl) {
      previewDrawerEl.classList.toggle('open', open);
      previewDrawerEl.setAttribute('aria-hidden', open ? 'false' : 'true');
    }
    if (btnTogglePreviewEl) {
      btnTogglePreviewEl.classList.toggle('active', open);
      btnTogglePreviewEl.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if (open) {
      // Mutual exclusion: close Mock Controls and Native Build drawers
      nativeBuildStudio.controller.setDrawerOpen(false);
      if (mockPanelEl?.classList.contains('open')) {
        mockPanelEl.classList.remove('open');
        mockPanelEl.setAttribute('aria-hidden', 'true');
        btnToggleMockEl?.classList.remove('active');
        btnToggleMockEl?.setAttribute('aria-expanded', 'false');
      }
    }
  };

  // Mutual exclusion: opening Mock Controls or Native Build closes Preview Hub
  on(btnToggleMockEl, 'click', () => {
    if (previewDrawerOpen) {
      setPreviewHubOpen(false);
    }
    if (mockPanelEl?.classList.contains('open')) {
      nativeBuildStudio.controller.setDrawerOpen(false);
    }
  });

  on(btnToggleNativeEl, 'click', () => {
    if (previewDrawerOpen) {
      setPreviewHubOpen(false);
    }
  });

  on(btnTogglePreviewEl, 'click', (ev) => {
    ev.stopPropagation();
    setPreviewHubOpen(!previewDrawerOpen);
  });

  on(btnClosePreviewEl, 'click', () => {
    setPreviewHubOpen(false);
  });

  on(doc, 'keydown', (ev) => {
    const ke = ev as KeyboardEvent;
    if (ke.key === 'Escape' && previewDrawerOpen) {
      setPreviewHubOpen(false);
    }
  });

  on(doc, 'click', (ev) => {
    if (!previewDrawerOpen || !previewDrawerEl) return;
    const target = ev.target as Node | null;
    if (
      target &&
      !previewDrawerEl.contains(target) &&
      !(btnTogglePreviewEl && btnTogglePreviewEl.contains(target))
    ) {
      setPreviewHubOpen(false);
    }
  });

  let previewHub: MountedPreviewHub | null = null;
  if (previewRootEl) {
    const previewController = options.previewHubController ?? new PreviewHubController();
    const syncPreviewButtonVisibility = (state: PreviewHubState) => {
      if (btnTogglePreviewEl) {
        btnTogglePreviewEl.hidden = !state.available;
      }
      if (!state.available && previewDrawerOpen) {
        setPreviewHubOpen(false);
      }
    };
    const unsubPreview = previewController.subscribe(syncPreviewButtonVisibility);
    cleanups.push(unsubPreview);

    previewHub = mountPreviewHub({
      controller: previewController,
      root: previewRootEl,
      doc,
      autoLoad: options.previewHubAutoLoad ?? true,
    });
    syncPreviewButtonVisibility(previewController.getState());
  }

  let githubDispatch: MountedGitHubDispatchPanel | null = null;
  let recentRunsRequestSerial = 0;
  const ghDispatchRootEl = byId('native-gh-dispatch-root');
  if (ghDispatchRootEl) {
    const githubClient = options.githubClient ?? new GitHubDispatchClient();
    githubDispatch = mountGitHubDispatchPanel({
      client: githubClient,
      root: ghDispatchRootEl,
      doc,
      oauthConfig: options.githubOAuthConfig,
      defaultWorkflowId: options.defaultWorkflowId,
      defaultRef: options.defaultRef,
      defaultDevice: options.defaultDevice,
      defaultBackend: options.defaultBackend,
      onDispatched: (result) => {
        const serial = ++recentRunsRequestSerial;
        void githubClient
          .listRecentRuns({
            owner: result.owner,
            repo: result.repo,
            workflowId: result.workflowId,
            perPage: 5,
          })
          .then((runs) => {
            if (serial !== recentRunsRequestSerial || !githubClient.hasToken()) return;
            githubDispatch?.renderRuns(runs);
          })
          .catch(() => {});
      },
    });
    githubDispatch.elements.dispatchButton.textContent = 'Trigger CI Build';
    on(githubDispatch.elements.disconnectButton, 'click', () => {
      recentRunsRequestSerial += 1;
    });
  }

  return {
    nativeBuildStudio,
    previewHub,
    githubDispatch,
    setPreviewHubOpen,
    dispose: () => {
      recentRunsRequestSerial += 1;
      for (const fn of cleanups) {
        fn();
      }
      previewHub?.unmount();
      githubDispatch?.unmount();
      nativeBuildStudio.dispose();
    },
  };
}

// Expose globally for `packages/web/public/index.html`
if (typeof window !== 'undefined') {
  (window as any).OpenPeachBrowserRuntime = {
    syncVideoSurfaceOverlays,
    FocusManager,
    GestureRecognizer,
    DEFAULT_DEVICE_PRESET_ID,
    DEVICE_PRESETS,
    VALID_DEVICE_PRESET_IDS,
    listDevicePresets,
    resolveDevicePreset,
    resolveDevicePresetWithOptions,
    DEFAULT_DEVICE_SETTINGS,
    DeviceSettingsStore,
    toEffectiveThemeEnvironment,
    createA11yDomMirror,
    installGlobalA11yMirrorHandle,
    createTestBridge,
    installOpenPeachTestBridge,
    BUILTIN_WEBGPU_PIPELINE_DESCRIPTORS,
    LiquidGlassSpringLens,
    RetainedLayerTexturePool,
    WebGpuCompositor,
    GpuPipelinePrecompiler,
    evaluateSdfContinuousRoundedRect,
    resolveBrowserCompositorBackend,
    SymbolLibraryRegistry,
    generateSymbolReplacementSnippet,
    computeDynamicTileFps,
    mountCanvasBoard,
    OPENPEACH_SIMULATOR_TAG,
    buildEmbedIframeSrc,
    createOpenPeachSimulatorClass,
    defineOpenPeachSimulatorElement,
    validateEmbedConfig,
    AgentDevtoolController,
    captureCroppedNodeScreenshot,
    createHttpAgentDevtoolTransport,
    formatInspectedNodeContext,
    mountAgentDevtoolPanel,
    CanvasBoardController,
    AgentCursorController,
    ThreeDStageController,
    TouchIndicatorController,
    applyThreeDStageModePatch,
    applyThreeDStageToElement,
    CUPERTINO_SYMBOLS,
    MATERIAL_SYMBOLS,
    renderCanvasBoardSvg,
    renderAgentCursorSvg,
    renderTouchIndicatorsSvg,
    WorkerOrchestrator,
    detectSharedArrayBufferSupport,
    probeWebGpuGraphiteSupport,
    buildDeviceStatusBar,
    buildDeviceChromeOverlay,
    buildHomeIndicator,
    createBrowserKeyboardBridge,
    createBrowserLandmarksRuntime,
    createBrowserStickerSmashRuntime,
    createBrowserC1ShowcaseRuntime,
    createBrowserC3DemoRuntime,
    createBrowserReactNativeAppRuntime,
    createBrowserFrameworkRuntime,
    createWebAudioEngine,
    createStaticSwiftWasmHostImports,
    createBrowserScrollController,
    createIndexedDBWasmByteCache,
    loadSwiftWasmWithCache,
    DeferredPackLoader,
    createDeferredPackLoader,
    DeferredPackVersionMismatchError,
    DeferredPackIntegrityError,
    DeferredPackRangeError,
    computeBrowserSha256Hex,
    WASM_CACHE_DB_NAME,
    WASM_CACHE_STORE_NAME,
    MockPanelController,
    createMockPanelController,
    mountMockControlPanel,
    DaemonClient,
    DaemonRequestError,
    DirectWorkerClient,
    createDaemonClient,
    createDirectWorkerClient,
    detectDaemonConfig,
    readNdjsonStream,
    DAEMON_STORAGE_KEYS,
    NativeBuildController,
    createNativeBuildController,
    mountNativeBuildStudio,
    resolveEffectiveBackendPreview,
    NATIVE_BUILD_STEPS,
    PreviewHubController,
    mountPreviewHub,
    resolveManifestUrl,
    filterPreviewEntries,
    validatePreviewNavigationUrl,
    GitHubDispatchClient,
    mountGitHubDispatchPanel,
    resolveGitHubOAuthConfig,
    validateGitHubHtmlUrl,
    mountStudioRemoteConsole,
    mountIosStudioPanel,
    openStudioAccess,
    LivePreview,
    LatestFrameQueue,
    SceneDeltaEncoder,
    compactDamageRects,
    readImageDimensionsFromBytes: encodedImageSize,
    encodePreviewImage,
    GPS_PRESETS,
    NETWORK_PRESETS,
    SENSOR_PRESETS,
    BLE_PRESET_PERIPHERALS,
    MOCK_IMAGE_SAMPLES,
    validateDeepLinkUrl,
    mockBridgeBus,
    resetMockBridgeBus,
    ExpoLocation,
    ExpoImagePicker,
    Linking,
    AsyncStorage,
    SecureStore,
    clampDynamicTypeScale,
    getThemeTokens,
    LIGHT_THEME_TOKENS,
    DARK_THEME_TOKENS,
    DEVICE_TOOLBAR_PRESETS,
    DESKTOP_TOOLBAR_PRESETS,
    isDesktopDevicePreset,
    resolveDesktopToolbarPreset,
    resolveToolbarPreset,
    getOrientedPreset,
    hitTestSceneTree,
    FrameTimeTracker,
    generateQrSvg,
    buildCaptureFilename,
    lastBootTelemetry: null,
  };
}
