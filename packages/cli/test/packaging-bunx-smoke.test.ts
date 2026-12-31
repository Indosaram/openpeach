import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const BUNDLED_FONTS_DIR = path.join(REPO_ROOT, 'packages', 'core', 'assets', 'fonts');
export const MAX_TARBALL_BYTES = Math.floor(6.0 * 1024 * 1024); // 6.0 MB hard ceiling (6,291,456 bytes, includes SwiftPM CryptoKitVendor BoringSSL)
export const MAX_BUNDLED_FONT_BYTES = 512_000; // 500 KB per bundled font file
const FORBIDDEN_PROPRIETARY_FONT_RE =
  /(SF[\s_-]?Pro|SFUI|SF[\s_-]?Symbols|SFNS(Mono|Rounded)?|AppleSDGothicNeo|Hiragino)/i;

export interface BundledFontAuditEntry {
  name: string;
  bytes: number;
}

export interface BundledFontBudgetResult {
  ok: boolean;
  fonts: BundledFontAuditEntry[];
  violations: string[];
}

export function validateBundledFontsDir(fontsDir: string): BundledFontBudgetResult {
  const entries = fs.readdirSync(fontsDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  const fonts: BundledFontAuditEntry[] = [];
  const violations: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = path.join(fontsDir, entry.name);
    const bytes = fs.statSync(fullPath).size;
    const isFontFile = /\.(ttf|otf|ttc|woff2?)$/i.test(entry.name);

    if (FORBIDDEN_PROPRIETARY_FONT_RE.test(entry.name)) {
      violations.push(`Proprietary Apple font filename forbidden: ${entry.name}`);
    }
    if (isFontFile) {
      fonts.push({ name: entry.name, bytes });
      if (bytes > MAX_BUNDLED_FONT_BYTES) {
        violations.push(
          `Bundled font ${entry.name} exceeds 500 KB budget: ${bytes} bytes > ${MAX_BUNDLED_FONT_BYTES} bytes`
        );
      }
    }
  }

  return {
    ok: violations.length === 0,
    fonts,
    violations,
  };
}

const RN_RUNTIME_ENTRIES = [
  'packages/react-native/src/index.ts',
  'packages/react-native/src/openpeach-kit.ts',
  ...['expo-core', 'expo-extended', 'expo-router', 'gesture-handler', 'reanimated', 'storage', 'svg'].map(
    (name) => `packages/react-native/src/runtime/${name}.ts`
  ),
];

function collectSourceImports(entries: string[]): string[] {
  const transpilers = {
    '.ts': new Bun.Transpiler({ loader: 'ts' }),
    '.tsx': new Bun.Transpiler({ loader: 'tsx' }),
  };
  const seen = new Set<string>();
  const queue = entries.map((entry) => path.join(REPO_ROOT, entry));
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const transpiler = transpilers[path.extname(file) as keyof typeof transpilers];
    if (!transpiler) continue;
    for (const { path: specifier } of transpiler.scanImports(fs.readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('.')) queue.push(Bun.resolveSync(specifier, path.dirname(file)));
    }
  }
  return [...seen].map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/')).sort();
}

const PACK_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'op-pack-test-'));
const SMOKE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'op-bunx-smoke-'));

let tarballPath = '';

afterAll(() => {
  fs.rmSync(PACK_DIR, { recursive: true, force: true });
  fs.rmSync(SMOKE_DIR, { recursive: true, force: true });
});

function runBun(args: string[], cwd: string, extraEnv?: Record<string, string>) {
  const proc = Bun.spawnSync(['bun', ...args], {
    cwd,
    env: {
      ...process.env,
      ...extraEnv,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString('utf8'),
    stderr: proc.stderr.toString('utf8'),
  };
}

describe('Todo 13/16 [C5] — Single-Package @openpeach/cli bunx CLI Bundle & Pack Smoke Test', () => {
  test('builds CLI + browser runtime and produces clean <= 6.0 MB tarball with zero demo .wasm, oversized fonts, or Apple fonts', () => {
    const fontAudit = validateBundledFontsDir(BUNDLED_FONTS_DIR);
    expect(fontAudit.violations).toEqual([]);
    expect(fontAudit.ok).toBe(true);
    expect(fontAudit.fonts.length).toBeGreaterThanOrEqual(2);
    for (const f of fontAudit.fonts) {
      expect(f.bytes).toBeLessThanOrEqual(MAX_BUNDLED_FONT_BYTES);
    }

    const buildRes = runBun(['run', 'build:cli'], REPO_ROOT);
    expect(buildRes.exitCode).toBe(0);

    const cliBundlePath = path.join(REPO_ROOT, 'dist', 'cli.js');
    const cliMapPath = path.join(REPO_ROOT, 'dist', 'cli.js.map');
    const browserBundlePath = path.join(
      REPO_ROOT,
      'packages',
      'web',
      'public',
      'openpeach-browser-runtime.js'
    );
    expect(fs.existsSync(cliBundlePath)).toBe(true);
    expect(fs.existsSync(cliMapPath)).toBe(true);
    expect(fs.existsSync(browserBundlePath)).toBe(true);
    expect(fs.readFileSync(cliBundlePath, 'utf8').startsWith('#!/usr/bin/env bun\n')).toBe(true);

    const packRes = runBun(['pm', 'pack', '--destination', PACK_DIR], REPO_ROOT);
    expect(packRes.exitCode).toBe(0);

    const tgzFiles = fs.readdirSync(PACK_DIR).filter((f) => f.endsWith('.tgz'));
    expect(tgzFiles.length).toBe(1);
    expect(tgzFiles[0]).toMatch(/^openpeach-cli-.*\.tgz$/);
    tarballPath = path.join(PACK_DIR, tgzFiles[0]!);

    const stat = fs.statSync(tarballPath);
    expect(stat.size).toBeGreaterThan(100_000);
    expect(stat.size).toBeLessThanOrEqual(MAX_TARBALL_BYTES);

    const tarListProc = Bun.spawnSync(['tar', '-tzf', tarballPath], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(tarListProc.exitCode).toBe(0);
    const entries = tarListProc.stdout
      .toString('utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    // Required allowlist artifacts
    expect(entries).toContain('package/package.json');
    expect(entries).toContain('package/dist/cli.js');
    expect(entries).toContain('package/packages/core/assets/fonts/Inter-Variable.ttf');
    expect(entries).toContain('package/packages/core/assets/fonts/JetBrainsMono-Variable.ttf');
    expect(entries).toContain('package/packages/core/assets/fonts/LICENSE.txt');
    expect(entries).toContain('package/packages/web/public/index.html');
    expect(entries).toContain('package/packages/web/public/compositor-worker.js');
    expect(entries).toContain('package/packages/web/public/openpeach-browser-runtime.js');
    expect(entries).toContain('package/packages/web/public/openpeach_engine.wasm');
    expect(entries).toContain('package/README.md');
    expect(entries).toContain('package/LICENSE');
    if (fs.existsSync(path.join(REPO_ROOT, 'SKILL.md'))) {
      expect(entries).toContain('package/SKILL.md');
    }

    const packedPkgJson = Bun.spawnSync(['tar', '-xOzf', tarballPath, 'package/package.json'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(packedPkgJson.exitCode).toBe(0);
    const pkgMeta = JSON.parse(packedPkgJson.stdout.toString('utf8')) as {
      name?: string;
      bin?: Record<string, string>;
      publishConfig?: { access?: string };
    };
    expect(pkgMeta.name).toBe('@openpeach/cli');
    expect(pkgMeta.bin?.openpeach).toBe('./dist/cli.js');
    expect(pkgMeta.publishConfig?.access).toBe('public');
    // Brand assets served by `serve` and copied by static export resolve from docs/ in an installed package.
    const webManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/site.webmanifest'), 'utf8')) as {
      icons: Array<{ src: string }>;
    };
    for (const asset of [
      'favicon.ico',
      'favicon.svg',
      'apple-touch-icon.png',
      'site.webmanifest',
      ...webManifest.icons.map((icon) => icon.src.replace(/^\.\//, '')),
    ]) {
      expect(entries).toContain(`package/docs/${asset}`);
    }
    expect(entries.some((e) => e.startsWith('package/swift/OpenPeachSDK/'))).toBe(true);

    // `run` and `mcp` bundle these from source on the user's machine, so every file they import must ship.
    expect(entries).toContain('package/packages/react-native/native/OpenPeachRNDeviceModule.c');
    const packed = new Set(entries);
    expect(collectSourceImports(RN_RUNTIME_ENTRIES).filter((file) => !packed.has(`package/${file}`))).toEqual([]);

    // Forbidden blobs & proprietary/internal files
    expect(entries.some((e) => e.includes('openpeach_landmarks.wasm'))).toBe(false);
    expect(entries.some((e) => e.includes('openpeach_swift.wasm'))).toBe(false);
    expect(entries.some((e) => e.includes('.omo/'))).toBe(false);
    expect(entries.some((e) => e.includes('external-apps/'))).toBe(false);
    expect(entries.some((e) => e.includes('benchmarks/baselines/'))).toBe(false);
    expect(entries.some((e) => e.includes('/System/Library/Fonts'))).toBe(false);
    expect(
      entries.some((e) => /\.(ttf|otf|ttc|woff2?)$/i.test(e) && FORBIDDEN_PROPRIETARY_FONT_RE.test(e))
    ).toBe(false);
  }, 60_000);

  test('negative font budget gate: rejects synthetic 600 KB .ttf and proprietary Apple font filenames', () => {
    const tmpFontDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-font-budget-neg-'));
    try {
      const dummyOversizedPath = path.join(tmpFontDir, 'DummyOversized-Regular.ttf');
      fs.writeFileSync(dummyOversizedPath, Buffer.alloc(600 * 1024, 0x41));
      const oversizedResult = validateBundledFontsDir(tmpFontDir);
      expect(oversizedResult.ok).toBe(false);
      expect(oversizedResult.violations.some((v) => v.includes('DummyOversized-Regular.ttf'))).toBe(
        true
      );
      expect(oversizedResult.violations.some((v) => v.includes('500 KB'))).toBe(true);

      const proprietaryPath = path.join(tmpFontDir, 'SF-Pro-Display.ttf');
      fs.writeFileSync(proprietaryPath, Buffer.alloc(16 * 1024, 0x42));
      const proprietaryResult = validateBundledFontsDir(tmpFontDir);
      expect(proprietaryResult.ok).toBe(false);
      expect(proprietaryResult.violations.some((v) => v.includes('SF-Pro-Display.ttf'))).toBe(true);
    } finally {
      fs.rmSync(tmpFontDir, { recursive: true, force: true });
    }
  });

  test('happy path: isolated /tmp install runs OPENPEACH_DISABLE_SYSTEM_FONTS=1 bunx openpeach --version, --help, and test', () => {
    expect(fs.existsSync(tarballPath)).toBe(true);

    fs.writeFileSync(
      path.join(SMOKE_DIR, 'package.json'),
      JSON.stringify({ name: 'op-bunx-smoke-fixture', private: true }, null, 2),
      'utf8'
    );

    const addRes = runBun(['add', tarballPath], SMOKE_DIR);
    expect(addRes.exitCode).toBe(0);

    const env = { OPENPEACH_DISABLE_SYSTEM_FONTS: '1' };

    const versionProc = Bun.spawnSync(['bunx', 'openpeach', '--version'], {
      cwd: SMOKE_DIR,
      env: { ...process.env, ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(versionProc.exitCode).toBe(0);
    const pkgVersion = (
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
        version: string;
      }
    ).version;
    expect(versionProc.stdout.toString('utf8')).toContain(pkgVersion);

    const helpProc = Bun.spawnSync(['bunx', 'openpeach', '--help'], {
      cwd: SMOKE_DIR,
      env: { ...process.env, ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(helpProc.exitCode).toBe(0);
    const helpOut = helpProc.stdout.toString('utf8');
    expect(helpOut).toContain('Usage:');
    expect(helpOut).toContain('openpeach run');
    expect(helpOut).toContain('engine=');

    const testProc = Bun.spawnSync(['bunx', 'openpeach', 'test'], {
      cwd: SMOKE_DIR,
      env: { ...process.env, ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(testProc.exitCode).toBe(0);
  }, 60_000);

  test('failure path: isolated /tmp bunx openpeach unknown-subcommand exits non-zero with helpful usage and zero stack trace or ENOENT', () => {
    const proc = Bun.spawnSync(['bunx', 'openpeach', 'unknown-subcommand'], {
      cwd: SMOKE_DIR,
      env: { ...process.env, OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    expect(proc.exitCode).not.toBe(0);
    const stderr = proc.stderr.toString('utf8');
    expect(stderr).toContain('Unknown command "unknown-subcommand"');
    expect(stderr).toContain('Usage:');
    expect(stderr).not.toContain('ENOENT');
    expect(stderr).not.toMatch(/^\s+at\s+/m);
  }, 30_000);
});
