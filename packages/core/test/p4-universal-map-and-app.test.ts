import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import {
  computeWebMercatorZoom,
  latLonToTileXY,
  renderTileMapWithSkia,
} from '../src/map-renderer.ts';
import { runReactNativeApp } from '../../react-native/src/rn-runner.ts';
import { flushFabricSync as flushSync, renderFabricRoot as renderRoot } from '../../react-native/src/fabric-renderer.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(
  REPO_ROOT,
  '.omo/ulw-loop/openpeach-universal-20261215-2307/evidence'
);
const NEW_EXTERNAL_APP_REPO = path.join(REPO_ROOT, 'external-apps/expo-typescript-starter');
const NEW_EXTERNAL_APP_ENTRY = path.join(NEW_EXTERNAL_APP_REPO, 'App.tsx');

describe('P4: Universal Tile-Based MapView & New Unmodified External App Generalization', () => {
  it('renders arbitrary (lat, lon, span) coordinates via Web Mercator tiles with persistent local disk cache', async () => {
    const cacheDir = path.join(REPO_ROOT, '.cache', 'map-tiles-test');
    fs.rmSync(cacheDir, { recursive: true, force: true });

    const regions = [
      {
        name: 'joshua-tree',
        region: { latitude: 34.011286, longitude: -116.166868, latitudeDelta: 0.2, longitudeDelta: 0.2 },
        style: 'apple-light' as const,
      },
      {
        name: 'seoul',
        region: { latitude: 37.5665, longitude: 126.978, latitudeDelta: 0.12, longitudeDelta: 0.12 },
        style: 'standard' as const,
      },
      {
        name: 'tokyo',
        region: { latitude: 35.6762, longitude: 139.6503, latitudeDelta: 0.15, longitudeDelta: 0.15 },
        style: 'standard' as const,
      },
    ];

    const hashes = new Set<string>();
    for (const item of regions) {
      const z = computeWebMercatorZoom(item.region, 402, 300);
      const xy = latLonToTileXY(item.region.latitude, item.region.longitude, z);
      expect(z).toBeGreaterThanOrEqual(8);
      expect(z).toBeLessThanOrEqual(15);
      expect(Number.isFinite(xy.x)).toBe(true);
      expect(Number.isFinite(xy.y)).toBe(true);

      const res = await renderTileMapWithSkia({
        width: 402,
        height: 300,
        scale: 2,
        region: item.region,
        style: item.style,
        cacheDir,
        offlineOnly: true,
      });

      expect(res.png.byteLength).toBeGreaterThan(2000);
      expect(res.tileCount).toBeGreaterThanOrEqual(4);
      const outPath = path.join(EVIDENCE_DIR, `p4-map-${item.name}.png`);
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      fs.writeFileSync(outPath, res.png);

      const digest = new Bun.CryptoHasher('sha256').update(res.png).digest('hex');
      hashes.add(digest);
    }

    // All 3 coordinates produce distinct rendered maps
    expect(hashes.size).toBe(3);

    // Second render of Seoul must hit local disk cache 100%
    const cachedSeoul = await renderTileMapWithSkia({
      width: 402,
      height: 300,
      scale: 2,
      region: regions[1].region,
      style: 'standard',
      cacheDir,
      offlineOnly: true,
    });
    expect(cachedSeoul.cacheHits).toBe(cachedSeoul.tileCount);
    expect(cachedSeoul.synthesizedTiles).toBe(0);

    // Clean up test cache dir
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }, 15000);

  it('executes newly cloned unmodified expo-typescript-starter with zero app-specific runner code and <1.0% RGBA diff vs iOS 27.2 Simulator', async () => {
    expect(fs.existsSync(NEW_EXTERNAL_APP_ENTRY)).toBe(true);

    // 1. Verify external repo is 100% unmodified (git status --short = 0 lines)
    const gitStatus = Bun.spawnSync(
      ['git', '-C', NEW_EXTERNAL_APP_REPO, 'status', '--short'],
      { stdout: 'pipe', stderr: 'pipe' }
    );
    expect(gitStatus.exitCode).toBe(0);
    expect(new TextDecoder().decode(gitStatus.stdout).trim()).toBe('');

    const simBaseline = path.join(EVIDENCE_DIR, 'p4-expo-ts-sim.png');
    const openpeachOut = path.join(EVIDENCE_DIR, 'p4-expo-ts-openpeach.png');
    const diffOut = path.join(EVIDENCE_DIR, 'p4-expo-ts-diff.png');
    const reportOut = path.join(EVIDENCE_DIR, 'p4-expo-ts-report.json');

    expect(fs.existsSync(simBaseline)).toBe(true);

    // 2. Run through generic runReactNativeApp (zero app-specific runner code!)
    const result = await runReactNativeApp({
      entryPath: NEW_EXTERNAL_APP_ENTRY,
      outputPngPath: openpeachOut,
      simulatorBaselinePngPath: simBaseline,
      diffHeatmapOutPath: diffOut,
      reportOutPath: reportOut,
      threshold: 8,
      maxDiffPercent: 1.0,
    });

    try {
      expect(result.render.width).toBe(1206);
      expect(result.render.height).toBe(2622);
      expect(result.render.scale).toBe(3);
      expect(result.gradeReport).toBeDefined();
      expect(result.gradeReport!.passed).toBe(true);
      expect(result.gradeReport!.diffPercent).toBeLessThan(1.0);
      console.log(
        `P4 expo-typescript-starter RGBA diff vs iOS 27.2 Simulator: ${result.gradeReport!.diffPercent.toFixed(4)}%`
      );
    } finally {
      result.nativeModule.close();
    }
  }, 15000);

  it('executes unmodified multi-component external-apps/react-native-calculator with 3x3 flexWrap grid, TextInput, and real useState round-trip', async () => {
    const calcRepo = path.join(REPO_ROOT, 'external-apps/react-native-calculator');
    const calcEntry = path.join(calcRepo, 'App.js');
    expect(fs.existsSync(calcEntry)).toBe(true);

    // 1. Verify external repo is 100% unmodified
    const gitStatus = Bun.spawnSync(['git', '-C', calcRepo, 'status', '--short'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(gitStatus.exitCode).toBe(0);
    expect(new TextDecoder().decode(gitStatus.stdout).trim()).toBe('');

    // 2. Render unmodified multi-component App.js via generic runReactNativeApp
    const openpeachOut = path.join(EVIDENCE_DIR, 'p4-rn-calc-openpeach.png');
    const result = await runReactNativeApp({
      entryPath: calcEntry,
      outputPngPath: openpeachOut,
    });

    try {
      expect(result.render.width).toBe(1206);
      expect(result.render.height).toBe(2622);
      expect(result.render.scale).toBe(3);

      // Verify 3x3 flexWrap button grid geometry (3 columns x 3 rows)
      const buttons: any[] = [];
      const walk = (n: any) => {
        if (n.type === 'Button' || typeof n.onPress === 'function') buttons.push(n);
        for (const c of n.children ?? []) walk(c);
      };
      walk(result.layoutTree);
      expect(buttons.length).toBe(9);
      const uniqueRows = new Set(buttons.map((b) => Math.round(b.modelRect.y)));
      const uniqueCols = new Set(buttons.map((b) => Math.round(b.modelRect.x)));
      expect(uniqueRows.size).toBe(3);
      expect(uniqueCols.size).toBe(3);

      // 3. Verify real React useState interactivity via react + react-reconciler on the unmodified bundled App:
      // Enter "1000" into TextInput -> press DOLLAR button -> re-render -> Result === "14.00"
      const mod = await result.bundle.loadModule<{ default: React.ComponentType }>();
      const root = renderRoot(React.createElement(mod.default));
      try {
        const findNode = (n: any, pred: (x: any) => boolean): any => {
          if (!n) return null;
          if (Array.isArray(n)) {
            for (const item of n) {
              const hit = findNode(item, pred);
              if (hit) return hit;
            }
            return null;
          }
          if (pred(n)) return n;
          for (const c of n.children ?? []) {
            const hit = findNode(c, pred);
            if (hit) return hit;
          }
          return null;
        };
        const tree1 = root.getSceneTree();
        const inputNode = findNode(tree1, (x) => x.type === 'TextInput');
        expect(inputNode).not.toBeNull();
        flushSync(() => {
          inputNode.onChangeText('1000');
        });

        const tree2 = root.getSceneTree();
        const dollarBtn = findNode(
          tree2,
          (x) => typeof x.onPress === 'function' && x.children?.[0]?.text === 'DOLLAR'
        );
        expect(dollarBtn).not.toBeNull();
        flushSync(() => {
          dollarBtn.onPress();
        });

        const tree3 = root.getSceneTree();
        const resultText = findNode(tree3, (x) => x.type === 'Text' && x.text === '14.00');
        expect(resultText).not.toBeNull();
        expect(resultText.text).toBe('14.00');
      } finally {
        root.unmount();
      }
    } finally {
      result.nativeModule.close();
    }
  });
});
