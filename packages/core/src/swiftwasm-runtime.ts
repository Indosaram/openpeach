/**
 * OpenPeach SwiftWasm Runtime (Universal: Browser + Bun, Zero Node APIs)
 *
 * Provides a minimal WASI preview1 virtual filesystem shim capable of running
 * unmodified Swift 6.4.3 Wasm binaries (including Foundation `Bundle.main`
 * resource discovery via `path_open(".")` + `fd_readdir` + `fd_read`) directly
 * in the browser or in Bun.
 */

import type { SwiftUISceneNode, SwiftUIScenePayload } from './swiftui-project-runtime.ts';
import { resolveSFSymbolPath } from './ios-chrome.ts';
import { resolveSfSymbolPath } from './sf-symbols.ts';
import {
  resolveDevicePreset,
  type DevicePreset,
  type DevicePresetId,
} from './device-presets.ts';
import type { SceneNodeInput, TextMeasurer } from './scene.ts';
import {
  CommitApplyError,
  SceneCommitApplier,
  type ResolvedImage,
  type SceneInputOptions,
} from './scene-commit.ts';
import {
  CommitFormatError,
  OP_FRAME_CLOCK,
  OP_IMAGE_INFO,
  OP_ROLE,
  OP_SCREEN_METRICS,
  OP_STATUS,
  OP_STYLE,
  OP_TICK,
  screenMetricsFromDevicePreset,
  writeScreenMetrics,
  type ScreenOrientation,
} from './scene-commit-format.ts';
import { createCModuleImports, openCModuleTransport, type CModuleTransport } from './c-module-bridge.ts';
import { C_MODULE_INTERFACE_SECTION, type CModuleInterface } from './c-module-interface.ts';
import { encodedImageSize } from './encoded-image-size.ts';
import { createTextMeasureImport } from './swift-host-text.ts';

// ============================================================================
// Epic 3.2: wasm64 Pointer Marshalling (4 GiB Host Window Guard)
// ============================================================================

export const WASM64_MAX_HOST_PTR = 0xffffffffn;

export class WasmPointerMarshaller {
  readonly pointerBits: 32 | 64;

  constructor(pointerBits: 32 | 64 = 32) {
    this.pointerBits = pointerBits;
  }

  static detectFromExports(exports: WebAssembly.Exports): WasmPointerMarshaller {
    const ptrBitsExport = exports.openpeach_pointer_bits;
    if (typeof ptrBitsExport === 'function') {
      const bits = Number((ptrBitsExport as () => number | bigint)());
      if (bits === 64) return new WasmPointerMarshaller(64);
    }
    const mem = exports.memory;
    if (mem && typeof (mem as unknown as { addressType?: string }).addressType === 'string') {
      if ((mem as unknown as { addressType?: string }).addressType === 'i64') {
        return new WasmPointerMarshaller(64);
      }
    }
    return new WasmPointerMarshaller(32);
  }

  toHostOffset(ptr: number | bigint): number {
    if (typeof ptr === 'bigint') {
      if (ptr < 0n || ptr > WASM64_MAX_HOST_PTR) {
        throw new RangeError(
          `wasm64 pointer 0x${ptr.toString(16)} exceeds 4 GiB host marshalling window (0x${WASM64_MAX_HOST_PTR.toString(16)}).`
        );
      }
      return Number(ptr);
    }
    if (!Number.isFinite(ptr) || ptr < 0 || ptr > 0xffffffff) {
      throw new RangeError(`Wasm pointer ${ptr} is outside valid 32-bit host offset range.`);
    }
    return ptr >>> 0;
  }

  fromHostOffset(offset: number): number | bigint {
    if (!Number.isFinite(offset) || offset < 0 || offset > 0xffffffff) {
      throw new RangeError(`Host offset ${offset} exceeds 4 GiB wasm marshalling window.`);
    }
    const u32 = offset >>> 0;
    return this.pointerBits === 64 ? BigInt(u32) : u32;
  }

  readBytes(memory: WebAssembly.Memory, ptr: number | bigint, len: number | bigint): Uint8Array {
    const offset = this.toHostOffset(ptr);
    const size = this.toHostOffset(len);
    return new Uint8Array(memory.buffer, offset, size);
  }

  readUtf8(memory: WebAssembly.Memory, ptr: number | bigint, len: number | bigint): string {
    return new TextDecoder().decode(this.readBytes(memory, ptr, len));
  }
}
import {
  createLocationWeatherBridge,
  createMockBusLocationWeatherBridge,
  DEFAULT_WEATHER_FIXTURES,
  findNearestLocationPreset,
  LOCATION_HOST_CHANNEL,
  LOCATION_PRESETS,
  LOCATION_WEATHER_CONTRACT_VERSION,
  resolveDeterministicPlacemark,
  validateCoordinates,
  WEATHER_HOST_CHANNEL,
  type DeterministicPlacemarkPayload,
  type LocationAuthorizationStatus,
  type LocationCoordinateValidationResult,
  type LocationPresetDefinition,
  type LocationPresetId,
  type LocationQueryRequest,
  type LocationQueryResponse,
  type LocationQuerySuccessResponse,
  type LocationWeatherBridgeOptions,
  type LocationWeatherErrorResponse,
  type MockBridgeBusLocationAdapter,
  type SwiftWasmLocationWeatherBridge,
  type WeatherAttributionFixture,
  type WeatherCurrentFixture,
  type WeatherDayFixture,
  type WeatherFixturePayload,
  type WeatherHourFixture,
  type WeatherQueryRequest,
  type WeatherQueryResponse,
  type WeatherQuerySuccessResponse,
} from './location-weather-bridge.ts';
import {
  DeferredPackLoader,
  DeferredPackVersionMismatchError,
  DeferredPackIntegrityError,
  DeferredPackRangeError,
  computeBrowserSha256Hex,
  type DeferredPackEntry,
  type DeferredPackEntryKind,
  type DeferredPackFetchMetrics,
  type DeferredPackLoaderOptions,
  type DeferredPackManifest,
  type DeferredPackTier,
} from './deferred-pack-client.ts';

export {
  DeferredPackLoader,
  DeferredPackVersionMismatchError,
  DeferredPackIntegrityError,
  DeferredPackRangeError,
  computeBrowserSha256Hex,
};
export type {
  DeferredPackEntry,
  DeferredPackEntryKind,
  DeferredPackFetchMetrics,
  DeferredPackLoaderOptions,
  DeferredPackManifest,
  DeferredPackTier,
};

export {
  createLocationWeatherBridge,
  createMockBusLocationWeatherBridge,
  DEFAULT_WEATHER_FIXTURES,
  findNearestLocationPreset,
  LOCATION_HOST_CHANNEL,
  LOCATION_PRESETS,
  LOCATION_WEATHER_CONTRACT_VERSION,
  resolveDeterministicPlacemark,
  validateCoordinates,
  WEATHER_HOST_CHANNEL,
};
export type {
  DeterministicPlacemarkPayload,
  LocationAuthorizationStatus,
  LocationCoordinateValidationResult,
  LocationPresetDefinition,
  LocationPresetId,
  LocationQueryRequest,
  LocationQueryResponse,
  LocationQuerySuccessResponse,
  LocationWeatherBridgeOptions,
  LocationWeatherErrorResponse,
  MockBridgeBusLocationAdapter,
  SwiftWasmLocationWeatherBridge,
  WeatherAttributionFixture,
  WeatherCurrentFixture,
  WeatherDayFixture,
  WeatherFixturePayload,
  WeatherHourFixture,
  WeatherQueryRequest,
  WeatherQueryResponse,
  WeatherQuerySuccessResponse,
};

export const WASM_CACHE_DB_NAME = 'openpeach-wasm-cache';
export const WASM_CACHE_STORE_NAME = 'wasm-modules';
export const OPENPEACH_HOST_MODULE_NAME = 'openpeach_host';
export const OPENPEACH_HOST_DEFAULT_FUNCTIONS = [
  'db_exec',
  'db_query',
  'sensor_read',
  'media_pick',
  'video_cmd',
  'audio_cmd',
  'ble_scan',
  'location_query',
  'weather_query',
  'op_commit',
  'op_screen_metrics',
  'op_text_measure',
  'op_image_info',
  'op_font_register',
  'op_clock_now',
  'op_frame_clock',
  'op_presentation_value',
] as const;

export function sanitizePreviewId(previewId: string): string {
  return previewId
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function buildWasmCacheDbName(previewId?: string | null): string {
  if (!previewId) return WASM_CACHE_DB_NAME;
  const sanitized = sanitizePreviewId(previewId);
  return sanitized.length > 0 ? `${WASM_CACHE_DB_NAME}-${sanitized}` : WASM_CACHE_DB_NAME;
}

export interface OpenPeachHostImports {
  db_exec: (...args: number[]) => number;
  db_query: (...args: number[]) => number;
  sensor_read: (...args: number[]) => number;
  media_pick: (...args: number[]) => number;
  video_cmd: (...args: number[]) => number;
  audio_cmd: (...args: number[]) => number;
  ble_scan: (...args: number[]) => number;
  location_query: (...args: number[]) => number;
  weather_query: (...args: number[]) => number;
  op_commit: (...args: number[]) => number;
  op_screen_metrics: (...args: number[]) => number;
  op_text_measure: (...args: number[]) => number;
  op_image_info: (...args: number[]) => number;
  op_font_register: (...args: number[]) => number;
  op_clock_now: (...args: number[]) => number;
  op_frame_clock: (...args: number[]) => number;
  op_presentation_value: (...args: number[]) => number;
  [fnName: string]: (...args: any[]) => any;
}

export function createDefaultOpenPeachHostImports(
  overrides?: Partial<OpenPeachHostImports>
): OpenPeachHostImports {
  const base: OpenPeachHostImports = {
    db_exec: () => 0,
    db_query: () => 0,
    sensor_read: () => 0,
    media_pick: () => 0,
    video_cmd: () => 0,
    audio_cmd: () => 0,
    ble_scan: () => 0,
    location_query: () => 0,
    weather_query: () => 0,
    op_commit: () => 0,
    op_screen_metrics: () => 0,
    op_text_measure: () => 0,
    op_image_info: () => 0,
    op_font_register: () => 0,
    op_clock_now: () => 0,
    op_frame_clock: () => 0,
    op_presentation_value: () => 0,
  };
  if (overrides) {
    for (const [key, fn] of Object.entries(overrides)) {
      if (typeof fn === 'function') {
        base[key] = fn;
      }
    }
  }
  return base;
}

export interface SwiftWasmBootTelemetry {
  url: string;
  wasmFetchMs: number;
  wasmCompileMs: number;
  firstFrameMs: number;
  cacheHit: boolean;
  etag: string | null;
  sha256: string | null;
  byteLength: number;
  cacheInvalidated: boolean;
  streamingCompiled: boolean;
}

export interface WasmByteCacheEntry {
  cacheKey: string;
  url: string;
  etag: string | null;
  sha256: string | null;
  bytes: Uint8Array;
  byteLength: number;
  storedAt: number;
}

export interface WasmByteCacheStore {
  getByUrl(url: string): Promise<WasmByteCacheEntry | null>;
  put(entry: WasmByteCacheEntry): Promise<void>;
  deleteByUrl(url: string): Promise<void>;
  clear?(): Promise<void>;
}

export interface LoadSwiftWasmOptions {
  url: string;
  expectedEtag?: string | null;
  expectedSha256?: string | null;
  cache?: WasmByteCacheStore | null;
  fetchFn?: typeof fetch;
  /** When true (default), issues a lightweight HEAD request on warm cache lookup if expectedEtag/expectedSha256 is not explicitly provided. */
  revalidateEtag?: boolean;
  /**
   * Controls warm cache revalidation when `expectedEtag`/`expectedSha256` are not explicitly provided:
   * - `'blocking'` (default when `revalidateEtag !== false`): awaits a `HEAD` request before returning cached bytes.
   * - `'background'`: returns cached bytes immediately (stale-while-revalidate) and refreshes asynchronously on ETag mismatch.
   * - `'none'`: skips `HEAD` revalidation (equivalent to `revalidateEtag: false`).
   */
  revalidationMode?: 'blocking' | 'background' | 'none';
  /** Optional hook invoked when `'background'` revalidation completes or fails. */
  onBackgroundRevalidate?: (result: { updated: boolean; etag: string | null; error?: unknown }) => void;
  /** Disable WebAssembly.compileStreaming (for tests/fallbacks). */
  disableStreaming?: boolean;
}

export interface LoadedSwiftWasmResult {
  module?: WebAssembly.Module;
  bytes: Uint8Array;
  telemetry: Omit<SwiftWasmBootTelemetry, 'firstFrameMs'>;
}

export interface SwiftWasmEventSuccessResult {
  ok: true;
  status: number;
  scene: SwiftUIScenePayload;
}

export interface SwiftWasmEventErrorResult {
  ok: false;
  status: number;
  code: string;
  error: string;
  raw?: string;
}

export type SwiftWasmEventResult = SwiftWasmEventSuccessResult | SwiftWasmEventErrorResult;

export interface SwiftWasmFrameClockState {
  timestamp: number;
  targetTimestamp: number;
  duration: number;
  frameIndex: number;
}

export interface SwiftWasmImageInfoEntry extends ResolvedImage {
  /** Optional stable image id (> 0); auto-assigned when omitted. */
  id?: number;
  /** Image width in points. */
  width: number;
  /** Image height in points. */
  height: number;
  /** Scale factor (defaults to 1). */
  scale?: number;
}

export interface SwiftWasmScreenConfigPatch {
  device?: DevicePresetId | DevicePreset;
  orientation?: ScreenOrientation;
  colorScheme?: 'light' | 'dark';
  layoutDirection?: 'ltr' | 'rtl';
  locale?: string;
}

export interface SwiftWasmAudioCommand {
  op?: string;
  name?: string;
  volume?: number;
  pitch?: number;
  freq?: number;
  duration?: number;
  wave?: string;
  [key: string]: unknown;
}

export interface SwiftWasmAppHandle {
  /** Recorded audio commands emitted via `/.openpeach_host/audio_cmd` (capped at 64 entries). */
  readonly audioCommands: SwiftWasmAudioCommand[];
  init(): number;
  render(width?: number, height?: number, scale?: number): SwiftUIScenePayload;
  dispatchEvent(event: Record<string, unknown> | string): SwiftWasmEventResult;
  hasGenericCAbi(): boolean;
  /** True when the module exports the framework commit-channel entry points (`op_run_loop_tick` / `op_dispatch_touch`) or has committed layers. */
  hasCommitChannel(): boolean;
  /** Returns the `SceneCommitApplier` receiving binary commits from `op_commit`. */
  getCommitApplier(): SceneCommitApplier;
  /** Materializes the latest committed layer tree into a `SceneNodeInput` for `computeLayout`/Skia. */
  getCommitScene(options?: SceneInputOptions): SceneNodeInput | null;
  /** Runs one SDK run-loop tick (`op_run_loop_tick`), updating `op_frame_clock` first. Returns `OP_TICK_*` bits. */
  runLoopTick(frameClock?: Partial<SwiftWasmFrameClockState>): number;
  /** Forwards a touch event in window points to the SDK's `op_dispatch_touch` export. Returns 1 if handled. */
  dispatchTouch(
    phase: number,
    x: number,
    y: number,
    timestamp?: number,
    touchId?: number
  ): number;
  /** Forwards a key event to the SDK's `op_dispatch_key` export. */
  dispatchKey(phase: number, keyCode: number, modifiers?: number, timestamp?: number): number;
  /** Inserts UTF-8 text via `op_alloc` + `op_insert_text` + `op_free`. */
  insertText(text: string): void;
  /** Opens a link in the running app (SwiftUI's `onOpenURL`). Returns whether the app took it. */
  openURL(url: string): boolean;
  /** The next batch of messages from the app's web views as JSON, or `null` if there is none. */
  pollWebViews(): string | null;
  /** Hands the app a JSON array of what happened in its web views. */
  deliverWebViews(events: string): void;
  /** Calls `op_delete_backward` if exported. */
  deleteBackward(): void;
  /** Updates device/orientation/colorScheme backing `op_screen_metrics` and notifies `op_screen_did_change`. */
  setScreenConfig(patch: SwiftWasmScreenConfigPatch): void;
  getMemoryByteLength(): number;
  getStdout(): string;
  getStderr(): string;
  getBootTelemetry(): SwiftWasmBootTelemetry | null;
}

export interface SwiftWasmLandmarksHandle extends SwiftWasmAppHandle {
  toggleFavorites(): SwiftUIScenePayload;
  selectLandmark(id: number): SwiftUIScenePayload;
  navigateBack(): SwiftUIScenePayload;
  isFavoritesOnly(): boolean;
  currentScreenId(): string;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function normalizeEtag(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function extractSha256FromEtag(etag: string | null): string | null {
  if (!etag) return null;
  const unquoted = etag.replace(/^W\//i, '').replace(/^"|"$/g, '');
  const match = /^sha256-([0-9a-f]{64})$/i.exec(unquoted);
  return match ? match[1].toLowerCase() : null;
}

export function buildWasmCacheKey(url: string, versionToken: string): string {
  return `${url}::${versionToken}`;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const buf =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : bytes.slice().buffer;
    const digest = await crypto.subtle.digest('SHA-256', buf);
    const arr = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < arr.length; i++) {
      hex += arr[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  // Deterministic FNV fallback if WebCrypto is unavailable
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function assertValidWasmCacheBytes(value: unknown): Uint8Array {
  if (typeof WebAssembly !== 'undefined' && value instanceof WebAssembly.Module) {
    throw new TypeError(
      'Refusing to store WebAssembly.Module in IndexedDB cache (Chromium throws DataCloneError); store raw ArrayBuffer/Uint8Array bytes instead.'
    );
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  throw new TypeError('Wasm cache entry bytes must be a Uint8Array or ArrayBuffer.');
}

export class MemoryWasmByteCache implements WasmByteCacheStore {
  private readonly map = new Map<string, WasmByteCacheEntry>();

  async getByUrl(url: string): Promise<WasmByteCacheEntry | null> {
    const found = this.map.get(url);
    if (!found) return null;
    return {
      ...found,
      bytes: found.bytes.subarray(),
    };
  }

  async put(entry: WasmByteCacheEntry): Promise<void> {
    const bytes = assertValidWasmCacheBytes(entry.bytes);
    this.map.set(entry.url, {
      ...entry,
      bytes: bytes.subarray(),
      byteLength: bytes.byteLength,
    });
  }

  async deleteByUrl(url: string): Promise<void> {
    this.map.delete(url);
  }

  async clear(): Promise<void> {
    this.map.clear();
  }

  entries(): WasmByteCacheEntry[] {
    return Array.from(this.map.values());
  }
}

export interface IndexedDBWasmCacheOptions {
  previewId?: string | null;
  dbName?: string;
  storeName?: string;
}

export class IndexedDBWasmByteCache implements WasmByteCacheStore {
  private readonly dbName: string;
  private readonly storeName: string;
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  constructor(
    dbNameOrOptions: string | IndexedDBWasmCacheOptions = WASM_CACHE_DB_NAME,
    storeName = WASM_CACHE_STORE_NAME
  ) {
    if (typeof dbNameOrOptions === 'string') {
      this.dbName = dbNameOrOptions;
      this.storeName = storeName;
    } else {
      this.dbName = dbNameOrOptions.dbName ?? buildWasmCacheDbName(dbNameOrOptions.previewId);
      this.storeName = dbNameOrOptions.storeName ?? storeName;
    }
  }

  getDbName(): string {
    return this.dbName;
  }

  getStoreName(): string {
    return this.storeName;
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (this.dbPromise) return this.dbPromise;
    let openPromise: Promise<IDBDatabase | null> | null = null;
    openPromise = new Promise<IDBDatabase | null>((resolve) => {
      const fail = () => {
        if (this.dbPromise === openPromise) {
          this.dbPromise = null;
        }
        resolve(null);
      };
      try {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.storeName)) {
            db.createObjectStore(this.storeName, { keyPath: 'url' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = fail;
      } catch {
        fail();
      }
    });
    this.dbPromise = openPromise;
    return openPromise;
  }

  async getByUrl(url: string): Promise<WasmByteCacheEntry | null> {
    const db = await this.openDb();
    if (!db) return null;
    return await new Promise<WasmByteCacheEntry | null>((resolve) => {
      try {
        const tx = db.transaction(this.storeName, 'readonly');
        const store = tx.objectStore(this.storeName);
        const req = store.get(url);
        req.onsuccess = () => {
          const rec = req.result;
          if (!rec || !rec.bytes) {
            resolve(null);
            return;
          }
          const bytes =
            rec.bytes instanceof Uint8Array
              ? rec.bytes
              : rec.bytes instanceof ArrayBuffer
                ? new Uint8Array(rec.bytes)
                : null;
          if (!bytes || bytes.byteLength === 0) {
            resolve(null);
            return;
          }
          resolve({
            cacheKey: String(rec.cacheKey ?? buildWasmCacheKey(url, rec.etag ?? rec.sha256 ?? '')),
            url: String(rec.url ?? url),
            etag: normalizeEtag(rec.etag),
            sha256: typeof rec.sha256 === 'string' ? rec.sha256 : null,
            bytes,
            byteLength: bytes.byteLength,
            storedAt: typeof rec.storedAt === 'number' ? rec.storedAt : 0,
          });
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async put(entry: WasmByteCacheEntry): Promise<void> {
    const bytes = assertValidWasmCacheBytes(entry.bytes);
    const db = await this.openDb();
    if (!db) return;
    // Store raw Uint8Array bytes — NEVER a WebAssembly.Module.
    // Avoid a redundant full-buffer copy when `bytes` already covers its backing ArrayBuffer.
    const storedBytes =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes
        : bytes.slice();
    const record: WasmByteCacheEntry = {
      cacheKey: entry.cacheKey,
      url: entry.url,
      etag: normalizeEtag(entry.etag),
      sha256: entry.sha256 ?? null,
      bytes: storedBytes,
      byteLength: bytes.byteLength,
      storedAt: entry.storedAt || Date.now(),
    };
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(this.storeName, 'readwrite');
        const store = tx.objectStore(this.storeName);
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB put failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB put aborted'));
      } catch (err) {
        reject(err);
      }
    });
  }

  async deleteByUrl(url: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(this.storeName, 'readwrite');
        const store = tx.objectStore(this.storeName);
        store.delete(url);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clear(): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(this.storeName, 'readwrite');
        const store = tx.objectStore(this.storeName);
        store.clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export function createIndexedDBWasmByteCache(
  dbNameOrOptions: string | IndexedDBWasmCacheOptions = WASM_CACHE_DB_NAME,
  storeName = WASM_CACHE_STORE_NAME
): IndexedDBWasmByteCache {
  return new IndexedDBWasmByteCache(dbNameOrOptions, storeName);
}

/**
 * Loads a SwiftWasm module using:
 * 1. IndexedDB raw-byte cache on warm reload (ETag/SHA-256 validated, wasmFetchMs === 0 on hit).
 * 2. WebAssembly.compileStreaming(fetch(url)) on cold load or after ETag/SHA-256 invalidation,
 *    storing raw Uint8Array bytes (never WebAssembly.Module) into IndexedDB.
 */
export async function loadSwiftWasmWithCache(
  options: LoadSwiftWasmOptions
): Promise<LoadedSwiftWasmResult> {
  const fetchImpl = options.fetchFn ?? fetch;
  const cache = options.cache ?? null;
  const expectedEtag = normalizeEtag(options.expectedEtag);
  const expectedSha256 = options.expectedSha256 ?? null;
  const revalidationMode: 'blocking' | 'background' | 'none' =
    options.revalidationMode ?? (options.revalidateEtag === false ? 'none' : 'blocking');
  let cacheInvalidated = false;

  if (cache) {
    const cached = await cache.getByUrl(options.url);
    if (cached && cached.bytes instanceof Uint8Array && cached.bytes.byteLength > 0) {
      let isFresh = true;

      if (expectedEtag !== null) {
        isFresh = cached.etag === expectedEtag;
      } else if (expectedSha256 !== null) {
        const cachedSha = cached.sha256 ?? extractSha256FromEtag(cached.etag) ?? (await computeSha256Hex(cached.bytes));
        isFresh = cachedSha === expectedSha256;
      } else if (revalidationMode === 'blocking') {
        try {
          const headResp = await fetchImpl(options.url, {
            method: 'HEAD',
            cache: 'no-store',
          });
          if (headResp.ok) {
            const serverEtag = normalizeEtag(headResp.headers.get('etag'));
            if (serverEtag && cached.etag !== serverEtag) {
              isFresh = false;
            }
          }
        } catch {
          // Offline or HEAD unsupported: serve cached bytes
          isFresh = true;
        }
      } else if (revalidationMode === 'background') {
        // Stale-while-revalidate: return cached bytes immediately and refresh asynchronously.
        void (async () => {
          try {
            const headResp = await fetchImpl(options.url, {
              method: 'HEAD',
              cache: 'no-store',
            });
            if (!headResp.ok) {
              options.onBackgroundRevalidate?.({ updated: false, etag: cached.etag });
              return;
            }
            const serverEtag = normalizeEtag(headResp.headers.get('etag'));
            if (!serverEtag || cached.etag === serverEtag) {
              options.onBackgroundRevalidate?.({ updated: false, etag: cached.etag });
              return;
            }
            const freshResp = await fetchImpl(options.url, { cache: 'no-store' });
            if (!freshResp.ok) {
              options.onBackgroundRevalidate?.({
                updated: false,
                etag: cached.etag,
                error: new Error(`Background refresh failed (HTTP ${freshResp.status})`),
              });
              return;
            }
            const freshBuf = await freshResp.arrayBuffer();
            const freshBytes = new Uint8Array(freshBuf);
            const freshEtag = normalizeEtag(freshResp.headers.get('etag')) ?? serverEtag;
            const freshSha256 =
              extractSha256FromEtag(freshEtag) ??
              (!freshEtag ? await computeSha256Hex(freshBytes) : null);
            const freshVersionToken = freshEtag ?? freshSha256 ?? String(freshBytes.byteLength);
            await cache.put({
              cacheKey: buildWasmCacheKey(options.url, freshVersionToken),
              url: options.url,
              etag: freshEtag,
              sha256: freshSha256,
              bytes: freshBytes,
              byteLength: freshBytes.byteLength,
              storedAt: Date.now(),
            });
            options.onBackgroundRevalidate?.({ updated: true, etag: freshEtag });
          } catch (error) {
            // Swallow background network/storage errors so callers never see unhandled rejections.
            options.onBackgroundRevalidate?.({ updated: false, etag: cached.etag, error });
          }
        })();
      }

      if (isFresh) {
        return {
          bytes: cached.bytes,
          telemetry: {
            url: options.url,
            wasmFetchMs: 0,
            wasmCompileMs: 0,
            cacheHit: true,
            etag: cached.etag,
            sha256: cached.sha256 ?? extractSha256FromEtag(cached.etag),
            byteLength: cached.byteLength,
            cacheInvalidated: false,
            streamingCompiled: false,
          },
        };
      }

      // ETag or SHA-256 mismatch: invalidate stale IndexedDB entry
      await cache.deleteByUrl(options.url);
      cacheInvalidated = true;
    }
  }

  // Cold network fetch (or post-invalidation re-fetch)
  const fetchStart = nowMs();
  const resp = await fetchImpl(options.url, {
    cache: cacheInvalidated ? 'no-store' : 'default',
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch ${options.url} (HTTP ${resp.status})`);
  }

  const responseEtag = normalizeEtag(resp.headers.get('etag'));
  const canStream =
    !options.disableStreaming &&
    typeof WebAssembly !== 'undefined' &&
    typeof WebAssembly.compileStreaming === 'function' &&
    typeof resp.clone === 'function';

  let compiledModule: WebAssembly.Module | undefined;
  let rawBytes: Uint8Array;
  let streamingCompiled = false;
  let wasmFetchMs: number;
  let wasmCompileMs: number;

  if (canStream) {
    const allBytes = resp.clone().arrayBuffer();
    const compileStart = nowMs();
    try {
      const [mod, arrayBuf] = await Promise.all([
        WebAssembly.compileStreaming(Promise.resolve(resp)),
        allBytes,
      ]);
      const doneMs = nowMs();
      compiledModule = mod;
      rawBytes = new Uint8Array(arrayBuf);
      streamingCompiled = true;
      wasmFetchMs = Number(Math.max(0.01, doneMs - fetchStart).toFixed(2));
      wasmCompileMs = Number(Math.max(0.01, doneMs - compileStart).toFixed(2));
    } catch {
      // Fallback if response MIME/stream is incompatible with compileStreaming.
      // A module that isn't valid fails again here, with its error.
      const arrayBuf = await allBytes;
      wasmFetchMs = Number(Math.max(0.01, nowMs() - fetchStart).toFixed(2));
      rawBytes = new Uint8Array(arrayBuf);
      const fallbackCompileStart = nowMs();
      compiledModule = await WebAssembly.compile(rawBytes);
      wasmCompileMs = Number(Math.max(0.01, nowMs() - fallbackCompileStart).toFixed(2));
      streamingCompiled = false;
    }
  } else {
    const arrayBuf = await resp.arrayBuffer();
    wasmFetchMs = Number(Math.max(0.01, nowMs() - fetchStart).toFixed(2));
    rawBytes = new Uint8Array(arrayBuf);
    const compileStart = nowMs();
    compiledModule = await WebAssembly.compile(rawBytes);
    wasmCompileMs = Number(Math.max(0.01, nowMs() - compileStart).toFixed(2));
    streamingCompiled = false;
  }

  const sha256FromEtag = extractSha256FromEtag(responseEtag);
  const sha256 =
    sha256FromEtag ?? (cache && !responseEtag ? await computeSha256Hex(rawBytes) : null);
  const versionToken = responseEtag ?? sha256 ?? String(rawBytes.byteLength);

  if (cache) {
    try {
      await cache.put({
        cacheKey: buildWasmCacheKey(options.url, versionToken),
        url: options.url,
        etag: responseEtag,
        sha256,
        bytes: rawBytes,
        byteLength: rawBytes.byteLength,
        storedAt: Date.now(),
      });
    } catch {
      // Best-effort cache write (e.g., quota exceeded in private mode)
    }
  }

  return {
    module: compiledModule,
    bytes: rawBytes,
    telemetry: {
      url: options.url,
      wasmFetchMs,
      wasmCompileMs,
      cacheHit: false,
      etag: responseEtag,
      sha256,
      byteLength: rawBytes.byteLength,
      cacheInvalidated,
      streamingCompiled,
    },
  };
}

interface VirtualFileEntry {
  name: string;
  bytes: Uint8Array;
  ino: bigint;
}

interface OpenFd {
  kind: 'dir' | 'file';
  name: string;
  bytes?: Uint8Array;
  offset: number;
  ino: bigint;
  hostChannel?:
    | 'db_exec'
    | 'db_query'
    | 'media_pick'
    | 'video_cmd'
    | 'audio_cmd'
    | 'sensor_read'
    | 'ble_scan'
    | 'location_query'
    | 'weather_query';
}

export interface SwiftWasmMediaAssetPayload {
  id?: string;
  uri?: string;
  fileName?: string | null;
  mimeType?: string;
  width?: number;
  height?: number;
  base64?: string | null;
}

export interface SwiftWasmMediaPickRequest {
  op?: string;
  matching?: string;
  maxSelectionCount?: number;
}

export interface SwiftWasmMediaPickResponse {
  canceled: boolean;
  assets: SwiftWasmMediaAssetPayload[];
}

export interface SwiftWasmVideoCommandRequest {
  op?: string;
  url?: string;
  status?: string;
  error?: string;
  isLoaded?: boolean;
  isPlaying?: boolean;
  rate?: number;
  positionMs?: number;
  durationMs?: number;
  isMuted?: boolean;
  volume?: number;
}

export interface SwiftWasmMediaBridge {
  pickMedia?: (req: SwiftWasmMediaPickRequest) => SwiftWasmMediaPickResponse;
  videoCmd?: (req: SwiftWasmVideoCommandRequest) => { ok: boolean } | void;
}

export interface MockBridgeBusMediaAdapter {
  getImagePickerAssets(): Array<{
    uri: string;
    width: number;
    height: number;
    fileName?: string | null;
    mimeType?: string;
    base64?: string | null;
    bytes?: Uint8Array;
  }> | null;
  setMediaPlaybackState(
    kind: 'audio' | 'video',
    patch: {
      uri?: string | null;
      isLoaded?: boolean;
      isPlaying?: boolean;
      positionMs?: number;
      durationMs?: number;
      volume?: number;
      isMuted?: boolean;
      rate?: number;
    }
  ): unknown;
  recordCall?(entry: {
    module: string;
    method: string;
    args?: unknown[];
    status: 'ok' | 'error';
    result?: unknown;
    error?: string;
  }): unknown;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

/**
 * Adapts a `MockBridgeBus` instance into a `SwiftWasmMediaBridge` so
 * `PhotosUI` (`openpeach_host.media_pick`) and `AVKit` (`openpeach_host.video_cmd`)
 * share reactive state with the Simulator Mock Control Panel.
 */
export function createMockBusMediaBridge(bus: MockBridgeBusMediaAdapter): SwiftWasmMediaBridge {
  return {
    pickMedia(req: SwiftWasmMediaPickRequest): SwiftWasmMediaPickResponse {
      const rawAssets = bus.getImagePickerAssets();
      if (!rawAssets || rawAssets.length === 0) {
        bus.recordCall?.({
          module: 'PhotosUI',
          method: 'media_pick',
          args: [req],
          status: 'ok',
          result: { canceled: true, count: 0 },
        });
        return { canceled: true, assets: [] };
      }

      const maxCount =
        typeof req.maxSelectionCount === 'number' && req.maxSelectionCount > 0
          ? req.maxSelectionCount
          : rawAssets.length;
      const sliced = rawAssets.slice(0, maxCount).map((asset, idx) => {
        let base64 = asset.base64 ?? null;
        if (!base64 && asset.bytes && asset.bytes.byteLength > 0) {
          base64 = bytesToBase64(asset.bytes);
        } else if (!base64 && asset.uri?.startsWith('data:')) {
          const commaIdx = asset.uri.indexOf(',');
          if (commaIdx >= 0) {
            base64 = asset.uri.slice(commaIdx + 1);
          }
        }
        return {
          id: asset.fileName ?? `mock-photo-${idx}`,
          uri: asset.uri,
          fileName: asset.fileName ?? null,
          mimeType: asset.mimeType ?? 'image/png',
          width: asset.width,
          height: asset.height,
          base64,
        };
      });

      bus.recordCall?.({
        module: 'PhotosUI',
        method: 'media_pick',
        args: [req],
        status: 'ok',
        result: { canceled: false, count: sliced.length },
      });
      return { canceled: false, assets: sliced };
    },

    videoCmd(req: SwiftWasmVideoCommandRequest): { ok: boolean } {
      const isError = req.status === 'failed' || req.op === 'error';
      bus.setMediaPlaybackState('video', {
        uri: req.url ?? null,
        isLoaded: Boolean(req.isLoaded && !isError),
        isPlaying: Boolean(req.isPlaying && !isError),
        positionMs: typeof req.positionMs === 'number' ? req.positionMs : 0,
        durationMs: typeof req.durationMs === 'number' ? req.durationMs : 0,
        rate: typeof req.rate === 'number' ? req.rate : 0,
        isMuted: Boolean(req.isMuted),
        volume: typeof req.volume === 'number' ? req.volume : 1,
      });
      bus.recordCall?.({
        module: 'AVKit',
        method: `video_cmd:${req.op ?? 'update'}`,
        args: [req],
        status: isError ? 'error' : 'ok',
        result: { status: req.status, isPlaying: req.isPlaying, positionMs: req.positionMs },
        error: isError ? req.error || 'Invalid media URL' : undefined,
      });
      return { ok: !isError };
    },
  };
}

export interface SwiftWasmSensorReadRequest {
  op?: string;
  sensor?: 'accelerometer' | 'gyroscope' | 'magnetometer' | 'deviceMotion' | string;
  intervalMs?: number;
}

export interface SwiftWasmBleScanRequest {
  op?:
    | 'scan'
    | 'connect'
    | 'disconnect'
    | 'discoverServices'
    | 'discoverCharacteristics'
    | 'readValue'
    | 'setNotifyValue'
    | 'writeValue'
    | 'poll'
    | string;
  peripheralId?: string;
  serviceUUID?: string;
  serviceUUIDs?: string[];
  characteristicUUID?: string;
  characteristicUUIDs?: string[];
  enabled?: boolean;
  base64?: string;
  withResponse?: boolean;
}

export interface SwiftWasmSensorBridge {
  sensorRead(req: SwiftWasmSensorReadRequest): Record<string, unknown>;
  bleScan(req: SwiftWasmBleScanRequest): Record<string, unknown>;
  dispose?(): void;
}

export interface MockBridgeBusSensorAdapter {
  getSensorReading(sensor: 'accelerometer' | 'gyroscope' | 'magnetometer'): {
    x: number;
    y: number;
    z: number;
    intervalMs: number;
    timestamp: number;
  };
  setSensorUpdateInterval?(
    sensor: 'accelerometer' | 'gyroscope' | 'magnetometer',
    intervalMs: number
  ): void;
  getBlePeripherals(): Array<{
    id: string;
    name: string | null;
    rssi: number;
    services: string[];
    characteristics: Array<{
      uuid: string;
      serviceUuid?: string;
      value?: string | null;
      notifyValue?: string | null;
      isReadable?: boolean;
      isWritableWithResponse?: boolean;
      isWritableWithoutResponse?: boolean;
      isNotifiable?: boolean;
    }>;
    notifyValue?: string | null;
    connected?: boolean;
    advertising?: boolean;
  }>;
  upsertBlePeripheral(peripheral: any): any;
  addBleNotifyListener?(
    listener: (event: {
      peripheralId: string;
      characteristicUuid?: string;
      value?: string | null;
      notifyValue?: string | null;
      timestamp: number;
    }) => void
  ): () => void;
  recordCall?(entry: {
    module: any;
    method: string;
    args?: unknown[];
    status: 'ok' | 'error';
    result?: unknown;
    error?: string;
  }): unknown;
}

function parseMockBlePayloadToWire(raw: string | null | undefined): {
  base64?: string;
  value?: string;
} {
  if (raw === null || raw === undefined) return {};
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith('hex:')) {
    const hex = trimmed.slice(4).replace(/[^0-9a-fA-F]/g, '');
    const byteCount = Math.floor(hex.length / 2);
    const bytes = new Uint8Array(byteCount);
    for (let i = 0; i < byteCount; i++) {
      bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return { base64: bytesToBase64(bytes) };
  }
  if (trimmed.toLowerCase().startsWith('base64:')) {
    return { base64: trimmed.slice(7).trim() };
  }
  return {
    value: raw,
    base64: bytesToBase64(new TextEncoder().encode(raw)),
  };
}

/**
 * Adapts a `MockBridgeBus` instance into a `SwiftWasmSensorBridge` so
 * `CoreMotion` (`openpeach_host.sensor_read`) and `CoreBluetooth` (`openpeach_host.ble_scan`)
 * share live reactive state with the Simulator Mock Control Panel.
 */
export function createMockBusSensorBridge(bus: MockBridgeBusSensorAdapter): SwiftWasmSensorBridge {
  const pendingNotifications = new Map<
    string,
    Array<{ characteristicUUID?: string; base64?: string; value?: string; timestamp: number }>
  >();

  const unsubNotify = bus.addBleNotifyListener?.((event) => {
    const list = pendingNotifications.get(event.peripheralId) ?? [];
    const wire = parseMockBlePayloadToWire(event.value ?? event.notifyValue);
    list.push({
      ...(event.characteristicUuid ? { characteristicUUID: event.characteristicUuid.toUpperCase() } : {}),
      ...wire,
      timestamp: event.timestamp,
    });
    pendingNotifications.set(event.peripheralId, list);
  });

  const findPeripheral = (peripheralId: string | undefined) => {
    if (!peripheralId) return undefined;
    return bus.getBlePeripherals().find((p) => p.id === peripheralId);
  };

  return {
    sensorRead(req: SwiftWasmSensorReadRequest): Record<string, unknown> {
      const sensor = req.sensor ?? 'accelerometer';
      if (
        typeof req.intervalMs === 'number' &&
        req.intervalMs > 0 &&
        (sensor === 'accelerometer' || sensor === 'gyroscope' || sensor === 'magnetometer')
      ) {
        bus.setSensorUpdateInterval?.(sensor, req.intervalMs);
      }
      const accelerometer = bus.getSensorReading('accelerometer');
      const gyroscope = bus.getSensorReading('gyroscope');
      const magnetometer = bus.getSensorReading('magnetometer');
      bus.recordCall?.({
        module: 'expo-sensors',
        method: `sensor_read:${sensor}`,
        args: [req],
        status: 'ok',
        result: { accelerometer, gyroscope },
      });
      return {
        ok: true,
        accelerometer,
        gyroscope,
        magnetometer,
      };
    },

    bleScan(req: SwiftWasmBleScanRequest): Record<string, unknown> {
      const op = req.op ?? 'scan';
      if (op === 'scan') {
        const filterSet =
          Array.isArray(req.serviceUUIDs) && req.serviceUUIDs.length > 0
            ? new Set(req.serviceUUIDs.map((s) => s.toUpperCase()))
            : null;
        const peripherals = bus
          .getBlePeripherals()
          .filter((p) => p.advertising !== false)
          .filter((p) => {
            if (!filterSet) return true;
            return p.services.some((s) => filterSet.has(s.toUpperCase()));
          })
          .map((p) => ({
            id: p.id,
            name: p.name,
            rssi: p.rssi,
            services: p.services,
            connected: Boolean(p.connected),
            advertising: p.advertising !== false,
          }));
        bus.recordCall?.({
          module: 'react-native-ble-plx',
          method: 'ble_scan:scan',
          args: [req],
          status: 'ok',
          result: { count: peripherals.length },
        });
        return { ok: true, state: 'poweredOn', peripherals };
      }

      if (op === 'connect') {
        const p = findPeripheral(req.peripheralId);
        if (!p) {
          return { ok: false, error: `Peripheral "${req.peripheralId ?? ''}" not found` };
        }
        bus.upsertBlePeripheral({ ...p, connected: true });
        bus.recordCall?.({
          module: 'react-native-ble-plx',
          method: 'ble_scan:connect',
          args: [p.id],
          status: 'ok',
        });
        return { ok: true, connected: true, peripheralId: p.id };
      }

      if (op === 'disconnect') {
        const p = findPeripheral(req.peripheralId);
        if (p) {
          bus.upsertBlePeripheral({ ...p, connected: false });
        }
        if (req.peripheralId) {
          pendingNotifications.delete(req.peripheralId);
        }
        bus.recordCall?.({
          module: 'react-native-ble-plx',
          method: 'ble_scan:disconnect',
          args: [req.peripheralId],
          status: 'ok',
        });
        return { ok: true, connected: false };
      }

      if (op === 'discoverServices') {
        const p = findPeripheral(req.peripheralId);
        if (!p) return { ok: false, services: [] };
        return { ok: true, services: p.services };
      }

      if (op === 'discoverCharacteristics') {
        const p = findPeripheral(req.peripheralId);
        if (!p) return { ok: false, characteristics: [] };
        const svcUpper = req.serviceUUID?.toUpperCase();
        const chars = p.characteristics
          .filter((c) => !svcUpper || !c.serviceUuid || c.serviceUuid.toUpperCase() === svcUpper)
          .map((c) => ({
            uuid: c.uuid,
            serviceUuid: c.serviceUuid ?? svcUpper ?? '',
            isReadable: c.isReadable ?? true,
            isWritableWithResponse: c.isWritableWithResponse ?? false,
            isWritableWithoutResponse: c.isWritableWithoutResponse ?? false,
            isNotifiable: c.isNotifiable ?? true,
            ...parseMockBlePayloadToWire(c.value ?? c.notifyValue ?? p.notifyValue ?? null),
          }));
        return { ok: true, characteristics: chars };
      }

      if (op === 'readValue') {
        const p = findPeripheral(req.peripheralId);
        if (!p) return { ok: false };
        const charUpper = req.characteristicUUID?.toUpperCase();
        const ch = p.characteristics.find((c) => c.uuid.toUpperCase() === charUpper);
        const raw = ch?.value ?? p.notifyValue ?? null;
        return { ok: true, ...parseMockBlePayloadToWire(raw) };
      }

      if (op === 'setNotifyValue') {
        const p = findPeripheral(req.peripheralId);
        if (!p) return { ok: false, notifications: [] };
        const queued = req.enabled ? (pendingNotifications.get(p.id) ?? []) : [];
        if (req.enabled) {
          pendingNotifications.set(p.id, []);
        }
        return { ok: true, enabled: Boolean(req.enabled), notifications: queued };
      }

      if (op === 'writeValue') {
        const p = findPeripheral(req.peripheralId);
        if (!p) return { ok: false };
        const charUpper = req.characteristicUUID?.toUpperCase();
        const updatedChars = p.characteristics.map((c) =>
          c.uuid.toUpperCase() === charUpper && req.base64
            ? { ...c, value: `base64:${req.base64}` }
            : c
        );
        bus.upsertBlePeripheral({ ...p, characteristics: updatedChars });
        return { ok: true };
      }

      if (op === 'poll') {
        const p = findPeripheral(req.peripheralId);
        if (!p || !p.connected) {
          if (req.peripheralId) {
            pendingNotifications.delete(req.peripheralId);
          }
          return { ok: true, connected: false, disconnected: true, notifications: [] };
        }
        const queued = pendingNotifications.get(p.id) ?? [];
        pendingNotifications.set(p.id, []);
        return { ok: true, connected: true, disconnected: false, notifications: queued };
      }

      return { ok: true };
    },

    dispose(): void {
      unsubNotify?.();
      pendingNotifications.clear();
    },
  };
}

const ERRNO_SUCCESS = 0;
const ERRNO_BADF = 8;
const ERRNO_INVAL = 28;
const ERRNO_NOENT = 44;
const ERRNO_NOSYS = 52;

const FILETYPE_CHARACTER_DEVICE = 2;
const FILETYPE_DIRECTORY = 3;
const FILETYPE_REGULAR_FILE = 4;
/** `__WASI_RIGHTS_*` of wasi-libc's wasip1.h. */
const ALL_RIGHTS = 0xffffffffffffffffn;
/** Without FD_SEEK and FD_TELL, isatty() is true and libc writes each line at once, not each full buffer. */
const TERMINAL_RIGHTS = ALL_RIGHTS & ~((1n << 2n) | (1n << 5n));

function normalizeVirtualPath(raw: string): string {
  let p = raw.replace(/\\/g, '/').trim();
  while (p.startsWith('./')) p = p.slice(2);
  while (p.startsWith('/')) p = p.slice(1);
  while (p.endsWith('/') && p.length > 0) p = p.slice(0, -1);
  if (p === '.' || p === '') return '';
  return p;
}

export const OPENPEACH_WASM_APP_ENTRY_SECTION = 'openpeach.entry';

function encodeUleb128(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

const sharedWasmEntryEncoder = new TextEncoder();
const OPENPEACH_WASM_APP_ENTRY_SECTION_BYTES = sharedWasmEntryEncoder.encode(
  OPENPEACH_WASM_APP_ENTRY_SECTION
);
const OPENPEACH_WASM_APP_ENTRY_NAME_LEN_BYTES = encodeUleb128(
  OPENPEACH_WASM_APP_ENTRY_SECTION_BYTES.byteLength
);

/**
 * Encodes the standard WebAssembly custom section (`openpeach.entry`) bytes
 * for a Swift `@main` App struct or `UIApplicationDelegate` type name.
 */
export function encodeWasmAppEntrySection(appEntryName: string): Uint8Array | null {
  const trimmed = appEntryName.trim();
  if (!trimmed) return null;
  const payloadBytes = sharedWasmEntryEncoder.encode(trimmed);
  const sectionPayloadLen =
    OPENPEACH_WASM_APP_ENTRY_NAME_LEN_BYTES.length +
    OPENPEACH_WASM_APP_ENTRY_SECTION_BYTES.byteLength +
    payloadBytes.byteLength;
  const sectionLenBytes = encodeUleb128(sectionPayloadLen);
  const section = new Uint8Array(1 + sectionLenBytes.length + sectionPayloadLen);
  let offset = 0;
  section[offset++] = 0x00;
  section.set(sectionLenBytes, offset);
  offset += sectionLenBytes.length;
  section.set(OPENPEACH_WASM_APP_ENTRY_NAME_LEN_BYTES, offset);
  offset += OPENPEACH_WASM_APP_ENTRY_NAME_LEN_BYTES.length;
  section.set(OPENPEACH_WASM_APP_ENTRY_SECTION_BYTES, offset);
  offset += OPENPEACH_WASM_APP_ENTRY_SECTION_BYTES.byteLength;
  section.set(payloadBytes, offset);
  return section;
}

/**
 * Appends a standard WebAssembly custom section, unless the module already ends with the same one.
 */
export function appendWasmCustomSection(
  wasmBytes: Uint8Array,
  sectionName: string,
  payload: string
): Uint8Array {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(sectionName);
  const payloadBytes = encoder.encode(payload);
  const nameLenBytes = encodeUleb128(nameBytes.byteLength);
  const sectionPayloadLen = nameLenBytes.length + nameBytes.byteLength + payloadBytes.byteLength;
  const section = new Uint8Array([0x00, ...encodeUleb128(sectionPayloadLen), ...nameLenBytes, ...nameBytes, ...payloadBytes]);
  const start = wasmBytes.byteLength - section.byteLength;
  if (start >= 0 && section.every((byte, at) => wasmBytes[start + at] === byte)) return wasmBytes;
  const out = new Uint8Array(wasmBytes.byteLength + section.byteLength);
  out.set(wasmBytes);
  out.set(section, wasmBytes.byteLength);
  return out;
}

function readWasmCustomSection(module: WebAssembly.Module, sectionName: string): string | null {
  if (typeof WebAssembly.Module.customSections !== 'function') return null;
  const last = WebAssembly.Module.customSections(module, sectionName).at(-1);
  return last ? new TextDecoder().decode(new Uint8Array(last)) : null;
}

/**
 * Appends a custom section (`openpeach.entry`) carrying the real Swift `@main` App struct or
 * `UIApplicationDelegate` type name.
 */
export function appendWasmAppEntrySection(
  wasmBytes: Uint8Array,
  appEntryName: string
): Uint8Array {
  const trimmed = appEntryName.trim();
  if (!trimmed) return wasmBytes;
  return appendWasmCustomSection(wasmBytes, OPENPEACH_WASM_APP_ENTRY_SECTION, trimmed);
}

/**
 * Reads the embedded Swift `@main` entry type name from a compiled WebAssembly module's
 * `openpeach.entry` custom section, or `null` when none was recorded.
 */
export function readWasmAppEntryName(module: WebAssembly.Module): string | null {
  return readWasmCustomSection(module, OPENPEACH_WASM_APP_ENTRY_SECTION)?.trim() || null;
}

/**
 * Formats a JS `Date.prototype.getTimezoneOffset()` (minutes west of UTC, e.g. `-540` for UTC+9,
 * `+420` for UTC-7) as a standard POSIX `TZ` string (`UTC-9:00`, `UTC+7:00`, `UTC+0:00`).
 * POSIX `TZ` uses the same sign convention as JS `getTimezoneOffset()` (positive = west of UTC).
 */
export function formatPosixTzFromOffsetMinutes(offsetMinutes: number): string {
  const total = Math.trunc(Number.isFinite(offsetMinutes) ? offsetMinutes : 0);
  const sign = total >= 0 ? '+' : '-';
  const abs = Math.abs(total);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return `UTC${sign}${hours}:${String(mins).padStart(2, '0')}`;
}

export interface InstantiateSwiftWasmOptions {
  wasmBytes?: ArrayBuffer | Uint8Array;
  wasmModule?: WebAssembly.Module;
  url?: string;
  /** Real Swift `@main` entry type name (`App` struct or `UIApplicationDelegate`), or `null` when unknown. */
  appName?: string | null;
  previewId?: string | null;
  expectedEtag?: string | null;
  expectedSha256?: string | null;
  cache?: WasmByteCacheStore | null;
  fetchFn?: typeof fetch;
  revalidateEtag?: boolean;
  disableStreaming?: boolean;
  files?: Record<string, Uint8Array | string>;
  /** Optional overrides for `openpeach_host` WASI/host bridge imports (`db_exec`, `db_query`, `sensor_read`, `media_pick`, `video_cmd`, `ble_scan`). */
  hostImports?: Partial<OpenPeachHostImports>;
  /** Optional SwiftData host store whose `db_exec`/`db_query` imports bind directly to this Wasm instance's linear memory. */
  swiftDataHost?: {
    exec?(req: any): any;
    query?(req: any): any;
    createWasmHostImports(
      getMemoryU8: () => Uint8Array
    ): Partial<OpenPeachHostImports>;
  };
  /** Optional PhotosUI/AVKit media bridge (`media_pick` & `video_cmd`) backed by `MockBridgeBus`. */
  mediaBridge?: SwiftWasmMediaBridge;
  /** Optional CoreMotion/CoreBluetooth sensor bridge (`sensor_read` & `ble_scan`) backed by `MockBridgeBus`. */
  sensorBridge?: SwiftWasmSensorBridge;
  /** Optional CoreLocation/WeatherKit host bridge (`location_query` & `weather_query`) backed by presets or `MockBridgeBus`. */
  locationWeatherBridge?: SwiftWasmLocationWeatherBridge;
  /** Optional callback fired when SwiftWasm writes a JSON audio command to `/.openpeach_host/audio_cmd`. */
  onAudioCommand?: (payload: SwiftWasmAudioCommand) => void;
  /** Optional `SceneCommitApplier` receiving binary commits from `op_commit` (defaults to a fresh instance). */
  commitApplier?: SceneCommitApplier;
  /** Optional callback fired after `op_commit` applies a commit buffer. */
  onCommit?: (sequence: number, applier: SceneCommitApplier) => void;
  /** Active device preset backing `op_screen_metrics` and `op_frame_clock` (defaults to `resolveDevicePreset()`). */
  device?: DevicePresetId | DevicePreset;
  /** Screen orientation backing `op_screen_metrics` (defaults to `'portrait'`). */
  orientation?: ScreenOrientation;
  /** User interface style backing `op_screen_metrics` (defaults to `'light'`). */
  colorScheme?: 'light' | 'dark';
  /** Active BiDi layout direction (`'ltr'` default or `'rtl'`). */
  layoutDirection?: 'ltr' | 'rtl';
  /** Active BCP-47 locale tag (e.g. `'en-US'`, `'ar-SA'`, `'ja-JP'`). */
  locale?: string;
  /** Maximum consecutive self-invalidating `runLoopTick()` turns before circuit-breaking runaway loops (default 64). */
  maxConsecutiveTicks?: number;
  /** Monotonic host clock in seconds backing `op_clock_now` and `op_presentation_value` (defaults to `performance.now() / 1000`). */
  clockNow?: () => number;
  /** Optional host timezone offset in minutes west of UTC (same sign as `Date.prototype.getTimezoneOffset()`). Defaults to the host's local timezone. */
  timeZoneOffsetMinutes?: number;
  /** Text measurer provider backing `op_text_measure` (defaults to `getTextMeasurer`). */
  textMeasurer?: () => TextMeasurer | null;
  /** Resolves named or bundle images for `op_image_info` and maps image ids into `SceneCommitApplier`. */
  resolveImageInfo?: (name: string) => SwiftWasmImageInfoEntry | null | undefined;
  /** Registers font bytes for `op_font_register` and returns the registered family name. */
  registerFont?: (bytes: Uint8Array) => string | null | undefined;
  /** Optional Phase B HTTP Range deferred pack loader for on-demand fonts, ICU/Unicode tables, and assets. */
  deferredPackLoader?: DeferredPackLoader;
  /**
   * What the app was launched with, passed on unchanged as its WASI arguments behind the app name
   * (`CommandLine.arguments`, `ProcessInfo.processInfo.arguments`).
   */
  launchArguments?: readonly string[];
  /** Reaches the C library of an app that needs one hosted (defaults to the page's dev server). */
  cModuleTransport?: CModuleTransport;
  /**
   * Runs after one of the C library's threads called back into the app, which then has work for its
   * next run-loop tick. Without it, `runLoopTick()` keeps asking for frames so none is missed.
   */
  onCModuleCallback?: () => void;
  /** When true (default), invokes `op_app_init()` automatically after WASI `_start` if exported. */
  autoInit?: boolean;
}

export async function instantiateSwiftWasmApp(
  options: InstantiateSwiftWasmOptions
): Promise<SwiftWasmLandmarksHandle> {
  const bootStartMs = nowMs();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const locationWeatherBridge =
    options.locationWeatherBridge ?? createLocationWeatherBridge();

  const fileMap = new Map<string, VirtualFileEntry>();
  const fileList: VirtualFileEntry[] = [];
  let nextIno = 10n;
  for (const [rawName, content] of Object.entries(options.files ?? {})) {
    const name = normalizeVirtualPath(rawName);
    if (!name) continue;
    const bytes = typeof content === 'string' ? encoder.encode(content) : content;
    const entry: VirtualFileEntry = { name, bytes, ino: nextIno++ };
    fileMap.set(name, entry);
    fileList.push(entry);
  }

  // Open file descriptors: 0=stdin, 1=stdout, 2=stderr, 3=preopened root dir "/"
  const fds = new Map<number, OpenFd>();
  fds.set(3, { kind: 'dir', name: '/', offset: 0, ino: 1n });
  let nextFd = 4;

  let memory!: WebAssembly.Memory;
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const audioCommands: SwiftWasmAudioCommand[] = [];

  const getView = () => new DataView(memory.buffer);
  const getU8 = () => new Uint8Array(memory.buffer);

  function writeFilestat(ptr: number, filetype: number, size: bigint, ino: bigint) {
    const dv = getView();
    // WASI filestat (64 bytes):
    // 0: dev (u64), 8: ino (u64), 16: filetype (u8 + 7 pad), 24: nlink (u64),
    // 32: size (u64), 40: atim (u64), 48: mtim (u64), 56: ctim (u64)
    dv.setBigUint64(ptr + 0, 1n, true);
    dv.setBigUint64(ptr + 8, ino, true);
    dv.setUint8(ptr + 16, filetype);
    for (let i = 17; i < 24; i++) dv.setUint8(ptr + i, 0);
    dv.setBigUint64(ptr + 24, 1n, true);
    dv.setBigUint64(ptr + 32, size, true);
    const nowNs = BigInt(Date.now()) * 1_000_000n;
    dv.setBigUint64(ptr + 40, nowNs, true);
    dv.setBigUint64(ptr + 48, nowNs, true);
    dv.setBigUint64(ptr + 56, nowNs, true);
  }

  let argv: readonly string[] = ['openpeach_app.wasm'];
  const tzOffsetMinutes =
    typeof options.timeZoneOffsetMinutes === 'number' && Number.isFinite(options.timeZoneOffsetMinutes)
      ? options.timeZoneOffsetMinutes
      : new Date().getTimezoneOffset();
  const envVars: string[] = [
    'OPENPEACH_RUNTIME=swiftwasm',
    `TZ=${formatPosixTzFromOffsetMinutes(tzOffsetMinutes)}`,
    ...(options.layoutDirection ? [`OPENPEACH_LAYOUT_DIRECTION=${options.layoutDirection}`] : []),
    ...(options.locale ? [`LANG=${options.locale}`, `LC_ALL=${options.locale}`, `OPENPEACH_LOCALE=${options.locale}`] : []),
  ];

  const wasi: Record<string, (...args: any[]) => any> = {
    args_sizes_get(argcPtr: number, argvBufSizePtr: number) {
      const dv = getView();
      dv.setUint32(argcPtr, argv.length, true);
      let total = 0;
      for (const a of argv) total += encoder.encode(a).length + 1;
      dv.setUint32(argvBufSizePtr, total, true);
      return ERRNO_SUCCESS;
    },
    args_get(argvPtr: number, argvBufPtr: number) {
      const dv = getView();
      const u8 = getU8();
      let bufOffset = argvBufPtr;
      for (let i = 0; i < argv.length; i++) {
        dv.setUint32(argvPtr + i * 4, bufOffset, true);
        const bytes = encoder.encode(argv[i]);
        u8.set(bytes, bufOffset);
        u8[bufOffset + bytes.length] = 0;
        bufOffset += bytes.length + 1;
      }
      return ERRNO_SUCCESS;
    },
    environ_sizes_get(countPtr: number, bufSizePtr: number) {
      const dv = getView();
      dv.setUint32(countPtr, envVars.length, true);
      let total = 0;
      for (const e of envVars) total += encoder.encode(e).length + 1;
      dv.setUint32(bufSizePtr, total, true);
      return ERRNO_SUCCESS;
    },
    environ_get(environPtr: number, environBufPtr: number) {
      const dv = getView();
      const u8 = getU8();
      let bufOffset = environBufPtr;
      for (let i = 0; i < envVars.length; i++) {
        dv.setUint32(environPtr + i * 4, bufOffset, true);
        const bytes = encoder.encode(envVars[i]);
        u8.set(bytes, bufOffset);
        u8[bufOffset + bytes.length] = 0;
        bufOffset += bytes.length + 1;
      }
      return ERRNO_SUCCESS;
    },
    clock_res_get(_id: number, resPtr: number) {
      getView().setBigUint64(resPtr, 1_000_000n, true);
      return ERRNO_SUCCESS;
    },
    clock_time_get(_id: number, _precision: bigint, timePtr: number) {
      const nowNs = BigInt(Date.now()) * 1_000_000n;
      getView().setBigUint64(timePtr, nowNs, true);
      return ERRNO_SUCCESS;
    },
    random_get(bufPtr: number, bufLen: number) {
      const target = getU8().subarray(bufPtr, bufPtr + bufLen);
      if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        crypto.getRandomValues(target);
      } else {
        for (let i = 0; i < bufLen; i++) target[i] = (i * 73 + 19) & 0xff;
      }
      return ERRNO_SUCCESS;
    },
    fd_prestat_get(fd: number, bufPtr: number) {
      if (fd !== 3) return ERRNO_BADF;
      const dv = getView();
      // prestat: tag (u8 = 0 for dir), pad, pr_name_len (u32 at offset 4)
      dv.setUint8(bufPtr, 0);
      dv.setUint32(bufPtr + 4, 1, true); // "/"
      return ERRNO_SUCCESS;
    },
    fd_prestat_dir_name(fd: number, pathPtr: number, pathLen: number) {
      if (fd !== 3) return ERRNO_BADF;
      const u8 = getU8();
      if (pathLen >= 1) u8[pathPtr] = 0x2f; // '/'
      return ERRNO_SUCCESS;
    },
    fd_fdstat_get(fd: number, statPtr: number) {
      const dv = getView();
      let filetype = FILETYPE_CHARACTER_DEVICE;
      if (fd >= 3) {
        const entry = fds.get(fd);
        if (!entry) return ERRNO_BADF;
        filetype = entry.kind === 'dir' ? FILETYPE_DIRECTORY : FILETYPE_REGULAR_FILE;
      }
      // fdstat (24 bytes):
      // 0: fs_filetype (u8), 2: fs_flags (u16), 8: fs_rights_base (u64), 16: fs_rights_inheriting (u64)
      dv.setUint8(statPtr, filetype);
      dv.setUint16(statPtr + 2, 0, true);
      const rights = filetype === FILETYPE_CHARACTER_DEVICE ? TERMINAL_RIGHTS : ALL_RIGHTS;
      dv.setBigUint64(statPtr + 8, rights, true);
      dv.setBigUint64(statPtr + 16, rights, true);
      return ERRNO_SUCCESS;
    },
    fd_fdstat_set_flags() {
      return ERRNO_SUCCESS;
    },
    fd_filestat_get(fd: number, statPtr: number) {
      if (fd < 3) {
        writeFilestat(statPtr, FILETYPE_CHARACTER_DEVICE, 0n, BigInt(fd));
        return ERRNO_SUCCESS;
      }
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      if (entry.kind === 'dir') {
        writeFilestat(statPtr, FILETYPE_DIRECTORY, 0n, entry.ino);
      } else {
        writeFilestat(statPtr, FILETYPE_REGULAR_FILE, BigInt(entry.bytes?.length ?? 0), entry.ino);
      }
      return ERRNO_SUCCESS;
    },
    path_filestat_get(
      dirFd: number,
      _flags: number,
      pathPtr: number,
      pathLen: number,
      statPtr: number
    ) {
      if (!fds.has(dirFd)) return ERRNO_BADF;
      const rawPath = decoder.decode(getU8().subarray(pathPtr, pathPtr + pathLen));
      const norm = normalizeVirtualPath(rawPath);
      if (norm === '') {
        writeFilestat(statPtr, FILETYPE_DIRECTORY, 0n, 1n);
        return ERRNO_SUCCESS;
      }
      const file = fileMap.get(norm);
      if (!file) return ERRNO_NOENT;
      writeFilestat(statPtr, FILETYPE_REGULAR_FILE, BigInt(file.bytes.length), file.ino);
      return ERRNO_SUCCESS;
    },
    path_open(
      dirFd: number,
      _dirflags: number,
      pathPtr: number,
      pathLen: number,
      _oflags: number,
      _fsRightsBase: bigint,
      _fsRightsInheriting: bigint,
      _fdflags: number,
      openedFdPtr: number
    ) {
      const parent = fds.get(dirFd);
      if (!parent || parent.kind !== 'dir') return ERRNO_BADF;
      const rawPath = decoder.decode(getU8().subarray(pathPtr, pathPtr + pathLen));
      const norm = normalizeVirtualPath(rawPath);

      if (norm === '') {
        const fd = nextFd++;
        fds.set(fd, { kind: 'dir', name: '/', offset: 0, ino: 1n });
        getView().setUint32(openedFdPtr, fd, true);
        return ERRNO_SUCCESS;
      }

      if (
        norm === '.openpeach_host/db_exec' ||
        norm === '.openpeach_host/db_query' ||
        norm === '.openpeach_host/media_pick' ||
        norm === '.openpeach_host/video_cmd' ||
        norm === '.openpeach_host/audio_cmd' ||
        norm === '.openpeach_host/sensor_read' ||
        norm === '.openpeach_host/ble_scan' ||
        norm === '.openpeach_host/location_query' ||
        norm === '.openpeach_host/weather_query'
      ) {
        const channel = norm.endsWith('db_exec')
          ? 'db_exec'
          : norm.endsWith('db_query')
            ? 'db_query'
            : norm.endsWith('media_pick')
              ? 'media_pick'
              : norm.endsWith('video_cmd')
                ? 'video_cmd'
                : norm.endsWith('audio_cmd')
                  ? 'audio_cmd'
                  : norm.endsWith('sensor_read')
                    ? 'sensor_read'
                    : norm.endsWith('ble_scan')
                      ? 'ble_scan'
                      : norm.endsWith('location_query')
                        ? 'location_query'
                        : 'weather_query';
        const fd = nextFd++;
        fds.set(fd, {
          kind: 'file',
          name: norm,
          bytes: new Uint8Array(0),
          offset: 0,
          ino: nextIno++,
          hostChannel: channel,
        });
        getView().setUint32(openedFdPtr, fd, true);
        return ERRNO_SUCCESS;
      }

      const file = fileMap.get(norm);
      if (!file) return ERRNO_NOENT;

      const fd = nextFd++;
      fds.set(fd, {
        kind: 'file',
        name: file.name,
        bytes: file.bytes,
        offset: 0,
        ino: file.ino,
      });
      getView().setUint32(openedFdPtr, fd, true);
      return ERRNO_SUCCESS;
    },
    fd_readdir(
      fd: number,
      bufPtr: number,
      bufLen: number,
      cookie: bigint,
      bufusedPtr: number
    ) {
      const entry = fds.get(fd);
      if (!entry || entry.kind !== 'dir') return ERRNO_BADF;

      const dv = getView();
      const u8 = getU8();
      let written = 0;
      const startIndex = Number(cookie);

      for (let i = startIndex; i < fileList.length; i++) {
        const file = fileList[i];
        const nameBytes = encoder.encode(file.name);
        const recSize = 24 + nameBytes.length;

        if (written + 24 > bufLen) {
          // Not enough room for dirent header; stop and tell caller how much we wrote
          break;
        }
        // WASI dirent (24 bytes):
        // 0: d_next (u64), 8: d_ino (u64), 16: d_namlen (u32), 20: d_type (u8)
        dv.setBigUint64(bufPtr + written + 0, BigInt(i + 1), true);
        dv.setBigUint64(bufPtr + written + 8, file.ino, true);
        dv.setUint32(bufPtr + written + 16, nameBytes.length, true);
        dv.setUint8(bufPtr + written + 20, FILETYPE_REGULAR_FILE);
        dv.setUint8(bufPtr + written + 21, 0);
        dv.setUint8(bufPtr + written + 22, 0);
        dv.setUint8(bufPtr + written + 23, 0);

        const remainingForName = bufLen - (written + 24);
        const copyLen = Math.min(nameBytes.length, remainingForName);
        u8.set(nameBytes.subarray(0, copyLen), bufPtr + written + 24);
        written += 24 + copyLen;

        if (copyLen < nameBytes.length) {
          break;
        }
        if (written >= bufLen) break;
      }

      dv.setUint32(bufusedPtr, written, true);
      return ERRNO_SUCCESS;
    },
    fd_read(fd: number, iovsPtr: number, iovsLen: number, nreadPtr: number) {
      const entry = fds.get(fd);
      if (!entry || entry.kind !== 'file' || !entry.bytes) return ERRNO_BADF;
      const dv = getView();
      const u8 = getU8();
      let totalRead = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = dv.getUint32(iovsPtr + i * 8, true);
        const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
        const avail = Math.max(0, entry.bytes.length - entry.offset);
        const n = Math.min(len, avail);
        if (n > 0) {
          u8.set(entry.bytes.subarray(entry.offset, entry.offset + n), ptr);
          entry.offset += n;
          totalRead += n;
        }
      }
      dv.setUint32(nreadPtr, totalRead, true);
      return ERRNO_SUCCESS;
    },
    fd_pread(
      fd: number,
      iovsPtr: number,
      iovsLen: number,
      offset: bigint,
      nreadPtr: number
    ) {
      const entry = fds.get(fd);
      if (!entry || entry.kind !== 'file' || !entry.bytes) return ERRNO_BADF;
      const dv = getView();
      const u8 = getU8();
      let cursor = Number(offset);
      let totalRead = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = dv.getUint32(iovsPtr + i * 8, true);
        const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
        const avail = Math.max(0, entry.bytes.length - cursor);
        const n = Math.min(len, avail);
        if (n > 0) {
          u8.set(entry.bytes.subarray(cursor, cursor + n), ptr);
          cursor += n;
          totalRead += n;
        }
      }
      dv.setUint32(nreadPtr, totalRead, true);
      return ERRNO_SUCCESS;
    },
    fd_seek(fd: number, offset: bigint, whence: number, newOffsetPtr: number) {
      const entry = fds.get(fd);
      if (!entry || entry.kind !== 'file' || !entry.bytes) return ERRNO_BADF;
      const off = Number(offset);
      let next = entry.offset;
      if (whence === 0) next = off;
      else if (whence === 1) next = entry.offset + off;
      else if (whence === 2) next = entry.bytes.length + off;
      else return ERRNO_INVAL;
      if (next < 0) return ERRNO_INVAL;
      entry.offset = next;
      getView().setBigUint64(newOffsetPtr, BigInt(next), true);
      return ERRNO_SUCCESS;
    },
    fd_tell(fd: number, offsetPtr: number) {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      getView().setBigUint64(offsetPtr, BigInt(entry.offset), true);
      return ERRNO_SUCCESS;
    },
    fd_write(fd: number, iovsPtr: number, iovsLen: number, nwrittenPtr: number) {
      const dv = getView();
      const u8 = getU8();
      const entry = fd >= 3 ? fds.get(fd) : undefined;
      if (entry?.hostChannel) {
        let total = 0;
        const chunks: Uint8Array[] = [];
        for (let i = 0; i < iovsLen; i++) {
          const ptr = dv.getUint32(iovsPtr + i * 8, true);
          const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
          chunks.push(u8.slice(ptr, ptr + len));
          total += len;
        }
        const combined = new Uint8Array(total);
        let pos = 0;
        for (const chunk of chunks) {
          combined.set(chunk, pos);
          pos += chunk.length;
        }
        if (entry.hostChannel === 'location_query' || entry.hostChannel === 'weather_query') {
          try {
            const reqObj = JSON.parse(decoder.decode(combined));
            const respObj =
              entry.hostChannel === 'location_query'
                ? locationWeatherBridge.locationQuery(reqObj)
                : locationWeatherBridge.weatherQuery(reqObj);
            entry.bytes = encoder.encode(JSON.stringify(respObj));
            entry.offset = 0;
          } catch (err) {
            entry.bytes = encoder.encode(
              JSON.stringify({
                ok: false,
                contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
                code: 'MALFORMED_REQUEST',
                error: err instanceof Error ? err.message : String(err),
              })
            );
            entry.offset = 0;
          }
        } else if (entry.hostChannel === 'sensor_read' || entry.hostChannel === 'ble_scan') {
          try {
            const reqObj = JSON.parse(decoder.decode(combined));
            if (entry.hostChannel === 'sensor_read') {
              const respObj = options.sensorBridge?.sensorRead
                ? options.sensorBridge.sensorRead(reqObj)
                : {
                    ok: true,
                    accelerometer: { x: 0, y: 0, z: -1, intervalMs: 100, timestamp: Date.now() },
                    gyroscope: { x: 0, y: 0, z: 0, intervalMs: 100, timestamp: Date.now() },
                    magnetometer: { x: 0, y: 0, z: 0, intervalMs: 100, timestamp: Date.now() },
                  };
              entry.bytes = encoder.encode(JSON.stringify(respObj));
            } else {
              const respObj = options.sensorBridge?.bleScan
                ? options.sensorBridge.bleScan(reqObj)
                : { ok: true, state: 'poweredOn', peripherals: [] };
              entry.bytes = encoder.encode(JSON.stringify(respObj));
            }
            entry.offset = 0;
          } catch (err) {
            entry.bytes = encoder.encode(
              JSON.stringify({
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              })
            );
            entry.offset = 0;
          }
        } else if (entry.hostChannel === 'audio_cmd') {
          try {
            const payload = JSON.parse(decoder.decode(combined)) as SwiftWasmAudioCommand;
            if (audioCommands.length >= 64) {
              audioCommands.shift();
            }
            audioCommands.push(payload);
            options.onAudioCommand?.(payload);
            entry.bytes = encoder.encode('{"ok":true}');
            entry.offset = 0;
          } catch (err) {
            entry.bytes = encoder.encode(
              JSON.stringify({
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              })
            );
            entry.offset = 0;
          }
        } else if (entry.hostChannel === 'media_pick' || entry.hostChannel === 'video_cmd') {
          try {
            const reqObj = JSON.parse(decoder.decode(combined));
            if (entry.hostChannel === 'media_pick') {
              const respObj = options.mediaBridge?.pickMedia
                ? options.mediaBridge.pickMedia(reqObj)
                : { canceled: true, assets: [] };
              entry.bytes = encoder.encode(JSON.stringify(respObj));
            } else {
              const respObj = options.mediaBridge?.videoCmd
                ? (options.mediaBridge.videoCmd(reqObj) ?? { ok: true })
                : { ok: true };
              entry.bytes = encoder.encode(JSON.stringify(respObj));
            }
            entry.offset = 0;
          } catch (err) {
            entry.bytes = encoder.encode(
              JSON.stringify({
                canceled: true,
                assets: [],
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              })
            );
            entry.offset = 0;
          }
        } else {
          const host = options.swiftDataHost;
          if (host && typeof host.exec === 'function' && typeof host.query === 'function') {
            try {
              const reqObj = JSON.parse(decoder.decode(combined));
              const respObj =
                entry.hostChannel === 'db_query' ? host.query(reqObj) : host.exec(reqObj);
              entry.bytes = encoder.encode(JSON.stringify(respObj));
              entry.offset = 0;
            } catch (err) {
              entry.bytes = encoder.encode(
                JSON.stringify({
                  ok: false,
                  code: 'MALFORMED_JSON',
                  error: err instanceof Error ? err.message : String(err),
                })
              );
              entry.offset = 0;
            }
          } else {
            entry.bytes = new Uint8Array(0);
            entry.offset = 0;
          }
        }
        dv.setUint32(nwrittenPtr, total, true);
        return ERRNO_SUCCESS;
      }

      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = dv.getUint32(iovsPtr + i * 8, true);
        const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
        const text = decoder.decode(u8.subarray(ptr, ptr + len));
        if (fd === 1) stdoutChunks.push(text);
        else if (fd === 2) stderrChunks.push(text);
        total += len;
      }
      dv.setUint32(nwrittenPtr, total, true);
      return ERRNO_SUCCESS;
    },
    fd_close(fd: number) {
      if (fd > 3) fds.delete(fd);
      return ERRNO_SUCCESS;
    },
    fd_sync() {
      return ERRNO_SUCCESS;
    },
    fd_datasync() {
      return ERRNO_SUCCESS;
    },
    poll_oneoff() {
      return ERRNO_NOSYS;
    },
    sched_yield() {
      return ERRNO_SUCCESS;
    },
    proc_exit(code: number) {
      if (code !== 0) {
        throw new Error(`WASI proc_exit(${code}): ${stderrChunks.join('')}`);
      }
    },
    path_create_directory() {
      return ERRNO_NOSYS;
    },
    path_unlink_file() {
      return ERRNO_NOSYS;
    },
    path_remove_directory() {
      return ERRNO_NOSYS;
    },
    path_rename() {
      return ERRNO_NOSYS;
    },
    path_symlink() {
      return ERRNO_NOSYS;
    },
    path_readlink() {
      return ERRNO_NOENT;
    },
    fd_filestat_set_size() {
      return ERRNO_NOSYS;
    },
    fd_filestat_set_times() {
      return ERRNO_NOSYS;
    },
    path_filestat_set_times() {
      return ERRNO_NOSYS;
    },
    sock_recv() {
      return ERRNO_NOSYS;
    },
    sock_send() {
      return ERRNO_NOSYS;
    },
    sock_shutdown() {
      return ERRNO_NOSYS;
    },
  };

  const wasiProxy = new Proxy(wasi, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return () => ERRNO_NOSYS;
    },
  });

  const resolvedImagesById = new Map<number, ResolvedImage>();
  const imageIdsByName = new Map<string, { id: number; width: number; height: number; scale: number }>();
  let nextImageId = 1;

  const commitApplier =
    options.commitApplier ??
    new SceneCommitApplier({
      resolveImage: (imageId) => resolvedImagesById.get(imageId),
    });

  let activePreset: DevicePreset = resolveDevicePreset(options.device);
  let activeOrientation: ScreenOrientation = options.orientation ?? 'portrait';
  let activeColorScheme: 'light' | 'dark' = options.colorScheme ?? 'light';
  let activeLayoutDirection: 'ltr' | 'rtl' | undefined = options.layoutDirection;
  let activeLocale: string | undefined = options.locale;
  let ptrMarshaller = new WasmPointerMarshaller(32);
  const maxConsecutiveTicks = Math.max(1, Math.floor(options.maxConsecutiveTicks ?? 64));
  let inRunLoopTick = false;
  let consecutiveNeedsFrameTicks = 0;
  let warnedTickBudget = false;
  const clockNow = options.clockNow ?? (() => nowMs() / 1000);
  const frameClockState: SwiftWasmFrameClockState = {
    timestamp: clockNow(),
    targetTimestamp: clockNow() + 1 / activePreset.fps,
    duration: 1 / activePreset.fps,
    frameIndex: 0,
  };

  const textMeasureImport = createTextMeasureImport({
    memory: () => memory.buffer,
    measurer: options.textMeasurer,
  });

  const safeHostOffset = (rawPtr: number | bigint): number | null => {
    try {
      return ptrMarshaller.toHostOffset(rawPtr);
    } catch {
      return null;
    }
  };

  const frameworkHostImports: Partial<OpenPeachHostImports> = {
    op_commit(rawBytesPtr: number | bigint, rawLength: number | bigint): number {
      if (!memory) return OP_STATUS.UNAVAILABLE;
      const bytesPtr = safeHostOffset(rawBytesPtr);
      const length = safeHostOffset(rawLength);
      const bufLen = memory.buffer.byteLength;
      if (bytesPtr === null || length === null || bytesPtr + length > bufLen) {
        return OP_STATUS.INVALID;
      }
      try {
        const bytes = new Uint8Array(memory.buffer, bytesPtr, length);
        const sequence = commitApplier.applyBytes(bytes);
        options.onCommit?.(sequence, commitApplier);
        return OP_STATUS.OK;
      } catch (err) {
        if (err instanceof CommitFormatError || err instanceof CommitApplyError) {
          console.error(`OpenPeach: a frame was refused: ${err.message}`);
          return OP_STATUS.INVALID;
        }
        throw err;
      }
    },
    op_screen_metrics(rawOutPtr: number | bigint): number {
      if (!memory) return OP_STATUS.UNAVAILABLE;
      const outPtr = safeHostOffset(rawOutPtr);
      if (outPtr === null || outPtr + OP_SCREEN_METRICS.SIZE > memory.buffer.byteLength) {
        return OP_STATUS.INVALID;
      }
      const metrics = screenMetricsFromDevicePreset(activePreset, {
        orientation: activeOrientation,
        userInterfaceStyle: activeColorScheme === 'dark' ? OP_STYLE.DARK : OP_STYLE.LIGHT,
      });
      writeScreenMetrics(getView(), outPtr, metrics);
      return OP_STATUS.OK;
    },
    op_text_measure: textMeasureImport,
    op_image_info(rawNamePtr: number | bigint, rawNameLength: number | bigint, rawOutPtr: number | bigint): number {
      if (!memory) return OP_STATUS.UNAVAILABLE;
      const namePtr = safeHostOffset(rawNamePtr);
      const nameLength = safeHostOffset(rawNameLength);
      const outPtr = safeHostOffset(rawOutPtr);
      const bufLen = memory.buffer.byteLength;
      if (
        namePtr === null ||
        nameLength === null ||
        outPtr === null ||
        namePtr + nameLength > bufLen ||
        outPtr + OP_IMAGE_INFO.SIZE > bufLen
      ) {
        return OP_STATUS.INVALID;
      }
      const name = decoder.decode(getU8().subarray(namePtr, namePtr + nameLength));
      let cached = imageIdsByName.get(name);
      if (!cached) {
        const dataImage = /^data:image\/[^,]*;base64,/i.exec(name);
        const resolved = dataImage ? null : options.resolveImageInfo?.(name);
        if (dataImage) {
          const size = encodedImageSize(Uint8Array.from(atob(name.slice(dataImage[0].length)), (char) => char.charCodeAt(0)));
          if (!size) return OP_STATUS.NOT_FOUND;
          const id = nextImageId++;
          cached = { id, ...size, scale: 1 };
          imageIdsByName.set(name, cached);
          resolvedImagesById.set(id, { imageBase64: name });
        } else if (resolved) {
          const id =
            typeof resolved.id === 'number' && Number.isInteger(resolved.id) && resolved.id > 0
              ? resolved.id
              : nextImageId++;
          if (id >= nextImageId) nextImageId = id + 1;
          cached = {
            id,
            width: resolved.width,
            height: resolved.height,
            scale: resolved.scale ?? 1,
          };
          imageIdsByName.set(name, cached);
          resolvedImagesById.set(id, {
            ...(resolved.imagePath !== undefined ? { imagePath: resolved.imagePath } : {}),
            ...(resolved.imageBytes !== undefined ? { imageBytes: resolved.imageBytes } : {}),
            ...(resolved.imageBase64 !== undefined ? { imageBase64: resolved.imageBase64 } : {}),
          });
        } else if (name.startsWith('sf:')) {
          const sym = name.slice(3);
          const svgPath =
            resolveSfSymbolPath(sym)?.path ??
            resolveSFSymbolPath(sym);
          if (!svgPath) return OP_STATUS.NOT_FOUND;
          const id = nextImageId++;
          cached = { id, width: 18, height: 18, scale: 1 };
          imageIdsByName.set(name, cached);
          resolvedImagesById.set(id, { svgPath, sfSymbol: sym });
        } else {
          return OP_STATUS.NOT_FOUND;
        }
      }
      const dv = getView();
      dv.setFloat64(outPtr + OP_IMAGE_INFO.OFFSET_WIDTH, cached.width, true);
      dv.setFloat64(outPtr + OP_IMAGE_INFO.OFFSET_HEIGHT, cached.height, true);
      dv.setFloat64(outPtr + OP_IMAGE_INFO.OFFSET_SCALE, cached.scale, true);
      return cached.id;
    },
    op_font_register(
      rawDataPtr: number | bigint,
      rawLength: number | bigint,
      rawFamilyOutPtr: number | bigint,
      rawFamilyCapacity: number | bigint
    ): number {
      if (!memory) return OP_STATUS.UNAVAILABLE;
      const dataPtr = safeHostOffset(rawDataPtr);
      const length = safeHostOffset(rawLength);
      const familyOutPtr = safeHostOffset(rawFamilyOutPtr);
      const familyCapacity = safeHostOffset(rawFamilyCapacity);
      const bufLen = memory.buffer.byteLength;
      if (
        dataPtr === null ||
        length === null ||
        familyOutPtr === null ||
        familyCapacity === null ||
        dataPtr + length > bufLen ||
        familyOutPtr + familyCapacity > bufLen
      ) {
        return OP_STATUS.INVALID;
      }
      if (!options.registerFont) return OP_STATUS.UNAVAILABLE;
      const fontBytes = getU8().slice(dataPtr, dataPtr + length);
      const family = options.registerFont(fontBytes);
      if (!family || family.length === 0) return OP_STATUS.INVALID;
      const encoded = encoder.encode(family);
      if (encoded.byteLength > familyCapacity) return OP_STATUS.BUFFER_TOO_SMALL;
      getU8().set(encoded, familyOutPtr);
      return encoded.byteLength;
    },
    op_clock_now(): number {
      return clockNow();
    },
    op_frame_clock(rawOutPtr: number | bigint): number {
      if (!memory) return OP_STATUS.UNAVAILABLE;
      const outPtr = safeHostOffset(rawOutPtr);
      if (outPtr === null || outPtr + OP_FRAME_CLOCK.SIZE > memory.buffer.byteLength) {
        return OP_STATUS.INVALID;
      }
      const dv = getView();
      dv.setFloat64(outPtr + OP_FRAME_CLOCK.OFFSET_TIMESTAMP, frameClockState.timestamp, true);
      dv.setFloat64(
        outPtr + OP_FRAME_CLOCK.OFFSET_TARGET_TIMESTAMP,
        frameClockState.targetTimestamp,
        true
      );
      dv.setFloat64(outPtr + OP_FRAME_CLOCK.OFFSET_DURATION, frameClockState.duration, true);
      dv.setUint32(outPtr + OP_FRAME_CLOCK.OFFSET_FRAME_INDEX, frameClockState.frameIndex >>> 0, true);
      dv.setUint32(outPtr + OP_FRAME_CLOCK.OFFSET_FRAME_INDEX + 4, 0, true);
      return OP_STATUS.OK;
    },
    op_presentation_value(
      layerId: number,
      fieldId: number,
      rawOutPtr: number | bigint,
      rawCapacity: number | bigint
    ): number {
      if (!memory) return OP_STATUS.UNAVAILABLE;
      const outPtr = safeHostOffset(rawOutPtr);
      const capacity = safeHostOffset(rawCapacity);
      if (outPtr === null || capacity === null || outPtr + capacity > memory.buffer.byteLength) {
        return OP_STATUS.INVALID;
      }
      return commitApplier.writePresentationValue(
        layerId,
        fieldId,
        clockNow(),
        getView(),
        outPtr,
        capacity
      );
    },
  };

  const swiftDataImports = options.swiftDataHost
    ? options.swiftDataHost.createWasmHostImports(() => getU8())
    : undefined;
  const openpeachHost = createDefaultOpenPeachHostImports({
    ...frameworkHostImports,
    ...(swiftDataImports ?? {}),
    ...(options.hostImports ?? {}),
  });
  const openpeachHostProxy = new Proxy(openpeachHost, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return () => 0;
    },
  });

  const imports: WebAssembly.Imports = {
    wasi_snapshot_preview1: wasiProxy,
    [OPENPEACH_HOST_MODULE_NAME]: openpeachHostProxy,
  };

  let resolvedModule = options.wasmModule;
  let resolvedBytes: Uint8Array | undefined =
    options.wasmBytes !== undefined
      ? options.wasmBytes instanceof Uint8Array
        ? options.wasmBytes
        : new Uint8Array(options.wasmBytes)
      : undefined;
  let baseTelemetry: Omit<SwiftWasmBootTelemetry, 'firstFrameMs'> | null = null;

  if (!resolvedModule && !resolvedBytes) {
    if (!options.url) {
      throw new Error('instantiateSwiftWasmApp requires wasmBytes, wasmModule, or url.');
    }
    const loaded = await loadSwiftWasmWithCache({
      url: options.url,
      expectedEtag: options.expectedEtag,
      expectedSha256: options.expectedSha256,
      cache:
        options.cache !== undefined
          ? options.cache
          : createIndexedDBWasmByteCache({ previewId: options.previewId }),
      fetchFn: options.fetchFn,
      revalidateEtag: options.revalidateEtag,
      disableStreaming: options.disableStreaming,
    });
    resolvedModule = loaded.module;
    resolvedBytes = loaded.bytes;
    baseTelemetry = loaded.telemetry;
  }

  let instance: WebAssembly.Instance;
  let instStartMs = nowMs();
  if (!resolvedModule) {
    if (!resolvedBytes) throw new Error('No WebAssembly module or bytes available for instantiation.');
    resolvedModule = await WebAssembly.compile(resolvedBytes);
  }
  const cModuleInterface = readWasmCustomSection(resolvedModule, C_MODULE_INTERFACE_SECTION);
  if (cModuleInterface !== null) {
    const launchStartMs = nowMs();
    const transport = options.cModuleTransport ?? (await openCModuleTransport());
    // Foundation derives the app's directories from these.
    envVars.push(`HOME=${transport.homeDirectory}`, `TMPDIR=${transport.homeDirectory}/tmp`);
    imports.env = createCModuleImports({
      interface: JSON.parse(cModuleInterface) as CModuleInterface,
      transport,
      exports: () => instance.exports,
      onPosted: () => options.onCModuleCallback?.(),
    });
    instStartMs += nowMs() - launchStartMs;
  }
  instance = await WebAssembly.instantiate(resolvedModule, imports);
  const instDurationMs = nowMs() - instStartMs;

  const resolvedAppName: string | null =
    typeof options.appName === 'string' && options.appName.trim().length > 0
      ? options.appName.trim()
      : options.appName === null
        ? null
        : readWasmAppEntryName(resolvedModule);
  if (options.launchArguments) argv = [resolvedAppName ?? argv[0]!, ...options.launchArguments];

  const exp = instance.exports as Record<string, any>;
  memory = exp.memory as WebAssembly.Memory;
  ptrMarshaller = WasmPointerMarshaller.detectFromExports(instance.exports);

  // Initialize Swift WASI runtime if _start is exported
  if (typeof exp._start === 'function') {
    try {
      exp._start();
    } catch (err) {
      const stderrText = stderrChunks.join('').trim();
      if (stderrText) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`${message}\n[WASI stderr]: ${stderrText}`);
      }
      throw err;
    }
  }

  const hasGenericAbi =
    typeof exp.op_app_init === 'function' &&
    typeof exp.op_app_render === 'function' &&
    typeof exp.op_app_dispatch_event === 'function' &&
    typeof exp.op_app_alloc === 'function' &&
    typeof exp.op_app_free === 'function';

  // Instantiate App() once via op_app_init() if exported (unless autoInit === false)
  if (options.autoInit !== false && typeof exp.op_app_init === 'function') {
    (exp.op_app_init as () => number)();
  }

  let bootTelemetry: SwiftWasmBootTelemetry | null = baseTelemetry
    ? {
        ...baseTelemetry,
        wasmCompileMs: Number(
          (baseTelemetry.cacheHit ? instDurationMs : baseTelemetry.wasmCompileMs + instDurationMs).toFixed(2)
        ),
        firstFrameMs: Number((nowMs() - bootStartMs).toFixed(2)),
      }
    : null;
  let hasRecordedFirstRender = false;

  /** Calls an export that takes UTF-8 text, in memory the app allocates for it. */
  function passText(text: string, receive: WebAssembly.ExportValue | undefined): number | undefined {
    if (typeof receive !== 'function') return undefined;
    const call = receive as (ptr: number, len: number) => number | undefined;
    const bytes = encoder.encode(text);
    const len = bytes.byteLength;
    if (len === 0) return call(0, 0);
    const alloc =
      typeof exp.op_alloc === 'function'
        ? (exp.op_alloc as (n: number) => number)
        : typeof exp.op_app_alloc === 'function'
          ? (exp.op_app_alloc as (n: number) => number)
          : null;
    const free =
      typeof exp.op_free === 'function'
        ? (exp.op_free as (p: number) => void)
        : typeof exp.op_app_free === 'function'
          ? (p: number) => (exp.op_app_free as (p: number, n: number) => void)(p, len)
          : null;
    if (!alloc) return undefined;
    const ptr = alloc(len);
    if (!ptr) return undefined;
    try {
      getU8().set(bytes, ptr);
      return call(ptr, len);
    } finally {
      free?.(ptr);
    }
  }

  function readOutputBufferText(preferGeneric = true): string {
    const getPtr =
      preferGeneric && typeof exp.op_app_get_buf_ptr === 'function'
        ? (exp.op_app_get_buf_ptr as () => number)
        : (exp.op_landmarks_get_buf_ptr as () => number);
    const getLen =
      preferGeneric && typeof exp.op_app_get_buf_len === 'function'
        ? (exp.op_app_get_buf_len as () => number)
        : (exp.op_landmarks_get_buf_len as () => number);

    const ptr = getPtr();
    const actualLen = getLen();
    if (!ptr || actualLen <= 0) return '';
    // Read immediately from fresh memory view; never retain raw pointer across Wasm calls
    return decoder.decode(getU8().subarray(ptr, ptr + actualLen));
  }

  function readBufferPayload(preferGeneric = true): SwiftUIScenePayload {
    const jsonText = readOutputBufferText(preferGeneric);
    return JSON.parse(jsonText) as SwiftUIScenePayload;
  }

  return {
    audioCommands,
    init() {
      if (typeof exp.op_app_init === 'function') {
        return (exp.op_app_init as () => number)();
      }
      return 0;
    },
    render(width?: number, height?: number, scale?: number) {
      if (typeof exp.op_app_render === 'function') {
        const preset = resolveDevicePreset();
        const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : preset.width;
        const h = typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : preset.height;
        const s = typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : preset.scale;
        (exp.op_app_render as (w: number, h: number, s: number) => number)(w, h, s);
      } else if (typeof exp.op_landmarks_render === 'function') {
        (exp.op_landmarks_render as () => number)();
      } else if (typeof exp.op_run_loop_tick === 'function' || commitApplier.sequence > 0) {
        if (commitApplier.sequence === 0 && typeof exp.op_run_loop_tick === 'function') {
          (exp.op_run_loop_tick as () => number)();
        }
        const commitScene = commitApplier.toSceneInput();
        const projectSemanticNodes = (node: SceneNodeInput | undefined): SwiftUISceneNode[] => {
          if (!node || typeof node !== 'object') return [];
          if (node.style?.hidden === true) return [];
          const sem = node.semantics;
          const rawChildren = Array.isArray(node.children) ? node.children : [];
          const projectedChildren: SwiftUISceneNode[] = [];
          for (const child of rawChildren) {
            projectedChildren.push(...projectSemanticNodes(child));
          }

          if (sem && sem.role !== OP_ROLE.NONE) {
            const out: SwiftUISceneNode = {
              type: sem.roleName,
              ...(typeof node.testID === 'string' ? { id: node.testID } : {}),
              children: projectedChildren,
            };
            if (
              sem.role === OP_ROLE.NAVIGATION_SPLIT_VIEW ||
              sem.role === OP_ROLE.NAVIGATION_STACK ||
              sem.role === OP_ROLE.NAVIGATION_VIEW
            ) {
              if (sem.title !== undefined) out.navigationTitle = sem.title;
            } else if (sem.title !== undefined) {
              out.text = sem.title;
            }
            if (sem.role === OP_ROLE.TEXT && typeof node.text === 'string') {
              out.text = node.text;
            } else if (sem.textValue !== undefined && out.text === undefined) {
              out.text = sem.textValue;
            }
            if (sem.boolValue !== undefined) out.isOn = sem.boolValue;
            if (sem.numberValue !== undefined) out.value = sem.numberValue;
            if (sem.imageName !== undefined) out.imageName = sem.imageName;
            if (sem.systemImage !== undefined) out.systemImage = sem.systemImage;
            if (sem.actionTarget !== undefined) out.actionTarget = sem.actionTarget;
            if (sem.disabled) out.disabled = true;
            return [out];
          }

          if (node.type === 'Text' && typeof node.text === 'string') {
            return [
              {
                type: 'Text',
                text: node.text,
                ...(typeof node.testID === 'string' ? { id: node.testID } : {}),
                children: projectedChildren,
              },
            ];
          }

          // Unwrap anonymous non-semantic UIKit container/backing layers so semantic
          // parents (e.g. List, HStack, NavigationLink) directly hold their semantic children.
          return projectedChildren;
        };
        const toSwiftUINode = (node: SceneNodeInput | null): SwiftUISceneNode => {
          if (!node) return { type: 'View', children: [] };
          const projected = projectSemanticNodes(node);
          if (projected.length === 1) return projected[0]!;
          return {
            type: typeof node.type === 'string' ? node.type : 'View',
            ...(typeof node.text === 'string' ? { text: node.text } : {}),
            ...(typeof node.testID === 'string' ? { id: node.testID } : {}),
            children: projected,
          };
        };
        if (bootTelemetry && !hasRecordedFirstRender) {
          hasRecordedFirstRender = true;
          bootTelemetry = {
            ...bootTelemetry,
            firstFrameMs: Number((nowMs() - bootStartMs).toFixed(2)),
          };
        }
        return {
          sdk: 'OpenPeachSDK',
          app: resolvedAppName,
          screen: 'root',
          root: toSwiftUINode(commitScene),
        };
      } else {
        throw new TypeError('WebAssembly module does not export op_app_render, op_landmarks_render, or op_run_loop_tick');
      }
      const payload = readBufferPayload(typeof exp.op_app_get_buf_ptr === 'function');
      if (bootTelemetry && !hasRecordedFirstRender) {
        hasRecordedFirstRender = true;
        bootTelemetry = {
          ...bootTelemetry,
          firstFrameMs: Number((nowMs() - bootStartMs).toFixed(2)),
        };
      }
      return payload;
    },
    dispatchEvent(event: Record<string, unknown> | string): SwiftWasmEventResult {
      if (
        typeof exp.op_app_dispatch_event !== 'function' ||
        typeof exp.op_app_alloc !== 'function' ||
        typeof exp.op_app_free !== 'function'
      ) {
        return {
          ok: false,
          status: -ERRNO_NOSYS,
          code: 'NOT_SUPPORTED',
          error: 'WebAssembly module does not export generic C-ABI event bridge symbols',
        };
      }

      const jsonText = typeof event === 'string' ? event : JSON.stringify(event);
      const payloadBytes = encoder.encode(jsonText);
      const len = payloadBytes.byteLength;
      const ptr = len > 0 ? (exp.op_app_alloc as (n: number) => number)(len) : 0;

      if (len > 0 && !ptr) {
        return {
          ok: false,
          status: -12,
          code: 'ALLOC_FAILED',
          error: `op_app_alloc(${len}) returned null pointer`,
        };
      }

      try {
        if (len > 0) {
          // Always acquire a fresh Uint8Array view after op_app_alloc in case linear memory grew
          getU8().set(payloadBytes, ptr);
        }
        const status = (exp.op_app_dispatch_event as (p: number, l: number) => number)(ptr, len);
        const outText = readOutputBufferText(true);

        if (status < 0) {
          try {
            const parsed = JSON.parse(outText) as { code?: string; error?: string };
            return {
              ok: false,
              status,
              code: typeof parsed.code === 'string' ? parsed.code : 'EVENT_ERROR',
              error: typeof parsed.error === 'string' ? parsed.error : `Event dispatch failed (status ${status})`,
              raw: outText,
            };
          } catch {
            return {
              ok: false,
              status,
              code: 'EVENT_ERROR',
              error: outText || `Event dispatch failed (status ${status})`,
              raw: outText,
            };
          }
        }

        const scene = JSON.parse(outText) as SwiftUIScenePayload;
        return {
          ok: true,
          status,
          scene,
        };
      } finally {
        if (ptr !== 0) {
          (exp.op_app_free as (p: number, l: number) => void)(ptr, len);
        }
      }
    },
    hasGenericCAbi() {
      return hasGenericAbi;
    },
    hasCommitChannel() {
      return (
        typeof exp.op_run_loop_tick === 'function' ||
        typeof exp.op_dispatch_touch === 'function' ||
        commitApplier.sequence > 0
      );
    },
    getCommitApplier() {
      return commitApplier;
    },
    getCommitScene(sceneOptions?: SceneInputOptions) {
      const root = commitApplier.toSceneInput(sceneOptions);
      if (!root) return null;
      const hydrateNode = (node: SceneNodeInput): void => {
        const sem = node.semantics;
        if (sem) {
          if (sem.mapRegion && !node.mapRegion) {
            node.mapRegion = sem.mapRegion;
          }
          if (sem.mapAnnotations && !node.mapAnnotations) {
            node.mapAnnotations = sem.mapAnnotations;
          }
          if (sem.scene3dDescriptor && !node.scene3dDescriptor) {
            node.scene3dDescriptor = sem.scene3dDescriptor;
          }
          if (sem.layoutDirection && !node.style?.layoutDirection) {
            node.style = { ...(node.style ?? {}), layoutDirection: sem.layoutDirection };
          }
          if (sem.locale && !node.style?.locale) {
            node.style = { ...(node.style ?? {}), locale: sem.locale };
          }
        }
        if (Array.isArray(node.children)) {
          for (const child of node.children) hydrateNode(child);
        }
      };
      hydrateNode(root);
      if (activeLayoutDirection && !root.style?.layoutDirection) {
        root.style = { ...(root.style ?? {}), layoutDirection: activeLayoutDirection };
      }
      if (activeLocale && !root.style?.locale) {
        root.style = { ...(root.style ?? {}), locale: activeLocale };
      }
      return root;
    },
    runLoopTick(frameClock?: Partial<SwiftWasmFrameClockState>) {
      if (inRunLoopTick) {
        console.warn('[openpeach] Re-entrant runLoopTick() suppressed to prevent unbounded recursion.');
        return 0;
      }
      inRunLoopTick = true;
      try {
        const duration = frameClock?.duration ?? 1 / activePreset.fps;
        const timestamp = frameClock?.timestamp ?? clockNow();
        frameClockState.timestamp = timestamp;
        frameClockState.duration = duration;
        frameClockState.targetTimestamp = frameClock?.targetTimestamp ?? timestamp + duration;
        frameClockState.frameIndex = frameClock?.frameIndex ?? frameClockState.frameIndex + 1;
        if (typeof exp.op_run_loop_tick === 'function') {
          let status = (exp.op_run_loop_tick as () => number)();
          const mustKeepTicking = cModuleInterface !== null && !options.onCModuleCallback;
          if (mustKeepTicking) {
            status |= OP_TICK.NEEDS_FRAME;
          }
          if ((status & OP_TICK.NEEDS_FRAME) !== 0 && !mustKeepTicking) {
            consecutiveNeedsFrameTicks += 1;
            if (consecutiveNeedsFrameTicks >= maxConsecutiveTicks) {
              if (!warnedTickBudget) {
                warnedTickBudget = true;
                console.warn(
                  `[openpeach] runLoopTick exceeded consecutive self-invalidation budget (${maxConsecutiveTicks}); clearing OP_TICK.NEEDS_FRAME to prevent runaway loop.`
                );
              }
              status &= ~OP_TICK.NEEDS_FRAME;
            }
          } else {
            consecutiveNeedsFrameTicks = 0;
            warnedTickBudget = false;
          }
          return status;
        }
        return 0;
      } finally {
        inRunLoopTick = false;
      }
    },
    dispatchTouch(
      phase: number,
      x: number,
      y: number,
      timestamp?: number,
      touchId = 1
    ) {
      consecutiveNeedsFrameTicks = 0;
      warnedTickBudget = false;
      if (typeof exp.op_dispatch_touch === 'function') {
        const t = timestamp ?? clockNow();
        return (
          exp.op_dispatch_touch as (
            phase: number,
            x: number,
            y: number,
            timestamp: number,
            touchId: number
          ) => number
        )(phase >>> 0, x, y, t, touchId >>> 0);
      }
      return 0;
    },
    dispatchKey(phase: number, keyCode: number, modifiers = 0, timestamp?: number) {
      consecutiveNeedsFrameTicks = 0;
      warnedTickBudget = false;
      if (typeof exp.op_dispatch_key === 'function') {
        const t = timestamp ?? clockNow();
        return (
          exp.op_dispatch_key as (
            phase: number,
            keyCode: number,
            modifiers: number,
            timestamp: number
          ) => number
        )(phase >>> 0, keyCode >>> 0, modifiers >>> 0, t);
      }
      return 0;
    },
    pollWebViews() {
      if (typeof exp.op_web_view_poll !== 'function') return null;
      const count = (exp.op_web_view_poll as () => number)();
      if (count === 0) return null;
      const at = ptrMarshaller.toHostOffset((exp.op_web_view_batch as () => number | bigint)());
      return decoder.decode(getU8().slice(at, at + count));
    },
    deliverWebViews(events: string) {
      const status = passText(events, exp.op_web_view_deliver);
      if (status !== 0) throw new Error(`The app's web views can't read ${events}`);
    },
    openURL(url: string) {
      consecutiveNeedsFrameTicks = 0;
      warnedTickBudget = false;
      return passText(url, exp.op_open_url) === 1;
    },
    insertText(text: string) {
      consecutiveNeedsFrameTicks = 0;
      warnedTickBudget = false;
      passText(text, exp.op_insert_text);
    },
    deleteBackward() {
      consecutiveNeedsFrameTicks = 0;
      warnedTickBudget = false;
      if (typeof exp.op_delete_backward === 'function') {
        (exp.op_delete_backward as () => void)();
      }
    },
    setScreenConfig(patch: SwiftWasmScreenConfigPatch) {
      consecutiveNeedsFrameTicks = 0;
      warnedTickBudget = false;
      if (patch.device !== undefined) {
        activePreset = resolveDevicePreset(patch.device);
        frameClockState.duration = 1 / activePreset.fps;
        frameClockState.targetTimestamp = frameClockState.timestamp + frameClockState.duration;
      }
      if (patch.orientation !== undefined) {
        activeOrientation = patch.orientation;
      }
      if (patch.colorScheme !== undefined) {
        activeColorScheme = patch.colorScheme;
      }
      if (patch.layoutDirection !== undefined) {
        activeLayoutDirection = patch.layoutDirection;
      }
      if (patch.locale !== undefined) {
        activeLocale = patch.locale;
      }
      if (typeof exp.op_screen_did_change === 'function') {
        (exp.op_screen_did_change as () => void)();
      }
    },
    getMemoryByteLength() {
      return memory ? memory.buffer.byteLength : 0;
    },
    toggleFavorites() {
      if (typeof exp.op_landmarks_toggle_favorites !== 'function') {
        return { sdk: 'OpenPeachSDK', app: resolvedAppName, screen: 'list', root: { type: 'view', children: [] } };
      }
      (exp.op_landmarks_toggle_favorites as () => number)();
      return readBufferPayload(false);
    },
    selectLandmark(id: number) {
      if (typeof exp.op_landmarks_select_landmark !== 'function') {
        return { sdk: 'OpenPeachSDK', app: resolvedAppName, screen: `detail:${id}`, root: { type: 'view', children: [] } };
      }
      (exp.op_landmarks_select_landmark as (id: number) => number)(id);
      return readBufferPayload(false);
    },
    navigateBack() {
      if (typeof exp.op_landmarks_navigate_back !== 'function') {
        return { sdk: 'OpenPeachSDK', app: resolvedAppName, screen: 'list', root: { type: 'view', children: [] } };
      }
      (exp.op_landmarks_navigate_back as () => number)();
      return readBufferPayload(false);
    },
    isFavoritesOnly() {
      if (typeof exp.op_landmarks_is_favorites_only !== 'function') return false;
      return (exp.op_landmarks_is_favorites_only as () => number)() === 1;
    },
    currentScreenId() {
      if (typeof exp.op_landmarks_current_screen_id !== 'function') return 'list';
      const code = (exp.op_landmarks_current_screen_id as () => number)();
      if (code === 0) return 'list';
      return `detail:${code}`;
    },
    getStdout() {
      return stdoutChunks.join('');
    },
    getStderr() {
      return stderrChunks.join('');
    },
    getBootTelemetry() {
      return bootTelemetry ? { ...bootTelemetry } : null;
    },
  };
}

/**
 * @deprecated Use {@link instantiateSwiftWasmApp} instead.
 */
export const instantiateSwiftWasmLandmarks = instantiateSwiftWasmApp;
