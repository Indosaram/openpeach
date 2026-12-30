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
import {
  PermissionStatus,
  buildPermissionResponse,
  createPermissionError,
  mockBridgeBus,
  toLocationObject,
  type BridgePermissionKey,
  type ImagePickerAsset,
  type ImagePickerOptions,
  type ImagePickerResult,
  type LinkingUrlListener,
  type LocationCallback,
  type LocationObject,
  type PermissionResponse,
} from './mock-bus.ts';

export * from './mock-bus.ts';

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
        /^[A-Za-z]:[\\/]/.test(placeholder) ||
        placeholder.startsWith('data:'))
    ) {
      imagePath = placeholder;
    }
  }

  return { imagePath, imageBytes, imageBase64 };
}

function mapContentFit(contentFit?: ExpoImageContentFit): 'cover' | 'contain' | 'fill' {
  // expo-image `resolveContentFit` (src/utils.ts): an unset contentFit is 'cover'.
  if (contentFit === undefined || contentFit === 'cover') return 'cover';
  if (contentFit === 'fill') return 'fill';
  return 'contain';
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
      if (typeof Buffer !== 'undefined') {
        return new Uint8Array(Buffer.from(b64, 'base64'));
      }
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    let localPath = source;
    if (source.startsWith('file://')) {
      try {
        const parsed = new URL(source);
        const decoded = decodeURIComponent(parsed.pathname);
        if (parsed.hostname && parsed.hostname !== 'localhost') {
          localPath = `\\\\${parsed.hostname}${decoded.replace(/\//g, '\\')}`;
        } else if (/^\/[A-Za-z]:\//.test(decoded)) {
          localPath = decoded.slice(1);
        } else {
          localPath = decoded;
        }
      } catch {
        const stripped = source.slice('file://'.length);
        localPath = /^\/[A-Za-z]:\//.test(stripped) ? stripped.slice(1) : stripped;
      }
    }
    if (typeof fs?.existsSync === 'function' && fs.existsSync(localPath)) {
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
