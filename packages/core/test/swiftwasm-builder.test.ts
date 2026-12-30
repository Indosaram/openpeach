import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildOpenPeachSdkPrebuilt,
  buildSwiftWasmProject,
  buildSwiftWasmProjectAsync,
  canUseDirectSdkLink,
  computeOpenPeachSdkHash,
  computeProjectSwiftWasmContentHash,
  computeStagedSwiftRelativePaths,
  discoverLocalSwiftPackageTargets,
  extractSwiftImports,
  OPENPEACH_SDK_PRODUCTS,
  prepareEphemeralSwiftWasmPackage,
  readSdkLinkManifest,
  resolveRequiredOpenPeachSdkProducts,
  SwiftWasmBuildError,
  type SwiftWasmBuildResult,
} from '../src/swiftwasm-builder.ts';
import { gzipSync } from 'node:zlib';
import { resolveWasmTools } from '../../../scripts/ensure-wasm-tools.ts';
import { instantiateSwiftWasmApp, instantiateSwiftWasmLandmarks } from '../src/swiftwasm-runtime.ts';
import type { SwiftUISceneNode } from '../src/swiftui-project-runtime.ts';

const WORKTREE_ROOT = path.resolve(import.meta.dir, '../../..');
const LANDMARKS_DIR = path.join(WORKTREE_ROOT, 'external-apps/SwiftUI-Landmarks');

import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS as COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const tempDirs: string[] = [];
const tempCacheDirs: string[] = [];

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

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const cacheDir of tempCacheDirs) {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

describe('buildSwiftWasmProject (incremental SwiftWasm package generator & compiler)', () => {
  // Fresh content-hashed cache per run so the first synthetic build is a real compile, not a hit
  // left behind by a previous run in <repo>/.openpeach-cache.
  const sharedCacheDir = makeTempDir('openpeach-synthetic-shared-cache-');
  let syntheticDir = '';
  let firstSyntheticBuild: SwiftWasmBuildResult | null = null;

  test(
    'compiles a synthetic 2-view SwiftUI app to .wasm and emits valid SceneTree JSON via swiftwasm-runtime',
    async () => {
      syntheticDir = makeTempDir('openpeach-synthetic-swiftui-');
      fs.mkdirSync(path.join(syntheticDir, 'Views'), { recursive: true });
      fs.mkdirSync(path.join(syntheticDir, 'Resources'), { recursive: true });

      fs.writeFileSync(
        path.join(syntheticDir, 'SyntheticDemoApp.swift'),
        `import SwiftUI

@main
struct SyntheticDemoApp: App {
    var body: some Scene {
        WindowGroup {
            HomeView()
        }
    }
}
`
      );

      fs.writeFileSync(
        path.join(syntheticDir, 'Views/HomeView.swift'),
        `import SwiftUI

struct HomeView: View {
    var body: some View {
        VStack(spacing: 12) {
            Text("Hello OpenPeach")
            BadgeView(label: "Wasm Live")
        }
    }
}
`
      );

      fs.writeFileSync(
        path.join(syntheticDir, 'Views/BadgeView.swift'),
        `import SwiftUI

struct BadgeView: View {
    let label: String

    var body: some View {
        HStack {
            Text(label)
        }
    }
}
`
      );

      fs.writeFileSync(
        path.join(syntheticDir, 'Resources/config.json'),
        JSON.stringify({ app: 'SyntheticDemo', version: 1 })
      );

      const result = buildSwiftWasmProject(syntheticDir, { sharedCacheDir });
      firstSyntheticBuild = result;
      tempCacheDirs.push(result.cacheDir);

      expect(result.cacheHit).toBe(false);
      expect(result.appStructName).toBe('SyntheticDemoApp');
      expect(result.rootViewName).toBe('HomeView');
      expect(fs.existsSync(result.wasmPath)).toBe(true);
      expect(result.wasmBytesSize).toBeGreaterThan(1024);
      expect(result.cacheDir.startsWith(path.join(WORKTREE_ROOT, '.build/swiftwasm-cache'))).toBe(
        true
      );
      expect(result.resourceFiles['config.json']).toBeDefined();
      expect(fs.existsSync(result.resourceFiles['config.json']!)).toBe(true);

      // Verify Wasm magic bytes (\0asm)
      const wasmBytes = new Uint8Array(fs.readFileSync(result.wasmPath));
      expect(wasmBytes[0]).toBe(0x00);
      expect(wasmBytes[1]).toBe(0x61);
      expect(wasmBytes[2]).toBe(0x73);
      expect(wasmBytes[3]).toBe(0x6d);

      // Instantiate in swiftwasm-runtime and verify valid SceneTree JSON
      const handle = await instantiateSwiftWasmLandmarks({
        wasmBytes,
        files: {
          'config.json': fs.readFileSync(result.resourceFiles['config.json']!),
        },
      });
      const scene = handle.render();
      expect(scene.sdk).toBe('OpenPeachSDK');
      expect(scene.root).toBeDefined();

      const texts = collectTexts(scene.root);
      expect(texts).toContain('Hello OpenPeach');
      expect(texts).toContain('Wasm Live');
    },
    COMPILE_TIMEOUT_MS
  );

  test('second buildSwiftWasmProject call on unchanged synthetic app hits SHA-256 cache in <100ms', () => {
    expect(syntheticDir.length).toBeGreaterThan(0);
    expect(firstSyntheticBuild).not.toBeNull();

    const started = performance.now();
    const second = buildSwiftWasmProject(syntheticDir, { sharedCacheDir });
    const elapsedMs = performance.now() - started;

    expect(second.cacheHit).toBe(true);
    expect(second.wasmPath).toBe(firstSyntheticBuild!.wasmPath);
    expect(second.buildKey).toBe(firstSyntheticBuild!.buildKey);
    expect(second.sourceSha256).toBe(firstSyntheticBuild!.sourceSha256);
    expect(second.durationMs).toBeLessThan(100);
    expect(elapsedMs).toBeLessThan(100);
  });

  test(
    'buildSwiftWasmProjectAsync recompiles without blocking the event loop',
    async () => {
      expect(firstSyntheticBuild).not.toBeNull();

      const order: string[] = [];
      setTimeout(() => order.push('timer'), 0);
      const result = await buildSwiftWasmProjectAsync(syntheticDir, {
        sharedCacheDir,
        forceRebuild: true,
      });
      order.push('built');

      expect(order).toEqual(['timer', 'built']);
      expect(result.cacheHit).toBe(false);
      expect(result.buildKey).toBe(firstSyntheticBuild!.buildKey);
      expect(result.wasmPath).toBe(firstSyntheticBuild!.wasmPath);
      const wasmBytes = new Uint8Array(fs.readFileSync(result.wasmPath));
      expect(WebAssembly.validate(wasmBytes)).toBe(true);
      expect(fs.existsSync(path.join(sharedCacheDir, '.build.lock'))).toBe(false);
    },
    COMPILE_TIMEOUT_MS
  );

  test(
    'compiles unmodified external-apps/SwiftUI-Landmarks to valid .wasm and leaves repo git status clean',
    async () => {
      const result = buildSwiftWasmProject(LANDMARKS_DIR);

      expect(fs.existsSync(result.wasmPath)).toBe(true);
      expect(result.wasmBytesSize).toBeGreaterThan(1024);
      expect(result.appStructName).toBe('LandmarksApp');
      expect(result.rootViewName).toBe('ContentView');
      expect(result.resourceFiles['landmarkData.json']).toBeDefined();

      // Verify Wasm magic bytes and runtime SceneTree emission
      const wasmBytes = new Uint8Array(fs.readFileSync(result.wasmPath));
      expect(wasmBytes[0]).toBe(0x00);
      expect(wasmBytes[1]).toBe(0x61);
      expect(wasmBytes[2]).toBe(0x73);
      expect(wasmBytes[3]).toBe(0x6d);

      const handle = await instantiateSwiftWasmLandmarks({
        wasmBytes,
        files: {
          'landmarkData.json': fs.readFileSync(result.resourceFiles['landmarkData.json']!),
        },
      });
      const scene = handle.render();
      expect(scene.sdk).toBe('OpenPeachSDK');
      const texts = collectTexts(scene.root);
      expect(texts).toContain('Turtle Rock');

      // Verify external-apps/SwiftUI-Landmarks was NEVER modified
      const proc = Bun.spawnSync(['git', 'status', '--short'], {
        cwd: LANDMARKS_DIR,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(proc.exitCode).toBe(0);
      const gitStatus = new TextDecoder().decode(proc.stdout).trim();
      expect(gitStatus).toBe('');
    },
    COMPILE_TIMEOUT_MS
  );

  test(
    'returns structured SwiftWasmBuildError diagnostics on Swift syntax error without leaving a corrupted .wasm in cache',
    () => {
      const brokenDir = makeTempDir('openpeach-broken-swiftui-');
      fs.writeFileSync(
        path.join(brokenDir, 'BrokenApp.swift'),
        `import SwiftUI

@main
struct BrokenApp: App {
    var body: some Scene {
        WindowGroup {
            Text(undeclaredIdentifier + )
        }
    }
}
`
      );

      let caught: unknown = null;
      try {
        buildSwiftWasmProject(brokenDir);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(SwiftWasmBuildError);
      const buildErr = caught as SwiftWasmBuildError;
      tempCacheDirs.push(buildErr.cacheDir);

      expect(buildErr.exitCode).not.toBe(0);
      expect((buildErr.stderr + buildErr.stdout).length).toBeGreaterThan(0);
      expect(buildErr.diagnostics.length).toBeGreaterThan(0);
      expect(buildErr.diagnostics.some((d) => d.severity === 'error')).toBe(true);

      // Must NOT leave a corrupted app.wasm or cache-meta.json in cacheDir
      expect(fs.existsSync(path.join(buildErr.cacheDir, 'app.wasm'))).toBe(false);
      expect(fs.existsSync(path.join(buildErr.cacheDir, 'cache-meta.json'))).toBe(false);
    },
    COMPILE_TIMEOUT_MS
  );

  test('files the artifact under the sources it was built from when they change after planning', async () => {
    const projectDir = makeTempDir('openpeach-revision-swiftui-');
    const cacheRoot = makeTempDir('openpeach-revision-cache-');
    const appFile = path.join(projectDir, 'App.swift');
    const revision = (text: string) => `import SwiftUI

@main
struct RevisionApp: App {
    var body: some Scene { WindowGroup { Text("${text}") } }
}
`;
    const options = {
      workspaceRoot: WORKTREE_ROOT,
      cacheRoot,
      sharedCacheDir: path.join(cacheRoot, 'shared'),
      embeddedMode: 'off' as const,
    };

    // The second revision is already in the shared cache, so nothing has to compile.
    fs.writeFileSync(appFile, revision('second'));
    const { contentHash: secondHash } = computeProjectSwiftWasmContentHash(projectDir, options);
    fs.mkdirSync(options.sharedCacheDir, { recursive: true });
    const wasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    fs.writeFileSync(path.join(options.sharedCacheDir, `${secondHash}.wasm`), wasm);
    // So is the SDK.
    const { sdkHash } = computeOpenPeachSdkHash({ workspaceRoot: WORKTREE_ROOT });
    const sdkDir = path.join(options.sharedCacheDir, `sdk-${sdkHash.slice(0, 16)}`);
    fs.mkdirSync(path.join(sdkDir, '.build'), { recursive: true });
    fs.writeFileSync(path.join(sdkDir, 'sdk-meta.json'), JSON.stringify({ sdkHash }));

    fs.writeFileSync(appFile, revision('first'));
    const build = buildSwiftWasmProjectAsync(projectDir, options);
    // The build has planned the first revision and is waiting for the SDK and the build lock.
    fs.writeFileSync(appFile, revision('second'));

    const result = await build;
    expect(result.contentHash).toBe(secondHash);
    expect(result.cacheHit).toBe(true);
  }, COMPILE_TIMEOUT_MS);

  test(
    'names the project file and line of every compile error, also when staging rewrote the source',
    async () => {
      const projectDir = makeTempDir('openpeach-diagnostics-swiftui-');
      fs.mkdirSync(path.join(projectDir, 'Views'));
      fs.writeFileSync(
        path.join(projectDir, 'BrokenApp.swift'),
        `import SwiftUI

@main
struct BrokenApp: App {
    var body: some Scene {
        WindowGroup { FirstView() }
    }
}

let fromApp: Int = "one"
`
      );
      fs.writeFileSync(
        path.join(projectDir, 'Views/FirstView.swift'),
        `import SwiftUI

struct FirstView: View {
    var body: some View { Text("Hi") }
}

#Preview {
    FirstView()
}

let fromView: Int = "two"
`
      );

      const error = await buildSwiftWasmProjectAsync(projectDir, { embeddedMode: 'off' }).then(
        () => null,
        (err: unknown) => err
      );
      if (!(error instanceof SwiftWasmBuildError)) throw error;
      tempCacheDirs.push(error.cacheDir);
      const errors = error.diagnostics
        .filter((diagnostic) => diagnostic.severity === 'error')
        .map(({ file, line }) => `${file}:${line}`)
        .sort();
      expect(errors).toEqual(['BrokenApp.swift:10', 'Views/FirstView.swift:11']);
    },
    COMPILE_TIMEOUT_MS
  );

  test('computes deterministic OpenPeachSDK prebuilt hash and prepares framework Package.swift for UIKit apps', () => {
    const hash1 = computeOpenPeachSdkHash({ workspaceRoot: WORKTREE_ROOT });
    const hash2 = computeOpenPeachSdkHash({ workspaceRoot: WORKTREE_ROOT });
    expect(hash1.sdkHash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash1.sdkHash).toBe(hash2.sdkHash);
    expect(hash1.sdkPackageDir).toBe(path.join(WORKTREE_ROOT, 'swift/OpenPeachSDK'));
    expect(hash1.files.length).toBeGreaterThan(0);

    const uikitDir = makeTempDir('openpeach-uikit-prepare-');
    fs.writeFileSync(
      path.join(uikitDir, 'AppDelegate.swift'),
      `import UIKit

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
}
`
    );

    const prepared = prepareEphemeralSwiftWasmPackage(uikitDir, {
      workspaceRoot: WORKTREE_ROOT,
      env: {},
    });
    tempCacheDirs.push(prepared.cacheDir);

    expect(prepared.pipeline).toBe('framework');
    expect(prepared.packageSwiftContent).toContain('.package(path:');
    expect(prepared.packageSwiftContent).toContain('swift/OpenPeachSDK');
    const expectedUiKitClosure = [
      'OpenPeachCommit',
      'OpenPeachFoundation',
      'OpenPeachObservation',
      'CoreGraphics',
      'QuartzCore',
      'CoreText',
      'UIKit',
      'UniformTypeIdentifiers',
      'ImageIO',
    ];
    expect(prepared.linkedSdkProducts).toEqual(expectedUiKitClosure);
    for (const product of expectedUiKitClosure) {
      expect(prepared.packageSwiftContent).toContain(
        `.product(name: "${product}", package: "OpenPeachSDK")`
      );
    }
    for (const unused of ['MapKit', 'SwiftUI', 'Charts', 'WidgetKit', 'SwiftData', 'AVKit']) {
      expect(prepared.packageSwiftContent).not.toContain(
        `.product(name: "${unused}", package: "OpenPeachSDK")`
      );
    }
    expect(prepared.packageSwiftContent).toContain('"--gc-sections"');
    expect(prepared.packageSwiftContent).toContain('--export-if-defined=op_dispatch_touch');
    expect(prepared.packageSwiftContent).toContain('--export-if-defined=op_run_loop_tick');

    // @UIApplicationMain is rewritten to @main in the ephemeral copy while source stays untouched
    const copiedDelegate = fs.readFileSync(
      path.join(prepared.cacheDir, 'Sources/OpenPeachWasmApp/AppSources/AppDelegate.swift'),
      'utf8'
    );
    expect(copiedDelegate).toContain('@main');
    expect(copiedDelegate).not.toMatch(/^\s*@UIApplicationMain\b/m);
    expect(fs.readFileSync(path.join(uikitDir, 'AppDelegate.swift'), 'utf8')).toContain(
      '@UIApplicationMain'
    );

    // Content hash resolves deterministically on the unified framework pipeline
    const fwHash = computeProjectSwiftWasmContentHash(uikitDir, {
      workspaceRoot: WORKTREE_ROOT,
    });
    expect(fwHash.pipeline).toBe('framework');
    expect(fwHash.contentHash.length).toBeGreaterThan(0);
    expect(instantiateSwiftWasmApp).toBe(instantiateSwiftWasmLandmarks);
  });

  test(
    'preserves relative subdirectories and deterministically disambiguates colliding Swift basenames so SwiftPM compiles cleanly',
    async () => {
      const dupDir = makeTempDir('openpeach-dup-filenames-');
      fs.mkdirSync(path.join(dupDir, 'FeatureA'), { recursive: true });
      fs.mkdirSync(path.join(dupDir, 'FeatureB'), { recursive: true });
      fs.mkdirSync(path.join(dupDir, 'Views'), { recursive: true });

      fs.writeFileSync(
        path.join(dupDir, 'DupDemoApp.swift'),
        `import SwiftUI

@main
struct DupDemoApp: App {
    var body: some Scene {
        WindowGroup {
            HomeView()
        }
    }
}
`
      );
      fs.writeFileSync(
        path.join(dupDir, 'Views/HomeView.swift'),
        `import SwiftUI

struct HomeView: View {
    var body: some View {
        VStack {
            Text(FeatureAImages.title)
            Text(FeatureBImages.title)
        }
    }
}
`
      );
      fs.writeFileSync(
        path.join(dupDir, 'FeatureA/Images.swift'),
        `enum FeatureAImages {
    static let title = "From FeatureA Images"
}
`
      );
      fs.writeFileSync(
        path.join(dupDir, 'FeatureB/Images.swift'),
        `enum FeatureBImages {
    static let title = "From FeatureB Images"
}
`
      );

      // Verify deterministic disambiguation preserves subdirectories and keeps non-colliding paths untouched
      const staged = computeStagedSwiftRelativePaths(dupDir, [
        path.join(dupDir, 'Views/HomeView.swift'),
        path.join(dupDir, 'FeatureA/Images.swift'),
        path.join(dupDir, 'FeatureB/Images.swift'),
      ]);
      const byRel = new Map(staged.map((s) => [s.relPosix, s.stagedRelPosix]));
      expect(byRel.get('Views/HomeView.swift')).toBe('Views/HomeView.swift');
      expect(byRel.get('FeatureA/Images.swift')).toMatch(/^FeatureA\/Images__FeatureA_[a-f0-9]{8}\.swift$/);
      expect(byRel.get('FeatureB/Images.swift')).toMatch(/^FeatureB\/Images__FeatureB_[a-f0-9]{8}\.swift$/);
      expect(path.posix.basename(byRel.get('FeatureA/Images.swift')!)).not.toBe(
        path.posix.basename(byRel.get('FeatureB/Images.swift')!)
      );

      // End-to-end compile & render verifies swiftc no longer fails with `filename "Images.swift" used twice`
      const result = buildSwiftWasmProject(dupDir, { sharedCacheDir });
      tempCacheDirs.push(result.cacheDir);

      expect(fs.existsSync(result.wasmPath)).toBe(true);
      const wasmBytes = new Uint8Array(fs.readFileSync(result.wasmPath));
      const handle = await instantiateSwiftWasmLandmarks({ wasmBytes });
      const scene = handle.render();
      const texts = collectTexts(scene.root);
      expect(texts).toContain('From FeatureA Images');
      expect(texts).toContain('From FeatureB Images');
    },
    COMPILE_TIMEOUT_MS
  );

  test(
    'discovers nested local SwiftPM library targets (excluding plugins, macros, and tests) and compiles app importing them',
    async () => {
      const localPkgRoot = makeTempDir('openpeach-local-spm-');
      fs.mkdirSync(path.join(localPkgRoot, 'App'), { recursive: true });
      fs.mkdirSync(path.join(localPkgRoot, 'CoreKit/Sources'), { recursive: true });
      fs.mkdirSync(path.join(localPkgRoot, 'CoreKit/Tests/CoreKitTests'), { recursive: true });
      fs.mkdirSync(path.join(localPkgRoot, 'CoreKit/Plugins/GenPlugin'), { recursive: true });
      fs.mkdirSync(path.join(localPkgRoot, 'CoreKit/Sources/CoreMacros'), { recursive: true });
      fs.mkdirSync(path.join(localPkgRoot, 'CoreKit/Sources/CoreMacroSupport'), { recursive: true });
      fs.mkdirSync(path.join(localPkgRoot, 'FeatureKit'), { recursive: true });

      // Local package 1: CoreKit with library target + excluded test/plugin/macro/helper targets
      fs.writeFileSync(
        path.join(localPkgRoot, 'CoreKit/Package.swift'),
        `// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CoreKit",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "CoreKit", targets: ["CoreKit"]),
        .plugin(name: "GenPlugin", targets: ["GenPlugin"]),
    ],
    targets: [
        .target(
            name: "CoreKit",
            dependencies: [],
            path: "Sources",
            exclude: ["CoreMacros", "CoreMacroSupport"],
            plugins: [.plugin(name: "GenPlugin")]
        ),
        .target(
            name: "CoreMacroSupport",
            path: "Sources/CoreMacroSupport"
        ),
        .macro(
            name: "CoreMacros",
            dependencies: ["CoreMacroSupport"],
            path: "Sources/CoreMacros"
        ),
        .plugin(
            name: "GenPlugin",
            capability: .buildTool(),
            path: "Plugins/GenPlugin"
        ),
        .testTarget(
            name: "CoreKitTests",
            dependencies: ["CoreKit"],
            path: "Tests/CoreKitTests"
        ),
    ]
)
`
      );
      fs.writeFileSync(
        path.join(localPkgRoot, 'CoreKit/Sources/CoreGreeting.swift'),
        `public enum CoreGreeting {
    public static let message = "Hello from CoreKit"
}
`
      );
      fs.writeFileSync(
        path.join(localPkgRoot, 'CoreKit/Sources/CoreMacroSupport/MacroHelper.swift'),
        `import SwiftSyntax // must never be compiled in wasm32\n`
      );
      fs.writeFileSync(
        path.join(localPkgRoot, 'CoreKit/Sources/CoreMacros/MacroPlugin.swift'),
        `import SwiftCompilerPlugin // must never be compiled in wasm32\n`
      );
      fs.writeFileSync(
        path.join(localPkgRoot, 'CoreKit/Plugins/GenPlugin/Plugin.swift'),
        `import PackagePlugin // must never be compiled in wasm32\n`
      );
      fs.writeFileSync(
        path.join(localPkgRoot, 'CoreKit/Tests/CoreKitTests/CoreKitTests.swift'),
        `import XCTest\n`
      );

      // Local package 2: FeatureKit (path: ".", type: .dynamic) depending on CoreKit and SwiftUI
      fs.writeFileSync(
        path.join(localPkgRoot, 'FeatureKit/Package.swift'),
        `// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "FeatureKit",
    products: [
        .library(name: "FeatureKit", type: .dynamic, targets: ["FeatureKit"]),
    ],
    dependencies: [
        .package(path: "../CoreKit"),
    ],
    targets: [
        .target(
            name: "FeatureKit",
            dependencies: [
                .product(name: "CoreKit", package: "CoreKit"),
            ],
            path: "."
        ),
    ]
)
`
      );
      fs.writeFileSync(
        path.join(localPkgRoot, 'FeatureKit/FeatureBanner.swift'),
        `import SwiftUI
import CoreKit

public struct FeatureBanner: View {
    public init() {}

    public var body: some View {
        VStack {
            Text(CoreGreeting.message)
            Text("Rendered via FeatureKit")
        }
    }
}
`
      );

      // Main App importing both local packages
      fs.writeFileSync(
        path.join(localPkgRoot, 'App/LocalPkgApp.swift'),
        `import SwiftUI
import CoreKit
import FeatureKit

@main
struct LocalPkgApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        VStack {
            FeatureBanner()
            Text("App sees: \\(CoreGreeting.message)")
        }
    }
}
`
      );

      // Verify discovery excludes tests, plugins, macros, and macro-only helper targets
      const discovered = discoverLocalSwiftPackageTargets(localPkgRoot);
      expect(discovered.map((t) => t.name)).toEqual(['CoreKit', 'FeatureKit']);
      const featureTarget = discovered.find((t) => t.name === 'FeatureKit')!;
      expect(featureTarget.localDependencies).toEqual(['CoreKit']);

      const prepared = prepareEphemeralSwiftWasmPackage(localPkgRoot, {
        workspaceRoot: WORKTREE_ROOT,
      });
      tempCacheDirs.push(prepared.cacheDir);

      expect(prepared.localPackageTargets.map((t) => t.name)).toEqual(['CoreKit', 'FeatureKit']);
      expect(prepared.packageSwiftContent).toContain('name: "CoreKit"');
      expect(prepared.packageSwiftContent).toContain('name: "FeatureKit"');
      expect(prepared.packageSwiftContent).not.toContain('CoreKitTests');
      expect(prepared.packageSwiftContent).not.toContain('GenPlugin');
      expect(prepared.packageSwiftContent).not.toContain('CoreMacros');
      expect(prepared.packageSwiftContent).not.toContain('CoreMacroSupport');
      // Local package sources must be staged under Sources/<TargetName>, NOT duplicated in AppSources
      expect(
        fs.existsSync(path.join(prepared.cacheDir, 'Sources/CoreKit/CoreGreeting.swift'))
      ).toBe(true);
      expect(
        fs.existsSync(path.join(prepared.cacheDir, 'Sources/FeatureKit/FeatureBanner.swift'))
      ).toBe(true);
      expect(
        fs.existsSync(
          path.join(prepared.cacheDir, 'Sources/OpenPeachWasmApp/AppSources/CoreKit/Sources/CoreGreeting.swift')
        )
      ).toBe(false);

      // End-to-end compile & render verifies `import CoreKit` and `import FeatureKit` work in wasm32
      const result = buildSwiftWasmProject(localPkgRoot, { sharedCacheDir });
      tempCacheDirs.push(result.cacheDir);

      expect(fs.existsSync(result.wasmPath)).toBe(true);
      const wasmBytes = new Uint8Array(fs.readFileSync(result.wasmPath));
      const handle = await instantiateSwiftWasmLandmarks({ wasmBytes });
      const scene = handle.render();
      const texts = collectTexts(scene.root);
      expect(texts).toContain('Hello from CoreKit');
      expect(texts).toContain('Rendered via FeatureKit');
      expect(texts).toContain('App sees: Hello from CoreKit');
    },
    COMPILE_TIMEOUT_MS
  );

  test('prunes OpenPeachSDK imports via transitive closure and ignores comments/strings', () => {
    const imports = extractSwiftImports(`
      // import MapKit
      /* import Charts
         /* import WidgetKit */
      */
      import SwiftUI
      @_exported import os.log
      @preconcurrency import struct CoreGraphics.CGPoint
      let fake = "import AVKit"
      let multi = """
      import StoreKit
      """
    `);
    expect(imports).toEqual(['CoreGraphics', 'SwiftUI', 'os']);

    const minimalDir = makeTempDir('openpeach-import-prune-');
    const appFile = path.join(minimalDir, 'App.swift');
    fs.writeFileSync(
      appFile,
      `import SwiftUI\n// import MapKit\n@main struct MiniApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }\n`
    );
    const swiftUiOnly = resolveRequiredOpenPeachSdkProducts([appFile]);
    expect(swiftUiOnly).toEqual([
      'OpenPeachCommit',
      'OpenPeachFoundation',
      'OpenPeachObservation',
      'CoreGraphics',
      'QuartzCore',
      'CoreText',
      'UIKit',
      'SwiftUI',
      'UniformTypeIdentifiers',
      'Combine',
      'ImageIO',
    ]);
    expect(swiftUiOnly.length).toBeLessThan(OPENPEACH_SDK_PRODUCTS.length);

    // Adding `import MapKit` expands the closure to include MapKit + CoreLocation
    fs.writeFileSync(
      appFile,
      `import SwiftUI\nimport MapKit\n@main struct MiniApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }\n`
    );
    const withMapKit = resolveRequiredOpenPeachSdkProducts([appFile]);
    expect(withMapKit).toContain('MapKit');
    expect(withMapKit).toContain('CoreLocation');
    expect(withMapKit.length).toBe(swiftUiOnly.length + 2);
  });

  test('resolves provisioned wasm-opt and wasm-ld tools and enforces SwiftPM fallback for external SPM / macros', () => {
    const tools = resolveWasmTools();
    expect(tools.wasmOptPath).not.toBeNull();
    expect(tools.wasmLdPath).not.toBeNull();

    const extCheck = canUseDirectSdkLink({
      manifest: null,
      requiredSdkProducts: ['SwiftUI'],
      hasExternalDependencies: true,
      hasLocalPackageTargets: false,
      usesMacroPlugins: false,
    });
    expect(extCheck).toEqual({ eligible: false, reason: 'external-spm-packages' });

    const macroCheck = canUseDirectSdkLink({
      manifest: null,
      requiredSdkProducts: ['SwiftUI'],
      hasExternalDependencies: false,
      hasLocalPackageTargets: false,
      usesMacroPlugins: true,
    });
    expect(macroCheck).toEqual({ eligible: false, reason: 'macro-plugins' });
  });

  test(
    'Phase A shrink: direct sdk-link-manifest build meets <=22MB raw / <=7MB gzip, <1.0s warm edit, and invalidates cache on new import',
    () => {
      const sdkPrebuilt = buildOpenPeachSdkPrebuilt({ workspaceRoot: WORKTREE_ROOT });
      expect(sdkPrebuilt.linkManifestPath).toBeDefined();
      expect(fs.existsSync(sdkPrebuilt.linkManifestPath!)).toBe(true);
      const manifest = readSdkLinkManifest(sdkPrebuilt.cacheDir, sdkPrebuilt.sdkHash);
      expect(manifest).not.toBeNull();
      expect(manifest!.modules.SwiftUI).toBeDefined();

      const appDir = makeTempDir('openpeach-phaseA-minimal-');
      const appFile = path.join(appDir, 'PhaseAApp.swift');
      const runNonce = `${process.pid}-${Date.now()}`;
      fs.writeFileSync(
        appFile,
        `// test-run-${runNonce}
import SwiftUI

@main
struct PhaseAApp: App {
    var body: some Scene {
        WindowGroup {
            VStack {
                Text("Phase A Shrink")
            }
        }
    }
}
`
      );

      // 1. Cold build (direct manifest + wasm-opt -Oz)
      const cold = buildSwiftWasmProject(appDir, {
        workspaceRoot: WORKTREE_ROOT,
        pipeline: 'framework',
      });
      tempCacheDirs.push(cold.cacheDir);

      expect(cold.pipeline).toBe('framework');
      expect(cold.linkMode).toBe('direct-manifest');
      expect(cold.linkedSdkProducts?.length).toBe(11);
      expect(cold.wasmBytesSize).toBeLessThanOrEqual(22 * 1024 * 1024);
      const coldGzBytes = gzipSync(fs.readFileSync(cold.wasmPath)).byteLength;
      expect(coldGzBytes).toBeLessThanOrEqual(7 * 1024 * 1024);

      // 2. Two consecutive warm 1-line edit rebuilds (< 1.0 s) after the heavy wasm-opt cold build
      // so OS page cache / CPU scheduling settles without weakening the < 1000 ms requirement.
      const runWarmEdit = (label: string) => {
        fs.writeFileSync(
          appFile,
          `// test-run-${runNonce}
import SwiftUI

@main
struct PhaseAApp: App {
    var body: some Scene {
        WindowGroup {
            VStack {
                Text("${label}")
            }
        }
    }
}
`
        );
        const started = performance.now();
        const result = buildSwiftWasmProject(appDir, {
          workspaceRoot: WORKTREE_ROOT,
          pipeline: 'framework',
        });
        return { result, elapsedMs: performance.now() - started };
      };

      const warm1 = runWarmEdit('Phase A Shrink v2');
      const warm2 = runWarmEdit('Phase A Shrink v3');

      for (const { result } of [warm1, warm2]) {
        expect(result.cacheHit).toBe(false);
        expect(result.linkMode).toBe('direct-manifest');
        expect(result.contentHash).not.toBe(cold.contentHash);
        expect(result.wasmBytesSize).toBeLessThanOrEqual(22 * 1024 * 1024);
        expect(WebAssembly.validate(fs.readFileSync(result.wasmPath))).toBe(true);
      }
      expect(warm2.result.contentHash).not.toBe(warm1.result.contentHash);
      expect(Math.min(warm1.elapsedMs, warm2.elapsedMs)).toBeLessThan(1000);
      const warm = warm2.result;
      const warmGzBytes = gzipSync(fs.readFileSync(warm.wasmPath)).byteLength;
      expect(warmGzBytes).toBeLessThanOrEqual(7 * 1024 * 1024);

      // 3. Adding `import MapKit` invalidates cache and cleanly links MapKit + CoreLocation
      fs.writeFileSync(
        appFile,
        `// test-run-${runNonce}
import SwiftUI
import MapKit

@main
struct PhaseAApp: App {
    var body: some Scene {
        WindowGroup {
            VStack {
                Text("Phase A Shrink + MapKit")
            }
        }
    }
}
`
      );
      const withMap = buildSwiftWasmProject(appDir, {
        workspaceRoot: WORKTREE_ROOT,
        pipeline: 'framework',
        wasmOpt: 'off',
      });
      expect(withMap.cacheHit).toBe(false);
      expect(withMap.contentHash).not.toBe(warm.contentHash);
      expect(withMap.linkedSdkProducts).toContain('MapKit');
      expect(withMap.linkedSdkProducts).toContain('CoreLocation');
      expect(WebAssembly.validate(fs.readFileSync(withMap.wasmPath))).toBe(true);
    },
    COMPILE_TIMEOUT_MS
  );

  test(
    'Phase A shrink: 5-file multi-file warm 1-line edit rebuild completes in <1.0s via output-file-map',
    () => {
      const appDir = makeTempDir('openpeach-phaseA-multifile-');
      const runNonce = `${process.pid}-${Date.now()}`;

      fs.writeFileSync(
        path.join(appDir, 'LandmarkModel.swift'),
        `// test-run-${runNonce}
import Foundation
import CoreLocation

struct Landmark: Identifiable {
    let id: Int
    let name: String
    let park: String
    let coordinate: CLLocationCoordinate2D
}

let sampleLandmarks: [Landmark] = [
    Landmark(
        id: 1,
        name: "Turtle Rock",
        park: "Joshua Tree National Park",
        coordinate: CLLocationCoordinate2D(latitude: 34.011286, longitude: -116.166868)
    ),
    Landmark(
        id: 2,
        name: "Silver Salmon Creek",
        park: "Lake Clark National Park",
        coordinate: CLLocationCoordinate2D(latitude: 59.980167, longitude: -152.665167)
    ),
]
`
      );

      fs.writeFileSync(
        path.join(appDir, 'LandmarkRow.swift'),
        `import SwiftUI

struct LandmarkRow: View {
    let landmark: Landmark
    var body: some View {
        HStack {
            Text(landmark.name)
            Spacer()
            Text(landmark.park)
        }
    }
}
`
      );

      fs.writeFileSync(
        path.join(appDir, 'LandmarkMapView.swift'),
        `import SwiftUI
import MapKit

struct LandmarkMapView: View {
    let coordinate: CLLocationCoordinate2D
    var body: some View {
        VStack {
            Text("Map: \\(coordinate.latitude), \\(coordinate.longitude)")
        }
    }
}
`
      );

      const detailPath = path.join(appDir, 'LandmarkDetailView.swift');
      fs.writeFileSync(
        detailPath,
        `import SwiftUI

struct LandmarkDetailView: View {
    let landmark: Landmark
    var body: some View {
        VStack {
            LandmarkMapView(coordinate: landmark.coordinate)
            Text(landmark.name)
            Text("Detail v1")
        }
    }
}
`
      );

      fs.writeFileSync(
        path.join(appDir, 'LandmarksApp.swift'),
        `import SwiftUI

@main
struct LandmarksApp: App {
    var body: some Scene {
        WindowGroup {
            VStack {
                ForEach(sampleLandmarks) { item in
                    LandmarkRow(landmark: item)
                }
                LandmarkDetailView(landmark: sampleLandmarks[0])
            }
        }
    }
}
`
      );

      const cold = buildSwiftWasmProject(appDir, {
        workspaceRoot: WORKTREE_ROOT,
        pipeline: 'framework',
      });
      tempCacheDirs.push(cold.cacheDir);

      expect(cold.pipeline).toBe('framework');
      expect(cold.linkMode).toBe('direct-manifest');
      expect(cold.linkedSdkProducts).toContain('SwiftUI');
      expect(cold.linkedSdkProducts).toContain('MapKit');
      expect(cold.linkedSdkProducts).toContain('CoreLocation');
      expect(cold.wasmBytesSize).toBeLessThanOrEqual(22 * 1024 * 1024);
      const coldGzBytes = gzipSync(fs.readFileSync(cold.wasmPath)).byteLength;
      expect(coldGzBytes).toBeLessThanOrEqual(7 * 1024 * 1024);

      // Two consecutive 1-line edits in LandmarkDetailView.swift only after the heavy wasm-opt cold build
      const runMultiFileWarmEdit = (label: string) => {
        fs.writeFileSync(
          detailPath,
          `import SwiftUI

struct LandmarkDetailView: View {
    let landmark: Landmark
    var body: some View {
        VStack {
            LandmarkMapView(coordinate: landmark.coordinate)
            Text(landmark.name)
            Text("${label}")
        }
    }
}
`
        );
        const started = performance.now();
        const result = buildSwiftWasmProject(appDir, {
          workspaceRoot: WORKTREE_ROOT,
          pipeline: 'framework',
        });
        return { result, elapsedMs: performance.now() - started };
      };

      const warm1 = runMultiFileWarmEdit('Detail v2');
      const warm2 = runMultiFileWarmEdit('Detail v3');

      for (const { result } of [warm1, warm2]) {
        expect(result.cacheHit).toBe(false);
        expect(result.linkMode).toBe('direct-manifest');
        expect(result.contentHash).not.toBe(cold.contentHash);
        expect(result.wasmBytesSize).toBeLessThanOrEqual(22 * 1024 * 1024);
        expect(WebAssembly.validate(fs.readFileSync(result.wasmPath))).toBe(true);
      }
      expect(warm2.result.contentHash).not.toBe(warm1.result.contentHash);
      expect(Math.min(warm1.elapsedMs, warm2.elapsedMs)).toBeLessThan(1000);
      const warmGzBytes = gzipSync(fs.readFileSync(warm2.result.wasmPath)).byteLength;
      expect(warmGzBytes).toBeLessThanOrEqual(7 * 1024 * 1024);
    },
    COMPILE_TIMEOUT_MS
  );
});
