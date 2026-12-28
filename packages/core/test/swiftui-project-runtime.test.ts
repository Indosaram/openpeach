import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { getTextMeasurer, setTextMeasurer, type SceneNodeInput } from '../src/scene.ts';
import {
  getSwiftUIProjectScene,
  loadSwiftUIProject,
  renderSwiftUISceneWithSkia,
} from '../src/swiftui-project-runtime.ts';
import type { SwiftWasmAppHandle } from '../src/swiftwasm-runtime.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const WORKTREE_ROOT = path.resolve(import.meta.dir, '../../..');
const LANDMARKS_DIR = path.join(WORKTREE_ROOT, 'external-apps/SwiftUI-Landmarks');
const hasLandmarksCheckout = fs.existsSync(LANDMARKS_DIR);

function findSceneNodes(
  node: SceneNodeInput,
  predicate: (n: SceneNodeInput) => boolean,
  out: SceneNodeInput[] = []
): SceneNodeInput[] {
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) {
    findSceneNodes(child, predicate, out);
  }
  return out;
}

describe('swiftui-project-runtime shared text measurement', () => {
  test('renderSwiftUISceneWithSkia installs Skia text measurement before handle.runLoopTick() commits the scene', async () => {
    setTextMeasurer(null);
    let measuredHeightDuringTick = 0;
    let measurerPresentDuringTick = false;
    let sequence = 0;
    let committedScene: SceneNodeInput | null = null;

    const fakeHandle = {
      getCommitApplier: () => ({ sequence }),
      runLoopTick: () => {
        const measurer = getTextMeasurer();
        measurerPresentDuringTick = measurer !== null;
        if (measurer) {
          const metrics = measurer(
            'Headline',
            { fontSize: 34, fontWeight: 700, __dynamicTypeScaled: true },
            370
          );
          measuredHeightDuringTick = metrics?.height ?? 0;
        }
        sequence = 1;
        committedScene = {
          type: 'View',
          style: { width: 402, height: 874 },
          children: [
            {
              type: 'Text',
              text: 'Headline',
              style: {
                position: 'absolute',
                left: 16,
                top: 58,
                width: 370,
                height: measuredHeightDuringTick,
                fontSize: 34,
                fontWeight: 700,
              },
            },
          ],
        };
      },
      getCommitScene: () => committedScene,
    } as unknown as SwiftWasmAppHandle;

    try {
      const { sceneInput } = await renderSwiftUISceneWithSkia(
        { resolveImage: () => null, handle: fakeHandle },
        null,
        { mapTileCacheDir: '/tmp/openpeach-unused-map-cache' }
      );
      expect(measurerPresentDuringTick).toBe(true);
      expect(measuredHeightDuringTick).toBeGreaterThan(30);
      const titleNode = findSceneNodes(sceneInput, (n) => n.text === 'Headline')[0];
      expect(titleNode?.style?.height).toBeGreaterThan(30);
      expect(getTextMeasurer()).toBeNull();
    } finally {
      setTextMeasurer(null);
    }
  });

  test.skipIf(!hasLandmarksCheckout)(
    'loadSwiftUIProject provides Skia text metrics to op_text_measure during initial commit without leaking global measurer',
    async () => {
      setTextMeasurer(null);
      try {
        const runtime = await loadSwiftUIProject(LANDMARKS_DIR);
        expect(getTextMeasurer()).toBeNull();

        const scene = getSwiftUIProjectScene(runtime);
        const largeTitle = findSceneNodes(
          scene,
          (n) =>
            n.type === 'Text' &&
            n.text === 'Landmarks' &&
            n.style?.fontSize === 34 &&
            n.style?.hidden !== true
        )[0];
        expect(largeTitle).toBeDefined();
        expect(largeTitle?.style?.height).toBeGreaterThan(30);
      } finally {
        setTextMeasurer(null);
      }
    },
    SWIFTWASM_COLD_COMPILE_TIMEOUT_MS
  );
});
