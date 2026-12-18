import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  filterManifestApps,
  parseSetupArgs,
  setupExternalApps,
} from '../../../benchmarks/setup-external-apps.ts';
import {
  assertExternalAppGitClean,
  auditExternalAppGitClean,
  ChromeBinaryNotFoundError,
  DirtyExternalAppError,
  loadBenchmarkManifest,
  ManifestValidationError,
  NetworkReplayMissError,
  NetworkReplayTape,
  normalizeReplayUrl,
  resolveBaselinePngPath,
  resolveChromeBinary,
  resolveExternalAppsRoot,
  validateManifestV2,
} from '../src/index.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'benchmarks/external-apps-manifest.json');
const EXTERNAL_APPS_ROOT = resolveExternalAppsRoot(REPO_ROOT);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('Todo 19 — Manifest v2 Schema & Committed Baselines', () => {
  test('loads benchmarks/external-apps-manifest.json as valid Manifest v2 with 10 core apps and committed benchmarks/baselines/ PNGs', () => {
    const manifest = loadBenchmarkManifest(MANIFEST_PATH);
    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.simulator.width).toBe(1206);
    expect(manifest.simulator.height).toBe(2622);
    expect(manifest.simulator.scale).toBe(3);

    const coreApps = manifest.apps.filter((a) => a.tier === 'core');
    expect(coreApps.length).toBe(10);

    const rnOrExpo = coreApps.filter((a) => a.platform === 'rn' || a.platform === 'expo');
    const swiftui = coreApps.filter((a) => a.platform === 'swiftui');
    expect(rnOrExpo.length).toBe(5);
    expect(swiftui.length).toBe(5);

    for (const app of coreApps) {
      expect(app.repoUrl.startsWith('https://')).toBe(true);
      expect(app.commitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(app.subdir.length).toBeGreaterThan(0);
      expect(app.entry.length).toBeGreaterThan(0);
      expect(app.baselineDir).toBe(`benchmarks/baselines/${app.id}`);
      expect(app.baselineDir.includes('.omo/')).toBe(false);
      expect((app.baselinePng ?? '').includes('.omo/')).toBe(false);

      const absBaseline = resolveBaselinePngPath(REPO_ROOT, app);
      expect(fs.existsSync(absBaseline)).toBe(true);
      expect(fs.statSync(absBaseline).size).toBeGreaterThan(1024);
    }
  });

  test('validates optional complex-app fields (networkReplayFixture + interactionSteps) and rejects invalid v1/.omo/ schemas', () => {
    const validComplex = validateManifestV2({
      schemaVersion: 2,
      simulator: {
        name: 'CW-iPhone17',
        udid: 'test-udid',
        runtime: 'iOS 27.2',
        width: 1206,
        height: 2622,
        scale: 3,
      },
      apps: [
        {
          id: 'complex-query-app',
          name: 'Complex Query App',
          tier: 'complex',
          platform: 'expo',
          repoUrl: 'https://github.com/example/query-app.git',
          commitSha: '1234567890abcdef1234567890abcdef12345678',
          subdir: '.',
          entry: 'app/_layout.tsx',
          baselineDir: 'benchmarks/baselines/complex-query-app',
          networkReplayFixture: 'benchmarks/fixtures/complex-query-app.json',
          interactionSteps: [
            { name: 'open-detail', action: 'tap', target: 'item-1', captureBaseline: 'detail.png' },
          ],
        },
      ],
    });
    expect(validComplex.apps[0]!.framework).toBe('react-native');
    expect(validComplex.apps[0]!.networkReplayFixture).toBe(
      'benchmarks/fixtures/complex-query-app.json'
    );
    expect(validComplex.apps[0]!.interactionSteps?.length).toBe(1);

    // Reject v1 schemaVersion
    expect(() =>
      validateManifestV2({
        schemaVersion: '1.0.0',
        simulator: validComplex.simulator,
        apps: validComplex.apps,
      })
    ).toThrow(ManifestValidationError);

    // Reject .omo/ baselineDir
    expect(() =>
      validateManifestV2({
        schemaVersion: 2,
        simulator: validComplex.simulator,
        apps: [
          {
            ...validComplex.apps[0]!,
            baselineDir: '.omo/evidence/baselines/bad',
            baselinePng: '.omo/evidence/baselines/bad/initial.png',
          },
        ],
      })
    ).toThrow(ManifestValidationError);

    // Reject invalid tier
    expect(() =>
      validateManifestV2({
        schemaVersion: 2,
        simulator: validComplex.simulator,
        apps: [{ ...validComplex.apps[0]!, tier: 'nightly' }],
      })
    ).toThrow(ManifestValidationError);
  });
});

describe('Todo 19 — Deterministic Network Replay (network-replay.ts)', () => {
  test('Happy path: replays TanStack Query fetch("https://api.example.test/items") deterministically offline with URL normalization and JSON fixture round-trip', async () => {
    const tape = new NetworkReplayTape();
    tape.recordJson('GET', 'https://API.EXAMPLE.TEST:443/items?b=2&a=1#frag', {
      items: [
        { id: 1, title: 'Offline Task A' },
        { id: 2, title: 'Offline Task B' },
      ],
      source: 'replay-fixture',
    });
    tape.recordJson('GET', 'https://api.example.test/items', {
      items: [{ id: 10, title: 'Default Feed' }],
    });

    // Save to fixture file and reload
    const tmpDir = makeTempDir('openpeach-replay-');
    const fixturePath = path.join(tmpDir, 'tanstack-fixture.json');
    tape.saveToFile(fixturePath);
    const reloaded = NetworkReplayTape.loadFromFile(fixturePath);

    // Normalized URL matching across param order, host casing, default port, and fragment
    expect(normalizeReplayUrl('https://API.EXAMPLE.TEST:443/items?b=2&a=1#top')).toBe(
      'https://api.example.test/items?a=1&b=2'
    );

    const originalFetch = globalThis.fetch;
    const result = await reloaded.withGlobalFetch(async () => {
      // Simulate TanStack Query queryFn calling global fetch() with offline network
      const r1 = await fetch('https://api.example.test/items');
      const d1 = (await r1.json()) as { items: Array<{ id: number; title: string }> };

      const r2 = await fetch('https://api.example.test/items?a=1&b=2');
      const d2 = (await r2.json()) as { items: Array<{ id: number; title: string }>; source: string };

      return { d1, d2 };
    });

    expect(globalThis.fetch).toBe(originalFetch);
    expect(result.d1.items).toEqual([{ id: 10, title: 'Default Feed' }]);
    expect(result.d2.source).toBe('replay-fixture');
    expect(result.d2.items.length).toBe(2);
    expect(reloaded.getStats()).toEqual({ hits: 2, misses: 0, recordedCount: 2 });
  });

  test('Failure path: unrecorded URL under strict replay mode throws deterministic NetworkReplayMissError without accidental live fetch', async () => {
    const tape = new NetworkReplayTape();
    tape.recordJson('GET', 'https://api.example.test/items', { ok: true });

    const originalFetch = globalThis.fetch;
    let caught: unknown = null;

    await tape.withGlobalFetch(
      async () => {
        try {
          await fetch('https://api.example.test/unrecorded-endpoint?x=1');
        } catch (err) {
          caught = err;
        }
      },
      { strict: true }
    );

    expect(globalThis.fetch).toBe(originalFetch);
    expect(caught).toBeInstanceOf(NetworkReplayMissError);
    expect((caught as NetworkReplayMissError).code).toBe('NETWORK_REPLAY_MISS');
    expect((caught as NetworkReplayMissError).message).toContain(
      'GET https://api.example.test/unrecorded-endpoint?x=1'
    );
    expect(tape.getStats().misses).toBe(1);
  });
});

describe('Todo 19 — Parameterized CHROME_BIN Resolution', () => {
  test('Happy path: resolves CHROME_BIN env override, macOS Chrome, and Linux chromium/google-chrome', () => {
    // 1. Explicit CHROME_BIN override
    const fromEnv = resolveChromeBinary({
      env: { CHROME_BIN: '/custom/bin/chromium' },
      platform: 'linux',
      existsSync: (p) => p === '/custom/bin/chromium',
    });
    expect(fromEnv).toBe('/custom/bin/chromium');

    // 2. macOS auto-discovery
    const macPath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const fromMac = resolveChromeBinary({
      env: {},
      platform: 'darwin',
      existsSync: (p) => p === macPath,
      whichSync: () => null,
    });
    expect(fromMac).toBe(macPath);

    // 3. Linux PATH auto-discovery
    const fromLinux = resolveChromeBinary({
      env: {},
      platform: 'linux',
      existsSync: (p) => p === '/usr/local/bin/chromium',
      whichSync: (bin) => (bin === 'chromium' ? '/usr/local/bin/chromium' : null),
    });
    expect(fromLinux).toBe('/usr/local/bin/chromium');

    // 4. Real local resolution on current machine
    const localChrome = resolveChromeBinary();
    expect(fs.existsSync(localChrome)).toBe(true);
  });

  test('Failure path: invalid CHROME_BIN=/nonexistent/chrome throws clear ChromeBinaryNotFoundError diagnostic', () => {
    let err: unknown = null;
    try {
      resolveChromeBinary({
        env: { CHROME_BIN: '/nonexistent/chrome' },
        existsSync: () => false,
      });
    } catch (e) {
      err = e;
    }

    expect(err).toBeInstanceOf(ChromeBinaryNotFoundError);
    expect((err as ChromeBinaryNotFoundError).code).toBe('CHROME_BIN_NOT_FOUND');
    expect((err as ChromeBinaryNotFoundError).requestedPath).toBe('/nonexistent/chrome');
    expect((err as ChromeBinaryNotFoundError).message).toContain('CHROME_BIN');
    expect((err as ChromeBinaryNotFoundError).message).toContain('/nonexistent/chrome');

    // Also throws clear diagnostic when nothing is installed
    expect(() =>
      resolveChromeBinary({
        env: {},
        platform: 'linux',
        existsSync: () => false,
        whichSync: () => null,
      })
    ).toThrow(ChromeBinaryNotFoundError);
  });
});

describe('Todo 19 — Zero-Dirty-Tree Setup & external-apps/ Git Invariant', () => {
  const hasExternalAppsCheckout = fs.existsSync(
    path.join(EXTERNAL_APPS_ROOT, 'external-apps/expo-examples')
  );

  test.skipIf(!hasExternalAppsCheckout)('Happy path: all core external-apps/ repos pass verifyOnly setup with empty git status --porcelain', () => {
    const report = setupExternalApps({
      tier: 'core',
      verifyOnly: true,
      manifestPath: MANIFEST_PATH,
      rootDir: EXTERNAL_APPS_ROOT,
    });

    expect(report.allClean).toBe(true);
    expect(report.selectedApps.length).toBe(10);
    expect(report.repos.length).toBeGreaterThanOrEqual(5);
    for (const repo of report.repos) {
      expect(repo.audit?.clean).toBe(true);
      expect(repo.audit?.statusLines).toEqual([]);
      expect(repo.audit?.diffLines).toBe(0);
    }
  });

  test('CLI arg parser & manifest filter support --tier, --platform, --app, --install-deps, --verify-only', () => {
    const parsed = parseSetupArgs([
      '--tier=core',
      '--platform=rn,expo',
      '--install-deps',
      '--dry-run',
    ]);
    expect(parsed.tier).toBe('core');
    expect(parsed.platforms).toEqual(['rn', 'expo']);
    expect(parsed.installDeps).toBe(true);
    expect(parsed.dryRun).toBe(true);

    const manifest = loadBenchmarkManifest(MANIFEST_PATH);
    const filtered = filterManifestApps(manifest, parsed);
    expect(filtered.length).toBe(5);
    expect(filtered.every((a) => a.platform === 'rn' || a.platform === 'expo')).toBe(true);
  });

  test('Failure path: dirty file inside an external repo immediately triggers DirtyExternalAppError (DIRTY_EXTERNAL_APP)', () => {
    const tmpRepo = makeTempDir('openpeach-dirty-repo-');
    const init = Bun.spawnSync(['git', 'init'], { cwd: tmpRepo, stdout: 'pipe', stderr: 'pipe' });
    expect(init.exitCode).toBe(0);
    fs.writeFileSync(path.join(tmpRepo, 'README.md'), '# Clean\n', 'utf8');
    Bun.spawnSync(['git', 'add', 'README.md'], { cwd: tmpRepo, stdout: 'pipe', stderr: 'pipe' });
    Bun.spawnSync(
      ['git', '-c', 'user.name=Test', '-c', 'user.email=test@openpeach.dev', 'commit', '-m', 'init'],
      { cwd: tmpRepo, stdout: 'pipe', stderr: 'pipe' }
    );

    // Clean initially
    const cleanAudit = auditExternalAppGitClean(tmpRepo);
    expect(cleanAudit.clean).toBe(true);

    // Introduce untracked bun.lock -> must fail loudly
    fs.writeFileSync(path.join(tmpRepo, 'bun.lock'), 'lockfile\n', 'utf8');
    let err: unknown = null;
    try {
      assertExternalAppGitClean(tmpRepo);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(DirtyExternalAppError);
    expect((err as DirtyExternalAppError).code).toBe('DIRTY_EXTERNAL_APP');
    expect((err as DirtyExternalAppError).statusLines.some((l) => l.includes('bun.lock'))).toBe(true);
  });
});

describe('NetworkReplayTape request keying', () => {
  test('POST entries with different request bodies are kept apart and replayed by body', async () => {
    const tape = new NetworkReplayTape();
    const url = 'https://api.example.test/graphql';
    tape.record('POST', url, { status: 200, body: '{"data":"A"}' }, '{"q":"A"}');
    tape.record('POST', url, { status: 200, body: '{"data":"B"}' }, '{"q":"B"}');
    expect(tape.getStats().recordedCount).toBe(2);

    const reloaded = NetworkReplayTape.fromJSON(tape.toJSON());
    const replayFetch = reloaded.createFetch();
    const b = await replayFetch(url, { method: 'POST', body: '{"q":"B"}' });
    const a = await replayFetch(new Request(url, { method: 'POST', body: '{"q":"A"}' }));
    expect(await b.text()).toBe('{"data":"B"}');
    expect(await a.text()).toBe('{"data":"A"}');
    expect(reloaded.has('POST', url, '{"q":"C"}')).toBe(false);
    // Ambiguous without a body: two candidates, no guess
    expect(reloaded.has('POST', url)).toBe(false);
  });

  test('GET bodies are ignored and legacy tapes without body hashes still replay', () => {
    const tape = new NetworkReplayTape();
    tape.record('GET', 'https://api.example.test/items', { status: 200, body: 'x' }, 'ignored');
    expect(tape.toObject().entries[0]!.requestBodyHash).toBeUndefined();

    const legacy = NetworkReplayTape.fromObject({
      version: 1,
      entries: [
        { method: 'POST', url: 'https://api.example.test/graphql', response: { status: 200, headers: {}, body: 'old' } },
      ],
    });
    expect(legacy.replay('POST', 'https://api.example.test/graphql', '{"q":"any"}')?.body).toBe('old');

    const single = new NetworkReplayTape();
    single.record('POST', 'https://api.example.test/graphql', { status: 200, body: 'one' }, '{"q":"A"}');
    expect(single.replay('POST', 'https://api.example.test/graphql')?.body).toBe('one');
  });

  test('root path matches with or without trailing slash', () => {
    const tape = new NetworkReplayTape();
    tape.record('GET', 'https://api.example.test', { status: 200, body: '' });
    expect(tape.has('GET', 'https://api.example.test/')).toBe(true);
    expect(normalizeReplayUrl('https://api.example.test?b=1')).toBe('https://api.example.test/?b=1');
    expect(normalizeReplayUrl('https://api.example.test/?b=1')).toBe('https://api.example.test/?b=1');
  });

  test('query parameters sort by code point, not locale collation', () => {
    // localeCompare puts "a" before "B" and "ä" before "b"; code-point order is B < a < b < ä
    expect(normalizeReplayUrl('/q?a=1&%C3%A4=2&B=3&b=4')).toBe('/q?B=3&a=1&b=4&%C3%A4=2');
  });
});
