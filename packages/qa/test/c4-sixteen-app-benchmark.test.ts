import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findUpstreamReactNativeDir } from '../../core/src/native-package-builder.ts';
import {
  buildSwiftWasmProject,
  computeLayout,
  createXcassetsImageResolver,
  installSkiaTextMeasurer,
  instantiateSwiftWasmLandmarks,
  renderSceneWithSkia,
} from '../../core/src/index.ts';
import {
  renderReactNativeScene,
  runReactNativeApp,
} from '../../react-native/src/rn-runner.ts';
import { resetStorageBridges } from '../../react-native/src/runtime/storage.ts';
import {
  createManualFrameDriver,
  getAnimationFrameDriver,
  setAnimationFrameDriver,
  type ManualFrameDriver,
} from '../../react-native/src/index.ts';
import {
  installDepsWithoutDirtyTree,
  overlayMatchesSource,
} from '../../../benchmarks/setup-external-apps.ts';
import {
  DirtyExternalAppError,
  assertExternalAppGitClean,
  auditExternalAppGitClean,
  loadBenchmarkManifest,
  resolveBaselinePngPath,
  resolveExternalAppsRoot,
  type ManifestAppV2,
} from '../src/manifest.ts';
import { NetworkReplayTape } from '../src/network-replay.ts';
import { gradeAgainstSimulator } from '../src/simctl-oracle.ts';

// Match iOS Simulator San Francisco font baselines when running on macOS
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
const EXTERNAL_APPS_ROOT = resolveExternalAppsRoot(REPO_ROOT);
const MANIFEST_PATH = path.join(REPO_ROOT, 'benchmarks/external-apps-manifest.json');
const OVERLAY_ROOT = path.join(REPO_ROOT, '.cache/openpeach-ext-deps');

function resolveExtDepsReactNativeDir(overlayRoot: string): string | null {
  const preferred = path.join(overlayRoot, 'expo-blank', 'node_modules', 'react-native');
  if (fs.existsSync(path.join(preferred, 'ReactCommon/yoga/yoga/Yoga.h'))) {
    return preferred;
  }
  if (!fs.existsSync(overlayRoot)) return null;
  for (const ent of fs.readdirSync(overlayRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const candidate = path.join(overlayRoot, ent.name, 'node_modules', 'react-native');
    if (fs.existsSync(path.join(candidate, 'ReactCommon/yoga/yoga/Yoga.h'))) {
      return candidate;
    }
  }
  return null;
}

const forcedReactNativeDir =
  process.env.OPENPEACH_REACT_NATIVE_DIR === undefined && findUpstreamReactNativeDir(REPO_ROOT) === null
    ? resolveExtDepsReactNativeDir(OVERLAY_ROOT)
    : null;
if (forcedReactNativeDir) {
  process.env.OPENPEACH_REACT_NATIVE_DIR = forcedReactNativeDir;
}
afterAll(() => {
  if (forcedReactNativeDir) delete process.env.OPENPEACH_REACT_NATIVE_DIR;
});

const hasLocalExternalApps = fs.existsSync(path.join(REPO_ROOT, 'external-apps'));
const hasUpstreamReactNativeSources = findUpstreamReactNativeDir(REPO_ROOT) !== null;
const requireExternalApps =
  process.env.CI === 'true' || process.env.OPENPEACH_REQUIRE_EXTERNAL_APPS === '1';

const skipExternalApps = !requireExternalApps && !hasLocalExternalApps;
const skipRnExpo = !requireExternalApps && (!hasLocalExternalApps || !hasUpstreamReactNativeSources);

if (skipExternalApps || skipRnExpo) {
  const missing: string[] = [];
  if (!hasLocalExternalApps) missing.push('external-apps/ (run: bun run benchmarks/setup-external-apps.ts)');
  if (!hasUpstreamReactNativeSources) {
    missing.push(
      'upstream react-native Yoga sources (run: bun run benchmarks/setup-external-apps.ts --install-deps --app=expo-blank,rn-query-boilerplate)'
    );
  }
  console.warn(
    `[c4-sixteen-app-benchmark] SKIPPING local parity tests because prerequisite(s) are missing: ${missing.join('; ')}. ` +
      'Set CI=true or OPENPEACH_REQUIRE_EXTERNAL_APPS=1 to fail instead of skipping.'
  );
}

function assertExternalAppsPrereq(options: { requireRnSources?: boolean } = {}): void {
  if (!hasLocalExternalApps) {
    throw new Error(
      `Missing required prerequisite: ${path.join(REPO_ROOT, 'external-apps')} does not exist. ` +
        'Provision pinned apps with: bun run benchmarks/setup-external-apps.ts --install-deps --app=expo-blank,rn-query-boilerplate'
    );
  }
  if (options.requireRnSources && !hasUpstreamReactNativeSources) {
    throw new Error(
      'Missing required prerequisite: upstream react-native Yoga sources (ReactCommon/yoga/yoga/Yoga.h) not found. ' +
        'Provision with: bun run benchmarks/setup-external-apps.ts --install-deps --app=expo-blank,rn-query-boilerplate'
    );
  }
}
const BENCH_RENDERS_DIR = path.join(
  EXTERNAL_APPS_ROOT,
  '.omo/evidence/openpeach-1-0-ecosystem/bench-renders'
);
const ROLLUP_JSON_PATH = path.join(
  EXTERNAL_APPS_ROOT,
  '.omo/evidence/openpeach-1-0-ecosystem/c4-16-app-benchmark.json'
);

interface BenchmarkAppRollupEntry {
  id: string;
  name: string;
  platform: string;
  framework: string;
  tier: string;
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  diffPercent: number;
  renderTimeMs: number;
  passed: boolean;
  baselinePng: string;
  openpeachPng: string;
  diffPng: string;
}

const rollupRecords = new Map<string, BenchmarkAppRollupEntry>();

function findXcassetsDir(appDir: string): string {
  const stack = [appDir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === '.build' || ent.name === 'node_modules') continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (ent.name.endsWith('.xcassets')) return full;
        stack.push(full);
      }
    }
  }
  return appDir;
}

function dumpSceneText(node: any, out: string[] = []): string[] {
  if (!node) return out;
  if (typeof node.text === 'string' && node.text.length > 0) {
    out.push(node.text);
  }
  for (const child of node.children ?? []) {
    dumpSceneText(child, out);
  }
  return out;
}

function findSceneNode(node: any, predicate: (n: any) => boolean): any {
  if (!node) return null;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const found = findSceneNode(child, predicate);
    if (found) return found;
  }
  return null;
}

function countVectorDrawNodes(node: any): number {
  if (!node) return 0;
  let count = node.props?.vectorDrawList ? 1 : 0;
  for (const child of node.children ?? []) {
    count += countVectorDrawNodes(child);
  }
  return count;
}

async function renderSceneTreeAtViewport(
  sceneTree: any,
  logicalWidth: number,
  logicalHeight: number,
  scale: number,
  outputPngPath: string
) {
  const { render } = await renderReactNativeScene(sceneTree, {
    width: logicalWidth,
    height: logicalHeight,
    scale,
  });
  fs.mkdirSync(path.dirname(outputPngPath), { recursive: true });
  await Bun.write(outputPngPath, render.png);
  return render;
}

async function withFrozenDate<T>(isoTimestamp: string, fn: () => Promise<T>): Promise<T> {
  const RealDate = globalThis.Date;
  const fixedMs = new RealDate(isoTimestamp).getTime();
  class FrozenDate extends RealDate {
    constructor(...args: any[]) {
      if (args.length === 0) {
        super(fixedMs);
      } else {
        super(...(args as [any]));
      }
    }
    static override now(): number {
      return fixedMs;
    }
  }
  (globalThis as any).Date = FrozenDate;
  try {
    return await fn();
  } finally {
    (globalThis as any).Date = RealDate;
  }
}

function ensureOverlayIfNeeded(app: ManifestAppV2, absAppDir: string): string[] {
  if (app.id !== 'rn-query-boilerplate') return [];
  const overlayDir = path.join(OVERLAY_ROOT, app.id);
  if (!overlayMatchesSource(absAppDir, overlayDir)) {
    installDepsWithoutDirtyTree(app, absAppDir, OVERLAY_ROOT);
  }
  return [overlayDir];
}

describe('C4 — 16-App Unmodified External Benchmark Matrix (RN/Expo Core + Complex)', () => {
  const manifest = loadBenchmarkManifest(MANIFEST_PATH);
  const rnExpoApps = manifest.apps.filter(
    (a) => a.platform === 'rn' || a.platform === 'expo'
  );
  const complexRnExpoApps = rnExpoApps.filter((a) => a.tier === 'complex');

  test('rn/expo manifest v2 lists 5 core + 3 complex unmodified RN/Expo apps with committed baselines and replay fixtures', () => {
    expect(manifest.schemaVersion).toBe(2);
    expect(rnExpoApps.length).toBe(8);
    expect(complexRnExpoApps.length).toBe(3);

    const complexIds = complexRnExpoApps.map((a) => a.id).sort();
    expect(complexIds).toEqual([
      'expo-stepcounter',
      'expo-tab-router',
      'rn-query-boilerplate',
    ]);

    for (const app of rnExpoApps) {
      expect(app.baselineDir.startsWith('benchmarks/baselines/')).toBe(true);
      const initialBaseline = resolveBaselinePngPath(REPO_ROOT, app);
      expect(fs.existsSync(initialBaseline)).toBe(true);
      expect(fs.statSync(initialBaseline).size).toBeGreaterThan(1024);

      if (app.networkReplayFixture) {
        const fixtureAbs = path.join(REPO_ROOT, app.networkReplayFixture);
        expect(fs.existsSync(fixtureAbs)).toBe(true);
        const tape = NetworkReplayTape.loadFromFile(fixtureAbs);
        expect(tape.getStats().recordedCount).toBeGreaterThan(0);
      }

      for (const step of app.interactionSteps ?? []) {
        if (step.captureBaseline) {
          const stepBaseline = resolveBaselinePngPath(REPO_ROOT, app, step.captureBaseline);
          expect(fs.existsSync(stepBaseline)).toBe(true);
          expect(fs.statSync(stepBaseline).size).toBeGreaterThan(1024);
        }
      }
    }
  });

  test.skipIf(skipExternalApps)(
    'rn/expo external-apps git checkouts have 0 modified/untracked files and 0-line git diff',
    () => {
    assertExternalAppsPrereq();
    const uniqueRepos = new Set(rnExpoApps.map((a) => a.repoDir));
    expect(uniqueRepos.size).toBeGreaterThanOrEqual(6);

    for (const repoDir of uniqueRepos) {
      const repoPath = path.join(EXTERNAL_APPS_ROOT, repoDir);
      expect(fs.existsSync(repoPath)).toBe(true);
      const audit = auditExternalAppGitClean(repoPath);
      expect(audit.clean).toBe(true);
      expect(audit.statusLines).toEqual([]);
      expect(audit.diffLines).toBe(0);
    }
  });

  test.skipIf(skipRnExpo)(
    'rn/expo renders all 8 unmodified RN/Expo apps (5 core + 3 complex) and multi-screen transitions at 1206x2622 @3x with < 1.0% RGBA diff',
    async () => {
      assertExternalAppsPrereq({ requireRnSources: true });
      fs.mkdirSync(BENCH_RENDERS_DIR, { recursive: true });
      const logicalWidth = manifest.simulator.width / manifest.simulator.scale;
      const logicalHeight = manifest.simulator.height / manifest.simulator.scale;
      const scale = manifest.simulator.scale;

      for (const app of rnExpoApps) {
        const absAppDir = fs.realpathSync(path.join(EXTERNAL_APPS_ROOT, app.appDir));
        const absBaselinePng = resolveBaselinePngPath(REPO_ROOT, app);
        const openpeachPngPath = path.join(BENCH_RENDERS_DIR, `${app.id}-openpeach.png`);
        const diffPngPath = path.join(BENCH_RENDERS_DIR, `${app.id}-diff.png`);
        const extraNodeModulesDirs = ensureOverlayIfNeeded(app, absAppDir);

        let restoreFetch: (() => void) | null = null;
        let tape: NetworkReplayTape | null = null;
        // Animations (e.g. the stack card transition) advance only when the test steps frames.
        const frameDriver: ManualFrameDriver = createManualFrameDriver({ startTimeMs: 0, frameMs: 1000 / 60 });
        const previousFrameDriver = getAnimationFrameDriver();
        setAnimationFrameDriver(frameDriver);
        if (app.id === 'rn-query-boilerplate') {
          resetStorageBridges();
        }
        if (app.networkReplayFixture) {
          tape = NetworkReplayTape.loadFromFile(
            path.join(REPO_ROOT, app.networkReplayFixture)
          );
          restoreFetch = tape.installGlobalFetch({ strict: true });
        }

        const runOne = async () => {
          const startedAt = performance.now();
          const res = await runReactNativeApp({
            projectDir: absAppDir,
            extraNodeModulesDirs,
            width: logicalWidth,
            height: logicalHeight,
            scale,
            outputPngPath: openpeachPngPath,
            simulatorBaselinePngPath: absBaselinePng,
            diffHeatmapOutPath: diffPngPath,
            threshold: 12,
            maxDiffPercent: 1.0,
          });
          const renderTimeMs = Math.round(performance.now() - startedAt);

          try {
            expect(res.render.width).toBe(1206);
            expect(res.render.height).toBe(2622);
            expect(res.gradeReport).toBeDefined();
            expect(res.gradeReport!.passed).toBe(true);
            expect(res.gradeReport!.diffPercent).toBeLessThan(1.0);

            rollupRecords.set(app.id, {
              id: app.id,
              name: app.name,
              platform: app.platform,
              framework: app.framework,
              tier: app.tier,
              width: res.render.width,
              height: res.render.height,
              diffPixels: res.gradeReport!.diffPixels,
              totalPixels: res.gradeReport!.totalPixels,
              diffPercent: res.gradeReport!.diffPercent,
              renderTimeMs,
              passed: res.gradeReport!.passed,
              baselinePng: path.relative(REPO_ROOT, absBaselinePng),
              openpeachPng: openpeachPngPath,
              diffPng: diffPngPath,
            });

            // Complex app multi-screen / state / SVG+Reanimated interaction verification
            if (app.id === 'expo-tab-router') {
              // Same path as the real captures: launch on (auth)/login, tap "Login" (AuthProvider
              // redirects to /home), then tap the Account tab.
              const steps: Array<{ press: (tree: any) => any; baseline: string; expectedText: string }> = [
                {
                  press: (tree) =>
                    findSceneNode(tree, (n) => typeof n.onPress === 'function' && dumpSceneText(n).includes('Login')),
                  baseline: 'home.png',
                  expectedText: 'Home',
                },
                {
                  press: (tree) => findSceneNode(tree, (n) => n.testID === 'tab-account'),
                  baseline: 'account.png',
                  expectedText: 'John Doe',
                },
              ];
              expect(dumpSceneText(res.sceneTree)).toContain('(auth)/login');
              for (const step of steps) {
                const target = step.press(res.root.getSceneTree());
                expect(target).not.toBeNull();
                res.root.flushSync(() => target.onPress());
                const tree = res.root.getSceneTree();
                expect(dumpSceneText(tree)).toContain(step.expectedText);
                const stepOut = path.join(BENCH_RENDERS_DIR, `${app.id}-${step.baseline}`);
                const stepDiff = path.join(BENCH_RENDERS_DIR, `${app.id}-${step.baseline}-diff.png`);
                const stepRender = await renderSceneTreeAtViewport(tree, logicalWidth, logicalHeight, scale, stepOut);
                const stepGrade = await gradeAgainstSimulator({
                  screenName: `${app.id}-${step.baseline}`,
                  expectedPngPath: resolveBaselinePngPath(REPO_ROOT, app, step.baseline),
                  actualRgba: stepRender.rgba,
                  actualPngPath: stepOut,
                  width: stepRender.width,
                  height: stepRender.height,
                  diffHeatmapOutPath: stepDiff,
                  threshold: 12,
                  maxDiffPercent: 1.0,
                });
                expect(stepGrade.passed).toBe(true);
                expect(stepGrade.diffPercent).toBeLessThan(1.0);
              }
            } else if (app.id === 'rn-query-boilerplate') {
              const initialTexts = dumpSceneText(res.sceneTree);
              expect(initialTexts).toContain('Login');

              const loginBtn = findSceneNode(
                res.root.getSceneTree(),
                (n) => typeof n.onPress === 'function' && n.accessibilityLabel === 'Login'
              );
              expect(loginBtn).not.toBeNull();
              loginBtn.onPress();
              // The characters query resolves from the tape and commits the list; then the stack
              // card transition runs to rest frame by frame.
              await res.root.waitForScene(
                (tree) => {
                  const texts = dumpSceneText(tree);
                  return texts.includes('Rick Sanchez') && texts.includes('Morty Smith');
                },
                { timeoutMs: 10_000 }
              );
              expect(frameDriver.runUntilIdle({ maxFrames: 600 }).idle).toBe(true);

              const postTree = res.root.getSceneTree();
              const postTexts = dumpSceneText(postTree);
              expect(postTexts).toContain('Rick and Morty');
              expect(postTexts).toContain('Rick Sanchez');
              expect(postTexts).toContain('Morty Smith');
              expect(tape).not.toBeNull();
              expect(tape!.getStats().hits).toBeGreaterThanOrEqual(1);
              expect(tape!.getStats().misses).toBe(0);

              const stepOut = path.join(BENCH_RENDERS_DIR, `${app.id}-characters.png`);
              const stepDiff = path.join(BENCH_RENDERS_DIR, `${app.id}-characters-diff.png`);
              const stepBaseline = resolveBaselinePngPath(REPO_ROOT, app, 'characters.png');
              const postRender = await renderSceneTreeAtViewport(
                postTree,
                logicalWidth,
                logicalHeight,
                scale,
                stepOut
              );
              const postGrade = await gradeAgainstSimulator({
                screenName: `${app.id}-characters`,
                expectedPngPath: stepBaseline,
                actualRgba: postRender.rgba,
                actualPngPath: stepOut,
                width: postRender.width,
                height: postRender.height,
                diffHeatmapOutPath: stepDiff,
                threshold: 12,
                maxDiffPercent: 1.0,
              });
              expect(postGrade.passed).toBe(true);
              expect(postGrade.diffPercent).toBeLessThan(1.0);
            } else if (app.id === 'expo-stepcounter') {
              expect(countVectorDrawNodes(res.sceneTree)).toBeGreaterThanOrEqual(1);
              expect(dumpSceneText(res.sceneTree)).toContain('Thu Jan 15 2026');

              const leftBtn = findSceneNode(
                res.sceneTree,
                (n) =>
                  typeof n.onPress === 'function' &&
                  String(n.accessibilityLabel ?? '').endsWith(':left')
              );
              expect(leftBtn).not.toBeNull();
              leftBtn.onPress();
              const postTree = await res.root.waitForScene(
                (tree) => dumpSceneText(tree).includes('Wed Jan 14 2026'),
                { timeoutMs: 10_000 }
              );
              expect(dumpSceneText(postTree)).toContain('Wed Jan 14 2026');
              expect(countVectorDrawNodes(postTree)).toBeGreaterThanOrEqual(1);

              const stepOut = path.join(BENCH_RENDERS_DIR, `${app.id}-prev-day.png`);
              const stepDiff = path.join(BENCH_RENDERS_DIR, `${app.id}-prev-day-diff.png`);
              const stepBaseline = resolveBaselinePngPath(REPO_ROOT, app, 'prev-day.png');
              const postRender = await renderSceneTreeAtViewport(
                postTree,
                logicalWidth,
                logicalHeight,
                scale,
                stepOut
              );
              const postGrade = await gradeAgainstSimulator({
                screenName: `${app.id}-prev-day`,
                expectedPngPath: stepBaseline,
                actualRgba: postRender.rgba,
                actualPngPath: stepOut,
                width: postRender.width,
                height: postRender.height,
                diffHeatmapOutPath: stepDiff,
                threshold: 12,
                maxDiffPercent: 1.0,
              });
              expect(postGrade.passed).toBe(true);
              expect(postGrade.diffPercent).toBeLessThan(1.0);
            }
          } finally {
            res.root.unmount();
          }
        };

        try {
          if (app.id === 'expo-stepcounter') {
            await withFrozenDate('2026-01-15T12:00:00.000Z', runOne);
          } else {
            await runOne();
          }
        } finally {
          restoreFetch?.();
          setAnimationFrameDriver(previousFrameDriver);
        }
      }

      // Re-verify zero dirty tree across every RN/Expo external repo after rendering
      for (const repoDir of new Set(rnExpoApps.map((a) => a.repoDir))) {
        const audit = auditExternalAppGitClean(path.join(EXTERNAL_APPS_ROOT, repoDir));
        expect(audit.clean).toBe(true);
        expect(audit.statusLines).toEqual([]);
        expect(audit.diffLines).toBe(0);
      }
    },
    300_000
  );

  test.skipIf(skipRnExpo)(
    'rn/expo benchmark comparator failure path: >2% pixel perturbation fails loudly with exact % diff and writes diff PNG',
    async () => {
      assertExternalAppsPrereq({ requireRnSources: true });
      fs.mkdirSync(BENCH_RENDERS_DIR, { recursive: true });
      const targetApp = complexRnExpoApps.find((a) => a.id === 'expo-stepcounter')!;
      const absAppDir = path.join(EXTERNAL_APPS_ROOT, targetApp.appDir);
      const absBaselinePng = resolveBaselinePngPath(REPO_ROOT, targetApp);
      const logicalWidth = manifest.simulator.width / manifest.simulator.scale;
      const logicalHeight = manifest.simulator.height / manifest.simulator.scale;
      const diffPngPath = path.join(
        BENCH_RENDERS_DIR,
        'synthetic-perturbation-diff.png'
      );

      await withFrozenDate('2026-01-15T12:00:00.000Z', async () => {
        const res = await runReactNativeApp({
          projectDir: absAppDir,
          width: logicalWidth,
          height: logicalHeight,
          scale: manifest.simulator.scale,
        });
        try {
          const perturbedRgba = new Uint8Array(res.render.rgba);
          const totalPixels = res.render.width * res.render.height;
          const pixelsToPerturb = Math.floor(totalPixels * 0.05); // 5% > 2%
          for (let i = 0; i < pixelsToPerturb; i++) {
            const off = i * 4;
            perturbedRgba[off] = 255;
            perturbedRgba[off + 1] = 0;
            perturbedRgba[off + 2] = 255;
            perturbedRgba[off + 3] = 255;
          }

          const grade = await gradeAgainstSimulator({
            screenName: 'expo-stepcounter-perturbed',
            expectedPngPath: absBaselinePng,
            actualRgba: perturbedRgba,
            width: res.render.width,
            height: res.render.height,
            diffHeatmapOutPath: diffPngPath,
            threshold: 12,
            maxDiffPercent: 1.0,
          });

          expect(grade.passed).toBe(false);
          expect(grade.diffPercent).toBeGreaterThan(2.0);
          expect(grade.diffPixels).toBeGreaterThanOrEqual(pixelsToPerturb * 0.95);
          expect(fs.existsSync(diffPngPath)).toBe(true);
          expect(fs.statSync(diffPngPath).size).toBeGreaterThan(1024);
        } finally {
          res.root.unmount();
        }
      });
    },
    60_000
  );
});

describe('C4 — 16-App Unmodified External Benchmark Matrix (SwiftUI Core + Complex & Full 16-App Rollup)', () => {
  const manifest = loadBenchmarkManifest(MANIFEST_PATH);
  const swiftUiApps = manifest.apps.filter((a) => a.platform === 'swiftui');
  const complexSwiftUiApps = swiftUiApps.filter((a) => a.tier === 'complex');

  afterAll(() => {
    if (rollupRecords.size === manifest.apps.length) {
      const orderedApps = manifest.apps
        .map((a) => rollupRecords.get(a.id))
        .filter((entry): entry is BenchmarkAppRollupEntry => Boolean(entry));
      const uniqueRepos = Array.from(new Set(manifest.apps.map((a) => a.repoDir))).sort();
      const repoAudits = uniqueRepos.map((repoDir) => {
        const audit = auditExternalAppGitClean(path.join(EXTERNAL_APPS_ROOT, repoDir));
        return {
          repoDir,
          clean: audit.clean,
          statusLines: audit.statusLines.length,
          diffLines: audit.diffLines,
        };
      });
      const passedCount = orderedApps.filter((a) => a.passed).length;
      const rollup = {
        schemaVersion: 2,
        generatedAt: new Date().toISOString(),
        simulator: manifest.simulator,
        maxAllowedDiffPercent: 1.0,
        totalApps: orderedApps.length,
        passedApps: passedCount,
        allPassed: passedCount === manifest.apps.length && repoAudits.every((r) => r.clean),
        externalRepos: repoAudits,
        apps: orderedApps,
      };
      fs.mkdirSync(path.dirname(ROLLUP_JSON_PATH), { recursive: true });
      fs.writeFileSync(ROLLUP_JSON_PATH, `${JSON.stringify(rollup, null, 2)}\n`, 'utf8');
    }
  });

  test('manifest v2 lists all 16 unmodified external apps (10 core + 3 complex RN/Expo + 3 complex SwiftUI) with committed baselines', () => {
    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.apps.length).toBe(16);
    expect(manifest.apps.filter((a) => a.tier === 'core').length).toBe(10);
    expect(manifest.apps.filter((a) => a.tier === 'complex').length).toBe(6);
    expect(swiftUiApps.length).toBe(8);
    expect(complexSwiftUiApps.length).toBe(3);

    const complexSwiftIds = complexSwiftUiApps.map((a) => a.id).sort();
    expect(complexSwiftIds).toEqual([
      'swiftui-bookworm',
      'swiftui-flashzilla',
      'swiftui-moonshot',
    ]);

    for (const app of swiftUiApps) {
      expect(app.baselineDir.startsWith('benchmarks/baselines/')).toBe(true);
      const initialBaseline = resolveBaselinePngPath(REPO_ROOT, app);
      expect(fs.existsSync(initialBaseline)).toBe(true);
      expect(fs.statSync(initialBaseline).size).toBeGreaterThan(1024);
    }
  });

  test.skipIf(skipExternalApps)(
    'swiftui compiles and renders all 8 unmodified SwiftUI apps (5 core + 3 complex: Bookworm, Moonshot, Flashzilla) at 1206x2622 @3x with < 1.0% RGBA diff',
    async () => {
      assertExternalAppsPrereq();
      fs.mkdirSync(BENCH_RENDERS_DIR, { recursive: true });
      const logicalWidth = manifest.simulator.width / manifest.simulator.scale;
      const logicalHeight = manifest.simulator.height / manifest.simulator.scale;
      const scale = manifest.simulator.scale;

      for (const app of swiftUiApps) {
        const startedAt = performance.now();
        const absAppDir = fs.realpathSync(path.join(EXTERNAL_APPS_ROOT, app.appDir));
        const absBaselinePng = resolveBaselinePngPath(REPO_ROOT, app);
        const openpeachPngPath = path.join(BENCH_RENDERS_DIR, `${app.id}-openpeach.png`);
        const diffPngPath = path.join(BENCH_RENDERS_DIR, `${app.id}-diff.png`);

        const built = buildSwiftWasmProject(absAppDir);
        const wasmBytes = new Uint8Array(fs.readFileSync(built.wasmPath));
        const files: Record<string, Uint8Array | string> = {
          ...((built as { bundleFiles?: Record<string, Uint8Array | string> }).bundleFiles ?? {}),
        };
        for (const [k, filePath] of Object.entries(built.resourceFiles ?? {})) {
          if (!(k in files)) {
            files[k] = new Uint8Array(fs.readFileSync(filePath));
          }
        }

        const resolveImage = createXcassetsImageResolver(findXcassetsDir(absAppDir));
        const restoreMeasurer = await installSkiaTextMeasurer();
        let rendered;
        try {
          const handle = await instantiateSwiftWasmLandmarks({
            wasmBytes,
            files,
            device: 'iphone-17-pro',
            resolveImageInfo: (name) => {
              const hit = resolveImage(name);
              if (!hit) return null;
              return {
                width: hit.intrinsicWidth ?? 0,
                height: hit.intrinsicHeight ?? 0,
                scale: 1,
                imagePath: hit.imagePath,
              };
            },
          });
          if (handle.getCommitApplier().sequence === 0) {
            handle.runLoopTick();
          }
          const scene = handle.getCommitScene();
          if (!scene) {
            throw new Error(`SwiftUI framework app ${app.id} committed empty scene tree`);
          }
          const layout = computeLayout(scene, {
            x: 0,
            y: 0,
            width: logicalWidth,
            height: logicalHeight,
          });
          rendered = await renderSceneWithSkia(layout, {
            width: logicalWidth,
            height: logicalHeight,
            scale,
            backgroundColor: '#FFFFFF',
          });
        } finally {
          restoreMeasurer();
        }
        await Bun.write(openpeachPngPath, rendered.png);

        const grade = await gradeAgainstSimulator({
          screenName: app.id,
          expectedPngPath: absBaselinePng,
          actualRgba: rendered.rgba,
          actualPngPath: openpeachPngPath,
          width: rendered.width,
          height: rendered.height,
          diffHeatmapOutPath: diffPngPath,
          threshold: 12,
          maxDiffPercent: 1.0,
        });
        const renderTimeMs = Math.round(performance.now() - startedAt);

        expect(rendered.width).toBe(1206);
        expect(rendered.height).toBe(2622);
        expect(grade.passed).toBe(true);
        expect(grade.diffPercent).toBeLessThan(1.0);

        rollupRecords.set(app.id, {
          id: app.id,
          name: app.name,
          platform: app.platform,
          framework: app.framework,
          tier: app.tier,
          width: rendered.width,
          height: rendered.height,
          diffPixels: grade.diffPixels,
          totalPixels: grade.totalPixels,
          diffPercent: grade.diffPercent,
          renderTimeMs,
          passed: grade.passed,
          baselinePng: path.relative(REPO_ROOT, absBaselinePng),
          openpeachPng: openpeachPngPath,
          diffPng: diffPngPath,
        });
      }

      // Verify 0-line git diff across every external-apps repo after full SwiftUI run
      for (const repoDir of new Set(manifest.apps.map((a) => a.repoDir))) {
        const audit = auditExternalAppGitClean(path.join(EXTERNAL_APPS_ROOT, repoDir));
        expect(audit.clean).toBe(true);
        expect(audit.statusLines).toEqual([]);
        expect(audit.diffLines).toBe(0);
      }
    },
    900_000
  );

  test('dirty external-apps guard failure path: non-empty git status --porcelain throws DIRTY_EXTERNAL_APP immediately', () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-dirty-guard-'));
    try {
      Bun.spawnSync(['git', 'init', '-q'], { cwd: tmpRepo });
      Bun.spawnSync(['git', 'config', 'user.email', 'test@openpeach.dev'], { cwd: tmpRepo });
      Bun.spawnSync(['git', 'config', 'user.name', 'OpenPeach Test'], { cwd: tmpRepo });
      fs.writeFileSync(path.join(tmpRepo, 'README.md'), '# Clean\n', 'utf8');
      Bun.spawnSync(['git', 'add', 'README.md'], { cwd: tmpRepo });
      Bun.spawnSync(['git', 'commit', '-q', '-m', 'init'], { cwd: tmpRepo });

      expect(() => assertExternalAppGitClean(tmpRepo)).not.toThrow();

      // Introduce an untracked dirty file (simulating accidental bun.lock or patch)
      fs.writeFileSync(path.join(tmpRepo, 'bun.lock'), 'dirty\n', 'utf8');
      let caught: unknown;
      try {
        assertExternalAppGitClean(tmpRepo);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(DirtyExternalAppError);
      expect((caught as DirtyExternalAppError).code).toBe('DIRTY_EXTERNAL_APP');
      expect((caught as Error).message).toContain('bun.lock');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
