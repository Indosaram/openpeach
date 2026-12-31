import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COMPAT_LIBRARY_REGISTRY } from '../src/compat-registry.ts';
import { runTop100RnProofHarness } from '../src/rn-top100-harness.ts';
import {
  parseCliArgs,
  PROOF_APP_SPECS,
  runProofCorpus,
  type ProofCorpusDocument,
} from '../../../scripts/run-proof-corpus.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');

describe('Track 1: Top-100 RN Execution Harness', () => {
  test('verifies >= 100 Top-100 & all 14 RN Essentials packages with real runtime probes', () => {
    const report = runTop100RnProofHarness();

    expect(report.totalSelected).toBeGreaterThanOrEqual(100);
    // verifiedCount honestly excludes status === 'unsupported' packages
    expect(report.verifiedCount).toBe(report.totalSelected - report.statusBreakdown.unsupported);
    expect(report.verifiedCount).toBeGreaterThanOrEqual(80);
    expect(report.supportedVerifiedCount).toBeGreaterThan(0);
    expect(report.supportedVerifiedCount).toBeLessThanOrEqual(report.verifiedCount);
    expect(report.directProbesCount).toBeGreaterThan(0);
    expect(report.directProbesCount + report.categorySmokeCount).toBe(report.totalSelected);
    // No unsupported package may ever be classified as a direct verified probe
    expect(
      report.entries.some((e) => e.status === 'unsupported' && e.probeMatch === 'direct')
    ).toBe(false);
    expect(
      report.statusBreakdown.supported +
        report.statusBreakdown.partial +
        report.statusBreakdown.light +
        report.statusBreakdown.unsupported
    ).toBe(report.totalSelected);
    expect(report.passedProbes).toBe(report.totalSelected);
    expect(report.failedProbes).toBe(0);
    expect(report.essentialsCount).toBe(14);
    expect(report.essentialsVerifiedCount).toBe(14);
    expect(Number.isFinite(Date.parse(report.generatedAt))).toBe(true);
    expect(report.durationMs).toBeGreaterThanOrEqual(0);

    // Weighted rollups
    const essentialsTier = report.weightedRollups.tiers.find((t) => t.tier === 'essentials');
    const top100Tier = report.weightedRollups.tiers.find((t) => t.tier === 'top-100');
    expect(essentialsTier).toBeDefined();
    expect(top100Tier).toBeDefined();
    expect(essentialsTier!.weightedCoveragePct).toBeGreaterThan(80);
    expect(top100Tier!.weightedCoveragePct).toBeGreaterThan(70);

    // Verify real probe diversity across OpenPeach RN runtime modules
    const probeKinds = new Set(report.entries.map((e) => e.probeKind));
    for (const expectedKind of [
      'fabric-renderer',
      'reanimated',
      'gesture-handler',
      'svg',
      'storage',
      'expo-router',
      'expo-core',
      'expo-extended',
      'mock-bridge-bus',
    ] as const) {
      expect(probeKinds.has(expectedKind)).toBe(true);
    }

    // Verify every entry passes registry invariants and probe execution
    for (const entry of report.entries) {
      expect(entry.invariantsValid).toBe(true);
      expect(entry.passed).toBe(true);
      expect(entry.category.length).toBeGreaterThan(0);
      expect(entry.durationMs).toBeGreaterThanOrEqual(0);
      expect(entry.detail.length).toBeGreaterThan(0);
    }
  });

  test('executes Nitro Host, One Adapter, and iOS System Prompts probes when selected', () => {
    const targeted = COMPAT_LIBRARY_REGISTRY.filter((e) =>
      [
        'react-native-nitro-modules',
        'one',
        'expo-local-authentication',
        'expo-symbols',
        'expo-glass-effect',
        'react-native-reanimated',
      ].includes(e.name)
    );
    expect(targeted.length).toBeGreaterThanOrEqual(3);

    const report = runTop100RnProofHarness(targeted);
    expect(report.failedProbes).toBe(0);
    expect(report.verifiedCount).toBe(targeted.length);

    const kinds = new Set(report.entries.map((e) => e.probeKind));
    expect(kinds.has('reanimated')).toBe(true);
    if (targeted.some((e) => e.name === 'react-native-nitro-modules')) {
      expect(kinds.has('nitro-host')).toBe(true);
    }
    if (targeted.some((e) => e.name === 'one')) {
      expect(kinds.has('one-adapter')).toBe(true);
    }
    if (
      targeted.some((e) =>
        ['expo-local-authentication', 'expo-symbols', 'expo-glass-effect'].includes(e.name)
      )
    ) {
      expect(kinds.has('ios-system-prompts')).toBe(true);
    }
  });
});

describe('Track 1: Live Real-App Proof Corpus Runner & Dashboard', () => {
  test('parseCliArgs handles --out, --rn-report, --check-only, and --json', () => {
    const parsed = parseCliArgs([
      '--out',
      'tmp/custom-corpus.json',
      '--rn-report',
      'tmp/rn.json',
      '--check-only',
      '--json',
      '--real-apps',
    ]);
    expect(parsed.outPath).toBe('tmp/custom-corpus.json');
    expect(parsed.rnReportPath).toBe('tmp/rn.json');
    expect(parsed.checkOnly).toBe(true);
    expect(parsed.json).toBe(true);
    expect(parsed.mode).toBe('real-apps');
  });

  test('runProofCorpus renders all 13 apps with real RGBA diff < 1.0% and writes --rn-report in --check-only mode', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-proof-test-'));
    const rnReportPath = path.join(tmpDir, 'rn-top100.json');
    try {
      const result = await runProofCorpus({
        repoRoot: REPO_ROOT,
        checkOnly: true,
        rnReportPath,
        frameSamples: 1,
      });

      expect(result.allPassed).toBe(true);
      expect(result.wroteCorpus).toBe(false);
      expect(result.wroteRnReport).toBe(true);
      expect(fs.existsSync(rnReportPath)).toBe(true);

      const { corpus } = result;
      expect(corpus.freshnessPolicyDays).toBe(30);
      expect(corpus.diffThresholdPct).toBe(1.0);
      expect(corpus.commit.length).toBeGreaterThanOrEqual(7);
      expect(corpus.apps.length).toBe(PROOF_APP_SPECS.length);
      expect(corpus.apps.length).toBeGreaterThanOrEqual(13);

      // Embedded summary metrics (verified excludes unsupported packages)
      expect(corpus.rnTop100Verified).toBeGreaterThanOrEqual(80);
      expect(corpus.rnTop100Verified).toBe(corpus.rnTop100Total - corpus.rnTop100UnsupportedCount);
      expect(corpus.essentialsScorePct).toBeGreaterThan(80);
      expect(corpus.top100ScorePct).toBeGreaterThan(70);
      expect(corpus.sdkModules).toBeGreaterThanOrEqual(45);
      expect(corpus.sdkDeclarations).toBeGreaterThan(500);

      // Per-app live cross-engine measurements (zero self-diffs across all 3 platforms)
      const platforms = new Set(corpus.apps.map((a) => a.platform));
      expect(platforms.has('ios')).toBe(true);
      expect(platforms.has('rn')).toBe(true);
      expect(platforms.has('android')).toBe(true);

      for (const app of corpus.apps) {
        expect(app.status).toBe('verified');
        expect(app.diffPct).toBeLessThan(corpus.diffThresholdPct);
        expect(app.bootMs).toBeGreaterThan(0);
        expect(app.avgFrameMs).toBeGreaterThan(0);
        expect(app.nonBgPixels).toBeGreaterThan(500);
        expect(app.rgbaSha256).toMatch(/^[0-9a-f]{64}$/);
        if (app.platform === 'rn') {
          expect(app.verificationMode).toBe('fabric-vs-canonical');
        } else if (app.platform === 'ios') {
          expect(app.verificationMode).toBe('ca-commit-vs-canonical');
        } else if (app.platform === 'android') {
          expect(app.verificationMode).toBe('compose-opcm-vs-canonical');
        }
        expect(Number.isFinite(Date.parse(app.verifiedAt))).toBe(true);
        expect(app.commit).toBe(corpus.commit);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('CLI `bun scripts/run-proof-corpus.ts --check-only --json` exits 0 with valid JSON', () => {
    const proc = Bun.spawnSync(
      ['bun', 'scripts/run-proof-corpus.ts', '--check-only', '--json'],
      { cwd: REPO_ROOT }
    );
    expect(proc.exitCode).toBe(0);
    const parsed = JSON.parse(proc.stdout.toString('utf8')) as ProofCorpusDocument;
    expect(parsed.apps.length).toBeGreaterThanOrEqual(13);
    expect(parsed.rnTop100Verified).toBeGreaterThanOrEqual(80);
    expect(parsed.sdkModules).toBeGreaterThanOrEqual(45);
  });

  test('benchmarks/proof-corpus.json is fresh and contains embedded RN Top-100 & SDK parity metrics', () => {
    const corpus = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'benchmarks/proof-corpus.json'), 'utf8')
    ) as ProofCorpusDocument;

    expect(corpus.freshnessPolicyDays).toBe(30);
    expect(corpus.diffThresholdPct).toBe(1.0);
    expect(corpus.rnTop100Verified).toBeGreaterThanOrEqual(80);
    expect(corpus.essentialsScorePct).toBeGreaterThan(80);
    expect(corpus.top100ScorePct).toBeGreaterThan(70);
    expect(corpus.sdkModules).toBeGreaterThanOrEqual(45);
    expect(corpus.sdkDeclarations).toBeGreaterThan(500);
    expect(corpus.apps.length).toBeGreaterThanOrEqual(13);
    if (corpus.corpusKind === 'real-apps') {
      expect(corpus.apps.length).toBeGreaterThanOrEqual(16);
      expect(corpus.simulatorOracle).toContain('iOS 27.2');
      const oracleApps = corpus.apps.filter((a) => a.verificationMode === 'ios-simulator-oracle');
      expect(oracleApps.length).toBeGreaterThanOrEqual(16);
      for (const app of oracleApps) {
        expect(app.unmodifiedGitClean).toBe(true);
        expect(app.resolution).toBeDefined();
        expect(['1206x2622', '2622x1206']).toContain(app.resolution!);
      }
    }

    for (const app of corpus.apps) {
      expect(app.bootMs).toBeGreaterThan(0);
      expect(app.avgFrameMs).toBeGreaterThan(0);
      expect(app.diffPct).toBeLessThan(1.0);
      expect(app.status).toBe('verified');
    }
  });

  test('docs/proof/index.html has zero external CDNs, XSS escaping, filters, boot/FPS columns, and Top-100 card', () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'docs/proof/index.html'), 'utf8');

    // Zero external CDN scripts/stylesheets
    expect(html).not.toMatch(/https?:\/\/(cdn\.|unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.|fonts\.googleapis\.com)/i);
    // XSS-safe escaping helper
    expect(html).toContain('const esc =');
    expect(html).toContain('&amp;');
    expect(html).toContain('&lt;');
    expect(html).toContain('&quot;');
    // Filter controls
    expect(html).toContain('data-platform="all"');
    expect(html).toContain('data-platform="ios"');
    expect(html).toContain('data-platform="android"');
    expect(html).toContain('data-platform="cross"');
    expect(html).toContain('id="filter-framework"');
    expect(html).toContain('id="filter-freshness"');
    // Columns & Top-100 RN Execution Proof summary card
    expect(html).toContain('Boot Time');
    expect(html).toContain('Frame / FPS');
    expect(html).toContain('Top 100 RN Execution Proof');
  });

  test('.github/workflows/proof-corpus.yml has weekly cron, workflow_dispatch, checks, artifact upload, and no unsafe interpolation', () => {
    const yml = fs.readFileSync(
      path.join(REPO_ROOT, '.github/workflows/proof-corpus.yml'),
      'utf8'
    );

    expect(yml).toContain("cron: '0 4 * * 1'");
    expect(yml).toContain('workflow_dispatch:');
    expect(yml).toContain('bun scripts/run-proof-corpus.ts --check-only');
    expect(yml).toContain('bun test packages/qa/test/proof-runner-and-top100.test.ts packages/qa/test/ios-interface-and-proof.test.ts');
    expect(yml).toContain('actions/upload-artifact@v4');
    // Ensure no untrusted GitHub event context interpolation inside shell steps
    expect(yml).not.toMatch(/\$\{\{\s*github\.event\./);
  });
});
