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

import {
  buildAccessibilityTree,
  computeLayout,
  hitTest,
  type SceneNode,
} from '../../core/src/scene.ts';
import { FocusManager, findNodeByFocusKey, findNodeKeyInTree, isFocusableNode } from '../../core/src/focus-manager.ts';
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
  type DevicePreset,
  type DevicePresetId,
} from '../../core/src/device-presets.ts';
import {
  NavigationStackController,
  TabViewController,
  type NavigationRoute,
  type TabDefinition,
} from '../../core/src/overlay-stack.ts';
import {
  lowerSwiftUIScene,
  type SwiftUIScenePayload,
} from '../../core/src/swiftui-engine.ts';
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
  instantiateSwiftWasmLandmarks,
  loadSwiftWasmWithCache,
  WASM_CACHE_DB_NAME,
  WASM_CACHE_STORE_NAME,
  type SwiftWasmBootTelemetry,
  type SwiftWasmLandmarksHandle,
  type WasmByteCacheStore,
} from '../../core/src/swiftwasm-runtime.ts';
import {
  ExpoImagePicker,
  ExpoLocation,
  Linking,
  mockBridgeBus,
  resetMockBridgeBus,
  type BridgePermissionKey,
} from '../../react-native/src/bridges/expo-core.ts';
import {
  createMockPanelController,
  GPS_PRESETS,
  MOCK_IMAGE_SAMPLES,
  MockPanelController,
  validateDeepLinkUrl,
  type MockPanelState,
} from './mock-panel-controller.ts';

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
  target: 'landmarks-wasm' | 'stickersmash-rn' | 'c1-showcase';
  screen: string;
  scene: any;
  accessibilityTree: any;
  frameNumber: number;
  sceneHash: string;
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
  const inside = x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
  if (inside) {
    out.push(node);
  }
  if (Array.isArray(node.children)) {
    for (const ch of node.children) {
      collectHitPath(ch, x, y, out);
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
    viewportSize: options.viewportSize ?? 874,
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
      state = {
        ...state,
        velocity: releaseVelocity,
        settled: false,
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

export async function createBrowserLandmarksRuntime(options?: {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  wasmUrl?: string;
  expectedEtag?: string | null;
  cache?: WasmByteCacheStore | null;
  revalidateEtag?: boolean;
  colorScheme?: ColorScheme;
  dynamicTypeScale?: number;
}) {
  const bootStartMs =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  let activePreset = resolveDevicePreset(options?.device);
  let width = options?.width ?? activePreset.width;
  let height = options?.height ?? activePreset.height;
  const wasmUrl = options?.wasmUrl ?? '/openpeach_landmarks.wasm';
  const wasmCache = options?.cache !== undefined ? options.cache : createIndexedDBWasmByteCache();

  const [loadedWasm, dataResp] = await Promise.all([
    loadSwiftWasmWithCache({
      url: wasmUrl,
      expectedEtag: options?.expectedEtag,
      cache: wasmCache,
      revalidateEtag: options?.revalidateEtag ?? true,
    }),
    fetch('/assets/landmarks/landmarkData.json'),
  ]);
  if (!dataResp.ok) {
    throw new Error(`Failed to fetch /assets/landmarks/landmarkData.json (HTTP ${dataResp.status})`);
  }

  const landmarkJsonText = await dataResp.text();
  const landmarks: LandmarkRecord[] = JSON.parse(landmarkJsonText);
  const landmarkByName = new Map<string, LandmarkRecord>();
  const landmarkById = new Map<number, LandmarkRecord>();
  for (const lm of landmarks) {
    landmarkByName.set(lm.name, lm);
    landmarkById.set(lm.id, lm);
  }

  // Preload all landmark images in parallel with SwiftWasm instantiation
  const imageCache = new Map<string, string>();
  const instStartMs =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

  const [wasmHandle] = await Promise.all([
    instantiateSwiftWasmLandmarks({
      wasmModule: loadedWasm.module,
      wasmBytes: loadedWasm.module ? undefined : loadedWasm.bytes,
      files: { 'landmarkData.json': landmarkJsonText },
    }),
    Promise.all(
      landmarks.map(async (lm) => {
        const url = `/assets/landmarks/images/${lm.imageName}.jpg`;
        const dataUrl = await fetchAsDataUrl(url);
        if (dataUrl) {
          imageCache.set(lm.imageName, dataUrl);
          imageCache.set(url, dataUrl);
        }
      })
    ),
  ]);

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
  let lastPayload: SwiftUIScenePayload = wasmHandle.render();
  let lastLayoutTree: any = null;
  const interactionLog: Array<{ action: string; detail: string; screen: string; ts: number }> = [];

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
    const lowered = lowerSwiftUIScene(payload, {
      width,
      height,
      colorScheme: theme.colorScheme,
      dynamicTypeScale: theme.dynamicTypeScale,
      resolveImage: (imageName: string) => {
        const dataUrl = imageCache.get(imageName);
        if (!dataUrl) return null;
        return {
          imagePath: imageName,
          naturalWidth: 300,
          naturalHeight: 300,
        };
      },
    });

    // Apply scroll offset to list card or detail scroll content
    if (scrollY !== 0) {
      const scrollTarget =
        findNodeByTestID(lowered, 'landmarks-list-card-wrapper') ||
        findNodeByTestID(lowered, 'detail-content-vstack');
      if (scrollTarget) {
        scrollTarget.presentationTransform = {
          ...(scrollTarget.presentationTransform || {}),
          translateY: -scrollY,
        };
      }
    }

    const hydrated = hydrateBrowserImages(lowered, imageCache);
    const laidOut = computeLayout(hydrated, { x: 0, y: 0, width, height }, { theme });
    lastLayoutTree = laidOut;
    const accessibilityTree = buildAccessibilityTree(laidOut);
    const sceneHash = hashString(
      JSON.stringify({
        screen: payload.screen,
        fav: wasmHandle.isFavoritesOnly(),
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
      screen: payload.screen || 'list',
      scene: laidOut,
      accessibilityTree,
      frameNumber,
      sceneHash,
      state: {
        runtime: 'swift-6.4.3-wasm-browser',
        screen: payload.screen || 'list',
        isFavoritesOnly: wasmHandle.isFavoritesOnly(),
        currentScreenId: wasmHandle.currentScreenId(),
        visibleRowCount: countVisibleRows(laidOut),
        scrollY,
        theme: { ...theme },
        bootTelemetry: { ...bootTelemetry },
        interactionLog: interactionLog.slice(-12),
      },
    };
  }

  function countVisibleRows(tree: any): number {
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
      return buildFrame(lastPayload);
    },
    render(): BrowserRenderResult {
      return buildFrame(wasmHandle.render());
    },
    toggleFavorites(): BrowserRenderResult {
      scrollController.reset(0);
      scrollY = 0;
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
      const payload = wasmHandle.selectLandmark(id);
      const lm = landmarkById.get(id);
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
      scrollController.handleTouchStart(y, timestampMs);
    },
    handleTouchMove(y: number, timestampMs?: number): BrowserRenderResult {
      const st = scrollController.handleTouchMove(y, timestampMs);
      scrollY = st.offset;
      return buildFrame(lastPayload);
    },
    handleTouchEnd(timestampMs?: number): BrowserRenderResult {
      const st = scrollController.handleTouchEnd(timestampMs);
      scrollY = st.offset;
      return buildFrame(lastPayload);
    },
    stepScroll(dtMs = 16.6667): BrowserRenderResult | null {
      const before = scrollController.getState();
      if (before.settled || before.dragging) return null;
      const after = scrollController.step(dtMs);
      scrollY = after.offset;
      return buildFrame(lastPayload);
    },
    isScrolling(): boolean {
      const st = scrollController.getState();
      return !st.settled && !st.dragging;
    },
    handleTap(x: number, y: number): BrowserRenderResult | null {
      if (!lastLayoutTree) return null;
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
          return this.toggleFavorites();
        }

        if (
          tid === 'detail-back-button' ||
          tid === 'detail-back-button-wrapper' ||
          tid === 'detail-back-chevron'
        ) {
          return this.navigateBack();
        }

        if (tid.startsWith('landmark-row-')) {
          const name = extractFirstText(hit);
          if (name && landmarkByName.has(name)) {
            return this.selectLandmark(landmarkByName.get(name)!.id);
          }
        }
      }
      return null;
    },
    getInteractiveRects,
    setDevice(nextDevice: DevicePresetId | DevicePreset): BrowserRenderResult {
      activePreset = resolveDevicePreset(nextDevice);
      width = activePreset.width;
      height = activePreset.height;
      scrollController.setBounds(scrollController.getState().maxScroll, height);
      return buildFrame(lastPayload);
    },
    getDevice(): DevicePreset {
      return activePreset;
    },
    getState() {
      return {
        runtime: 'swift-6.4.3-wasm-browser',
        device: activePreset.id,
        safeArea: activePreset.safeArea,
        screen: lastPayload.screen || 'list',
        isFavoritesOnly: wasmHandle.isFavoritesOnly(),
        currentScreenId: wasmHandle.currentScreenId(),
        visibleRowCount: lastLayoutTree ? countVisibleRows(lastLayoutTree) : 0,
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
  let activePreset = resolveDevicePreset(options?.device);
  let width = options?.width ?? activePreset.width;
  let height = options?.height ?? activePreset.height;
  let theme: ThemeEnvironment = normalizeThemeEnvironment({
    colorScheme: options?.colorScheme,
    dynamicTypeScale: options?.dynamicTypeScale,
  });

  const [bgDataUrl, emoji1, emoji2, emoji3] = await Promise.all([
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

    const imageContainer: SceneNode = {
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

    const footerChildren: SceneNode[] = !showAppOptions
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

    const modalNode: SceneNode | null = isModalVisible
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

    const root: SceneNode = {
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
      activePreset = resolveDevicePreset(nextDevice);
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
  let activePreset = resolveDevicePreset(options?.device);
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

  function buildExploreContent(): SceneNode {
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
                    } as SceneNode,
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

    const listChildren: SceneNode[] = [];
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
        } as SceneNode,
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
              presentationTransform: {
                translateX: 0,
                translateY: -scrollY,
                scale: 1,
                opacity: 1,
              },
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

  function buildGesturesContent(): SceneNode {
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

  function buildProfileContent(): SceneNode {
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

    const navBar: SceneNode = {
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

    const overlays: SceneNode[] = [];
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
        }) as unknown as SceneNode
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
        }) as unknown as SceneNode
      );
    }

    const statusBarStyle = getStatusBarStyleForColorScheme(theme.colorScheme);
    const statusBarNodes: SceneNode[] =
      activePreset.id === 'iphone-17-pro'
        ? [
            buildIOSStatusBar({
              width,
              style: statusBarStyle,
              colorScheme: theme.colorScheme,
            }) as unknown as SceneNode,
            buildDynamicIsland({ width }) as unknown as SceneNode,
            buildHomeIndicator({
              device: activePreset,
              width,
              height,
              style: statusBarStyle,
            }) as unknown as SceneNode,
          ]
        : [
            {
              type: 'View',
              testID: 'device-safe-area-top',
              style: { width, height: statusBarHeight },
            } as unknown as SceneNode,
            ...(buildDeviceChromeOverlay({
              device: activePreset,
              width,
              height,
              style: statusBarStyle,
              includeCutout: true,
              includeHomeIndicator: true,
            }) as unknown as SceneNode[]),
          ];

    const root: SceneNode = {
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
          style: {
            width,
            height: Math.max(200, height - statusBarHeight - navBarHeight - IOS_TAB_BAR_HEIGHT),
            overflow: 'hidden',
          },
          children: [bodyNode],
        },
        tabBar as unknown as SceneNode,
        ...overlays,
      ],
    };

    const laidOut = computeLayout(root, { x: 0, y: 0, width, height }, { theme });
    focusManager.syncNodeFocusProps(laidOut);
    lastLayoutTree = laidOut;
    const accessibilityTree = buildAccessibilityTree(laidOut);
    const sceneHash = hashString(
      JSON.stringify({
        activeTabId,
        navDepth: nav.depth,
        searchText,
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
        scrollY: Math.round(scrollY),
        virtualRenderedCount,
        virtualTotalCount,
        modalOpen,
        alertOpen,
        backgroundTapCount,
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
      modalOpen = false;
      focusManager.blur(currentFocused);
      return buildScene();
    }
    if (hitHasId('c1-alert-dialog-backdrop') || hitHasId('ios-alert-btn-0') || hitHasId('ios-alert-btn-1')) {
      alertOpen = false;
      focusManager.blur(currentFocused);
      return buildScene();
    }
    if (modalOpen || alertOpen) {
      for (const n of hitAncestors) {
        if (typeof n.onPress === 'function') {
          n.onPress({ x, y, frameNumber });
          return buildScene();
        }
      }
      return buildScene();
    }

    if (hitHasId('c1-search-input')) {
      backgroundTapCount += 1;
      const inputNode = findNodeByTestID(lastLayoutTree, 'c1-search-input');
      if (inputNode && isFocusableNode(inputNode)) {
        const key = findNodeKeyInTree(lastLayoutTree, inputNode) ?? undefined;
        focusManager.focus(inputNode, key, Date.now(), currentFocused);
      }
      return buildScene();
    }

    focusManager.blur(currentFocused);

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
        scrollController.handleTouchStart(y, timestampMs);
      }
      if (activePointerHitTestID) {
        gestureRecognizer.pointerDown(x, y, timestampMs);
      }
      return null;
    },
    handlePointerMove(x: number, y: number, timestampMs = Date.now()): BrowserRenderResult | null {
      if (pointerDownOnList) {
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
        const st = scrollController.handleTouchEnd(timestampMs);
        scrollY = st.offset;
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
      if (before.settled || before.dragging) return null;
      const after = scrollController.step(dtMs);
      scrollY = after.offset;
      return buildScene();
    },
    getInteractiveRects,
    setDevice(nextDevice: DevicePresetId | DevicePreset): BrowserRenderResult {
      activePreset = resolveDevicePreset(nextDevice);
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
        longPressCount,
        lastSwipeDirection,
        theme: { ...theme },
      };
    },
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

  // Wire permission toggle buttons
  if (permsContainer) {
    permsContainer.querySelectorAll<HTMLButtonElement>('[data-mock-perm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.mockPerm as BridgePermissionKey | undefined;
        if (key === 'location' || key === 'camera' || key === 'mediaLibrary') {
          controller.togglePermission(key);
        }
      });
    });
  }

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

// Expose globally for `packages/web/public/index.html`
if (typeof window !== 'undefined') {
  (window as any).OpenPeachBrowserRuntime = {
    FocusManager,
    GestureRecognizer,
    DEFAULT_DEVICE_PRESET_ID,
    DEVICE_PRESETS,
    VALID_DEVICE_PRESET_IDS,
    listDevicePresets,
    resolveDevicePreset,
    buildDeviceStatusBar,
    buildDeviceChromeOverlay,
    buildHomeIndicator,
    createBrowserKeyboardBridge,
    createBrowserLandmarksRuntime,
    createBrowserStickerSmashRuntime,
    createBrowserC1ShowcaseRuntime,
    createBrowserScrollController,
    createIndexedDBWasmByteCache,
    loadSwiftWasmWithCache,
    WASM_CACHE_DB_NAME,
    WASM_CACHE_STORE_NAME,
    MockPanelController,
    createMockPanelController,
    mountMockControlPanel,
    GPS_PRESETS,
    MOCK_IMAGE_SAMPLES,
    validateDeepLinkUrl,
    mockBridgeBus,
    resetMockBridgeBus,
    ExpoLocation,
    ExpoImagePicker,
    Linking,
    clampDynamicTypeScale,
    getThemeTokens,
    LIGHT_THEME_TOKENS,
    DARK_THEME_TOKENS,
    lastBootTelemetry: null,
  };
}
