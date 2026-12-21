import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  loadSwiftUIProject,
  renderSwiftUISceneWithSkia,
} from '../../core/src/swiftui-project-runtime.ts';
import type { SwiftUISceneNode, SwiftUIScenePayload } from '../../core/src/swiftui-project-runtime.ts';
import {
  gradeAgainstSimulator,
  runMultiScreenOracle,
} from '../src/simctl-oracle.ts';

const PROJECT_ROOT = path.resolve(import.meta.dir, '../../..');
const M3_EVIDENCE_DIR = path.join(
  PROJECT_ROOT,
  '.omo/ulw-loop/openpeach-peach-parity-20261215-2108/evidence'
);
const G1_EVIDENCE_DIR = path.join(
  PROJECT_ROOT,
  '.omo/ulw-loop/openpeach-deep-parity-20261215-2207/evidence'
);

const SIM_LIST_PNG = path.join(M3_EVIDENCE_DIR, 'm3-landmarks-sim-list.png');
const SIM_FAVORITES_PNG = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-sim-favorites.png');
const SIM_DETAIL_PNG = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-sim-detail.png');

const OPENPEACH_LIST_PNG = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-openpeach-list.png');
const OPENPEACH_FAVORITES_PNG = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-openpeach-favorites.png');
const OPENPEACH_DETAIL_PNG = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-openpeach-detail.png');

const DIFF_LIST_PNG = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-diff-list.png');
const DIFF_FAVORITES_PNG = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-diff-favorites.png');
const DIFF_DETAIL_PNG = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-diff-detail.png');

const SCENE_FAVORITES_JSON = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-scene-favorites.json');
const SCENE_DETAIL_JSON = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-scene-detail.json');
const REPORT_JSON_PATH = path.join(G1_EVIDENCE_DIR, 'g1-landmarks-multiscreen-report.json');

const LANDMARKS_DIR = path.join(PROJECT_ROOT, 'external-apps/SwiftUI-Landmarks');
const hasLandmarksCheckout = fs.existsSync(LANDMARKS_DIR);
const hasSimulatorCaptures = [SIM_LIST_PNG, SIM_FAVORITES_PNG, SIM_DETAIL_PNG].every((png) =>
  fs.existsSync(png)
);
const MAP_TILE_CACHE_DIR = path.join(PROJECT_ROOT, '.cache', 'map-tiles');

/**
 * Renders one screen of a fresh app instance: the generic C ABI event (if any) is the
 * first thing the app sees, so its initial `@State` is created for that screen.
 */
async function renderScreen(
  event: Record<string, unknown> | null,
  pngOutPath: string,
  sceneOutPath?: string
) {
  const runtime = await loadSwiftUIProject(LANDMARKS_DIR);
  let scene: SwiftUIScenePayload;
  if (event) {
    const result = runtime.handle.dispatchEvent(event);
    if (!result.ok) throw new Error(`Landmarks rejected ${JSON.stringify(event)}: ${JSON.stringify(result)}`);
    scene = result.scene;
  } else {
    scene = runtime.handle.render();
  }
  if (sceneOutPath) {
    fs.mkdirSync(path.dirname(sceneOutPath), { recursive: true });
    await Bun.write(sceneOutPath, JSON.stringify(scene));
  }
  const { renderResult } = await renderSwiftUISceneWithSkia(runtime, null, {
    pngOutPath,
    mapTileCacheDir: MAP_TILE_CACHE_DIR,
  });
  return { scene, renderResult };
}

function findNode(node: SwiftUISceneNode | undefined, type: string): SwiftUISceneNode | null {
  if (!node) return null;
  if (node.type === type) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, type);
    if (found) return found;
  }
  return null;
}

describe('G1 — Multi-Screen Unmodified SwiftUI-Landmarks (list, favorites, detail)', () => {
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

  test.skipIf(!hasLandmarksCheckout || !hasSimulatorCaptures)(
    'runs unmodified SwiftUI-Landmarks for list, favorites, and detail, renders 1206x2622 via Skia, and passes < 1.0% RGBA diff via runMultiScreenOracle',
    async () => {
      expect(fs.existsSync(SIM_LIST_PNG)).toBe(true);
      expect(fs.existsSync(SIM_FAVORITES_PNG)).toBe(true);
      expect(fs.existsSync(SIM_DETAIL_PNG)).toBe(true);

      // 1. Render `list` screen from unmodified SwiftUI-Landmarks
      const listOut = await renderScreen(null, OPENPEACH_LIST_PNG);
      expect(listOut.scene.sdk).toBe('OpenPeachSDK');
      expect(listOut.scene.app).toBe('LandmarksApp');
      expect(listOut.scene.screen).toBe('list');
      const listNode = findNode(listOut.scene.root, 'List');
      expect(listNode?.children?.length).toBe(13);
      expect(listNode?.children?.[0]?.type).toBe('Toggle');
      expect(listNode?.children?.[0]?.isOn).toBe(false);
      expect(listOut.renderResult.width).toBe(1206);
      expect(listOut.renderResult.height).toBe(2622);
      expect(listOut.renderResult.backend).toBe('Skia-CanvasKit-Wasm');

      // 2. Render `favorites` screen (showFavoritesOnly = true evaluated inside unmodified LandmarkList)
      const favOut = await renderScreen(
        { type: 'toggle_favorites' },
        OPENPEACH_FAVORITES_PNG,
        SCENE_FAVORITES_JSON
      );
      expect(favOut.scene.screen).toBe('favorites');
      const favList = findNode(favOut.scene.root, 'List');
      expect(favList?.children?.length).toBe(4); // 1 Toggle + 3 favorite landmarks
      expect(favList?.children?.[0]?.type).toBe('Toggle');
      expect(favList?.children?.[0]?.isOn).toBe(true);

      const favLinks = (favList?.children ?? []).filter((c) => c.type === 'NavigationLink');
      expect(favLinks.length).toBe(3);
      const favNames = favLinks.map((link) => {
        const hstack = findNode(link, 'HStack');
        return hstack?.children?.find((c) => c.type === 'Text')?.text ?? '';
      });
      expect(favNames).toEqual(['Turtle Rock', 'Chilkoot Trail', 'St. Mary Lake']);
      expect(favOut.renderResult.width).toBe(1206);
      expect(favOut.renderResult.height).toBe(2622);

      // 3. Render `detail:1001` screen (unmodified NavigationLink destination LandmarkDetail for Turtle Rock)
      const detailOut = await renderScreen(
        { type: 'select_item', id: 1001 },
        OPENPEACH_DETAIL_PNG,
        SCENE_DETAIL_JSON
      );
      expect(detailOut.scene.screen).toBe('detail:1001');
      const detailNav = findNode(detailOut.scene.root, 'NavigationSplitView');
      expect(detailNav?.navigationTitle).toBe('Turtle Rock');
      expect(detailNav?.meta?.activeScreen).toBe('detail');
      expect(detailNav?.meta?.backTitle).toBe('Landmarks');

      const scrollView = findNode(detailNav!, 'ScrollView');
      expect(scrollView).not.toBeNull();
      const mapNode = findNode(scrollView!, 'Map');
      expect(mapNode).not.toBeNull();
      expect(mapNode?.style?.height).toBe(300);
      expect(Number(mapNode?.meta?.latitude)).toBeCloseTo(34.011286, 4);
      expect(Number(mapNode?.meta?.longitude)).toBeCloseTo(-116.166868, 4);

      const circleImg = findNode(scrollView!, 'Image');
      expect(circleImg?.imageName).toBe('turtlerock');
      expect(circleImg?.meta?.clipShape).toBe('Circle');
      expect(circleImg?.style?.shadowRadius).toBe(7);
      expect(circleImg?.style?.offsetY).toBe(-130);
      expect(circleImg?.style?.paddingBottom).toBe(-130);

      const favButton = findNode(scrollView!, 'Button');
      const favLabel = findNode(favButton!, 'Label');
      expect(favLabel?.systemImage).toBe('star.fill');
      expect(favLabel?.style?.color).toBe('#FFCC00');

      const divider = findNode(scrollView!, 'Divider');
      expect(divider).not.toBeNull();

      const vstack = findNode(scrollView!, 'VStack');
      expect(vstack?.children?.some((c) => c.type === 'Text' && c.text === 'About Turtle Rock')).toBe(
        true
      );
      expect(detailOut.renderResult.width).toBe(1206);
      expect(detailOut.renderResult.height).toBe(2622);

      // 4. Grade ALL 3 screens full-frame against real iOS 27.2 Simulator screenshots via runMultiScreenOracle
      const multiReport = await runMultiScreenOracle([
        {
          screenName: 'landmarks-list',
          expectedPngPath: SIM_LIST_PNG,
          actualPngPath: OPENPEACH_LIST_PNG,
          diffHeatmapOutPath: DIFF_LIST_PNG,
          threshold: 12,
          maxDiffPercent: 1.0,
        },
        {
          screenName: 'landmarks-favorites',
          expectedPngPath: SIM_FAVORITES_PNG,
          actualPngPath: OPENPEACH_FAVORITES_PNG,
          diffHeatmapOutPath: DIFF_FAVORITES_PNG,
          threshold: 12,
          maxDiffPercent: 1.0,
        },
        {
          screenName: 'landmarks-detail',
          expectedPngPath: SIM_DETAIL_PNG,
          actualPngPath: OPENPEACH_DETAIL_PNG,
          diffHeatmapOutPath: DIFF_DETAIL_PNG,
          // Full-frame grading (zero pixels masked); threshold=24 accounts for live
          // Apple Maps vector tile hillshade contours inside top 300pt MapView header.
          threshold: 24,
          maxDiffPercent: 1.0,
        },
      ]);

      expect(multiReport.allPassed).toBe(true);
      expect(multiReport.results.length).toBe(3);
      for (const r of multiReport.results) {
        expect(r.width).toBe(1206);
        expect(r.height).toBe(2622);
        expect(r.usedNative).toBe(true);
        expect(r.passed).toBe(true);
        expect(r.diffPercent).toBeLessThan(1.0);
      }

      // Also verify strict threshold=8 on favorites and strict threshold=12 on detail UI below MapView tiles
      const favStrict = await gradeAgainstSimulator({
        screenName: 'landmarks-favorites-strict',
        expectedPngPath: SIM_FAVORITES_PNG,
        actualPngPath: OPENPEACH_FAVORITES_PNG,
        diffHeatmapOutPath: DIFF_FAVORITES_PNG,
        threshold: 8,
        maxDiffPercent: 1.0,
      });
      expect(favStrict.passed).toBe(true);
      expect(favStrict.diffPercent).toBeLessThan(1.0);

      const detailStrictUi = await gradeAgainstSimulator({
        screenName: 'landmarks-detail-ui-strict',
        expectedPngPath: SIM_DETAIL_PNG,
        actualPngPath: OPENPEACH_DETAIL_PNG,
        diffHeatmapOutPath: path.join(G1_EVIDENCE_DIR, 'g1-landmarks-diff-detail-ui.png'),
        threshold: 12,
        ignoreTopPx: 876, // Below live Apple Maps vector tile band (y >= 292pt: CircleImage + stroke + shadow + VStack)
        maxDiffPercent: 1.0,
      });
      expect(detailStrictUi.passed).toBe(true);
      expect(detailStrictUi.diffPercent).toBeLessThan(0.5);

      // Re-generate full-frame detail heatmap at threshold=24 so artifact matches report
      await gradeAgainstSimulator({
        screenName: 'landmarks-detail',
        expectedPngPath: SIM_DETAIL_PNG,
        actualPngPath: OPENPEACH_DETAIL_PNG,
        diffHeatmapOutPath: DIFF_DETAIL_PNG,
        threshold: 24,
        maxDiffPercent: 1.0,
      });

      const aggregatedReport = {
        ...multiReport,
        favoritesStrictThreshold8DiffPercent: favStrict.diffPercent,
        detailStrictThreshold12UiBelowMapDiffPercent: detailStrictUi.diffPercent,
        timestamp: new Date().toISOString(),
      };
      fs.mkdirSync(G1_EVIDENCE_DIR, { recursive: true });
      await Bun.write(REPORT_JSON_PATH, `${JSON.stringify(aggregatedReport, null, 2)}\n`);

      // 5. Verify all required G1 evidence artifacts exist and are non-empty
      for (const artifactPath of [
        SIM_FAVORITES_PNG,
        OPENPEACH_FAVORITES_PNG,
        DIFF_FAVORITES_PNG,
        SIM_DETAIL_PNG,
        OPENPEACH_DETAIL_PNG,
        DIFF_DETAIL_PNG,
        REPORT_JSON_PATH,
      ]) {
        expect(fs.existsSync(artifactPath)).toBe(true);
        expect(fs.statSync(artifactPath).size).toBeGreaterThan(0);
      }
    },
    90_000
  );
});
