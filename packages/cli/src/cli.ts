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

import fs from 'node:fs';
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
} from './studio-server.ts';

const REPO_ROOT = resolvePackageRoot();
const WEB_PUBLIC_DIR = resolveWebPublicDir();
// Favicons and the web app manifest are maintained once, in docs/ (the GitHub Pages site).
const BRAND_ASSET_DIR = path.join(REPO_ROOT, 'docs');
const BRAND_ASSET_ROUTE = /^\/(favicon\.ico|favicon\.svg|apple-touch-icon\.png|site\.webmanifest|icon-[a-z0-9-]+\.png)$/;
const SCENE_TOPIC = 'scene';
const SCENE_TEXT_TOPIC = 'scene-text';
const SCENE_BINARY_TOPIC = 'scene-binary';
const KOTLIN_SOURCE_PATH = path.join(REPO_ROOT, 'kotlin/OpenPeachCompose/src/OpenPeachCompose.kt');
const KOTLIN_LIVE_JAR = '/tmp/openpeach-compose-live.jar';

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
  openpeach open <file.ipa|dir.app> [--port 4173] [--device <preset>] [--headless] [--screenshot <file.png>] [--json] Open an unencrypted .ipa or .app bundle directly (live Simulator via ARM64 repack, or Browser Studio for RN/WebView)
  openpeach run <dir|file.ipa> [--port 4173] [--host 127.0.0.1] [--no-hmr] [--device iphone-17-pro|iphone-12-pro|ipad-pro-11|pixel-9|macos-desktop|windows-desktop] [--embedded off|auto|force] [-- <app args...>] Auto-detect Tauri, RN/Expo, SwiftUI, Android/Compose project, or .ipa archive and launch live simulator
  openpeach studio [dir] [--port 4173] [--host 0.0.0.0] [--device iphone-17-pro] [--embedded off|auto|force] [-- <app args...>] Launch "Develop iOS in iOS" Studio over LAN with live SwiftWasm rebuild, Quick-Mods, Undo, and AI chat-to-code
  openpeach build <dir> [--out <dir>] [--base-url <path>] [--preview-id <id>] [--device <preset>] [--embedded off|auto|force] Build self-contained static browser export (zero /ws server)
  openpeach share <dir> --serve [--port 4173] [--host 127.0.0.1] [--base-url <path>] [--coop-coep] [--update-manifest] Serve static preview under /previews/<id>/ and optionally update previews.json
  openpeach share <dir> --upload s3|r2 --bucket <name> [--endpoint <url>] [--prefix <path>] [--update-manifest] [--dry-run] Upload static preview via pure-Bun AWS SigV4
  openpeach serve [--port 4173] [--host 127.0.0.1] [--target demo|rn|swift|kotlin|landmarks|rn-external] [--device iphone-17-pro|iphone-12-pro|ipad-pro-11|pixel-9]
  openpeach build-swiftwasm [--project <dir>] [--out <file.wasm>] [--force] [--embedded off|auto|force] Compile arbitrary SwiftUI project to browser-ready .wasm (-Osize --strip-all)
  openpeach test [<file.ipa>] [--device iphone-17-pro|iphone-12-pro|ipad-pro-11|pixel-9] [--out <dir>] [--screenshot <file.png>] [--mode auto|skia|webview|simulator|device|audit] [--json] Run deterministic headless QA replay or test an arbitrary .ipa archive
  openpeach daemon <start|stop|status|install|uninstall> [--port 4791] [--foreground]   Manage localhost Browser Studio multi-project bridge daemon
  openpeach init-ci [--provider xenoci|byo|github-macos] [--out <path>] [--publish-preview] [--release-ipa] Generate 2-tier GitHub Actions CI workflow (Zero-VM + Native iOS)
  openpeach verify [dir] --native [--backend auto|local|remote|xenoci] [--remote <url>] Run on-demand native simulator verification (Local Mac, XenoCI, or BYO Remote Mac)
  openpeach worker --token <secret> [--port 4789] [--host 127.0.0.1] [--allow-origin <origin>] Start BYO Remote Mac native verification worker daemon
  openpeach record [--out /tmp/s.oprec] [--device iphone-17-pro|iphone-12-pro|ipad-pro-11|pixel-9]    Record session into compact .oprec JSONL
  openpeach replay <file.oprec>                                                         Replay .oprec and verify Go-Live Resume
  openpeach inspect [<file.ipa>] [--target demo|rn|swift|kotlin|landmarks|rn-external] [--device iphone-17-pro|iphone-12-pro|ipad-pro-11|pixel-9] [--json]
  openpeach describe [--ipa <file.ipa>] [--target demo|rn|swift|kotlin] [--project <dir>] [--device <preset>] [--json] Print compact accessibility + layout tree
  openpeach do <tap|type|scroll> <target> [--value <text>] [--ipa <file.ipa>] [--target ...] [--project <dir>] [--device <preset>] [--json] Execute semantic action on live SceneTree
  openpeach screenshot [--ipa <file.ipa>] [--out <file.png>] [--target ...] [--project <dir>] [--device <preset>] [--base64] Render PNG frame via Skia/CanvasKit or WebView
  openpeach mcp [--target demo|rn|swift|kotlin] [--project <dir>] [--device <preset>]   Start MCP JSON-RPC 2.0 stdio server for AI agents
  openpeach doctor [--json]                                                             Check local environment readiness (Bun, CanvasKit, Skia, optional toolchains)
  openpeach compat <project-dir> [--json]                                               Scan a mobile project and estimate Zero-VM readiness
  openpeach --version                                                                   Print CLI version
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
  const attempts: Array<{ label: string; cmd: string[] }> = [
    {
      label: 'OpenPeachSDK',
      cmd: ['swift', 'run', '--package-path', path.join(REPO_ROOT, 'swift/OpenPeachSDK'), 'OpenPeachSDKDemo'],
    },
  ];

  const errors: string[] = [];
  for (const attempt of attempts) {
    const proc = Bun.spawnSync(attempt.cmd, {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = proc.stdout ? Buffer.from(proc.stdout).toString('utf8') : '';
    const stderr = proc.stderr ? Buffer.from(proc.stderr).toString('utf8') : '';

    if (proc.exitCode === 0 && stdout.trim().length > 0) {
      const parsed = extractSceneJson(stdout, `Swift (${attempt.label})`);
      return normalizeBridgeRootScene(parsed, '#E9EEF8', devicePreset);
    }
    errors.push(
      `${attempt.label} (exit ${proc.exitCode}): ${(stderr || stdout || 'no output').trim().slice(0, 300)}`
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
    const compileProc = Bun.spawnSync(
      ['kotlinc', KOTLIN_SOURCE_PATH, '-include-runtime', '-d', KOTLIN_LIVE_JAR],
      {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      }
    );
    if (compileProc.exitCode !== 0) {
      const stderr = compileProc.stderr ? Buffer.from(compileProc.stderr).toString('utf8') : '';
      throw new Error(`kotlinc failed (exit ${compileProc.exitCode}): ${stderr.trim().slice(0, 400)}`);
    }
  }

  const runProc = Bun.spawnSync(['java', '-jar', KOTLIN_LIVE_JAR], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stdout = runProc.stdout ? Buffer.from(runProc.stdout).toString('utf8') : '';
  const stderr = runProc.stderr ? Buffer.from(runProc.stderr).toString('utf8') : '';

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

if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
  console.log(`openpeach v${CLI_VERSION}`);
  process.exit(0);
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
  const { runScreenshotCommand } = await import('./commands/agent.ts');
  const exitCode = await runScreenshotCommand(args);
  process.exit(exitCode);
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
  const outPath = parseFlagValue(args, '--out') ?? '/tmp/session.oprec';
  const devicePreset = parseDeviceArg(args);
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
} else if (cmd === 'open') {
  const { findIpaArg, runIpaOpenCommand } = await import('./commands/ipa.ts');
  const ipaPath = findIpaArg(args) ?? args.find((a) => !a.startsWith('-'));
  if (!ipaPath) {
    console.error('Usage: openpeach open <file.ipa|dir.app> [--port 4173] [--device <preset>] [--headless] [--screenshot <file.png>] [--json]');
    process.exit(2);
  }
  const devicePreset = parseDeviceArg(args);
  const rawPort = parseFlagValue(args, '--port');
  const port = rawPort ? Number(rawPort) : 4173;
  const exitCode = await runIpaOpenCommand(ipaPath, args, devicePreset, Number.isFinite(port) ? port : 4173);
  process.exit(exitCode);
} else if (cmd === 'run') {
  const { ownArgs, launchArguments } = splitLaunchArguments(args);
  const { dirArg, port, host, hmr, devicePreset, deviceExplicit, embeddedMode } = parseRunArgs(ownArgs);
  if (dirArg.toLowerCase().endsWith('.ipa') || dirArg.toLowerCase().endsWith('.app')) {
    refuseLaunchArguments(launchArguments);
    const { runIpaLiveServer } = await import('./commands/ipa.ts');
    await runIpaLiveServer(dirArg, { port, devicePreset });
  } else {
    await runProject(dirArg, { port, host, hmr, devicePreset, deviceExplicit, embeddedMode, launchArguments });
  }
} else if (cmd === 'studio') {
  const { ownArgs, launchArguments } = splitLaunchArguments(args);
  const { dirArg, port, host, hmr, devicePreset, deviceExplicit, embeddedMode } = parseStudioArgs(ownArgs);
  await runProject(dirArg, {
    port,
    host,
    hmr,
    devicePreset,
    deviceExplicit,
    embeddedMode,
    studioMode: true,
    launchArguments,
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
  const rawPort = parseFlagValue(args, '--port');
  const port = rawPort ? Number(rawPort) : 4173;
  const host = parseFlagValue(args, '--host') ?? '127.0.0.1';
  const target = parseTargetArg(args);
  const devicePreset = parseDeviceArg(args);
  const watchDir = parseFlagValue(args, '--watch');
  await runServe(Number.isFinite(port) ? port : 4173, target, devicePreset, watchDir, undefined, { host });
} else if (cmd === 'build-swiftwasm') {
  const { embeddedMode, remainingArgs } = parseEmbeddedModeArg(args);
  const projectDir =
    parseFlagValue(remainingArgs, '--project') ??
    parseFlagValue(remainingArgs, '--package') ??
    path.join(REPO_ROOT, 'external-apps/SwiftUI-Landmarks');
  const outWasm =
    parseFlagValue(remainingArgs, '--out') ?? path.join(WEB_PUBLIC_DIR, 'openpeach_landmarks.wasm');
  const forceRebuild = remainingArgs.includes('--force');
  await runBuildSwiftWasm(projectDir, outWasm, forceRebuild, embeddedMode);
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
} {
  const { embeddedMode, remainingArgs } = parseEmbeddedModeArg(cliArgs);
  let dirArg: string | undefined;
  const valueFlags = new Set(['--port', '--host', '--device']);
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
  return { dirArg, port: parsedPort, host, hmr, devicePreset, deviceExplicit, embeddedMode };
}

const STUDIO_USAGE =
  'Usage: openpeach studio [dir] [--port 4173] [--host 0.0.0.0] [--device iphone-17-pro] [--embedded off|auto|force] [--no-hmr] [-- <app args...>]';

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
} {
  const { embeddedMode, remainingArgs } = parseEmbeddedModeArg(cliArgs);
  let dirArg: string | undefined;
  const valueFlags = new Set(['--port', '--host', '--device']);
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
    const defaultPowderline = path.join(REPO_ROOT, 'examples/powderline-game');
    dirArg = fs.existsSync(defaultPowderline) ? defaultPowderline : process.cwd();
  }

  const rawPort = parseFlagValue(remainingArgs, '--port');
  const parsedPort = rawPort !== undefined ? Number(rawPort) : 4173;
  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
    console.error(`Error: Invalid --port "${rawPort}". Expected an integer between 0 and 65535.\n${STUDIO_USAGE}`);
    process.exit(1);
  }

  const host = parseFlagValue(remainingArgs, '--host') ?? '0.0.0.0';
  const hmr = !remainingArgs.includes('--no-hmr');
  const deviceExplicit = remainingArgs.some((arg) => arg === '--device' || arg.startsWith('--device='));
  const devicePreset = parseDeviceArg(remainingArgs);
  return { dirArg, port: parsedPort, host, hmr, devicePreset, deviceExplicit, embeddedMode };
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
  }
) {
  const serveOpts = {
    host: options.host,
    studioMode: options.studioMode,
    launchArguments: options.launchArguments,
  };
  const resolvedDir = path.resolve(dirArg);
  if (!fs.existsSync(resolvedDir)) {
    console.error(`Error: Project directory does not exist: ${resolvedDir}\n${RUN_USAGE}`);
    process.exit(1);
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedDir);
  } catch (err) {
    console.error(
      `Error: Unable to inspect project directory "${resolvedDir}": ${err instanceof Error ? err.message : String(err)}\n${RUN_USAGE}`
    );
    process.exit(1);
  }
  if (!stat.isDirectory()) {
    console.error(`Error: Path is not a directory: ${resolvedDir}\n${RUN_USAGE}`);
    process.exit(1);
  }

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
      includeDataUris: true,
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
  let swiftScan: ScannedSwiftUIProject | null = null;
  let swiftErr: unknown = null;
  try {
    swiftScan = scanSwiftUIProject(resolvedDir);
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

    await runServe(
      options.port,
      'demo',
      options.devicePreset,
      undefined,
      {
        kind: 'swiftui',
        projectDir: resolvedDir,
        swiftScan,
        swiftBuild,
        hmr: options.hmr,
        embeddedMode: options.embeddedMode,
      },
      serveOpts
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
  embeddedMode?: EmbeddedSwiftMode
) {
  try {
    const result = await buildSwiftWasmProjectAsync(projectDir, {
      workspaceRoot: REPO_ROOT,
      outWasmPath,
      forceRebuild,
      embeddedMode,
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
  const studioSession = studioMode && runContext ? new StudioSession(runContext.projectDir) : null;
  const studioPreviewBridge = studioSession ? new StudioPreviewBridge() : null;
  const studioTunnelManager = studioSession ? new StudioTunnelManager() : null;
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
  let swiftWatcher: fs.FSWatcher | null = null;
  let swiftDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let swiftReloadVersion = 0;
  let studioMutationActive = false;
  let studioMutationDepth = 0;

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
    hostname: bindHost,
    port,
    async fetch(req, srv) {
      const { pathname, searchParams } = parsePathnameAndSearch(req.url);

      // Tauri's web view calls these from its own origin, and the adapter checks Host, origin and token itself.
      if (!(runContext?.kind === 'tauri' && pathname.startsWith('/api/tauri/'))) {
        const webViewUrl = runContext?.kind === 'tauri' ? runContext.adapter.getRunConfig().tauriProxyUrl : null;
        const refusal = refuseForeignRequest(req, {
          port: srv.port ?? port,
          bindHost,
          publicUrl: studioTunnelManager?.getStatus().publicUrl,
          webViewOrigin: pathname === '/ws' && typeof webViewUrl === 'string' ? new URL(webViewUrl).origin : null,
        });
        if (refusal) return refusal;
      }

      const cModuleResponse = await cModules.handle(req, srv);
      if (cModuleResponse) return cModuleResponse;

      if (pathname === '/ws') {
        const clientId = `client-${nextClientNum++}`;
        const encoding = parseWsSceneEncoding(searchParams);
        const upgraded = srv.upgrade(req, { data: { clientId, encoding } });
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

      if (studioSession && pathname.startsWith('/api/studio/')) {
        const isFileMutatingStudioReq =
          req.method !== 'GET' &&
          req.method !== 'HEAD' &&
          req.method !== 'OPTIONS' &&
          pathname !== '/api/studio/preview/result' &&
          pathname !== '/api/studio/control' &&
          !pathname.startsWith('/api/studio/tunnel/');
        if (isFileMutatingStudioReq) {
          studioMutationDepth += 1;
          studioMutationActive = true;
          if (swiftDebounceTimer) {
            clearTimeout(swiftDebounceTimer);
            swiftDebounceTimer = null;
          }
        }
        try {
          const studioResp = await handleStudioApiRequest(req, pathname, studioSession, {
            lanUrl: buildLanUrl(srv.port ?? port, bindHost),
            getLanUrl: () => buildLanUrl(srv.port ?? port, bindHost),
            port: srv.port ?? port,
            getPort: () => srv.port ?? port,
            appName:
              runContext?.kind === 'swiftui'
                ? runContext.swiftBuild.appStructName || path.basename(runContext.projectDir)
                : runContext?.kind === 'rn'
                  ? runContext.rnProject.name
                  : isLiveAdapterRunContext(runContext)
                    ? runContext.appName
                    : path.basename(studioSession.projectDir),
            device: activeDevice.id,
            previewBridge: studioPreviewBridge ?? undefined,
            tunnelManager: studioTunnelManager ?? undefined,
            broadcastStudioEvent: (payload) => {
              srv.publish(SCENE_TOPIC, JSON.stringify(payload));
            },
            rebuild:
              runContext?.kind === 'swiftui'
                ? async () => {
                    const rebuilt = await buildSwiftWasmProjectAsync(runContext.projectDir, {
                      workspaceRoot: REPO_ROOT,
                      embeddedMode: runContext.embeddedMode,
                    });
                    refreshSwiftAssetMaps(rebuilt.scan, rebuilt);
                  }
                : undefined,
            onReloadBroadcast: reloadSwiftApp,
          });
          if (studioResp) return studioResp;
        } finally {
          if (isFileMutatingStudioReq) {
            if (swiftDebounceTimer) {
              clearTimeout(swiftDebounceTimer);
              swiftDebounceTimer = null;
            }
            studioMutationDepth = Math.max(0, studioMutationDepth - 1);
            studioMutationActive = studioMutationDepth > 0;
          }
        }
      }

      if (pathname === '/api/run-config' && req.method === 'GET') {
        const currentLanUrl = buildLanUrl(srv.port ?? port, bindHost);
        const studioExtras = studioMode
          ? { studioMode: true, lanUrl: currentLanUrl, quickMods: STUDIO_QUICK_MODS }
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
            projectDir: runContext.projectDir,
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
          return new Response(Bun.file(ckJsPath), {
            headers: {
              'Content-Type': 'application/javascript; charset=utf-8',
              'Cache-Control': 'public, max-age=3600',
            },
          });
        }
        return new Response('CanvasKit JS not found', { status: 404 });
      }

      if (pathname === '/canvaskit/canvaskit.wasm') {
        const { wasmPath: ckWasmPath } = resolveCanvasKitPaths();
        if (fs.existsSync(ckWasmPath)) {
          return new Response(Bun.file(ckWasmPath), {
            headers: {
              'Content-Type': 'application/wasm',
              'Cache-Control': 'public, max-age=3600',
            },
          });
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
              'Cache-Control': 'public, max-age=86400',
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
          const candidate = path.join(bundledFontsDir, requestedFile);
          if (candidate.startsWith(bundledFontsDir) && fs.existsSync(candidate)) {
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
      const absPath = path.join(WEB_PUBLIC_DIR, targetFile);
      if (absPath.startsWith(WEB_PUBLIC_DIR) && fs.existsSync(absPath)) {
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
          return new Response(html, {
            headers: { 'Content-Type': mime, ...(cModuleToken ? { 'Cache-Control': 'no-store' } : {}) },
          });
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
        let msg: ClientStreamMessage & { target?: string };
        try {
          msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
        } catch {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON message' }));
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
    if (studioTunnelManager) {
      studioTunnelManager.stop();
    }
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
      build: () =>
        buildSwiftWasmProjectAsync(runContext.projectDir, {
          workspaceRoot: REPO_ROOT,
          embeddedMode: runContext.embeddedMode,
        }),
      onBuilt(rebuilt, changedFile) {
        refreshSwiftAssetMaps(rebuilt.scan, rebuilt);
        reloadSwiftApp(changedFile);
      },
      onError(err, changedFile) {
        server.publish(
          SCENE_TOPIC,
          JSON.stringify({
            type: 'hmr_error',
            version: ++swiftReloadVersion,
            changedFile,
            phase: 'bundle',
            error: err instanceof Error ? err.message : String(err),
            rebuildMs: 0,
            timestampMs: Date.now(),
          })
        );
      },
    });
    const ignoredSwiftSegments = new Set(['.git', '.build', '.swiftpm', 'DerivedData', 'build']);
    swiftWatcher = fs.watch(runContext.projectDir, { recursive: true }, (_evt, rawFilename) => {
      if (studioMutationActive || studioSession?.isMutating) return;
      if (!rawFilename) return;
      const rel = String(rawFilename).split(path.sep).join('/');
      const segments = rel.split('/');
      if (segments.some((s) => ignoredSwiftSegments.has(s))) return;
      if (!/\.(swift|json)$/i.test(rel)) return;
      if (swiftDebounceTimer) clearTimeout(swiftDebounceTimer);
      swiftDebounceTimer = setTimeout(() => {
        swiftDebounceTimer = null;
        if (studioMutationActive || studioSession?.isMutating) return;
        void swiftRebuilds.request(rel);
      }, 250);
    });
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
    if (studioMode) {
      console.log(
        `OpenPeach Studio listening on http://127.0.0.1:${activePort} (host=${bindHost}, project=${runContext.kind}, app=${appLabel}, device=${activeDevice.id}, hmr=${runContext.hmr ? 'on' : 'off'}, dir=${runContext.projectDir})`
      );
      if (lanUrl) {
        console.log(`  iPhone / LAN URL: ${lanUrl}`);
        const qr = renderTerminalQr(lanUrl);
        if (qr) {
          console.log(qr);
        }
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
