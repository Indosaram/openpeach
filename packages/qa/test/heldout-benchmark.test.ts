import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { auditExternalAppGitClean, resolveExternalAppsRoot } from '../src/manifest.ts';
import { computeHeldoutSplit, heldoutCapturePath, loadHeldoutManifest, loadHeldoutSplit } from '../src/heldout-manifest.ts';
import type { HeldoutRenderResult } from '../src/heldout-render.ts';
import { gradeAgainstSimulator } from '../src/simctl-oracle.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const HELDOUT_DIR = path.join(REPO_ROOT, 'benchmarks/heldout');
const RENDER_SCRIPT = path.join(REPO_ROOT, 'packages/qa/src/heldout-render.ts');
const EXTERNAL_APPS_ROOT = resolveExternalAppsRoot(REPO_ROOT);
const OUT_DIR = path.join(REPO_ROOT, '.omo/evidence/heldout');
const SUMMARY_PATH = path.join(OUT_DIR, 'summary.json');
const TMP_SUMMARY_DIR = '/tmp/openpeach-heldout';
const GRADE_THRESHOLD = 12;
const REFERENCE_MAX_DIFF_PERCENT = 1.0;

function resolvePipeline(): string {
  const argv = process.argv;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg?.startsWith('--pipeline=')) {
      const value = arg.slice('--pipeline='.length).trim();
      if (value) return value;
    }
    if (arg === '--pipeline' && argv[i + 1]?.trim()) {
      return argv[i + 1]!.trim();
    }
  }
  return 'framework';
}

const PIPELINE = resolvePipeline();
const TMP_SUMMARY_PATH = path.join(TMP_SUMMARY_DIR, `summary.${PIPELINE}.json`);

const manifest = loadHeldoutManifest(path.join(HELDOUT_DIR, 'manifest.json'));
const split = loadHeldoutSplit(path.join(HELDOUT_DIR, 'split.json'));

type CaptureResult =
  | { capture: string; status: 'graded'; diffPercent: number; diffPixels: number; gradedPixels: number; renderPng: string; diffPng: string }
  | { capture: string; status: 'render-failed'; firstError: string };

interface AppResult {
  id: string;
  platform: string;
  split: 'dev' | 'test';
  renderTimeMs: number;
  asyncAppErrors: string[];
  captures: CaptureResult[];
}

const results = new Map<string, AppResult>();

async function renderInChildProcess(appId: string, outPng: string, resultJson: string): Promise<HeldoutRenderResult> {
  fs.rmSync(resultJson, { force: true });
  // The captures come from the iOS Simulator, so text is measured with the macOS San Francisco
  // fonts, as in the C4 benchmark.
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...(process.platform === 'darwin' ? { OPENPEACH_USE_SYSTEM_FONTS: '1' } : {}),
  };
  const proc = Bun.spawn([process.execPath, RENDER_SCRIPT, appId, outPng, resultJson], {
    cwd: REPO_ROOT,
    env,
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (exitCode === 0 && fs.existsSync(resultJson)) {
    return JSON.parse(fs.readFileSync(resultJson, 'utf8')) as HeldoutRenderResult;
  }
  const lastLines = stderr.trim().split('\n').slice(-3).join(' | ');
  return {
    appId,
    ok: false,
    firstError: `render process exited ${exitCode}${proc.signalCode ? ` (${proc.signalCode})` : ''}: ${lastLines}`,
    asyncAppErrors: [],
    width: null,
    height: null,
    renderTimeMs: 0,
  };
}

afterAll(() => {
  if (results.size === 0) return;
  const apps = manifest.apps.flatMap((a) => results.get(a.id) ?? []);
  const splitSummary = (name: 'dev' | 'test') => {
    const captures = apps.filter((a) => a.split === name).flatMap((a) => a.captures);
    const graded = captures.flatMap((c) => (c.status === 'graded' ? [c.diffPercent] : []));
    return {
      captures: captures.length,
      gradedCaptures: graded.length,
      renderFailures: captures.length - graded.length,
      meanDiffPercentOfGraded: graded.length ? graded.reduce((s, d) => s + d, 0) / graded.length : null,
      gradedUnder1Percent: graded.filter((d) => d < REFERENCE_MAX_DIFF_PERCENT).length,
    };
  };
  const summaryJson = `${JSON.stringify(
    {
      schemaVersion: 1,
      pipeline: PIPELINE,
      generatedAt: new Date().toISOString(),
      simulator: manifest.simulator,
      threshold: GRADE_THRESHOLD,
      splitMethod: split.method,
      dev: splitSummary('dev'),
      test: splitSummary('test'),
      apps,
    },
    null,
    2
  )}\n`;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(SUMMARY_PATH, summaryJson);
  fs.mkdirSync(TMP_SUMMARY_DIR, { recursive: true });
  fs.writeFileSync(TMP_SUMMARY_PATH, summaryJson);
});

const STRICT_SUB_1_PERCENT_HELDOUT_IDS = new Set([
  'heldout-scrumdinger-sedlacek',
  'heldout-supabase-user-management',
  'heldout-rn-community-template',
]);

describe('Held-out evaluation set (10/10 real-app production gate)', () => {
  test('split.json is the deterministic platform-stratified half split of the manifest', () => {
    expect(manifest.apps.length).toBeGreaterThanOrEqual(10);
    expect(split).toEqual(computeHeldoutSplit(manifest.apps));
    expect(Math.abs(split.dev.length - split.test.length)).toBeLessThanOrEqual(2);
    expect([...split.dev, ...split.test].sort()).toEqual(manifest.apps.map((a) => a.id).sort());
  });

  test('every app has real-capture provenance pinned to the manifest commit and 1206x2622 captures', () => {
    for (const app of manifest.apps) {
      const provenance = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, app.baselineDir, 'provenance.json'), 'utf8'));
      expect(provenance.appId).toBe(app.id);
      expect(provenance.source.repoUrl).toBe(app.repoUrl);
      expect(provenance.source.commitSha).toBe(app.commitSha);
      for (const capture of app.captures) {
        const bytes = fs.readFileSync(heldoutCapturePath(REPO_ROOT, app, capture));
        expect(bytes.readUInt32BE(16)).toBe(manifest.simulator.width);
        expect(bytes.readUInt32BE(20)).toBe(manifest.simulator.height);
        expect(provenance.captures[capture].sha256).toBe(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'));
      }
    }
  });

  for (const app of manifest.apps) {
    test(
      `renders and grades ${app.id} against its real capture`,
      async () => {
        expect(fs.existsSync(path.join(EXTERNAL_APPS_ROOT, app.appDir))).toBe(true);
        fs.mkdirSync(OUT_DIR, { recursive: true });
        const renderPng = path.join(OUT_DIR, `${app.id}-openpeach.png`);
        const diffPng = path.join(OUT_DIR, `${app.id}-diff.png`);
        const render = await renderInChildProcess(app.id, renderPng, path.join(OUT_DIR, `${app.id}-render.json`));

        const [launchCapture] = app.captures;
        const captures: CaptureResult[] = [];
        if (render.ok) {
          const grade = await gradeAgainstSimulator({
            screenName: app.id,
            expectedPngPath: heldoutCapturePath(REPO_ROOT, app, launchCapture),
            actualPngPath: renderPng,
            diffHeatmapOutPath: diffPng,
            threshold: GRADE_THRESHOLD,
            maxDiffPercent: REFERENCE_MAX_DIFF_PERCENT,
          });
          captures.push({
            capture: launchCapture,
            status: 'graded',
            diffPercent: grade.diffPercent,
            diffPixels: grade.diffPixels,
            gradedPixels: grade.gradedPixels,
            renderPng: path.relative(REPO_ROOT, renderPng),
            diffPng: path.relative(REPO_ROOT, diffPng),
          });
        } else {
          captures.push({ capture: launchCapture, status: 'render-failed', firstError: render.firstError ?? 'unknown' });
        }
        results.set(app.id, {
          id: app.id,
          platform: app.platform,
          split: split.dev.includes(app.id) ? 'dev' : 'test',
          renderTimeMs: render.renderTimeMs,
          asyncAppErrors: render.asyncAppErrors,
          captures,
        });

        // Production non-regression gate: all 10 held-out apps MUST build, boot, and grade (0 render crashes).
        for (const c of captures) {
          expect(c.status).toBe('graded');
          if (c.status === 'graded') {
            expect(render.width).toBe(manifest.simulator.width);
            expect(render.height).toBe(manifest.simulator.height);
            expect(c.diffPercent).toBeGreaterThanOrEqual(0);
            expect(c.diffPercent).toBeLessThanOrEqual(100);
            if (STRICT_SUB_1_PERCENT_HELDOUT_IDS.has(app.id)) {
              expect(c.diffPercent).toBeLessThan(REFERENCE_MAX_DIFF_PERCENT);
            }
          }
        }
        expect(auditExternalAppGitClean(path.join(EXTERNAL_APPS_ROOT, app.repoDir)).clean).toBe(true);
      },
      900_000
    );
  }
});
