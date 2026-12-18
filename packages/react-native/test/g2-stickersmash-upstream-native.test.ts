import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { createElement, type ReactNode } from 'react';
import {
  Image,
  NativeModules,
  getNativeModuleRecord,
  resetNativeModules,
  type SceneNode,
} from '../src/index.ts';
import { compileAndLoadExpoHapticsModule } from '../src/expo-haptics-module.ts';
import { renderFabricRoot } from '../src/fabric-renderer.ts';
import { bundleResolvedReactNativeProject } from '../src/project-resolver.ts';
import { runReactNativeApp } from '../src/rn-runner.ts';
import { loadBenchmarkManifest, resolveBaselinePngPath } from '../../qa/src/manifest.ts';
import { gradeAgainstSimulator } from '../../qa/src/simctl-oracle.ts';

// Match iOS Simulator San Francisco font baselines when running on macOS (as the C4 benchmark does)
const forcedSystemFonts =
  process.platform === 'darwin' && process.env.OPENPEACH_USE_SYSTEM_FONTS === undefined;
if (forcedSystemFonts) {
  process.env.OPENPEACH_USE_SYSTEM_FONTS = '1';
}
// Later test files in the same `bun test` process must not inherit the forced font policy.
afterAll(() => {
  if (forcedSystemFonts) delete process.env.OPENPEACH_USE_SYSTEM_FONTS;
});

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EXPO_EXAMPLES_REPO = path.join(REPO_ROOT, 'external-apps/expo-examples');
const EXPO_UPSTREAM_REPO = path.join(REPO_ROOT, 'external-apps/expo-upstream');
const STICKERSMASH_DIR = path.join(EXPO_EXAMPLES_REPO, 'stickersmash');
const STICKERSMASH_ENTRY = path.join(STICKERSMASH_DIR, 'src/app/(tabs)/index.tsx');
const STICKERSMASH_LAYOUT = path.join(STICKERSMASH_DIR, 'src/app/_layout.tsx');
const manifest = loadBenchmarkManifest(path.join(REPO_ROOT, 'benchmarks/external-apps-manifest.json'));
const UPSTREAM_HAPTICS_SWIFT = path.join(
  EXPO_UPSTREAM_REPO,
  'packages/expo-haptics/ios/HapticsModule.swift'
);
const EVIDENCE_DIR = path.join(
  REPO_ROOT,
  '.omo/ulw-loop/openpeach-deep-parity-20261215-2207/evidence'
);

function findNodes(root: SceneNode, predicate: (node: SceneNode) => boolean): SceneNode[] {
  const out: SceneNode[] = [];
  if (predicate(root)) out.push(root);
  for (const child of root.children ?? []) {
    out.push(...findNodes(child, predicate));
  }
  return out;
}

describe('G2: Unmodified StickerSmash + Real Upstream expo/expo HapticsModule.swift + iOS 27.2 Oracle', () => {
  beforeEach(() => {
    resetNativeModules();
  });

  test('external-apps/expo-examples and external-apps/expo-upstream are 100% unmodified', () => {
    expect(fs.existsSync(STICKERSMASH_ENTRY)).toBe(true);
    expect(fs.existsSync(UPSTREAM_HAPTICS_SWIFT)).toBe(true);

    for (const repo of [EXPO_EXAMPLES_REPO, EXPO_UPSTREAM_REPO]) {
      const statusProc = Bun.spawnSync(['git', '-C', repo, 'status', '--short'], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(statusProc.exitCode).toBe(0);
      expect(new TextDecoder().decode(statusProc.stdout).trim()).toBe('');

      const diffProc = Bun.spawnSync(['git', '-C', repo, 'diff'], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(diffProc.exitCode).toBe(0);
      expect(new TextDecoder().decode(diffProc.stdout).trim()).toBe('');
    }
  });

  test('Image primitive emits OpenPeach Image SceneNode with imagePath and contentMode', () => {
    const img = Image({
      testID: 'hero-image',
      source: { uri: '/tmp/example.png' },
      contentFit: 'cover',
      style: { width: 320, height: 440, borderRadius: 18 },
    });

    expect(img.type).toBe('Image');
    expect(img.testID).toBe('hero-image');
    expect(img.imagePath).toBe('/tmp/example.png');
    expect(img.contentMode).toBe('cover');
    expect(img.style.width).toBe(320);
    expect(img.style.height).toBe(440);
    expect(img.style.borderRadius).toBe(18);
  });

  test('compiles unmodified upstream expo/expo HapticsModule.swift via swiftc and executes via bun:ffi', async () => {
    const compiled = compileAndLoadExpoHapticsModule({
      projectRoot: REPO_ROOT,
      forceRebuild: true,
    });

    expect(compiled.upstreamSourcePath).toBe(UPSTREAM_HAPTICS_SWIFT);
    expect(fs.existsSync(compiled.dylibPath)).toBe(true);
    expect(compiled.dylibPath.endsWith('libExpoHaptics.dylib')).toBe(true);
    expect(compiled.dylibBytes).toBeGreaterThan(4096);
    expect(compiled.moduleName).toBe('ExpoHaptics');

    const record = getNativeModuleRecord('ExpoHaptics');
    expect(record).toBeDefined();
    expect(record?.architecture).toBe('expo');
    expect(NativeModules.ExpoHaptics).toBe(compiled.module);

    // Invoke real compiled upstream HapticsModule @MainActor async functions
    compiled.module.resetEvents();
    expect(compiled.module.getEventCount()).toBe(0);

    await compiled.module.notificationAsync('success');
    await compiled.module.notificationAsync('warning');
    await compiled.module.impactAsync('heavy');
    await compiled.module.impactAsync('light');
    await compiled.module.selectionAsync();

    expect(compiled.module.getEventCount()).toBe(5);
    const events = compiled.module.getRecordedEvents();
    expect(events.map((e) => ({ kind: e.kind, style: e.style, prepared: e.prepared }))).toEqual([
      { kind: 'notification', style: 'success', prepared: true },
      { kind: 'notification', style: 'warning', prepared: true },
      { kind: 'impact', style: 'heavy', prepared: true },
      { kind: 'impact', style: 'light', prepared: true },
      { kind: 'selection', style: 'selection', prepared: true },
    ]);
  }, 30_000);

  test('bundles unmodified stickersmash through the generic project resolver and resolves real PNG assets', async () => {
    const bundle = await bundleResolvedReactNativeProject(STICKERSMASH_DIR);

    expect(bundle.project.projectKind).toBe('expo-router');
    expect(bundle.project.routerLayoutPath).toBe(STICKERSMASH_LAYOUT);
    expect(bundle.entryPath).toBe(STICKERSMASH_ENTRY);
    expect(fs.existsSync(bundle.bundlePath)).toBe(true);
    expect(bundle.bytes).toBeGreaterThan(1000);

    const background = bundle.project.assets.find(
      (a) => a.relativePath === 'assets/images/background-image.png'
    );
    expect(background).toBeDefined();
    expect(fs.existsSync(background!.absolutePath)).toBe(true);

    const mod = await bundle.loadModule<{ default: () => ReactNode }>();
    expect(typeof mod.default).toBe('function');

    const fabricRoot = renderFabricRoot(createElement(mod.default));
    const tree = fabricRoot.getSceneTree();
    fabricRoot.unmount();
    if (!tree) throw new Error('stickersmash index route rendered no scene tree');
    expect(tree.type).toBe('View');
    const bgViews = findNodes(
      tree,
      (n) =>
        n.type === 'View' &&
        (n.style?.backgroundColor === '#25292e' ||
          n.style?.backgroundColor === 'rgba(37, 41, 46, 1)'),
    );
    expect(bgViews.length).toBeGreaterThanOrEqual(1);

    const images = findNodes(tree, (n) => n.type === 'Image');
    expect(images.length).toBe(1);
    expect(`data:${background!.mimeType};base64,${images[0]?.imageBase64}`).toBe(background!.dataUri);
    expect(images[0]?.style.width).toBe(320);
    expect(images[0]?.style.height).toBe(440);
    expect(images[0]?.style.borderRadius).toBe(18);

    const texts = findNodes(tree, (n) => n.type === 'Text').map((n) => n.text);
    expect(texts).toContain('Choose a photo');
    expect(texts).toContain('Use this photo');
  });

  test('renders unmodified stickersmash through the generic runner at 1206x2622 and achieves <1.0% RGBA diff vs its iOS 27.2 Simulator oracle', async () => {
    const app = manifest.apps.find((a) => a.id === 'expo-stickersmash');
    expect(app).toBeDefined();
    const simulatorPngPath = resolveBaselinePngPath(REPO_ROOT, app!);
    const openpeachPngPath = path.join(EVIDENCE_DIR, 'g2-stickersmash-openpeach.png');

    const result = await runReactNativeApp({
      projectDir: STICKERSMASH_DIR,
      outputPngPath: openpeachPngPath,
      pipeline: 'framework',
    });
    result.root.unmount();

    expect(result.framework?.pipeline).toBe('framework');
    expect(result.framework?.wasmInitResult).toBe(1);
    expect(result.framework?.autolinking).toBeDefined();
    expect(result.render.backend).toBe('Skia-CanvasKit-Wasm');
    expect(result.render.width).toBe(1206);
    expect(result.render.height).toBe(2622);
    expect(result.render.scale).toBe(3);
    expect(result.render.fontLoaded).toBe(true);

    const gradeReport = await gradeAgainstSimulator({
      screenName: 'g2-stickersmash',
      expectedPngPath: simulatorPngPath,
      actualPngPath: openpeachPngPath,
      diffHeatmapOutPath: path.join(EVIDENCE_DIR, 'g2-stickersmash-diff.png'),
      reportOutPath: path.join(EVIDENCE_DIR, 'g2-stickersmash-report.json'),
      threshold: 16,
      maxDiffPercent: 1.0,
    });
    expect(gradeReport.width).toBe(1206);
    expect(gradeReport.height).toBe(2622);
    expect(gradeReport.usedNative).toBe(true);
    expect(gradeReport.passed).toBe(true);
    expect(gradeReport.diffPercent).toBeLessThan(0.5);
  }, 30_000);
});
