import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatCompatReport,
  formatDoctorReport,
  runDoctorChecks,
  scanProjectCompat,
  type CompatReport,
  type DoctorReport,
} from '../src/commands/doctor.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_PATH = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runCli(args: string[], envOverrides?: Record<string, string | undefined>) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') env[k] = v;
  }
  if (envOverrides) {
    for (const [k, v] of Object.entries(envOverrides)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  const proc = Bun.spawnSync(['bun', CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 15000,
  });
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString('utf8'),
    stderr: proc.stderr.toString('utf8'),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('openpeach doctor', () => {
  test('runDoctorChecks returns structured PASS/WARN checks without leaking API keys', () => {
    const fakeSecret = 'sk_test_super_secret_do_not_leak_987654321';
    const prev = process.env.BOX_API_KEY;
    process.env.BOX_API_KEY = fakeSecret;
    try {
      const report = runDoctorChecks();
      expect(report.ok).toBe(true);
      expect(report.summary.fail).toBe(0);
      expect(report.checks.length).toBeGreaterThanOrEqual(7);

      const ids = new Set(report.checks.map((c) => c.id));
      expect(ids.has('bun')).toBe(true);
      expect(ids.has('platform')).toBe(true);
      expect(ids.has('canvaskit')).toBe(true);
      expect(ids.has('native-skia')).toBe(true);
      expect(ids.has('swift-toolchain')).toBe(true);
      expect(ids.has('chrome')).toBe(true);
      expect(ids.has('xenoci-auth')).toBe(true);

      const authCheck = report.checks.find((c) => c.id === 'xenoci-auth');
      expect(authCheck?.status).toBe('PASS');
      expect(authCheck?.detail).toContain('BOX_API_KEY');
      expect(JSON.stringify(report)).not.toContain(fakeSecret);

      const text = formatDoctorReport(report);
      expect(text).toContain('OpenPeach Doctor');
      expect(text).toContain('Summary:');
      expect(text).not.toContain(fakeSecret);
    } finally {
      if (prev === undefined) delete process.env.BOX_API_KEY;
      else process.env.BOX_API_KEY = prev;
    }
  });

  test('CLI doctor --json emits valid JSON and exits 0', () => {
    const secret = 'xeno_secret_token_never_expose_12345';
    const res = runCli(['doctor', '--json'], { XENOCI_API_KEY: secret });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).not.toContain(secret);
    const parsed = JSON.parse(res.stdout) as DoctorReport;
    expect(parsed.ok).toBe(true);
    expect(parsed.bunVersion).toBeTruthy();
    expect(parsed.checks.some((c) => c.id === 'xenoci-auth' && c.status === 'PASS')).toBe(true);
  });

  test('CLI --help documents doctor and compat commands', () => {
    const res = runCli(['--help']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('openpeach doctor');
    expect(res.stdout).toContain('openpeach compat');
  });
});

describe('openpeach compat', () => {
  test('scans examples/rn-app as react-native with high Zero-VM readiness', () => {
    const report = scanProjectCompat(path.join(REPO_ROOT, 'examples/rn-app'));
    expect(report.framework).toBe('react-native');
    expect(report.scanDurationMs).toBeLessThan(1000);
    expect(report.zeroVmReadinessPct).toBe(100);
    expect(report.modules.supported.some((m) => m.name === '@openpeach/react-native')).toBe(true);
    expect(report.modules.nativeRequired.length).toBe(0);
    expect(report.recommendedCommand).toContain('bunx @openpeach/cli run');
  });

  test('scans examples/counter-app as openpeach-sdk with 100% readiness', () => {
    const report = scanProjectCompat(path.join(REPO_ROOT, 'examples/counter-app'));
    expect(report.framework).toBe('openpeach-sdk');
    expect(report.scanDurationMs).toBeLessThan(1000);
    expect(report.zeroVmReadinessPct).toBe(100);
    expect(report.modules.supported.some((m) => m.name === '@openpeach/sdk')).toBe(true);
    expect(report.recommendedCommand).toContain('bunx @openpeach/cli serve');
  });

  test('scans examples/android-compose-app as android-compose', () => {
    const report = scanProjectCompat(path.join(REPO_ROOT, 'examples/android-compose-app'));
    expect(report.framework).toBe('android-compose');
    expect(report.scanDurationMs).toBeLessThan(1000);
    expect(report.zeroVmReadinessPct).toBe(100);
    expect(report.modules.nativeRequired.length).toBe(0);
    expect(report.recommendedCommand).toContain('--device pixel-9');
  });

  test('classifies supported, shimmed, and native-required modules in temp project', () => {
    const dir = makeTempDir('openpeach-compat-native-');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'ble-camera-demo',
        dependencies: {
          expo: '^52.0.0',
          'react-native': '0.76.0',
          'expo-location': '~18.0.0',
          'react-native-ble-plx': '^3.2.0',
          'expo-camera': '~16.0.0',
        },
      })
    );
    fs.writeFileSync(
      path.join(dir, 'App.tsx'),
      `import React from 'react';\nimport * as Location from 'expo-location';\nimport { BleManager } from 'react-native-ble-plx';\nexport default function App() { return null; }\n`
    );

    const report = scanProjectCompat(dir);
    expect(report.framework).toBe('expo');
    expect(report.scanDurationMs).toBeLessThan(1000);
    expect(report.modules.supported.map((m) => m.name)).toContain('expo');
    expect(report.modules.supported.map((m) => m.name)).toContain('react-native');
    expect(report.modules.shimmed.map((m) => m.name)).toContain('expo-location');
    expect(report.modules.nativeRequired.map((m) => m.name)).toContain('react-native-ble-plx');
    expect(report.modules.nativeRequired.map((m) => m.name)).toContain('expo-camera');
    expect(report.zeroVmReadinessPct).toBeLessThan(100);
    expect(report.zeroVmReadinessPct).toBeGreaterThan(0);
    expect(report.nativeVerifyHint).toContain('--native');

    const formatted = formatCompatReport(report);
    expect(formatted).toContain('[SUPPORTED]');
    expect(formatted).toContain('[SHIMMED]');
    expect(formatted).toContain('[NATIVE REQUIRED]');
    expect(formatted).toContain('react-native-ble-plx');

    const cliRes = runCli(['compat', dir, '--json']);
    expect(cliRes.exitCode).toBe(0);
    const parsed = JSON.parse(cliRes.stdout) as CompatReport;
    expect(parsed.framework).toBe('expo');
    expect(parsed.modules.nativeRequired.length).toBe(2);
  });

  test('CLI compat returns exit code 1 for nonexistent directory', () => {
    const res = runCli(['compat', path.join(os.tmpdir(), 'does-not-exist-openpeach-xyz'), '--json']);
    expect(res.exitCode).toBe(1);
    const parsed = JSON.parse(res.stdout) as { ok: boolean; error: string };
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toContain('not found');
  });
});
