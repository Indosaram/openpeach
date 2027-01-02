#!/usr/bin/env bun
/**
 * OpenPeach Benchmarks — 275-App Corpus Runner (peach-feature-parity todo 3).
 *
 * Drives every resolvable app in benchmarks/app-target-list.json through the existing
 * OpenPeach loading path (RN/Expo via runReactNativeApp, Swift via loadSwiftUIProject +
 * Skia) and records the tier-appropriate artifact:
 *   - published-screen: graded pixel-diff against a committed iOS-simulator baseline
 *     (the 16 external-apps-manifest apps; rn-query-boilerplate via the c4 replay suite).
 *   - first-screen-draw: a non-blank rendered PNG (nonBgPixels + luminance variance floors).
 * Apps whose repoUrl does not resolve are recorded BLOCKED (repo-not-found); apps that
 * fail to render are recorded BLOCKED with a named root cause. Nothing is silently excluded.
 *
 * usage:
 *   bun benchmarks/run-app-corpus.ts clone     # shallow-clone resolvable repos into cacheDir
 *   bun benchmarks/run-app-corpus.ts run       # render every resolvable app, write results
 *   bun benchmarks/run-app-corpus.ts aggregate                    # fold results into benchmarks/.app-corpus-manifest.local.json
 *   bun benchmarks/run-app-corpus.ts aggregate --write-manifest   # also overwrite the committed benchmarks/app-corpus-manifest.json
 *   bun benchmarks/run-app-corpus.ts aggregate --out <path>       # write the manifest to an explicit scratch path
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolvePackageRoot } from '../packages/core/src/package-paths.ts';

const REPO = resolvePackageRoot();
const CACHE = process.env.OPENPEACH_CORPUS_CACHE ?? path.join(os.tmpdir(), 'opfix-t3', 'cache');
const DEPS = process.env.OPENPEACH_CORPUS_DEPS ?? path.join(os.tmpdir(), 'opfix-t3', 'deps-overlay');
const OUT = process.env.OPENPEACH_CORPUS_OUT ?? path.join(os.tmpdir(), 'opfix-t3', 'results', 'apps');

interface TargetApp { id: string; tier: string; repoUrl: string; language: string; }

function slug(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\.git$/, '').replace(/[^A-Za-z0-9._-]+/g, '__');
}

function loadTargets(): TargetApp[] {
  return (JSON.parse(fs.readFileSync(path.join(REPO, 'benchmarks/app-target-list.json'), 'utf8')).apps) as TargetApp[];
}

function resolveRepo(url: string): boolean {
  const proc = Bun.spawnSync(['git', 'ls-remote', '--heads', url], { stdout: 'pipe', stderr: 'pipe', timeout: 25_000 });
  return proc.exitCode === 0 && new TextDecoder().decode(proc.stdout).trim().length > 0;
}

function nonBgStats(rgba: Uint8Array, width: number, height: number) {
  const total = width * height;
  const br = rgba[0], bg = rgba[1], bb = rgba[2];
  let nonBg = 0, sum = 0, sumSq = 0;
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    const lum = 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2];
    sum += lum; sumSq += lum * lum;
    if (rgba[o] !== br || rgba[o + 1] !== bg || rgba[o + 2] !== bb) nonBg++;
  }
  const mean = sum / total;
  return { nonBgPixels: nonBg, totalPixels: total, luminanceVariance: Math.round((sumSq / total - mean * mean) * 100) / 100 };
}

async function renderOne(app: TargetApp, baselinePng: string | null) {
  const appDir = fs.realpathSync(path.join(CACHE, slug(app.repoUrl)));
  const outPng = path.join(OUT, 'png', `${app.id}.png`);
  fs.mkdirSync(path.dirname(outPng), { recursive: true });
  const isSwift = app.language === 'swift' || app.language === 'cpp';
  if (isSwift) {
    const { loadSwiftUIProject, renderSwiftUISceneWithSkia } = await import(path.join(REPO, 'packages/core/src/index.ts'));
    const runtime = await loadSwiftUIProject(appDir);
    const { renderResult: rendered } = await renderSwiftUISceneWithSkia(runtime, null, {
      mapTileCacheDir: path.join(REPO, '.cache', 'map-tiles'),
    });
    await Bun.write(outPng, rendered.png);
    const stats = nonBgStats(rendered.rgba, rendered.width, rendered.height);
    const drew = stats.nonBgPixels > 2000 && stats.luminanceVariance > 1;
    if (baselinePng) {
      const { gradeAgainstSimulator } = await import(path.join(REPO, 'packages/qa/src/simctl-oracle.ts'));
      const grade = await gradeAgainstSimulator({
        screenName: app.id, expectedPngPath: baselinePng, actualRgba: rendered.rgba, actualPngPath: outPng,
        width: rendered.width, height: rendered.height, diffHeatmapOutPath: outPng.replace('.png', '-diff.png'),
        threshold: 12, maxDiffPercent: 1.0,
      });
      return { evidence: 'published-screen', passed: grade.passed, diffPercent: grade.diffPercent, ...stats, png: outPng };
    }
    return { evidence: drew ? 'first-screen-draw' : 'rendered-blank', passed: drew, ...stats, png: outPng };
  }
  const { runReactNativeApp } = await import(path.join(REPO, 'packages/react-native/src/rn-runner.ts'));
  const { createManualFrameDriver, setAnimationFrameDriver } = await import(path.join(REPO, 'packages/react-native/src/index.ts'));
  setAnimationFrameDriver(createManualFrameDriver({ startTimeMs: 0, frameMs: 1000 / 60 }));
  const depsOverlay = path.join(DEPS, app.id);
  const extraNodeModulesDirs = fs.existsSync(path.join(depsOverlay, 'node_modules')) ? [depsOverlay] : [];
  const res = await runReactNativeApp({
    projectDir: appDir, extraNodeModulesDirs, width: 1206 / 3, height: 2622 / 3, scale: 3, outputPngPath: outPng,
    ...(baselinePng ? { simulatorBaselinePngPath: baselinePng, diffHeatmapOutPath: outPng.replace('.png', '-diff.png'), threshold: 12, maxDiffPercent: 1.0 } : {}),
  });
  try {
    const stats = nonBgStats(res.render.rgba, res.render.width, res.render.height);
    const drew = stats.nonBgPixels > 2000 && stats.luminanceVariance > 1;
    if (res.gradeReport) {
      return { evidence: 'published-screen', passed: res.gradeReport.passed, diffPercent: res.gradeReport.diffPercent, ...stats, png: outPng };
    }
    return { evidence: drew ? 'first-screen-draw' : 'rendered-blank', passed: drew, ...stats, png: outPng };
  } finally {
    res.root.unmount();
  }
}

async function main() {
  const cmd = process.argv[2];
  const targets = loadTargets();
  if (cmd === 'clone') {
    const urls = [...new Set(targets.map((t) => t.repoUrl))];
    fs.mkdirSync(CACHE, { recursive: true });
    let cloned = 0, failed = 0;
    for (const url of urls) {
      const dest = path.join(CACHE, slug(url));
      if (fs.existsSync(path.join(dest, '.git'))) { cloned++; continue; }
      const proc = Bun.spawnSync(['git', 'clone', '--depth', '1', '--quiet', url, dest], { stdout: 'pipe', stderr: 'pipe', timeout: 300_000 });
      if (proc.exitCode === 0) cloned++; else failed++;
    }
    console.log(JSON.stringify({ cloned, failed, cache: CACHE }));
    return;
  }
  if (cmd === 'run') {
    const ext = JSON.parse(fs.readFileSync(path.join(REPO, 'benchmarks/external-apps-manifest.json'), 'utf8'));
    const baselineById = new Map<string, string>();
    for (const a of ext.apps) {
      const p = path.join(REPO, a.baselinePng ?? path.join(a.baselineDir, 'initial.png'));
      if (fs.existsSync(p)) baselineById.set(a.id, p);
    }
    const results: Record<string, unknown> = {};
    for (const app of targets) {
      const dest = path.join(CACHE, slug(app.repoUrl));
      if (!fs.existsSync(path.join(dest, '.git'))) { results[app.id] = { status: 'BLOCKED', rootCause: 'repo-not-found' }; continue; }
      try {
        const r = await renderOne(app, baselineById.get(app.id) ?? null);
        results[app.id] = { status: r.passed ? 'PASS' : 'FAIL', ...r };
      } catch (err) {
        results[app.id] = { status: 'BLOCKED', blocker: err instanceof Error ? err.message.slice(0, 300) : String(err) };
      }
    }
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'corpus-run-results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ ran: Object.keys(results).length }));
    return;
  }
  if (cmd === 'aggregate') {
    const resultsPath = path.join(OUT, 'corpus-run-results.json');
    if (!fs.existsSync(resultsPath)) {
      console.error(`aggregate: no run results at ${resultsPath}; run \`run\` first`);
      process.exit(2);
    }
    const results = JSON.parse(fs.readFileSync(resultsPath, 'utf8')) as Record<string, Record<string, unknown>>;
    const byStatus: Record<string, number> = {};
    const countByEvidence: Record<string, number> = {};
    const rootCauseCount = new Map<string, number>();
    const diffs: number[] = [];
    let evidenced = 0, blocked = 0, failed = 0;
    const apps: Record<string, unknown> = {};
    let i = 0;
    for (const app of targets) {
      const r = (results[app.id] ?? { status: 'BLOCKED', rootCause: 'repo-not-found' }) as Record<string, unknown>;
      const status = String(r.status ?? 'BLOCKED');
      byStatus[status] = (byStatus[status] ?? 0) + 1;
      if (status === 'PASS') { evidenced++; }
      else if (status === 'FAIL') { failed++; }
      else { blocked++; }
      if (typeof r.evidence === 'string') countByEvidence[r.evidence] = (countByEvidence[r.evidence] ?? 0) + 1;
      const cause = (r.rootCause ?? r.blocker) as string | undefined;
      if (cause) rootCauseCount.set(cause, (rootCauseCount.get(cause) ?? 0) + 1);
      if (typeof r.diffPercent === 'number') diffs.push(r.diffPercent);
      apps[String(i++)] = {
        id: app.id, tier: app.tier, language: app.language, repoUrl: app.repoUrl,
        status, evidence: r.evidence ?? null, passed: r.passed ?? false,
        diffPercent: r.diffPercent ?? null, rootCause: r.rootCause ?? null, blocker: r.blocker ?? null,
        nonBgPixels: r.nonBgPixels ?? null, png: r.png ?? null, renderTimeMs: r.renderTimeMs ?? null,
      };
    }
    const sorted = [...diffs].sort((a, b) => a - b);
    const manifest = {
      generatedAt: new Date().toISOString(),
      task: 'peach-feature-parity todo 3 - 275-app corpus',
      totals: { target: targets.length, evidenced, blocked, failed },
      byStatus,
      countByEvidence,
      gradedApps: diffs.length,
      measuredDiffDistribution: {
        below_0_15: diffs.filter((d) => d < 0.15).length,
        below_0_56: diffs.filter((d) => d < 0.56).length,
        between_0_56_1: diffs.filter((d) => d >= 0.56 && d <= 1).length,
        above_1_failing: diffs.filter((d) => d > 1).length,
      },
      rootCauses: [...rootCauseCount.entries()].map(([rootCause, count]) => ({ rootCause, count })).sort((a, b) => b.count - a.count),
      apps,
    };
    // The committed benchmarks/app-corpus-manifest.json is only overwritten with an
    // explicit --write-manifest; a bare aggregate writes a gitignored scratch file so a
    // casual re-run cannot clobber the reviewed manifest (the 275-detail loss).
    const writeManifest = process.argv.includes('--write-manifest');
    const outFlagIdx = process.argv.indexOf('--out');
    const outArg = outFlagIdx >= 0 ? process.argv[outFlagIdx + 1] : undefined;
    const committedPath = path.join(REPO, 'benchmarks/app-corpus-manifest.json');
    const manifestPath = outArg
      ? path.resolve(outArg)
      : writeManifest
        ? committedPath
        : path.join(REPO, 'benchmarks/.app-corpus-manifest.local.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    console.log(JSON.stringify({ wrote: manifestPath, evidenced, blocked, failed }));
    return;
  }
  console.error('usage: run-app-corpus.ts clone|run|aggregate');
  process.exit(2);
}

if (import.meta.main) main();
