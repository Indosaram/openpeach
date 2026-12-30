import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectHostTriple, isValidSha256Hex, loadManifest } from '../../../scripts/fetch-skia.ts';
import {
  buildDefaultBinaryenArtifacts,
  detectBinaryenTriple,
} from '../../../scripts/ensure-wasm-tools.ts';
import { getSwiftPmSdksDirs } from '../../core/src/swift-sdk-resolver.ts';
import { deriveSwiftPackageIdentity } from '../../core/src/swiftui-project-scanner.ts';
import { resolveChromeBinary } from '../../qa/src/manifest.ts';
import { createZipArchive, listZipEntries, readZipEntryDataFromFile } from '../../qa/src/ipa-loader.ts';
import { startDaemonServer } from '../src/commands/daemon.ts';
import {
  generateAutostartDefinition,
  installDaemonAutostart,
  type AutostartCommandRunner,
} from '../src/daemon/autostart.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Windows & Linux cross-platform portability regressions', () => {
  test('Skia manifest & fetcher support darwin-arm64, linux-x64/arm64, and win32-x64/arm64', () => {
    expect(detectHostTriple('win32', 'x64')).toBe('win32-x64');
    expect(detectHostTriple('win32', 'arm64')).toBe('win32-arm64');
    expect(detectHostTriple('linux', 'x64')).toBe('linux-x64');
    expect(detectHostTriple('linux', 'arm64')).toBe('linux-arm64');

    const manifest = loadManifest(path.join(REPO_ROOT, 'native/compositor/skia-deps.json'));
    for (const triple of ['darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64']) {
      const entry = manifest.artifacts[triple];
      expect(entry).toBeDefined();
      expect(isValidSha256Hex(entry!.sha256)).toBe(true);
      expect(entry!.url.startsWith('https://')).toBe(true);
    }
  });

  test('Binaryen wasm-tools supports win32-x64 alongside macOS and Linux', () => {
    expect(detectBinaryenTriple('win32', 'x64')).toBe('x86_64-windows');
    const artifacts = buildDefaultBinaryenArtifacts();
    expect(artifacts['x86_64-windows']?.filename).toContain('x86_64-windows.tar.gz');
    expect(artifacts['x86_64-linux']?.filename).toContain('x86_64-linux.tar.gz');
    expect(artifacts['aarch64-linux']?.filename).toContain('aarch64-linux.tar.gz');
  });

  test('SwiftPM SDK resolver discovers Windows LOCALAPPDATA/APPDATA and Linux XDG/dotSwiftPM dirs', () => {
    const winDirs = getSwiftPmSdksDirs({
      platform: 'win32',
      homeDir: '/mock-win-home',
      env: {
        LOCALAPPDATA: '/mock-win-local',
        APPDATA: '/mock-win-roaming',
      },
    });
    expect(winDirs.some((d) => d.endsWith(path.join('mock-win-local', 'org.swift.swiftpm', 'swift-sdks')))).toBe(true);
    expect(winDirs.some((d) => d.endsWith(path.join('mock-win-roaming', 'org.swift.swiftpm', 'swift-sdks')))).toBe(true);

    const linuxDirs = getSwiftPmSdksDirs({
      platform: 'linux',
      homeDir: '/mock-linux-home',
      env: { XDG_CONFIG_HOME: '/mock-xdg' },
    });
    expect(linuxDirs[0]).toBe(path.resolve('/mock-xdg', 'swiftpm', 'swift-sdks'));
    expect(linuxDirs[1]).toBe(path.resolve('/mock-linux-home', '.swiftpm', 'swift-sdks'));
  });

  test('deriveSwiftPackageIdentity normalizes Windows backslash paths', () => {
    expect(deriveSwiftPackageIdentity('..\\MyLocalPkg\\')).toBe('mylocalpkg');
    expect(deriveSwiftPackageIdentity('C:\\Repos\\CoolKit.git')).toBe('coolkit');
  });

  test('Windows daemon autostart populates <UserId> from env and writes UTF-16LE BOM XML', async () => {
    const tmpDir = makeTempDir('openpeach-win-autostart-');
    const def = generateAutostartDefinition({
      platform: 'win32',
      localAppData: tmpDir,
      bunPath: 'C:\\Users\\Dev\\.bun\\bin\\bun.exe',
      cliEntry: 'C:\\Users\\Dev\\openpeach\\dist\\cli.js',
      env: { USERDOMAIN: 'DEVBOX', USERNAME: 'devuser' },
    });
    expect(def.content).toContain('<?xml version="1.0" encoding="UTF-16"?>');
    expect(def.content).toContain('<UserId>DEVBOX\\devuser</UserId>');

    const runner: AutostartCommandRunner = () => ({ exitCode: 0, stdout: 'SUCCESS', stderr: '' });
    const installed = await installDaemonAutostart({
      platform: 'win32',
      localAppData: tmpDir,
      bunPath: 'C:\\Users\\Dev\\.bun\\bin\\bun.exe',
      cliEntry: 'C:\\Users\\Dev\\openpeach\\dist\\cli.js',
      env: { USERDOMAIN: 'DEVBOX', USERNAME: 'devuser' },
      commandRunner: runner,
    });
    const raw = fs.readFileSync(installed.targetPath);
    expect(raw[0]).toBe(0xff);
    expect(raw[1]).toBe(0xfe);
    const decoded = raw.subarray(2).toString('utf16le');
    expect(decoded).toContain('<UserId>DEVBOX\\devuser</UserId>');
  });

  test('resolveChromeBinary discovers Windows Chrome/Edge install paths', () => {
    const found = resolveChromeBinary({
      platform: 'win32',
      env: {
        PROGRAMFILES: 'C:\\Program Files',
        'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
        LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local',
      },
      whichSync: () => null,
      existsSync: (p) => p === 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    });
    expect(found).toBe('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  });

  test('Windows PowerShell installer exists and platform installer --check succeeds', () => {
    expect(fs.existsSync(path.join(REPO_ROOT, 'scripts/install.ps1'))).toBe(true);
    if (process.platform === 'win32') {
      const pwsh = Bun.which('pwsh') ?? Bun.which('powershell');
      if (pwsh) {
        const check = Bun.spawnSync(
          [pwsh, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(REPO_ROOT, 'scripts/install.ps1'), '-Check'],
          { stdout: 'pipe', stderr: 'pipe' },
        );
        expect(check.exitCode).toBe(0);
      }
      if (Bun.which('sh')) {
        const shCheck = Bun.spawnSync(['sh', path.join(REPO_ROOT, 'scripts/install.sh'), '--check'], {
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(shCheck.exitCode).toBe(0);
      }
    } else {
      const check = Bun.spawnSync(['sh', path.join(REPO_ROOT, 'scripts/install.sh'), '--check'], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(check.exitCode).toBe(0);
    }
  });

  test('POST /api/daemon/shutdown flushes HTTP 200 cleanly, clears daemon.json pid, and resolves handle.stopped', async () => {
    const stateDir = makeTempDir('openpeach-daemon-shutdown-');
    const handle = await startDaemonServer({
      port: 0,
      stateDir,
      token: 'test-shutdown-token-1234567890',
    });
    const res = await fetch(`${handle.baseUrl}/api/daemon/shutdown`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${handle.token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok?: boolean; stopping?: boolean };
    expect(body.ok).toBe(true);
    expect(body.stopping).toBe(true);
    await handle.stopped;
    const saved = JSON.parse(fs.readFileSync(handle.statePath, 'utf8')) as { pid?: number };
    expect(saved.pid).toBeUndefined();
  });

  test('readZipEntryDataFromFile extracts ZIP entries on demand without holding archive buffer', () => {
    const tmpDir = makeTempDir('openpeach-zip-slice-');
    const zipPath = path.join(tmpDir, 'sample.apk');
    const payload = Buffer.from('hello-cross-platform-apk-entry', 'utf8');
    const zipBytes = Buffer.from(
      createZipArchive({ 'res/drawable-xxhdpi/icon.txt': payload }),
    );
    fs.writeFileSync(zipPath, zipBytes);

    const entries = listZipEntries(zipBytes);
    expect(entries.length).toBe(1);
    const read = readZipEntryDataFromFile(zipPath, entries[0]!, 1024 * 1024);
    expect(read.toString('utf8')).toBe('hello-cross-platform-apk-entry');
  });
});
