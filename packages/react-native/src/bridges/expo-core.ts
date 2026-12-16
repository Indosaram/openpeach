/**
 * @openpeach/react-native — Expo & Native Core Bridges (`expo-core.ts`)
 *
 * Implements reactive, Mock-Control-Panel-ready bridges for:
 *   - `expo-location`
 *   - `expo-image`
 *   - `expo-font`
 *   - `expo-image-picker`
 *   - `Linking` (also re-exported from `@openpeach/react-native`)
 *
 * All bridges share a reactive `MockBridgeBus` singleton so Todo 14's Mock Control
 * Panel (and tests) can live-override permissions, coordinates, picked assets,
 * deep links, and subscribe to real-time call logs & state snapshots.
 */

import fs from 'node:fs';
import React from 'react';
import { registerSkiaFont } from '../../../core/src/font-registry.ts';
import type { SceneNode, SceneStyle, StyleProp } from '../index.ts';

// ============================================================================
// Shared Types & Helpers
// ============================================================================

export type BridgePermissionKey = 'location' | 'camera' | 'mediaLibrary';
export type BridgePermissionValue = 'granted' | 'denied' | 'undetermined';

export const PermissionStatus = {
  GRANTED: 'granted',
  DENIED: 'denied',
  UNDETERMINED: 'undetermined',
} as const;

export type PermissionStatusValue = (typeof PermissionStatus)[keyof typeof PermissionStatus];

export interface PermissionResponse {
  status: PermissionStatusValue;
  granted: boolean;
  canAskAgain: boolean;
  expires: 'never' | number;
}

export interface BridgeCallLogEntry {
  id: number;
  timestamp: number;
  module: 'expo-location' | 'expo-image' | 'expo-font' | 'expo-image-picker' | 'Linking';
  method: string;
  args?: unknown[];
  status: 'ok' | 'error';
  result?: unknown;
  error?: string;
}

export interface LocationObjectCoords {
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracy: number | null;
  altitudeAccuracy: number | null;
  heading: number | null;
  speed: number | null;
}

export interface LocationObject {
  coords: LocationObjectCoords;
  timestamp: number;
}

export interface MockLocationOverride {
  latitude: number;
  longitude: number;
  altitude?: number | null;
  accuracy?: number | null;
  altitudeAccuracy?: number | null;
  heading?: number | null;
  speed?: number | null;
  timestamp?: number;
}

export interface ImagePickerAsset {
  uri: string;
  width: number;
  height: number;
  type?: 'image' | 'video' | 'livePhoto' | 'pairedVideo';
  fileName?: string | null;
  fileSize?: number;
  mimeType?: string;
  base64?: string | null;
  bytes?: Uint8Array;
  duration?: number | null;
}

export type ImagePickerResult =
  | { canceled: false; assets: ImagePickerAsset[] }
  | { canceled: true; assets: null };

export interface ImagePickerOptions {
  mediaTypes?: string | string[];
  allowsEditing?: boolean;
  allowsMultipleSelection?: boolean;
  aspect?: [number, number];
  quality?: number;
  base64?: boolean;
  selectionLimit?: number;
}

export type BrowserFilePickerHandler = (
  options?: ImagePickerOptions
) => Promise<ImagePickerResult> | ImagePickerResult;

export type FontRegistryHook = (family: string, data: ArrayBuffer | Uint8Array) => void;

export interface RegisteredFontRecord {
  family: string;
  loaded: boolean;
  bytesLength?: number;
}

export interface MockBridgeState {
  permissions: Record<BridgePermissionKey, BridgePermissionValue>;
  location: MockLocationOverride | null;
  imagePickerAssets: ImagePickerAsset[] | null;
  initialURL: string | null;
  lastDeepLink: string | null;
  loadedFonts: string[];
  callLogCount: number;
}

function isInsideReactRender(): boolean {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: {
        H?: { useState?: (...args: unknown[]) => unknown } | null;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const dispatcher = internals?.H;
  if (!dispatcher || typeof dispatcher.useState !== 'function') {
    return false;
  }
  return dispatcher.useState.name !== 'throwInvalidHookError';
}

function flattenSceneStyle(style?: StyleProp<SceneStyle>): SceneStyle {
  if (!style) return {};
  if (Array.isArray(style)) {
    const merged: SceneStyle = {};
    for (const item of style) {
      if (item) {
        Object.assign(merged, flattenSceneStyle(item));
      }
    }
    return merged;
  }
  return { ...style };
}

function buildPermissionResponse(status: BridgePermissionValue): PermissionResponse {
  return {
    status,
    granted: status === PermissionStatus.GRANTED,
    canAskAgain: status !== PermissionStatus.DENIED,
    expires: 'never',
  };
}

function createPermissionError(message: string, code: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

function toLocationObject(override: MockLocationOverride): LocationObject {
  return {
    coords: {
      latitude: override.latitude,
      longitude: override.longitude,
      altitude: override.altitude ?? null,
      accuracy: override.accuracy ?? 5,
      altitudeAccuracy: override.altitudeAccuracy ?? null,
      heading: override.heading ?? null,
      speed: override.speed ?? null,
    },
    timestamp: override.timestamp ?? Date.now(),
  };
}

// ============================================================================
// Reactive Mock Bridge Bus (shared singleton for bridges + Todo 14 Control Panel)
// ============================================================================

export type MockBridgeStateListener = (state: MockBridgeState) => void;
export type BridgeCallLogListener = (entry: BridgeCallLogEntry) => void;
export type LocationCallback = (location: LocationObject) => void;
export type LinkingUrlListener = (event: { url: string }) => void;

export class MockBridgeBus {
  private permissions: Record<BridgePermissionKey, BridgePermissionValue> = {
    location: 'undetermined',
    camera: 'undetermined',
    mediaLibrary: 'undetermined',
  };
  private locationOverride: MockLocationOverride | null = null;
  private imagePickerAssets: ImagePickerAsset[] | null = null;
  private browserFilePickerHandler: BrowserFilePickerHandler | null = null;
  private fontRegistryHook: FontRegistryHook | null = null;
  private initialURL: string | null = null;
  private lastDeepLink: string | null = null;
  private loadedFonts = new Set<string>();
  private loadingFonts = new Set<string>();
  private callLog: BridgeCallLogEntry[] = [];
  private nextLogId = 1;

  private stateListeners = new Set<MockBridgeStateListener>();
  private callLogListeners = new Set<BridgeCallLogListener>();
  private locationWatchers = new Set<LocationCallback>();
  private linkingListeners = new Set<LinkingUrlListener>();

  getState(): MockBridgeState {
    return {
      permissions: { ...this.permissions },
      location: this.locationOverride ? { ...this.locationOverride } : null,
      imagePickerAssets: this.imagePickerAssets
        ? this.imagePickerAssets.map((a) => ({ ...a }))
        : null,
      initialURL: this.initialURL,
      lastDeepLink: this.lastDeepLink,
      loadedFonts: Array.from(this.loadedFonts),
      callLogCount: this.callLog.length,
    };
  }

  subscribe(listener: MockBridgeStateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  onCallLog(listener: BridgeCallLogListener): () => void {
    this.callLogListeners.add(listener);
    return () => {
      this.callLogListeners.delete(listener);
    };
  }

  getCallLog(): BridgeCallLogEntry[] {
    return [...this.callLog];
  }

  clearCallLog(): void {
    this.callLog = [];
    this.emitState();
  }

  recordCall(entry: Omit<BridgeCallLogEntry, 'id' | 'timestamp'>): BridgeCallLogEntry {
    const fullEntry: BridgeCallLogEntry = {
      id: this.nextLogId++,
      timestamp: Date.now(),
      ...entry,
    };
    this.callLog.push(fullEntry);
    if (this.callLog.length > 500) {
      this.callLog.shift();
    }
    for (const listener of this.callLogListeners) {
      listener(fullEntry);
    }
    this.emitState();
    return fullEntry;
  }

  getPermission(key: BridgePermissionKey): BridgePermissionValue {
    return this.permissions[key];
  }

  setPermission(key: BridgePermissionKey, status: BridgePermissionValue): void {
    this.permissions[key] = status;
    this.emitState();
  }

  getLocationOverride(): MockLocationOverride | null {
    return this.locationOverride ? { ...this.locationOverride } : null;
  }

  setLocation(override: MockLocationOverride | null): void {
    this.locationOverride = override ? { ...override } : null;
    this.emitState();
    if (override) {
      const loc = toLocationObject(override);
      for (const watcher of this.locationWatchers) {
        watcher(loc);
      }
    }
  }

  addLocationWatcher(cb: LocationCallback): () => void {
    this.locationWatchers.add(cb);
    return () => {
      this.locationWatchers.delete(cb);
    };
  }

  getImagePickerAssets(): ImagePickerAsset[] | null {
    return this.imagePickerAssets ? this.imagePickerAssets.map((a) => ({ ...a })) : null;
  }

  setImagePickerAssets(assets: ImagePickerAsset[] | null): void {
    this.imagePickerAssets = assets ? assets.map((a) => ({ ...a })) : null;
    this.emitState();
  }

  getBrowserFilePickerHandler(): BrowserFilePickerHandler | null {
    return this.browserFilePickerHandler;
  }

  setBrowserFilePickerHandler(handler: BrowserFilePickerHandler | null): void {
    this.browserFilePickerHandler = handler;
  }

  getFontRegistryHook(): FontRegistryHook | null {
    return this.fontRegistryHook;
  }

  setFontRegistryHook(hook: FontRegistryHook | null): void {
    this.fontRegistryHook = hook;
  }

  markFontLoading(family: string): void {
    this.loadingFonts.add(family);
  }

  markFontLoaded(family: string): void {
    this.loadingFonts.delete(family);
    this.loadedFonts.add(family);
    this.emitState();
  }

  markFontFailed(family: string): void {
    this.loadingFonts.delete(family);
  }

  isFontLoaded(family: string): boolean {
    return this.loadedFonts.has(family);
  }

  isFontLoading(family: string): boolean {
    return this.loadingFonts.has(family);
  }

  getInitialURL(): string | null {
    return this.initialURL;
  }

  setInitialURL(url: string | null): void {
    this.initialURL = url;
    this.emitState();
  }

  addLinkingListener(listener: LinkingUrlListener): () => void {
    this.linkingListeners.add(listener);
    return () => {
      this.linkingListeners.delete(listener);
    };
  }

  triggerDeepLink(url: string): void {
    this.lastDeepLink = url;
    this.recordCall({
      module: 'Linking',
      method: 'triggerMockDeepLink',
      args: [url],
      status: 'ok',
      result: { url },
    });
    for (const listener of Array.from(this.linkingListeners)) {
      listener({ url });
    }
  }

  reset(): void {
    this.permissions = {
      location: 'undetermined',
      camera: 'undetermined',
      mediaLibrary: 'undetermined',
    };
    this.locationOverride = null;
    this.imagePickerAssets = null;
    this.browserFilePickerHandler = null;
    this.fontRegistryHook = null;
    this.initialURL = null;
    this.lastDeepLink = null;
    this.loadedFonts.clear();
    this.loadingFonts.clear();
    this.callLog = [];
    this.nextLogId = 1;
    this.locationWatchers.clear();
    this.linkingListeners.clear();
    this.emitState();
  }

  private emitState(): void {
    if (this.stateListeners.size === 0) return;
    const snapshot = this.getState();
    for (const listener of Array.from(this.stateListeners)) {
      listener(snapshot);
    }
  }
}

export const mockBridgeBus = new MockBridgeBus();

export function resetMockBridgeBus(): void {
  mockBridgeBus.reset();
}

export function triggerMockDeepLink(url: string): void {
  mockBridgeBus.triggerDeepLink(url);
}

// ============================================================================
// 1. expo-location
// ============================================================================

export const Accuracy = {
  Lowest: 1,
  Low: 2,
  Balanced: 3,
  High: 4,
  Highest: 5,
  BestForNavigation: 6,
} as const;

export type AccuracyValue = (typeof Accuracy)[keyof typeof Accuracy];

export interface LocationOptions {
  accuracy?: AccuracyValue;
  mayShowUserSettingsDialog?: boolean;
  timeInterval?: number;
  distanceInterval?: number;
}

export interface LocationSubscription {
  remove: () => void;
}

function getBrowserGeolocation(): Geolocation | null {
  if (
    typeof globalThis !== 'undefined' &&
    typeof globalThis.navigator !== 'undefined' &&
    globalThis.navigator &&
    typeof globalThis.navigator.geolocation === 'object' &&
    globalThis.navigator.geolocation !== null
  ) {
    return globalThis.navigator.geolocation;
  }
  return null;
}

export async function getForegroundPermissionsAsync(): Promise<PermissionResponse> {
  const res = buildPermissionResponse(mockBridgeBus.getPermission('location'));
  mockBridgeBus.recordCall({
    module: 'expo-location',
    method: 'getForegroundPermissionsAsync',
    status: 'ok',
    result: res,
  });
  return res;
}

export async function requestForegroundPermissionsAsync(): Promise<PermissionResponse> {
  const current = mockBridgeBus.getPermission('location');
  if (current === PermissionStatus.UNDETERMINED) {
    mockBridgeBus.setPermission('location', PermissionStatus.GRANTED);
  }
  const res = buildPermissionResponse(mockBridgeBus.getPermission('location'));
  mockBridgeBus.recordCall({
    module: 'expo-location',
    method: 'requestForegroundPermissionsAsync',
    status: 'ok',
    result: res,
  });
  return res;
}

export async function getCurrentPositionAsync(
  options?: LocationOptions
): Promise<LocationObject> {
  const perm = mockBridgeBus.getPermission('location');
  if (perm === PermissionStatus.DENIED) {
    const err = createPermissionError(
      'Location permission denied',
      'E_LOCATION_PERMISSION_DENIED'
    );
    mockBridgeBus.recordCall({
      module: 'expo-location',
      method: 'getCurrentPositionAsync',
      args: options ? [options] : [],
      status: 'error',
      error: err.message,
    });
    throw err;
  }

  const override = mockBridgeBus.getLocationOverride();
  if (override) {
    const loc = toLocationObject(override);
    mockBridgeBus.recordCall({
      module: 'expo-location',
      method: 'getCurrentPositionAsync',
      args: options ? [options] : [],
      status: 'ok',
      result: loc,
    });
    return loc;
  }

  const geo = getBrowserGeolocation();
  if (geo && typeof geo.getCurrentPosition === 'function') {
    const loc = await new Promise<LocationObject>((resolve, reject) => {
      geo.getCurrentPosition(
        (pos) => {
          resolve({
            coords: {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              altitude: pos.coords.altitude,
              accuracy: pos.coords.accuracy,
              altitudeAccuracy: pos.coords.altitudeAccuracy,
              heading: pos.coords.heading,
              speed: pos.coords.speed,
            },
            timestamp: pos.timestamp,
          });
        },
        (geoErr) => {
          reject(
            createPermissionError(
              geoErr?.message || 'Unable to fetch browser geolocation',
              'E_LOCATION_UNAVAILABLE'
            )
          );
        },
        {
          enableHighAccuracy:
            options?.accuracy !== undefined && options.accuracy >= Accuracy.High,
        }
      );
    });
    mockBridgeBus.recordCall({
      module: 'expo-location',
      method: 'getCurrentPositionAsync',
      args: options ? [options] : [],
      status: 'ok',
      result: loc,
    });
    return loc;
  }

  const err = createPermissionError(
    'Location unavailable: no mock location override or browser geolocation provider',
    'E_LOCATION_UNAVAILABLE'
  );
  mockBridgeBus.recordCall({
    module: 'expo-location',
    method: 'getCurrentPositionAsync',
    args: options ? [options] : [],
    status: 'error',
    error: err.message,
  });
  throw err;
}

export async function watchPositionAsync(
  options: LocationOptions,
  callback: LocationCallback
): Promise<LocationSubscription> {
  const perm = mockBridgeBus.getPermission('location');
  if (perm === PermissionStatus.DENIED) {
    const err = createPermissionError(
      'Location permission denied',
      'E_LOCATION_PERMISSION_DENIED'
    );
    mockBridgeBus.recordCall({
      module: 'expo-location',
      method: 'watchPositionAsync',
      args: [options],
      status: 'error',
      error: err.message,
    });
    throw err;
  }

  const unsubBus = mockBridgeBus.addLocationWatcher(callback);
  let browserWatchId: number | null = null;

  const override = mockBridgeBus.getLocationOverride();
  if (override) {
    callback(toLocationObject(override));
  } else {
    const geo = getBrowserGeolocation();
    if (geo && typeof geo.watchPosition === 'function') {
      browserWatchId = geo.watchPosition(
        (pos) => {
          callback({
            coords: {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              altitude: pos.coords.altitude,
              accuracy: pos.coords.accuracy,
              altitudeAccuracy: pos.coords.altitudeAccuracy,
              heading: pos.coords.heading,
              speed: pos.coords.speed,
            },
            timestamp: pos.timestamp,
          });
        },
        undefined,
        {
          enableHighAccuracy:
            options?.accuracy !== undefined && options.accuracy >= Accuracy.High,
        }
      );
    }
  }

  mockBridgeBus.recordCall({
    module: 'expo-location',
    method: 'watchPositionAsync',
    args: [options],
    status: 'ok',
  });

  let removed = false;
  return {
    remove() {
      if (removed) return;
      removed = true;
      unsubBus();
      if (browserWatchId !== null) {
        const geo = getBrowserGeolocation();
        if (geo && typeof geo.clearWatch === 'function') {
          geo.clearWatch(browserWatchId);
        }
        browserWatchId = null;
      }
    },
  };
}

export const ExpoLocation = {
  PermissionStatus,
  Accuracy,
  requestForegroundPermissionsAsync,
  getForegroundPermissionsAsync,
  getCurrentPositionAsync,
  watchPositionAsync,
};

// ============================================================================
// 2. expo-image
// ============================================================================

export type ExpoImageContentFit = 'cover' | 'contain' | 'fill' | 'none' | 'scale-down';

export type ExpoImageSourceObject = {
  uri?: string;
  width?: number;
  height?: number;
  headers?: Record<string, string>;
  cacheKey?: string;
  bytes?: Uint8Array;
  base64?: string;
};

export type ExpoImageSource =
  | string
  | number
  | ExpoImageSourceObject
  | Array<string | number | ExpoImageSourceObject>
  | null
  | undefined;

export type ExpoImagePlaceholder =
  | string
  | number
  | { uri?: string; blurhash?: string; thumbhash?: string }
  | null
  | undefined;

export type ExpoImageTransition =
  | number
  | {
      duration?: number;
      effect?: 'cross-dissolve' | 'flip-from-top' | 'flip-from-bottom' | 'flip-from-left' | 'flip-from-right' | 'curl-up' | 'curl-down' | null;
      timing?: 'ease-in-out' | 'ease-in' | 'ease-out' | 'linear';
    }
  | null
  | undefined;

export interface ExpoImageProps {
  key?: string;
  testID?: string;
  source?: ExpoImageSource;
  contentFit?: ExpoImageContentFit;
  placeholder?: ExpoImagePlaceholder;
  transition?: ExpoImageTransition;
  style?: StyleProp<SceneStyle>;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  onLoad?: (event: { source: { url?: string; width?: number; height?: number } }) => void;
  onError?: (event: { error: string }) => void;
}

function resolveExpoImageSource(
  source: ExpoImageSource,
  placeholder: ExpoImagePlaceholder
): { imagePath?: string; imageBytes?: Uint8Array; imageBase64?: string } {
  const first = Array.isArray(source) ? source[0] : source;
  let imagePath: string | undefined;
  let imageBytes: Uint8Array | undefined;
  let imageBase64: string | undefined;

  if (typeof first === 'string' && first.length > 0) {
    if (first.startsWith('data:') && first.includes(';base64,')) {
      imageBase64 = first.slice(first.indexOf(';base64,') + 8);
    } else {
      imagePath = first;
    }
  } else if (first && typeof first === 'object') {
    if (typeof first.uri === 'string' && first.uri.length > 0) {
      imagePath = first.uri;
    }
    if (first.bytes instanceof Uint8Array) {
      imageBytes = first.bytes;
    }
    if (typeof first.base64 === 'string' && first.base64.length > 0) {
      imageBase64 = first.base64;
    }
  }

  if (!imagePath && !imageBytes && !imageBase64 && placeholder) {
    if (typeof placeholder === 'object' && typeof placeholder.uri === 'string') {
      imagePath = placeholder.uri;
    } else if (
      typeof placeholder === 'string' &&
      (placeholder.startsWith('http://') ||
        placeholder.startsWith('https://') ||
        placeholder.startsWith('file://') ||
        placeholder.startsWith('/') ||
        placeholder.startsWith('data:'))
    ) {
      imagePath = placeholder;
    }
  }

  return { imagePath, imageBytes, imageBase64 };
}

function mapContentFit(contentFit?: ExpoImageContentFit): 'cover' | 'contain' | 'fill' {
  if (contentFit === 'contain' || contentFit === 'scale-down') return 'contain';
  if (contentFit === 'fill') return 'fill';
  return 'cover';
}

export function ExpoImageComponent(props: ExpoImageProps = {}): SceneNode {
  const { imagePath, imageBytes, imageBase64 } = resolveExpoImageSource(
    props.source,
    props.placeholder
  );
  const contentMode = mapContentFit(props.contentFit);

  if (isInsideReactRender()) {
    return React.createElement('Image', {
      key: props.key,
      testID: props.testID,
      imagePath,
      imageBytes,
      imageBase64,
      contentMode,
      contentFit: props.contentFit,
      placeholder: props.placeholder,
      transition: props.transition,
      accessibilityRole: props.accessibilityRole ?? 'image',
      accessibilityLabel: props.accessibilityLabel,
      style: props.style,
    }) as unknown as SceneNode;
  }

  return {
    type: 'Image',
    key: props.key,
    testID: props.testID,
    imagePath,
    imageBytes,
    imageBase64,
    contentMode,
    accessibilityRole: props.accessibilityRole ?? 'image',
    accessibilityLabel: props.accessibilityLabel,
    style: flattenSceneStyle(props.style),
    children: [],
  };
}

export const ExpoImage = {
  Image: ExpoImageComponent,
};

// ============================================================================
// 3. expo-font
// ============================================================================

export type FontSource =
  | string
  | number
  | Uint8Array
  | ArrayBuffer
  | { uri?: string; data?: Uint8Array | ArrayBuffer; default?: string };

async function resolveFontBytes(source: FontSource): Promise<Uint8Array | null> {
  if (source instanceof Uint8Array) {
    return source;
  }
  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source);
  }
  if (source && typeof source === 'object') {
    if (source.data instanceof Uint8Array) return source.data;
    if (source.data instanceof ArrayBuffer) return new Uint8Array(source.data);
    if (typeof source.uri === 'string') return resolveFontBytes(source.uri);
    if (typeof source.default === 'string') return resolveFontBytes(source.default);
    return null;
  }
  if (typeof source === 'string') {
    if (source.startsWith('data:') && source.includes(';base64,')) {
      const b64 = source.slice(source.indexOf(';base64,') + 8);
      return new Uint8Array(Buffer.from(b64, 'base64'));
    }
    const localPath = source.startsWith('file://') ? source.slice('file://'.length) : source;
    if (fs.existsSync(localPath)) {
      const buf = fs.readFileSync(localPath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  }
  return null;
}

export async function loadAsync(
  fontFamilyOrFontMap: string | Record<string, FontSource>,
  source?: FontSource
): Promise<void> {
  const entries: Array<[string, FontSource]> =
    typeof fontFamilyOrFontMap === 'string'
      ? [[fontFamilyOrFontMap, source as FontSource]]
      : Object.entries(fontFamilyOrFontMap);

  for (const [family, fontSrc] of entries) {
    mockBridgeBus.markFontLoading(family);
    try {
      const bytes = await resolveFontBytes(fontSrc);
      if (bytes && bytes.byteLength > 0) {
        registerSkiaFont(family, bytes);
        const hook = mockBridgeBus.getFontRegistryHook();
        if (hook) {
          hook(family, bytes);
        }
      }
      mockBridgeBus.markFontLoaded(family);
      mockBridgeBus.recordCall({
        module: 'expo-font',
        method: 'loadAsync',
        args: [family],
        status: 'ok',
        result: { family, loaded: true, byteLength: bytes?.byteLength ?? 0 },
      });
    } catch (error) {
      mockBridgeBus.markFontFailed(family);
      const message = error instanceof Error ? error.message : String(error);
      mockBridgeBus.recordCall({
        module: 'expo-font',
        method: 'loadAsync',
        args: [family],
        status: 'error',
        error: message,
      });
      throw error;
    }
  }
}

export function isLoaded(fontFamily: string): boolean {
  return mockBridgeBus.isFontLoaded(fontFamily);
}

export function isLoading(fontFamily: string): boolean {
  return mockBridgeBus.isFontLoading(fontFamily);
}

export function useFonts(map: Record<string, FontSource>): [boolean, Error | null] {
  const keys = Object.keys(map);
  const allInitiallyLoaded = keys.every((family) => mockBridgeBus.isFontLoaded(family));

  if (!isInsideReactRender()) {
    if (!allInitiallyLoaded) {
      void loadAsync(map);
    }
    return [allInitiallyLoaded, null];
  }

  const [state, setState] = React.useState<[boolean, Error | null]>([allInitiallyLoaded, null]);
  const mapKey = keys.join('|');

  React.useEffect(() => {
    if (keys.every((family) => mockBridgeBus.isFontLoaded(family))) {
      setState((prev) => (prev[0] ? prev : [true, null]));
      return;
    }
    let active = true;
    loadAsync(map)
      .then(() => {
        if (active) setState([true, null]);
      })
      .catch((err) => {
        if (active) {
          setState([false, err instanceof Error ? err : new Error(String(err))]);
        }
      });
    return () => {
      active = false;
    };
  }, [mapKey]);

  return state;
}

export const ExpoFont = {
  useFonts,
  loadAsync,
  isLoaded,
  isLoading,
};

// ============================================================================
// 4. expo-image-picker
// ============================================================================

export const MediaTypeOptions = {
  All: 'All',
  Images: 'Images',
  Videos: 'Videos',
} as const;

export type MediaTypeOptionsValue = (typeof MediaTypeOptions)[keyof typeof MediaTypeOptions];

export async function getMediaLibraryPermissionsAsync(): Promise<PermissionResponse> {
  const res = buildPermissionResponse(mockBridgeBus.getPermission('mediaLibrary'));
  mockBridgeBus.recordCall({
    module: 'expo-image-picker',
    method: 'getMediaLibraryPermissionsAsync',
    status: 'ok',
    result: res,
  });
  return res;
}

export async function requestMediaLibraryPermissionsAsync(): Promise<PermissionResponse> {
  const current = mockBridgeBus.getPermission('mediaLibrary');
  if (current === PermissionStatus.UNDETERMINED) {
    mockBridgeBus.setPermission('mediaLibrary', PermissionStatus.GRANTED);
  }
  const res = buildPermissionResponse(mockBridgeBus.getPermission('mediaLibrary'));
  mockBridgeBus.recordCall({
    module: 'expo-image-picker',
    method: 'requestMediaLibraryPermissionsAsync',
    status: 'ok',
    result: res,
  });
  return res;
}

export async function getCameraPermissionsAsync(): Promise<PermissionResponse> {
  const res = buildPermissionResponse(mockBridgeBus.getPermission('camera'));
  mockBridgeBus.recordCall({
    module: 'expo-image-picker',
    method: 'getCameraPermissionsAsync',
    status: 'ok',
    result: res,
  });
  return res;
}

export async function requestCameraPermissionsAsync(): Promise<PermissionResponse> {
  const current = mockBridgeBus.getPermission('camera');
  if (current === PermissionStatus.UNDETERMINED) {
    mockBridgeBus.setPermission('camera', PermissionStatus.GRANTED);
  }
  const res = buildPermissionResponse(mockBridgeBus.getPermission('camera'));
  mockBridgeBus.recordCall({
    module: 'expo-image-picker',
    method: 'requestCameraPermissionsAsync',
    status: 'ok',
    result: res,
  });
  return res;
}

async function resolvePickedAssets(
  method: 'launchImageLibraryAsync' | 'launchCameraAsync',
  permissionKey: 'mediaLibrary' | 'camera',
  options?: ImagePickerOptions
): Promise<ImagePickerResult> {
  const perm = mockBridgeBus.getPermission(permissionKey);
  if (perm === PermissionStatus.DENIED) {
    const label = permissionKey === 'camera' ? 'Camera' : 'Media library';
    const code =
      permissionKey === 'camera'
        ? 'E_CAMERA_PERMISSION_DENIED'
        : 'E_MEDIA_LIBRARY_PERMISSION_DENIED';
    const err = createPermissionError(`${label} permission denied`, code);
    mockBridgeBus.recordCall({
      module: 'expo-image-picker',
      method,
      args: options ? [options] : [],
      status: 'error',
      error: err.message,
    });
    throw err;
  }

  const mockAssets = mockBridgeBus.getImagePickerAssets();
  if (mockAssets && mockAssets.length > 0) {
    const result: ImagePickerResult = {
      canceled: false,
      assets: mockAssets,
    };
    mockBridgeBus.recordCall({
      module: 'expo-image-picker',
      method,
      args: options ? [options] : [],
      status: 'ok',
      result,
    });
    return result;
  }

  const browserHandler = mockBridgeBus.getBrowserFilePickerHandler();
  if (browserHandler) {
    const result = await browserHandler(options);
    mockBridgeBus.recordCall({
      module: 'expo-image-picker',
      method,
      args: options ? [options] : [],
      status: 'ok',
      result,
    });
    return result;
  }

  const canceledResult: ImagePickerResult = {
    canceled: true,
    assets: null,
  };
  mockBridgeBus.recordCall({
    module: 'expo-image-picker',
    method,
    args: options ? [options] : [],
    status: 'ok',
    result: canceledResult,
  });
  return canceledResult;
}

export async function launchImageLibraryAsync(
  options?: ImagePickerOptions
): Promise<ImagePickerResult> {
  return resolvePickedAssets('launchImageLibraryAsync', 'mediaLibrary', options);
}

export async function launchCameraAsync(
  options?: ImagePickerOptions
): Promise<ImagePickerResult> {
  return resolvePickedAssets('launchCameraAsync', 'camera', options);
}

export const ExpoImagePicker = {
  MediaTypeOptions,
  PermissionStatus,
  requestMediaLibraryPermissionsAsync,
  getMediaLibraryPermissionsAsync,
  requestCameraPermissionsAsync,
  getCameraPermissionsAsync,
  launchImageLibraryAsync,
  launchCameraAsync,
};

// ============================================================================
// 5. Linking (wired into `@openpeach/react-native` index.ts as well)
// ============================================================================

const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:.+/;

export interface LinkingSubscription {
  remove: () => void;
}

export const Linking = {
  async openURL(url: string): Promise<boolean> {
    if (typeof url !== 'string' || !URL_SCHEME_PATTERN.test(url.trim())) {
      const err = new Error(`Linking.openURL: invalid URL "${String(url)}"`);
      mockBridgeBus.recordCall({
        module: 'Linking',
        method: 'openURL',
        args: [url],
        status: 'error',
        error: err.message,
      });
      throw err;
    }
    mockBridgeBus.recordCall({
      module: 'Linking',
      method: 'openURL',
      args: [url],
      status: 'ok',
      result: true,
    });
    return true;
  },

  async canOpenURL(url: string): Promise<boolean> {
    const supported = typeof url === 'string' && URL_SCHEME_PATTERN.test(url.trim());
    mockBridgeBus.recordCall({
      module: 'Linking',
      method: 'canOpenURL',
      args: [url],
      status: 'ok',
      result: supported,
    });
    return supported;
  },

  async getInitialURL(): Promise<string | null> {
    const initial = mockBridgeBus.getInitialURL();
    mockBridgeBus.recordCall({
      module: 'Linking',
      method: 'getInitialURL',
      status: 'ok',
      result: initial,
    });
    return initial;
  },

  addEventListener(type: 'url', callback: LinkingUrlListener): LinkingSubscription {
    if (type !== 'url') {
      return { remove() {} };
    }
    const unsub = mockBridgeBus.addLinkingListener(callback);
    mockBridgeBus.recordCall({
      module: 'Linking',
      method: 'addEventListener',
      args: [type],
      status: 'ok',
    });
    return {
      remove() {
        unsub();
      },
    };
  },
};
