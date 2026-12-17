import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildSwiftWasmProject,
  buildSwiftWasmProjectAsync,
  SwiftWasmBuildError,
  type SwiftWasmBuildResult,
} from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmLandmarks } from '../src/swiftwasm-runtime.ts';
import type { SwiftUISceneNode } from '../src/swiftui-engine.ts';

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
      expect(scene.sdk).toBe('OpenPeachSwiftUI');
      expect(scene.app).toBe('SyntheticDemoApp');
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
      expect(Array.from(wasmBytes.subarray(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);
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
      expect(scene.sdk).toBe('OpenPeachSwiftUI');
      expect(scene.app).toBe('LandmarksApp');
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
});
