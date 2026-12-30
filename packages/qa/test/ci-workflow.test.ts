import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertValidCiWorkflowYaml,
  CiWorkflowValidationError,
  validateCiWorkflowYaml,
} from '../src/ci-workflow-validator.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/ci.yml');

describe('Todo 25 [C6] — 2-Tier GitHub Actions CI Workflow Guardrails', () => {
  test('happy path: .github/workflows/ci.yml parses cleanly via Bun.YAML.parse and satisfies all 2-tier Bun-only guardrails', () => {
    expect(fs.existsSync(CI_WORKFLOW_PATH)).toBe(true);
    const yamlText = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');

    // Verify real YAML parsing succeeds via Bun.YAML.parse
    const parsed = Bun.YAML.parse(yamlText) as Record<string, any>;
    expect(parsed).toBeDefined();
    expect(typeof parsed).toBe('object');
    expect(parsed.on).toBeDefined();
    expect(parsed.on.pull_request).toBeDefined();
    expect(parsed.on.push).toBeDefined();
    expect(parsed.on.schedule).toBeDefined();
    expect(parsed.on.workflow_dispatch).toBeDefined();

    // Validate full guardrail suite
    const result = assertValidCiWorkflowYaml(yamlText);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.ubuntuJobs.length).toBeGreaterThanOrEqual(1);
    expect(result.windowsJobs.length).toBeGreaterThanOrEqual(1);
    expect(result.macosJobs.length).toBeGreaterThanOrEqual(1);
    expect(result.macosParityJobs.length).toBeGreaterThanOrEqual(1);

    // Explicit structural assertions on Tier 1 and Tier 2 jobs
    const ubuntuJob = parsed.jobs[result.ubuntuJobs[0]!];
    const windowsJob = parsed.jobs[result.windowsJobs[0]!];
    const macosSwiftJob = parsed.jobs[result.macosJobs[0]!];
    const macosParityJob = parsed.jobs[result.macosParityJobs[0]!];

    expect(ubuntuJob['runs-on']).toBe('ubuntu-latest');
    expect(
      ubuntuJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('bun run build:native')
      )
    ).toBe(true);
    expect(
      ubuntuJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('ctest --test-dir native/compositor/build')
      )
    ).toBe(true);
    expect(
      ubuntuJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('cross-platform-portability.test.ts')
      )
    ).toBe(true);

    expect(windowsJob['runs-on']).toBe('windows-latest');
    expect(
      windowsJob.steps.some((s: any) => s.uses === 'oven-sh/setup-bun@v2')
    ).toBe(true);
    expect(
      windowsJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('bun run build:native')
      )
    ).toBe(true);
    expect(
      windowsJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('ctest --test-dir native/compositor/build')
      )
    ).toBe(true);
    expect(
      windowsJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('dist/cli.js build')
      )
    ).toBe(true);
    expect(
      windowsJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('cross-platform-portability.test.ts')
      )
    ).toBe(true);
    expect(
      windowsJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('scripts/install.ps1')
      )
    ).toBe(true);

    expect(macosSwiftJob['runs-on']).toBe('macos-15');
    expect(macosSwiftJob.if).toContain('schedule');
    expect(macosSwiftJob.if).toContain('workflow_dispatch');
    expect(macosSwiftJob.if).toContain('run-macos-parity');
    expect(
      macosSwiftJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('test:swift')
      )
    ).toBe(true);

    expect(macosParityJob['runs-on']).toBe('xcode-27');
    expect(macosParityJob.if).toContain('schedule');
    expect(macosParityJob.if).toContain('workflow_dispatch');
    expect(macosParityJob.if).toContain('run-macos-parity');
    expect(
      macosParityJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('sw_vers')
      )
    ).toBe(true);
    expect(
      macosParityJob.steps.some(
        (s: any) =>
          typeof s.run === 'string' && s.run.includes('c4-sixteen-app-benchmark.test.ts')
      )
    ).toBe(true);
    expect(
      macosParityJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('bench:uikit-conformance')
      )
    ).toBe(true);
    expect(
      macosParityJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('bench:swiftui-conformance')
      )
    ).toBe(true);

    // Verify oven-sh/setup-bun@v2 on all tiers
    expect(
      ubuntuJob.steps.some((s: any) => s.uses === 'oven-sh/setup-bun@v2')
    ).toBe(true);
    expect(
      macosSwiftJob.steps.some((s: any) => s.uses === 'oven-sh/setup-bun@v2')
    ).toBe(true);
    expect(
      macosParityJob.steps.some((s: any) => s.uses === 'oven-sh/setup-bun@v2')
    ).toBe(true);

    // Verify pull-requests: write permission and pr-comment.ts usage
    const perms = ubuntuJob.permissions ?? parsed.permissions;
    expect(perms['pull-requests']).toBe('write');
    expect(
      ubuntuJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('packages/qa/src/pr-comment.ts')
      )
    ).toBe(true);
    expect(
      macosParityJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('packages/qa/src/pr-comment.ts')
      )
    ).toBe(true);

    // Verify static export smoke check on ubuntu-latest
    expect(
      ubuntuJob.steps.some(
        (s: any) => typeof s.run === 'string' && s.run.includes('dist/cli.js build')
      )
    ).toBe(true);

    // Verify xcode-27 parity job uploads failure diff artifacts
    expect(
      macosParityJob.steps.some(
        (s: any) => typeof s.uses === 'string' && s.uses.startsWith('actions/upload-artifact@v4')
      )
    ).toBe(true);
  });

  test('every Tier 1 test file exists and the race regression suites run on Ubuntu', () => {
    const yamlText = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');
    const tier1Run = yamlText.slice(
      yamlText.indexOf('Run Tier 1 cross-platform unit & integration tests'),
      yamlText.indexOf('Build CLI bundle & verify bun pm pack')
    );
    const listed: string[] = tier1Run.match(/packages\/[\w-]+\/test\/[\w.-]+\.test\.ts/g) ?? [];

    expect(listed.length).toBeGreaterThan(0);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.filter((file) => !fs.existsSync(path.join(REPO_ROOT, file)))).toEqual([]);

    const raceSuites = fs
      .readdirSync(path.join(REPO_ROOT, 'packages'))
      .flatMap((pkg) => {
        const testDir = path.join(REPO_ROOT, 'packages', pkg, 'test');
        return fs.existsSync(testDir)
          ? fs.readdirSync(testDir).map((name) => `packages/${pkg}/test/${name}`)
          : [];
      })
      .filter((file) => /-race\.test\.ts$/.test(file));
    expect(raceSuites.filter((file) => !listed.includes(file))).toEqual([]);
  });

  test('every Tier 1 Windows test file exists and has no duplicates', () => {
    const yamlText = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');
    const winStart = yamlText.indexOf('Run Tier 1 Windows cross-platform unit & integration tests');
    const winEnd = yamlText.indexOf('Build CLI bundle & smoke check Windows static export');
    expect(winStart).toBeGreaterThan(0);
    expect(winEnd).toBeGreaterThan(winStart);
    const winRun = yamlText.slice(winStart, winEnd);
    const listed: string[] = winRun.match(/packages\/[\w-]+\/(?:test|src\/__tests__)\/[\w.-]+\.test\.ts/g) ?? [];

    expect(listed.length).toBeGreaterThan(0);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.filter((file) => !fs.existsSync(path.join(REPO_ROOT, file)))).toEqual([]);
    expect(listed).toContain('packages/cli/test/cross-platform-portability.test.ts');
  });

  test('failure path: rejects workflow containing npx, npm, or node CLI invocations', () => {
    const baseYaml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');

    const withNpx = baseYaml.replace(
      'bun run build:cli',
      'npx openpeach --version'
    );
    const npxRes = validateCiWorkflowYaml(withNpx);
    expect(npxRes.valid).toBe(false);
    expect(npxRes.errors.some((e) => e.includes('Bun-only') && e.includes('npx'))).toBe(true);

    const withNpm = baseYaml.replace(
      'bun install --frozen-lockfile',
      'npm ci'
    );
    const npmRes = validateCiWorkflowYaml(withNpm);
    expect(npmRes.valid).toBe(false);
    expect(npmRes.errors.some((e) => e.includes('Bun-only') && e.includes('npm'))).toBe(true);

    const withNode = baseYaml.replace(
      'bun dist/cli.js build',
      'node dist/cli.js build'
    );
    expect(() => assertValidCiWorkflowYaml(withNode)).toThrow(CiWorkflowValidationError);
  });

  test('failure path: rejects simctl or xcodebuild inside ubuntu-latest job', () => {
    const baseYaml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');

    const withSimctl = baseYaml.replace(
      'bun run build:cli',
      'xcrun simctl list devices\n          bun run build:cli'
    );
    const simctlRes = validateCiWorkflowYaml(withSimctl);
    expect(simctlRes.valid).toBe(false);
    expect(simctlRes.errors.some((e) => e.includes('simctl'))).toBe(true);

    const withXcodebuild = baseYaml.replace(
      'bun run build:cli',
      'xcodebuild -version\n          bun run build:cli'
    );
    const xcodeRes = validateCiWorkflowYaml(withXcodebuild);
    expect(xcodeRes.valid).toBe(false);
    expect(xcodeRes.errors.some((e) => e.includes('xcodebuild'))).toBe(true);
  });

  test('failure path: rejects workflow missing macos-15 tier, missing oven-sh/setup-bun@v2, or requiring Cloudflare secrets on ubuntu-latest', () => {
    const baseYaml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');

    // Missing macos-15
    const withoutMacos = baseYaml.replace('runs-on: macos-15', 'runs-on: ubuntu-24.04');
    const noMacRes = validateCiWorkflowYaml(withoutMacos);
    expect(noMacRes.valid).toBe(false);
    expect(noMacRes.errors.some((e) => e.includes('macos-15'))).toBe(true);

    // Missing oven-sh/setup-bun@v2
    const withoutSetupBun = baseYaml.replace(
      'uses: oven-sh/setup-bun@v2',
      'uses: actions/setup-node@v4'
    );
    const noBunRes = validateCiWorkflowYaml(withoutSetupBun);
    expect(noBunRes.valid).toBe(false);
    expect(noBunRes.errors.some((e) => e.includes('oven-sh/setup-bun@v2'))).toBe(true);

    // Requiring paid Cloudflare secret in Tier 1
    const withCfSecret = baseYaml.replace(
      'GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
      'GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}'
    );
    const cfRes = validateCiWorkflowYaml(withCfSecret);
    expect(cfRes.valid).toBe(false);
    expect(cfRes.errors.some((e) => e.includes('Cloudflare'))).toBe(true);

    // Malformed YAML syntax
    const brokenYaml = 'name: broken\njobs:\n  tier1:\n    steps: [unterminated';
    const syntaxRes = validateCiWorkflowYaml(brokenYaml);
    expect(syntaxRes.valid).toBe(false);
    expect(syntaxRes.errors.some((e) => e.includes('YAML syntax error'))).toBe(true);
  });

  test('failure path: rejects missing xcode-27 parity tier, parity suites on macos-15, missing macOS 27 guard, or continue-on-error', () => {
    const baseYaml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');

    // Moving parity job off xcode-27 (e.g. onto macos-26)
    const parityOnMacos26 = baseYaml.replace('runs-on: xcode-27', 'runs-on: macos-26');
    const mac26Res = validateCiWorkflowYaml(parityOnMacos26);
    expect(mac26Res.valid).toBe(false);
    expect(mac26Res.errors.some((e) => e.includes('xcode-27'))).toBe(true);

    // Running SwiftUI conformance on macos-15
    const parityOnMacos15 = baseYaml.replace(
      'run: bun run test:swift',
      'run: |\n          bun run test:swift\n          bun run bench:swiftui-conformance'
    );
    const mac15ParityRes = validateCiWorkflowYaml(parityOnMacos15);
    expect(mac15ParityRes.valid).toBe(false);
    expect(
      mac15ParityRes.errors.some(
        (e) => e.includes('macos-15') && e.includes('bench:swiftui-conformance')
      )
    ).toBe(true);

    // Missing SwiftUI-14 conformance suite on xcode-27
    const withoutSwiftUi = baseYaml.replace(
      'run: bun run bench:swiftui-conformance',
      'run: echo skipped'
    );
    const noSwiftUiRes = validateCiWorkflowYaml(withoutSwiftUi);
    expect(noSwiftUiRes.valid).toBe(false);
    expect(noSwiftUiRes.errors.some((e) => e.includes('bench:swiftui-conformance'))).toBe(true);

    // Missing macOS 27 version guard
    const withoutSwVers = baseYaml.replace('sw_vers -productVersion', 'uname -s');
    const noSwVersRes = validateCiWorkflowYaml(withoutSwVers);
    expect(noSwVersRes.valid).toBe(false);
    expect(noSwVersRes.errors.some((e) => e.includes('sw_vers'))).toBe(true);

    // Disallowing continue-on-error: true
    const withContinueOnError = baseYaml.replace(
      'run: bun run bench:swiftui-conformance',
      'continue-on-error: true\n        run: bun run bench:swiftui-conformance'
    );
    const coeRes = validateCiWorkflowYaml(withContinueOnError);
    expect(coeRes.valid).toBe(false);
    expect(coeRes.errors.some((e) => e.includes('continue-on-error'))).toBe(true);
  });

  test('failure path: rejects missing windows-latest tier, simctl on Windows, or Cloudflare secrets on Windows', () => {
    const baseYaml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');

    const withoutWindows = baseYaml.replace('runs-on: windows-latest', 'runs-on: macos-14');
    const noWinRes = validateCiWorkflowYaml(withoutWindows);
    expect(noWinRes.valid).toBe(false);
    expect(noWinRes.errors.some((e) => e.includes('windows-latest'))).toBe(true);

    const winWithSimctl = baseYaml.replace(
      'pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/install.ps1 -Check',
      'xcrun simctl list devices\n          pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/install.ps1 -Check'
    );
    const winSimctlRes = validateCiWorkflowYaml(winWithSimctl);
    expect(winSimctlRes.valid).toBe(false);
    expect(winSimctlRes.errors.some((e) => e.includes('windows-latest') && e.includes('simctl'))).toBe(true);

    const winWithCf = baseYaml.replace(
      'pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/install.ps1 -Check',
      'Write-Host "${{ secrets.CLOUDFLARE_API_TOKEN }}"\n          pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/install.ps1 -Check'
    );
    const winCfRes = validateCiWorkflowYaml(winWithCf);
    expect(winCfRes.valid).toBe(false);
    expect(winCfRes.errors.some((e) => e.includes('windows-latest') && e.includes('Cloudflare'))).toBe(true);
  });
});
