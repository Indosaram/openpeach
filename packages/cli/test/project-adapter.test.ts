import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import type {
  HmrErrorMessage,
  HmrErrorPhase,
  ServerStreamMessage,
  TauriIpcEventMessage,
  TauriReloadMessage,
} from '../../streaming/src/index.ts';
import {
  ADAPTER_REGISTRY,
  createProjectAdapter,
  detectAndroidProject,
  detectTauriProject,
  resolveDefaultDeviceForProject,
} from '../src/project-adapter.ts';
import { buildStaticPreview, StaticBuildError } from '../src/commands/build.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function spawnRunAndFetchConfig(
  projectDir: string,
  extraArgs: string[] = []
): Promise<{ port: number; runConfig: Record<string, unknown> }> {
  const proc = Bun.spawn(['bun', CLI_ENTRY, 'run', projectDir, '--port', '0', ...extraArgs], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  try {
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let stdoutBuf = '';
    let port = 0;

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      stdoutBuf += decoder.decode(value, { stream: true });
      const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(stdoutBuf);
      if (match) {
        port = Number(match[1]);
        break;
      }
    }
    reader.releaseLock();

    if (!port) {
      const stderrText = await new Response(proc.stderr).text();
      throw new Error(`CLI did not report listening port. stdout=${stdoutBuf}\nstderr=${stderrText}`);
    }

    const res = await fetch(`http://127.0.0.1:${port}/api/run-config`);
    expect(res.status).toBe(200);
    const runConfig = (await res.json()) as Record<string, unknown>;
    return { port, runConfig };
  } finally {
    proc.kill('SIGTERM');
    await proc.exited;
  }
}

describe('Task 2 — HMR Protocol Extensions, Adapter Registry & Wave 0 Packaging Freeze', () => {
  test('protocol types include compile/ipc HmrErrorPhase and TauriReload/TauriIpcEvent messages', () => {
    const phases: HmrErrorPhase[] = ['resolve', 'bundle', 'compile', 'evaluate', 'render', 'ipc'];
    expect(phases).toContain('compile');
    expect(phases).toContain('ipc');

    const compileErr: HmrErrorMessage = {
      type: 'hmr_error',
      version: 1,
      changedFile: 'src-tauri/src/lib.rs',
      phase: 'compile',
      error: 'expected `;`',
      rebuildMs: 120,
      timestampMs: Date.now(),
    };

    const tauriReload: TauriReloadMessage = {
      type: 'tauri_reload',
      version: 2,
      scope: 'rust',
      changedFile: 'src-tauri/src/lib.rs',
      rebuildMs: 340,
      commands: ['greet'],
      timestampMs: Date.now(),
    };

    const tauriEvent: TauriIpcEventMessage = {
      type: 'tauri_ipc_event',
      event: 'app://updated',
      payload: { ok: true },
      windowLabel: 'main',
      timestampMs: Date.now(),
    };

    const streamMessages: ServerStreamMessage[] = [compileErr, tauriReload, tauriEvent];
    expect(streamMessages.map((m) => m.type)).toEqual([
      'hmr_error',
      'tauri_reload',
      'tauri_ipc_event',
    ]);
  });

  test('detection priority: Tauri + React frontend is detected as tauri; RN/SwiftUI/Android are cleanly separated', () => {
    // 1. Tauri + React frontend (has both package.json with react AND src-tauri/tauri.conf.json)
    const tauriDir = makeTempDir('op-detect-tauri-');
    fs.writeFileSync(
      path.join(tauriDir, 'package.json'),
      JSON.stringify({ name: 'tauri-react-app', dependencies: { react: '^19.0.0' } }),
      'utf8'
    );
    fs.mkdirSync(path.join(tauriDir, 'src-tauri'), { recursive: true });
    fs.writeFileSync(
      path.join(tauriDir, 'src-tauri', 'tauri.conf.json'),
      JSON.stringify({ productName: 'TauriDemo', identifier: 'dev.openpeach.tauri' }),
      'utf8'
    );
    const tauriHit = detectTauriProject(tauriDir);
    expect(tauriHit).not.toBeNull();
    expect(tauriHit?.kind).toBe('tauri');
    expect(tauriHit?.appName).toBe('TauriDemo');
    expect(detectAndroidProject(tauriDir)).toBeNull();

    // 2. React Native / Expo project is not misdetected as Tauri or Android
    const rnDir = makeTempDir('op-detect-rn-');
    fs.writeFileSync(
      path.join(rnDir, 'package.json'),
      JSON.stringify({ name: 'rn-demo', dependencies: { 'react-native': '0.76.0' } }),
      'utf8'
    );
    fs.writeFileSync(path.join(rnDir, 'App.tsx'), 'export default function App() { return null; }', 'utf8');
    expect(detectTauriProject(rnDir)).toBeNull();
    expect(detectAndroidProject(rnDir)).toBeNull();

    // 3. SwiftUI project is not misdetected as Tauri or Android
    const swiftDir = makeTempDir('op-detect-swift-');
    fs.writeFileSync(path.join(swiftDir, 'ContentView.swift'), 'import SwiftUI\nstruct ContentView: View { var body: some View { Text("Hi") } }\n', 'utf8');
    expect(detectTauriProject(swiftDir)).toBeNull();
    expect(detectAndroidProject(swiftDir)).toBeNull();

    // 4a. Android Gradle project is detected as android
    const androidGradleDir = makeTempDir('op-detect-android-gradle-');
    fs.writeFileSync(path.join(androidGradleDir, 'build.gradle.kts'), 'plugins { id("com.android.application") }\n', 'utf8');
    expect(detectTauriProject(androidGradleDir)).toBeNull();
    const androidGradleHit = detectAndroidProject(androidGradleDir);
    expect(androidGradleHit).not.toBeNull();
    expect(androidGradleHit?.kind).toBe('android');

    // 4b. Standalone Compose Kotlin directory is detected as android
    const androidStandaloneDir = makeTempDir('op-detect-android-kt-');
    fs.writeFileSync(
      path.join(androidStandaloneDir, 'MainScreen.kt'),
      '@Composable\nfun App() {}\n',
      'utf8'
    );
    const androidStandaloneHit = detectAndroidProject(androidStandaloneDir);
    expect(androidStandaloneHit).not.toBeNull();
    expect(androidStandaloneHit?.kind).toBe('android');

    // 5. Empty directory is neither
    const emptyDir = makeTempDir('op-detect-empty-');
    expect(detectTauriProject(emptyDir)).toBeNull();
    expect(detectAndroidProject(emptyDir)).toBeNull();
  });

  test('default device resolution applies pixel-9 / macos-desktop when --device is omitted and honors explicit --device', () => {
    const defaultParsed = resolveDevicePreset('iphone-17-pro');
    const explicitPhone = resolveDevicePreset('iphone-17-pro');
    const explicitWindows = resolveDevicePreset('windows-desktop');

    expect(resolveDefaultDeviceForProject('tauri', defaultParsed, false).id).toBe('macos-desktop');
    expect(resolveDefaultDeviceForProject('tauri', explicitPhone, true).id).toBe('iphone-17-pro');
    expect(resolveDefaultDeviceForProject('tauri', explicitWindows, true).id).toBe('windows-desktop');

    expect(resolveDefaultDeviceForProject('android', defaultParsed, false).id).toBe('pixel-9');
    expect(resolveDefaultDeviceForProject('android', explicitPhone, true).id).toBe('iphone-17-pro');

    expect(resolveDefaultDeviceForProject('rn', defaultParsed, false).id).toBe('iphone-17-pro');
    expect(resolveDefaultDeviceForProject('swiftui', defaultParsed, false).id).toBe('iphone-17-pro');
  });

  test('adapter registry exposes both android and tauri stubs with full lifecycle hooks', async () => {
    expect(Object.keys(ADAPTER_REGISTRY).sort()).toEqual(['android', 'capacitor', 'flutter', 'tauri']);

    const androidDir = makeTempDir('op-adapter-android-');
    const androidAdapter = createProjectAdapter('android', androidDir);
    expect(androidAdapter.kind).toBe('android');
    const unsubA = androidAdapter.onMessage(() => {});
    await androidAdapter.start({
      projectDir: androidDir,
      device: resolveDevicePreset('pixel-9'),
      hmr: true,
      openpeachPort: 4173,
    });
    expect(androidAdapter.getRunConfig().device).toBe('pixel-9');
    expect(await androidAdapter.handleHttp(new Request('http://127.0.0.1/missing'), '/missing', new URLSearchParams())).toBeNull();
    expect(await androidAdapter.handleInput?.({ type: 'tap', x: 10, y: 10 })).toBeNull();
    expect(await androidAdapter.onDeviceChange?.(resolveDevicePreset('iphone-17-pro'))).toBeNull();
    expect(androidAdapter.getInitialKeyframePacket?.()).toBeNull();
    const androidResolveErr = androidAdapter.getLastHmrError?.();
    expect(androidResolveErr?.type).toBe('hmr_error');
    expect(androidResolveErr?.phase).toBe('resolve');
    unsubA();
    await androidAdapter.stop();

    const tauriDir = makeTempDir('op-adapter-tauri-');
    const tauriAdapter = createProjectAdapter('tauri', tauriDir);
    expect(tauriAdapter.kind).toBe('tauri');
    const unsubT = tauriAdapter.onMessage(() => {});
    await tauriAdapter.start({
      projectDir: tauriDir,
      device: resolveDevicePreset('macos-desktop'),
      hmr: true,
      openpeachPort: 4173,
    });
    expect(tauriAdapter.getRunConfig().device).toBe('macos-desktop');
    expect(await tauriAdapter.handleHttp(new Request('http://127.0.0.1/missing'), '/missing', new URLSearchParams())).toBeNull();
    expect(await tauriAdapter.onDeviceChange?.(resolveDevicePreset('windows-desktop'))).toBeNull();
    expect(tauriAdapter.getInitialKeyframePacket?.()).toBeNull();
    expect(tauriAdapter.getLastHmrError?.()).toBeNull();
    unsubT();
    await tauriAdapter.stop();
  });

  test('openpeach run on unrecognized empty dir prints 4-way diagnostic and exits 1', () => {
    const emptyDir = makeTempDir('op-cli-empty-');
    const proc = Bun.spawnSync(['bun', CLI_ENTRY, 'run', emptyDir], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(proc.exitCode).toBe(1);
    const stderr = proc.stderr.toString('utf8');
    expect(stderr).toContain('Tauri check:');
    expect(stderr).toContain('React Native / Expo check:');
    expect(stderr).toContain('SwiftUI check:');
    expect(stderr).toContain('Android / Kotlin Compose check:');
  });

  test('openpeach build returns actionable D3 deferral error for Tauri and Android directories', async () => {
    const tauriDir = makeTempDir('op-build-tauri-');
    fs.mkdirSync(path.join(tauriDir, 'src-tauri'), { recursive: true });
    fs.writeFileSync(
      path.join(tauriDir, 'src-tauri', 'tauri.conf.json'),
      JSON.stringify({ productName: 'TauriNoBuild' }),
      'utf8'
    );

    let tauriErr: unknown = null;
    try {
      await buildStaticPreview({ projectDir: tauriDir });
    } catch (err) {
      tauriErr = err;
    }
    expect(tauriErr).toBeInstanceOf(StaticBuildError);
    expect((tauriErr as Error).message).toContain('not yet supported for Tauri');
    expect((tauriErr as Error).message).toContain('openpeach run');

    const androidDir = makeTempDir('op-build-android-');
    fs.writeFileSync(path.join(androidDir, 'build.gradle.kts'), 'plugins {}\n', 'utf8');

    let androidErr: unknown = null;
    try {
      await buildStaticPreview({ projectDir: androidDir });
    } catch (err) {
      androidErr = err;
    }
    expect(androidErr).toBeInstanceOf(StaticBuildError);
    expect((androidErr as Error).message).toContain('not yet supported for Android / Kotlin Compose');
    expect((androidErr as Error).message).toContain('openpeach run');
  });

  test('openpeach run starts Tauri & Android Wave 0 stubs with expected default & explicit devices', async () => {
    const tauriDir = makeTempDir('op-run-tauri-');
    fs.mkdirSync(path.join(tauriDir, 'src-tauri'), { recursive: true });
    fs.writeFileSync(
      path.join(tauriDir, 'src-tauri', 'tauri.conf.json'),
      JSON.stringify({ productName: 'Wave0Tauri' }),
      'utf8'
    );

    const tauriDefault = await spawnRunAndFetchConfig(tauriDir);
    expect(tauriDefault.runConfig.projectType).toBe('tauri');
    expect(tauriDefault.runConfig.appName).toBe('Wave0Tauri');
    expect(tauriDefault.runConfig.device).toBe('macos-desktop');

    const tauriExplicit = await spawnRunAndFetchConfig(tauriDir, ['--device', 'iphone-17-pro']);
    expect(tauriExplicit.runConfig.projectType).toBe('tauri');
    expect(tauriExplicit.runConfig.device).toBe('iphone-17-pro');

    const androidDir = makeTempDir('op-run-android-');
    fs.writeFileSync(path.join(androidDir, 'build.gradle.kts'), 'plugins {}\n', 'utf8');

    const androidDefault = await spawnRunAndFetchConfig(androidDir);
    expect(androidDefault.runConfig.projectType).toBe('android');
    expect(androidDefault.runConfig.device).toBe('pixel-9');
  }, 30_000);

  test('package.json files manifest includes kotlin/OpenPeachCompose/', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      files?: string[];
    };
    expect(pkg.files).toContain('kotlin/OpenPeachCompose/');
  });
});
