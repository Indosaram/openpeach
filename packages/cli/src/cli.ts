#!/usr/bin/env bun
/**
 * OpenPeach Bun-Native CLI
 *
 * Commands:
 *   openpeach serve [--port 4173] [--target demo|rn|swift|kotlin]   HTTP + WebSocket scene streaming hub
 *   openpeach test                                                  Deterministic headless QA replay
 *   openpeach record [--out /tmp/s.oprec]                           Record QA flow into compact .oprec JSONL
 *   openpeach replay <file.oprec>                                   Verify .oprec playback & Go-Live Resume
 *   openpeach inspect [--target demo|rn|swift|kotlin]               Print accessibility tree JSON
 */

import { spawnSync as cpSpawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerWebSocket } from 'bun';
import {
  FrameLoop,
  QARunner,
  buildAccessibilityTree,
  isNativeLoaded,
  getNativeLibraryPath,
  resolveDevicePreset,
  VALID_DEVICE_PRESET_IDS,
  UnknownDevicePresetError,
  resolvePackageRoot,
  resolveBundledFontsDir,
  resolveWebPublicDir,
  resolveEngineWasmPath,
  resolveCanvasKitPaths,
  resolveDefaultFontPath,
  installSkiaTextMeasurer,
  discoverProjectFonts,
  registerSkiaFont,
  catalogImageFiles,
  isTemplateImageset,
  readCatalogImage,
  type DevicePreset,
  type DevicePresetId,
  type RenderEnvironment,
} from '../../core/src/index.ts';
import {
  GoLiveResumer,
  SceneRecorder,
  SessionRoleManager,
  encodeSceneDiff,
  encodeSceneDiffBinary,
  type ClientStreamMessage,
  type HmrErrorMessage,
  type HmrUpdateMessage,
  type InputEvent,
  type SceneDiffPacket,
} from '../../streaming/src/index.ts';
import { createCounterApp, runDefaultQAFlow } from '../../../examples/counter-app/app.ts';
import { createReactNativeApp } from '../../../examples/rn-app/app.ts';
import { getSwiftUIProjectScene, loadSwiftUIProject } from '../../core/src/swiftui-project-runtime.ts';
import { handleMapTileProxyRequest } from '../../core/src/map-renderer.ts';
import {
  buildSwiftWasmProjectAsync,
  SwiftWasmBuildError,
  type EmbeddedSwiftMode,
  type SwiftWasmBuildResult,
} from '../../core/src/swiftwasm-builder.ts';
import {
  scanSwiftUIProject,
  SwiftProjectNotFoundError,
  type ScannedSwiftUIProject,
} from '../../core/src/swiftui-project-scanner.ts';
import { loadOpenPeachConfig } from '../../core/src/openpeach-config.ts';
import {
  buildSplitSdkPack,
  createDeferredPackResponse,
} from '../../core/src/split-sdk-pack.ts';
import { runReactNativeApp } from '../../react-native/src/rn-runner.ts';
import { applyDeviceToExpoBridges } from '../../react-native/src/runtime/expo-extended.ts';
import { createRebuildScheduler } from './rebuild-scheduler.ts';
import {
  resolveReactNativeProject,
  ProjectResolutionError,
  STATIC_ASSET_MIME_TYPES,
  serveProjectAsset,
  type ResolvedReactNativeProject,
} from '../../react-native/src/project-resolver.ts';
import { AndroidGradleAdapter } from '../../android/src/index.ts';
import { HmrWatcher } from './hmr-watcher.ts';
import { buildProjectManifest } from './project-manifest.ts';
import { refuseForeignRequest } from './request-guard.ts';
import { normalizeBridgeRootScene } from './bridge-scene.ts';
import type { CModuleSocketData } from '../../core/src/c-module-host.ts';
import { C_MODULE_TOKEN_GLOBAL } from '../../web/src/served-page.ts';
import { CModuleEndpoint, withCModuleSockets } from './c-module-endpoint.ts';
import { runBuildCommand } from './commands/build.ts';
import { runShareCommand } from './commands/share.ts';
import {
  createAndroidProjectAdapter,
  createProjectAdapter,
  detectAndroidProject,
  detectCapacitorProject,
  detectFlutterProject,
  detectTauriProject,
  isLiveAdapterKind,
  resolveDefaultDeviceForProject,
  type LiveProjectAdapter,
} from './project-adapter.ts';
import {
  STUDIO_QUICK_MODS,
  StudioPreviewBridge,
  StudioSession,
  StudioTunnelManager,
  buildLanUrl,
  handleStudioApiRequest,
  renderTerminalQr,
  studioCliCommand,
  undoState,
} from './studio-server.ts';
import {
  createStudioKey,
  isLoopbackHost,
  resolveStudioAccess,
  withStudioKey,
  STUDIO_KEY_PARAM,
  type StudioAccess,
} from './studio-access.ts';
import { StudioLive } from './studio-live.ts';
import { DEFAULT_STUDIO_PORT, writeStudioRecord } from './studio-client.ts';
import { STUDIO_COMMAND_USAGE, isStudioCommand, runStudioCommand } from './commands/studio.ts';

const REPO_ROOT = resolvePackageRoot();
const WEB_PUBLIC_DIR = resolveWebPublicDir();
// Favicons and the web app manifest are maintained once, in docs/ (the GitHub Pages site).
const BRAND_ASSET_DIR = path.join(REPO_ROOT, 'docs');
const BRAND_ASSET_ROUTE = /^\/(favicon\.ico|favicon\.svg|apple-touch-icon\.png|site\.webmanifest|icon-[a-z0-9-]+\.png)$/;
const SCENE_TOPIC = 'scene';
const SCENE_TEXT_TOPIC = 'scene-text';
const SCENE_BINARY_TOPIC = 'scene-binary';
/** Everything about the project itself; only sockets with full Studio access are subscribed. */
const STUDIO_TOPIC = 'studio';
const KOTLIN_SOURCE_PATH = path.join(REPO_ROOT, 'kotlin/OpenPeachCompose/src/OpenPeachCompose.kt');
const KOTLIN_LIVE_JAR = path.join(os.tmpdir(), 'openpeach-compose-live.jar');

function quoteWinCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error(`Invalid control character in command argument`);
  }
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function runCrossPlatformSpawnSync(
  cmd: string[],
  cwd: string
): { exitCode: number; stdout: string; stderr: string } {
  if (process.platform === 'win32' && cmd.length > 0) {
    const bin = cmd[0]!;
    const resolved =
      Bun.which(bin) ??
      (/\.(?:exe|bat|cmd)$/i.test(bin) ? null : Bun.which(`${bin}.bat`) ?? Bun.which(`${bin}.cmd`));
    const target = resolved ?? bin;
    if (/\.(?:bat|cmd)$/i.test(target)) {
      const cmdLine = `"${[quoteWinCmdArg(target), ...cmd.slice(1).map(quoteWinCmdArg)].join(' ')}"`;
      const res = cpSpawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
        cwd,
        encoding: 'utf8',
        windowsVerbatimArguments: true,
        windowsHide: true,
      });
      return {
        exitCode: res.status ?? 1,
        stdout: res.stdout ?? '',
        stderr: res.stderr ?? (res.error ? res.error.message : ''),
      };
    }
    const proc = Bun.spawnSync([target, ...cmd.slice(1)], { cwd, stdout: 'pipe', stderr: 'pipe' });
    return {
      exitCode: proc.exitCode ?? 1,
      stdout: proc.stdout ? Buffer.from(proc.stdout).toString('utf8') : '',
      stderr: proc.stderr ? Buffer.from(proc.stderr).toString('utf8') : '',
    };
  }
  const proc = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  return {
    exitCode: proc.exitCode ?? 1,
    stdout: proc.stdout ? Buffer.from(proc.stdout).toString('utf8') : '',
    stderr: proc.stderr ? Buffer.from(proc.stderr).toString('utf8') : '',
  };
}

function resolveConfinedStaticFile(baseDir: string, rawSubpath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSubpath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }
  const rel = decoded.replace(/^\/+/, '');
  if (!rel || /^[A-Za-z]:/.test(rel)) {
    return null;
  }
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, rel);
  const relCheck = path.relative(resolvedBase, candidate);
  if (relCheck === '..' || relCheck.startsWith('..' + path.sep) || path.isAbsolute(relCheck)) {
    return null;
  }
  return candidate;
}

export interface RuntimeEngineInfo {
  mode: 'native-dylib' | 'wasm-fallback' | 'pure-ts';
  nativeLibraryPath: string | null;
  engineWasmPath: string | null;
}

export function detectRuntimeEngine(): RuntimeEngineInfo {
  if (isNativeLoaded()) {
    return {
      mode: 'native-dylib',
      nativeLibraryPath: getNativeLibraryPath(),
      engineWasmPath: null,
    };
  }
  const wasmPath = resolveEngineWasmPath();
  if (fs.existsSync(wasmPath)) {
    return {
      mode: 'wasm-fallback',
      nativeLibraryPath: null,
      engineWasmPath: wasmPath,
    };
  }
  return {
    mode: 'pure-ts',
    nativeLibraryPath: null,
    engineWasmPath: null,
  };
}

function resolveCliVersion(): string {
  try {
    const pkgPath = path.join(REPO_ROOT, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (parsed.version) return parsed.version;
    }
  } catch {
    // Fall back to embedded release version
  }
  return '1.0.0';
}

const CLI_VERSION = resolveCliVersion();
const RUNTIME_ENGINE = detectRuntimeEngine();
const CLI_USAGE = `OpenPeach CLI v${CLI_VERSION} (Bun Native — engine=${RUNTIME_ENGINE.mode})

Usage:
  openpeach open <port|url|bundle|file.ipa|dir> [--device <preset>] [--profile <name>] [--json] Open a Metro/Expo/One dev server, .jsbundle, .ipa/.app, or project
  openpeach ios [target] [--device <preset>] [--stream]                                 Start/open an iOS simulator target
  openpeach android [target] [--device <preset>] [--stream]                             Start/open an Android simulator target
  openpeach run <dir|file.ipa> [--port 4173] [--host 127.0.0.1] [--no-hmr] [--device <preset>] [--embedded off|auto|force] [-- <app args...>] Auto-detect Tauri, RN/Expo, SwiftUI, Android/Compose project, or .ipa archive and launch live simulator
  openpeach studio [dir] [--port 4173] [--host 127.0.0.1] [--device iphone-17-pro] [--embedded off|auto|force] [-- <app args...>] Launch Studio for a SwiftUI project: live preview that rebuilds on every change, with Undo and Quick-Mods (--host 0.0.0.0 opens it to your phone)
  openpeach studio status|read|edit|screenshot|tap|undo [--studio <url>] [--json]     Read and change the app in a running Studio (openpeach studio edit --help)
  openpeach build <dir> [--out <dir>] [--base-url <path>] [--preview-id <id>] [--device <preset>] [--embedded off|auto|force] Build self-contained static browser export (zero /ws server)
  openpeach share <dir> --serve [--port 4173] [--host 127.0.0.1] [--base-url <path>] [--coop-coep] [--update-manifest] Serve static preview under /previews/<id>/ and optionally update previews.json
  openpeach share <dir> --upload s3|r2 --bucket <name> [--endpoint <url>] [--prefix <path>] [--update-manifest] [--dry-run] Upload static preview via pure-Bun AWS SigV4
  openpeach serve [--port 4173] [--bridge] [--host 127.0.0.1] [--target demo|rn|swift|kotlin|landmarks|rn-external] [--device <preset>]
  openpeach build-swiftwasm [--project <dir>] [--out <file.wasm>] [--force] [--embedded off|auto|force] Compile arbitrary SwiftUI project to browser-ready .wasm (-Osize --strip-all)
  openpeach test [<flow.yaml|.maestro|e2e/|file.ipa>] [--detox] [--report-card[=minimal]] [--ios-results <dir>] [--format junit] [--list-compat] [init|validate|start|keep|end|compare] Run Maestro YAML, Detox Jest, Report Card, headless QA, or .ipa tests
  openpeach stream <start|list|stop> [ios|android|--all|--list] [--fps <n>] [--record <out.mp4>] [--no-input] Stream booted Xcode iOS Simulator or Android Emulator locally
  openpeach daemon <start|stop|status|install|uninstall> [--port 4791] [--foreground]   Manage localhost Browser Studio multi-project bridge daemon
  openpeach init-ci [--provider xenoci|byo|github-macos] [--out <path>] [--publish-preview] [--release-ipa] Generate 2-tier GitHub Actions CI workflow (Zero-VM + Native iOS)
  openpeach verify [dir] --native [--backend auto|local|remote|xenoci] [--remote <url>] Run on-demand native simulator verification (Local Mac, XenoCI, or BYO Remote Mac)
  openpeach worker --token <secret> [--port 4789] [--host 127.0.0.1] [--allow-origin <origin>] Start BYO Remote Mac native verification worker daemon
  openpeach record [render <file.oprec>] [--out <path>] [--format mp4|webm|gif|frames] [--frames <n>] [--device <preset>] Record .oprec JSONL or render MP4/WebM/GIF/PNG frames
  openpeach replay <file.oprec>                                                         Replay .oprec and verify Go-Live Resume
  openpeach inspect [<file.ipa>] [--target demo|rn|swift|kotlin|landmarks|rn-external] [--device <preset>] [--json]
  openpeach describe [filter] [--subtree <id>] [--only <glob>] [--compact] [--no-xy] [--ipa <file.ipa>] [--target ...] [--project <dir>] [--device <preset>] [--json] Print accessibility + layout tree
  openpeach find [<text>|--testid <id>|--role <role>|--type <type>|--pressable|--visible|--interactive-targets] [--json] Locate UI elements and tap commands
  openpeach assert <verb> <args...> [--count <n>|--exists|--contains <str>|--within <ms>|--negate] Assert read output with bisect-friendly exit codes
  openpeach wait <ready|idle|selector|event> [target] [--max-ms <ms>] [--gone]          Wait deterministically for runtime state
  openpeach get <tree|a11y|layout|node|count|diagnosis|errors|warnings|requests|state|animations|globals|keyboard|screens|url> [--redact] [--json]
  openpeach do <action> <target> [--then <action> ...] [--value <text>] [--ipa <file.ipa>] [--json] Drive live UI (tap, tap-text, type, swipe, drag, pinch, scan, ...)
  openpeach screenshot [appstore --plan <yaml>|layers --ids <a,b>] [--area <x,y,w,h>] [--id <id>] [--no-shell] [--out <file.png>] [--base64] Capture PNG, isolated layers, or App Store marketing canvases
  openpeach list | use <id> | claim <id> [--force] | close [id|--all|--others]          Manage persistent multi-simulator sessions and exclusive leases
  openpeach what-happened | timeline | logs | network | perf | debug | state | reset    Inspect semantic events, logs, requests, FPS/hitches, snapshots, and state
  openpeach permissions | location | push | defaults | camera | storage | device | settings | shell | mode | agent Control simulated device state & agent inbox
  openpeach hub [start] [--port 4890] [--host 127.0.0.1] [--data-dir <dir>] [--secret <secret>] Start self-hosted Hub control plane (REST API, HTTP MCP, live /canvas, /embed.js)
  openpeach mcp [install --client claude|codex|cursor|antigravity|all] [--dry-run] [--config-dir <dir>] [--mcpb-out <path>] Start MCP stdio server or auto-configure AI clients
  openpeach skill <install|show> [claude|codex|all] [name] [--target <dir>]             Install or inspect bundled agent skills
  openpeach setup [--app <dir>] [--yes] [--dry-run] [--json]                            Guided 2-stage project setup & readiness check
  openpeach doctor [--json]                                                             Check local environment readiness (Bun, CanvasKit, Skia, optional toolchains)
  openpeach compat [package|<project-dir>] [--app <dir>] [--verbose] [--json]           Deep native API compatibility scan & openpeach.config.ts stub generator
  openpeach project-report [--app <dir>] [--json]                                       Read-only workspace dependency & toolchain metadata report
  openpeach cleanup [--apply] [--aggressive] [--json]                                   Inspect and reclaim local OpenPeach cache disk usage
  openpeach config [list|get|set|unset|reset|path] [<key> [value]] [--json]             Manage persistent local CLI preferences (~/.openpeach/config.json)
  openpeach runtime | compiler | sdk | upgrade [--check|--apply] | version              Manage local runtimes, compilers, SDKs, check/apply upgrades, and inspect versions
  openpeach --version                                                                   Print terse CLI version
  openpeach --help                                                                      Show this help message`;

export type TargetPlatform = 'demo' | 'rn' | 'swift' | 'kotlin' | 'landmarks' | 'rn-external';

type RunProjectContext =
  | {
      kind: 'rn';
      projectDir: string;
      rnProject: ResolvedReactNativeProject;
      hmr: boolean;
    }
  | {
      kind: 'swiftui';
      projectDir: string;
      swiftScan: ScannedSwiftUIProject;
      swiftBuild: SwiftWasmBuildResult;
      hmr: boolean;
      embeddedMode?: EmbeddedSwiftMode;
      scheme?: string;
      xcodeTarget?: string;
      configuration?: string;
    }
  | {
      kind: 'android' | 'tauri' | 'capacitor' | 'flutter';
      projectDir: string;
      appName: string;
      adapter: LiveProjectAdapter;
      hmr: boolean;
    };

function isLiveAdapterRunContext(
  ctx: RunProjectContext | undefined
): ctx is Extract<RunProjectContext, { adapter: LiveProjectAdapter }> {
  return ctx !== undefined && isLiveAdapterKind(ctx.kind);
}

const STUDIO_USAGE =
  'Usage: openpeach studio [dir] [--port 4173] [--host 127.0.0.1] [--device iphone-17-pro] [--embedded off|auto|force] [--no-hmr]';

const RUN_USAGE =
  'Usage: openpeach run <dir> [--port 4173] [--no-hmr] [--device iphone-17-pro|iphone-12-pro|ipad-pro-11|pixel-9|macos-desktop|windows-desktop] [--embedded off|auto|force] [-- <app args...>]';

const VALID_TARGETS: readonly TargetPlatform[] = [
  'demo',
  'rn',
  'swift',
  'kotlin',
  'landmarks',
  'rn-external',
];

type WsSceneEncoding = 'json' | 'binary';

interface WsClientData {
  clientId: string;
  encoding: WsSceneEncoding;
  studioAccess: StudioAccess;
}

/** Sent by a Studio page when it opens, when it is shown or hidden, and after each app boot. */
interface StudioTabMessage {
  type: 'studio_tab';
  visible?: boolean;
}

function parseWsSceneEncoding(searchParams: URLSearchParams): WsSceneEncoding {
  const enc = searchParams.get('encoding')?.toLowerCase();
  if (enc === 'binary' || enc === 'opsd' || searchParams.get('binary') === '1') {
    return 'binary';
  }
  return 'json';
}

interface TargetAppAdapter {
  target: TargetPlatform;
  appName: string;
  state: Record<string, unknown>;
  render: (environment: RenderEnvironment) => any;
  precomputedLayout?: any;
}

interface TargetSession {
  target: TargetPlatform;
  appName: string;
  app: TargetAppAdapter;
  loop: FrameLoop;
  recorder: SceneRecorder;
}

function isTargetPlatform(value: string | null | undefined): value is TargetPlatform {
  return typeof value === 'string' && (VALID_TARGETS as readonly string[]).includes(value);
}

function parseFlagValue(cliArgs: string[], flagName: string): string | undefined {
  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i];
    if (arg === flagName && cliArgs[i + 1]) {
      return cliArgs[i + 1];
    }
    if (arg.startsWith(`${flagName}=`)) {
      return arg.slice(flagName.length + 1);
    }
  }
  return undefined;
}

function parseEmbeddedModeArg(cliArgs: string[]): {
  embeddedMode: EmbeddedSwiftMode | undefined;
  remainingArgs: string[];
} {
  let embeddedMode: EmbeddedSwiftMode | undefined;
  const remainingArgs: string[] = [];
  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;
    let raw: string | undefined;
    if (arg === '--embedded') {
      const next = cliArgs[i + 1];
      if (!next || next.startsWith('-')) {
        console.error('Error: Missing value for --embedded. Expected one of: off, auto, force.');
        process.exit(1);
      }
      raw = next;
      i += 1;
    } else if (arg.startsWith('--embedded=')) {
      raw = arg.slice('--embedded='.length);
    } else {
      remainingArgs.push(arg);
      continue;
    }
    const normalized = raw.trim().toLowerCase();
    if (normalized !== 'off' && normalized !== 'auto' && normalized !== 'force') {
      console.error(`Error: Invalid --embedded "${raw}". Expected one of: off, auto, force.`);
      process.exit(1);
    }
    embeddedMode = normalized;
  }
  return { embeddedMode, remainingArgs };
}

function parseTargetArg(cliArgs: string[]): TargetPlatform {
  const raw = parseFlagValue(cliArgs, '--target');
  if (!raw) return 'demo';
  if (isTargetPlatform(raw)) return raw;
  console.error(`Invalid --target "${raw}". Expected one of: ${VALID_TARGETS.join(', ')}`);
  process.exit(1);
}

function parseDeviceArg(cliArgs: string[]): DevicePreset {
  let hasFlag = false;
  let raw: string | undefined;
  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;
    if (arg === '--device') {
      hasFlag = true;
      const next = cliArgs[i + 1];
      raw = next && !next.startsWith('--') ? next : '';
      break;
    }
    if (arg.startsWith('--device=')) {
      hasFlag = true;
      raw = arg.slice('--device='.length);
      break;
    }
  }
  if (!hasFlag) {
    return resolveDevicePreset('iphone-17-pro');
  }
  try {
    return resolveDevicePreset(raw ?? '');
  } catch (err) {
    if (err instanceof UnknownDevicePresetError) {
      console.error(err.message);
      process.exit(1);
    }
    console.error(
      `Invalid --device "${raw ?? ''}". Valid presets: ${VALID_DEVICE_PRESET_IDS.join(', ')}`
    );
    process.exit(1);
  }
}

function extractSceneJson(rawStdout: string, label: string): any {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    throw new Error(`${label} produced empty stdout (expected Scene IR JSON).`);
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidate = trimmed.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(candidate);
      } catch (err) {
        throw new Error(
          `${label} emitted invalid JSON payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    throw new Error(`${label} output did not contain a valid Scene IR JSON object.`);
  }
}

function loadSwiftSceneIR(devicePreset: DevicePreset): any {
  const swiftBin = process.env.OPENPEACH_SWIFT_BIN?.trim() || 'swift';
  const attempts: Array<{ label: string; cmd: string[] }> = [
    {
      label: 'OpenPeachSDK',
      cmd: [swiftBin, 'run', '--package-path', path.join(REPO_ROOT, 'swift/OpenPeachSDK'), 'OpenPeachSDKDemo'],
    },
  ];

  const errors: string[] = [];
  for (const attempt of attempts) {
    const { exitCode, stdout, stderr } = runCrossPlatformSpawnSync(attempt.cmd, REPO_ROOT);

    if (exitCode === 0 && stdout.trim().length > 0) {
      const parsed = extractSceneJson(stdout, `Swift (${attempt.label})`);
      return normalizeBridgeRootScene(parsed, '#E9EEF8', devicePreset);
    }
    errors.push(
      `${attempt.label} (exit ${exitCode}): ${(stderr || stdout || 'no output').trim().slice(0, 300)}`
    );
  }

  throw new Error(`Swift bridge failed. ${errors.join(' | ')}`);
}

function loadKotlinSceneIR(devicePreset: DevicePreset): any {
  if (!fs.existsSync(KOTLIN_SOURCE_PATH)) {
    throw new Error(`Kotlin source not found at ${KOTLIN_SOURCE_PATH}`);
  }

  let needsCompile = !fs.existsSync(KOTLIN_LIVE_JAR);
  if (!needsCompile) {
    const srcStat = fs.statSync(KOTLIN_SOURCE_PATH);
    const jarStat = fs.statSync(KOTLIN_LIVE_JAR);
    if (jarStat.mtimeMs < srcStat.mtimeMs) {
      needsCompile = true;
    }
  }

  if (needsCompile) {
    const compileProc = runCrossPlatformSpawnSync(
      ['kotlinc', KOTLIN_SOURCE_PATH, '-include-runtime', '-d', KOTLIN_LIVE_JAR],
      REPO_ROOT
    );
    if (compileProc.exitCode !== 0) {
      throw new Error(`kotlinc failed (exit ${compileProc.exitCode}): ${compileProc.stderr.trim().slice(0, 400)}`);
    }
  }

  const runProc = runCrossPlatformSpawnSync(['java', '-jar', KOTLIN_LIVE_JAR], REPO_ROOT);
  const { stdout, stderr } = runProc;

  if (runProc.exitCode !== 0) {
    throw new Error(`Kotlin runtime failed (exit ${runProc.exitCode}): ${stderr.trim().slice(0, 400)}`);
  }

  const parsed = extractSceneJson(stdout, 'Kotlin Compose');
  return normalizeBridgeRootScene(parsed, '#F6F5F8', devicePreset);
}

const base64ImageCache = new Map<string, string>();
const landmarksSceneCache = new Map<DevicePresetId, any>();
const rnExternalResultCache = new Map<DevicePresetId, { sceneTree: any; layoutTree: any }>();

interface CachedWasmAsset {
  mtimeMs: number;
  size: number;
  etag: string;
  rawBytes: Uint8Array<ArrayBuffer>;
  gzipBytes: Uint8Array<ArrayBuffer> | null;
}

const wasmAssetCache = new Map<string, CachedWasmAsset>();

function getCachedWasmAsset(absPath: string): CachedWasmAsset {
  const stat = fs.statSync(absPath);
  const existing = wasmAssetCache.get(absPath);
  if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
    return existing;
  }
  const rawBytes = new Uint8Array(fs.readFileSync(absPath));
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(rawBytes);
  const sha256 = hasher.digest('hex');
  const entry: CachedWasmAsset = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    etag: `"sha256-${sha256}"`,
    rawBytes,
    gzipBytes: null,
  };
  wasmAssetCache.set(absPath, entry);
  return entry;
}

function hydrateSceneImagesBase64(node: any): any {
  if (!node || typeof node !== 'object') return node;
  const clone: any = { ...node };
  if (typeof clone.imagePath === 'string' && !clone.imageBase64 && fs.existsSync(clone.imagePath)) {
    let encoded = base64ImageCache.get(clone.imagePath);
    if (!encoded) {
      const ext = path.extname(clone.imagePath).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
      const bytes = fs.readFileSync(clone.imagePath);
      encoded = `data:${mime};base64,${bytes.toString('base64')}`;
      base64ImageCache.set(clone.imagePath, encoded);
    }
    clone.imageBase64 = encoded;
  }
  if (Array.isArray(clone.children)) {
    clone.children = clone.children.map((ch: any) => hydrateSceneImagesBase64(ch));
  }
  return clone;
}

async function loadLandmarksSceneIR(devicePreset: DevicePreset): Promise<any> {
  const cached = landmarksSceneCache.get(devicePreset.id);
  if (cached) {
    return structuredClone(cached);
  }
  const runtime = await loadSwiftUIProject(path.join(REPO_ROOT, 'external-apps/SwiftUI-Landmarks'));
  const sceneNode = hydrateSceneImagesBase64(getSwiftUIProjectScene(runtime));
  landmarksSceneCache.set(devicePreset.id, sceneNode);
  return structuredClone(sceneNode);
}

async function loadRnExternalScene(
  devicePreset: DevicePreset
): Promise<{ sceneTree: any; layoutTree: any }> {
  const cached = rnExternalResultCache.get(devicePreset.id);
  if (cached) {
    return {
      sceneTree: structuredClone(cached.sceneTree),
      layoutTree: structuredClone(cached.layoutTree),
    };
  }
  const entryPath = path.join(REPO_ROOT, 'external-apps/expo-examples/blank/App.js');
  const result = await runReactNativeApp({
    entryPath,
    width: devicePreset.width,
    height: devicePreset.height,
    scale: 1,
    device: devicePreset,
    safeArea: devicePreset.safeArea,
    includeStatusBar: true,
  });
  rnExternalResultCache.set(devicePreset.id, {
    sceneTree: result.sceneTree,
    layoutTree: result.layoutTree,
  });
  return {
    sceneTree: structuredClone(result.sceneTree),
    layoutTree: structuredClone(result.layoutTree),
  };
}

async function createTargetApp(
  target: TargetPlatform,
  devicePreset: DevicePreset
): Promise<TargetAppAdapter> {
  if (target === 'demo') {
    const demo = createCounterApp();
    return {
      target: 'demo',
      appName: 'counter-app',
      state: demo.state as unknown as Record<string, unknown>,
      render: demo.render,
    };
  }

  if (target === 'rn') {
    const rn = createReactNativeApp();
    return {
      target: 'rn',
      appName: 'rn-app',
      state: rn.state as unknown as Record<string, unknown>,
      render: rn.render,
    };
  }

  if (target === 'swift') {
    const swiftScene = loadSwiftSceneIR(devicePreset);
    return {
      target: 'swift',
      appName: 'swift-openpeach',
      state: { bridge: 'swift', loadedAt: Date.now() },
      render: () => structuredClone(swiftScene),
    };
  }

  if (target === 'landmarks') {
    const landmarksScene = await loadLandmarksSceneIR(devicePreset);
    return {
      target: 'landmarks',
      appName: 'swiftui-landmarks',
      state: { bridge: 'swiftui-landmarks', loadedAt: Date.now() },
      render: () => structuredClone(landmarksScene),
    };
  }

  if (target === 'rn-external') {
    const rnExternal = await loadRnExternalScene(devicePreset);
    return {
      target: 'rn-external',
      appName: 'expo-blank-rn',
      state: { bridge: 'rn-external', loadedAt: Date.now() },
      render: () => structuredClone(rnExternal.sceneTree),
      precomputedLayout: rnExternal.layoutTree,
    };
  }

  const kotlinScene = loadKotlinSceneIR(devicePreset);
  return {
    target: 'kotlin',
    appName: 'kotlin-compose',
    state: { bridge: 'kotlin', loadedAt: Date.now() },
    render: () => structuredClone(kotlinScene),
  };
}

async function createTargetSession(
  target: TargetPlatform,
  devicePreset: DevicePreset = resolveDevicePreset('iphone-17-pro')
): Promise<TargetSession> {
  const app = await createTargetApp(target, devicePreset);
  // Installed after app creation: the RN runner uninstalls the measurer when it finishes.
  await installSkiaTextMeasurer();
  const loop = new FrameLoop({ renderRoot: app.render, profile: devicePreset.id });
  if (app.precomputedLayout && devicePreset.id === 'iphone-17-pro') {
    loop.scene = structuredClone(app.precomputedLayout);
  }
  const recorder = new SceneRecorder({ appName: app.appName, profile: devicePreset.id });
  attachRecorderToLoop(loop, recorder);
  return {
    target,
    appName: app.appName,
    app,
    loop,
    recorder,
  };
}

const [cmd = 'help', ...args] = process.argv.slice(2);

function extractPositionals(
  argv: readonly string[],
  valueFlags: ReadonlySet<string>
): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (valueFlags.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith('-')) continue;
    out.push(a);
  }
  return out;
}

const SIM_BRIDGE_COMMANDS = new Set([
  'list',
  'use',
  'claim',
  'close',
  'find',
  'assert',
  'wait',
  'get',
  'what-happened',
  'timeline',
  'logs',
  'network',
  'permissions',
  'location',
  'push',
  'defaults',
  'camera',
  'storage',
  'device',
  'settings',
  'set',
  'shell',
  'mode',
  'reset',
  'state',
  'perf',
  'debug',
  'agent',
]);

if (cmd === '--version' || cmd === '-v') {
  console.log(`openpeach v${CLI_VERSION}`);
  process.exit(0);
} else if (cmd === 'version') {
  const { runVersionCommand } = await import('./commands/toolchain.ts');
  process.exit(await runVersionCommand(args));
} else if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(CLI_USAGE);
  process.exit(0);
} else if (cmd === 'test') {
  const { findIpaArg, runIpaTestCommand } = await import('./commands/ipa.ts');
  const ipaPath = findIpaArg(args);
  const devicePreset = parseDeviceArg(args);
  if (ipaPath) {
    const exitCode = await runIpaTestCommand(ipaPath, args, devicePreset);
    process.exit(exitCode);
  }
  const { isExtendedTestInvocation, runExtendedTestCommand } = await import('./commands/test-runner.ts');
  if (isExtendedTestInvocation(args)) {
    const exitCode = await runExtendedTestCommand(args, devicePreset);
    process.exit(exitCode);
  }
  await installSkiaTextMeasurer();
  runTest(devicePreset);
} else if (cmd === 'inspect') {
  const { findIpaArg, runIpaInspectCommand } = await import('./commands/ipa.ts');
  const ipaPath = findIpaArg(args);
  if (ipaPath) {
    const exitCode = runIpaInspectCommand(ipaPath, args);
    process.exit(exitCode);
  }
  const target = parseTargetArg(args);
  const devicePreset = parseDeviceArg(args);
  await runInspect(target, devicePreset);
} else if (cmd === 'describe') {
  const { findIpaArg, runIpaDescribeCommand } = await import('./commands/ipa.ts');
  const ipaPath = findIpaArg(args);
  if (ipaPath) {
    const devicePreset = parseDeviceArg(args);
    const exitCode = await runIpaDescribeCommand(ipaPath, args, devicePreset);
    process.exit(exitCode);
  }
  const hasLegacyTargetOrProject = args.some(
    (a) =>
      a === '--target' ||
      a.startsWith('--target=') ||
      a === '--project' ||
      a.startsWith('--project=')
  );
  const usesSimBridgeDescribe = args.some(
    (a) =>
      a === '--sim' ||
      a.startsWith('--sim=') ||
      a === '--subtree' ||
      a.startsWith('--subtree=') ||
      a === '--only' ||
      a.startsWith('--only=') ||
      a === '--testid-like' ||
      a.startsWith('--testid-like=') ||
      a === '--compact' ||
      a === '--no-xy' ||
      a === '--verbose' ||
      a === '-v' ||
      a === '--redact'
  );
  let routeToBridge = usesSimBridgeDescribe;
  if (!routeToBridge && !hasLegacyTargetOrProject) {
    const { connectRunningBridge } = await import('./sim-bridge.ts');
    routeToBridge = (await connectRunningBridge()) !== null;
  }
  if (routeToBridge) {
    const { runSimCommand } = await import('./commands/sim-commands.ts');
    process.exit(await runSimCommand('describe', args));
  }
  const { runDescribeCommand } = await import('./commands/agent.ts');
  const exitCode = await runDescribeCommand(args);
  process.exit(exitCode);
} else if (cmd === 'do') {
  const { findIpaArg, runIpaDoCommand } = await import('./commands/ipa.ts');
  const ipaPath = findIpaArg(args);
  if (ipaPath) {
    const devicePreset = parseDeviceArg(args);
    const exitCode = await runIpaDoCommand(ipaPath, args, devicePreset);
    process.exit(exitCode);
  }
  const doPositionals = extractPositionals(
    args,
    new Set([
      '--sim',
      '--value',
      '--duration',
      '--steps',
      '--scale',
      '--format',
      '--to',
      '--budget',
      '--target',
      '--project',
      '--device',
    ])
  );
  const firstAction = doPositionals[0]?.toLowerCase();
  const hasLegacyTargetOrProject = args.some(
    (a) =>
      a === '--target' ||
      a.startsWith('--target=') ||
      a === '--project' ||
      a.startsWith('--project=')
  );
  const hasBridgeDoFlag = args.some(
    (a) =>
      a === '--then' ||
      a === '--sim' ||
      a.startsWith('--sim=') ||
      a === '--no-wait' ||
      a === '--budget' ||
      a.startsWith('--budget=') ||
      a === '--duration' ||
      a.startsWith('--duration=') ||
      a === '--steps' ||
      a.startsWith('--steps=') ||
      a === '--scale' ||
      a.startsWith('--scale=') ||
      a === '--format' ||
      a.startsWith('--format=') ||
      a === '--to' ||
      a.startsWith('--to=')
  );
  const isLegacyAgentAction =
    (firstAction === 'tap' || firstAction === 'type' || firstAction === 'scroll') &&
    !hasBridgeDoFlag;
  let routeToBridge = !isLegacyAgentAction;
  if (!routeToBridge && !hasLegacyTargetOrProject) {
    const { connectRunningBridge } = await import('./sim-bridge.ts');
    routeToBridge = (await connectRunningBridge()) !== null;
  }
  if (routeToBridge) {
    const { runSimCommand } = await import('./commands/sim-commands.ts');
    process.exit(await runSimCommand('do', args));
  }
  const { runDoCommand } = await import('./commands/agent.ts');
  const exitCode = await runDoCommand(args);
  process.exit(exitCode);
} else if (cmd === 'screenshot') {
  const { findIpaArg, runIpaScreenshotCommand } = await import('./commands/ipa.ts');
  const ipaPath = findIpaArg(args);
  if (ipaPath) {
    const devicePreset = parseDeviceArg(args);
    const exitCode = await runIpaScreenshotCommand(ipaPath, args, devicePreset);
    process.exit(exitCode);
  }
  const isAdvancedShot =
    args[0] === 'appstore' ||
    args[0] === 'layers' ||
    args.some(
      (a) =>
        a === '--area' ||
        a.startsWith('--area=') ||
        a === '--rect' ||
        a.startsWith('--rect=') ||
        a === '--crop' ||
        a.startsWith('--crop=') ||
        a === '--id' ||
        a.startsWith('--id=') ||
        a === '--testid' ||
        a.startsWith('--testid=') ||
        a === '--text' ||
        a.startsWith('--text=') ||
        a === '--no-shell' ||
        a === '--shell-only'
    );
  if (isAdvancedShot) {
    const { runAdvancedScreenshotCommand } = await import('./commands/test-runner.ts');
    const devicePreset = parseDeviceArg(args);
    process.exit(await runAdvancedScreenshotCommand(args, devicePreset));
  }
  const { runScreenshotCommand } = await import('./commands/agent.ts');
  const exitCode = await runScreenshotCommand(args);
  process.exit(exitCode);
} else if (SIM_BRIDGE_COMMANDS.has(cmd)) {
  const { runSimCommand } = await import('./commands/sim-commands.ts');
  const normalizedCmd = cmd === 'set' ? 'settings' : cmd;
  const settingsSubcmds = new Set(['get', 'set', 'reset', 'list', 'patch']);
  const normalizedArgs =
    cmd === 'set' && !settingsSubcmds.has((args[0] ?? '').toLowerCase())
      ? ['set', ...args]
      : args;
  process.exit(await runSimCommand(normalizedCmd, normalizedArgs));
} else if (cmd === 'stream') {
  const { runStreamCommand } = await import('./commands/stream.ts');
  process.exit(await runStreamCommand(args));
} else if (cmd === 'skill') {
  const { runSkillCommand } = await import('./commands/skill.ts');
  process.exit(await runSkillCommand(args));
} else if (cmd === 'cleanup') {
  const { runCleanupCommand } = await import('./commands/cleanup.ts');
  process.exit(await runCleanupCommand(args));
} else if (cmd === 'project-report') {
  const { runProjectReportCommand } = await import('./commands/project-report.ts');
  process.exit(await runProjectReportCommand(args));
} else if (cmd === 'setup') {
  const { runSetupCommand } = await import('./commands/setup.ts');
  process.exit(await runSetupCommand(args));
} else if (cmd === 'runtime') {
  const { runRuntimeCommand } = await import('./commands/toolchain.ts');
  process.exit(await runRuntimeCommand(args));
} else if (cmd === 'compiler') {
  const { runCompilerCommand } = await import('./commands/toolchain.ts');
  process.exit(await runCompilerCommand(args));
} else if (cmd === 'sdk') {
  const { runSdkCommand } = await import('./commands/toolchain.ts');
  process.exit(await runSdkCommand(args));
} else if (cmd === 'config') {
  const { runConfigCommand } = await import('./commands/config.ts');
  process.exit(await runConfigCommand(args));
} else if (cmd === 'upgrade') {
  const { runUpgradeCommand } = await import('./commands/toolchain.ts');
  process.exit(await runUpgradeCommand(args));
} else if (cmd === 'hub') {
  const { runHubCommand } = await import('./commands/hub.ts');
  process.exit(await runHubCommand(args));
} else if (cmd === 'mcp') {
  const { runMcpCommand } = await import('./commands/mcp.ts');
  const exitCode = await runMcpCommand(args);
  process.exit(exitCode);
} else if (cmd === 'doctor') {
  const { runDoctorCommand } = await import('./commands/doctor.ts');
  const exitCode = await runDoctorCommand(args);
  process.exit(exitCode);
} else if (cmd === 'compat') {
  const { runCompatCommand } = await import('./commands/doctor.ts');
  const exitCode = await runCompatCommand(args);
  process.exit(exitCode);
} else if (cmd === 'record') {
  const isMediaExport =
    args[0] === 'render' ||
    args.some(
      (a) =>
        a === '--format' ||
        a.startsWith('--format=') ||
        a === '--frames' ||
        a.startsWith('--frames=') ||
        /\.(mp4|webm|gif)$/i.test(a)
    );
  const devicePreset = parseDeviceArg(args);
  if (isMediaExport) {
    const { runMediaRecordCommand } = await import('./commands/test-runner.ts');
    process.exit(await runMediaRecordCommand(args, devicePreset));
  }
  const outPath = parseFlagValue(args, '--out') ?? path.join(os.tmpdir(), 'session.oprec');
  await installSkiaTextMeasurer();
  runRecord(outPath, devicePreset);
} else if (cmd === 'replay') {
  const filePath = args[0];
  if (!filePath) {
    console.error('Usage: openpeach replay <file.oprec>');
    process.exit(1);
  }
  await installSkiaTextMeasurer();
  runReplay(filePath);
} else if (cmd === 'ios' || cmd === 'android') {
  const defaultDev = cmd === 'android' ? 'pixel-9' : 'iphone-17-pro';
  const hasExplicitDevice = args.some((a) => a === '--device' || a.startsWith('--device='));
  const devicePreset = hasExplicitDevice ? parseDeviceArg(args) : resolveDevicePreset(defaultDev);
  if (cmd === 'ios' && devicePreset.os === 'android') {
    console.error(`Error: Device "${devicePreset.id}" is an Android profile and cannot be used with \`openpeach ios\`.`);
    process.exit(2);
  }
  if (cmd === 'android' && (devicePreset.os === 'ios' || devicePreset.os === 'ipados')) {
    console.error(`Error: Device "${devicePreset.id}" is an iOS profile and cannot be used with \`openpeach android\`.`);
    process.exit(2);
  }
  if (args.includes('--stream')) {
    const { runStreamCommand } = await import('./commands/stream.ts');
    process.exit(await runStreamCommand(['start', cmd, ...args.filter((a) => a !== '--stream')]));
  }
  const { runSimCommand } = await import('./commands/sim-commands.ts');
  const openArgs = hasExplicitDevice ? args : ['--device', devicePreset.id, ...args];
  process.exit(await runSimCommand('open', openArgs));
} else if (cmd === 'open') {
  const { findIpaArg, runIpaOpenCommand } = await import('./commands/ipa.ts');
  const openPositionals = extractPositionals(
    args,
    new Set(['--target', '--profile', '--sim', '--device', '--port', '--host', '--project-root', '--scheme', '--configuration'])
  );
  const firstPositional = openPositionals[0];
  const ipaPath = findIpaArg(args);
  const devicePreset = parseDeviceArg(args);
  if (ipaPath) {
    const rawPort = parseFlagValue(args, '--port');
    const port = rawPort ? Number(rawPort) : 4173;
    const exitCode = await runIpaOpenCommand(ipaPath, args, devicePreset, Number.isFinite(port) ? port : 4173);
    process.exit(exitCode);
  }
  const hasExplicitBridgeFlag = args.some(
    (a) =>
      a === '--profile' ||
      a.startsWith('--profile=') ||
      a === '--ephemeral' ||
      a === '--claim' ||
      a === '--sim' ||
      a.startsWith('--sim=')
  );
  const hasTargetFlag = args.some((a) => a === '--target' || a.startsWith('--target='));
  const hasDeviceFlag = args.some((a) => a === '--device' || a.startsWith('--device='));
  const isExplicitMetroOrBundle = Boolean(
    firstPositional &&
      (/^\d{2,5}$/.test(firstPositional) ||
        /^https?:\/\//i.test(firstPositional) ||
        /\.(jsbundle|bundle|js)$/i.test(firstPositional))
  );
  const isExistingDir = Boolean(
    firstPositional && fs.existsSync(firstPositional) && fs.statSync(firstPositional).isDirectory()
  );
  if (hasExplicitBridgeFlag || (hasTargetFlag && !isExistingDir) || (hasDeviceFlag && !isExplicitMetroOrBundle && !isExistingDir)) {
    const { runSimCommand } = await import('./commands/sim-commands.ts');
    process.exit(await runSimCommand('open', args));
  }
  if (!firstPositional || isExplicitMetroOrBundle) {
    const { runMetroOpenCommand } = await import('./commands/test-runner.ts');
    process.exit(await runMetroOpenCommand(firstPositional, args, devicePreset));
  }
  if (isExistingDir) {
    const rawPort = parseFlagValue(args, '--port');
    const port = rawPort ? Number(rawPort) : 4173;
    await runProject(firstPositional, {
      port: Number.isFinite(port) ? port : 4173,
      host: parseFlagValue(args, '--host') ?? '127.0.0.1',
      hmr: !args.includes('--no-hmr'),
      devicePreset,
      deviceExplicit: hasDeviceFlag,
      launchArguments: [],
      scheme: parseFlagValue(args, '--scheme'),
      xcodeTarget: parseFlagValue(args, '--target'),
      configuration: parseFlagValue(args, '--configuration'),
    });
    process.exit(0);
  }
  // Fallback to sim bridge open (or actionable IPA error)
  const { runSimCommand } = await import('./commands/sim-commands.ts');
  process.exit(await runSimCommand('open', args));
} else if (cmd === 'run') {
  const { ownArgs, launchArguments } = splitLaunchArguments(args);
  const { dirArg, port, host, hmr, devicePreset, deviceExplicit, embeddedMode, scheme, xcodeTarget, configuration } =
    parseRunArgs(ownArgs);
  if (dirArg.toLowerCase().endsWith('.ipa') || dirArg.toLowerCase().endsWith('.app')) {
    refuseLaunchArguments(launchArguments);
    const { runIpaLiveServer } = await import('./commands/ipa.ts');
    await runIpaLiveServer(dirArg, { port, devicePreset });
  } else {
    await runProject(dirArg, {
      port,
      host,
      hmr,
      devicePreset,
      deviceExplicit,
      embeddedMode,
      launchArguments,
      scheme,
      xcodeTarget,
      configuration,
    });
  }
} else if (cmd === 'studio' && isStudioCommand(args[0])) {
  process.exit(await runStudioCommand(args[0], args.slice(1)));
} else if (cmd === 'studio' && (args.includes('--help') || args.includes('-h'))) {
  console.log(`${STUDIO_USAGE}\n\n${STUDIO_COMMAND_USAGE}`);
  process.exit(0);
} else if (cmd === 'studio') {
  const { ownArgs, launchArguments } = splitLaunchArguments(args);
  const { dirArg, port, host, hmr, devicePreset, deviceExplicit, embeddedMode, scheme, xcodeTarget, configuration } =
    parseStudioArgs(ownArgs);
  await runProject(dirArg, {
    port,
    host,
    hmr,
    devicePreset,
    deviceExplicit,
    embeddedMode,
    studioMode: true,
    launchArguments,
    scheme,
    xcodeTarget,
    configuration,
  });
} else if (cmd === 'build') {
  const { embeddedMode, remainingArgs } = parseEmbeddedModeArg(args);
  const prevEmbeddedEnv = process.env.OPENPEACH_EMBEDDED_MODE;
  if (embeddedMode !== undefined) {
    process.env.OPENPEACH_EMBEDDED_MODE = embeddedMode;
  }
  try {
    await runBuildCommand(remainingArgs);
  } finally {
    if (embeddedMode !== undefined) {
      if (prevEmbeddedEnv === undefined) {
        delete process.env.OPENPEACH_EMBEDDED_MODE;
      } else {
        process.env.OPENPEACH_EMBEDDED_MODE = prevEmbeddedEnv;
      }
    }
  }
} else if (cmd === 'share') {
  await runShareCommand(args);
} else if (cmd === 'daemon') {
  const { runDaemonCommand } = await import('./commands/daemon.ts');
  const exitCode = await runDaemonCommand(args);
  process.exit(exitCode);
} else if (cmd === 'init-ci') {
  const { runInitCiCommand } = await import('./commands/init-ci.ts');
  const exitCode = await runInitCiCommand(args);
  process.exit(exitCode);
} else if (cmd === 'verify') {
  const { runVerifyCommand } = await import('./commands/verify.ts');
  const exitCode = await runVerifyCommand(args);
  process.exit(exitCode);
} else if (cmd === 'worker') {
  const { runWorkerCommand } = await import('./commands/worker.ts');
  await runWorkerCommand(args);
} else if (cmd === 'serve') {
  if (args.includes('--bridge')) {
    const { startSimBridgeServer, resolveBridgePort } = await import('./sim-bridge.ts');
    const rawPort = parseFlagValue(args, '--port');
    const port = rawPort ? Number(rawPort) : resolveBridgePort();
    const bridge = await startSimBridgeServer({ port });
    console.log(`OpenPeach Sim Bridge listening on ${bridge.url}`);
    await new Promise<void>((resolve) => {
      const stop = () => {
        bridge.stop();
        resolve();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    process.exit(0);
  }
  const rawPort = parseFlagValue(args, '--port');
  const port = rawPort ? Number(rawPort) : 4173;
  const host = parseFlagValue(args, '--host') ?? '127.0.0.1';
  const target = parseTargetArg(args);
  const devicePreset = parseDeviceArg(args);
  const watchDir = parseFlagValue(args, '--watch');
  const servePort = Number.isFinite(port) ? port : 4173;
  await requireFreePort(servePort, host);
  await runServe(servePort, target, devicePreset, watchDir, undefined, { host });
} else if (cmd === 'build-swiftwasm') {
  const { embeddedMode, remainingArgs } = parseEmbeddedModeArg(args);
  const projectDir =
    parseFlagValue(remainingArgs, '--project') ??
    parseFlagValue(remainingArgs, '--package') ??
    path.join(REPO_ROOT, 'external-apps/SwiftUI-Landmarks');
  const outWasm =
    parseFlagValue(remainingArgs, '--out') ?? path.join(WEB_PUBLIC_DIR, 'openpeach_landmarks.wasm');
  const forceRebuild = remainingArgs.includes('--force');
  const scheme = parseFlagValue(remainingArgs, '--scheme');
  const xcodeTarget = parseFlagValue(remainingArgs, '--target');
  const configuration = parseFlagValue(remainingArgs, '--configuration');
  await runBuildSwiftWasm(projectDir, outWasm, forceRebuild, embeddedMode, {
    scheme,
    target: xcodeTarget,
    configuration,
  });
} else {
  console.error(`Unknown command "${cmd}".\n\n${CLI_USAGE}`);
  process.exit(1);
}

function parseRunArgs(cliArgs: string[]): {
  dirArg: string;
  port: number;
  host: string;
  hmr: boolean;
  devicePreset: DevicePreset;
  deviceExplicit: boolean;
  embeddedMode?: EmbeddedSwiftMode;
  scheme?: string;
  xcodeTarget?: string;
  configuration?: string;
} {
  const { embeddedMode, remainingArgs } = parseEmbeddedModeArg(cliArgs);
  let dirArg: string | undefined;
  const valueFlags = new Set(['--port', '--host', '--device', '--scheme', '--target', '--configuration']);
  for (let i = 0; i < remainingArgs.length; i++) {
    const arg = remainingArgs[i]!;
    if (valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (
      arg.startsWith('--port=') ||
      arg.startsWith('--host=') ||
      arg.startsWith('--device=') ||
      arg.startsWith('--scheme=') ||
      arg.startsWith('--target=') ||
      arg.startsWith('--configuration=') ||
      arg === '--no-hmr'
    ) {
      continue;
    }
    if (arg.startsWith('-')) {
      console.error(`Unknown option "${arg}".\n${RUN_USAGE}`);
      process.exit(1);
    }
    if (!dirArg) {
      dirArg = arg;
    }
  }

  if (!dirArg) {
    console.error(`Error: Missing project directory <dir>.\n${RUN_USAGE}`);
    process.exit(1);
  }

  const rawPort = parseFlagValue(remainingArgs, '--port');
  const parsedPort = rawPort !== undefined ? Number(rawPort) : 4173;
  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
    console.error(`Error: Invalid --port "${rawPort}". Expected an integer between 0 and 65535.\n${RUN_USAGE}`);
    process.exit(1);
  }

  const host = parseFlagValue(remainingArgs, '--host') ?? '127.0.0.1';
  const hmr = !remainingArgs.includes('--no-hmr');
  const deviceExplicit = remainingArgs.some((arg) => arg === '--device' || arg.startsWith('--device='));
  const devicePreset = parseDeviceArg(remainingArgs);
  const scheme = parseFlagValue(remainingArgs, '--scheme');
  const xcodeTarget = parseFlagValue(remainingArgs, '--target');
  const configuration = parseFlagValue(remainingArgs, '--configuration');
  return {
    dirArg,
    port: parsedPort,
    host,
    hmr,
    devicePreset,
    deviceExplicit,
    embeddedMode,
    scheme,
    xcodeTarget,
    configuration,
  };
}

function refuseLaunchArguments(launchArguments: readonly string[]): void {
  if (launchArguments.length === 0) return;
  console.error(
    `Error: This project can't take the arguments after "--": ${launchArguments.join(' ')}\n` +
      'Only SwiftUI apps and Android apps built with Gradle can. Run it again without them.'
  );
  process.exit(1);
}

/** Splits `run`/`studio` arguments at the first `--`: the rest belongs to the app and is passed on as it is. */
function splitLaunchArguments(cliArgs: string[]): { ownArgs: string[]; launchArguments: string[] } {
  const separator = cliArgs.indexOf('--');
  if (separator < 0) return { ownArgs: cliArgs, launchArguments: [] };
  return { ownArgs: cliArgs.slice(0, separator), launchArguments: cliArgs.slice(separator + 1) };
}
function parseStudioArgs(cliArgs: string[]): {
  dirArg: string;
  port: number;
  host: string;
  hmr: boolean;
  devicePreset: DevicePreset;
  deviceExplicit: boolean;
  embeddedMode?: EmbeddedSwiftMode;
  scheme?: string;
  xcodeTarget?: string;
  configuration?: string;
} {
  const { embeddedMode, remainingArgs } = parseEmbeddedModeArg(cliArgs);
  let dirArg: string | undefined;
  const valueFlags = new Set(['--port', '--host', '--device', '--scheme', '--target', '--configuration']);
  for (let i = 0; i < remainingArgs.length; i++) {
    const arg = remainingArgs[i]!;
    if (valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (
      arg.startsWith('--port=') ||
      arg.startsWith('--host=') ||
      arg.startsWith('--device=') ||
      arg.startsWith('--scheme=') ||
      arg.startsWith('--target=') ||
      arg.startsWith('--configuration=') ||
      arg === '--no-hmr'
    ) {
      continue;
    }
    if (arg.startsWith('-')) {
      console.error(`Unknown option "${arg}".\n${STUDIO_USAGE}`);
      process.exit(1);
    }
    if (!dirArg) {
      dirArg = arg;
    }
  }

  if (!dirArg) {
    // The example ships with the repository but not with the npm package.
    const defaultPowderline = path.join(REPO_ROOT, 'examples/powderline-game');
    dirArg = fs.existsSync(defaultPowderline) ? defaultPowderline : process.cwd();
  }

  const rawPort = parseFlagValue(remainingArgs, '--port');
  const parsedPort = rawPort !== undefined ? Number(rawPort) : DEFAULT_STUDIO_PORT;
  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
    console.error(`Error: Invalid --port "${rawPort}". Expected an integer between 0 and 65535.\n${STUDIO_USAGE}`);
    process.exit(1);
  }

  const host = parseFlagValue(remainingArgs, '--host') ?? '127.0.0.1';
  const hmr = !remainingArgs.includes('--no-hmr');
  const deviceExplicit = remainingArgs.some((arg) => arg === '--device' || arg.startsWith('--device='));
  const devicePreset = parseDeviceArg(remainingArgs);
  const scheme = parseFlagValue(remainingArgs, '--scheme');
  const xcodeTarget = parseFlagValue(remainingArgs, '--target');
  const configuration = parseFlagValue(remainingArgs, '--configuration');
  return {
    dirArg,
    port: parsedPort,
    host,
    hmr,
    devicePreset,
    deviceExplicit,
    embeddedMode,
    scheme,
    xcodeTarget,
    configuration,
  };
}

function getMimeTypeForAsset(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const known = STATIC_ASSET_MIME_TYPES[ext];
  if (known) return known.mimeType;
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.ico') return 'image/x-icon';
  if (ext === '.webmanifest') return 'application/manifest+json';
  if (ext === '.woff2') return 'font/woff2';
  if (ext === '.woff') return 'font/woff';
  return 'application/octet-stream';
}

function serveWasmResponse(req: Request, absPath: string): Response {
  const asset = getCachedWasmAsset(absPath);
  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/wasm',
    ETag: asset.etag,
    Vary: 'Accept-Encoding',
    'Cache-Control': 'no-cache',
    'Access-Control-Expose-Headers': 'ETag',
    'X-OpenPeach-Wasm-Bytes': String(asset.rawBytes.byteLength),
  };
  if (req.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: baseHeaders,
    });
  }
  const ifNoneMatch = req.headers.get('if-none-match');
  if (ifNoneMatch && ifNoneMatch.trim() === asset.etag) {
    return new Response(null, {
      status: 304,
      headers: baseHeaders,
    });
  }
  if ((req.headers.get('accept-encoding') ?? '').includes('gzip')) {
    if (!asset.gzipBytes) {
      asset.gzipBytes = Bun.gzipSync(asset.rawBytes);
    }
    return new Response(asset.gzipBytes, {
      headers: {
        ...baseHeaders,
        'Content-Encoding': 'gzip',
      },
    });
  }
  return new Response(asset.rawBytes, {
    headers: baseHeaders,
  });
}

/** Address a browser on this machine reaches a server bound to `host` at. */
function localServerUrl(host: string, port: number): string {
  if (host === '0.0.0.0' || host === '::' || host === '*' || host === 'localhost') return `http://127.0.0.1:${port}`;
  return `http://${host.includes(':') ? `[${host}]` : host}:${port}`;
}

/** Studio changes and rebuilds Swift sources, so it takes nothing else. */
function requireSwiftUIProject(projectDir: string): void {
  const refuse = (reason: string): never => {
    console.error(
      `Error: ${reason} Studio works with SwiftUI projects only; to run another kind of app use: openpeach run ${projectDir}\n${STUDIO_USAGE}`
    );
    process.exit(1);
  };
  const isReactNative = () => {
    try {
      resolveReactNativeProject(projectDir, { includeDataUris: false });
      return true;
    } catch (err) {
      if (err instanceof ProjectResolutionError) return false;
      throw err;
    }
  };
  if (detectTauriProject(projectDir)) refuse(`"${projectDir}" is a Tauri project.`);
  if (detectCapacitorProject(projectDir)) refuse(`"${projectDir}" is a Capacitor project.`);
  if (detectFlutterProject(projectDir)) refuse(`"${projectDir}" is a Flutter project.`);
  if (isReactNative()) refuse(`"${projectDir}" is a React Native / Expo project.`);
  try {
    scanSwiftUIProject(projectDir);
  } catch (err) {
    if (!(err instanceof SwiftProjectNotFoundError)) throw err;
    refuse(`No SwiftUI app was found in "${projectDir}".`);
  }
}

/** Whether something accepts connections at this address. */
async function answersAt(hostname: string, port: number): Promise<boolean> {
  try {
    const socket = await Bun.connect({ hostname, port, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

/** Stops with a readable message before a build that may take minutes, not after it. */
async function requireFreePort(port: number, host: string): Promise<void> {
  if (port === 0) return;
  const refuse = (reason: string): never => {
    console.error(`Error: ${reason}`);
    process.exit(1);
  };
  const inUse = `Port ${port} is already in use. Stop the other server or pass another port with --port <n>.`;
  // macOS lets a loopback server and a wildcard one share a port, so a free bind is not enough.
  if (await answersAt(new URL(localServerUrl(host, port)).hostname.replace(/^\[|\]$/g, ''), port)) refuse(inUse);
  try {
    Bun.listen({ hostname: host, port, socket: { data() {} } }).stop(true);
  } catch (err) {
    const taken = err instanceof Error && 'code' in err && err.code === 'EADDRINUSE';
    refuse(taken ? inUse : `Cannot listen on ${host}:${port}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function runProject(
  dirArg: string,
  options: {
    port: number;
    host?: string;
    hmr: boolean;
    devicePreset: DevicePreset;
    deviceExplicit: boolean;
    embeddedMode?: EmbeddedSwiftMode;
    studioMode?: boolean;
    launchArguments: readonly string[];
    scheme?: string;
    xcodeTarget?: string;
    configuration?: string;
  }
) {
  const serveOpts = {
    host: options.host,
    studioMode: options.studioMode,
    launchArguments: options.launchArguments,
  };
  const usage = options.studioMode ? STUDIO_USAGE : RUN_USAGE;
  const resolvedDir = path.resolve(dirArg);
  if (!fs.existsSync(resolvedDir)) {
    console.error(`Error: Project directory does not exist: ${resolvedDir}\n${usage}`);
    process.exit(1);
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedDir);
  } catch (err) {
    console.error(
      `Error: Unable to inspect project directory "${resolvedDir}": ${err instanceof Error ? err.message : String(err)}\n${usage}`
    );
    process.exit(1);
  }
  if (!stat.isDirectory()) {
    console.error(`Error: Path is not a directory: ${resolvedDir}\n${usage}`);
    process.exit(1);
  }
  if (options.studioMode) requireSwiftUIProject(resolvedDir);
  await requireFreePort(options.port, options.host ?? '127.0.0.1');

  // 1. Tauri (checked before RN/Expo since Tauri frontends typically have package.json)
  const tauriDetected = detectTauriProject(resolvedDir);
  if (tauriDetected) {
    const effectiveDevice = resolveDefaultDeviceForProject(
      'tauri',
      options.devicePreset,
      options.deviceExplicit
    );
    const adapter = createProjectAdapter('tauri', resolvedDir);
    await runServe(
      options.port,
      'demo',
      effectiveDevice,
      undefined,
      {
        kind: 'tauri',
        projectDir: resolvedDir,
        appName: tauriDetected.appName,
        adapter,
        hmr: options.hmr,
      },
      serveOpts
    );
    return;
  }

  // 1b. Capacitor (checked before RN/Expo since Capacitor projects have package.json + capacitor.config.*)
  const capacitorDetected = detectCapacitorProject(resolvedDir);
  if (capacitorDetected) {
    const effectiveDevice = resolveDefaultDeviceForProject(
      'capacitor',
      options.devicePreset,
      options.deviceExplicit
    );
    const adapter = createProjectAdapter('capacitor', resolvedDir);
    await runServe(
      options.port,
      'demo',
      effectiveDevice,
      undefined,
      {
        kind: 'capacitor',
        projectDir: resolvedDir,
        appName: capacitorDetected.appName,
        adapter,
        hmr: options.hmr,
      },
      serveOpts
    );
    return;
  }

  // 1c. Flutter (checked before SwiftUI/Android since Flutter projects contain ios/ and android/ subdirs)
  const flutterDetected = detectFlutterProject(resolvedDir);
  if (flutterDetected) {
    const effectiveDevice = resolveDefaultDeviceForProject(
      'flutter',
      options.devicePreset,
      options.deviceExplicit
    );
    const adapter = createProjectAdapter('flutter', resolvedDir);
    await runServe(
      options.port,
      'demo',
      effectiveDevice,
      undefined,
      {
        kind: 'flutter',
        projectDir: resolvedDir,
        appName: flutterDetected.appName,
        adapter,
        hmr: options.hmr,
      },
      serveOpts
    );
    return;
  }

  // 2. React Native / Expo
  const platform = options.devicePreset.os === 'android' ? 'android' : 'ios';
  let rnErr: unknown = null;
  try {
    const rnProject = resolveReactNativeProject(resolvedDir, {
      includeDataUris: false,
      platform,
    });
    await runServe(
      options.port,
      'demo',
      options.devicePreset,
      undefined,
      {
        kind: 'rn',
        projectDir: resolvedDir,
        rnProject,
        hmr: options.hmr,
      },
      serveOpts
    );
    return;
  } catch (err) {
    if (!(err instanceof ProjectResolutionError)) {
      console.error(
        `Error: Failed to resolve React Native / Expo project at "${resolvedDir}": ${err instanceof Error ? err.message : String(err)}`
      );
      process.exit(1);
    }
    rnErr = err;
  }

  // 3. SwiftUI
  const configLookupDir =
    resolvedDir.endsWith('.xcworkspace') || resolvedDir.endsWith('.xcodeproj')
      ? path.dirname(resolvedDir)
      : resolvedDir;
  let configOpen: { scheme?: string; target?: string; configuration?: string } | undefined;
  try {
    configOpen = (await loadOpenPeachConfig(configLookupDir))?.config.open;
  } catch {
    // Config validation errors are surfaced by dedicated config loaders/doctor
  }
  const effectiveScheme = options.scheme ?? configOpen?.scheme;
  const effectiveXcodeTarget = options.xcodeTarget ?? configOpen?.target;
  const effectiveConfiguration = options.configuration ?? configOpen?.configuration;

  let swiftScan: ScannedSwiftUIProject | null = null;
  let swiftErr: unknown = null;
  try {
    swiftScan = scanSwiftUIProject(resolvedDir, {
      ...(effectiveScheme ? { scheme: effectiveScheme } : {}),
      ...(effectiveXcodeTarget ? { target: effectiveXcodeTarget } : {}),
      ...(effectiveConfiguration ? { configuration: effectiveConfiguration } : {}),
    });
  } catch (err) {
    if (!(err instanceof SwiftProjectNotFoundError)) {
      console.error(
        `Error: Failed to scan SwiftUI project at "${resolvedDir}": ${err instanceof Error ? err.message : String(err)}`
      );
      process.exit(1);
    }
    swiftErr = err;
  }

  if (swiftScan) {
    let swiftBuild: SwiftWasmBuildResult;
    try {
      swiftBuild = await buildSwiftWasmProjectAsync(resolvedDir, {
        workspaceRoot: REPO_ROOT,
        embeddedMode: options.embeddedMode,
        ...(effectiveScheme ? { scheme: effectiveScheme } : {}),
        ...(effectiveXcodeTarget ? { target: effectiveXcodeTarget } : {}),
        ...(effectiveConfiguration ? { configuration: effectiveConfiguration } : {}),
      });
    } catch (err) {
      if (err instanceof SwiftWasmBuildError) {
        console.error(`Error: SwiftWasm compilation failed for "${resolvedDir}": ${err.message}`);
        if (err.stderr) console.error(err.stderr);
        process.exit(err.exitCode || 1);
      }
      console.error(
        `Error: SwiftWasm build failed for "${resolvedDir}": ${err instanceof Error ? err.message : String(err)}`
      );
      process.exit(1);
    }

    if (swiftBuild.embeddedFallbackReason) {
      console.warn(`[openpeach] SwiftWasm profile=standard (${swiftBuild.embeddedFallbackReason})`);
    } else if (swiftBuild.resolvedProfile === 'embedded') {
      console.log(
        `[openpeach] SwiftWasm profile=embedded (${(swiftBuild.wasmBytesSize / 1024).toFixed(1)} KB raw)`
      );
    }

    const mergedLaunchArgs = [
      ...(swiftScan.schemeLaunchArguments ?? []),
      ...options.launchArguments,
    ];
    await runServe(
      options.port,
      'demo',
      options.devicePreset,
      undefined,
      {
        kind: 'swiftui',
        projectDir: swiftScan.rootDir,
        swiftScan,
        swiftBuild,
        hmr: options.hmr,
        embeddedMode: options.embeddedMode,
        ...(effectiveScheme ? { scheme: effectiveScheme } : {}),
        ...(effectiveXcodeTarget ? { xcodeTarget: effectiveXcodeTarget } : {}),
        ...(effectiveConfiguration ? { configuration: effectiveConfiguration } : {}),
      },
      { ...serveOpts, launchArguments: mergedLaunchArgs }
    );
    return;
  }

  // 4. Android / Kotlin Compose
  const androidDetected = detectAndroidProject(resolvedDir);
  if (androidDetected) {
    const effectiveDevice = resolveDefaultDeviceForProject(
      'android',
      options.devicePreset,
      options.deviceExplicit
    );
    let adapter: ReturnType<typeof createAndroidProjectAdapter>;
    try {
      adapter = createAndroidProjectAdapter(resolvedDir, { launchArguments: options.launchArguments });
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    await runServe(
      options.port,
      'demo',
      effectiveDevice,
      undefined,
      {
        kind: 'android',
        projectDir: resolvedDir,
        appName: androidDetected.appName,
        adapter,
        hmr: options.hmr,
      },
      serveOpts
    );
    return;
  }

  const rnDetail = rnErr instanceof Error ? rnErr.message : String(rnErr ?? 'not detected');
  const swiftDetail = swiftErr instanceof Error ? swiftErr.message : String(swiftErr ?? 'not detected');
  console.error(
    `Error: "${resolvedDir}" is neither a recognized React Native / Expo project nor a SwiftUI project, nor a Tauri or Android / Kotlin Compose project.\n` +
      `  - Tauri check: no src-tauri/tauri.conf.json (or root tauri.conf.json + src-tauri/Cargo.toml) found\n` +
      `  - React Native / Expo check: ${rnDetail}\n` +
      `  - SwiftUI check: ${swiftDetail}\n` +
      `  - Android / Kotlin Compose check: no Gradle build files, AndroidManifest.xml, or @Composable Kotlin sources found\n` +
      `${RUN_USAGE}`
  );
  process.exit(1);
}

async function runBuildSwiftWasm(
  projectDir: string,
  outWasmPath: string,
  forceRebuild = false,
  embeddedMode?: EmbeddedSwiftMode,
  xcodeOptions: { scheme?: string; target?: string; configuration?: string } = {}
) {
  const configLookupDir =
    projectDir.endsWith('.xcworkspace') || projectDir.endsWith('.xcodeproj')
      ? path.dirname(path.resolve(projectDir))
      : path.resolve(projectDir);
  let configOpen: { scheme?: string; target?: string; configuration?: string } | undefined;
  try {
    configOpen = (await loadOpenPeachConfig(configLookupDir))?.config.open;
  } catch {
    // Ignore optional config parse errors during direct swiftwasm build
  }
  const scheme = xcodeOptions.scheme ?? configOpen?.scheme;
  const target = xcodeOptions.target ?? configOpen?.target;
  const configuration = xcodeOptions.configuration ?? configOpen?.configuration;
  try {
    const result = await buildSwiftWasmProjectAsync(projectDir, {
      workspaceRoot: REPO_ROOT,
      outWasmPath,
      forceRebuild,
      embeddedMode,
      ...(scheme ? { scheme } : {}),
      ...(target ? { target } : {}),
      ...(configuration ? { configuration } : {}),
    });
    const rawBytes = fs.statSync(result.wasmPath).size;
    const gzipBytes = Bun.gzipSync(new Uint8Array(fs.readFileSync(result.wasmPath))).byteLength;
    const elapsedSec = (result.durationMs / 1000).toFixed(2);
    const cacheTag = result.cacheHit ? 'CACHE HIT' : 'BUILT';
    const profileTag = result.resolvedProfile ?? 'standard';
    const fmtSize = (bytes: number) =>
      bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(2)} MB`;
    console.log(
      `${cacheTag} ${result.wasmPath} (profile=${profileTag}, raw=${fmtSize(rawBytes)}, gzip=${fmtSize(gzipBytes)}, ${elapsedSec}s)`
    );
    if (result.embeddedFallbackReason) {
      console.warn(`[openpeach] Embedded Swift fallback: ${result.embeddedFallbackReason}`);
    }
  } catch (err) {
    if (err instanceof SwiftWasmBuildError) {
      console.error(err.message);
      if (err.stderr) console.error(err.stderr);
      process.exit(err.exitCode || 1);
    }
    throw err;
  }
}

function attachRecorderToLoop(loop: any, recorder: SceneRecorder) {
  let pendingInputs: InputEvent[] = [];
  const origEnqueue = loop.enqueueInput.bind(loop);
  const origStep = loop.step.bind(loop);

  // Record initial mount commit
  recorder.recordCommit({
    frameNumber: loop.frameNumber,
    displayTimestampMs: loop.displayTimestampMs,
    sceneHash: loop.computeSceneHash(),
    scene: loop.scene,
    springStates: loop.springs,
  });

  loop.enqueueInput = (event: InputEvent) => {
    pendingInputs.push({ ...event });
    return origEnqueue(event);
  };

  loop.step = (dtMs?: number) => {
    const inputsForFrame = pendingInputs;
    pendingInputs = [];
    const frame = origStep(dtMs);
    for (const evt of inputsForFrame) {
      recorder.recordInput(evt, frame.frameNumber, frame.displayTimestampMs);
    }
    recorder.recordCommit({
      frameNumber: frame.frameNumber,
      displayTimestampMs: frame.displayTimestampMs,
      sceneHash: frame.sceneHash,
      scene: frame.scene,
      springStates: loop.springs,
    });
    return frame;
  };
}

function runTest(devicePreset: DevicePreset = resolveDevicePreset('iphone-17-pro')) {
  const started = performance.now();
  const app = createCounterApp();
  const loop = new FrameLoop({ renderRoot: app.render, profile: devicePreset.id });
  const qa = new QARunner(loop);

  const trace = runDefaultQAFlow(qa);
  const elapsedMs = (performance.now() - started).toFixed(2);

  console.log(
    `PASS OpenPeach QA Flow (${trace.length} actions, ${loop.frameNumber} frames, device=${devicePreset.id}, ${elapsedMs}ms)`
  );
  for (const step of trace) {
    console.log(
      `  [frame ${String(step.frame).padStart(2, '0')}] ${step.action.padEnd(8)} ${step.target} -> hash=${step.hash}`
    );
  }
}

async function runInspect(
  target: TargetPlatform,
  devicePreset: DevicePreset = resolveDevicePreset('iphone-17-pro')
) {
  const session = await createTargetSession(target, devicePreset);
  const tree = buildAccessibilityTree(session.loop.scene);
  console.log(JSON.stringify(tree, null, 2));
}

function runRecord(
  outPath: string,
  devicePreset: DevicePreset = resolveDevicePreset('iphone-17-pro')
) {
  const started = performance.now();
  const app = createCounterApp();
  const loop = new FrameLoop({ renderRoot: app.render, profile: devicePreset.id });
  const recorder = new SceneRecorder({ appName: 'counter-app', profile: devicePreset.id });

  attachRecorderToLoop(loop, recorder);
  recorder.recordNetworkResponse({
    url: '/api/scene',
    method: 'GET',
    status: 200,
    body: { profile: loop.profile.name, initialTasks: app.state.tasks.length },
    timestampMs: loop.displayTimestampMs,
  });

  const qa = new QARunner(loop);
  const trace = runDefaultQAFlow(qa);

  const jsonl = recorder.toJSONL();
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, jsonl, 'utf8');

  const stats = recorder.getStats();
  const elapsedMs = (performance.now() - started).toFixed(2);
  console.log(
    `RECORDED ${outPath} (${stats.commitCount} commits, ${stats.inputCount} inputs, ${stats.networkCount} network, ${(stats.byteSize / 1024).toFixed(2)} KB, ${trace.length} QA steps, ${elapsedMs}ms)`
  );
}

function runReplay(filePath: string) {
  const started = performance.now();
  if (!fs.existsSync(filePath)) {
    console.error(`Recording not found: ${filePath}`);
    process.exit(1);
  }

  const jsonl = fs.readFileSync(filePath, 'utf8');
  const resumer = GoLiveResumer.fromJSONL(jsonl);
  const timeline = resumer.getTimeline();

  if (timeline.length === 0) {
    console.error('Recording contains 0 commits.');
    process.exit(1);
  }

  // Verify scrub reconstruction across all timeline commits
  for (let i = 0; i < timeline.length; i++) {
    const scrubbed = resumer.scrubToIndex(i);
    if (!scrubbed.scene) {
      console.error(`Scrub reconstruction failed at commit ${i}`);
      process.exit(1);
    }
  }

  // Verify Go-Live Resume at midpoint and final commit
  const midIdx = Math.floor(timeline.length / 2);
  const checkpoints = [timeline[midIdx], timeline[timeline.length - 1]];

  for (const pt of checkpoints) {
    const live = resumer.goLiveAt({
      frameNumber: pt.frameNumber,
      createSession: () => {
        const freshApp = createCounterApp();
        const freshLoop = new FrameLoop({
          renderRoot: freshApp.render,
          profile: 'iphone-17-pro',
        });
        return { app: freshApp, loop: freshLoop };
      },
    });

    if (live.sceneHash !== pt.sceneHash) {
      console.error(
        `Go-Live Resume hash mismatch at frame ${pt.frameNumber}: expected ${pt.sceneHash}, got ${live.sceneHash}`
      );
      process.exit(1);
    }
  }

  const elapsedMs = (performance.now() - started).toFixed(2);
  console.log(
    `PASS .oprec Replay & Go-Live Resume (${timeline.length} commits verified, final frame=${timeline[timeline.length - 1].frameNumber}, hash=${timeline[timeline.length - 1].sceneHash}, ${elapsedMs}ms)`
  );
}

function parsePathnameAndSearch(reqUrl: string): { pathname: string; searchParams: URLSearchParams } {
  const withoutOrigin = reqUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]+/, '');
  const [rawPath, rawQuery = ''] = withoutOrigin.split('?');
  return {
    pathname: rawPath || '/',
    searchParams: new URLSearchParams(rawQuery),
  };
}

async function runServe(
  port: number,
  initialTarget: TargetPlatform = 'demo',
  initialDevice: DevicePreset = resolveDevicePreset('iphone-17-pro'),
  watchDir?: string,
  runContext?: RunProjectContext,
  serverOptions?: { host?: string; studioMode?: boolean; launchArguments?: readonly string[] }
) {
  const bindHost = serverOptions?.host ?? '127.0.0.1';
  const studioMode = Boolean(serverOptions?.studioMode);
  const launchArguments = serverOptions?.launchArguments ?? [];
  if (runContext?.kind !== 'swiftui' && !(isLiveAdapterRunContext(runContext) && runContext.adapter instanceof AndroidGradleAdapter)) {
    refuseLaunchArguments(launchArguments);
  }
  const studio = studioMode && runContext?.kind === 'swiftui' ? createStudio(runContext) : null;
  // The browser draws the bundled fonts, so scenes laid out here are measured with them too, not with
  // this Mac's SF Pro.
  process.env.OPENPEACH_DISABLE_CORETEXT ??= '1';
  const splitSdkPack = buildSplitSdkPack({ repoRoot: REPO_ROOT });
  let activeDevice: DevicePreset = initialDevice;
  let session = await createTargetSession(initialTarget, activeDevice);
  let activeTarget: TargetPlatform = session.target;
  let app = session.app;
  let loop = session.loop;
  let recorder = session.recorder;
  let hmrWatcher: HmrWatcher | null = null;
  const activeAdapter: LiveProjectAdapter | null =
    isLiveAdapterRunContext(runContext)
      ? runContext.adapter
      : null;
  let adapterUnsubscribe: (() => void) | null = null;

  const swiftImageMap = new Map<string, string>();
  const swiftJsonMap = new Map<string, string>();
  let swiftImageScales: Record<string, number> = {};
  let swiftTemplateImages: string[] = [];
  let activeSwiftWasmPath: string | null = null;
  const cModules = new CModuleEndpoint();
  let swiftWatcher: { close(): void } | null = null;
  let swiftDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let swiftReloadVersion = 0;

  type SwiftRunContext = Extract<RunProjectContext, { kind: 'swiftui' }>;

  function buildSwiftProject(context: SwiftRunContext): Promise<SwiftWasmBuildResult> {
    return buildSwiftWasmProjectAsync(context.projectDir, {
      workspaceRoot: REPO_ROOT,
      embeddedMode: context.embeddedMode,
      ...(context.scheme ? { scheme: context.scheme } : {}),
      ...(context.xcodeTarget ? { target: context.xcodeTarget } : {}),
      ...(context.configuration ? { configuration: context.configuration } : {}),
    });
  }

  /** Serves a finished build and tells every open page to load it; returns its version. */
  function serveSwiftBuild(context: SwiftRunContext, rebuilt: SwiftWasmBuildResult, changedFile: string): number {
    context.swiftBuild = rebuilt;
    context.swiftScan = rebuilt.scan;
    refreshSwiftAssetMaps(rebuilt.scan, rebuilt);
    const version = ++swiftReloadVersion;
    server.publish(
      SCENE_TOPIC,
      JSON.stringify({
        type: 'swiftwasm_reload',
        version,
        wasmUrl: `/assets/swiftwasm/app.wasm?v=${version}`,
        changedFile,
      })
    );
    return version;
  }

  function publishSwiftBuildError(topic: string, error: string, changedFile: string): void {
    server.publish(
      topic,
      JSON.stringify({
        type: 'hmr_error',
        version: ++swiftReloadVersion,
        changedFile,
        phase: 'bundle',
        error,
        rebuildMs: 0,
        timestampMs: Date.now(),
      })
    );
  }

  function createStudio(context: SwiftRunContext) {
    const session = new StudioSession(context.projectDir);
    const publish = (payload: Record<string, unknown>) => {
      server.publish(STUDIO_TOPIC, JSON.stringify(payload));
    };
    const live: StudioLive = new StudioLive({
      builtSourceHash: context.swiftBuild.sourceSha256,
      readSourceHash() {
        try {
          return scanSwiftUIProject(context.projectDir, {
            ...(context.scheme ? { scheme: context.scheme } : {}),
            ...(context.xcodeTarget ? { target: context.xcodeTarget } : {}),
            ...(context.configuration ? { configuration: context.configuration } : {}),
          }).sourceSha256;
        } catch (err) {
          // The project has no Swift source left, or a file went away during the scan.
          console.warn(`[openpeach] Cannot read the project: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }
      },
      async build(changedFile) {
        const rebuilt = await buildSwiftProject(context);
        return { version: serveSwiftBuild(context, rebuilt, changedFile), sourceHash: rebuilt.sourceSha256 };
      },
      onActivity(activity) {
        publish({ type: 'studio_activity', ...activity });
        if (activity.status !== 'failed') return;
        const error = activity.error ?? 'unknown error';
        console.error(`[openpeach] ${activity.label}: ${error}`);
        if (activity.source === 'external') {
          publishSwiftBuildError(STUDIO_TOPIC, error, activity.files[0] ?? '');
        }
      },
      onStateChange: () => publish(state()),
    });
    // Build numbers start again with each run, so a page needs this to notice a restart.
    const runId = crypto.randomUUID();
    const state = () => ({
      type: 'studio_state',
      runId,
      build: live.build,
      appName: context.swiftBuild.appStructName || path.basename(context.projectDir),
      ...undoState(session),
    });
    return {
      session,
      live,
      state,
      key: createStudioKey(),
      tunnelManager: new StudioTunnelManager(),
      previewBridge: new StudioPreviewBridge({
        onControl: (owner, action) => publish({ type: 'studio_control', owner, ...(action ? { action } : {}) }),
      }),
    };
  }

  /** Where a browser on this machine gets full access: the key is only needed off loopback. */
  function studioPageUrl(boundPort: number, key: string): string {
    const local = localServerUrl(bindHost, boundPort);
    return isLoopbackHost(new URL(local).hostname) ? local : withStudioKey(local, key);
  }

  function refreshSwiftAssetMaps(scan: ScannedSwiftUIProject, build: SwiftWasmBuildResult) {
    activeSwiftWasmPath = build.wasmPath;
    cModules.serve(build.cModules?.hostProgram ?? null);
    swiftImageMap.clear();
    const images = catalogImageFiles(scan.assetImagesets);
    for (const img of images) {
      swiftImageMap.set(img.name, img.path);
      swiftImageMap.set(img.name.toLowerCase(), img.path);
    }
    swiftImageScales = Object.fromEntries(images.map((img) => [img.name, img.scale]));
    swiftTemplateImages = scan.assetImagesets.filter((img) => isTemplateImageset(img.imagesetDir)).map((img) => img.name);
    swiftJsonMap.clear();
    for (const res of scan.jsonResources) {
      swiftJsonMap.set(res.name, res.path);
    }
    for (const [name, absPath] of Object.entries(build.resourceFiles)) {
      if (!swiftJsonMap.has(name)) {
        swiftJsonMap.set(name, absPath);
      }
    }
  }

  /** Fonts bundled with the running app; Gradle may generate them, so they are looked up on demand. */
  function projectFonts() {
    if (runContext?.kind === 'swiftui') return discoverProjectFonts(runContext.projectDir, 'ios');
    if (runContext?.kind === 'android') return discoverProjectFonts(runContext.projectDir, 'android');
    return [];
  }

  function createRnHmrWatcher(context: Extract<RunProjectContext, { kind: 'rn' }>): HmrWatcher {
    return new HmrWatcher({
      projectDir: context.projectDir,
      device: activeDevice,
      platform: activeDevice.os === 'android' ? 'android' : 'ios',
      watch: context.hmr,
    });
  }

  if (runContext?.kind === 'rn') {
    hmrWatcher = createRnHmrWatcher(runContext);
    await hmrWatcher.start();
  } else if (runContext?.kind === 'swiftui') {
    refreshSwiftAssetMaps(runContext.swiftScan, runContext.swiftBuild);
  } else if (runContext?.kind === 'android') {
    // Android scenes are laid out in this process.
    for (const font of projectFonts()) {
      const bytes = new Uint8Array(fs.readFileSync(font.filePath));
      for (const name of font.names) registerSkiaFont(name, bytes);
    }
  } else if (watchDir) {
    hmrWatcher = new HmrWatcher({ projectDir: watchDir });
    await hmrWatcher.start();
  }

  let prevBroadcastScene: any = loop.scene;
  let streamSeq = 0;
  let nextClientNum = 1;
  const roles = new SessionRoleManager();
  const sockets = new Map<string, ServerWebSocket<WsClientData>>();

  function sendSceneDiffToSocket(
    ws: ServerWebSocket<WsClientData>,
    packet: SceneDiffPacket
  ): void {
    if (ws.data.encoding === 'binary') {
      ws.sendBinary(encodeSceneDiffBinary(packet));
    } else {
      ws.send(JSON.stringify(packet));
    }
  }

  function broadcastSceneDiff(
    srv: { publish: (topic: string, data: string | Uint8Array) => number },
    packet: SceneDiffPacket
  ): void {
    let hasJson = false;
    let hasBinary = false;
    for (const sock of sockets.values()) {
      if (sock.data.encoding === 'binary') hasBinary = true;
      else hasJson = true;
      if (hasJson && hasBinary) break;
    }
    if (hasBinary) {
      srv.publish(SCENE_BINARY_TOPIC, encodeSceneDiffBinary(packet));
    }
    if (hasJson) {
      srv.publish(SCENE_TEXT_TOPIC, JSON.stringify(packet));
    }
  }

  function buildScenePayload(targetSession?: {
    target: TargetPlatform;
    appName: string;
    loop: FrameLoop;
    recorder: SceneRecorder;
  }) {
    const active = targetSession ?? { target: activeTarget, appName: app.appName, loop, recorder };
    const roleSnap = roles.getSnapshot();
    return {
      target: active.target,
      appName: active.appName,
      profile: active.loop.profile,
      frameNumber: active.loop.frameNumber,
      displayTimestampMs: active.loop.displayTimestampMs,
      sceneHash: active.loop.computeSceneHash(),
      scene: active.loop.scene,
      accessibilityTree: buildAccessibilityTree(active.loop.scene),
      streaming: {
        controllerId: roleSnap.controllerId,
        spectatorCount: roleSnap.spectators.length,
        recordingCommits: active.recorder.getStats().commitCount,
      },
    };
  }

  function makePacket(forceKeyframe = false): SceneDiffPacket {
    const packet = encodeSceneDiff(forceKeyframe ? null : prevBroadcastScene, loop.scene, {
      pathScheme: 'positional',
      seq: ++streamSeq,
      frameNumber: loop.frameNumber,
      displayTimestampMs: loop.displayTimestampMs,
      sceneHash: loop.computeSceneHash(),
      sentAtMs: Date.now(),
      forceKeyframe,
      accessibilityTree: buildAccessibilityTree(loop.scene),
      springStates: loop.springs,
    });
    prevBroadcastScene = loop.scene;
    return packet;
  }

  /**
   * Keyframe of what this server is running. A project without a scene of its own (SwiftUI renders in
   * the page, a failed build renders nothing) has none: the demo session must not stand in for it.
   */
  function currentKeyframe(demoKeyframe: () => SceneDiffPacket): SceneDiffPacket | null {
    const project = hmrWatcher?.getInitialKeyframePacket() ?? activeAdapter?.getInitialKeyframePacket?.() ?? null;
    return project ?? (runContext ? null : demoKeyframe());
  }

  /** The project's scene as the HTTP API reports it; without its fields when it has not drawn. */
  function projectScenePayload() {
    const packet = currentKeyframe(() => makePacket(true));
    return {
      frameNumber: packet?.frameNumber,
      sceneHash: packet?.sceneHash,
      scene: packet?.fullScene,
      accessibilityTree: packet?.accessibilityTree,
    };
  }

  async function switchTarget(nextTarget: TargetPlatform) {
    session = await createTargetSession(nextTarget, activeDevice);
    activeTarget = session.target;
    app = session.app;
    loop = session.loop;
    recorder = session.recorder;
    prevBroadcastScene = null;
  }

  async function switchDevice(nextDeviceId: DevicePresetId | string) {
    const nextDevice = resolveDevicePreset(nextDeviceId);
    // A project's app may refuse a device it can't run on, and then everything stays as it was.
    const adapterPacket = (await activeAdapter?.onDeviceChange?.(nextDevice)) ?? null;
    activeDevice = nextDevice;
    // A cached rn-external scene skips runReactNativeApp, so point the expo bridges at the device here.
    applyDeviceToExpoBridges(activeDevice);
    loop.setDeviceProfile(activeDevice.id);
    prevBroadcastScene = null;
    if (activeTarget === 'rn-external') {
      // The rn-external scene bakes in the device viewport and SafeAreaView insets, so rebuild it.
      await switchTarget(activeTarget);
    }
    if (runContext?.kind === 'rn' && hmrWatcher) {
      // The RN root's viewport and SafeAreaView insets are fixed per watcher, so remount for the new device.
      await remountRnProject(runContext, hmrWatcher);
    }
    if (adapterPacket) broadcastSceneDiff(server, adapterPacket);
  }

  /** Mounts the project from scratch. The running one stays when its replacement fails to start. */
  async function remountRnProject(context: Extract<RunProjectContext, { kind: 'rn' }>, previous: HmrWatcher) {
    const next = createRnHmrWatcher(context);
    try {
      await next.start();
    } catch (err) {
      await next.stop();
      throw err;
    }
    hmrWatcher = next;
    next.onMessage((msg) => {
      server.publish(SCENE_TOPIC, JSON.stringify(msg));
    });
    await previous.stop();
  }

  /** Has every page start the SwiftUI app again, from the wasm this server serves now. */
  function reloadSwiftApp(changedFile?: string) {
    swiftReloadVersion += 1;
    server.publish(
      SCENE_TOPIC,
      JSON.stringify({
        type: 'swiftwasm_reload',
        version: swiftReloadVersion,
        wasmUrl: `/assets/swiftwasm/app.wasm?v=${swiftReloadVersion}`,
        changedFile,
      })
    );
  }

  function stopForwardingAdapterMessages() {
    adapterUnsubscribe?.();
    adapterUnsubscribe = null;
  }

  function forwardAdapterMessages(adapter: LiveProjectAdapter) {
    stopForwardingAdapterMessages();
    adapterUnsubscribe = adapter.onMessage((msg) => {
      if (msg.type === 'scene_diff') {
        broadcastSceneDiff(server, msg);
      } else {
        server.publish(SCENE_TOPIC, JSON.stringify(msg));
      }
    });
  }

  function projectError(): HmrErrorMessage | null {
    return hmrWatcher?.getStats().lastError ?? activeAdapter?.getLastHmrError?.() ?? null;
  }

  /** An error the page shows in its banner, above the project's own when it has one. */
  function projectNotice(notice: string): HmrErrorMessage {
    const current = projectError();
    return {
      type: 'hmr_error',
      version: 0,
      changedFile: '',
      phase: 'evaluate',
      rebuildMs: 0,
      timestampMs: Date.now(),
      ...current,
      error: current ? `${notice}\n\n${current.error}` : notice,
    };
  }

  /** Starts the project's own app again and shows it. Throws the reason when that isn't possible. */
  async function restartProject(context: RunProjectContext): Promise<void> {
    const began = Date.now();
    if (context.kind === 'swiftui') {
      reloadSwiftApp();
      return;
    }
    if (context.kind === 'rn' && hmrWatcher) {
      await remountRnProject(context, hmrWatcher);
    } else if (context.kind === 'android' && activeAdapter) {
      // What the start reports is in the state sent below.
      stopForwardingAdapterMessages();
      await activeAdapter.start({
        projectDir: context.projectDir,
        device: activeDevice,
        hmr: context.hmr,
        openpeachPort: server.port ?? port,
      });
      forwardAdapterMessages(activeAdapter);
    } else {
      throw new Error(`Reset App can't restart a ${context.kind} app. Reload this page to start its web view again.`);
    }
    const packet = currentKeyframe(() => makePacket(true));
    if (packet) broadcastSceneDiff(server, packet);
    const error = projectError();
    if (error) {
      server.publish(SCENE_TOPIC, JSON.stringify(error));
    } else if (packet) {
      // Takes what a page still shows of an error or a refusal off its screen.
      const timestampMs = Date.now();
      const rebuildMs = timestampMs - began;
      const update: HmrUpdateMessage = {
        type: 'hmr_update', version: 0, changedFile: '', rebuildMs, bundleMs: rebuildMs, timestampMs, statePreserved: false, diff: packet,
      };
      server.publish(SCENE_TOPIC, JSON.stringify(update));
    }
  }

  /** The answer to a request that only OpenPeach's demo apps can fulfil. */
  function refuseForProject(error: string): Response {
    return Response.json({ error }, { status: 409 });
  }

  function qaReplayRefusal(context: RunProjectContext): string {
    return `Run QA Replay plays the steps of OpenPeach's demo app, so it can't replay "${path.basename(context.projectDir)}".`;
  }

  async function resetSession(targetOverride?: TargetPlatform) {
    await switchTarget(targetOverride ?? activeTarget);
  }

  async function goLiveAtTarget(target: { frameNumber?: number; timestampMs?: number }) {
    const freshApp = await createTargetApp(activeTarget, activeDevice);
    await installSkiaTextMeasurer();
    const resumer = new GoLiveResumer(recorder.toRecording());
    const live = resumer.goLiveAt({
      frameNumber: target.frameNumber,
      timestampMs: target.timestampMs,
      createSession: () => {
        const freshLoop = new FrameLoop({
          renderRoot: freshApp.render,
          profile: 'iphone-17-pro',
        });
        if (freshApp.precomputedLayout) {
          freshLoop.scene = structuredClone(freshApp.precomputedLayout);
        }
        return { app: freshApp, loop: freshLoop };
      },
    });
    app = live.app;
    loop = live.loop;
    prevBroadcastScene = null;
    return live;
  }

  const server = Bun.serve<WsClientData | CModuleSocketData>({
    // The development error page shows source and folders to whoever sent the bad request.
    development: false,
    hostname: bindHost,
    port,
    async fetch(req, srv) {
      const { pathname, searchParams } = parsePathnameAndSearch(req.url);
      const studioAccess: StudioAccess = studio
        ? resolveStudioAccess({
            headers: req.headers,
            peerAddress: srv.requestIP(req)?.address ?? null,
            key: studio.key,
            queryKey: pathname === '/ws' ? searchParams.get(STUDIO_KEY_PARAM) : null,
          })
        : 'play';

      // Tauri's web view calls these from its own origin, and the adapter checks Host, origin and token itself.
      if (!(runContext?.kind === 'tauri' && pathname.startsWith('/api/tauri/'))) {
        const webViewUrl = runContext?.kind === 'tauri' ? runContext.adapter.getRunConfig().tauriProxyUrl : null;
        const refusal = refuseForeignRequest(req, {
          port: srv.port ?? port,
          bindHost,
          publicUrl: studio?.tunnelManager.getStatus().publicUrl,
          webViewOrigin: pathname === '/ws' && typeof webViewUrl === 'string' ? new URL(webViewUrl).origin : null,
        });
        if (refusal) return refusal;
      }

      const cModuleResponse = await cModules.handle(req, srv);
      if (cModuleResponse) return cModuleResponse;

      if (pathname === '/ws') {
        const clientId = `client-${nextClientNum++}`;
        const encoding = parseWsSceneEncoding(searchParams);
        const upgraded = srv.upgrade(req, { data: { clientId, encoding, studioAccess } });
        if (upgraded) return undefined;
        return new Response('WebSocket upgrade failed', { status: 400 });
      }

      if (pathname === '/sdk/manifest.json' && req.method === 'GET') {
        return Response.json(splitSdkPack.manifest, {
          headers: {
            'Cache-Control': 'public, max-age=3600',
          },
        });
      }

      if (pathname === '/sdk/deferred-pack.bin' && req.method === 'GET') {
        return createDeferredPackResponse(splitSdkPack, req.headers.get('range'));
      }

      if (studio && pathname.startsWith('/api/studio/')) {
        // A build can take minutes, far longer than the server's idle limit for a quiet request.
        srv.timeout(req, 0);
        const boundPort = srv.port ?? port;
        const lanUrl = buildLanUrl(boundPort, bindHost);
        const studioResp = await handleStudioApiRequest(req, pathname, studio.session, {
          access: studioAccess,
          live: studio.live,
          previewBridge: studio.previewBridge,
          tunnelManager: studio.tunnelManager,
          port: boundPort,
          appName: studio.state().appName,
          device: activeDevice.id,
          url: studioPageUrl(boundPort, studio.key),
          cliCommand: studioCliCommand(import.meta.path),
          lanUrl,
          lanUrlWithKey: lanUrl ? withStudioKey(lanUrl, studio.key) : null,
        });
        if (studioResp) return studioResp;
      }

      if (pathname === '/api/run-config' && req.method === 'GET') {
        const currentLanUrl = buildLanUrl(srv.port ?? port, bindHost);
        const hidesProject = studioMode && studioAccess !== 'full';
        const studioExtras = studioMode
          ? {
              studioMode: true,
              access: studioAccess,
              quickMods: STUDIO_QUICK_MODS,
              ...(hidesProject ? {} : { lanUrl: currentLanUrl }),
            }
          : currentLanUrl
            ? { studioMode: false, lanUrl: currentLanUrl }
            : {};
        if (runContext?.kind === 'rn') {
          return Response.json({
            mode: 'run',
            projectType: 'rn',
            projectDir: runContext.projectDir,
            appName: runContext.rnProject.name,
            device: activeDevice.id,
            hmr: runContext.hmr,
            assetsPrefix: '/assets/project',
            ...studioExtras,
          });
        }
        if (runContext?.kind === 'swiftui') {
          return Response.json({
            mode: 'run',
            projectType: 'swiftui',
            ...(hidesProject ? {} : { projectDir: runContext.projectDir }),
            appName: runContext.swiftBuild.appStructName || path.basename(runContext.projectDir),
            device: activeDevice.id,
            hmr: runContext.hmr,
            wasmUrl: '/assets/swiftwasm/app.wasm',
            jsonResources: Array.from(swiftJsonMap.keys()),
            imageAssets: Object.keys(swiftImageScales),
            ...studioExtras,
          });
        }
        if (activeAdapter && isLiveAdapterKind(runContext?.kind)) {
          return Response.json({
            mode: 'run',
            projectType: runContext.kind,
            projectDir: runContext.projectDir,
            appName: runContext.appName,
            device: activeDevice.id,
            hmr: runContext.hmr,
            ...activeAdapter.getRunConfig(),
            ...studioExtras,
          });
        }
        return Response.json({
          mode: 'serve',
          target: activeTarget,
          device: activeDevice.id,
          ...studioExtras,
        });
      }

      if (pathname === '/api/scene' && req.method === 'GET') {
        const rawTarget = searchParams.get('target');
        if (!rawTarget && hmrWatcher) {
          const pkt = hmrWatcher.getInitialKeyframePacket();
          const roleSnap = roles.getSnapshot();
          return Response.json({
            target: runContext?.kind === 'rn' ? 'rn-project' : activeTarget,
            appName: runContext?.kind === 'rn' ? runContext.rnProject.name : app.appName,
            profile: activeDevice,
            frameNumber: pkt.frameNumber,
            displayTimestampMs: pkt.displayTimestampMs,
            sceneHash: pkt.sceneHash,
            scene: pkt.fullScene,
            accessibilityTree: pkt.accessibilityTree,
            streaming: {
              controllerId: roleSnap.controllerId,
              spectatorCount: roleSnap.spectators.length,
              recordingCommits: recorder.getStats().commitCount,
            },
          });
        }
        if (!rawTarget && activeAdapter?.getInitialKeyframePacket) {
          const pkt = activeAdapter.getInitialKeyframePacket();
          if (pkt) {
            const roleSnap = roles.getSnapshot();
            return Response.json({
              target: `${runContext?.kind ?? 'tauri'}-project`,
              appName:
                isLiveAdapterRunContext(runContext)
                  ? runContext.appName
                  : app.appName,
              profile: activeDevice,
              frameNumber: pkt.frameNumber,
              displayTimestampMs: pkt.displayTimestampMs,
              sceneHash: pkt.sceneHash,
              scene: pkt.fullScene,
              accessibilityTree: pkt.accessibilityTree,
              streaming: {
                controllerId: roleSnap.controllerId,
                spectatorCount: roleSnap.spectators.length,
                recordingCommits: recorder.getStats().commitCount,
              },
            });
          }
        }
        if (!rawTarget && runContext) {
          return Response.json({ error: `"${runContext.projectDir}" has not rendered a scene` }, { status: 404 });
        }
        if (!rawTarget || rawTarget === activeTarget) {
          return Response.json(buildScenePayload());
        }
        if (!isTargetPlatform(rawTarget)) {
          return Response.json(
            { error: `Invalid target "${rawTarget}". Expected one of: ${VALID_TARGETS.join(', ')}` },
            { status: 400 }
          );
        }
        try {
          const previewSession = await createTargetSession(rawTarget);
          return Response.json(buildScenePayload(previewSession));
        } catch (err) {
          return Response.json(
            { error: err instanceof Error ? err.message : String(err), target: rawTarget },
            { status: 500 }
          );
        }
      }

      if (pathname === '/api/target' && req.method === 'POST') {
        if (runContext) return refuseForProject("This server runs a project, so it can't switch to one of OpenPeach's demo apps.");
        let body: { target?: string };
        try {
          body = (await req.json()) as { target?: string };
        } catch {
          return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
        }
        if (!isTargetPlatform(body.target)) {
          return Response.json(
            { error: `Invalid target "${String(body.target)}". Expected one of: ${VALID_TARGETS.join(', ')}` },
            { status: 400 }
          );
        }
        try {
          await switchTarget(body.target);
          srv.publish(
            SCENE_TOPIC,
            JSON.stringify({
              type: 'target_changed',
              target: activeTarget,
              appName: app.appName,
            })
          );
          const packet = makePacket(true);
          broadcastSceneDiff(srv, packet);
          return Response.json(buildScenePayload());
        } catch (err) {
          return Response.json(
            { error: err instanceof Error ? err.message : String(err), target: body.target },
            { status: 500 }
          );
        }
      }

      if (pathname === '/api/device' && req.method === 'POST') {
        if (studio && studioAccess !== 'full') {
          return Response.json({ ok: false, code: 'forbidden', error: 'This address can only play the app.' }, { status: 403 });
        }
        let body: { device?: string };
        try {
          body = (await req.json()) as { device?: string };
        } catch {
          return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
        }
        try {
          await switchDevice(body.device ?? '');
          const packet = currentKeyframe(() => makePacket(true));
          if (packet) broadcastSceneDiff(srv, packet);
          return Response.json({
            device: activeDevice,
            ...(runContext ? projectScenePayload() : buildScenePayload()),
          });
        } catch (err) {
          return Response.json(
            { error: err instanceof Error ? err.message : String(err) },
            { status: 400 }
          );
        }
      }

      if (pathname === '/api/input' && req.method === 'POST') {
        const body = (await req.json()) as InputEvent;
        if (activeAdapter?.handleInput) {
          const packet = await activeAdapter.handleInput(body);
          if (packet) {
            broadcastSceneDiff(srv, packet);
            const roleSnap = roles.getSnapshot();
            return Response.json({
              target: `${runContext?.kind ?? 'tauri'}-project`,
              appName:
                isLiveAdapterRunContext(runContext)
                  ? runContext.appName
                  : app.appName,
              profile: activeDevice,
              frameNumber: packet.frameNumber,
              displayTimestampMs: packet.displayTimestampMs,
              sceneHash: packet.sceneHash,
              scene: packet.fullScene,
              accessibilityTree: packet.accessibilityTree,
              streaming: {
                controllerId: roleSnap.controllerId,
                spectatorCount: roleSnap.spectators.length,
                recordingCommits: recorder.getStats().commitCount,
              },
            });
          }
          return Response.json({ ok: true });
        }
        loop.enqueueInput(body);
        loop.step();
        const packet = makePacket(false);
        broadcastSceneDiff(srv, packet);
        return Response.json(buildScenePayload());
      }

      if (pathname === '/api/qa/run' && req.method === 'POST') {
        if (runContext) return refuseForProject(qaReplayRefusal(runContext));
        await resetSession('demo');
        const qa = new QARunner(loop);
        const trace = runDefaultQAFlow(qa);
        srv.publish(
          SCENE_TOPIC,
          JSON.stringify({ type: 'target_changed', target: activeTarget, appName: app.appName })
        );
        const packet = makePacket(true);
        broadcastSceneDiff(srv, packet);
        return Response.json({
          passed: true,
          trace,
          ...buildScenePayload(),
        });
      }

      if (pathname === '/api/reset' && req.method === 'POST') {
        if (runContext) {
          try {
            await restartProject(runContext);
          } catch (err) {
            return refuseForProject(err instanceof Error ? err.message : String(err));
          }
          return Response.json(projectScenePayload());
        }
        await resetSession();
        const packet = makePacket(true);
        broadcastSceneDiff(srv, packet);
        return Response.json(buildScenePayload());
      }

      if (runContext && (pathname === '/api/recording' || pathname === '/api/recording/scrub')) {
        return refuseForProject("OpenPeach has no recording of this app. It records its own demo apps only.");
      }

      if (pathname === '/api/recording' && req.method === 'GET') {
        const resumer = new GoLiveResumer(recorder.toRecording());
        return Response.json({
          target: activeTarget,
          stats: recorder.getStats(),
          timeline: resumer.getTimeline(),
          jsonl: recorder.toJSONL(),
        });
      }

      if (pathname === '/api/recording/scrub' && req.method === 'GET') {
        const resumer = new GoLiveResumer(recorder.toRecording());
        const frameParam = searchParams.get('frame');
        const tsParam = searchParams.get('ts');
        const result =
          frameParam !== null
            ? resumer.scrubToFrame(Number(frameParam))
            : resumer.scrubToTimestamp(Number(tsParam ?? 0));
        return Response.json({
          ...result,
          accessibilityTree: result.scene ? buildAccessibilityTree(result.scene) : null,
        });
      }

      if (pathname === '/api/go-live' && req.method === 'POST') {
        if (runContext) return Response.json(projectScenePayload());
        const body = (await req.json()) as { frameNumber?: number; timestampMs?: number };
        await goLiveAtTarget(body);
        const packet = makePacket(true);
        broadcastSceneDiff(srv, packet);
        return Response.json(buildScenePayload());
      }

      if (pathname === '/' && req.method === 'GET') {
        const requestedTarget = searchParams.get('target');
        if (isTargetPlatform(requestedTarget) && requestedTarget !== activeTarget) {
          await switchTarget(requestedTarget);
        }
      }

      if (pathname.startsWith('/api/map-tiles/')) {
        const tileResp = await handleMapTileProxyRequest(req, {
          cacheDir: path.join(REPO_ROOT, '.cache', 'map-tiles'),
        });
        if (tileResp) return tileResp;
      }

      if (pathname === '/canvaskit/canvaskit.js') {
        const { jsPath: ckJsPath } = resolveCanvasKitPaths();
        if (fs.existsSync(ckJsPath)) {
          const asset = getCachedWasmAsset(ckJsPath);
          const headers: Record<string, string> = {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            Vary: 'Accept-Encoding',
            ETag: asset.etag,
          };
          if ((req.headers.get('accept-encoding') ?? '').includes('gzip')) {
            if (!asset.gzipBytes) asset.gzipBytes = Bun.gzipSync(asset.rawBytes);
            return new Response(asset.gzipBytes, { headers: { ...headers, 'Content-Encoding': 'gzip' } });
          }
          return new Response(asset.rawBytes, { headers });
        }
        return new Response('CanvasKit JS not found', { status: 404 });
      }

      if (pathname === '/canvaskit/canvaskit.wasm') {
        const { wasmPath: ckWasmPath } = resolveCanvasKitPaths();
        if (fs.existsSync(ckWasmPath)) {
          const asset = getCachedWasmAsset(ckWasmPath);
          const headers: Record<string, string> = {
            'Content-Type': 'application/wasm',
            'Cache-Control': 'public, max-age=3600',
            Vary: 'Accept-Encoding',
            ETag: asset.etag,
          };
          if ((req.headers.get('accept-encoding') ?? '').includes('gzip')) {
            if (!asset.gzipBytes) asset.gzipBytes = Bun.gzipSync(asset.rawBytes);
            return new Response(asset.gzipBytes, { headers: { ...headers, 'Content-Encoding': 'gzip' } });
          }
          return new Response(asset.rawBytes, { headers });
        }
        return new Response('CanvasKit WASM not found', { status: 404 });
      }

      if (
        (pathname === '/assets/swiftwasm/app.wasm' ||
          (pathname === '/openpeach_landmarks.wasm' && runContext?.kind === 'swiftui')) &&
        (req.method === 'GET' || req.method === 'HEAD')
      ) {
        if (activeSwiftWasmPath && fs.existsSync(activeSwiftWasmPath)) {
          return serveWasmResponse(req, activeSwiftWasmPath);
        }
        return new Response('Compiled SwiftWasm binary not found', { status: 404 });
      }

      if (pathname === '/assets/project/manifest.json' && req.method === 'GET') {
        const manifest = buildProjectManifest(
          {
            imageScales: swiftImageScales,
            templateImages: swiftTemplateImages,
            launchArguments,
            hostsCModules: cModules.isHosting,
          },
          projectFonts
        );
        return Response.json(manifest, { headers: { 'Cache-Control': 'no-cache' } });
      }

      if (pathname.startsWith('/assets/project/fonts/') && req.method === 'GET') {
        const font = projectFonts().find((f) => encodeURIComponent(path.basename(f.filePath)) === path.basename(pathname));
        if (font) {
          return new Response(Bun.file(font.filePath), {
            headers: { 'Content-Type': getMimeTypeForAsset(font.filePath), 'Cache-Control': 'no-cache' },
          });
        }
      }

      if (pathname.startsWith('/assets/project/') && req.method === 'GET') {
        if (runContext?.kind === 'rn') {
          const served = serveProjectAsset(runContext.rnProject, pathname);
          if (served) {
            return new Response(served.bytes, {
              headers: {
                'Content-Type': served.mimeType,
                'Cache-Control': 'no-cache',
              },
            });
          }
          const rawRel = pathname.slice('/assets/project/'.length);
          let decodedRel = rawRel;
          try {
            decodedRel = decodeURIComponent(rawRel);
          } catch {
            return new Response('Invalid asset path', { status: 400 });
          }
          const absAsset = path.resolve(runContext.projectDir, decodedRel);
          const rootPrefix = runContext.projectDir.endsWith(path.sep)
            ? runContext.projectDir
            : `${runContext.projectDir}${path.sep}`;
          if (
            absAsset.startsWith(rootPrefix) &&
            fs.existsSync(absAsset) &&
            fs.statSync(absAsset).isFile() &&
            fs.realpathSync(absAsset).startsWith(
              fs.realpathSync(runContext.projectDir).replace(/[\\/]*$/, path.sep)
            )
          ) {
            return new Response(Bun.file(absAsset), {
              headers: {
                'Content-Type': getMimeTypeForAsset(absAsset),
                'Cache-Control': 'no-cache',
              },
            });
          }
          return new Response(`Project asset not found: ${pathname}`, { status: 404 });
        }

        if (runContext?.kind === 'swiftui') {
          if (pathname.startsWith('/assets/project/images/')) {
            // Namespaced catalog names hold slashes, which arrive percent-encoded.
            let rawFile: string;
            try {
              rawFile = decodeURIComponent(pathname.slice('/assets/project/images/'.length));
            } catch {
              return new Response('Invalid asset path', { status: 400 });
            }
            const baseName = rawFile.replace(/\.(jpg|jpeg|png|webp|svg)$/i, '');
            const found = swiftImageMap.get(baseName) ?? swiftImageMap.get(baseName.toLowerCase());
            if (found && fs.existsSync(found)) {
              const { body, contentType } = await readCatalogImage(found);
              return new Response(body, { headers: { 'Content-Type': contentType, 'Cache-Control': 'no-cache' } });
            }
          } else if (pathname.startsWith('/assets/project/resources/')) {
            const rawFile = path.basename(pathname);
            const found = swiftJsonMap.get(rawFile);
            if (found && fs.existsSync(found)) {
              return new Response(Bun.file(found), {
                headers: {
                  'Content-Type': 'application/json; charset=utf-8',
                  'Cache-Control': 'no-cache',
                },
              });
            }
          }
          return new Response(`SwiftUI project asset not found: ${pathname}`, { status: 404 });
        }
      }

      if (pathname === '/assets/landmarks/landmarkData.json' && req.method === 'GET') {
        const dynamicJsonPath = swiftJsonMap.get('landmarkData.json');
        const dataPath =
          dynamicJsonPath && fs.existsSync(dynamicJsonPath)
            ? dynamicJsonPath
            : path.join(
                REPO_ROOT,
                'external-apps/SwiftUI-Landmarks/Landmarks/Resources/landmarkData.json'
              );
        if (fs.existsSync(dataPath)) {
          return new Response(Bun.file(dataPath), {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'public, max-age=3600',
            },
          });
        }
        return new Response('landmarkData.json not found', { status: 404 });
      }

      if (pathname.startsWith('/assets/landmarks/images/') && req.method === 'GET') {
        const rawFile = path.basename(pathname);
        const baseName = rawFile.replace(/\.(jpg|jpeg|png)$/i, '');
        const dynamicImage = swiftImageMap.get(baseName) ?? swiftImageMap.get(baseName.toLowerCase());
        if (dynamicImage && fs.existsSync(dynamicImage)) {
          return new Response(Bun.file(dynamicImage), {
            headers: {
              'Content-Type': getMimeTypeForAsset(dynamicImage),
              'Cache-Control': 'no-cache',
            },
          });
        }
        const imagesetDir = path.join(
          REPO_ROOT,
          'external-apps/SwiftUI-Landmarks/Landmarks/Assets.xcassets',
          `${baseName}.imageset`
        );
        const candidates = [
          path.join(imagesetDir, `${baseName}@2x.jpg`),
          path.join(imagesetDir, `${baseName}.jpg`),
          path.join(imagesetDir, `${baseName}@2x.png`),
          path.join(imagesetDir, `${baseName}.png`),
        ];
        const found = candidates.find((p) => fs.existsSync(p));
        if (found) {
          const mime = found.endsWith('.png') ? 'image/png' : 'image/jpeg';
          return new Response(Bun.file(found), {
            headers: {
              'Content-Type': mime,
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        return new Response(`Landmark image ${rawFile} not found`, { status: 404 });
      }

      if (pathname.startsWith('/assets/stickersmash/') && req.method === 'GET') {
        const rawFile = path.basename(pathname);
        const assetPath = path.join(
          REPO_ROOT,
          'external-apps/expo-examples/stickersmash/assets/images',
          rawFile
        );
        if (fs.existsSync(assetPath)) {
          const mime = rawFile.endsWith('.jpg') || rawFile.endsWith('.jpeg') ? 'image/jpeg' : 'image/png';
          return new Response(Bun.file(assetPath), {
            headers: {
              'Content-Type': mime,
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        return new Response(`StickerSmash asset ${rawFile} not found`, { status: 404 });
      }

      if (pathname.startsWith('/fonts/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const requestedFile = path.basename(pathname);
        let fontPath: string | null = null;
        if (requestedFile === 'SFNS.ttf') {
          fontPath = resolveDefaultFontPath('sans');
        } else if (requestedFile === 'SFNSMono.ttf') {
          fontPath = resolveDefaultFontPath('mono');
        } else if (requestedFile === 'SFNSRounded.ttf') {
          fontPath = resolveDefaultFontPath('rounded');
        } else if (requestedFile.endsWith('.ttf') || requestedFile.endsWith('.otf')) {
          const bundledFontsDir = resolveBundledFontsDir();
          const candidate = resolveConfinedStaticFile(bundledFontsDir, requestedFile);
          if (candidate && fs.existsSync(candidate)) {
            fontPath = candidate;
          }
        }
        if (fontPath && fs.existsSync(fontPath)) {
          const contentType = fontPath.endsWith('.otf') ? 'font/otf' : 'font/ttf';
          return new Response(req.method === 'HEAD' ? null : Bun.file(fontPath), {
            headers: {
              'Content-Type': contentType,
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        return new Response(`Font ${requestedFile} not found`, { status: 404 });
      }

      const brandAsset = BRAND_ASSET_ROUTE.exec(pathname);
      if (brandAsset && (req.method === 'GET' || req.method === 'HEAD')) {
        const absBrandPath = path.resolve(BRAND_ASSET_DIR, brandAsset[1]);
        if (absBrandPath.startsWith(BRAND_ASSET_DIR + path.sep) && fs.existsSync(absBrandPath)) {
          return new Response(req.method === 'HEAD' ? null : Bun.file(absBrandPath), {
            headers: { 'Content-Type': getMimeTypeForAsset(absBrandPath) },
          });
        }
        return new Response('Not Found', { status: 404 });
      }

      if (
        (pathname === '/manifest.webmanifest' || pathname === '/sw.js') &&
        (req.method === 'GET' || req.method === 'HEAD')
      ) {
        const pwaFile = pathname.slice(1);
        const absPwaPath = path.resolve(WEB_PUBLIC_DIR, pwaFile);
        if (absPwaPath.startsWith(WEB_PUBLIC_DIR + path.sep) && fs.existsSync(absPwaPath)) {
          const headers: Record<string, string> =
            pathname === '/manifest.webmanifest'
              ? { 'Content-Type': 'application/manifest+json' }
              : {
                  'Content-Type': 'application/javascript',
                  'Cache-Control': 'no-cache',
                };
          return new Response(req.method === 'HEAD' ? null : Bun.file(absPwaPath), { headers });
        }
        return new Response('Not Found', { status: 404 });
      }

      const targetFile = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const absPath = resolveConfinedStaticFile(WEB_PUBLIC_DIR, targetFile);
      if (absPath && fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
        const ext = path.extname(absPath);
        const mime =
          ext === '.html'
            ? 'text/html; charset=utf-8'
            : ext === '.js'
              ? 'application/javascript; charset=utf-8'
              : ext === '.webmanifest'
                ? 'application/manifest+json'
                : ext === '.wasm'
                  ? 'application/wasm'
                  : 'text/plain; charset=utf-8';
        if (ext === '.wasm') {
          const asset = getCachedWasmAsset(absPath);
          const baseHeaders: Record<string, string> = {
            'Content-Type': mime,
            ETag: asset.etag,
            Vary: 'Accept-Encoding',
            'Cache-Control': 'no-cache',
            'Access-Control-Expose-Headers': 'ETag',
            'X-OpenPeach-Wasm-Bytes': String(asset.rawBytes.byteLength),
          };
          if (req.method === 'HEAD') {
            return new Response(null, {
              status: 200,
              headers: baseHeaders,
            });
          }
          const ifNoneMatch = req.headers.get('if-none-match');
          if (ifNoneMatch && ifNoneMatch.trim() === asset.etag) {
            return new Response(null, {
              status: 304,
              headers: baseHeaders,
            });
          }
          if ((req.headers.get('accept-encoding') ?? '').includes('gzip')) {
            if (!asset.gzipBytes) {
              asset.gzipBytes = Bun.gzipSync(asset.rawBytes);
            }
            return new Response(asset.gzipBytes, {
              headers: {
                ...baseHeaders,
                'Content-Encoding': 'gzip',
              },
            });
          }
          return new Response(asset.rawBytes, {
            headers: baseHeaders,
          });
        }
        if (ext === '.html') {
          // og:url names the page as this request reached it, so shared links point back to this host.
          const pageUrl = new URL(pathname, new URL(req.url).origin).href;
          let html = (await Bun.file(absPath).text()).replace(
            '</head>',
            `  <meta property="og:url" content="${Bun.escapeHTML(pageUrl)}" />\n</head>`
          );
          // The first paint is already the studio, not the developer dashboard it replaces.
          if (studioMode) html = html.replace('<body>', '<body class="studio-mode-active studio-mode-open">');
          const cModuleToken = runContext?.kind === 'swiftui' ? cModules.pageToken(req, srv) : null;
          if (cModuleToken) {
            html = html.replace('</head>', `  <script>window.${C_MODULE_TOKEN_GLOBAL} = '${cModuleToken}';</script>\n</head>`);
          }
          const baseHeaders: Record<string, string> = {
            'Content-Type': mime,
            Vary: 'Accept-Encoding',
            ...(cModuleToken ? { 'Cache-Control': 'no-store' } : {}),
          };
          if ((req.headers.get('accept-encoding') ?? '').includes('gzip')) {
            return new Response(Bun.gzipSync(new TextEncoder().encode(html)), {
              headers: { ...baseHeaders, 'Content-Encoding': 'gzip' },
            });
          }
          return new Response(html, { headers: baseHeaders });
        }
        if (ext === '.js') {
          const asset = getCachedWasmAsset(absPath);
          const headers: Record<string, string> = {
            'Content-Type': mime,
            Vary: 'Accept-Encoding',
            ETag: asset.etag,
          };
          if ((req.headers.get('accept-encoding') ?? '').includes('gzip')) {
            if (!asset.gzipBytes) asset.gzipBytes = Bun.gzipSync(asset.rawBytes);
            return new Response(asset.gzipBytes, { headers: { ...headers, 'Content-Encoding': 'gzip' } });
          }
          return new Response(asset.rawBytes, { headers });
        }
        return new Response(Bun.file(absPath), {
          headers: { 'Content-Type': mime },
        });
      }

      if (activeAdapter) {
        const adapterResponse = await activeAdapter.handleHttp(req, pathname, searchParams);
        if (adapterResponse) {
          return adapterResponse;
        }
      }

      return new Response('Not Found', { status: 404 });
    },
    websocket: withCModuleSockets<WsClientData>({
      open(ws) {
        const { clientId, encoding } = ws.data;
        sockets.set(clientId, ws);
        ws.subscribe(SCENE_TOPIC);
        ws.subscribe(encoding === 'binary' ? SCENE_BINARY_TOPIC : SCENE_TEXT_TOPIC);
        if (studio && ws.data.studioAccess === 'full') {
          ws.subscribe(STUDIO_TOPIC);
          ws.send(JSON.stringify(studio.state()));
        } else if (studio) {
          // Lets a play-only page notice a build it missed, without telling it about the project.
          const { type, runId, build } = studio.state();
          ws.send(JSON.stringify({ type, runId, build: { status: 'ok', version: build.version } }));
        }

        const roleMsg = roles.connect(clientId);
        ws.send(JSON.stringify(roleMsg));
        const announcedTarget =
          runContext?.kind === 'rn'
            ? 'rn-project'
            : runContext?.kind === 'swiftui'
              ? 'landmarks-wasm'
              : runContext?.kind === 'android'
                ? 'android-project'
                : runContext?.kind === 'tauri'
                  ? 'tauri-project'
                  : runContext?.kind === 'capacitor'
                    ? 'capacitor-project'
                    : runContext?.kind === 'flutter'
                      ? 'flutter-project'
                      : activeTarget;
        const announcedAppName =
          runContext?.kind === 'rn'
            ? runContext.rnProject.name
            : runContext?.kind === 'swiftui'
              ? runContext.swiftBuild.appStructName || path.basename(runContext.projectDir)
              : isLiveAdapterKind(runContext?.kind)
                ? runContext.appName
                : app.appName;
        ws.send(
          JSON.stringify({
            type: 'target_changed',
            target: announcedTarget,
            appName: announcedAppName,
          })
        );

        // Send full keyframe to newly joined client
        const keyframe = currentKeyframe(() =>
          encodeSceneDiff(null, loop.scene, {
            pathScheme: 'positional',
            seq: streamSeq,
            frameNumber: loop.frameNumber,
            displayTimestampMs: loop.displayTimestampMs,
            sceneHash: loop.computeSceneHash(),
            sentAtMs: Date.now(),
            forceKeyframe: true,
            accessibilityTree: buildAccessibilityTree(loop.scene),
            springStates: loop.springs,
          })
        );
        if (keyframe) sendSceneDiffToSocket(ws, keyframe);
        const activeHmrError = projectError();
        if (activeHmrError) {
          ws.send(JSON.stringify(activeHmrError));
        }

        server.publish(
          SCENE_TOPIC,
          JSON.stringify({
            type: 'controller_update',
            controllerId: roleMsg.controllerId,
            spectatorCount: roleMsg.spectatorCount,
          })
        );
      },
      async message(ws, raw) {
        const { clientId } = ws.data;
        let msg: (ClientStreamMessage & { target?: string }) | StudioTabMessage;
        try {
          msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
        } catch {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON message' }));
          return;
        }

        if (msg.type === 'studio_tab') {
          if (studio && ws.data.studioAccess === 'full') {
            studio.previewBridge.updateTab(clientId, msg.visible === true, (payload) => {
              ws.send(JSON.stringify(payload));
            });
          }
          return;
        }

        if (msg.type === 'hello') {
          const wantsBinary = msg.encoding === 'binary' || msg.binary === true;
          const nextEncoding: WsSceneEncoding = wantsBinary ? 'binary' : 'json';
          if (ws.data.encoding !== nextEncoding) {
            ws.unsubscribe(ws.data.encoding === 'binary' ? SCENE_BINARY_TOPIC : SCENE_TEXT_TOPIC);
            ws.data.encoding = nextEncoding;
            ws.subscribe(nextEncoding === 'binary' ? SCENE_BINARY_TOPIC : SCENE_TEXT_TOPIC);
          }
          ws.send(JSON.stringify({ type: 'hello_ack', encoding: ws.data.encoding }));
          return;
        }

        if (msg.type === 'input') {
          if (!roles.canSendInput(clientId)) {
            ws.send(
              JSON.stringify({
                type: 'input_rejected',
                reason: 'Spectator cannot send input while another controller holds the lock',
                controllerId: roles.getSnapshot().controllerId,
              })
            );
            return;
          }
          const event: InputEvent = { ...msg.event, clientId };
          if (activeAdapter?.handleInput) {
            const packet = await activeAdapter.handleInput(event);
            if (packet) {
              broadcastSceneDiff(server, packet);
            }
            return;
          }
          loop.enqueueInput(event);
          loop.step();
          const packet = makePacket(false);
          broadcastSceneDiff(server, packet);
          return;
        }

        if (msg.type === 'claim_control') {
          const res = roles.claimControl(clientId, Boolean(msg.force));
          const snap = roles.getSnapshot();
          for (const [id, sock] of sockets.entries()) {
            sock.send(
              JSON.stringify({
                type: 'role_assigned',
                clientId: id,
                role: roles.getRole(id) ?? 'spectator',
                controllerId: res.controllerId,
                spectatorCount: snap.spectators.length,
              })
            );
          }
          return;
        }

        if (msg.type === 'release_control') {
          roles.releaseControl(clientId);
          const snap = roles.getSnapshot();
          ws.send(
            JSON.stringify({
              type: 'role_assigned',
              clientId,
              role: 'spectator',
              controllerId: snap.controllerId,
              spectatorCount: snap.spectators.length,
            })
          );
          server.publish(
            SCENE_TOPIC,
            JSON.stringify({
              type: 'controller_update',
              controllerId: snap.controllerId,
              spectatorCount: snap.spectators.length,
            })
          );
          return;
        }

        if (msg.type === 'request_keyframe') {
          const keyframe = currentKeyframe(() => makePacket(true));
          if (keyframe) sendSceneDiffToSocket(ws, keyframe);
          return;
        }

        if (msg.type === 'qa_run') {
          if (runContext) {
            ws.send(JSON.stringify(projectNotice(qaReplayRefusal(runContext))));
            return;
          }
          await resetSession('demo');
          const qa = new QARunner(loop);
          runDefaultQAFlow(qa);
          server.publish(
            SCENE_TOPIC,
            JSON.stringify({ type: 'target_changed', target: activeTarget, appName: app.appName })
          );
          broadcastSceneDiff(server, makePacket(true));
          return;
        }

        if (msg.type === 'reset') {
          if (runContext) {
            try {
              await restartProject(runContext);
            } catch (err) {
              ws.send(JSON.stringify(projectNotice(err instanceof Error ? err.message : String(err))));
            }
            return;
          }
          await resetSession();
          broadcastSceneDiff(server, makePacket(true));
          return;
        }

        if (msg.type === 'go_live') {
          if (runContext) {
            const keyframe = currentKeyframe(() => makePacket(true));
            if (keyframe) sendSceneDiffToSocket(ws, keyframe);
            return;
          }
          await goLiveAtTarget({ frameNumber: msg.frameNumber, timestampMs: msg.timestampMs });
          broadcastSceneDiff(server, makePacket(true));
        }
      },
      close(ws) {
        const { clientId } = ws.data;
        sockets.delete(clientId);
        ws.unsubscribe(SCENE_TOPIC);
        ws.unsubscribe(SCENE_TEXT_TOPIC);
        ws.unsubscribe(SCENE_BINARY_TOPIC);
        ws.unsubscribe(STUDIO_TOPIC);
        studio?.previewBridge.removeTab(clientId);
        const res = roles.disconnect(clientId);

        if (res.promotedClientId) {
          const promotedSock = sockets.get(res.promotedClientId);
          if (promotedSock) {
            promotedSock.send(
              JSON.stringify({
                type: 'role_assigned',
                clientId: res.promotedClientId,
                role: 'controller',
                controllerId: res.controllerId,
                spectatorCount: res.spectatorCount,
              })
            );
          }
        }

        server.publish(
          SCENE_TOPIC,
          JSON.stringify({
            type: 'controller_update',
            controllerId: res.controllerId,
            spectatorCount: res.spectatorCount,
          })
        );
      },
    }),
  });

  if (hmrWatcher) {
    hmrWatcher.onMessage((msg) => {
      server.publish(SCENE_TOPIC, JSON.stringify(msg));
    });
  }

  const shutdownServer = async () => {
    cModules.close();
    studio?.tunnelManager.stop();
    if (swiftDebounceTimer) {
      clearTimeout(swiftDebounceTimer);
      swiftDebounceTimer = null;
    }
    if (swiftWatcher) {
      try {
        swiftWatcher.close();
      } catch {
        // ignore
      }
      swiftWatcher = null;
    }
    if (hmrWatcher) {
      await hmrWatcher.stop();
    }
    stopForwardingAdapterMessages();
    if (activeAdapter) {
      await activeAdapter.stop();
    }
    server.stop(true);
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdownServer());
  process.once('SIGTERM', () => void shutdownServer());

  if (activeAdapter && isLiveAdapterKind(runContext?.kind)) {
    forwardAdapterMessages(activeAdapter);
    try {
      await activeAdapter.start({
        projectDir: runContext.projectDir,
        device: activeDevice,
        hmr: runContext.hmr,
        openpeachPort: server.port ?? port,
      });
      const startupWarning = activeAdapter.getStartupWarning?.();
      if (startupWarning) {
        console.error(`[openpeach] Warning: ${startupWarning}`);
      }
    } catch (err) {
      stopForwardingAdapterMessages();
      await activeAdapter.stop().catch(() => {});
      server.stop(true);
      console.error(
        `Error: Failed to start ${runContext.kind} project adapter for "${runContext.projectDir}": ${err instanceof Error ? err.message : String(err)}`
      );
      process.exit(1);
    }
  }

  if (runContext?.kind === 'swiftui' && runContext.hmr) {
    const swiftRebuilds = createRebuildScheduler({
      build: () => buildSwiftProject(runContext),
      onBuilt: (rebuilt, changedFile) => serveSwiftBuild(runContext, rebuilt, changedFile),
      onError: (err, changedFile) =>
        publishSwiftBuildError(SCENE_TOPIC, err instanceof Error ? err.message : String(err), changedFile),
    });
    const ignoredSwiftSegments = new Set(['.git', '.build', '.swiftpm', 'DerivedData', 'build']);
    const savedFiles = new Set<string>();
    const handleSwiftChange = (rel: string) => {
      const segments = rel.split('/');
      if (segments.some((s) => ignoredSwiftSegments.has(s))) return;
      const isAsset = segments.some((s) => s.endsWith('.xcassets'));
      if (!isAsset && !/\.(swift|json)$/i.test(rel)) return;
      savedFiles.add(rel);
      if (swiftDebounceTimer) clearTimeout(swiftDebounceTimer);
      swiftDebounceTimer = setTimeout(() => {
        swiftDebounceTimer = null;
        const files = [...savedFiles];
        savedFiles.clear();
        if (studio) {
          studio.session.invalidateFileListCache();
          void studio.live.externalChange(files, (file) => studio.session.isStudioWrite(file));
        } else {
          void swiftRebuilds.request(rel);
        }
      }, 250);
    };
    const handleSwiftWatchError = (err: unknown) => {
      const detail = err instanceof Error ? err.message : String(err);
      const hint =
        process.platform === 'linux' && detail.includes('ENOSPC')
          ? ' (increase fs.inotify.max_user_watches)'
          : '';
      console.warn(`[openpeach] SwiftUI file watcher error: ${detail}${hint}`);
    };
    if (process.platform === 'linux') {
      const dirWatchers = new Map<string, { watcher: fs.FSWatcher; ino: number }>();
      let closed = false;
      const isIgnoredDir = (dirAbs: string): boolean => {
        const relDir = path.relative(runContext.projectDir, dirAbs).split(path.sep).join('/');
        return Boolean(relDir && relDir.split('/').some((s) => ignoredSwiftSegments.has(s)));
      };
      const evictDirAndDescendants = (dirAbs: string): void => {
        if (!dirWatchers.has(dirAbs)) return;
        const prefix = dirAbs.endsWith(path.sep) ? dirAbs : dirAbs + path.sep;
        for (const [k, entry] of dirWatchers) {
          if (k === dirAbs || k.startsWith(prefix)) {
            dirWatchers.delete(k);
            try {
              entry.watcher.close();
            } catch {
              // ignore
            }
          }
        }
      };
      const attachDir = (dirAbs: string): boolean => {
        if (closed || isIgnoredDir(dirAbs)) return false;
        let st: fs.Stats;
        try {
          st = fs.lstatSync(dirAbs);
        } catch {
          return false;
        }
        if (!st.isDirectory() || st.isSymbolicLink()) return false;
        const existing = dirWatchers.get(dirAbs);
        if (existing) {
          if (existing.ino === st.ino) return false;
          evictDirAndDescendants(dirAbs);
        }
        try {
          const w = fs.watch(dirAbs, { recursive: false }, (_evt, rawFilename) => {
            if (closed || !rawFilename) return;
            const full = path.join(dirAbs, String(rawFilename));
            const rel = path.relative(runContext.projectDir, full).split(path.sep).join('/');
            if (rel && rel.split('/').some((s) => ignoredSwiftSegments.has(s))) return;
            try {
              const childStat = fs.lstatSync(full);
              if (childStat.isDirectory() && !childStat.isSymbolicLink()) {
                attachTree(full, true);
                return;
              }
            } catch {
              evictDirAndDescendants(full);
            }
            handleSwiftChange(rel);
          });
          w.on('error', (err) => {
            evictDirAndDescendants(dirAbs);
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code === 'ENOENT' || code === 'ENOTDIR') return;
            handleSwiftWatchError(err);
          });
          dirWatchers.set(dirAbs, { watcher: w, ino: st.ino });
          return true;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code !== 'ENOENT' && code !== 'ENOTDIR') {
            handleSwiftWatchError(err);
          }
          return false;
        }
      };
      const attachTree = (rootDir: string, emitExistingFiles: boolean): void => {
        if (!attachDir(rootDir)) return;
        try {
          for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
            if (ignoredSwiftSegments.has(entry.name)) continue;
            const child = path.join(rootDir, entry.name);
            if (entry.isDirectory() && !entry.isSymbolicLink()) {
              attachTree(child, emitExistingFiles);
            } else if (emitExistingFiles && entry.isFile()) {
              const rel = path.relative(runContext.projectDir, child).split(path.sep).join('/');
              handleSwiftChange(rel);
            }
          }
        } catch {
          // ignore unreadable dir
        }
      };
      attachTree(runContext.projectDir, false);
      swiftWatcher = {
        close() {
          closed = true;
          for (const { watcher } of dirWatchers.values()) {
            try {
              watcher.close();
            } catch {
              // ignore
            }
          }
          dirWatchers.clear();
        },
      };
    } else {
      const w = fs.watch(runContext.projectDir, { recursive: true }, (_evt, rawFilename) => {
        if (!rawFilename) return;
        const rel = String(rawFilename).split(path.sep).join('/');
        handleSwiftChange(rel);
      });
      w.on('error', handleSwiftWatchError);
      swiftWatcher = w;
    }
  }

  const activePort = server.port ?? port;
  const lanUrl = buildLanUrl(activePort, bindHost);

  if (runContext) {
    const appLabel =
      runContext.kind === 'rn'
        ? runContext.rnProject.name
        : runContext.kind === 'swiftui'
          ? runContext.swiftBuild.appStructName || path.basename(runContext.projectDir)
          : runContext.appName;
    if (studio) {
      const pageUrl = studioPageUrl(activePort, studio.key);
      const forgetStudio = writeStudioRecord({
        pid: process.pid,
        url: localServerUrl(bindHost, activePort),
        key: studio.key,
        projectDir: studio.session.projectDir,
      });
      process.once('exit', forgetStudio);
      console.log(
        `OpenPeach Studio listening on ${pageUrl} (host=${bindHost}, project=${runContext.kind}, app=${appLabel}, device=${activeDevice.id}, hmr=${runContext.hmr ? 'on' : 'off'}, dir=${runContext.projectDir})`
      );
      if (lanUrl) {
        const lanUrlWithKey = withStudioKey(lanUrl, studio.key);
        console.log(`  iPhone / LAN URL: ${lanUrlWithKey}`);
        console.log('  Anyone with this link can change the project; without its key they can only play.');
        const qr = renderTerminalQr(lanUrlWithKey);
        if (qr) {
          console.log(qr);
        }
      } else {
        console.log('  To open it on your phone, start Studio with --host 0.0.0.0');
      }
    } else {
      console.log(
        `OpenPeach Run listening on http://127.0.0.1:${activePort} (project=${runContext.kind}, app=${appLabel}, device=${activeDevice.id}, hmr=${runContext.hmr ? 'on' : 'off'}, dir=${runContext.projectDir})`
      );
      if (lanUrl) {
        console.log(`  LAN URL: ${lanUrl}`);
      }
    }
  } else {
    console.log(
      `OpenPeach Streaming Host listening on 127.0.0.1:${activePort} (target=${activeTarget}${watchDir ? `, watch=${path.resolve(watchDir)}` : ''})`
    );
    if (lanUrl) {
      console.log(`  LAN URL: ${lanUrl}`);
    }
  }
}
