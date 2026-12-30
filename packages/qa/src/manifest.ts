/**
 * OpenPeach QA — Manifest v2 Schema, Chrome Binary Resolver & Zero-Dirty-Tree Auditor
 *
 * Portable benchmark manifest validator and environment resolver for C4 parity suites.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../../core/src/package-paths.ts';

export type ManifestTier = 'core' | 'complex';
export type ManifestPlatform = 'rn' | 'expo' | 'swiftui';
export type ManifestFramework = 'react-native' | 'swiftui';

export interface ManifestInteractionStep {
  /** Human-readable step name (also used as baseline filename when captureBaseline is set). */
  name: string;
  /** Interaction kind to execute on the rendered app. */
  action: 'tap' | 'type' | 'scroll' | 'navigate' | 'back' | 'wait';
  /** Optional target testID, accessibilityLabel, or button text. */
  target?: string;
  /** Optional coordinates for tap/scroll actions. */
  x?: number;
  y?: number;
  /** Optional text payload for type/navigate actions. */
  value?: string;
  /** Optional wait duration in ms. */
  durationMs?: number;
  /** Optional baseline PNG filename inside `baselineDir` (e.g., `detail.png`). */
  captureBaseline?: string;
}

export interface ManifestSimulatorConfig {
  name: string;
  udid: string;
  runtime: string;
  width: number;
  height: number;
  scale: number;
}

export interface ManifestAppV2 {
  id: string;
  name: string;
  tier: ManifestTier;
  platform: ManifestPlatform;
  framework: ManifestFramework;
  repoUrl: string;
  commitSha: string;
  repoDir: string;
  subdir: string;
  appDir: string;
  entry: string;
  baselineDir: string;
  baselinePng?: string;
  license?: string;
  networkReplayFixture?: string;
  interactionSteps?: ManifestInteractionStep[];
}

export interface BenchmarkManifestV2 {
  schemaVersion: 2;
  simulator: ManifestSimulatorConfig;
  apps: ManifestAppV2[];
}

export interface ChromeBinaryResolutionOptions {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  existsSync?: (p: string) => boolean;
  whichSync?: (bin: string) => string | null;
}

export interface ExternalRepoGitAudit {
  repo: string;
  repoPath: string;
  clean: boolean;
  statusLines: string[];
  diffLines: number;
}

export class ManifestValidationError extends Error {
  readonly code = 'MANIFEST_VALIDATION_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'ManifestValidationError';
  }
}

export class ChromeBinaryNotFoundError extends Error {
  readonly code = 'CHROME_BIN_NOT_FOUND';
  readonly requestedPath?: string;
  readonly searchedCandidates: string[];

  constructor(message: string, searchedCandidates: string[], requestedPath?: string) {
    super(message);
    this.name = 'ChromeBinaryNotFoundError';
    this.requestedPath = requestedPath;
    this.searchedCandidates = searchedCandidates;
  }
}

export class DirtyExternalAppError extends Error {
  readonly code = 'DIRTY_EXTERNAL_APP';
  readonly repoPath: string;
  readonly statusLines: string[];
  readonly diffLines: number;

  constructor(repoPath: string, statusLines: string[], diffLines: number) {
    const preview = statusLines.slice(0, 10).join(', ');
    super(
      `DIRTY_EXTERNAL_APP: external-apps checkout at ${repoPath} is dirty ` +
        `(${statusLines.length} status line(s), ${diffLines} diff line(s))` +
        (preview ? `: ${preview}` : '')
    );
    this.name = 'DirtyExternalAppError';
    this.repoPath = repoPath;
    this.statusLines = statusLines;
    this.diffLines = diffLines;
  }
}

const VALID_TIERS = new Set<ManifestTier>(['core', 'complex']);
const VALID_PLATFORMS = new Set<ManifestPlatform>(['rn', 'expo', 'swiftui']);
const VALID_FRAMEWORKS = new Set<ManifestFramework>(['react-native', 'swiftui']);
const VALID_ACTIONS = new Set<ManifestInteractionStep['action']>([
  'tap',
  'type',
  'scroll',
  'navigate',
  'back',
  'wait',
]);
const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ManifestValidationError(`Field "${fieldPath}" must be a non-empty string`);
  }
  return value.trim();
}

function deriveRepoDirFromUrl(repoUrl: string): string {
  const cleaned = repoUrl.replace(/\/+$/, '').replace(/\.git$/i, '');
  const lastSegment = cleaned.split('/').pop() || 'repo';
  return `external-apps/${lastSegment}`;
}

function validateInteractionSteps(
  raw: unknown,
  appId: string
): ManifestInteractionStep[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new ManifestValidationError(
      `App "${appId}": "interactionSteps" must be an array when provided`
    );
  }
  return raw.map((step, idx) => {
    if (!isRecord(step)) {
      throw new ManifestValidationError(
        `App "${appId}": interactionSteps[${idx}] must be an object`
      );
    }
    const name = assertNonEmptyString(step.name, `apps[${appId}].interactionSteps[${idx}].name`);
    const action = assertNonEmptyString(
      step.action,
      `apps[${appId}].interactionSteps[${idx}].action`
    ) as ManifestInteractionStep['action'];
    if (!VALID_ACTIONS.has(action)) {
      throw new ManifestValidationError(
        `App "${appId}": interactionSteps[${idx}].action "${action}" is invalid`
      );
    }
    return {
      name,
      action,
      ...(typeof step.target === 'string' ? { target: step.target } : {}),
      ...(typeof step.x === 'number' ? { x: step.x } : {}),
      ...(typeof step.y === 'number' ? { y: step.y } : {}),
      ...(typeof step.value === 'string' ? { value: step.value } : {}),
      ...(typeof step.durationMs === 'number' ? { durationMs: step.durationMs } : {}),
      ...(typeof step.captureBaseline === 'string'
        ? { captureBaseline: step.captureBaseline }
        : {}),
    };
  });
}

/**
 * Validates and normalizes an unknown JSON object as a Manifest v2 (`schemaVersion: 2`).
 */
export function validateManifestV2(data: unknown): BenchmarkManifestV2 {
  if (!isRecord(data)) {
    throw new ManifestValidationError('Manifest root must be a JSON object');
  }
  if (data.schemaVersion !== 2) {
    throw new ManifestValidationError(
      `Unsupported manifest schemaVersion: expected 2, received ${JSON.stringify(data.schemaVersion)}`
    );
  }

  if (!isRecord(data.simulator)) {
    throw new ManifestValidationError('Manifest must define a "simulator" object');
  }
  const sim = data.simulator;
  const simulator: ManifestSimulatorConfig = {
    name: assertNonEmptyString(sim.name, 'simulator.name'),
    udid: assertNonEmptyString(sim.udid, 'simulator.udid'),
    runtime: assertNonEmptyString(sim.runtime, 'simulator.runtime'),
    width: typeof sim.width === 'number' && sim.width > 0 ? sim.width : NaN,
    height: typeof sim.height === 'number' && sim.height > 0 ? sim.height : NaN,
    scale: typeof sim.scale === 'number' && sim.scale > 0 ? sim.scale : NaN,
  };
  if (!Number.isFinite(simulator.width) || !Number.isFinite(simulator.height) || !Number.isFinite(simulator.scale)) {
    throw new ManifestValidationError('simulator.width, height, and scale must be positive numbers');
  }

  if (!Array.isArray(data.apps) || data.apps.length === 0) {
    throw new ManifestValidationError('Manifest "apps" must be a non-empty array');
  }

  const seenIds = new Set<string>();
  const apps: ManifestAppV2[] = data.apps.map((rawApp, idx) => {
    if (!isRecord(rawApp)) {
      throw new ManifestValidationError(`apps[${idx}] must be an object`);
    }
    const id = assertNonEmptyString(rawApp.id, `apps[${idx}].id`);
    if (seenIds.has(id)) {
      throw new ManifestValidationError(`Duplicate app id "${id}" in manifest`);
    }
    seenIds.add(id);

    const name = assertNonEmptyString(rawApp.name, `apps[${id}].name`);
    const tier = assertNonEmptyString(rawApp.tier, `apps[${id}].tier`) as ManifestTier;
    if (!VALID_TIERS.has(tier)) {
      throw new ManifestValidationError(
        `App "${id}": tier must be "core" or "complex", received "${tier}"`
      );
    }

    const platform = assertNonEmptyString(
      rawApp.platform,
      `apps[${id}].platform`
    ) as ManifestPlatform;
    if (!VALID_PLATFORMS.has(platform)) {
      throw new ManifestValidationError(
        `App "${id}": platform must be "rn", "expo", or "swiftui", received "${platform}"`
      );
    }

    const expectedFramework: ManifestFramework =
      platform === 'swiftui' ? 'swiftui' : 'react-native';
    const framework =
      rawApp.framework !== undefined
        ? (assertNonEmptyString(rawApp.framework, `apps[${id}].framework`) as ManifestFramework)
        : expectedFramework;
    if (!VALID_FRAMEWORKS.has(framework) || framework !== expectedFramework) {
      throw new ManifestValidationError(
        `App "${id}": framework "${framework}" is inconsistent with platform "${platform}"`
      );
    }

    const repoUrl = assertNonEmptyString(rawApp.repoUrl, `apps[${id}].repoUrl`);
    const commitSha = assertNonEmptyString(rawApp.commitSha, `apps[${id}].commitSha`);
    if (!HEX_SHA_RE.test(commitSha)) {
      throw new ManifestValidationError(
        `App "${id}": commitSha "${commitSha}" must be a valid git commit hash`
      );
    }

    const subdir = assertNonEmptyString(rawApp.subdir, `apps[${id}].subdir`);
    const entry = assertNonEmptyString(rawApp.entry, `apps[${id}].entry`);
    const baselineDir = assertNonEmptyString(rawApp.baselineDir, `apps[${id}].baselineDir`);

    if (baselineDir.startsWith('.omo/') || baselineDir.includes('/.omo/')) {
      throw new ManifestValidationError(
        `App "${id}": baselineDir must live under committed benchmarks/baselines/, not .omo/ ("${baselineDir}")`
      );
    }
    if (!baselineDir.startsWith('benchmarks/baselines/')) {
      throw new ManifestValidationError(
        `App "${id}": baselineDir must start with "benchmarks/baselines/", received "${baselineDir}"`
      );
    }

    const baselinePng =
      rawApp.baselinePng !== undefined
        ? assertNonEmptyString(rawApp.baselinePng, `apps[${id}].baselinePng`)
        : `${baselineDir}/initial.png`;
    if (baselinePng.startsWith('.omo/') || baselinePng.includes('/.omo/')) {
      throw new ManifestValidationError(
        `App "${id}": baselinePng must not point into .omo/ ("${baselinePng}")`
      );
    }

    const repoDir =
      typeof rawApp.repoDir === 'string' && rawApp.repoDir.trim().length > 0
        ? rawApp.repoDir.trim()
        : deriveRepoDirFromUrl(repoUrl);
    const appDir =
      typeof rawApp.appDir === 'string' && rawApp.appDir.trim().length > 0
        ? rawApp.appDir.trim()
        : subdir === '.'
          ? repoDir
          : `${repoDir}/${subdir}`;

    const networkReplayFixture =
      rawApp.networkReplayFixture !== undefined
        ? assertNonEmptyString(rawApp.networkReplayFixture, `apps[${id}].networkReplayFixture`)
        : undefined;
    const interactionSteps = validateInteractionSteps(rawApp.interactionSteps, id);

    return {
      id,
      name,
      tier,
      platform,
      framework,
      repoUrl,
      commitSha,
      repoDir,
      subdir,
      appDir,
      entry,
      baselineDir,
      baselinePng,
      ...(typeof rawApp.license === 'string' ? { license: rawApp.license } : {}),
      ...(networkReplayFixture ? { networkReplayFixture } : {}),
      ...(interactionSteps ? { interactionSteps } : {}),
    };
  });

  return {
    schemaVersion: 2,
    simulator,
    apps,
  };
}

/**
 * Loads and validates `benchmarks/external-apps-manifest.json` from disk.
 */
export function loadBenchmarkManifest(manifestPath?: string): BenchmarkManifestV2 {
  const resolvedPath =
    manifestPath ?? path.join(resolvePackageRoot(), 'benchmarks', 'external-apps-manifest.json');
  const raw = fs.readFileSync(resolvedPath, 'utf8');
  return validateManifestV2(JSON.parse(raw));
}

/**
 * Resolves the absolute baseline PNG path for an app under `benchmarks/baselines/<id>/`.
 */
export function resolveBaselinePngPath(
  repoRoot: string,
  app: ManifestAppV2,
  screenFilename = 'initial.png'
): string {
  if (screenFilename === 'initial.png' && app.baselinePng) {
    return path.join(repoRoot, app.baselinePng);
  }
  return path.join(repoRoot, app.baselineDir, screenFilename);
}

/**
 * Resolves the directory containing `external-apps/`.
 * In a git worktree where gitignored `external-apps/` lives in the primary checkout,
 * falls back cleanly to the primary checkout's `external-apps/` directory.
 */
export function resolveExternalAppsRoot(repoRoot: string = resolvePackageRoot()): string {
  const localExternal = path.join(repoRoot, 'external-apps');
  if (fs.existsSync(localExternal)) {
    return repoRoot;
  }

  try {
    const commonDirProc = Bun.spawnSync(
      ['git', '-C', repoRoot, 'rev-parse', '--git-common-dir'],
      { stdout: 'pipe', stderr: 'pipe' }
    );
    if (commonDirProc.exitCode === 0) {
      const commonDirRaw = new TextDecoder().decode(commonDirProc.stdout).trim();
      if (commonDirRaw) {
        const commonDirAbs = path.resolve(repoRoot, commonDirRaw);
        const mainRepoRoot = path.dirname(commonDirAbs);
        if (fs.existsSync(path.join(mainRepoRoot, 'external-apps'))) {
          return mainRepoRoot;
        }
      }
    }
  } catch {
    // Fall through to repoRoot
  }

  return repoRoot;
}

const MACOS_CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
];

const LINUX_CHROME_BINS = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];

const LINUX_CHROME_PATHS = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
];

const WINDOWS_CHROME_BINS = ['chrome', 'msedge', 'chromium'];

function getWindowsChromePaths(env: Record<string, string | undefined>): string[] {
  const progFiles = env.PROGRAMFILES || env.ProgramFiles || 'C:\\Program Files';
  const progFilesX86 =
    env['PROGRAMFILES(X86)'] || env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = env.LOCALAPPDATA || env.LocalAppData;
  const out = [
    path.win32.join(progFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.win32.join(progFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.win32.join(progFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.win32.join(progFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ];
  if (localAppData) {
    out.push(
      path.win32.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(localAppData, 'Chromium', 'Application', 'chrome.exe'),
    );
  }
  return out;
}

function defaultWhichSync(bin: string): string | null {
  try {
    return Bun.which(bin);
  } catch {
    return null;
  }
}

/**
 * Resolves a Chrome/Chromium executable path in priority order:
 *   1. `process.env.CHROME_BIN` (fails loudly with clear diagnostic if set to an invalid path)
 *   2. macOS standard Chrome/Chromium application bundles
 *   3. Linux/PATH `chromium`, `chromium-browser`, `google-chrome` binaries
 */
export function resolveChromeBinary(options: ChromeBinaryResolutionOptions = {}): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const existsSync = options.existsSync ?? fs.existsSync;
  const whichSync = options.whichSync ?? defaultWhichSync;

  const envChrome = env.CHROME_BIN?.trim();
  if (envChrome) {
    if (existsSync(envChrome)) {
      return envChrome;
    }
    throw new ChromeBinaryNotFoundError(
      `CHROME_BIN is set to "${envChrome}", but no executable exists at that path. ` +
        `Please set CHROME_BIN to a valid Chrome/Chromium binary or unset it to use auto-discovery.`,
      [envChrome],
      envChrome
    );
  }

  const searched: string[] = [];

  if (platform === 'darwin') {
    for (const candidate of MACOS_CHROME_CANDIDATES) {
      searched.push(candidate);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  } else if (platform === 'win32') {
    for (const bin of WINDOWS_CHROME_BINS) {
      searched.push(bin);
      const resolved = whichSync(bin);
      if (resolved && existsSync(resolved)) {
        return resolved;
      }
    }
    for (const candidate of getWindowsChromePaths(env)) {
      searched.push(candidate);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }

  for (const bin of LINUX_CHROME_BINS) {
    searched.push(bin);
    const resolved = whichSync(bin);
    if (resolved && existsSync(resolved)) {
      return resolved;
    }
  }

  for (const candidate of LINUX_CHROME_PATHS) {
    searched.push(candidate);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  if (platform !== 'darwin') {
    for (const candidate of MACOS_CHROME_CANDIDATES) {
      searched.push(candidate);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }

  throw new ChromeBinaryNotFoundError(
    `Unable to locate a Chrome/Chromium binary. Searched: ${searched.join(', ')}. ` +
      `Install Chrome/Chromium or set CHROME_BIN=/path/to/chrome.`,
    searched
  );
}

/**
 * Audits a git repository under `external-apps/` to verify `git status --porcelain`
 * and `git diff` are completely empty (`0-line git diff`).
 */
export function auditExternalAppGitClean(repoPath: string): ExternalRepoGitAudit {
  const repoName = path.basename(repoPath);
  if (!fs.existsSync(repoPath)) {
    throw new Error(`External app repository does not exist: ${repoPath}`);
  }

  const statusProc = Bun.spawnSync(['git', '-C', repoPath, 'status', '--porcelain'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (statusProc.exitCode !== 0) {
    const err = new TextDecoder().decode(statusProc.stderr).trim();
    throw new Error(`git status --porcelain failed in ${repoPath}: ${err}`);
  }
  const statusOut = new TextDecoder().decode(statusProc.stdout).trim();
  const statusLines = statusOut ? statusOut.split('\n') : [];

  const diffProc = Bun.spawnSync(['git', '-C', repoPath, 'diff'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (diffProc.exitCode !== 0) {
    const err = new TextDecoder().decode(diffProc.stderr).trim();
    throw new Error(`git diff failed in ${repoPath}: ${err}`);
  }
  const diffOut = new TextDecoder().decode(diffProc.stdout).trim();
  const diffLines = diffOut ? diffOut.split('\n').length : 0;

  return {
    repo: repoName,
    repoPath,
    clean: statusLines.length === 0 && diffLines === 0,
    statusLines,
    diffLines,
  };
}

/**
 * Throws `DirtyExternalAppError` (`DIRTY_EXTERNAL_APP`) if `repoPath` has any
 * modified, staged, or untracked files.
 */
export function assertExternalAppGitClean(repoPath: string): ExternalRepoGitAudit {
  const audit = auditExternalAppGitClean(repoPath);
  if (!audit.clean) {
    throw new DirtyExternalAppError(repoPath, audit.statusLines, audit.diffLines);
  }
  return audit;
}
