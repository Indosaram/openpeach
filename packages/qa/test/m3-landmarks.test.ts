import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  loadSwiftUIProject,
  renderSwiftUISceneWithSkia,
} from '../../core/src/swiftui-project-runtime.ts';
import type { SwiftUISceneNode } from '../../core/src/swiftui-project-runtime.ts';
import { gradeAgainstSimulator } from '../src/simctl-oracle.ts';

const PROJECT_ROOT = path.resolve(import.meta.dir, '../../..');
const LANDMARKS_DIR = path.join(PROJECT_ROOT, 'external-apps/SwiftUI-Landmarks');
const EVIDENCE_DIR = path.join(
  PROJECT_ROOT,
  '.omo/ulw-loop/openpeach-peach-parity-20261215-2108/evidence'
);
const SIM_LIST_PNG = path.join(EVIDENCE_DIR, 'm3-landmarks-sim-list.png');
const SCENE_OUT_PATH = path.join(EVIDENCE_DIR, 'm3-landmarks-scene.json');
const OPENPEACH_LIST_PNG = path.join(EVIDENCE_DIR, 'm3-landmarks-openpeach-list.png');
const DIFF_HEATMAP_PNG = path.join(EVIDENCE_DIR, 'm3-landmarks-diff.png');
const REPORT_JSON_PATH = path.join(EVIDENCE_DIR, 'm3-landmarks-report.json');
const hasLandmarksCheckout = fs.existsSync(LANDMARKS_DIR);
const hasSimulatorListCapture = fs.existsSync(SIM_LIST_PNG);

function findNode(node: SwiftUISceneNode | undefined, type: string): SwiftUISceneNode | null {
  if (!node) return null;
  if (node.type === type) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, type);
    if (found) return found;
  }
  return null;
}

describe('M3 — Unmodified SwiftUI-Landmarks on OpenPeach Clean-Room SDK', () => {
  test.skipIf(!hasLandmarksCheckout)('external-apps/SwiftUI-Landmarks has 0 modified or untracked files', () => {
    const statusProc = Bun.spawnSync(
      ['git', '-C', 'external-apps/SwiftUI-Landmarks', 'status', '--short'],
      { cwd: PROJECT_ROOT, stdout: 'pipe', stderr: 'pipe' }
    );
    expect(statusProc.exitCode).toBe(0);
    expect(new TextDecoder().decode(statusProc.stdout).trim()).toBe('');

    const diffProc = Bun.spawnSync(
      ['git', '-C', 'external-apps/SwiftUI-Landmarks', 'diff'],
      { cwd: PROJECT_ROOT, stdout: 'pipe', stderr: 'pipe' }
    );
    expect(diffProc.exitCode).toBe(0);
    expect(new TextDecoder().decode(diffProc.stdout).trim()).toBe('');
  });

  test.skipIf(!hasLandmarksCheckout || !hasSimulatorListCapture)(
    'compiles unmodified SwiftUI-Landmarks, emits real SceneTree JSON, renders 1206x2622 via Skia, and passes < 1.0% pixel diff vs iOS 27.2 Simulator',
    async () => {
      expect(fs.existsSync(SIM_LIST_PNG)).toBe(true);

      const runtime = await loadSwiftUIProject(LANDMARKS_DIR);
      const scene = runtime.handle.render();
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      await Bun.write(SCENE_OUT_PATH, JSON.stringify(scene));
      const output = await renderSwiftUISceneWithSkia(runtime, null, {
        pngOutPath: OPENPEACH_LIST_PNG,
        mapTileCacheDir: path.join(PROJECT_ROOT, '.cache', 'map-tiles'),
      });

      // 1. Validate real SwiftUI SceneTree JSON emitted by compiled unmodified LandmarksApp
      expect(scene.sdk).toBe('OpenPeachSDK');
      expect(scene.app).toBe('LandmarksApp');

      const navSplit = findNode(scene.root, 'NavigationSplitView');
      expect(navSplit).not.toBeNull();
      expect(navSplit?.navigationTitle).toBe('Landmarks');

      const listNode = findNode(navSplit!, 'List');
      expect(listNode).not.toBeNull();
      const listChildren = listNode?.children ?? [];
      // 1 Toggle + 12 Landmarks from unmodified landmarkData.json
      expect(listChildren.length).toBe(13);
      expect(listChildren[0]?.type).toBe('Toggle');
      expect(listChildren[0]?.text).toBe('Favorites only');
      expect(listChildren[0]?.isOn).toBe(false);

      const navLinks = listChildren.filter((c) => c.type === 'NavigationLink');
      expect(navLinks.length).toBe(12);

      // Verify Turtle Rock (favorite) & Silver Salmon Creek (non-favorite)
      const turtleHStack = findNode(navLinks[0], 'HStack');
      expect(turtleHStack?.children?.some((c) => c.type === 'Image' && c.imageName === 'turtlerock')).toBe(true);
      expect(turtleHStack?.children?.some((c) => c.type === 'Text' && c.text === 'Turtle Rock')).toBe(true);
      expect(turtleHStack?.children?.some((c) => c.type === 'Image' && c.systemImage === 'star.fill')).toBe(true);

      const silverHStack = findNode(navLinks[1], 'HStack');
      expect(silverHStack?.children?.some((c) => c.type === 'Text' && c.text === 'Silver Salmon Creek')).toBe(true);
      expect(silverHStack?.children?.some((c) => c.type === 'Image' && c.systemImage === 'star.fill')).toBe(false);

      // 2. Validate Skia render dimensions & metadata
      expect(output.renderResult.width).toBe(1206);
      expect(output.renderResult.height).toBe(2622);
      expect(output.renderResult.scale).toBe(3);
      expect(output.renderResult.backend).toBe('Skia-CanvasKit-Wasm');
      expect(output.renderResult.fontLoaded).toBe(true);

      // 3. Grade against real iOS 27.2 Simulator screenshot at threshold=8 AND threshold=12
      const reportStrict = await gradeAgainstSimulator({
        screenName: 'landmarks-list',
        expectedPngPath: SIM_LIST_PNG,
        actualPngPath: OPENPEACH_LIST_PNG,
        diffHeatmapOutPath: DIFF_HEATMAP_PNG,
        threshold: 8,
        maxDiffPercent: 1.0,
      });
      expect(reportStrict.passed).toBe(true);
      expect(reportStrict.diffPercent).toBeLessThan(1.0);
      expect(reportStrict.usedNative).toBe(true);

      const report = await gradeAgainstSimulator({
        screenName: 'landmarks-list',
        expectedPngPath: SIM_LIST_PNG,
        actualPngPath: OPENPEACH_LIST_PNG,
        diffHeatmapOutPath: DIFF_HEATMAP_PNG,
        reportOutPath: REPORT_JSON_PATH,
        threshold: 12,
        maxDiffPercent: 1.0,
      });

      expect(report.width).toBe(1206);
      expect(report.height).toBe(2622);
      expect(report.usedNative).toBe(true);
      expect(report.passed).toBe(true);
      expect(report.diffPercent).toBeLessThan(1.0);

      // 4. Verify all required M3 evidence artifacts exist and are non-empty
      for (const artifactPath of [
        SCENE_OUT_PATH,
        OPENPEACH_LIST_PNG,
        DIFF_HEATMAP_PNG,
        REPORT_JSON_PATH,
      ]) {
        expect(fs.existsSync(artifactPath)).toBe(true);
        expect(fs.statSync(artifactPath).size).toBeGreaterThan(0);
      }
    },
    60_000
  );
});
