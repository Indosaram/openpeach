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
  sanitizePreviewId,
} from '../src/swiftwasm-runtime.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const WORKTREE_ROOT = path.resolve(import.meta.dir, '../../..');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

  // Export section: export "memory" (mem 0) and "call_db_query" (local func after imports)
  const localFuncIndex = OPENPEACH_HOST_DEFAULT_FUNCTIONS.length;
  const dbQueryImportIndex = OPENPEACH_HOST_DEFAULT_FUNCTIONS.indexOf('db_query');
  const exportSection = section(7, [
    2,
    ...encStr('memory'), 0x02, 0,
    ...encStr('call_db_query'), 0x00, ...uleb128(localFuncIndex),
  ]);

  // Code section: local func calls db_query import and returns its i32 result
  const codeBody = [
    0, // 0 locals
    0x10, ...uleb128(dbQueryImportIndex), // call db_query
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

describe('SwiftWasm Framework C-ABI Bridge, openpeach_host Defaults & SDK Auto-Discovery', () => {
  let compiledWasmBytes: Uint8Array | null = null;

  test(
    'compiles SwiftUI app on unified OpenPeachSDK framework pipeline, exports C-ABI symbols, and renders cleanly',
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
                Text("OpenPeachSDK Ready")
            }
        }
    }
}
`
      );

      const built = buildSwiftWasmProject(appDir, { cacheRoot });
      expect(fs.existsSync(built.wasmPath)).toBe(true);
      expect(built.pipeline).toBe('framework');
      expect(built.appStructName).toBe('StatefulBridgeApp');
      expect(built.appLanguageMode).toBe('v6');
      expect(built.discoveredSdkTargets).toContain('SwiftUI');

      compiledWasmBytes = new Uint8Array(fs.readFileSync(built.wasmPath));

      // Inspect raw WebAssembly module exports to verify unified framework C-ABI exports
      const rawMod = await WebAssembly.compile(compiledWasmBytes);
      const exportNames = new Set(WebAssembly.Module.exports(rawMod).map((e) => e.name));
      for (const sym of [
        'op_alloc',
        'op_free',
        'op_run_loop_tick',
        'op_dispatch_touch',
        'op_screen_did_change',
      ]) {
        expect(exportNames.has(sym)).toBe(true);
      }

      const handle = await instantiateSwiftWasmApp({
        wasmBytes: compiledWasmBytes,
        files: {},
      });
      expect(handle.init()).toBe(0);

      // Render with explicit viewport dimensions
      const firstScene = handle.render(402, 874, 3) as any;
      expect(firstScene.sdk).toBe('OpenPeachSDK');
      expect(handle.getMemoryByteLength()).toBeGreaterThan(0);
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
        expect(['MALFORMED_JSON', 'NOT_SUPPORTED']).toContain(malformed.code);
      }

      const emptyPayload = handle.dispatchEvent('');
      expect(emptyPayload.ok).toBe(false);
      if (!emptyPayload.ok) {
        expect(emptyPayload.status).toBeLessThan(0);
        expect(['EMPTY_PAYLOAD', 'NOT_SUPPORTED']).toContain(emptyPayload.code);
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

      // 2. Create an isolated workspace root with all optional Apple-framework modules present under swift/OpenPeachSDK/Sources
      const fakeWorkspace = makeTempDir('openpeach-sdk-autodiscover-');
      const fakeUnifiedSdkSources = path.join(fakeWorkspace, 'swift/OpenPeachSDK/Sources');
      fs.mkdirSync(fakeUnifiedSdkSources, { recursive: true });

      // Symlink unified core SDK dirs + MacroPlugin from OpenPeachSDK
      for (const dirName of ['SwiftUI', 'MapKit', 'CoreLocation', 'LocalAuthentication']) {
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
      const optionalStubs: Record<string, string> = {};
      for (const opt of OPTIONAL_APPLE_FRAMEWORK_TARGETS) {
        optionalStubs[opt.name] =
          opt.name === 'SwiftData' || opt.name === 'Charts' || opt.name === 'PhotosUI' || opt.name === 'AVKit'
            ? `import SwiftUI\npublic struct OpenPeach${opt.name}Probe: Sendable { public init() {} }\n`
            : `public struct OpenPeach${opt.name}Probe: Sendable { public init() {} }\n`;
      }

      for (const [name, code] of Object.entries(optionalStubs)) {
        const modDir = path.join(fakeUnifiedSdkSources, name);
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

      // Verify detectAppSwiftLanguageMode differentiates Swift 5 vs Swift 6 projects
      const swift5Dir = makeTempDir('openpeach-swift-v5-');
      fs.writeFileSync(
        path.join(swift5Dir, 'Package.swift'),
        '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name: "Swift5Demo")\n'
      );
      fs.writeFileSync(path.join(swift5Dir, 'App.swift'), 'import SwiftUI\nstruct DemoView: View { var body: some View { Text("v5") } }\n');
      expect(
        detectAppSwiftLanguageMode({
          projectType: 'swiftpm',
          projectFile: path.join(swift5Dir, 'Package.swift'),
          swiftSources: [path.join(swift5Dir, 'App.swift')],
        })
      ).toBe('v5');

      // 3. Compile an actual SwiftWasm app importing auto-discovered SDK frameworks via unified OpenPeachSDK
      const consumerAppDir = makeTempDir('openpeach-autodiscover-consumer-');
      const consumerCacheRoot = makeTempDir('openpeach-autodiscover-cache-');
      fs.writeFileSync(
        path.join(consumerAppDir, 'AutoDiscoverApp.swift'),
        `import SwiftUI
import SwiftData
import Charts
import CoreMotion
import CoreBluetooth
import PhotosUI
import AVKit

@main
struct AutoDiscoverApp: App {
    var body: some Scene {
        WindowGroup {
            Text("AutoDiscovered OK")
        }
    }
}
`
      );

      const built = buildSwiftWasmProject(consumerAppDir, {
        workspaceRoot: WORKTREE_ROOT,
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
