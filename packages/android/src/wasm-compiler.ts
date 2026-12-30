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
  /** Enforce Gradle Compose closure checks (default: `true`). */
  strictGradle?: boolean;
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
  modulePrefix: '' | ':app:';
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
  const candidates: Array<{ file: string; modulePrefix: '' | ':app:'; moduleDir: string }> = [
    { file: path.join(rootDir, 'app', 'build.gradle.kts'), modulePrefix: ':app:', moduleDir: path.join(rootDir, 'app') },
    { file: path.join(rootDir, 'app', 'build.gradle'), modulePrefix: ':app:', moduleDir: path.join(rootDir, 'app') },
    { file: path.join(rootDir, 'build.gradle.kts'), modulePrefix: '', moduleDir: rootDir },
    { file: path.join(rootDir, 'build.gradle'), modulePrefix: '', moduleDir: rootDir },
  ];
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

  // 2. Validate Gradle + Version Catalog + Compose BOM closure BEFORE resolving launch activity
  //    so AGP 8+ `namespace` is available as `packageOverride`.
  const gradle = parseGradleAndCatalog(projectDir);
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
