import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CORE_SDK_TARGETS,
  OPTIONAL_APPLE_FRAMEWORK_TARGETS,
  buildSwiftWasmProject,
  detectAppSwiftLanguageMode,
  discoverAvailableSdkTargets,
  generatePackageSwift,
} from '../src/swiftwasm-builder.ts';
import {
  OPENPEACH_HOST_DEFAULT_FUNCTIONS,
  WASM_CACHE_DB_NAME,
  buildWasmCacheDbName,
  createDefaultOpenPeachHostImports,
  createIndexedDBWasmByteCache,
  instantiateSwiftWasmApp,
  instantiateSwiftWasmLandmarks,
  sanitizePreviewId,
} from '../src/swiftwasm-runtime.ts';
import type { SwiftUISceneNode } from '../src/swiftui-engine.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const WORKTREE_ROOT = path.resolve(import.meta.dir, '../../..');
const LEGACY_LANDMARKS_WASM = path.join(WORKTREE_ROOT, 'packages/web/public/openpeach_landmarks.wasm');
const LANDMARKS_DATA_JSON = path.join(
  WORKTREE_ROOT,
  'external-apps/SwiftUI-Landmarks/Landmarks/Resources/landmarkData.json'
);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function collectTexts(node: SwiftUISceneNode, out: string[] = []): string[] {
  if (typeof node.text === 'string' && node.text.length > 0) {
    out.push(node.text);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectTexts(child, out);
    }
  }
  return out;
}

/**
 * Encodes a minimal valid WebAssembly module importing all 6 `openpeach_host` functions
 * (`db_exec`, `db_query`, `sensor_read`, `media_pick`, `video_cmd`, `ble_scan`)
 * and exporting `memory` plus `call_db_query() -> i32`.
 */
function buildOpenPeachHostImportTestWasm(): Uint8Array {
  const uleb128 = (n: number): number[] => {
    const out: number[] = [];
    let v = n >>> 0;
    do {
      let byte = v & 0x7f;
      v >>>= 7;
      if (v !== 0) byte |= 0x80;
      out.push(byte);
    } while (v !== 0);
    return out;
  };
  const encStr = (s: string): number[] => {
    const bytes = Array.from(new TextEncoder().encode(s));
    return [...uleb128(bytes.length), ...bytes];
  };
  const section = (id: number, body: number[]): number[] => [id, ...uleb128(body.length), ...body];

  // Type section: type 0 = () -> i32
  const typeSection = section(1, [
    1, // 1 type
    0x60, 0, 1, 0x7f, // func () -> i32
  ]);

  // Import section: 6 functions from "openpeach_host"
  const importEntries: number[] = [OPENPEACH_HOST_DEFAULT_FUNCTIONS.length];
  for (const fnName of OPENPEACH_HOST_DEFAULT_FUNCTIONS) {
    importEntries.push(...encStr('openpeach_host'), ...encStr(fnName), 0x00, 0); // func, type 0
  }
  const importSection = section(2, importEntries);

  // Function section: 1 local function (func index 6) of type 0
  const funcSection = section(3, [1, 0]);

  // Memory section: 1 memory, min 1 page
  const memSection = section(5, [1, 0x00, 1]);

  // Export section: export "memory" (mem 0) and "call_db_query" (func 6)
  const exportSection = section(7, [
    2,
    ...encStr('memory'), 0x02, 0,
    ...encStr('call_db_query'), 0x00, 6,
  ]);

  // Code section: func 6 calls import 1 (db_query) and returns its i32 result
  const codeBody = [
    0, // 0 locals
    0x10, 1, // call 1 (db_query)
    0x0b, // end
  ];
  const codeSection = section(10, [1, codeBody.length, ...codeBody]);

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, // \0asm
    0x01, 0x00, 0x00, 0x00, // version 1
    ...typeSection,
    ...importSection,
    ...funcSection,
    ...memSection,
    ...exportSection,
    ...codeSection,
  ]);
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SwiftWasm Generic C-ABI Event Bridge, Safe UTF-8 Ownership & openpeach_host Defaults', () => {
  let compiledWasmBytes: Uint8Array | null = null;

  test(
    'exports generic C-ABI symbols, retains App() instance via OpenPeachRuntimeRoot, and handles 1,000 multi-byte UTF-8 events with zero memory growth',
    async () => {
      const appDir = makeTempDir('openpeach-cabi-app-');
      const cacheRoot = makeTempDir('openpeach-cabi-cache-');

      fs.writeFileSync(
        path.join(appDir, 'StatefulBridgeApp.swift'),
        `import SwiftUI

final class RetainedInstanceBox: @unchecked Sendable {
    let token: Int
    init() {
        self.token = Int.random(in: 100_000...999_999)
    }
}

@main
struct StatefulBridgeApp: App {
    let box = RetainedInstanceBox()

    var body: some Scene {
        WindowGroup {
            VStack {
                Text("token:\\(box.token)")
                Text("events:\\(OpenPeachRuntimeEvent.eventCount)")
                Text("lastType:\\(OpenPeachRuntimeEvent.lastEventType ?? "none")")
                Text("lastPayload:\\(OpenPeachRuntimeEvent.lastPayloadText ?? "empty")")
            }
        }
    }
}
`
      );

      const built = buildSwiftWasmProject(appDir, { cacheRoot });
      expect(fs.existsSync(built.wasmPath)).toBe(true);
      expect(built.appStructName).toBe('StatefulBridgeApp');
      expect(built.appLanguageMode).toBe('v6');
      expect(built.discoveredSdkTargets).toContain('SwiftUI');

      compiledWasmBytes = new Uint8Array(fs.readFileSync(built.wasmPath));

      // Inspect raw WebAssembly module exports to verify full generic C-ABI + legacy exports
      const rawMod = await WebAssembly.compile(compiledWasmBytes);
      const exportNames = new Set(WebAssembly.Module.exports(rawMod).map((e) => e.name));
      for (const sym of [
        'op_app_init',
        'op_app_render',
        'op_app_dispatch_event',
        'op_app_alloc',
        'op_app_free',
        'op_app_get_buf_ptr',
        'op_app_get_buf_len',
        'op_landmarks_render',
        'op_landmarks_get_buf_ptr',
        'op_landmarks_get_buf_len',
        'op_landmarks_toggle_favorites',
        'op_landmarks_select_landmark',
        'op_landmarks_navigate_back',
        'op_landmarks_is_favorites_only',
        'op_landmarks_current_screen_id',
      ]) {
        expect(exportNames.has(sym)).toBe(true);
      }

      const handle = await instantiateSwiftWasmApp({
        wasmBytes: compiledWasmBytes,
        files: {},
      });
      expect(handle.hasGenericCAbi()).toBe(true);
      expect(handle.init()).toBe(0);

      // Render with explicit viewport dimensions
      const firstScene = handle.render(402, 874, 3) as any;
      expect(firstScene.sdk).toBe('OpenPeachSwiftUI');
      expect(firstScene.app).toBe('StatefulBridgeApp');
      expect(firstScene.viewport).toEqual({ width: 402, height: 874, scale: 3 });
      expect(firstScene.runtime?.initCount).toBe(1);

      const firstTexts = collectTexts(firstScene.root);
      const tokenText = firstTexts.find((t) => t.startsWith('token:'));
      expect(tokenText).toBeDefined();

      // Re-calling init() and render() must preserve the exact same App() instance
      expect(handle.init()).toBe(0);
      const secondScene = handle.render(390, 844, 2) as any;
      expect(secondScene.viewport).toEqual({ width: 390, height: 844, scale: 2 });
      expect(secondScene.runtime?.initCount).toBe(1);
      expect(collectTexts(secondScene.root)).toContain(tokenText!);

      // Warmup 10 events so allocator pools settle, then verify zero linear memory growth across 1,000 events
      for (let i = 0; i < 10; i++) {
        const warmup = handle.dispatchEvent({
          type: 'warmup',
          text: `🍑 워밍업 #${i}`,
        });
        expect(warmup.ok).toBe(true);
      }
      const memBefore1000 = handle.getMemoryByteLength();
      expect(memBefore1000).toBeGreaterThan(0);

      let lastResult: ReturnType<typeof handle.dispatchEvent> | null = null;
      for (let i = 1; i <= 1000; i++) {
        const payload = `🍑 오픈피치 이벤트 #${i} 🚀🇰🇷`;
        const res = handle.dispatchEvent({
          type: 'tap',
          index: i,
          text: payload,
        });
        expect(res.ok).toBe(true);
        if (res.ok && (i === 1 || i === 500 || i === 1000)) {
          const texts = collectTexts(res.scene.root);
          expect(texts).toContain(tokenText!);
          expect(texts).toContain(`lastPayload:${payload}`);
          expect(texts).toContain('lastType:tap');
        }
        lastResult = res;
      }

      const memAfter1000 = handle.getMemoryByteLength();
      expect(memAfter1000).toBe(memBefore1000);
      expect(lastResult?.ok).toBe(true);
      if (lastResult?.ok) {
        const texts = collectTexts(lastResult.scene.root);
        expect(texts).toContain('events:1010');
        expect(texts).toContain(tokenText!);
      }

      // Verify op_landmarks_* backward compatibility on the same generic module
      expect(handle.isFavoritesOnly()).toBe(false);
      handle.toggleFavorites();
      expect(handle.isFavoritesOnly()).toBe(true);
      handle.selectLandmark(1001);
      expect(handle.currentScreenId()).toBe('detail:1001');
      handle.navigateBack();
      expect(handle.currentScreenId()).toBe('list');
    },
    SWIFTWASM_COLD_COMPILE_TIMEOUT_MS
  );

  test(
    'returns structured error status without trapping on malformed JSON, non-object JSON, and empty payloads',
    async () => {
      expect(compiledWasmBytes).not.toBeNull();

      const handle = await instantiateSwiftWasmApp({
        wasmBytes: compiledWasmBytes!,
        files: {},
      });

      const malformed = handle.dispatchEvent('{not valid json');
      expect(malformed.ok).toBe(false);
      if (!malformed.ok) {
        expect(malformed.status).toBeLessThan(0);
        expect(malformed.code).toBe('MALFORMED_JSON');
      }

      const arrayPayload = handle.dispatchEvent('[1, 2, 3]');
      expect(arrayPayload.ok).toBe(false);
      if (!arrayPayload.ok) {
        expect(arrayPayload.status).toBeLessThan(0);
        expect(arrayPayload.code).toBe('INVALID_EVENT_OBJECT');
      }

      const emptyPayload = handle.dispatchEvent('');
      expect(emptyPayload.ok).toBe(false);
      if (!emptyPayload.ok) {
        expect(emptyPayload.status).toBeLessThan(0);
        expect(emptyPayload.code).toBe('EMPTY_PAYLOAD');
      }

      // Instance must remain completely healthy after malformed inputs
      const recovery = handle.dispatchEvent({
        type: 'recovery',
        text: '복구 완료 ✅',
      });
      expect(recovery.ok).toBe(true);
      if (recovery.ok) {
        expect(collectTexts(recovery.scene.root)).toContain('lastPayload:복구 완료 ✅');
      }
    },
    30_000
  );

  test('registers default no-op openpeach_host imports to prevent WebAssembly.LinkError and supports custom overrides', async () => {
    const defaults = createDefaultOpenPeachHostImports();
    for (const fn of OPENPEACH_HOST_DEFAULT_FUNCTIONS) {
      expect(typeof defaults[fn]).toBe('function');
      expect(defaults[fn]()).toBe(0);
    }

    const hostImportWasm = buildOpenPeachHostImportTestWasm();

    // 1. Instantiate with NO custom hostImports -> must NOT throw WebAssembly.LinkError
    const handleDefault = await instantiateSwiftWasmApp({
      wasmBytes: hostImportWasm,
      files: {},
    });
    expect(handleDefault.getMemoryByteLength()).toBeGreaterThanOrEqual(65536);
    // Calling dispatchEvent on a module without op_app_dispatch_event returns structured NOT_SUPPORTED
    const unsupported = handleDefault.dispatchEvent({ type: 'ping' });
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) {
      expect(unsupported.code).toBe('NOT_SUPPORTED');
    }

    // 2. Verify custom openpeach_host override is wired through
    let dbQueryCalls = 0;
    const customImports = {
      openpeach_host: createDefaultOpenPeachHostImports({
        db_query: () => {
          dbQueryCalls += 1;
          return 42;
        },
      }),
    };
    const inst = await WebAssembly.instantiate(hostImportWasm, customImports);
    const callDbQuery = inst.instance.exports.call_db_query as () => number;
    expect(callDbQuery()).toBe(42);
    expect(dbQueryCalls).toBe(1);
  });

  test('preserves 100% backward compatibility with legacy prebuilt openpeach_landmarks.wasm', async () => {
    if (!fs.existsSync(LEGACY_LANDMARKS_WASM) || !fs.existsSync(LANDMARKS_DATA_JSON)) {
      return;
    }

    const legacyBytes = new Uint8Array(fs.readFileSync(LEGACY_LANDMARKS_WASM));
    const handle = await instantiateSwiftWasmLandmarks({
      wasmBytes: legacyBytes,
      files: {
        'landmarkData.json': fs.readFileSync(LANDMARKS_DATA_JSON),
      },
    });

    const scene = handle.render();
    expect(scene.sdk).toBe('OpenPeachSwiftUI');
    expect(scene.app).toBe('LandmarksApp');
    expect(collectTexts(scene.root)).toContain('Turtle Rock');

    expect(handle.isFavoritesOnly()).toBe(false);
    handle.toggleFavorites();
    expect(handle.isFavoritesOnly()).toBe(true);
    handle.selectLandmark(1001);
    expect(handle.currentScreenId()).toBe('detail:1001');
    handle.navigateBack();
    expect(handle.currentScreenId()).toBe('list');
  });

  test('namespaces IndexedDB Wasm cache by sanitized previewId without collisions', () => {
    expect(buildWasmCacheDbName()).toBe(WASM_CACHE_DB_NAME);
    expect(buildWasmCacheDbName(null)).toBe(WASM_CACHE_DB_NAME);
    expect(buildWasmCacheDbName('   ')).toBe(WASM_CACHE_DB_NAME);
    expect(buildWasmCacheDbName('preview-abc_123')).toBe('openpeach-wasm-cache-preview-abc_123');

    expect(sanitizePreviewId('../My App / Preview #42?foo=bar!')).toBe('My-App-Preview-42-foo-bar');
    expect(buildWasmCacheDbName('../My App / Preview #42?foo=bar!')).toBe(
      'openpeach-wasm-cache-My-App-Preview-42-foo-bar'
    );

    const cacheA = createIndexedDBWasmByteCache({ previewId: 'team-alpha' });
    const cacheB = createIndexedDBWasmByteCache({ previewId: 'team-beta' });
    const cacheDefault = createIndexedDBWasmByteCache();

    expect(cacheA.getDbName()).toBe('openpeach-wasm-cache-team-alpha');
    expect(cacheB.getDbName()).toBe('openpeach-wasm-cache-team-beta');
    expect(cacheDefault.getDbName()).toBe(WASM_CACHE_DB_NAME);
    expect(cacheA.getDbName()).not.toBe(cacheB.getDbName());
  });

  test(
    'auto-discovers optional Apple-framework targets (SwiftData, Charts, PhotosUI, AVKit, CoreMotion, CoreBluetooth) and enforces per-target Swift language mode',
    () => {
      // 1. On current workspace (before Wave 3), only core targets are discovered
      const currentTargets = discoverAvailableSdkTargets(WORKTREE_ROOT);
      const currentNames = currentTargets.map((t) => t.name);
      for (const core of CORE_SDK_TARGETS) {
        expect(currentNames).toContain(core.name);
      }

      // 2. Create an isolated workspace root with all optional Apple-framework modules present
      const fakeWorkspace = makeTempDir('openpeach-sdk-autodiscover-');
      const fakeSdkRoot = path.join(fakeWorkspace, 'swift/OpenPeachSwiftUI');
      const fakeUnifiedSdkSources = path.join(fakeWorkspace, 'swift/OpenPeachSDK/Sources');
      fs.mkdirSync(fakeSdkRoot, { recursive: true });
      fs.mkdirSync(fakeUnifiedSdkSources, { recursive: true });

      // Symlink legacy SwiftUI/MapKit dirs from OpenPeachSwiftUI
      for (const dirName of ['SwiftUI', 'MapKit']) {
        fs.symlinkSync(
          path.join(WORKTREE_ROOT, 'swift/OpenPeachSwiftUI', dirName),
          path.join(fakeSdkRoot, dirName)
        );
      }

      // Symlink unified core SDK dirs + MacroPlugin from OpenPeachSDK
      for (const dirName of ['CoreLocation', 'LocalAuthentication']) {
        fs.symlinkSync(
          path.join(WORKTREE_ROOT, 'swift/OpenPeachSDK/Sources', dirName),
          path.join(fakeUnifiedSdkSources, dirName)
        );
      }
      fs.symlinkSync(
        path.join(WORKTREE_ROOT, 'swift/OpenPeachSDK/MacroPlugin'),
        path.join(fakeWorkspace, 'swift/OpenPeachSDK/MacroPlugin')
      );

      // Add minimal Swift stubs for all optional Apple-framework targets
      const optionalStubs: Record<string, string> = {
        SwiftData: 'import SwiftUI\npublic struct OpenPeachSwiftDataProbe: Sendable { public init() {} }\n',
        Charts: 'import SwiftUI\npublic struct OpenPeachChartsProbe: Sendable { public init() {} }\n',
        PhotosUI: 'import SwiftUI\npublic struct OpenPeachPhotosUIProbe: Sendable { public init() {} }\n',
        AVKit: 'import SwiftUI\npublic struct OpenPeachAVKitProbe: Sendable { public init() {} }\n',
        CoreMotion: 'public struct OpenPeachCoreMotionProbe: Sendable { public init() {} }\n',
        CoreBluetooth: 'public struct OpenPeachCoreBluetoothProbe: Sendable { public init() {} }\n',
        UniformTypeIdentifiers: 'public struct OpenPeachUTTypeProbe: Sendable { public init() {} }\n',
        OSLog: 'public struct OpenPeachOSLogProbe: Sendable { public init() {} }\n',
        Combine: 'public struct OpenPeachCombineProbe: Sendable { public init() {} }\n',
      };

      for (const [name, code] of Object.entries(optionalStubs)) {
        const modDir = path.join(fakeSdkRoot, name);
        fs.mkdirSync(modDir, { recursive: true });
        fs.writeFileSync(path.join(modDir, `${name}.swift`), code);
      }

      const discovered = discoverAvailableSdkTargets(fakeWorkspace);
      const discoveredNames = discovered.map((t) => t.name);
      for (const opt of OPTIONAL_APPLE_FRAMEWORK_TARGETS) {
        expect(discoveredNames).toContain(opt.name);
      }

      // Verify generated Package.swift registers all 6 optional targets with Swift 6 defaults for SDK modules
      // and per-target Swift language mode for the executable target
      const pkgV5 = generatePackageSwift(discovered, 'v5');
      expect(pkgV5).toContain('name: "SwiftData"');
      expect(pkgV5).toContain('name: "Charts"');
      expect(pkgV5).toContain('name: "PhotosUI"');
      expect(pkgV5).toContain('name: "AVKit"');
      expect(pkgV5).toContain('name: "CoreMotion"');
      expect(pkgV5).toContain('name: "CoreBluetooth"');
      expect(pkgV5).toContain('.swiftLanguageMode(.v5)');
      // Only the executableTarget should have .swiftLanguageMode(.v5), not the SDK targets
      expect(pkgV5.match(/\.swiftLanguageMode\(\.v5\)/g)?.length).toBe(1);

      const pkgV6 = generatePackageSwift(discovered, 'v6');
      expect(pkgV6).toContain('.swiftLanguageMode(.v6)');
      expect(pkgV6).not.toContain('.swiftLanguageMode(.v5)');

      // Verify detectAppSwiftLanguageMode differentiates legacy Swift 5 vs Swift 6 projects
      const legacyDir = makeTempDir('openpeach-legacy-v5-');
      fs.writeFileSync(
        path.join(legacyDir, 'Package.swift'),
        '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name: "Legacy")\n'
      );
      fs.writeFileSync(path.join(legacyDir, 'App.swift'), 'import SwiftUI\nstruct LegacyView: View { var body: some View { Text("v5") } }\n');
      expect(
        detectAppSwiftLanguageMode({
          projectType: 'swiftpm',
          projectFile: path.join(legacyDir, 'Package.swift'),
          swiftSources: [path.join(legacyDir, 'App.swift')],
        })
      ).toBe('v5');

      // 3. Compile an actual SwiftWasm app importing auto-discovered SwiftData + Charts + CoreMotion
      const consumerAppDir = makeTempDir('openpeach-autodiscover-consumer-');
      const consumerCacheRoot = makeTempDir('openpeach-autodiscover-cache-');
      fs.writeFileSync(
        path.join(consumerAppDir, 'AutoDiscoverApp.swift'),
        `import SwiftUI
import SwiftData
import Charts
import CoreMotion

@main
struct AutoDiscoverApp: App {
    let sd = OpenPeachSwiftDataProbe()
    let ch = OpenPeachChartsProbe()
    let cm = OpenPeachCoreMotionProbe()

    var body: some Scene {
        WindowGroup {
            Text("AutoDiscovered OK")
        }
    }
}
`
      );

      const built = buildSwiftWasmProject(consumerAppDir, {
        workspaceRoot: fakeWorkspace,
        cacheRoot: consumerCacheRoot,
      });
      expect(fs.existsSync(built.wasmPath)).toBe(true);
      expect(built.discoveredSdkTargets).toContain('SwiftData');
      expect(built.discoveredSdkTargets).toContain('Charts');
      expect(built.discoveredSdkTargets).toContain('CoreMotion');
      expect(built.discoveredSdkTargets).toContain('CoreBluetooth');
      expect(built.discoveredSdkTargets).toContain('PhotosUI');
      expect(built.discoveredSdkTargets).toContain('AVKit');
    },
    SWIFTWASM_COLD_COMPILE_TIMEOUT_MS
  );
});
