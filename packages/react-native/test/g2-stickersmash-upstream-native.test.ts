import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  DEFAULT_EVIDENCE_DIR,
  Image,
  NativeModules,
  SIMCTL_LOCK_PATH,
  bundleStickerSmashApp,
  compileAndLoadExpoHapticsModule,
  getNativeModuleRecord,
  resetNativeModules,
  runStickerSmashApp,
  type SceneNode,
} from '../src/index.ts';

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
const STICKERSMASH_ENTRY = path.join(
  EXPO_EXAMPLES_REPO,
  'stickersmash/src/app/(tabs)/index.tsx'
);
const UPSTREAM_HAPTICS_SWIFT = path.join(
  EXPO_UPSTREAM_REPO,
  'packages/expo-haptics/ios/HapticsModule.swift'
);
const EVIDENCE_DIR = path.join(REPO_ROOT, DEFAULT_EVIDENCE_DIR);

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

  test('bundles unmodified multi-component stickersmash app and resolves real PNG assets', async () => {
    const bundle = await bundleStickerSmashApp({ projectRoot: REPO_ROOT });

    expect(bundle.entryPath).toBe(STICKERSMASH_ENTRY);
    expect(fs.existsSync(bundle.bundlePath)).toBe(true);
    expect(bundle.bytes).toBeGreaterThan(1000);
    expect(bundle.resolvedComponents.length).toBeGreaterThanOrEqual(7);
    expect(
      bundle.resolvedAssets.some((p) => p.endsWith('assets/images/background-image.png'))
    ).toBe(true);

    const mod = await bundle.loadModule<{ default: () => SceneNode }>();
    expect(typeof mod.default).toBe('function');

    const tree = mod.default();
    expect(tree.type).toBe('View');
    expect(tree.style.backgroundColor).toBe('#25292e');

    const images = findNodes(tree, (n) => n.type === 'Image');
    expect(images.length).toBe(1);
    expect(images[0]?.imagePath?.endsWith('assets/images/background-image.png')).toBe(true);
    expect(fs.existsSync(images[0]!.imagePath!)).toBe(true);
    expect(images[0]?.style.width).toBe(320);
    expect(images[0]?.style.height).toBe(440);
    expect(images[0]?.style.borderRadius).toBe(18);

    const texts = findNodes(tree, (n) => n.type === 'Text').map((n) => n.text);
    expect(texts).toContain('Choose a photo');
    expect(texts).toContain('Use this photo');
  });

  test('renders unmodified stickersmash via Skia at 1206x2622 and achieves <1.0% RGBA diff vs iOS 27.2 Simulator', async () => {
    const result = await runStickerSmashApp({
      projectRoot: REPO_ROOT,
      evidenceDir: EVIDENCE_DIR,
    });

    expect(result.render.backend).toBe('Skia-CanvasKit-Wasm');
    expect(result.render.width).toBe(1206);
    expect(result.render.height).toBe(2622);
    expect(result.render.scale).toBe(3);
    expect(result.render.fontLoaded).toBe(true);

    expect(result.gradeReport.width).toBe(1206);
    expect(result.gradeReport.height).toBe(2622);
    expect(result.gradeReport.usedNative).toBe(true);
    expect(result.gradeReport.passed).toBe(true);
    expect(result.gradeReport.diffPercent).toBeLessThan(0.5);

    expect(fs.existsSync(result.openpeachPngPath)).toBe(true);
    expect(fs.existsSync(result.simulatorPngPath)).toBe(true);
    expect(fs.existsSync(result.diffPngPath)).toBe(true);
    expect(fs.existsSync(result.reportJsonPath)).toBe(true);

    // Ensure temporary simulator app dir & simctl lock are cleaned up
    expect(fs.existsSync('/tmp/openpeach-g2-stickersmash-sim')).toBe(false);
    expect(fs.existsSync(SIMCTL_LOCK_PATH)).toBe(false);
  }, 30_000);
});
