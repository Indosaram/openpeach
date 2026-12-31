/**
 * Kotlin/Wasm Compiler Capability Probe & Android Module Compilation Orchestrator.
 *
 * Validates `AndroidManifest.xml` and Gradle / Version Catalog / Compose BOM closure
 * first via `manifest-gradle.ts`, compiles to Kotlin/Wasm when the local toolchain
 * supports it, or cleanly falls back to `AndroidJvmWorker` while attaching and
 * driving an `AndroidActivityLifecycle` instance!
 */

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { NativeCompositorBackendName } from '../../core/src/compositor-ffi.ts';
import {
  OP_HOST_MODULE,
  OP_IDIOM,
  OP_ORIENTATION,
  OP_SCREEN_METRICS,
  OP_STATUS,
  OP_STYLE,
  OP_TEXT_METRICS,
} from '../../core/src/scene-commit-format.ts';
import { measureText, type SceneNode } from '../../core/src/scene.ts';
import {
  decodeComposeOpcmV21Frame,
  renderComposeOpcmNative,
  type ComposeOpcmNativeRenderOptions,
  type ComposeOpcmNativeRenderResult,
  type DecodedComposeOpcmV21Frame,
  type DecodedOpcmV21Commit,
} from './compose-opcm-decoder.ts';
import {
  AndroidJvmWorker,
  type AndroidCompileAndReloadResult,
  type AndroidJvmWorkerOptions,
} from './jvm-worker.ts';
import {
  AndroidActivityLifecycle,
  type AndroidConfiguration,
} from './lifecycle.ts';
import {
  parseAndroidManifest,
  parseAndroidResources,
  parseGradleAndCatalog,
  parseGradleSettingsIncludes,
  resolveAndroidComponentFqcn,
  resolveLaunchActivity,
  type AndroidManifestActivity,
  type AndroidManifestActivityAlias,
  type AndroidManifestDiagnostic,
  type GradleDiagnostic,
  type ParsedAndroidManifest,
  type ParsedAndroidResources,
  type ParsedGradleProject,
} from './manifest-gradle.ts';

export interface ProbeKotlinWasmOptions {
  projectDir?: string;
  kotlincBin?: string;
  /** Optional custom process runner for deterministic unit testing. */
  spawnSyncFn?: typeof spawnSync;
}

export interface KotlinWasmCapability {
  kotlincAvailable: boolean;
  kotlincVersion: string | null;
  kotlincPath: string | null;
  gradleWrapperPath: string | null;
  wasmStdlibFound: boolean;
  wasmTargetConfigured: boolean;
  wasmTarget: 'wasmWasi' | 'wasmJs' | null;
  gradleTask: string | null;
  wasmCompileAvailable: boolean;
  selectedBackend: 'kotlin-wasm' | 'jvm-worker';
  reason: string;
}

export interface CompileAndroidModuleOptions {
  projectDir: string;
  /** Optional explicit `--activity` component name (e.g. `.SettingsActivity` or FQCN). */
  activity?: string;
  /** Prefer Kotlin/Wasm compilation when available (default: `true`). */
  preferWasm?: boolean;
  /** Enforce Gradle validation diagnostics (default: `true`). */
  strictGradle?: boolean;
  /** Enforce closed shim-only Compose BOM closure instead of open Gradle capabilities (default: `false`). */
  strictComposeClosure?: boolean;
  /** When falling back to `AndroidJvmWorker`, execute `compileAndReload()` immediately (default: `true`). */
  executeWorker?: boolean;
  /** Optional initial runtime configuration for `AndroidActivityLifecycle`. */
  initialConfiguration?: Partial<AndroidConfiguration>;
  /** Optional `kotlinc` binary override. */
  kotlincBin?: string;
  /** Optional `java` binary override. */
  javaBin?: string;
  /** Optional cache root passed to `AndroidJvmWorker`. */
  cacheRoot?: string;
  /** Optional custom worker factory for testing. */
  workerFactory?: (opts: AndroidJvmWorkerOptions) => AndroidJvmWorker;
  /** Optional custom process runner for deterministic unit testing. */
  spawnSyncFn?: typeof spawnSync;
}

export type CompileAndroidModuleResult =
  | {
      ok: true;
      backend: 'kotlin-wasm' | 'jvm-worker';
      capability: KotlinWasmCapability;
      manifest: ParsedAndroidManifest | null;
      launchedActivity: AndroidManifestActivity | null;
      launchedAlias: AndroidManifestActivityAlias | null;
      gradle: ParsedGradleProject;
      resources: ParsedAndroidResources;
      lifecycle: AndroidActivityLifecycle;
      wasmOutputPath: string | null;
      worker: AndroidJvmWorker | null;
      workerResult: AndroidCompileAndReloadResult | null;
    }
  | {
      ok: false;
      phase: 'manifest' | 'activity' | 'gradle' | 'wasm-compile' | 'jvm-compile';
      error: string;
      code?: string;
      manifestDiagnostics?: AndroidManifestDiagnostic[];
      gradleDiagnostics?: GradleDiagnostic[];
      capability?: KotlinWasmCapability;
    };

function isExistingFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findManifestFile(projectDir: string): string | null {
  const candidates = [
    path.join(projectDir, 'app', 'src', 'main', 'AndroidManifest.xml'),
    path.join(projectDir, 'src', 'main', 'AndroidManifest.xml'),
    path.join(projectDir, 'AndroidManifest.xml'),
  ];
  for (const c of candidates) {
    if (isExistingFile(c)) return c;
  }
  return null;
}

function detectWasmStdlibNearKotlinc(kotlincPath: string | null): boolean {
  if (!kotlincPath) return false;
  try {
    const resolvedBin = fs.realpathSync(kotlincPath);
    const homeDir = path.dirname(path.dirname(resolvedBin));
    const libDirs = [
      path.join(homeDir, 'lib'),
      path.join(homeDir, 'libexec', 'lib'),
    ];
    for (const libDir of libDirs) {
      if (!fs.existsSync(libDir)) continue;
      for (const entry of fs.readdirSync(libDir)) {
        if (/kotlin-stdlib-wasm-(wasi|js).*\.klib$/i.test(entry)) {
          return true;
        }
      }
    }
  } catch {
    // Ignore filesystem errors
  }
  return false;
}

interface DetectedGradleWasmTarget {
  target: 'wasmWasi' | 'wasmJs';
  modulePrefix: string;
  moduleDir: string;
  gradleTask: string;
  buildFile: string;
}

function stripGradleCommentsForProbe(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

function detectGradleWasmTarget(projectDir: string | undefined): DetectedGradleWasmTarget | null {
  if (!projectDir) return null;
  const rootDir = path.resolve(projectDir);
  const included = parseGradleSettingsIncludes(rootDir);
  const candidates: Array<{ file: string; modulePrefix: string; moduleDir: string }> = [];
  const seen = new Set<string>();
  const addCandidate = (file: string, modulePrefix: string, moduleDir: string) => {
    const resolved = path.resolve(file);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    candidates.push({ file: resolved, modulePrefix, moduleDir });
  };
  for (const mod of included) {
    addCandidate(path.join(mod.dir, 'build.gradle.kts'), `${mod.modulePath}:`, mod.dir);
    addCandidate(path.join(mod.dir, 'build.gradle'), `${mod.modulePath}:`, mod.dir);
  }
  addCandidate(path.join(rootDir, 'app', 'build.gradle.kts'), ':app:', path.join(rootDir, 'app'));
  addCandidate(path.join(rootDir, 'app', 'build.gradle'), ':app:', path.join(rootDir, 'app'));
  addCandidate(path.join(rootDir, 'build.gradle.kts'), '', rootDir);
  addCandidate(path.join(rootDir, 'build.gradle'), '', rootDir);

  for (const cand of candidates) {
    if (!isExistingFile(cand.file)) continue;
    const text = stripGradleCommentsForProbe(fs.readFileSync(cand.file, 'utf8'));
    const hasWasmWasi = /\bwasmWasi\s*(?:\(|\{)/.test(text);
    const hasWasmJs = /\bwasmJs\s*(?:\(|\{)/.test(text);
    if (hasWasmWasi || hasWasmJs) {
      const target: 'wasmWasi' | 'wasmJs' = hasWasmWasi ? 'wasmWasi' : 'wasmJs';
      const taskName =
        target === 'wasmWasi'
          ? 'compileDevelopmentExecutableKotlinWasmWasi'
          : 'compileDevelopmentExecutableKotlinWasmJs';
      return {
        target,
        modulePrefix: cand.modulePrefix,
        moduleDir: cand.moduleDir,
        gradleTask: `${cand.modulePrefix}${taskName}`,
        buildFile: cand.file,
      };
    }
  }
  return null;
}

function locateCompiledWasmOutput(
  moduleDir: string,
  projectDir: string,
  target: 'wasmWasi' | 'wasmJs',
): string | null {
  const kotlinOutDir = path.join(
    moduleDir,
    'build',
    'compileSync',
    target,
    'main',
    'developmentExecutable',
    'kotlin',
  );
  const preferred = [
    path.join(kotlinOutDir, `${path.basename(projectDir)}.wasm`),
    path.join(kotlinOutDir, `${path.basename(moduleDir)}.wasm`),
  ];
  for (const cand of preferred) {
    if (isExistingFile(cand)) return cand;
  }
  try {
    if (fs.existsSync(kotlinOutDir) && fs.statSync(kotlinOutDir).isDirectory()) {
      for (const entry of fs.readdirSync(kotlinOutDir).sort((a, b) => a.localeCompare(b))) {
        if (entry.endsWith('.wasm')) {
          const full = path.join(kotlinOutDir, entry);
          if (isExistingFile(full)) return full;
        }
      }
    }
  } catch {
    // Ignore filesystem errors
  }
  return null;
}

/**
 * Probes local Kotlin/Wasm compiler capability (`kotlinc` version, Gradle wrapper,
 * and Kotlin/Wasm klib/target libraries) and selects `'kotlin-wasm'` vs `'jvm-worker'`.
 */
function quoteWinCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error('Invalid control character in command argument');
  }
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function resolveSpawnSyncTarget(
  bin: string,
  args: string[],
  customRunner: boolean,
): { bin: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (process.platform !== 'win32' || customRunner) {
    return { bin, args };
  }
  const resolved =
    (typeof Bun !== 'undefined' ? Bun.which(bin) : null) ??
    (typeof Bun !== 'undefined' && !/\.(?:exe|bat|cmd)$/i.test(bin)
      ? Bun.which(`${bin}.bat`) ?? Bun.which(`${bin}.cmd`)
      : null);
  const target = resolved ?? bin;
  if (/\.(?:bat|cmd)$/i.test(target)) {
    const cmdLine = `"${[quoteWinCmdArg(target), ...args.map(quoteWinCmdArg)].join(' ')}"`;
    return {
      bin: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', cmdLine],
      windowsVerbatimArguments: true,
    };
  }
  return { bin: target, args };
}

export function probeKotlinWasmCapability(
  options: ProbeKotlinWasmOptions = {},
): KotlinWasmCapability {
  const kotlincBin = options.kotlincBin ?? 'kotlinc';
  const runner = options.spawnSyncFn ?? spawnSync;
  const customRunner = options.spawnSyncFn !== undefined;

  let kotlincAvailable = false;
  let kotlincVersion: string | null = null;
  let kotlincPath: string | null = null;

  const verTarget = resolveSpawnSyncTarget(kotlincBin, ['-version'], customRunner);
  const verProc: SpawnSyncReturns<string> = runner(verTarget.bin, verTarget.args, {
    encoding: 'utf8',
    timeout: 10_000,
    ...(verTarget.windowsVerbatimArguments
      ? { windowsVerbatimArguments: true, windowsHide: true }
      : {}),
  });
  const combinedVer = `${verProc.stdout ?? ''}\n${verProc.stderr ?? ''}`;
  const verMatch = /kotlinc(?:-[a-z]+)?\s+(\d+\.\d+\.\d+)/i.exec(combinedVer);
  if (!verProc.error && verProc.status === 0 && verMatch) {
    kotlincAvailable = true;
    kotlincVersion = verMatch[1]!;
  }

  if (kotlincAvailable) {
    if (path.isAbsolute(kotlincBin) && isExistingFile(kotlincBin)) {
      kotlincPath = kotlincBin;
    } else if (!customRunner && typeof Bun !== 'undefined') {
      kotlincPath =
        Bun.which(kotlincBin) ??
        (process.platform === 'win32'
          ? Bun.which(`${kotlincBin}.bat`) ?? Bun.which(`${kotlincBin}.cmd`)
          : null);
    } else {
      const whichBin = process.platform === 'win32' ? 'where' : 'which';
      const whichProc = runner(whichBin, [kotlincBin], { encoding: 'utf8', timeout: 3_000 });
      if (!whichProc.error && whichProc.status === 0) {
        const resolved = (whichProc.stdout ?? '').trim().split(/\r?\n/)[0]?.trim();
        if (resolved) kotlincPath = resolved;
      }
    }
  }

  let gradleWrapperPath: string | null = null;
  if (options.projectDir) {
    const resolvedProj = path.resolve(options.projectDir);
    const wrapperNames = process.platform === 'win32' ? ['gradlew.bat', 'gradlew'] : ['gradlew'];
    for (const wrapperName of wrapperNames) {
      const gradlew = path.join(resolvedProj, wrapperName);
      if (isExistingFile(gradlew)) {
        gradleWrapperPath = gradlew;
        break;
      }
    }
  }

  const wasmStdlibFound = detectWasmStdlibNearKotlinc(kotlincPath);
  const detectedWasmTarget = detectGradleWasmTarget(options.projectDir);
  const wasmTargetConfigured = detectedWasmTarget !== null;
  // Align with compileAndroidModule's supported Kotlin/Wasm compile path (Gradle wrapper + configured wasm target)
  const wasmCompileAvailable = gradleWrapperPath !== null && wasmTargetConfigured;

  const selectedBackend = wasmCompileAvailable ? 'kotlin-wasm' : 'jvm-worker';
  const reason = wasmCompileAvailable
    ? `Kotlin/Wasm compilation available (Gradle ${detectedWasmTarget!.target} task ${detectedWasmTarget!.gradleTask}).`
    : kotlincAvailable
      ? `kotlinc ${kotlincVersion} found${wasmStdlibFound ? ' with wasm stdlib klib' : ''}, but no Gradle wrapper + wasmWasi/wasmJs target configured; falling back to AndroidJvmWorker.`
      : 'Kotlin/Wasm toolchain unavailable; falling back to AndroidJvmWorker.';

  return {
    kotlincAvailable,
    kotlincVersion,
    kotlincPath,
    gradleWrapperPath,
    wasmStdlibFound,
    wasmTargetConfigured,
    wasmTarget: detectedWasmTarget?.target ?? null,
    gradleTask: detectedWasmTarget?.gradleTask ?? null,
    wasmCompileAvailable,
    selectedBackend,
    reason,
  };
}

/**
 * Validates AndroidManifest.xml + Gradle/TOML/BOM closure via `manifest-gradle.ts`,
 * initializes `AndroidActivityLifecycle`, and compiles via Kotlin/Wasm when available
 * or cleanly falls back to `AndroidJvmWorker`.
 */
export async function compileAndroidModule(
  options: CompileAndroidModuleOptions,
): Promise<CompileAndroidModuleResult> {
  const projectDir = path.resolve(options.projectDir);
  const strictGradle = options.strictGradle ?? true;
  const preferWasm = options.preferWasm ?? true;
  const executeWorker = options.executeWorker ?? true;

  // 1. Validate AndroidManifest.xml syntax & unsupported directives (if present)
  const manifestPath = findManifestFile(projectDir);
  let manifest: ParsedAndroidManifest | null = null;
  let launchedActivity: AndroidManifestActivity | null = null;
  let launchedAlias: AndroidManifestActivityAlias | null = null;
  let launchedFqcn: string | null = null;

  if (manifestPath) {
    const xml = fs.readFileSync(manifestPath, 'utf8');
    manifest = parseAndroidManifest(xml, manifestPath);
    if (!manifest.ok) {
      return {
        ok: false,
        phase: 'manifest',
        code: manifest.errors[0]?.code,
        error: manifest.errors.map((e) => e.message).join('\n'),
        manifestDiagnostics: manifest.errors,
      };
    }
  }

  // 2. Validate Gradle + Version Catalog + Compose BOM BEFORE resolving launch activity
  //    so AGP 8+ `namespace` is available as `packageOverride`.
  const gradle = parseGradleAndCatalog(projectDir, {
    strictComposeClosure: options.strictComposeClosure ?? false,
  });
  if (strictGradle && !gradle.ok) {
    return {
      ok: false,
      phase: 'gradle',
      code: gradle.diagnostics[0]?.kind,
      error: gradle.diagnostics.map((d) => d.message).join('\n'),
      gradleDiagnostics: gradle.diagnostics,
    };
  }

  // 3. Resolve launch Activity using effective package (manifest package or Gradle namespace)
  if (manifest) {
    const effectivePkg = manifest.packageName || gradle.namespace || '';
    const launchRes = resolveLaunchActivity(manifest, options.activity, gradle.namespace ?? undefined);
    if (!launchRes.ok) {
      return {
        ok: false,
        phase: 'activity',
        code: launchRes.code,
        error: launchRes.error,
      };
    }
    launchedActivity = launchRes.activity;
    launchedAlias = launchRes.alias;
    const entry = launchRes.alias ?? launchRes.activity;
    launchedFqcn = resolveAndroidComponentFqcn(entry.name, effectivePkg);
  }

  // 4. Parse Android light/night resources
  const resources = parseAndroidResources(projectDir);

  // 5. Attach & cold-start AndroidActivityLifecycle
  const targetSdk = gradle.targetSdk ?? manifest?.targetSdkVersion ?? 35;
  const lifecycle = new AndroidActivityLifecycle({
    activityName: launchedFqcn ?? launchedActivity?.fqcn ?? `${gradle.namespace ?? 'app'}.MainActivity`,
    configChanges: launchedActivity?.configChanges ?? [],
    initialConfiguration: {
      sdkInt: targetSdk,
      ...options.initialConfiguration,
    },
  });
  lifecycle.coldStart();

  // 6. Probe Kotlin/Wasm capability
  const capability = probeKotlinWasmCapability({
    projectDir,
    kotlincBin: options.kotlincBin,
    spawnSyncFn: options.spawnSyncFn,
  });
  const detectedWasmTarget = detectGradleWasmTarget(projectDir);

  if (
    preferWasm &&
    capability.wasmCompileAvailable &&
    capability.gradleWrapperPath &&
    detectedWasmTarget
  ) {
    const runner = options.spawnSyncFn ?? spawnSync;
    const gradleTarget = resolveSpawnSyncTarget(
      capability.gradleWrapperPath,
      [detectedWasmTarget.gradleTask],
      options.spawnSyncFn !== undefined,
    );
    const proc = runner(gradleTarget.bin, gradleTarget.args, {
      cwd: projectDir,
      encoding: 'utf8',
      timeout: 120_000,
      ...(gradleTarget.windowsVerbatimArguments
        ? { windowsVerbatimArguments: true, windowsHide: true }
        : {}),
    });
    if (proc.error || proc.status !== 0) {
      return {
        ok: false,
        phase: 'wasm-compile',
        code: 'WASM_COMPILE_FAILED',
        error: proc.error
          ? `Kotlin/Wasm Gradle invocation failed: ${proc.error.message}`
          : `Kotlin/Wasm compilation failed with exit code ${proc.status}: ${(proc.stderr ?? '').trim()}`,
        capability,
      };
    }

    const wasmOutputPath = locateCompiledWasmOutput(
      detectedWasmTarget.moduleDir,
      projectDir,
      detectedWasmTarget.target,
    );

    return {
      ok: true,
      backend: 'kotlin-wasm',
      capability,
      manifest,
      launchedActivity,
      launchedAlias,
      gradle,
      resources,
      lifecycle,
      wasmOutputPath,
      worker: null,
      workerResult: null,
    };
  }

  // 6. Clean fallback to AndroidJvmWorker with attached AndroidActivityLifecycle
  const workerOpts: AndroidJvmWorkerOptions = {
    projectDir,
    cacheRoot: options.cacheRoot,
    kotlincBin: options.kotlincBin,
    javaBin: options.javaBin,
  };
  const worker = options.workerFactory ? options.workerFactory(workerOpts) : new AndroidJvmWorker(workerOpts);

  let workerResult: AndroidCompileAndReloadResult | null = null;
  if (executeWorker) {
    workerResult = await worker.compileAndReload();
    if (!workerResult.ok) {
      await worker.stop();
      return {
        ok: false,
        phase: 'jvm-compile',
        error: workerResult.error,
        capability,
      };
    }
  }

  return {
    ok: true,
    backend: 'jvm-worker',
    capability,
    manifest,
    launchedActivity,
    launchedAlias,
    gradle,
    resources,
    lifecycle,
    wasmOutputPath: null,
    worker,
    workerResult,
  };
}

// ============================================================================
// Kotlin/Compose WebAssembly OPCM v2.1 Runtime Instantiation & Browser Bundle
// ============================================================================

export interface ComposeWasmInputEvent {
  readonly kind: 'tap' | 'touch' | 'key' | 'text' | 'scroll';
  readonly x?: number;
  readonly y?: number;
  readonly deltaY?: number;
  readonly keyCode?: number;
  readonly phase?: number;
  readonly text?: string;
}

export interface ComposeWasmLogEntry {
  readonly level: number;
  readonly message: string;
}

export interface ComposeWasmCommittedFrame {
  readonly rawBytes: Uint8Array;
  readonly decoded: DecodedComposeOpcmV21Frame;
  readonly scene: SceneNode;
}

export interface InstantiateComposeWasmOptions {
  readonly width?: number;
  readonly height?: number;
  readonly scale?: number;
  readonly backend?: NativeCompositorBackendName | 'auto';
  readonly images?: ReadonlyMap<number, Uint8Array> | Readonly<Record<number, Uint8Array>>;
  readonly memory?: WebAssembly.Memory;
  readonly onCommit?: (
    commit: DecodedOpcmV21Commit,
    scene: SceneNode,
    rawBytes: Uint8Array
  ) => void;
  readonly onLog?: (level: number, message: string) => void;
  readonly extraImports?: WebAssembly.Imports;
}

export interface ComposeWasmInstance {
  readonly instance: WebAssembly.Instance;
  readonly exports: WebAssembly.Exports;
  readonly memory: WebAssembly.Memory | null;
  readonly logs: readonly ComposeWasmLogEntry[];
  enqueueInput(event: ComposeWasmInputEvent): void;
  getLastCommit(): ComposeWasmCommittedFrame | null;
  getCommitCount(): number;
  renderLastFrame(opts?: ComposeOpcmNativeRenderOptions): ComposeOpcmNativeRenderResult | null;
  tick(frameNumber?: number): number;
}

const MAX_WASM_LOG_ENTRIES = 2000;
const WASM_INPUT_RECORD_BYTES = 32;

function inputKindCode(kind: ComposeWasmInputEvent['kind']): number {
  switch (kind) {
    case 'tap':
      return 1;
    case 'touch':
      return 2;
    case 'key':
      return 3;
    case 'text':
      return 4;
    case 'scroll':
      return 5;
  }
}

/**
 * Instantiates a Kotlin/Wasm Compose module with real OPCM v2.1 host imports
 * (`openpeach_host.op_commit_frame`, `op_commit`, `op_text_measure`, `op_log`,
 * `op_poll_input`, `op_clock_now`, `op_screen_metrics`), parses committed OPCM v2.1
 * buffers via `decodeComposeOpcmV21Frame`, and renders RGBA frames via OpenPeach's
 * native Skia / CanvasKit compositor.
 */
export async function instantiateComposeWasmModule(
  wasmBytes: Uint8Array | ArrayBuffer,
  options: InstantiateComposeWasmOptions = {}
): Promise<ComposeWasmInstance> {
  const width = Math.max(1, Math.round(options.width ?? 412));
  const height = Math.max(1, Math.round(options.height ?? 915));
  const scale = options.scale ?? 1.0;

  let wasmMemory: WebAssembly.Memory | null = options.memory ?? null;
  const logs: ComposeWasmLogEntry[] = [];
  const inputQueue: ComposeWasmInputEvent[] = [];
  let lastCommit: ComposeWasmCommittedFrame | null = null;
  let commitCount = 0;

  const decoder = new TextDecoder('utf-8');

  const getMemoryBuffer = (): ArrayBuffer | null => wasmMemory?.buffer ?? null;

  const handleCommitFrame = (ptr: number, len: number): number => {
    const buf = getMemoryBuffer();
    if (!buf) return OP_STATUS.UNAVAILABLE;
    const p = ptr >>> 0;
    const n = len >>> 0;
    if (n === 0 || p > buf.byteLength || n > buf.byteLength - p) {
      return OP_STATUS.INVALID;
    }
    const rawBytes = new Uint8Array(buf, p, n).slice();
    try {
      const decoded = decodeComposeOpcmV21Frame(rawBytes);
      lastCommit = { rawBytes, decoded, scene: decoded.scene };
      commitCount += 1;
      options.onCommit?.(decoded, decoded.scene, rawBytes);
      return OP_STATUS.OK;
    } catch {
      return OP_STATUS.INVALID;
    }
  };

  const handleTextMeasure = (
    textPtr: number,
    textLen: number,
    maxWidth: number,
    outMetricsPtr: number
  ): number => {
    const buf = getMemoryBuffer();
    if (!buf) return OP_STATUS.UNAVAILABLE;
    const tPtr = textPtr >>> 0;
    const tLen = textLen >>> 0;
    const outPtr = outMetricsPtr >>> 0;
    if (
      tPtr > buf.byteLength ||
      tLen > buf.byteLength - tPtr ||
      outPtr > buf.byteLength ||
      OP_TEXT_METRICS.SIZE > buf.byteLength - outPtr
    ) {
      return OP_STATUS.INVALID;
    }
    const text = tLen > 0 ? decoder.decode(new Uint8Array(buf, tPtr, tLen)) : '';
    const fontSize = 16;
    const measured = measureText(
      text,
      { fontSize },
      Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : Infinity
    );
    const view = new DataView(buf, outPtr, OP_TEXT_METRICS.SIZE);
    view.setFloat64(OP_TEXT_METRICS.OFFSET_WIDTH, measured.width, true);
    view.setFloat64(OP_TEXT_METRICS.OFFSET_HEIGHT, measured.height, true);
    view.setFloat64(OP_TEXT_METRICS.OFFSET_FIRST_BASELINE, fontSize * 0.85, true);
    view.setFloat64(OP_TEXT_METRICS.OFFSET_LAST_BASELINE, Math.max(0, measured.height - fontSize * 0.2), true);
    view.setUint32(OP_TEXT_METRICS.OFFSET_LINE_COUNT, measured.lines.length, true);
    view.setUint32(OP_TEXT_METRICS.OFFSET_TRUNCATED, 0, true);
    return OP_STATUS.OK;
  };

  const handleLog = (level: number, ptr: number, len: number): void => {
    const buf = getMemoryBuffer();
    let message = '';
    if (buf) {
      const p = ptr >>> 0;
      const n = len >>> 0;
      if (p <= buf.byteLength && n <= buf.byteLength - p) {
        message = decoder.decode(new Uint8Array(buf, p, n));
      }
    }
    if (logs.length < MAX_WASM_LOG_ENTRIES) {
      logs.push({ level: level | 0, message });
    }
    options.onLog?.(level | 0, message);
  };

  const handlePollInput = (outPtr: number, maxLen: number): number => {
    if (inputQueue.length === 0) return 0;
    const cap = maxLen >>> 0;
    if (cap < WASM_INPUT_RECORD_BYTES) {
      return OP_STATUS.BUFFER_TOO_SMALL;
    }
    const buf = getMemoryBuffer();
    if (!buf) return OP_STATUS.UNAVAILABLE;
    const p = outPtr >>> 0;
    if (p > buf.byteLength || WASM_INPUT_RECORD_BYTES > buf.byteLength - p) {
      return OP_STATUS.INVALID;
    }
    const ev = inputQueue.shift()!;
    const view = new DataView(buf, p, WASM_INPUT_RECORD_BYTES);
    view.setUint32(0, inputKindCode(ev.kind), true);
    view.setUint32(4, (ev.phase ?? ev.keyCode ?? 0) >>> 0, true);
    view.setFloat64(8, ev.x ?? 0, true);
    view.setFloat64(16, ev.y ?? 0, true);
    view.setFloat64(24, ev.deltaY ?? ev.keyCode ?? 0, true);
    return WASM_INPUT_RECORD_BYTES;
  };

  const handleScreenMetrics = (outPtr: number): number => {
    const buf = getMemoryBuffer();
    if (!buf) return OP_STATUS.UNAVAILABLE;
    const p = outPtr >>> 0;
    if (p > buf.byteLength || OP_SCREEN_METRICS.SIZE > buf.byteLength - p) {
      return OP_STATUS.INVALID;
    }
    const view = new DataView(buf, p, OP_SCREEN_METRICS.SIZE);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_WIDTH, width, true);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_HEIGHT, height, true);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_SCALE, scale, true);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_NATIVE_SCALE, scale, true);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_DISPLAY_CORNER_RADIUS, 0, true);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_SAFE_AREA_TOP, 0, true);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_SAFE_AREA_LEFT, 0, true);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_SAFE_AREA_BOTTOM, 0, true);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_SAFE_AREA_RIGHT, 0, true);
    view.setFloat64(OP_SCREEN_METRICS.OFFSET_STATUS_BAR_HEIGHT, 0, true);
    view.setUint32(OP_SCREEN_METRICS.OFFSET_MAXIMUM_FRAMES_PER_SECOND, 60, true);
    view.setUint32(OP_SCREEN_METRICS.OFFSET_IDIOM, OP_IDIOM.PHONE, true);
    view.setUint32(OP_SCREEN_METRICS.OFFSET_USER_INTERFACE_STYLE, OP_STYLE.LIGHT, true);
    view.setUint32(OP_SCREEN_METRICS.OFFSET_ORIENTATION, OP_ORIENTATION.PORTRAIT, true);
    return OP_STATUS.OK;
  };

  const hostModuleImports: WebAssembly.ModuleImports = {
    op_commit_frame: handleCommitFrame,
    op_commit: handleCommitFrame,
    op_text_measure: handleTextMeasure,
    op_log: handleLog,
    op_poll_input: handlePollInput,
    op_clock_now: () => performance.now() / 1000,
    op_screen_metrics: handleScreenMetrics,
    ...(options.memory ? { memory: options.memory } : {}),
    ...(options.extraImports?.[OP_HOST_MODULE] ?? {}),
  };

  const mergedImports: WebAssembly.Imports = {
    ...(options.extraImports ?? {}),
    [OP_HOST_MODULE]: hostModuleImports,
  };

  const rawBuffer =
    wasmBytes instanceof Uint8Array
      ? wasmBytes
      : new Uint8Array(wasmBytes);
  const { instance } = await WebAssembly.instantiate(rawBuffer, mergedImports);

  if (!wasmMemory && instance.exports.memory instanceof WebAssembly.Memory) {
    wasmMemory = instance.exports.memory;
  }

  return {
    instance,
    exports: instance.exports,
    get memory() {
      return wasmMemory;
    },
    get logs() {
      return logs;
    },
    enqueueInput(event: ComposeWasmInputEvent): void {
      inputQueue.push(event);
    },
    getLastCommit(): ComposeWasmCommittedFrame | null {
      return lastCommit;
    },
    getCommitCount(): number {
      return commitCount;
    },
    renderLastFrame(renderOpts: ComposeOpcmNativeRenderOptions = {}): ComposeOpcmNativeRenderResult | null {
      if (!lastCommit) return null;
      return renderComposeOpcmNative(lastCommit.rawBytes, width, height, {
        scale,
        backend: options.backend,
        images: options.images,
        ...renderOpts,
      });
    },
    tick(frameNumber = commitCount + 1): number {
      const exp = instance.exports as Record<string, unknown>;
      if (typeof exp.op_run_loop_tick === 'function') {
        return Number((exp.op_run_loop_tick as () => number)());
      }
      if (typeof exp.render_frame === 'function') {
        return Number((exp.render_frame as (n: number) => number)(frameNumber));
      }
      return 0;
    },
  };
}

export interface ComposeWasmBrowserBundle {
  readonly outputDir: string;
  readonly manifestPath: string;
  readonly wasmPath: string;
  readonly bootScriptPath: string;
  readonly commitProtocol: 'OPCM-v2';
  readonly fallbackJvmAvailable: boolean;
}

/**
 * Packages a Kotlin/Compose WebAssembly build (or minimal OPCM v2 Wasm stub when
 * invoked offline without Gradle Wasm artifacts) into a zero-server static bundle
 * consumed directly by OpenPeach's browser CanvasKit / WebGL compositor.
 */
export function buildComposeWasmBrowserBundle(options: {
  projectDir: string;
  outDir: string;
  compiledWasmPath?: string | null;
  appName?: string;
}): ComposeWasmBrowserBundle {
  const outDir = path.resolve(options.outDir);
  fs.mkdirSync(outDir, { recursive: true });

  const wasmDest = path.join(outDir, 'compose-app.wasm');
  if (options.compiledWasmPath && fs.existsSync(options.compiledWasmPath)) {
    fs.copyFileSync(options.compiledWasmPath, wasmDest);
  } else {
    // Valid minimal Wasm module header (magic + v1) tagged with compose.opcm.v2 custom section
    const encodeUleb = (val: number): number[] => {
      const out: number[] = [];
      let v = val >>> 0;
      do {
        let b = v & 0x7f;
        v >>>= 7;
        if (v !== 0) b |= 0x80;
        out.push(b);
      } while (v !== 0);
      return out;
    };
    const nameBytes = new TextEncoder().encode('openpeach.compose.opcm.v2');
    const payload = new TextEncoder().encode(
      JSON.stringify({ app: options.appName ?? path.basename(options.projectDir), protocol: 'OPCM-v2' })
    );
    const nameLenUleb = encodeUleb(nameBytes.length);
    const secBodyLen = nameLenUleb.length + nameBytes.length + payload.length;
    const secLenUleb = encodeUleb(secBodyLen);
    const wasmBytes = new Uint8Array(8 + 1 + secLenUleb.length + secBodyLen);
    let pos = 0;
    wasmBytes.set([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00], pos);
    pos += 8;
    wasmBytes[pos++] = 0x00;
    wasmBytes.set(secLenUleb, pos);
    pos += secLenUleb.length;
    wasmBytes.set(nameLenUleb, pos);
    pos += nameLenUleb.length;
    wasmBytes.set(nameBytes, pos);
    pos += nameBytes.length;
    wasmBytes.set(payload, pos);
    fs.writeFileSync(wasmDest, wasmBytes);
  }

  const manifestPath = path.join(outDir, 'compose-wasm.manifest.json');
  const bootScriptPath = path.join(outDir, 'compose-wasm-boot.js');
  const manifest = {
    version: '1.1',
    platform: 'android-compose-wasm',
    commitProtocol: 'OPCM-v2' as const,
    opcmVersion: '2.1',
    appName: options.appName ?? path.basename(options.projectDir),
    wasmFile: 'compose-app.wasm',
    wasmBytes: fs.statSync(wasmDest).size,
    hostImports: [
      'openpeach_host.op_commit_frame',
      'openpeach_host.op_text_measure',
      'openpeach_host.op_log',
      'openpeach_host.op_poll_input',
    ],
    zeroServer: true,
    fallbackJvmHost: 'robolectric',
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  fs.writeFileSync(
    bootScriptPath,
    `export async function bootComposeWasm(wasmUrl = './compose-app.wasm', options = {}) {
  const res = await fetch(wasmUrl);
  const bytes = await res.arrayBuffer();
  const extraImports = options.imports ?? (options.openpeach_host ? options : {});
  let memory = options.memory ?? null;
  const logs = [];
  const inputQueue = [];
  let lastCommit = null;
  const decoder = new TextDecoder('utf-8');

  const handleCommit = (ptr, len) => {
    if (!memory) return -1;
    const buf = memory.buffer;
    const p = ptr >>> 0;
    const n = len >>> 0;
    if (n < 24 || p > buf.byteLength || n > buf.byteLength - p) return -2;
    const raw = new Uint8Array(buf, p, n).slice();
    const view = new DataView(raw.buffer);
    if (view.getUint32(0, true) !== 0x4d43504f) return -2;
    lastCommit = {
      rawBytes: raw,
      versionMajor: view.getUint16(4, true),
      versionMinor: view.getUint16(6, true),
      opCount: view.getUint32(16, true),
      sequence: view.getUint32(20, true),
    };
    if (typeof options.onCommit === 'function') options.onCommit(lastCommit);
    return 0;
  };

  const host = {
    op_commit_frame: handleCommit,
    op_commit: handleCommit,
    op_text_measure: (textPtr, textLen, maxWidth, outPtr) => {
      if (!memory) return -1;
      const buf = memory.buffer;
      const p = textPtr >>> 0;
      const n = textLen >>> 0;
      const o = outPtr >>> 0;
      if (p > buf.byteLength || n > buf.byteLength - p || o + 40 > buf.byteLength) return -2;
      const text = n > 0 ? decoder.decode(new Uint8Array(buf, p, n)) : '';
      const estW = Math.min(maxWidth > 0 ? maxWidth : Infinity, text.length * 8.96);
      const view = new DataView(buf, o, 40);
      view.setFloat64(0, estW, true);
      view.setFloat64(8, 22, true);
      view.setFloat64(16, 13.6, true);
      view.setFloat64(24, 18.8, true);
      view.setUint32(32, 1, true);
      view.setUint32(36, 0, true);
      return 0;
    },
    op_log: (level, ptr, len) => {
      if (!memory) return;
      const p = ptr >>> 0;
      const n = len >>> 0;
      if (p <= memory.buffer.byteLength && n <= memory.buffer.byteLength - p) {
        const msg = decoder.decode(new Uint8Array(memory.buffer, p, n));
        logs.push({ level: level | 0, message: msg });
        if (typeof options.onLog === 'function') options.onLog(level | 0, msg);
      }
    },
    op_poll_input: (outPtr, maxLen) => {
      if (inputQueue.length === 0) return 0;
      if ((maxLen >>> 0) < 32) return -4;
      if (!memory || (outPtr >>> 0) + 32 > memory.buffer.byteLength) return -2;
      const ev = inputQueue.shift();
      const view = new DataView(memory.buffer, outPtr >>> 0, 32);
      const kinds = { tap: 1, touch: 2, key: 3, text: 4, scroll: 5 };
      view.setUint32(0, kinds[ev.kind] ?? 1, true);
      view.setUint32(4, (ev.phase ?? ev.keyCode ?? 0) >>> 0, true);
      view.setFloat64(8, ev.x ?? 0, true);
      view.setFloat64(16, ev.y ?? 0, true);
      view.setFloat64(24, ev.deltaY ?? ev.keyCode ?? 0, true);
      return 32;
    },
    op_clock_now: () => performance.now() / 1000,
    ...(extraImports.openpeach_host ?? {}),
  };

  const { instance } = await WebAssembly.instantiate(bytes, { ...extraImports, openpeach_host: host });
  if (!memory && instance.exports.memory instanceof WebAssembly.Memory) {
    memory = instance.exports.memory;
  }
  return {
    protocol: 'OPCM-v2',
    exports: instance.exports,
    instance,
    memory,
    enqueueInput: (ev) => inputQueue.push(ev),
    getLastCommit: () => lastCommit,
    getLogs: () => logs.slice(),
    tick: () => (typeof instance.exports.op_run_loop_tick === 'function' ? instance.exports.op_run_loop_tick() : 0),
  };
}
`
  );

  return {
    outputDir: outDir,
    manifestPath,
    wasmPath: wasmDest,
    bootScriptPath,
    commitProtocol: 'OPCM-v2',
    fallbackJvmAvailable: true,
  };
}
