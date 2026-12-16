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
  type SceneNode,
} from '../../core/src/scene.ts';
import { FocusManager } from '../../core/src/focus-manager.ts';
import {
  applyRubberBandDrag,
  stepScrollMomentum,
  type ScrollMomentumState,
  type ScrollPhysicsConfig,
} from '../../core/src/scroll-physics.ts';
import { buildIOSStatusBar, SF_SYMBOLS } from '../../core/src/ios-chrome.ts';
import {
  lowerSwiftUIScene,
  type SwiftUIScenePayload,
} from '../../core/src/swiftui-engine.ts';
import {
  instantiateSwiftWasmLandmarks,
  type SwiftWasmLandmarksHandle,
} from '../../core/src/swiftwasm-runtime.ts';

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
  target: 'landmarks-wasm' | 'stickersmash-rn';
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
  width?: number;
  height?: number;
}) {
  const width = options?.width ?? 402;
  const height = options?.height ?? 874;

  const [wasmResp, dataResp] = await Promise.all([
    fetch('/openpeach_landmarks.wasm'),
    fetch('/assets/landmarks/landmarkData.json'),
  ]);
  if (!wasmResp.ok) {
    throw new Error(`Failed to fetch /openpeach_landmarks.wasm (HTTP ${wasmResp.status})`);
  }
  if (!dataResp.ok) {
    throw new Error(`Failed to fetch /assets/landmarks/landmarkData.json (HTTP ${dataResp.status})`);
  }

  const wasmBytes = new Uint8Array(await wasmResp.arrayBuffer());
  const landmarkJsonText = await dataResp.text();
  const landmarks: LandmarkRecord[] = JSON.parse(landmarkJsonText);
  const landmarkByName = new Map<string, LandmarkRecord>();
  const landmarkById = new Map<number, LandmarkRecord>();
  for (const lm of landmarks) {
    landmarkByName.set(lm.name, lm);
    landmarkById.set(lm.id, lm);
  }

  // Preload all landmark images as base64 data URIs so CanvasKit worker draws crisp photos immediately
  const imageCache = new Map<string, string>();
  await Promise.all(
    landmarks.map(async (lm) => {
      const url = `/assets/landmarks/images/${lm.imageName}.jpg`;
      const dataUrl = await fetchAsDataUrl(url);
      if (dataUrl) {
        imageCache.set(lm.imageName, dataUrl);
        imageCache.set(url, dataUrl);
      }
    })
  );

  // Instantiate unmodified SwiftUI-Landmarks Swift 6.4.3 Wasm directly in browser!
  const wasmHandle: SwiftWasmLandmarksHandle = await instantiateSwiftWasmLandmarks({
    wasmBytes,
    files: { 'landmarkData.json': landmarkJsonText },
  });

  let frameNumber = 0;
  const scrollController = createBrowserScrollController({
    minScroll: 0,
    maxScroll: 480,
    viewportSize: height,
  });
  let scrollY = 0;
  let lastPayload: SwiftUIScenePayload = wasmHandle.render();
  let lastLayoutTree: any = null;
  const interactionLog: Array<{ action: string; detail: string; screen: string; ts: number }> = [];

  function buildFrame(payload: SwiftUIScenePayload): BrowserRenderResult {
    lastPayload = payload;
    frameNumber += 1;
    const lowered = lowerSwiftUIScene(payload, {
      width,
      height,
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
    const laidOut = computeLayout(hydrated, { x: 0, y: 0, width, height });
    lastLayoutTree = laidOut;
    const accessibilityTree = buildAccessibilityTree(laidOut);
    const sceneHash = hashString(
      JSON.stringify({
        screen: payload.screen,
        fav: wasmHandle.isFavoritesOnly(),
        scrollY,
        a11yCount: accessibilityTree?.children?.length ?? 0,
      })
    );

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
    getState() {
      return {
        runtime: 'swift-6.4.3-wasm-browser',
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
  width?: number;
  height?: number;
}) {
  const width = options?.width ?? 402;
  const height = options?.height ?? 874;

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
        buildIOSStatusBar({ width, style: 'light' }),
        { type: 'View', testID: 'stickersmash-top-spacer', style: { width, height: 88 } },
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
    getState() {
      return {
        runtime: 'rn-stickersmash-browser',
        showAppOptions,
        isModalVisible,
        selectedPhotoLabel,
        hasPickedEmoji: Boolean(pickedEmoji),
        savedCount,
        bridgeCallCount: bridgeCalls.length,
        bridgeCalls: bridgeCalls.slice(-10),
      };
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

// Expose globally for `packages/web/public/index.html`
if (typeof window !== 'undefined') {
  (window as any).OpenPeachBrowserRuntime = {
    FocusManager,
    createBrowserKeyboardBridge,
    createBrowserLandmarksRuntime,
    createBrowserStickerSmashRuntime,
    createBrowserScrollController,
  };
}
