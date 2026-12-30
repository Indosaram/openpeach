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

interface AgentAppAdapter {
  target: AgentTarget;
  appName: string;
  render: (environment: RenderEnvironment) => any;
  precomputedLayout?: any;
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

function normalizeTarget(raw: string | undefined, projectDir?: string): AgentTarget {
  if (!raw) {
    return projectDir ? 'rn' : 'demo';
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

/** Only the rn target runs a project of the caller; the others are fixed demos. */
function requireSupportedProject(target: AgentTarget, projectDir: string | null): void {
  if (!projectDir) return;
  if (target !== 'rn') {
    throw new Error(
      `--project works with --target rn only, not "${target}". For a SwiftUI project run "openpeach studio ${projectDir}" and use the openpeach_studio_* tools.`
    );
  }
  if (!fs.existsSync(projectDir)) {
    throw new Error(`Project directory does not exist: ${projectDir}`);
  }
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
        entryPath: resolvedProject.entryPath,
        width: device.width,
        height: device.height,
        scale: 1,
        device,
        safeArea: device.safeArea,
        includeStatusBar: true,
      });
      return {
        target: 'rn',
        appName: resolvedProject.name || path.basename(resolvedDir),
        render: () => structuredClone(result.sceneTree),
        precomputedLayout: result.layoutTree,
      };
    }
    const rn = createReactNativeApp();
    return {
      target: 'rn',
      appName: 'rn-app',
      render: rn.render,
    };
  }

  if (target === 'swift') {
    const scene = await loadSwiftSceneIR();
    return {
      target: 'swift',
      appName: 'swift-openpeach',
      render: () => structuredClone(scene),
    };
  }

  const scene = await loadKotlinSceneIR();
  return {
    target: 'kotlin',
    appName: 'kotlin-compose',
    render: () => structuredClone(scene),
  };
}

export async function createAgentSession(options: AgentSessionOptions = {}): Promise<AgentSession> {
  const projectDir = options.projectDir ? path.resolve(options.projectDir) : null;
  const target = normalizeTarget(options.target, projectDir ?? undefined);
  requireSupportedProject(target, projectDir);
  const device = resolveDevice(options.device);

  let app = await createAgentApp(target, device, projectDir);
  await installSkiaTextMeasurer();
  let loop = new FrameLoop({ renderRoot: app.render, profile: device.id });
  if (app.precomputedLayout) {
    loop.scene = structuredClone(app.precomputedLayout);
  }
  let qa = new QARunner(loop);
  let detox = createDetoxDriver(qa as unknown as QARunnerLike);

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
      app = await createAgentApp(target, device, projectDir);
      await installSkiaTextMeasurer();
      loop = new FrameLoop({ renderRoot: app.render, profile: device.id });
      if (app.precomputedLayout) {
        loop.scene = structuredClone(app.precomputedLayout);
      }
      qa = new QARunner(loop);
      detox = createDetoxDriver(qa as unknown as QARunnerLike);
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
  const result = describeScene(session);
  console.log(asJson ? JSON.stringify(result, null, 2) : formatDescribeCompact(result));
  return 0;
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
  const result = await executeAgentAction(session, {
    action: rawAction,
    target: actionTarget,
    value,
  });
  console.log(asJson ? JSON.stringify(result, null, 2) : formatActionResult(result));
  return 0;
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
  const shot = await captureAgentScreenshot(session, { outPath: outArg ?? defaultOut });
  if (asBase64) {
    console.log(Buffer.from(shot.png).toString('base64'));
  } else {
    console.log(
      `SAVED ${shot.path} (${shot.width}x${shot.height}@${shot.scale}x, ${shot.byteLength} bytes, backend=${shot.backend}, hash=${shot.sceneHash})`
    );
  }
  return 0;
}
