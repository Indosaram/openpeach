import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeProjectSwiftWasmContentHash,
  SHARED_SWIFTWASM_CACHE_ENV,
} from '../../core/src/swiftwasm-builder.ts';
import {
  buildStaticPreview,
  loadOrBuildBrowserRuntimeBytes,
  type StaticExportManifest,
} from '../src/commands/build.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const WEB_PUBLIC_DIR = path.join(REPO_ROOT, 'packages/web/public');
const VALID_WASM_HEADER = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createRnFixture(dir: string, useExpo: boolean): void {
  fs.mkdirSync(dir, { recursive: true });
  const deps: Record<string, string> = {
    react: '^19.0.0',
    'react-native': '^0.79.0',
  };
  if (useExpo) {
    deps.expo = '^53.0.0';
  }
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: useExpo ? 'split-expo-demo' : 'split-rn-demo',
        version: '1.0.0',
        main: 'App.tsx',
        dependencies: deps,
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'App.tsx'),
    `import React from 'react';
import { View, Text } from 'react-native';

export default function App() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Text>Framework Split RN Test</Text>
    </View>
  );
}
`,
    'utf8'
  );
}

function createSwiftUIFixture(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SplitSwiftUIApp.swift'),
    `import SwiftUI

@main
struct SplitSwiftUIApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        VStack {
            Text("Framework Split SwiftUI Test")
        }
    }
}
`,
    'utf8'
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Framework-specific static bundle splitting', () => {
  test('RN and SwiftUI split browser runtimes are strictly leaner than the full combined runtime', async () => {
    const [fullBytes, rnBytes, swiftuiBytes] = await Promise.all([
      loadOrBuildBrowserRuntimeBytes(REPO_ROOT, WEB_PUBLIC_DIR, 'full'),
      loadOrBuildBrowserRuntimeBytes(REPO_ROOT, WEB_PUBLIC_DIR, 'rn'),
      loadOrBuildBrowserRuntimeBytes(REPO_ROOT, WEB_PUBLIC_DIR, 'swiftui'),
    ]);

    expect(fullBytes.byteLength).toBeGreaterThan(0);
    expect(rnBytes.byteLength).toBeLessThan(fullBytes.byteLength);
    expect(swiftuiBytes.byteLength).toBeLessThan(fullBytes.byteLength);

    const rnText = new TextDecoder().decode(rnBytes);
    const swiftuiText = new TextDecoder().decode(swiftuiBytes);

    // RN split bundle excludes SwiftWasm host implementation
    expect(rnText).toContain('SwiftWasm runtime excluded from RN static bundle');
    expect(rnText).not.toContain('op_swiftdata_exec');

    // SwiftUI split bundle excludes React / RN reconciler implementation
    expect(swiftuiText).toContain('React Native reconciler excluded from SwiftUI static bundle');
    expect(swiftuiText).not.toContain('createOpenPeachReconciler');
  });

  test('RN and Expo static builds emit lean RN runtime and record framework, bundleBytes, and browserRuntimeBytes in manifest.json', async () => {
    const fullBytes = await loadOrBuildBrowserRuntimeBytes(REPO_ROOT, WEB_PUBLIC_DIR, 'full');

    const rnProjectDir = makeTempDir('openpeach-split-rn-proj-');
    const rnOutDir = makeTempDir('openpeach-split-rn-out-');
    createRnFixture(rnProjectDir, false);

    const rnResult = await buildStaticPreview({
      projectDir: rnProjectDir,
      outDir: rnOutDir,
      workspaceRoot: REPO_ROOT,
    });

    const rnManifest = JSON.parse(
      fs.readFileSync(path.join(rnOutDir, 'manifest.json'), 'utf8')
    ) as StaticExportManifest;
    expect(rnResult.platform).toBe('rn');
    expect(rnManifest.framework).toBe('react-native');
    expect(rnManifest.browserRuntimeUrl).toMatch(/^assets\/browser-runtime\.[0-9a-f]{8}\.js$/);
    expect(rnManifest.browserRuntimeBytes).toBeLessThan(fullBytes.byteLength);

    const rnRuntimeFile = fs.statSync(path.join(rnOutDir, rnManifest.browserRuntimeUrl));
    const rnAppFile = fs.statSync(path.join(rnOutDir, rnManifest.appBundle!));
    expect(rnManifest.browserRuntimeBytes).toBe(rnRuntimeFile.size);
    expect(rnManifest.bundleBytes).toBe(rnRuntimeFile.size + rnAppFile.size);

    // Expo project should report framework: 'expo'
    const expoProjectDir = makeTempDir('openpeach-split-expo-proj-');
    const expoOutDir = makeTempDir('openpeach-split-expo-out-');
    createRnFixture(expoProjectDir, true);

    await buildStaticPreview({
      projectDir: expoProjectDir,
      outDir: expoOutDir,
      workspaceRoot: REPO_ROOT,
    });
    const expoManifest = JSON.parse(
      fs.readFileSync(path.join(expoOutDir, 'manifest.json'), 'utf8')
    ) as StaticExportManifest;
    expect(expoManifest.framework).toBe('expo');
    expect(expoManifest.browserRuntimeBytes).toBe(rnManifest.browserRuntimeBytes);
  });

  test('SwiftUI static build emits lean SwiftUI runtime and records framework, bundleBytes, and browserRuntimeBytes in manifest.json', async () => {
    const fullBytes = await loadOrBuildBrowserRuntimeBytes(REPO_ROOT, WEB_PUBLIC_DIR, 'full');
    const swiftProjectDir = makeTempDir('openpeach-split-swiftui-proj-');
    const swiftOutDir = makeTempDir('openpeach-split-swiftui-out-');
    const sharedCacheDir = makeTempDir('openpeach-split-swiftui-cache-');
    createSwiftUIFixture(swiftProjectDir);

    const savedEnv = process.env[SHARED_SWIFTWASM_CACHE_ENV];
    process.env[SHARED_SWIFTWASM_CACHE_ENV] = sharedCacheDir;

    try {
      // Seed shared SwiftWasm cache so static export runs fast and cross-platform without requiring SwiftWasm SDK
      const plan = computeProjectSwiftWasmContentHash(swiftProjectDir, {
        workspaceRoot: REPO_ROOT,
      });
      const seededWasm = new Uint8Array(512);
      seededWasm.set(VALID_WASM_HEADER, 0);
      fs.writeFileSync(plan.sharedCachePath, seededWasm);

      const swiftResult = await buildStaticPreview({
        projectDir: swiftProjectDir,
        outDir: swiftOutDir,
        workspaceRoot: REPO_ROOT,
      });

      const swiftManifest = JSON.parse(
        fs.readFileSync(path.join(swiftOutDir, 'manifest.json'), 'utf8')
      ) as StaticExportManifest;

      expect(swiftResult.platform).toBe('swiftui');
      expect(swiftManifest.framework).toBe('swiftui');
      expect(swiftManifest.browserRuntimeUrl).toMatch(/^assets\/browser-runtime\.[0-9a-f]{8}\.js$/);
      expect(swiftManifest.browserRuntimeBytes).toBeLessThan(fullBytes.byteLength);

      const swiftRuntimeFile = fs.statSync(path.join(swiftOutDir, swiftManifest.browserRuntimeUrl));
      const swiftWasmFile = fs.statSync(path.join(swiftOutDir, swiftManifest.wasmUrl!));
      expect(swiftManifest.browserRuntimeBytes).toBe(swiftRuntimeFile.size);
      expect(swiftManifest.bundleBytes).toBe(swiftRuntimeFile.size + swiftWasmFile.size);
      expect(swiftWasmFile.size).toBe(512);
    } finally {
      if (savedEnv === undefined) {
        delete process.env[SHARED_SWIFTWASM_CACHE_ENV];
      } else {
        process.env[SHARED_SWIFTWASM_CACHE_ENV] = savedEnv;
      }
    }
  });

  test('sharedAssetsDir/sharedAssetsUrl deduplicates RN runtime, canvaskit, and fonts outside per-app output', async () => {
    const rnProjectDir = makeTempDir('openpeach-shared-rn-proj-');
    const rnOutDir = makeTempDir('openpeach-shared-rn-out-');
    const sharedDir = makeTempDir('openpeach-shared-assets-');
    createRnFixture(rnProjectDir, false);

    await buildStaticPreview({
      projectDir: rnProjectDir,
      outDir: rnOutDir,
      workspaceRoot: REPO_ROOT,
      baseUrl: '/previews/rn-shared/',
      sharedAssetsDir: sharedDir,
      sharedAssetsUrl: '/_openpeach_shared/',
    });

    const manifest = JSON.parse(
      fs.readFileSync(path.join(rnOutDir, 'manifest.json'), 'utf8')
    ) as StaticExportManifest;
    const indexHtml = fs.readFileSync(path.join(rnOutDir, 'index.html'), 'utf8');

    expect(manifest.browserRuntimeUrl).toMatch(/^\/_openpeach_shared\/assets\/browser-runtime\.[0-9a-f]{8}\.js$/);
    expect(indexHtml).toContain('/_openpeach_shared/assets/browser-runtime.');

    const sharedRootFiles = fs.readdirSync(sharedDir);
    const sharedAssetFiles = fs.readdirSync(path.join(sharedDir, 'assets'));
    const sharedCanvasKitFiles = fs.readdirSync(path.join(sharedDir, 'canvaskit'));
    expect(sharedAssetFiles.some((f) => /^browser-runtime\.[0-9a-f]{8}\.js$/.test(f))).toBe(true);
    expect(sharedRootFiles.some((f) => /^compositor-worker\.[0-9a-f]{8}\.js$/.test(f))).toBe(true);
    expect(sharedCanvasKitFiles.some((f) => /^canvaskit\.[0-9a-f]{8}\.wasm$/.test(f))).toBe(true);
    expect(fs.existsSync(path.join(rnOutDir, 'canvaskit'))).toBe(false);

    const perAppAssets = fs.readdirSync(path.join(rnOutDir, 'assets'));
    expect(perAppAssets.some((f) => f.startsWith('browser-runtime.'))).toBe(false);
    expect(perAppAssets.some((f) => f.startsWith('canvaskit.'))).toBe(false);
    expect(perAppAssets.some((f) => /^app\.[0-9a-f]{8}\.js$/.test(f))).toBe(true);
  });

  test('Flutter JS-only export prunes skwasm/wimp/symbols and rewrites canvasKitBaseUrl when sharedAssetsDir is set', async () => {
    const flutterProjectDir = makeTempDir('openpeach-flutter-prune-proj-');
    const standaloneOutDir = makeTempDir('openpeach-flutter-standalone-out-');
    const sharedOutDir = makeTempDir('openpeach-flutter-shared-out-');
    const sharedDir = makeTempDir('openpeach-flutter-shared-assets-');

    const webDir = path.join(flutterProjectDir, 'build', 'web');
    const ckDir = path.join(webDir, 'canvaskit');
    fs.mkdirSync(ckDir, { recursive: true });
    fs.writeFileSync(
      path.join(flutterProjectDir, 'pubspec.yaml'),
      'name: flutter_prune_demo\ndependencies:\n  flutter:\n    sdk: flutter\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(webDir, 'index.html'),
      '<!doctype html><html><head><base href="/"></head><body><script src="flutter_bootstrap.js" async></script></body></html>',
      'utf8'
    );
    fs.writeFileSync(path.join(webDir, 'main.dart.js'), 'console.log("flutter");', 'utf8');
    fs.writeFileSync(path.join(webDir, 'main.dart.js.symbols'), 'unused-symbols', 'utf8');
    fs.writeFileSync(
      path.join(webDir, 'flutter_bootstrap.js'),
      '_flutter.loader.load({ onEntrypointLoaded: async function(e) {} });',
      'utf8'
    );
    fs.writeFileSync(path.join(ckDir, 'canvaskit.wasm'), VALID_WASM_HEADER);
    fs.writeFileSync(path.join(ckDir, 'canvaskit.js'), 'var ck=1;', 'utf8');
    fs.writeFileSync(path.join(ckDir, 'skwasm.wasm'), VALID_WASM_HEADER);
    fs.writeFileSync(path.join(ckDir, 'wimp.wasm'), VALID_WASM_HEADER);

    // 1. Standalone export prunes skwasm*, wimp*, and *.js.symbols while keeping canvaskit.wasm
    await buildStaticPreview({
      projectDir: flutterProjectDir,
      outDir: standaloneOutDir,
      workspaceRoot: REPO_ROOT,
    });
    expect(fs.existsSync(path.join(standaloneOutDir, 'app', 'canvaskit', 'canvaskit.wasm'))).toBe(true);
    expect(fs.existsSync(path.join(standaloneOutDir, 'app', 'canvaskit', 'skwasm.wasm'))).toBe(false);
    expect(fs.existsSync(path.join(standaloneOutDir, 'app', 'canvaskit', 'wimp.wasm'))).toBe(false);
    expect(fs.existsSync(path.join(standaloneOutDir, 'app', 'main.dart.js.symbols'))).toBe(false);

    // 2. Shared-assets export moves canvaskit into sharedDir/flutter-canvaskit/ and injects canvasKitBaseUrl
    await buildStaticPreview({
      projectDir: flutterProjectDir,
      outDir: sharedOutDir,
      workspaceRoot: REPO_ROOT,
      sharedAssetsDir: sharedDir,
      sharedAssetsUrl: '/_openpeach_shared/',
    });
    expect(fs.existsSync(path.join(sharedDir, 'flutter-canvaskit', 'canvaskit.wasm'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'flutter-canvaskit', 'skwasm.wasm'))).toBe(false);
    expect(fs.existsSync(path.join(sharedOutDir, 'app', 'canvaskit', 'canvaskit.wasm'))).toBe(false);
    const bootstrap = fs.readFileSync(
      path.join(sharedOutDir, 'app', 'flutter_bootstrap.js'),
      'utf8'
    );
    expect(bootstrap).toContain('canvasKitBaseUrl: "/_openpeach_shared/flutter-canvaskit/"');
  });
});
