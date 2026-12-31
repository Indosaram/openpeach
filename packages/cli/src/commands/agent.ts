/**
 * @openpeach/cli — AI Agent-First Commands (`describe`, `do`, `screenshot`)
 *
 * Provides deterministic, headless interaction with OpenPeach's SceneTree IR,
 * accessibility tree, Detox-compatible driver, and Skia/CanvasKit PNG renderer:
 *
 *   openpeach describe [--target demo|rn|swift|kotlin] [--project <dir>] [--device <preset>] [--json]
 *   openpeach do <tap|type|scroll> <target> [--value <text>] [--target ...] [--project <dir>] [--device <preset>] [--json]
 *   openpeach screenshot [--out <file.png>] [--target ...] [--project <dir>] [--device <preset>] [--base64]
 */

import { spawn as cpSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FrameLoop,
  QARunner,
  buildAccessibilityTree,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  resolveDevicePreset,
  resolvePackageRoot,
  VALID_DEVICE_PRESET_IDS,
  UnknownDevicePresetError,
  type AccessibilityNode,
  type DevicePreset,
  type RenderEnvironment,
} from '../../../core/src/index.ts';
import {
  createDetoxDriver,
  type DetoxDriver,
  type QARunnerLike,
} from '../../../detox/src/index.ts';
import { createCounterApp } from '../../../../examples/counter-app/app.ts';
import { createReactNativeApp } from '../../../../examples/rn-app/app.ts';
import { runReactNativeApp } from '../../../react-native/src/rn-runner.ts';
import { resolveReactNativeProject } from '../../../react-native/src/project-resolver.ts';
import { Linking, triggerMockDeepLink } from '../../../react-native/src/index.ts';
import type { FabricRoot } from '../../../react-native/src/fabric-renderer.ts';
import {
  getSwiftUIProjectScene,
  loadSwiftUIProject,
  type SwiftUIProjectRuntime,
} from '../../../core/src/swiftui-project-runtime.ts';
import { AndroidJvmWorker } from '../../../android/src/jvm-worker.ts';

export type AgentTarget = 'demo' | 'rn' | 'swift' | 'kotlin';

export const VALID_AGENT_TARGETS: readonly AgentTarget[] = [
  'demo',
  'rn',
  'swift',
  'kotlin',
] as const;

export const DESCRIBE_USAGE = `Usage:
  openpeach describe [--target demo|rn|swift|kotlin] [--project <dir>] [--device <preset>] [--json]`;

export const DO_USAGE = `Usage:
  openpeach do <tap|type|scroll> <target> [--value <text>] [--target demo|rn|swift|kotlin] [--project <dir>] [--device <preset>] [--json]`;

export const SCREENSHOT_USAGE = `Usage:
  openpeach screenshot [--out <file.png>] [--target demo|rn|swift|kotlin] [--project <dir>] [--device <preset>] [--base64]`;

export interface AgentTargetInfo {
  id: AgentTarget;
  description: string;
  requiresExternalToolchain: boolean;
}

export const AGENT_TARGET_CATALOG: readonly AgentTargetInfo[] = [
  {
    id: 'demo',
    description: 'Built-in Liquid Glass Counter & Task demo app (instant headless)',
    requiresExternalToolchain: false,
  },
  {
    id: 'rn',
    description: 'Built-in React Native demo app (or custom --project <dir>)',
    requiresExternalToolchain: false,
  },
  {
    id: 'swift',
    description: 'SwiftUI OpenPeachSDK demo bridge (requires swift toolchain)',
    requiresExternalToolchain: true,
  },
  {
    id: 'kotlin',
    description: 'Kotlin Jetpack Compose demo bridge (requires kotlinc + java)',
    requiresExternalToolchain: true,
  },
] as const;

export interface AgentSessionOptions {
  target?: string;
  projectDir?: string;
  device?: string;
}

export interface AgentRuntimeError {
  kind: 'uncaught' | 'unhandledRejection' | 'react' | 'callback' | 'worker';
  message: string;
  stack?: string;
  timestamp: number;
  step?: string;
}

export interface AgentDispatchEvent {
  type: 'press' | 'longPress' | 'changeText' | 'submitEditing' | 'scroll' | 'openURL';
  targetId?: string;
  x?: number;
  y?: number;
  text?: string;
  deltaY?: number;
  url?: string;
}

interface AgentAppAdapter {
  target: AgentTarget;
  appName: string;
  render: (environment: RenderEnvironment) => any;
  onEvent?: (event: AgentDispatchEvent) => Promise<boolean> | boolean;
  flushAsync?: () => Promise<void>;
  getErrors?: () => AgentRuntimeError[];
  clearErrors?: () => void;
  openURL?: (url: string) => Promise<boolean> | boolean;
  dispose?: () => Promise<void> | void;
}

export interface AgentSession {
  target: AgentTarget;
  appName: string;
  device: DevicePreset;
  projectDir: string | null;
  loop: FrameLoop;
  qa: QARunner;
  detox: DetoxDriver;
  reset(): Promise<void>;
  flushAsync?(): Promise<void>;
  dispatch?(event: AgentDispatchEvent): Promise<boolean>;
  openURL?(url: string): Promise<boolean>;
  getErrors?(): AgentRuntimeError[];
  clearErrors?(): void;
  dispose?(): Promise<void>;
}

export interface DescribeResult {
  target: AgentTarget;
  appName: string;
  device: string;
  viewport: { width: number; height: number; scale: number };
  frameNumber: number;
  sceneHash: string;
  nodeCount: number;
  interactiveCount: number;
  tree: AccessibilityNode | null;
}

export type AgentActionKind = 'tap' | 'type' | 'scroll';

export interface AgentActionInput {
  action: AgentActionKind;
  target: string;
  value?: string;
  deltaY?: number;
}

export interface AccessibilityDiffChange {
  key: string;
  field: 'label' | 'value' | 'bounds';
  before: string;
  after: string;
}

export interface AccessibilityDiff {
  added: string[];
  removed: string[];
  changed: AccessibilityDiffChange[];
}

export interface AgentActionResult {
  action: AgentActionKind;
  target: string;
  value?: string;
  deltaY?: number;
  resolvedBy: 'coordinates' | 'testID' | 'label';
  beforeHash: string;
  afterHash: string;
  stateChanged: boolean;
  frameNumber: number;
  diff: AccessibilityDiff;
  description: DescribeResult;
  errors?: AgentRuntimeError[];
}

export interface ScreenshotOptions {
  outPath?: string;
}

export interface ScreenshotResult {
  target: AgentTarget;
  appName: string;
  device: string;
  width: number;
  height: number;
  scale: number;
  byteLength: number;
  backend: string;
  fontLoaded: boolean;
  frameNumber: number;
  sceneHash: string;
  path: string | null;
  png: Uint8Array;
}

export function isAgentTarget(value: string | undefined | null): value is AgentTarget {
  return typeof value === 'string' && (VALID_AGENT_TARGETS as readonly string[]).includes(value);
}

/**
 * Safe function-stripping deep clone helper for JSON serialization / snapshots only.
 * Never use `structuredClone` on live scene trees that carry interactive event callbacks.
 */
export function cloneSceneForSerialization<T>(
  value: T,
  seen = new WeakMap<object, unknown>()
): T {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'function' || t === 'symbol') return undefined as unknown as T;
  if (t !== 'object') return value;
  if (value instanceof Uint8Array) {
    return new Uint8Array(value) as unknown as T;
  }
  if (seen.has(value as object)) {
    return seen.get(value as object) as T;
  }
  if (Array.isArray(value)) {
    const arr: unknown[] = [];
    seen.set(value as object, arr);
    for (let i = 0; i < value.length; i++) {
      arr.push(cloneSceneForSerialization(value[i], seen));
    }
    return arr as unknown as T;
  }
  const out: Record<string, unknown> = {};
  seen.set(value as object, out);
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'function' || typeof v === 'symbol') continue;
    out[k] = cloneSceneForSerialization(v, seen);
  }
  return out as T;
}

/**
 * Infers the agent target (`rn`, `swift`, or `kotlin`) from files present in `projectDir`.
 */
export function detectProjectTarget(projectDir: string): AgentTarget {
  const resolved = path.resolve(projectDir);
  if (!fs.existsSync(resolved)) return 'rn';

  const pkgPath = path.join(resolved, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if (deps['react-native'] || deps.expo || deps.react) {
        return 'rn';
      }
    } catch {
      // Fall through to filesystem detection
    }
  }

  let entries: string[] = [];
  try {
    entries = fs.readdirSync(resolved);
  } catch {
    return 'rn';
  }

  if (
    entries.includes('Package.swift') ||
    entries.some((e) => e.endsWith('.xcodeproj') || e.endsWith('.xcworkspace') || e.endsWith('.swift'))
  ) {
    return 'swift';
  }

  if (
    entries.includes('build.gradle') ||
    entries.includes('build.gradle.kts') ||
    entries.includes('settings.gradle') ||
    entries.includes('settings.gradle.kts') ||
    entries.includes('AndroidManifest.xml') ||
    entries.some((e) => e.endsWith('.kt'))
  ) {
    return 'kotlin';
  }

  return 'rn';
}

function normalizeTarget(raw: string | undefined, projectDir?: string): AgentTarget {
  if (!raw) {
    return projectDir ? detectProjectTarget(projectDir) : 'demo';
  }
  const normalized = raw.trim().toLowerCase();
  if (isAgentTarget(normalized)) return normalized;
  throw new Error(
    `Invalid target "${raw}". Expected one of: ${VALID_AGENT_TARGETS.join(', ')}`
  );
}

function resolveDevice(raw: string | undefined): DevicePreset {
  if (!raw) return resolveDevicePreset('iphone-17-pro');
  try {
    return resolveDevicePreset(raw);
  } catch (err) {
    if (err instanceof UnknownDevicePresetError) throw err;
    throw new Error(
      `Invalid device "${raw}". Valid presets: ${VALID_DEVICE_PRESET_IDS.join(', ')}`
    );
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
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
    throw new Error(`${label} output did not contain a valid Scene IR JSON object.`);
  }
}

function quoteWinCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error('Invalid control character in command argument');
  }
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

async function runTool(command: string[], cwd: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  if (process.platform === 'win32' && command.length > 0) {
    const bin = command[0]!;
    const resolved =
      Bun.which(bin) ??
      (/\.(?:exe|bat|cmd)$/i.test(bin) ? null : Bun.which(`${bin}.bat`) ?? Bun.which(`${bin}.cmd`));
    const target = resolved ?? bin;
    if (/\.(?:bat|cmd)$/i.test(target)) {
      const cmdLine = `"${[quoteWinCmdArg(target), ...command.slice(1).map(quoteWinCmdArg)].join(' ')}"`;
      return new Promise((resolve) => {
        const child = cpSpawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsVerbatimArguments: true,
          windowsHide: true,
        });
        let stdout = '';
        let stderr = '';
        child.stdout?.on('data', (d: Buffer | string) => { stdout += d.toString(); });
        child.stderr?.on('data', (d: Buffer | string) => { stderr += d.toString(); });
        child.on('error', (err) => resolve({ exitCode: 127, stdout, stderr: err.message }));
        child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
      });
    }
    const proc = Bun.spawn([target, ...command.slice(1)], { cwd, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  }
  const proc = Bun.spawn(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

async function loadSwiftSceneIR(): Promise<any> {
  const repoRoot = resolvePackageRoot();
  const swiftBin = process.env.OPENPEACH_SWIFT_BIN?.trim() || 'swift';
  const { exitCode, stdout, stderr } = await runTool(
    [swiftBin, 'run', '--package-path', path.join(repoRoot, 'swift/OpenPeachSDK'), 'OpenPeachSDKDemo'],
    repoRoot
  );
  if (exitCode !== 0 || stdout.trim().length === 0) {
    throw new Error(
      `Swift target failed (exit ${exitCode}): ${(stderr || stdout || 'no output').trim().slice(0, 300)}`
    );
  }
  return extractSceneJson(stdout, 'Swift (OpenPeachSDK)');
}

async function loadKotlinSceneIR(): Promise<any> {
  const repoRoot = resolvePackageRoot();
  const srcPath = path.join(repoRoot, 'kotlin/OpenPeachCompose/src/OpenPeachCompose.kt');
  const jarPath = path.join(os.tmpdir(), 'openpeach-compose-live.jar');
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Kotlin source not found at ${srcPath}`);
  }
  const needsCompile =
    !fs.existsSync(jarPath) || fs.statSync(jarPath).mtimeMs < fs.statSync(srcPath).mtimeMs;
  if (needsCompile) {
    const compile = await runTool(['kotlinc', srcPath, '-include-runtime', '-d', jarPath], repoRoot);
    if (compile.exitCode !== 0) {
      throw new Error(
        `Kotlin compile failed (exit ${compile.exitCode}): ${compile.stderr.trim().slice(0, 300)}`
      );
    }
  }
  const { exitCode, stdout, stderr } = await runTool(['java', '-jar', jarPath], repoRoot);
  if (exitCode !== 0 || stdout.trim().length === 0) {
    throw new Error(
      `Kotlin target failed (exit ${exitCode}): ${(stderr || stdout || 'no output').trim().slice(0, 300)}`
    );
  }
  return extractSceneJson(stdout, 'Kotlin (OpenPeachCompose)');
}

function hasSwiftProjectMarkers(projectDir: string): boolean {
  let entries: string[];
  try {
    entries = fs.readdirSync(projectDir);
  } catch {
    return false;
  }
  return (
    entries.includes('Package.swift') ||
    entries.some(
      (e) => e.endsWith('.xcodeproj') || e.endsWith('.xcworkspace') || e.endsWith('.swift')
    )
  );
}

function hasKotlinProjectMarkers(projectDir: string): boolean {
  let entries: string[];
  try {
    entries = fs.readdirSync(projectDir);
  } catch {
    return false;
  }
  return (
    entries.includes('build.gradle') ||
    entries.includes('build.gradle.kts') ||
    entries.includes('settings.gradle') ||
    entries.includes('settings.gradle.kts') ||
    entries.includes('AndroidManifest.xml') ||
    entries.some((e) => e.endsWith('.kt')) ||
    fs.existsSync(path.join(projectDir, 'app', 'src', 'main')) ||
    fs.existsSync(path.join(projectDir, 'src', 'main'))
  );
}

function requireSupportedProject(target: AgentTarget, projectDir: string | null): void {
  if (!projectDir) return;
  if (target === 'demo') {
    throw new Error(
      `--project requires --target rn, swift, or kotlin (not "demo").`
    );
  }
  if (!fs.existsSync(projectDir)) {
    throw new Error(`Project directory does not exist: ${projectDir}`);
  }
  if (target === 'swift' && !hasSwiftProjectMarkers(projectDir)) {
    throw new Error(
      `Project directory "${projectDir}" does not contain a SwiftUI project (expected Package.swift, *.xcodeproj, or *.swift). For React Native projects use --target rn, or for interactive SwiftUI editing run "openpeach studio ${projectDir}".`
    );
  }
  if (target === 'kotlin' && !hasKotlinProjectMarkers(projectDir)) {
    throw new Error(
      `Project directory "${projectDir}" does not contain a Kotlin/Android project (expected build.gradle, settings.gradle, AndroidManifest.xml, or *.kt). For React Native projects use --target rn.`
    );
  }
}

function recordCapturedError(
  bucket: AgentRuntimeError[],
  kind: AgentRuntimeError['kind'],
  err: unknown,
  step?: string
): void {
  const errObj = err instanceof Error ? err : new Error(String(err));
  bucket.push({
    kind,
    message: errObj.message,
    ...(errObj.stack ? { stack: errObj.stack } : {}),
    timestamp: Date.now(),
    ...(step ? { step } : {}),
  });
}

async function flushMicrotasksAndFrames(
  errors: AgentRuntimeError[],
  afterDrain?: () => void
): Promise<void> {
  const onRejection = (reason: unknown) => {
    recordCapturedError(errors, 'unhandledRejection', reason, 'flushAsync');
  };
  if (typeof process !== 'undefined' && typeof process.on === 'function') {
    process.on('unhandledRejection', onRejection);
  }
  try {
    // Drain promise microtasks & immediate timers scheduled by React effects/callbacks
    for (let i = 0; i < 4; i++) {
      await Promise.resolve();
    }
    await new Promise<void>((resolve) => {
      if (typeof setImmediate === 'function') {
        setImmediate(resolve);
      } else {
        setTimeout(resolve, 0);
      }
    });
    for (let i = 0; i < 2; i++) {
      await Promise.resolve();
    }
    afterDrain?.();
  } catch (err) {
    recordCapturedError(errors, 'uncaught', err, 'flushAsync');
  } finally {
    if (typeof process !== 'undefined' && typeof process.off === 'function') {
      process.off('unhandledRejection', onRejection);
    }
  }
}

function wrapLiveFabricTree(
  node: any,
  root: FabricRoot,
  errors: AgentRuntimeError[],
  harvestFabricErrors?: () => void,
  seen = new WeakSet<object>()
): any {
  if (!node || typeof node !== 'object') return node;
  if (seen.has(node)) return node;
  seen.add(node);

  const wrapped: Record<string, any> = {
    ...node,
    ...(node.style && typeof node.style === 'object' ? { style: { ...node.style } } : {}),
  };

  const wrapHandler = (
    handlerName: 'onPress' | 'onLongPress' | 'onChangeText' | 'onSubmitEditing' | 'onScroll' | 'onValueChange',
    fabricEventName: string
  ) => {
    const directFn = typeof node[handlerName] === 'function' ? node[handlerName] : undefined;
    const propFn =
      !directFn && node.props && typeof node.props[handlerName] === 'function'
        ? node.props[handlerName]
        : undefined;
    const fn = directFn ?? propFn;
    const reactTag =
      typeof node.reactTag === 'number'
        ? node.reactTag
        : typeof node.props?.reactTag === 'number'
          ? node.props.reactTag
          : undefined;

    if (!fn && reactTag === undefined) return;

    wrapped[handlerName] = (...args: unknown[]) => {
      if (root.isUnmounted()) return undefined;
      try {
        let dispatchedViaTag = false;
        const res = root.flushSync(() => {
          if (typeof fn === 'function') {
            return fn(...args);
          }
          if (reactTag !== undefined) {
            dispatchedViaTag = true;
            return root.dispatchEvent(reactTag, fabricEventName, args[0]);
          }
          return undefined;
        });
        if (res && typeof (res as { then?: unknown }).then === 'function') {
          if (typeof (res as { catch?: unknown }).catch === 'function') {
            (res as Promise<unknown>).catch((err) => {
              recordCapturedError(errors, 'unhandledRejection', err, handlerName);
            });
          } else {
            Promise.resolve(res).catch((err) => {
              recordCapturedError(errors, 'unhandledRejection', err, handlerName);
            });
          }
        } else if (dispatchedViaTag && harvestFabricErrors) {
          harvestFabricErrors();
          queueMicrotask(() => {
            harvestFabricErrors();
          });
        }
        return res;
      } catch (err) {
        recordCapturedError(errors, 'callback', err, handlerName);
        return undefined;
      }
    };
  };

  wrapHandler('onPress', 'topPress');
  wrapHandler('onLongPress', 'topLongPress');
  wrapHandler('onChangeText', 'topChangeText');
  wrapHandler('onSubmitEditing', 'topSubmitEditing');
  wrapHandler('onScroll', 'topScroll');
  wrapHandler('onValueChange', 'topChange');

  if (Array.isArray(node.children)) {
    wrapped.children = node.children.map((child: any) =>
      wrapLiveFabricTree(child, root, errors, harvestFabricErrors, seen)
    );
  }
  return wrapped;
}

function findSceneNodeByIdOrPoint(
  node: any,
  targetId?: string,
  x?: number,
  y?: number
): any | null {
  if (!node || typeof node !== 'object') return null;
  if (targetId && node.testID === targetId) return node;
  if (Array.isArray(node.children)) {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const hit = findSceneNodeByIdOrPoint(node.children[i], targetId, x, y);
      if (hit) return hit;
    }
  }
  if (!targetId && typeof x === 'number' && typeof y === 'number') {
    const r = node.presentationRect ?? node.modelRect;
    if (r && x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) {
      return node;
    }
  }
  return null;
}

function createLiveFabricAdapter(
  appName: string,
  root: FabricRoot,
  fallbackScene: any
): AgentAppAdapter {
  const errors: AgentRuntimeError[] = [];
  let syncedRootErrors = 0;

  const harvestFabricErrors = () => {
    const rootErrors = root.getErrors();
    while (syncedRootErrors < rootErrors.length) {
      const rec = rootErrors[syncedRootErrors++]!;
      recordCapturedError(errors, 'react', rec.error, rec.kind);
    }
  };

  const readLiveTree = () => {
    harvestFabricErrors();
    const live = root.getSceneTree();
    return wrapLiveFabricTree(live ?? fallbackScene, root, errors, harvestFabricErrors);
  };

  const handleOpenURL = async (url: string): Promise<boolean> => {
    if (root.isUnmounted() || typeof url !== 'string' || url.trim().length === 0) {
      return false;
    }
    try {
      const supported = await Linking.canOpenURL(url);
      if (!supported || root.isUnmounted()) return false;
      root.flushSync(() => {
        triggerMockDeepLink(url);
      });
      await flushMicrotasksAndFrames(errors, () => {
        if (!root.isUnmounted()) {
          root.flushSync(() => {});
        }
        harvestFabricErrors();
      });
      return true;
    } catch (err) {
      recordCapturedError(errors, 'callback', err, 'openURL');
      return false;
    }
  };

  return {
    target: 'rn',
    appName,
    render: () => readLiveTree(),
    async onEvent(event: AgentDispatchEvent): Promise<boolean> {
      if (root.isUnmounted()) return false;
      if (event.type === 'openURL' && event.url) {
        return handleOpenURL(event.url);
      }
      const tree = readLiveTree();
      const target = findSceneNodeByIdOrPoint(tree, event.targetId, event.x, event.y);
      if (!target) return false;
      if (event.type === 'press' && typeof target.onPress === 'function') {
        target.onPress({ x: event.x ?? 0, y: event.y ?? 0 });
        await flushMicrotasksAndFrames(errors, () => {
          if (!root.isUnmounted()) {
            root.flushSync(() => {});
          }
          harvestFabricErrors();
        });
        return true;
      }
      if (event.type === 'longPress' && typeof target.onLongPress === 'function') {
        target.onLongPress({ x: event.x ?? 0, y: event.y ?? 0 });
        await flushMicrotasksAndFrames(errors, () => {
          if (!root.isUnmounted()) {
            root.flushSync(() => {});
          }
          harvestFabricErrors();
        });
        return true;
      }
      if (event.type === 'changeText' && typeof target.onChangeText === 'function') {
        target.onChangeText(event.text ?? '');
        await flushMicrotasksAndFrames(errors, () => {
          if (!root.isUnmounted()) {
            root.flushSync(() => {});
          }
          harvestFabricErrors();
        });
        return true;
      }
      if (event.type === 'submitEditing' && typeof target.onSubmitEditing === 'function') {
        target.onSubmitEditing(event.text ?? target.text ?? '');
        await flushMicrotasksAndFrames(errors, () => {
          if (!root.isUnmounted()) {
            root.flushSync(() => {});
          }
          harvestFabricErrors();
        });
        return true;
      }
      if (event.type === 'scroll' && typeof target.onScroll === 'function') {
        target.onScroll(event.deltaY ?? 0);
        await flushMicrotasksAndFrames(errors, () => {
          if (!root.isUnmounted()) {
            root.flushSync(() => {});
          }
          harvestFabricErrors();
        });
        return true;
      }
      return false;
    },
    openURL: handleOpenURL,
    async flushAsync(): Promise<void> {
      await flushMicrotasksAndFrames(errors, () => {
        if (!root.isUnmounted()) {
          root.flushSync(() => {});
        }
        harvestFabricErrors();
      });
    },
    getErrors(): AgentRuntimeError[] {
      harvestFabricErrors();
      return [...errors];
    },
    clearErrors(): void {
      errors.length = 0;
    },
    dispose(): void {
      if (!root.isUnmounted()) {
        root.unmount();
      }
    },
  };
}

function attachSwiftLiveCallbacks(
  node: any,
  runtime: SwiftUIProjectRuntime,
  errors: AgentRuntimeError[]
): any {
  if (!node || typeof node !== 'object') return node;
  const wrapped: Record<string, any> = {
    ...node,
    ...(node.style && typeof node.style === 'object' ? { style: { ...node.style } } : {}),
  };

  const isInteractive =
    node.type === 'Button' ||
    node.type === 'Toggle' ||
    node.type === 'Switch' ||
    node.type === 'NavigationLink' ||
    typeof node.actionTarget === 'string' ||
    node.accessibilityRole === 'button';

  if (isInteractive && typeof wrapped.onPress !== 'function') {
    wrapped.onPress = (evt?: { x?: number; y?: number }) => {
      try {
        if (runtime.handle.hasCommitChannel() && evt && typeof evt.x === 'number' && typeof evt.y === 'number') {
          runtime.handle.dispatchTouch(0, evt.x, evt.y, Date.now());
          runtime.handle.dispatchTouch(2, evt.x, evt.y, Date.now() + 16);
          runtime.handle.runLoopTick();
        } else if (runtime.handle.hasGenericCAbi()) {
          runtime.handle.dispatchEvent({
            type: 'tap',
            target: node.testID ?? node.id ?? node.actionTarget ?? node.text ?? '',
          });
        }
      } catch (err) {
        recordCapturedError(errors, 'callback', err, 'swift.onPress');
      }
    };
  }

  if ((node.type === 'TextInput' || node.type === 'TextField') && typeof wrapped.onChangeText !== 'function') {
    wrapped.onChangeText = (text: string) => {
      try {
        if (runtime.handle.hasCommitChannel()) {
          runtime.handle.insertText(text);
          runtime.handle.runLoopTick();
        } else if (runtime.handle.hasGenericCAbi()) {
          runtime.handle.dispatchEvent({
            type: 'text',
            target: node.testID ?? node.id ?? '',
            value: text,
          });
        }
      } catch (err) {
        recordCapturedError(errors, 'callback', err, 'swift.onChangeText');
      }
    };
  }

  if (Array.isArray(node.children)) {
    wrapped.children = node.children.map((child: any) =>
      attachSwiftLiveCallbacks(child, runtime, errors)
    );
  }
  return wrapped;
}

function attachAndroidLiveCallbacks(
  node: any,
  worker: AndroidJvmWorker,
  onSceneUpdate: (scene: Record<string, unknown>) => void,
  errors: AgentRuntimeError[],
  pendingOps: Set<Promise<void>>,
  nodePath = '0'
): any {
  if (!node || typeof node !== 'object') return node;
  const wrapped: Record<string, any> = {
    ...node,
    ...(node.style && typeof node.style === 'object' ? { style: { ...node.style } } : {}),
  };
  const targetId = typeof node.testID === 'string' ? node.testID : undefined;

  const enqueueAndroidInput = (payload: Parameters<AndroidJvmWorker['dispatchInput']>[0], step: string) => {
    const p = worker
      .dispatchInput(payload)
      .then((res) => {
        if (res.ok) {
          onSceneUpdate(res.scene);
        } else {
          recordCapturedError(errors, 'worker', res.error, step);
        }
      })
      .catch((err) => {
        recordCapturedError(errors, 'worker', err, step);
      })
      .finally(() => {
        pendingOps.delete(p);
      });
    pendingOps.add(p);
  };

  if (
    node.type === 'Button' ||
    node.type === 'Pressable' ||
    node.type === 'Switch' ||
    node.accessibilityRole === 'button' ||
    node.clickable === true
  ) {
    wrapped.onPress = () => {
      enqueueAndroidInput({ type: 'tap', targetId, nodePath }, 'android.tap');
    };
  }
  if (node.type === 'TextInput' || node.type === 'TextField') {
    wrapped.onChangeText = (text: string) => {
      enqueueAndroidInput({ type: 'text', targetId, nodePath, text }, 'android.text');
    };
  }
  if (node.type === 'ScrollView' || node.type === 'List') {
    wrapped.onScroll = (deltaY: number) => {
      enqueueAndroidInput({ type: 'scroll', targetId, nodePath, deltaY }, 'android.scroll');
    };
  }

  if (Array.isArray(node.children)) {
    wrapped.children = node.children.map((child: any, idx: number) =>
      attachAndroidLiveCallbacks(child, worker, onSceneUpdate, errors, pendingOps, `${nodePath}.${idx}`)
    );
  }
  return wrapped;
}

async function createAgentApp(
  target: AgentTarget,
  device: DevicePreset,
  projectDir: string | null
): Promise<AgentAppAdapter> {
  if (target === 'demo') {
    const demo = createCounterApp();
    return {
      target: 'demo',
      appName: 'counter-app',
      render: demo.render,
    };
  }

  if (target === 'rn') {
    if (projectDir) {
      const resolvedDir = path.resolve(projectDir);
      const platform = device.os === 'android' ? 'android' : 'ios';
      const resolvedProject = resolveReactNativeProject(resolvedDir, {
        includeDataUris: false,
        platform,
      });
      const result = await runReactNativeApp({
        projectDir: resolvedDir,
        entryPath: resolvedProject.entryPath,
        width: device.width,
        height: device.height,
        scale: device.scale,
        device,
        safeArea: device.safeArea,
        includeStatusBar: true,
      });
      return createLiveFabricAdapter(
        resolvedProject.name || path.basename(resolvedDir),
        result.root,
        result.sceneTree
      );
    }
    const rn = createReactNativeApp();
    return {
      target: 'rn',
      appName: 'rn-app',
      render: rn.render,
    };
  }

  if (target === 'swift') {
    if (projectDir) {
      const resolvedDir = path.resolve(projectDir);
      const runtime = await loadSwiftUIProject(resolvedDir);
      const errors: AgentRuntimeError[] = [];
      let cachedScene: any = runtime.handle.hasCommitChannel()
        ? getSwiftUIProjectScene(runtime)
        : runtime.handle.render(device.width, device.height, device.scale).root;

      return {
        target: 'swift',
        appName: runtime.build.appStructName ?? path.basename(resolvedDir),
        render: () => {
          try {
            if (runtime.handle.hasCommitChannel()) {
              cachedScene = getSwiftUIProjectScene(runtime);
            }
          } catch (err) {
            recordCapturedError(errors, 'worker', err, 'swift.render');
          }
          return attachSwiftLiveCallbacks(cachedScene, runtime, errors);
        },
        async onEvent(event: AgentDispatchEvent): Promise<boolean> {
          try {
            if (event.type === 'openURL' && event.url) {
              const handled = runtime.handle.openURL(event.url);
              if (runtime.handle.hasCommitChannel()) runtime.handle.runLoopTick();
              return handled;
            }
            if (event.type === 'press' && typeof event.x === 'number' && typeof event.y === 'number') {
              if (runtime.handle.hasCommitChannel()) {
                runtime.handle.dispatchTouch(0, event.x, event.y, Date.now());
                runtime.handle.dispatchTouch(2, event.x, event.y, Date.now() + 16);
                runtime.handle.runLoopTick();
                return true;
              }
            }
            if (event.type === 'changeText') {
              if (runtime.handle.hasCommitChannel()) {
                runtime.handle.insertText(event.text ?? '');
                runtime.handle.runLoopTick();
                return true;
              }
            }
            if (runtime.handle.hasGenericCAbi()) {
              const res = runtime.handle.dispatchEvent({
                type: event.type,
                target: event.targetId ?? '',
                text: event.text,
                deltaY: event.deltaY,
              });
              if (res.ok && res.scene?.root) {
                cachedScene = res.scene.root;
                return true;
              }
              if (!res.ok) {
                recordCapturedError(errors, 'worker', res.error ?? 'Swift event failed', event.type);
              }
            }
          } catch (err) {
            recordCapturedError(errors, 'worker', err, `swift.${event.type}`);
          }
          return false;
        },
        openURL(url: string): boolean {
          try {
            const handled = runtime.handle.openURL(url);
            if (runtime.handle.hasCommitChannel()) runtime.handle.runLoopTick();
            return handled;
          } catch (err) {
            recordCapturedError(errors, 'worker', err, 'swift.openURL');
            return false;
          }
        },
        async flushAsync(): Promise<void> {
          try {
            if (runtime.handle.hasCommitChannel()) {
              runtime.handle.runLoopTick();
            }
          } catch (err) {
            recordCapturedError(errors, 'worker', err, 'swift.runLoopTick');
          }
          await flushMicrotasksAndFrames(errors);
        },
        getErrors: () => [...errors],
        clearErrors: () => {
          errors.length = 0;
        },
      };
    }
    const scene = await loadSwiftSceneIR();
    return {
      target: 'swift',
      appName: 'swift-openpeach',
      render: () => cloneSceneForSerialization(scene),
    };
  }

  if (projectDir) {
    const resolvedDir = path.resolve(projectDir);
    const worker = new AndroidJvmWorker({ projectDir: resolvedDir });
    const errors: AgentRuntimeError[] = [];
    const pendingOps = new Set<Promise<void>>();
    const compiled = await worker.compileAndReload();
    if (!compiled.ok) {
      await worker.stop().catch(() => {});
      throw new Error(`Android project load failed (${compiled.phase}): ${compiled.error}`);
    }
    let latestScene: Record<string, unknown> = compiled.scene;

    return {
      target: 'kotlin',
      appName: path.basename(resolvedDir),
      render: () =>
        attachAndroidLiveCallbacks(
          latestScene,
          worker,
          (next) => {
            latestScene = next;
          },
          errors,
          pendingOps
        ),
      async onEvent(event: AgentDispatchEvent): Promise<boolean> {
        const mappedType =
          event.type === 'press' || event.type === 'longPress'
            ? 'tap'
            : event.type === 'changeText' || event.type === 'submitEditing'
              ? 'text'
              : event.type === 'scroll'
                ? 'scroll'
                : null;
        if (!mappedType) return false;
        const res = await worker.dispatchInput({
          type: mappedType,
          targetId: event.targetId,
          text: event.text,
          deltaY: event.deltaY,
        });
        if (res.ok) {
          latestScene = res.scene;
          return res.handled;
        }
        recordCapturedError(errors, 'worker', res.error, `android.${event.type}`);
        return false;
      },
      async flushAsync(): Promise<void> {
        if (pendingOps.size > 0) {
          await Promise.allSettled(Array.from(pendingOps));
        }
        await flushMicrotasksAndFrames(errors);
      },
      getErrors: () => [...errors],
      clearErrors: () => {
        errors.length = 0;
      },
      async dispose(): Promise<void> {
        await worker.stop();
      },
    };
  }

  const scene = await loadKotlinSceneIR();
  return {
    target: 'kotlin',
    appName: 'kotlin-compose',
    render: () => cloneSceneForSerialization(scene),
  };
}

export async function createAgentSession(options: AgentSessionOptions = {}): Promise<AgentSession> {
  const projectDir = options.projectDir ? path.resolve(options.projectDir) : null;
  const target = normalizeTarget(options.target, projectDir ?? undefined);
  requireSupportedProject(target, projectDir);
  const device = resolveDevice(options.device);

  let app = await createAgentApp(target, device, projectDir);
  let loop: FrameLoop;
  let qa: QARunner;
  let detox: DetoxDriver;
  try {
    await installSkiaTextMeasurer();
    loop = new FrameLoop({ renderRoot: app.render, profile: device.id });
    qa = new QARunner(loop);
    detox = createDetoxDriver(qa as unknown as QARunnerLike);
  } catch (err) {
    await app.dispose?.();
    throw err;
  }
  const sessionErrors: AgentRuntimeError[] = [];

  const session: AgentSession = {
    get target() {
      return target;
    },
    get appName() {
      return app.appName;
    },
    get device() {
      return device;
    },
    get projectDir() {
      return projectDir;
    },
    get loop() {
      return loop;
    },
    get qa() {
      return qa;
    },
    get detox() {
      return detox;
    },
    async reset() {
      await app.dispose?.();
      app = await createAgentApp(target, device, projectDir);
      await installSkiaTextMeasurer();
      loop = new FrameLoop({ renderRoot: app.render, profile: device.id });
      qa = new QARunner(loop);
      detox = createDetoxDriver(qa as unknown as QARunnerLike);
      sessionErrors.length = 0;
    },
    async flushAsync() {
      if (app.flushAsync) {
        await app.flushAsync();
      } else {
        await flushMicrotasksAndFrames(sessionErrors);
      }
      loop.step(0);
    },
    async dispatch(event: AgentDispatchEvent): Promise<boolean> {
      if (app.onEvent) {
        const handled = await app.onEvent(event);
        loop.step(0);
        return handled;
      }
      return false;
    },
    async openURL(url: string): Promise<boolean> {
      if (app.openURL) {
        const handled = await app.openURL(url);
        loop.step(0);
        return handled;
      }
      return false;
    },
    getErrors(): AgentRuntimeError[] {
      return [...sessionErrors, ...(app.getErrors?.() ?? [])];
    },
    clearErrors(): void {
      sessionErrors.length = 0;
      app.clearErrors?.();
    },
    async dispose(): Promise<void> {
      await app.dispose?.();
    },
  };

  return session;
}

function countTreeStats(node: AccessibilityNode | null): {
  nodeCount: number;
  interactiveCount: number;
} {
  if (!node) return { nodeCount: 0, interactiveCount: 0 };
  let nodeCount = 1;
  let interactiveCount = node.interactive ? 1 : 0;
  for (const child of node.children) {
    const sub = countTreeStats(child);
    nodeCount += sub.nodeCount;
    interactiveCount += sub.interactiveCount;
  }
  return { nodeCount, interactiveCount };
}

export function describeScene(session: AgentSession): DescribeResult {
  const tree = buildAccessibilityTree(session.loop.scene);
  const { nodeCount, interactiveCount } = countTreeStats(tree);
  return {
    target: session.target,
    appName: session.appName,
    device: session.device.id,
    viewport: {
      width: session.device.width,
      height: session.device.height,
      scale: session.device.scale,
    },
    frameNumber: session.loop.frameNumber,
    sceneHash: session.loop.computeSceneHash(),
    nodeCount,
    interactiveCount,
    tree,
  };
}

function formatNodeLine(node: AccessibilityNode, depth: number): string[] {
  const indent = '  '.repeat(depth);
  const parts: string[] = [node.role || node.type];
  if (node.testID) parts.push(`#${node.testID}`);
  if (node.label !== null && node.label !== undefined && node.label.length > 0) {
    parts.push(`"${node.label}"`);
  }
  if (node.value !== undefined) {
    parts.push(`value="${node.value}"`);
  }
  const { x, y, width, height } = node.bounds;
  parts.push(`(${x},${y} ${width}x${height})`);
  if (node.interactive) parts.push('[interactive]');
  if (node.focused) parts.push('[focused]');

  const lines = [`${indent}- ${parts.join(' ')}`];
  for (const child of node.children) {
    lines.push(...formatNodeLine(child, depth + 1));
  }
  return lines;
}

export function formatDescribeCompact(result: DescribeResult): string {
  const header = [
    `OpenPeach Scene: ${result.appName} (target=${result.target}, device=${result.device}, ${result.viewport.width}x${result.viewport.height}@${result.viewport.scale}x)`,
    `Frame #${result.frameNumber} | hash=${result.sceneHash} | nodes=${result.nodeCount} | interactive=${result.interactiveCount}`,
  ];
  if (!result.tree) {
    return [...header, '(empty scene)'].join('\n');
  }
  return [...header, ...formatNodeLine(result.tree, 0)].join('\n');
}

interface FlatA11yEntry {
  key: string;
  role: string;
  label: string;
  value: string;
  bounds: string;
}

function flattenTree(
  node: AccessibilityNode | null,
  indexPath = '0',
  out = new Map<string, FlatA11yEntry>()
): Map<string, FlatA11yEntry> {
  if (!node) return out;
  const key = node.testID ? `#${node.testID}` : `${node.role}@${indexPath}`;
  out.set(key, {
    key,
    role: node.role,
    label: node.label ?? '',
    value: node.value ?? '',
    bounds: `${node.bounds.x},${node.bounds.y} ${node.bounds.width}x${node.bounds.height}`,
  });
  for (let i = 0; i < node.children.length; i++) {
    flattenTree(node.children[i]!, `${indexPath}.${i}`, out);
  }
  return out;
}

function computeAccessibilityDiff(
  before: Map<string, FlatA11yEntry>,
  after: Map<string, FlatA11yEntry>
): AccessibilityDiff {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: AccessibilityDiffChange[] = [];

  for (const [key, entry] of after.entries()) {
    const prev = before.get(key);
    if (!prev) {
      added.push(entry.label ? `${key} "${entry.label}"` : key);
      continue;
    }
    if (prev.label !== entry.label) {
      changed.push({ key, field: 'label', before: prev.label, after: entry.label });
    }
    if (prev.value !== entry.value) {
      changed.push({ key, field: 'value', before: prev.value, after: entry.value });
    }
    if (prev.bounds !== entry.bounds) {
      changed.push({ key, field: 'bounds', before: prev.bounds, after: entry.bounds });
    }
  }
  for (const [key, prev] of before.entries()) {
    if (!after.has(key)) {
      removed.push(prev.label ? `${key} "${prev.label}"` : key);
    }
  }
  return { added, removed, changed };
}

function parseCoordinates(target: string): { x: number; y: number } | null {
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(target);
  if (!match) return null;
  const x = Number(match[1]);
  const y = Number(match[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function hasTestId(node: AccessibilityNode | null, id: string): boolean {
  if (!node) return false;
  if (node.testID === id) return true;
  return node.children.some((child) => hasTestId(child, id));
}

export async function executeAgentAction(
  session: AgentSession,
  input: AgentActionInput
): Promise<AgentActionResult> {
  const beforeTree = buildAccessibilityTree(session.loop.scene);
  const beforeFlat = flattenTree(beforeTree);
  const beforeHash = session.loop.computeSceneHash();
  const prevErrorCount = session.getErrors?.().length ?? 0;

  const coords = parseCoordinates(input.target);
  let resolvedBy: 'coordinates' | 'testID' | 'label' = coords
    ? 'coordinates'
    : hasTestId(beforeTree, input.target)
      ? 'testID'
      : 'label';

  if (input.action === 'tap') {
    if (coords) {
      session.qa.tap(coords);
    } else if (resolvedBy === 'testID') {
      await session.detox.element(session.detox.by.id(input.target)).tap();
    } else {
      await session.detox.element(session.detox.by.text(input.target)).tap();
    }
  } else if (input.action === 'type') {
    const textValue = input.value ?? '';
    if (coords) {
      session.qa.tap(coords);
      session.loop.enqueueInput({ type: 'text', value: textValue });
      session.loop.step();
    } else if (resolvedBy === 'testID') {
      await session.detox.element(session.detox.by.id(input.target)).typeText(textValue);
    } else {
      await session.detox.element(session.detox.by.text(input.target)).typeText(textValue);
    }
  } else if (input.action === 'scroll') {
    const parsedDelta =
      typeof input.deltaY === 'number' && Number.isFinite(input.deltaY)
        ? input.deltaY
        : input.value !== undefined && Number.isFinite(Number(input.value))
          ? Number(input.value)
          : 300;
    if (coords) {
      session.loop.enqueueInput({ type: 'scroll', x: coords.x, y: coords.y, deltaY: parsedDelta });
      session.loop.step();
    } else if (resolvedBy === 'testID') {
      await session.detox.element(session.detox.by.id(input.target)).scroll(parsedDelta);
    } else {
      await session.detox.element(session.detox.by.text(input.target)).scroll(parsedDelta);
    }
  } else {
    throw new Error(`Unsupported action "${String(input.action)}". Expected: tap, type, scroll`);
  }

  await session.flushAsync?.();
  const newErrors = (session.getErrors?.() ?? []).slice(prevErrorCount);
  const description = describeScene(session);
  const afterFlat = flattenTree(description.tree);
  const diff = computeAccessibilityDiff(beforeFlat, afterFlat);

  return {
    action: input.action,
    target: input.target,
    ...(input.value !== undefined ? { value: input.value } : {}),
    ...(input.deltaY !== undefined ? { deltaY: input.deltaY } : {}),
    resolvedBy,
    beforeHash,
    afterHash: description.sceneHash,
    stateChanged: beforeHash !== description.sceneHash,
    frameNumber: description.frameNumber,
    diff,
    description,
    ...(newErrors.length > 0 ? { errors: newErrors } : {}),
  };
}

export function formatActionResult(result: AgentActionResult): string {
  const lines = [
    `ACTION ${result.action} "${result.target}" (resolvedBy=${result.resolvedBy}, frame=#${result.frameNumber}, changed=${result.stateChanged})`,
    `hash: ${result.beforeHash} -> ${result.afterHash}`,
  ];
  const { added, removed, changed } = result.diff;
  if (added.length === 0 && removed.length === 0 && changed.length === 0) {
    lines.push('diff: (no accessibility changes)');
  } else {
    lines.push('diff:');
    for (const c of changed) {
      lines.push(`  ~ ${c.key}.${c.field}: "${c.before}" -> "${c.after}"`);
    }
    for (const a of added) {
      lines.push(`  + ${a}`);
    }
    for (const r of removed) {
      lines.push(`  - ${r}`);
    }
  }
  return lines.join('\n');
}

export async function captureAgentScreenshot(
  session: AgentSession,
  options: ScreenshotOptions = {}
): Promise<ScreenshotResult> {
  if (!session.loop.scene) {
    throw new Error('Cannot capture screenshot: active scene is empty.');
  }
  const rendered = await renderSceneWithSkia(session.loop.scene, {
    device: session.device.id,
    width: session.device.width,
    height: session.device.height,
    scale: session.device.scale,
  });

  let savedPath: string | null = null;
  if (options.outPath) {
    savedPath = path.resolve(options.outPath);
    fs.mkdirSync(path.dirname(savedPath), { recursive: true });
    fs.writeFileSync(savedPath, rendered.png);
  }

  return {
    target: session.target,
    appName: session.appName,
    device: session.device.id,
    width: rendered.width,
    height: rendered.height,
    scale: rendered.scale,
    byteLength: rendered.png.byteLength,
    backend: rendered.backend,
    fontLoaded: rendered.fontLoaded,
    frameNumber: session.loop.frameNumber,
    sceneHash: session.loop.computeSceneHash(),
    path: savedPath,
    png: rendered.png,
  };
}

function getFlagValue(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === flag && args[i + 1]) return args[i + 1];
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  }
  return undefined;
}

function collectPositionals(args: string[], valueFlags: Set<string>): string[] {
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) continue;
    if (arg === '-h') continue;
    positionals.push(arg);
  }
  return positionals;
}

export async function runDescribeCommand(args: string[]): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(DESCRIBE_USAGE);
    return 0;
  }
  const asJson = args.includes('--json');
  const session = await createAgentSession({
    target: getFlagValue(args, '--target'),
    projectDir: getFlagValue(args, '--project'),
    device: getFlagValue(args, '--device'),
  });
  try {
    const result = describeScene(session);
    console.log(asJson ? JSON.stringify(result, null, 2) : formatDescribeCompact(result));
    return 0;
  } finally {
    await session.dispose?.();
  }
}

export async function runDoCommand(args: string[]): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(DO_USAGE);
    return 0;
  }
  const valueFlags = new Set(['--value', '--target', '--project', '--device']);
  const positionals = collectPositionals(args, valueFlags);
  const rawAction = positionals[0]?.toLowerCase();
  const actionTarget = positionals[1];
  if (
    !rawAction ||
    (rawAction !== 'tap' && rawAction !== 'type' && rawAction !== 'scroll') ||
    !actionTarget
  ) {
    console.error(DO_USAGE);
    return 1;
  }

  const asJson = args.includes('--json');
  const value = getFlagValue(args, '--value');
  const session = await createAgentSession({
    target: getFlagValue(args, '--target'),
    projectDir: getFlagValue(args, '--project'),
    device: getFlagValue(args, '--device'),
  });
  try {
    const result = await executeAgentAction(session, {
      action: rawAction,
      target: actionTarget,
      value,
    });
    console.log(asJson ? JSON.stringify(result, null, 2) : formatActionResult(result));
    return 0;
  } finally {
    await session.dispose?.();
  }
}

export async function runScreenshotCommand(args: string[]): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(SCREENSHOT_USAGE);
    return 0;
  }
  const asBase64 = args.includes('--base64');
  const outArg = getFlagValue(args, '--out');
  const defaultOut = asBase64 ? undefined : path.join(os.tmpdir(), 'openpeach-screenshot.png');
  const session = await createAgentSession({
    target: getFlagValue(args, '--target'),
    projectDir: getFlagValue(args, '--project'),
    device: getFlagValue(args, '--device'),
  });
  try {
    const shot = await captureAgentScreenshot(session, { outPath: outArg ?? defaultOut });
    if (asBase64) {
      console.log(Buffer.from(shot.png).toString('base64'));
    } else {
      console.log(
        `SAVED ${shot.path} (${shot.width}x${shot.height}@${shot.scale}x, ${shot.byteLength} bytes, backend=${shot.backend}, hash=${shot.sceneHash})`
      );
    }
    return 0;
  } finally {
    await session.dispose?.();
  }
}
