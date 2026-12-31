/**
 * OpenPeach QA — renders one held-out app with the current renderer, in its own process.
 *
 * Usage: bun packages/qa/src/heldout-render.ts <appId> <out.png> <result.json>
 *
 * The app's own JS may throw asynchronously after mount (e.g. an unhandled promise rejection);
 * those errors are recorded in the result instead of crashing, and a separate process keeps them
 * (and any global state an app leaves behind) away from the other apps and the test runner.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  buildSwiftWasmProject,
  computeLayout,
  createXcassetsImageResolver,
  installSkiaTextMeasurer,
  instantiateSwiftWasmLandmarks,
  renderSceneWithSkia,
} from '../../core/src/index.ts';
import { runReactNativeApp } from '../../react-native/src/rn-runner.ts';
import { createManualFrameDriver, setAnimationFrameDriver } from '../../react-native/src/index.ts';
import { installDepsWithoutDirtyTree, overlayMatchesSource } from '../../../benchmarks/setup-external-apps.ts';
import { HELDOUT_DEPS_OVERLAY_DIRNAME } from '../../../benchmarks/setup-heldout-apps.ts';
import { resolveExternalAppsRoot } from './manifest.ts';
import { loadHeldoutManifest, type HeldoutApp, type HeldoutManifest } from './heldout-manifest.ts';
import { NetworkReplayTape } from './network-replay.ts';

export interface HeldoutRenderResult {
  appId: string;
  ok: boolean;
  firstError: string | null;
  asyncAppErrors: string[];
  width: number | null;
  height: number | null;
  renderTimeMs: number;
}

export function firstErrorLine(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const lines = message.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  const headline = lines.find((l) => /\berror\b/i.test(l)) ?? lines[0] ?? message;
  const [detail] = err instanceof AggregateError ? err.errors : [];
  if (detail instanceof Error) {
    const position = (detail as Error & { position?: { file: string; line: number; column: number } | null }).position;
    return `${headline}: ${detail.message}${position ? ` (${position.file}:${position.line}:${position.column})` : ''}`;
  }
  return headline;
}

function findXcassetsDir(appDir: string): string {
  const stack = [appDir];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined) break;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name === '.git' || ent.name === '.build' || ent.name === 'node_modules') continue;
      const full = path.join(cur, ent.name);
      if (ent.name.endsWith('.xcassets')) return full;
      stack.push(full);
    }
  }
  return appDir;
}

async function renderReactNative(manifest: HeldoutManifest, app: HeldoutApp, absAppDir: string, overlayRoot: string, outPng: string) {
  const overlayDir = path.join(overlayRoot, app.id);
  if (!overlayMatchesSource(absAppDir, overlayDir)) installDepsWithoutDirtyTree(app, absAppDir, overlayRoot);
  for (const [k, v] of Object.entries(app.buildEnv ?? {})) process.env[k] = v;
  const frameDriver = createManualFrameDriver({ startTimeMs: 0, frameMs: 1000 / 60 });
  setAnimationFrameDriver(frameDriver);
  const res = await runReactNativeApp({
    projectDir: absAppDir,
    extraNodeModulesDirs: [overlayDir],
    width: manifest.simulator.width / manifest.simulator.scale,
    height: manifest.simulator.height / manifest.simulator.scale,
    scale: manifest.simulator.scale,
    outputPngPath: outPng,
  });
  res.root.unmount();
  return res.render;
}

async function renderSwiftUI(manifest: HeldoutManifest, absAppDir: string, outPng: string) {
  const logicalWidth = manifest.simulator.width / manifest.simulator.scale;
  const logicalHeight = manifest.simulator.height / manifest.simulator.scale;
  const built = buildSwiftWasmProject(absAppDir);
  const files: Record<string, Uint8Array | string> = {
    ...((built as { bundleFiles?: Record<string, Uint8Array | string> }).bundleFiles ?? {}),
  };
  for (const [k, filePath] of Object.entries(built.resourceFiles ?? {})) {
    if (!(k in files)) files[k] = new Uint8Array(fs.readFileSync(filePath));
  }
  const resolveImage = createXcassetsImageResolver(findXcassetsDir(absAppDir));
  const restoreMeasurer = await installSkiaTextMeasurer();
  try {
    const handle = await instantiateSwiftWasmLandmarks({
      wasmBytes: new Uint8Array(fs.readFileSync(built.wasmPath)),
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
      throw new Error(`SwiftUI framework app committed empty scene tree (${absAppDir})`);
    }
    const layout = computeLayout(scene, { x: 0, y: 0, width: logicalWidth, height: logicalHeight });
    const rendered = await renderSceneWithSkia(layout, {
      width: logicalWidth,
      height: logicalHeight,
      scale: manifest.simulator.scale,
      backgroundColor: '#FFFFFF',
    });
    await Bun.write(outPng, rendered.png);
    return rendered;
  } finally {
    restoreMeasurer();
  }
}

export async function renderHeldoutApp(repoRoot: string, appId: string, outPng: string): Promise<HeldoutRenderResult> {
  const manifest = loadHeldoutManifest(path.join(repoRoot, 'benchmarks/heldout/manifest.json'));
  const app = manifest.apps.find((a) => a.id === appId);
  if (!app) throw new Error(`unknown held-out app "${appId}"`);
  const absAppDir = path.join(resolveExternalAppsRoot(repoRoot), app.appDir);
  const asyncAppErrors: string[] = [];
  const onAsyncError = (err: unknown) => {
    asyncAppErrors.push(firstErrorLine(err));
  };
  process.on('unhandledRejection', onAsyncError);
  process.on('uncaughtException', onAsyncError);
  fs.mkdirSync(path.dirname(outPng), { recursive: true });
  fs.rmSync(outPng, { force: true });
  let restoreFetch: (() => void) | null = null;
  const replayFixture = (app as HeldoutApp & { networkReplayFixture?: string }).networkReplayFixture;
  if (replayFixture) {
    const tapePath = path.join(repoRoot, replayFixture);
    if (fs.existsSync(tapePath)) {
      const tape = NetworkReplayTape.loadFromFile(tapePath);
      restoreFetch = tape.installGlobalFetch({ strict: false });
    }
  }
  const startedAt = performance.now();
  try {
    const rendered =
      app.platform === 'swiftui'
        ? await renderSwiftUI(manifest, absAppDir, outPng)
        : await renderReactNative(manifest, app, absAppDir, path.join(repoRoot, HELDOUT_DEPS_OVERLAY_DIRNAME), outPng);
    return { appId, ok: true, firstError: null, asyncAppErrors, width: rendered.width, height: rendered.height, renderTimeMs: Math.round(performance.now() - startedAt) };
  } catch (err) {
    return { appId, ok: false, firstError: firstErrorLine(err), asyncAppErrors, width: null, height: null, renderTimeMs: Math.round(performance.now() - startedAt) };
  } finally {
    restoreFetch?.();
  }
}

if (import.meta.main) {
  const [appId, outPng, resultJson] = process.argv.slice(2);
  if (!appId || !outPng || !resultJson) {
    console.error('usage: bun packages/qa/src/heldout-render.ts <appId> <out.png> <result.json>');
    process.exit(2);
  }
  const result = await renderHeldoutApp(path.resolve(import.meta.dir, '../../..'), appId, outPng);
  fs.writeFileSync(resultJson, `${JSON.stringify(result, null, 2)}\n`);
  process.exit(0);
}
