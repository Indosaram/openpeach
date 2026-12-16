import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import CanvasKitInit from 'canvaskit-wasm';
import {
  buildSwiftWasmProject,
  computeLayout,
  createXcassetsImageResolver,
  installSkiaTextMeasurer,
  instantiateSwiftWasmLandmarks,
  renderSceneWithSkia,
} from '../../core/src/index.ts';
import { lowerSwiftUIScene } from '../../core/src/swiftui-engine.ts';
import { runReactNativeApp } from '../../react-native/src/rn-runner.ts';
import { gradeAgainstSimulator } from '../src/simctl-oracle.ts';

interface ManifestApp {
  id: string;
  name: string;
  framework: 'react-native' | 'swiftui';
  repoDir: string;
  appDir: string;
  gitUrl: string;
  commitSha: string;
  license: string;
  baselinePng: string;
}

interface BenchmarkManifest {
  schemaVersion: string;
  simulator: {
    name: string;
    udid: string;
    runtime: string;
    width: number;
    height: number;
    scale: number;
  };
  apps: ManifestApp[];
}

interface ExternalRepoAudit {
  repo: string;
  clean: boolean;
  statusLines: number;
  diffLines: number;
}

interface AppBenchmarkRecord {
  id: string;
  name: string;
  framework: 'react-native' | 'swiftui';
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  diffPercent: number;
  passed: boolean;
  usedNative: boolean;
  baselinePng: string;
  openpeachPng: string;
  diffPng: string;
}

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'benchmarks/external-apps-manifest.json');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.omo/evidence/openpeach-1-0-complete');
const BENCH_RENDERS_DIR = path.join(EVIDENCE_DIR, 'bench-renders');
const EVIDENCE_JSON_PATH = path.join(EVIDENCE_DIR, 'task-21-openpeach-1-0-complete.json');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

const EXTERNAL_REPOS = [
  'react-native-calculator',
  'HackingWithSwift',
  'SwiftUI-Landmarks',
  'expo-examples',
  'expo-typescript-starter',
  'expo-upstream',
] as const;

const tempDirsToCleanup: string[] = [];

const benchmarkState: {
  externalRepos: ExternalRepoAudit[];
  apps: AppBenchmarkRecord[];
  chromeE2E: {
    passed: boolean;
    appId: string;
    consoleErrors: string[];
    pageExceptions: string[];
    lastRenderedFrame: number;
    sceneHash: string;
  } | null;
  syntheticRegressionCheck: {
    targetAppId: string;
    perturbedFraction: number;
    diffPercent: number;
    passedThreshold: boolean;
    failedAsExpected: boolean;
  } | null;
} = {
  externalRepos: [],
  apps: [],
  chromeE2E: null,
  syntheticRegressionCheck: null,
};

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

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  public consoleErrors: string[] = [];
  public pageExceptions: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result);
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        const text =
          details?.exception?.description || details?.text || JSON.stringify(details);
        this.pageExceptions.push(text);
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params?.type === 'error') {
          const text = (msg.params.args || [])
            .map((a: any) => a.value ?? a.description ?? '')
            .join(' ');
          this.consoleErrors.push(text);
        }
      }
    };
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`Failed to open CDP WebSocket: ${wsUrl}`));
    });
    return new CdpClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Evaluate exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value as T;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForHttp(url: string, timeoutMs = 20000): Promise<Response> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return resp;
    } catch {
      // retry
    }
    await Bun.sleep(150);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}`);
}

async function waitForCondition<T>(
  fn: () => Promise<T | null | false | undefined>,
  label: string,
  timeoutMs = 25000
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await Bun.sleep(120);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition: ${label}`);
}

async function stopProcessGracefully(
  proc: ReturnType<typeof Bun.spawn>,
  timeoutMs = 4000
): Promise<void> {
  try {
    proc.kill();
  } catch {
    // ignore
  }
  await Promise.race([proc.exited, Bun.sleep(timeoutMs)]);
  try {
    proc.kill(9);
  } catch {
    // ignore
  }
  await Promise.race([proc.exited, Bun.sleep(1000)]);
}

afterAll(() => {
  for (const dir of tempDirsToCleanup) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('C4 — 10-App Unmodified External Benchmark CI Suite (5 Expo/RN + 5 SwiftUI)', () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as BenchmarkManifest;

  test('manifest lists exactly 10 external apps (5 react-native + 5 swiftui) with 1206x2622 @3x baselines', () => {
    expect(manifest.apps.length).toBe(10);
    const rnApps = manifest.apps.filter((a) => a.framework === 'react-native');
    const swiftApps = manifest.apps.filter((a) => a.framework === 'swiftui');
    expect(rnApps.length).toBe(5);
    expect(swiftApps.length).toBe(5);
    expect(manifest.simulator.width).toBe(1206);
    expect(manifest.simulator.height).toBe(2622);
    expect(manifest.simulator.scale).toBe(3);

    for (const app of manifest.apps) {
      const absBaseline = path.join(REPO_ROOT, app.baselinePng);
      expect(fs.existsSync(absBaseline)).toBe(true);
      expect(fs.statSync(absBaseline).size).toBeGreaterThan(1024);
    }
  });

  test('all 6 external-apps/ git repositories have 0 modified/untracked files and 0-line git diff', () => {
    benchmarkState.externalRepos = [];
    for (const repo of EXTERNAL_REPOS) {
      const repoPath = path.join(REPO_ROOT, 'external-apps', repo);
      expect(fs.existsSync(repoPath)).toBe(true);

      const statusProc = Bun.spawnSync(['git', '-C', repoPath, 'status', '--short'], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(statusProc.exitCode).toBe(0);
      const statusOut = new TextDecoder().decode(statusProc.stdout).trim();

      const diffProc = Bun.spawnSync(['git', '-C', repoPath, 'diff'], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(diffProc.exitCode).toBe(0);
      const diffOut = new TextDecoder().decode(diffProc.stdout).trim();

      const statusLines = statusOut ? statusOut.split('\n').length : 0;
      const diffLines = diffOut ? diffOut.split('\n').length : 0;
      benchmarkState.externalRepos.push({
        repo,
        clean: statusLines === 0 && diffLines === 0,
        statusLines,
        diffLines,
      });

      expect(statusOut).toBe('');
      expect(diffOut).toBe('');
    }
  });

  test(
    'renders all 10 unmodified external apps generically at 1206x2622 @3x with < 1.0% RGBA diff',
    async () => {
      fs.mkdirSync(BENCH_RENDERS_DIR, { recursive: true });
      benchmarkState.apps = [];

      const logicalWidth = manifest.simulator.width / manifest.simulator.scale;
      const logicalHeight = manifest.simulator.height / manifest.simulator.scale;

      for (const app of manifest.apps) {
        const absAppDir = path.join(REPO_ROOT, app.appDir);
        const absBaselinePng = path.join(REPO_ROOT, app.baselinePng);
        const openpeachPngPath = path.join(BENCH_RENDERS_DIR, `${app.id}-openpeach.png`);
        const diffPngPath = path.join(BENCH_RENDERS_DIR, `${app.id}-diff.png`);

        let grade;
        if (app.framework === 'react-native') {
          const res = await runReactNativeApp({
            projectDir: absAppDir,
            width: logicalWidth,
            height: logicalHeight,
            scale: manifest.simulator.scale,
            outputPngPath: openpeachPngPath,
            simulatorBaselinePngPath: absBaselinePng,
            diffHeatmapOutPath: diffPngPath,
            threshold: 12,
            maxDiffPercent: 1.0,
          });
          expect(res.render.width).toBe(1206);
          expect(res.render.height).toBe(2622);
          expect(res.gradeReport).toBeDefined();
          grade = res.gradeReport!;
        } else {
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
          const handle = await instantiateSwiftWasmLandmarks({ wasmBytes, files });
          const payload = handle.render();
          const scene = lowerSwiftUIScene(payload, {
            width: logicalWidth,
            height: logicalHeight,
            resolveImage: createXcassetsImageResolver(findXcassetsDir(absAppDir)),
          });

          const restoreMeasurer = await installSkiaTextMeasurer();
          let rendered;
          try {
            const layout = computeLayout(scene, {
              x: 0,
              y: 0,
              width: logicalWidth,
              height: logicalHeight,
            });
            rendered = await renderSceneWithSkia(layout, {
              width: logicalWidth,
              height: logicalHeight,
              scale: manifest.simulator.scale,
              backgroundColor: (scene.style?.backgroundColor as string) ?? '#F2F2F7',
            });
          } finally {
            restoreMeasurer();
          }

          expect(rendered.width).toBe(1206);
          expect(rendered.height).toBe(2622);
          await Bun.write(openpeachPngPath, rendered.png);

          grade = await gradeAgainstSimulator({
            screenName: app.id,
            expectedPngPath: absBaselinePng,
            actualPngPath: openpeachPngPath,
            diffHeatmapOutPath: diffPngPath,
            threshold: 12,
            maxDiffPercent: 1.0,
          });
        }

        expect(fs.existsSync(openpeachPngPath)).toBe(true);
        expect(fs.existsSync(diffPngPath)).toBe(true);
        expect(grade.passed).toBe(true);
        expect(grade.diffPercent).toBeLessThan(1.0);

        benchmarkState.apps.push({
          id: app.id,
          name: app.name,
          framework: app.framework,
          width: grade.width,
          height: grade.height,
          diffPixels: grade.diffPixels,
          totalPixels: grade.totalPixels,
          diffPercent: Number(grade.diffPercent.toFixed(4)),
          passed: grade.passed,
          usedNative: grade.usedNative,
          baselinePng: app.baselinePng,
          openpeachPng: path.relative(REPO_ROOT, openpeachPngPath),
          diffPng: path.relative(REPO_ROOT, diffPngPath),
        });
      }

      expect(benchmarkState.apps.length).toBe(10);
      expect(benchmarkState.apps.every((a) => a.passed && a.diffPercent < 1.0)).toBe(true);
    },
    180_000
  );

  test(
    'Headless Chrome CDP E2E against live openpeach run web server completes with 0 console errors and 0 page errors',
    async () => {
      expect(fs.existsSync(CHROME_BIN)).toBe(true);

      const targetApp = manifest.apps[0]!;
      const absAppDir = path.join(REPO_ROOT, targetApp.appDir);
      const serverPort = 4700 + Math.floor(Math.random() * 250);
      const cdpPort = 9700 + Math.floor(Math.random() * 250);
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c4-chrome-'));
      tempDirsToCleanup.push(userDataDir);

      const serverProc = Bun.spawn(
        ['bun', CLI_ENTRY, 'run', absAppDir, '--port', String(serverPort)],
        {
          cwd: REPO_ROOT,
          stdout: 'pipe',
          stderr: 'pipe',
        }
      );

      let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
      let cdp: CdpClient | null = null;

      try {
        const cfgResp = await waitForHttp(`http://127.0.0.1:${serverPort}/api/run-config`, 20000);
        const runConfig = (await cfgResp.json()) as { mode?: string };
        expect(runConfig.mode).toBe('run');

        chromeProc = Bun.spawn(
          [
            CHROME_BIN,
            '--headless=new',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
            '--window-size=1280,1040',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-networking',
            'about:blank',
          ],
          { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' }
        );

        await waitForHttp(`http://127.0.0.1:${cdpPort}/json`, 15000);
        const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as any[];
        const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        expect(pageTarget).toBeTruthy();

        cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Page.navigate', { url: `http://127.0.0.1:${serverPort}/` });

        const state = await waitForCondition(
          async () => {
            const st = await cdp!.evaluate<any>('window.__OPENPEACH_STATE__');
            if (
              st &&
              st.ready === true &&
              st.skiaLoaded === true &&
              st.lastRenderedFrame >= 1 &&
              typeof st.sceneHash === 'string' &&
              st.sceneHash.length > 0
            ) {
              return st;
            }
            return null;
          },
          'openpeach web simulator ready via Skia',
          25000
        );

        expect(cdp.consoleErrors).toEqual([]);
        expect(cdp.pageExceptions).toEqual([]);

        benchmarkState.chromeE2E = {
          passed: cdp.consoleErrors.length === 0 && cdp.pageExceptions.length === 0,
          appId: targetApp.id,
          consoleErrors: [...cdp.consoleErrors],
          pageExceptions: [...cdp.pageExceptions],
          lastRenderedFrame: Number(state.lastRenderedFrame ?? 0),
          sceneHash: String(state.sceneHash ?? ''),
        };
      } finally {
        cdp?.close();
        if (chromeProc) {
          await stopProcessGracefully(chromeProc, 4000);
        }
        await stopProcessGracefully(serverProc, 4000);
      }
    },
    60_000
  );

  test(
    'injecting a 2.5% synthetic pixel perturbation triggers immediate benchmark failure (diffPercent >= 1.0)',
    async () => {
      const targetApp = manifest.apps[0]!;
      const absBaselinePng = path.join(REPO_ROOT, targetApp.baselinePng);
      const ck = await CanvasKitInit();
      const encoded = fs.readFileSync(absBaselinePng);
      const img = ck.MakeImageFromEncoded(encoded);
      expect(img).not.toBeNull();

      const width = img!.width();
      const height = img!.height();
      const rgba = img!.readPixels(0, 0, {
        width,
        height,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      }) as Uint8Array;
      img!.delete();

      const perturbed = new Uint8Array(rgba);
      const totalPixels = width * height;
      const perturbCount = Math.ceil(totalPixels * 0.025);
      for (let p = 0; p < perturbCount; p++) {
        const idx = p * 4;
        perturbed[idx] = perturbed[idx]! ^ 0xff;
        perturbed[idx + 1] = perturbed[idx + 1]! ^ 0xff;
        perturbed[idx + 2] = perturbed[idx + 2]! ^ 0xff;
      }

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c4-perturb-'));
      tempDirsToCleanup.push(tmpDir);
      const diffOut = path.join(tmpDir, 'synthetic-perturb-diff.png');

      const grade = await gradeAgainstSimulator({
        screenName: `${targetApp.id}-synthetic-perturb`,
        expectedRgba: rgba,
        actualRgba: perturbed,
        width,
        height,
        diffHeatmapOutPath: diffOut,
        threshold: 12,
        maxDiffPercent: 1.0,
      });

      expect(grade.passed).toBe(false);
      expect(grade.diffPercent).toBeGreaterThanOrEqual(1.0);

      benchmarkState.syntheticRegressionCheck = {
        targetAppId: targetApp.id,
        perturbedFraction: 0.025,
        diffPercent: Number(grade.diffPercent.toFixed(4)),
        passedThreshold: grade.passed,
        failedAsExpected: !grade.passed && grade.diffPercent >= 1.0,
      };
    },
    30_000
  );

  test('writes structured evidence JSON to .omo/evidence/openpeach-1-0-complete/task-21-openpeach-1-0-complete.json', () => {
    expect(benchmarkState.apps.length).toBe(10);
    expect(benchmarkState.externalRepos.length).toBe(6);
    expect(benchmarkState.chromeE2E?.passed).toBe(true);
    expect(benchmarkState.syntheticRegressionCheck?.failedAsExpected).toBe(true);

    const passedCount = benchmarkState.apps.filter((a) => a.passed).length;
    const failedCount = benchmarkState.apps.length - passedCount;
    const maxDiffPercent = Math.max(...benchmarkState.apps.map((a) => a.diffPercent));
    const averageDiffPercent =
      benchmarkState.apps.reduce((sum, a) => sum + a.diffPercent, 0) / benchmarkState.apps.length;

    expect(passedCount).toBe(10);
    expect(failedCount).toBe(0);
    expect(maxDiffPercent).toBeLessThan(1.0);

    const evidence = {
      taskId: 'task-21',
      plan: 'openpeach-1-0-complete',
      timestamp: new Date().toISOString(),
      simulator: manifest.simulator,
      threshold: 12,
      maxAllowedDiffPercent: 1.0,
      passed: passedCount,
      failed: failedCount,
      maxDiffPercent: Number(maxDiffPercent.toFixed(4)),
      averageDiffPercent: Number(averageDiffPercent.toFixed(4)),
      apps: benchmarkState.apps,
      chromeE2E: benchmarkState.chromeE2E,
      syntheticRegressionCheck: benchmarkState.syntheticRegressionCheck,
      externalReposClean: benchmarkState.externalRepos.every((r) => r.clean),
      externalRepos: benchmarkState.externalRepos,
    };

    fs.mkdirSync(path.dirname(EVIDENCE_JSON_PATH), { recursive: true });
    fs.writeFileSync(EVIDENCE_JSON_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

    const parsed = JSON.parse(fs.readFileSync(EVIDENCE_JSON_PATH, 'utf8'));
    expect(parsed.passed).toBe(10);
    expect(parsed.failed).toBe(0);
    expect(parsed.maxDiffPercent).toBeLessThan(1.0);
    expect(parsed.externalReposClean).toBe(true);
    expect(parsed.chromeE2E.passed).toBe(true);
  });
});
