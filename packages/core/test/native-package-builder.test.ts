import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WasiSysrootNotFoundError,
  buildNativePackage,
  compileJSIHostToWasm,
  compileObjCRuntimeToWasm,
  computeNativePackageContentHash,
  createWasmJsiHostImports,
  discoverNativePackageSources,
  parseExpoModuleConfig,
  parsePodspecSources,
  resolveNativeWasmToolchain,
  resolveWasiSysroot,
  type WasmJsiExports,
} from '../src/native-package-builder.ts';
import { resolveWasmLdFromSwiftSdks } from '../../../scripts/ensure-wasm-tools.ts';

const WORKTREE_ROOT = path.resolve(import.meta.dir, '../../..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function isWasmBinary(filePath: string): boolean {
  const buf = fs.readFileSync(filePath);
  return buf.length >= 8 && buf[0] === 0x00 && buf[1] === 0x61 && buf[2] === 0x73 && buf[3] === 0x6d;
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('native-package-builder source discovery', () => {
  test('parsePodspecSources discovers C/C++/ObjC/ObjC++/Swift files with brace globs and exclusions', () => {
    const pkgDir = makeTempDir('openpeach-podspec-test-');
    fs.mkdirSync(path.join(pkgDir, 'ios/Sub'), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, 'cpp'), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, 'ios/Tests'), { recursive: true });

    fs.writeFileSync(path.join(pkgDir, 'ios/Widget.h'), '#pragma once\n');
    fs.writeFileSync(path.join(pkgDir, 'ios/Widget.m'), 'int widget_m(void) { return 1; }\n');
    fs.writeFileSync(path.join(pkgDir, 'ios/Sub/Bridge.mm'), 'int bridge_mm(void) { return 2; }\n');
    fs.writeFileSync(path.join(pkgDir, 'ios/View.swift'), 'public struct S {}\n');
    fs.writeFileSync(path.join(pkgDir, 'cpp/core.cpp'), 'int core_cpp() { return 3; }\n');
    fs.writeFileSync(path.join(pkgDir, 'cpp/util.c'), 'int util_c(void) { return 4; }\n');
    fs.writeFileSync(path.join(pkgDir, 'ios/Tests/WidgetTests.m'), '// excluded\n');

    const podspecPath = path.join(pkgDir, 'DemoWidget.podspec');
    fs.writeFileSync(
      podspecPath,
      `
Pod::Spec.new do |s|
  s.name         = "DemoWidget"
  s.version      = "1.2.3"
  s.source_files = ["ios/**/*.{h,m,mm,swift}", "cpp/**/*.{c,cpp}"]
  s.exclude_files = "ios/Tests/**/*"
  s.pod_target_xcconfig = {
    "HEADER_SEARCH_PATHS" => "$(PODS_TARGET_SRCROOT)/cpp $(PODS_TARGET_SRCROOT)/ios",
    "GCC_PREPROCESSOR_DEFINITIONS" => "FOO=1 BAR_ENABLED=1"
  }
  s.subspec "Core" do |ss|
    ss.source_files = "cpp/**/*.{c,cpp}"
  end
end
`,
    );

    const parsed = parsePodspecSources(podspecPath);
    expect(parsed.name).toBe('DemoWidget');
    expect(parsed.version).toBe('1.2.3');
    expect(parsed.subspecs).toEqual(['Core']);
    expect(parsed.headerSearchPaths).toContain('cpp');
    expect(parsed.headerSearchPaths).toContain('ios');
    expect(parsed.preprocessorDefinitions).toContain('FOO=1');
    expect(parsed.preprocessorDefinitions).toContain('BAR_ENABLED=1');

    expect(parsed.classified.c).toEqual(['cpp/util.c']);
    expect(parsed.classified.cpp).toEqual(['cpp/core.cpp']);
    expect(parsed.classified.objc).toEqual(['ios/Widget.m']);
    expect(parsed.classified.objcxx).toEqual(['ios/Sub/Bridge.mm']);
    expect(parsed.classified.swift).toEqual(['ios/View.swift']);
    expect(parsed.classified.headers).toEqual(['ios/Widget.h']);
    expect(parsed.resolvedFiles).not.toContain('ios/Tests/WidgetTests.m');
  });

  test('parseExpoModuleConfig discovers Apple modules and Swift/ObjC sources', () => {
    const pkgDir = makeTempDir('openpeach-expo-mod-test-');
    fs.mkdirSync(path.join(pkgDir, 'ios'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'ios/ExpoHapticsModule.swift'), 'public class ExpoHapticsModule {}\n');
    fs.writeFileSync(path.join(pkgDir, 'ios/HapticsHelper.m'), 'int haptics_ok(void) { return 1; }\n');

    const configPath = path.join(pkgDir, 'expo-module.config.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify(
        {
          platforms: ['apple', 'android'],
          apple: {
            modules: ['ExpoHapticsModule'],
            swiftModuleName: 'ExpoHaptics',
          },
        },
        null,
        2,
      ),
    );

    const parsed = parseExpoModuleConfig(configPath);
    expect(parsed.platforms).toEqual(['apple', 'android']);
    expect(parsed.appleModules).toEqual(['ExpoHapticsModule']);
    expect(parsed.swiftModuleName).toBe('ExpoHaptics');
    expect(parsed.classified.swift).toEqual(['ios/ExpoHapticsModule.swift']);
    expect(parsed.classified.objc).toEqual(['ios/HapticsHelper.m']);

    const discovered = discoverNativePackageSources(pkgDir);
    expect(discovered.packageName).toBe('ExpoHaptics');
    expect(discovered.allSourceFiles).toEqual([
      'ios/ExpoHapticsModule.swift',
      'ios/HapticsHelper.m',
    ]);
  });
});

describe('native-package-builder deterministic content hashing', () => {
  test('computeNativePackageContentHash is order-invariant and sensitive to sources, flags, and RN version', () => {
    const hashA = computeNativePackageContentHash({
      sourceContents: {
        'b.cpp': 'int b() { return 2; }',
        'a.m': 'int a() { return 1; }',
      },
      compilerFlags: ['-O2', '-std=c++20'],
      rnVersion: '0.89.1',
    });

    const hashB = computeNativePackageContentHash({
      sourceContents: {
        'a.m': 'int a() { return 1; }',
        'b.cpp': 'int b() { return 2; }',
      },
      compilerFlags: ['-O2', '-std=c++20'],
      rnVersion: '0.89.1',
    });

    const hashDiffSource = computeNativePackageContentHash({
      sourceContents: {
        'a.m': 'int a() { return 99; }',
        'b.cpp': 'int b() { return 2; }',
      },
      compilerFlags: ['-O2', '-std=c++20'],
      rnVersion: '0.89.1',
    });

    const hashDiffFlags = computeNativePackageContentHash({
      sourceContents: {
        'a.m': 'int a() { return 1; }',
        'b.cpp': 'int b() { return 2; }',
      },
      compilerFlags: ['-Os', '-std=c++20'],
      rnVersion: '0.89.1',
    });

    const hashDiffRn = computeNativePackageContentHash({
      sourceContents: {
        'a.m': 'int a() { return 1; }',
        'b.cpp': 'int b() { return 2; }',
      },
      compilerFlags: ['-O2', '-std=c++20'],
      rnVersion: '0.88.0',
    });

    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDiffSource).not.toBe(hashA);
    expect(hashDiffFlags).not.toBe(hashA);
    expect(hashDiffRn).not.toBe(hashA);
  });
});

describe('native-package-builder live wasm32 compilation', () => {
  test('compiles ObjCRuntime/objc_runtime.c to a real wasm32 object file with content-hash caching', () => {
    const cacheDir = makeTempDir('openpeach-objc-rt-cache-');

    const first = compileObjCRuntimeToWasm({
      workspaceRoot: WORKTREE_ROOT,
      sharedCacheDir: cacheDir,
    });
    expect(first.cacheHit).toBe(false);
    expect(first.bytesSize).toBeGreaterThan(4096);
    expect(fs.existsSync(first.objectPath)).toBe(true);
    expect(isWasmBinary(first.objectPath)).toBe(true);

    const second = compileObjCRuntimeToWasm({
      workspaceRoot: WORKTREE_ROOT,
      sharedCacheDir: cacheDir,
    });
    expect(second.cacheHit).toBe(true);
    expect(second.contentHash).toBe(first.contentHash);
    expect(second.objectPath).toBe(first.objectPath);
    expect(second.bytesSize).toBe(first.bytesSize);
  });

  test('compiles JSIHost/wasm_jsi_runtime.cpp to a real wasm32 object file with content-hash caching', () => {
    const cacheDir = makeTempDir('openpeach-jsi-host-cache-');

    const first = compileJSIHostToWasm({
      workspaceRoot: WORKTREE_ROOT,
      sharedCacheDir: cacheDir,
    });
    expect(first.cacheHit).toBe(false);
    expect(first.bytesSize).toBeGreaterThan(8192);
    expect(fs.existsSync(first.objectPath)).toBe(true);
    expect(isWasmBinary(first.objectPath)).toBe(true);

    const second = compileJSIHostToWasm({
      workspaceRoot: WORKTREE_ROOT,
      sharedCacheDir: cacheDir,
    });
    expect(second.cacheHit).toBe(true);
    expect(second.contentHash).toBe(first.contentHash);
    expect(second.objectPath).toBe(first.objectPath);
    expect(second.bytesSize).toBe(first.bytesSize);
  });

  test('buildNativePackage compiles a mixed C + ObjC + C++ podspec package into .o and .a artifacts', () => {
    const pkgDir = makeTempDir('openpeach-mixed-pkg-');
    const cacheDir = makeTempDir('openpeach-mixed-cache-');
    fs.mkdirSync(path.join(pkgDir, 'ios'), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, 'cpp'), { recursive: true });

    fs.writeFileSync(
      path.join(pkgDir, 'MixedPkg.podspec'),
      `
Pod::Spec.new do |s|
  s.name = "MixedPkg"
  s.version = "0.1.0"
  s.source_files = ["ios/*.{h,m}", "cpp/*.{c,cpp}"]
end
`,
    );

    fs.writeFileSync(
      path.join(pkgDir, 'ios/SampleObjC.m'),
      `
#include <objc/runtime.h>
#include <op_objc_facade.h>

@interface SampleBox {
  Class isa;
  int value;
}
- (int)readValue;
@end

@implementation SampleBox
- (int)readValue { return value; }
@end

int sample_objc_entry(void) {
  Class cls = objc_getClass("SampleBox");
  return cls != Nil ? 1 : 0;
}
`,
    );

    fs.writeFileSync(
      path.join(pkgDir, 'cpp/math_c.c'),
      'int mixed_add_c(int a, int b) { return a + b; }\n',
    );

    fs.writeFileSync(
      path.join(pkgDir, 'cpp/math_cpp.cpp'),
      `
#include <mutex>
#include <vector>
extern "C" int mixed_sum_cpp(int n) {
  std::mutex m;
  std::lock_guard<std::mutex> lock(m);
  std::vector<int> v;
  int total = 0;
  for (int i = 1; i <= n; ++i) { v.push_back(i); total += v.back(); }
  return total;
}
`,
    );

    const build1 = buildNativePackage(pkgDir, {
      workspaceRoot: WORKTREE_ROOT,
      sharedCacheDir: cacheDir,
      rnVersion: '0.89.1',
    });

    expect(build1.cacheHit).toBe(false);
    expect(build1.packageName).toBe('MixedPkg');
    expect(build1.objectFiles.length).toBe(3);
    for (const obj of build1.objectFiles) {
      expect(fs.existsSync(obj)).toBe(true);
      expect(isWasmBinary(obj)).toBe(true);
    }
    expect(build1.archivePath).not.toBeNull();
    expect(fs.existsSync(build1.archivePath!)).toBe(true);
    expect(fs.statSync(build1.archivePath!).size).toBeGreaterThan(0);

    const build2 = buildNativePackage(pkgDir, {
      workspaceRoot: WORKTREE_ROOT,
      sharedCacheDir: cacheDir,
      rnVersion: '0.89.1',
    });
    expect(build2.cacheHit).toBe(true);
    expect(build2.contentHash).toBe(build1.contentHash);
    expect(build2.archivePath).toBe(build1.archivePath);
  });

  test('links wasm_jsi_runtime.o into a live wasm32 reactor and runs nativeFabricUIManager via createWasmJsiHostImports', async () => {
    const cacheDir = makeTempDir('openpeach-jsi-link-cache-');
    const outDir = makeTempDir('openpeach-jsi-link-out-');
    const jsiObj = compileJSIHostToWasm({
      workspaceRoot: WORKTREE_ROOT,
      sharedCacheDir: cacheDir,
    });

    const tc = resolveNativeWasmToolchain();
    const builtinsPath = path.join(
      path.dirname(tc.sysroot),
      'swift.xctoolchain/usr/lib/clang/lib/wasip1/libclang_rt.builtins-wasm32.a',
    );
    const linkedWasm = path.join(outDir, 'jsi-host.wasm');

    const linkArgs = [
      `--target=${tc.target}`,
      `--sysroot=${tc.sysroot}`,
      '-O2',
      '-fwasm-exceptions',
      '-mexec-model=reactor',
      '-nodefaultlibs',
      `-L${path.join(tc.sysroot, 'lib/wasm32-wasip1')}`,
      '-Wl,--allow-undefined',
      '-Wl,--export-memory',
      '-Wl,--gc-sections',
      jsiObj.objectPath,
      '-lc++',
      '-lc++abi',
      '-lc',
      ...(fs.existsSync(builtinsPath) ? [builtinsPath] : []),
      '-o',
      linkedWasm,
    ];

    const linkProc = spawnSync(tc.clangxx, linkArgs, { encoding: 'utf8' });
    expect(linkProc.status).toBe(0);
    expect(isWasmBinary(linkedWasm)).toBe(true);

    const sandboxGlobal: Record<string, unknown> = {};
    const hostBridge = createWasmJsiHostImports({ globalObject: sandboxGlobal });

    const wasmBytes = fs.readFileSync(linkedWasm);
    const { instance } = await WebAssembly.instantiate(wasmBytes, {
      ...hostBridge.imports,
      wasi_snapshot_preview1: {
        fd_write: () => 0,
        fd_close: () => 0,
        fd_seek: () => 0,
        proc_exit: () => {},
        environ_sizes_get: () => 0,
        environ_get: () => 0,
        clock_time_get: () => 0,
        random_get: () => 0,
      },
    });
    hostBridge.bindInstance(instance);

    const exports = instance.exports as WasmJsiExports;
    expect(exports.op_jsi_init()).toBe(1);

    const uiManager = sandboxGlobal.nativeFabricUIManager as {
      createNode: (
        tag: number,
        viewName: string,
        surfaceId: number,
        props: Record<string, unknown>,
        instanceHandle: unknown,
      ) => Record<string, unknown>;
      cloneNode: (node: Record<string, unknown>) => Record<string, unknown>;
      appendChild: (parent: Record<string, unknown>, child: Record<string, unknown>) => void;
      completeRoot: (surfaceId: number, rootNode: Record<string, unknown>) => void;
    };
    const turboProxy = sandboxGlobal.__turboModuleProxy as (name: string) => unknown;

    expect(typeof uiManager.createNode).toBe('function');
    expect(typeof uiManager.cloneNode).toBe('function');
    expect(typeof uiManager.appendChild).toBe('function');
    expect(typeof uiManager.completeRoot).toBe('function');
    expect(typeof turboProxy).toBe('function');

    const root = uiManager.createNode(1, 'RCTView', 10, { opacity: 0.9, width: 390, height: 844 }, null);
    const child = uiManager.createNode(2, 'RCTParagraph', 10, { opacity: 0.75, width: 320, height: 48 }, null);
    expect(root.tag).toBe(1);
    expect(root.viewName).toBe('RCTView');
    expect(root.surfaceId).toBe(10);
    expect(root.width).toBe(390);
    expect(root.height).toBe(844);
    expect(root.isViewKind).toBe(true);

    uiManager.appendChild(root, child);
    expect(root.childCount).toBe(1);

    const cloned = uiManager.cloneNode(child);
    expect(cloned.tag).toBe(2);
    expect(cloned.viewName).toBe('RCTParagraph');
    expect(cloned.opacity).toBe(0.75);

    uiManager.completeRoot(10, root);
    expect(exports.op_jsi_fabric_node_count?.()).toBe(2);
    expect(exports.op_jsi_fabric_root_commits?.()).toBe(1);
    expect(turboProxy('NonExistentTurboModule')).toBeNull();

    // Verify handle slab stability (no unbounded growth)
    const statsBefore = hostBridge.getHandleStats();
    for (let i = 0; i < 200; i++) {
      const n = uiManager.createNode(100 + i, 'RCTView', 10, { width: 100, height: 20 }, null);
      expect(n.tag).toBe(100 + i);
    }
    const statsAfter = hostBridge.getHandleStats();
    expect(statsAfter.liveSlots - statsBefore.liveSlots).toBeLessThanOrEqual(2);
  });
});

function withEnvOverrides<T>(
  overrides: Record<string, string | undefined>,
  fn: () => T,
): T {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = process.env[key];
    const next = overrides[key];
    if (next === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = next;
    }
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(overrides)) {
      const prev = saved[key];
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  }
}

describe('native-package-builder WASI sysroot discovery', () => {
  const REL_WASI_SDK = path.join(
    'swift-6.4.3-RELEASE_wasm.artifactbundle',
    'swift-6.4.3-RELEASE_wasm',
    'wasm32-unknown-wasip1',
    'WASI.sdk',
  );

  test('resolves WASI.sdk when only ~/.swiftpm/swift-sdks exists', () => {
    const tmpHome = makeTempDir('openpeach-home-dotswiftpm-');
    const dotSysroot = path.join(tmpHome, '.swiftpm', 'swift-sdks', REL_WASI_SDK);
    fs.mkdirSync(dotSysroot, { recursive: true });

    const resolved = withEnvOverrides(
      {
        HOME: tmpHome,
        XDG_CONFIG_HOME: undefined,
        OPENPEACH_WASI_SYSROOT: undefined,
      },
      () => resolveNativeWasmToolchain(),
    );

    expect(resolved.sysroot).toBe(path.resolve(dotSysroot));
  });

  test('resolves WASI.sdk when only ~/Library/org.swift.swiftpm/swift-sdks exists', () => {
    const tmpHome = makeTempDir('openpeach-home-libswiftpm-');
    const libSysroot = path.join(
      tmpHome,
      'Library',
      'org.swift.swiftpm',
      'swift-sdks',
      REL_WASI_SDK,
    );
    fs.mkdirSync(libSysroot, { recursive: true });

    const resolved = withEnvOverrides(
      {
        HOME: tmpHome,
        XDG_CONFIG_HOME: undefined,
        OPENPEACH_WASI_SYSROOT: undefined,
      },
      () => resolveNativeWasmToolchain(),
    );

    expect(resolved.sysroot).toBe(path.resolve(libSysroot));
  });

  test('raises WasiSysrootNotFoundError listing searched paths when neither location exists', () => {
    const tmpHome = makeTempDir('openpeach-home-empty-');
    const expectedLib = path.resolve(
      tmpHome,
      'Library',
      'org.swift.swiftpm',
      'swift-sdks',
      REL_WASI_SDK,
    );
    const expectedDot = path.resolve(tmpHome, '.swiftpm', 'swift-sdks', REL_WASI_SDK);

    let thrown: unknown = null;
    try {
      withEnvOverrides(
        {
          HOME: tmpHome,
          XDG_CONFIG_HOME: undefined,
          OPENPEACH_WASI_SYSROOT: undefined,
        },
        () => resolveNativeWasmToolchain(),
      );
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(WasiSysrootNotFoundError);
    const err = thrown as WasiSysrootNotFoundError;
    expect(err.searchedPaths).toContain(expectedLib);
    expect(err.searchedPaths).toContain(expectedDot);
    expect(err.message).toContain(expectedLib);
    expect(err.message).toContain(expectedDot);
  });

  test('respects OPENPEACH_WASI_SYSROOT and XDG_CONFIG_HOME overrides', () => {
    const tmpHome = makeTempDir('openpeach-home-overrides-');
    const customSysroot = path.join(tmpHome, 'custom-wasi-sdk');
    const xdgRoot = path.join(tmpHome, 'xdg-cfg');
    const xdgSysroot = path.join(xdgRoot, 'swiftpm', 'swift-sdks', REL_WASI_SDK);
    fs.mkdirSync(customSysroot, { recursive: true });
    fs.mkdirSync(xdgSysroot, { recursive: true });

    const fromEnv = resolveWasiSysroot({
      homeDir: tmpHome,
      env: { HOME: tmpHome, OPENPEACH_WASI_SYSROOT: customSysroot },
    });
    expect(fromEnv.source).toBe('env');
    expect(fromEnv.sysroot).toBe(path.resolve(customSysroot));

    const fromXdg = resolveWasiSysroot({
      homeDir: tmpHome,
      env: { HOME: tmpHome, XDG_CONFIG_HOME: xdgRoot },
    });
    expect(fromXdg.source).toBe('swiftpm');
    expect(fromXdg.sysroot).toBe(path.resolve(xdgSysroot));
  });

  test('end-to-end: compiles objc_runtime.c with HOME having SDK only under Library/org.swift.swiftpm', () => {
    const realSysroot = resolveWasiSysroot().sysroot;
    const realBundleDir = path.resolve(realSysroot, '../../..');
    const realBundleName = path.basename(realBundleDir);

    const tmpHome = makeTempDir('openpeach-home-e2e-libonly-');
    const libSdksDir = path.join(tmpHome, 'Library', 'org.swift.swiftpm', 'swift-sdks');
    fs.mkdirSync(libSdksDir, { recursive: true });
    fs.symlinkSync(realBundleDir, path.join(libSdksDir, realBundleName), 'dir');
    expect(fs.existsSync(path.join(tmpHome, '.swiftpm'))).toBe(false);

    const cacheDir = makeTempDir('openpeach-objc-rt-libonly-cache-');
    const compiled = withEnvOverrides(
      {
        HOME: tmpHome,
        XDG_CONFIG_HOME: undefined,
        OPENPEACH_WASI_SYSROOT: undefined,
      },
      () =>
        compileObjCRuntimeToWasm({
          workspaceRoot: WORKTREE_ROOT,
          sharedCacheDir: cacheDir,
        }),
    );

    expect(compiled.cacheHit).toBe(false);
    expect(compiled.bytesSize).toBeGreaterThan(4096);
    expect(fs.existsSync(compiled.objectPath)).toBe(true);
    expect(isWasmBinary(compiled.objectPath)).toBe(true);
  });

  test('ensure-wasm-tools resolves wasm-ld across all SwiftPM swift-sdks locations', () => {
    const relWasmLd = path.join(
      'swift-6.4.3-RELEASE_wasm.artifactbundle',
      'swift-6.4.3-RELEASE_wasm',
      'wasm32-unknown-wasip1',
      'swift.xctoolchain',
      'usr',
      'bin',
      'wasm-ld',
    );
    const createExec = (filePath: string) => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, '#!/bin/sh\necho wasm-ld\n', { mode: 0o755 });
    };

    const libHome = makeTempDir('openpeach-wasmld-lib-');
    const libBin = path.join(libHome, 'Library', 'org.swift.swiftpm', 'swift-sdks', relWasmLd);
    createExec(libBin);
    expect(resolveWasmLdFromSwiftSdks({ homeDir: libHome, env: { HOME: libHome }, platform: 'darwin' })).toBe(
      path.resolve(libBin),
    );

    const xdgHome = makeTempDir('openpeach-wasmld-xdg-');
    const xdgCfg = path.join(xdgHome, 'xdg');
    const xdgBin = path.join(xdgCfg, 'swiftpm', 'swift-sdks', relWasmLd);
    createExec(xdgBin);
    expect(
      resolveWasmLdFromSwiftSdks({ homeDir: xdgHome, env: { HOME: xdgHome, XDG_CONFIG_HOME: xdgCfg }, platform: 'darwin' }),
    ).toBe(path.resolve(xdgBin));

    const dotHome = makeTempDir('openpeach-wasmld-dot-');
    const dotBin = path.join(dotHome, '.swiftpm', 'swift-sdks', relWasmLd);
    createExec(dotBin);
    expect(resolveWasmLdFromSwiftSdks({ homeDir: dotHome, env: { HOME: dotHome }, platform: 'darwin' })).toBe(
      path.resolve(dotBin),
    );

    const emptyHome = makeTempDir('openpeach-wasmld-empty-');
    expect(resolveWasmLdFromSwiftSdks({ homeDir: emptyHome, env: { HOME: emptyHome }, platform: 'darwin' })).toBeNull();
  });
});
