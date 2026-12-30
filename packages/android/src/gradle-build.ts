import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolvePackageRoot } from '../../core/src/package-paths.ts';
import { runCommandAsync, type KotlincDiagnostic } from './jvm-worker.ts';

/** Robolectric (MIT) runs the real Android framework on a JVM: https://github.com/robolectric/robolectric/releases/tag/robolectric-4.16.1 */
export const ROBOLECTRIC_VERSION = '4.16.1';

/**
 * The JDK a framework level needs. Android 16's needs 21 (Robolectric 4.16.1, DefaultSdkProvider's knownSdks);
 * below it 17, the oldest the Android Gradle plugin 8 compiles an app with.
 */
const JDK_FOR_ANDROID_16 = { api: 36, jdk: 21 };
const JDK_BASELINE = 17;

export interface CmakeBuild {
  /** The project's CMakeLists.txt. */
  path: string;
  arguments: string[];
  cFlags: string[];
  cppFlags: string[];
  targets: string[];
}

export interface GradleExport {
  module: string;
  moduleDir: string;
  namespace: string;
  classpath: string[];
  minSdk: number | null;
  targetSdk: number | null;
  sdkDir: string;
  cmake: CmakeBuild | null;
  ndkBuild: string | null;
  /** Folders outside the Gradle project whose files its tasks read. */
  sourceDirs: string[];
}

export class GradleBuildError extends Error {
  readonly diagnostics: KotlincDiagnostic[];

  constructor(message: string, diagnostics: KotlincDiagnostic[] = []) {
    super(message);
    this.name = 'GradleBuildError';
    this.diagnostics = diagnostics;
  }
}

const APPLICATION_PLUGIN = /com\.android\.application|\bandroid\.application\b/;

/**
 * True when a directory is an Android app with its own Gradle wrapper, so its own build can produce the
 * classes, resources and generated files the app really ships with.
 */
export function isGradleApplication(projectDir: string): boolean {
  if (!fs.existsSync(path.join(projectDir, 'gradlew'))) return false;
  const modules = [projectDir];
  for (const entry of fs.readdirSync(projectDir, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.')) modules.push(path.join(projectDir, entry.name));
  }
  return modules.some((dir) =>
    ['build.gradle.kts', 'build.gradle'].some((name) => {
      const file = path.join(dir, name);
      return fs.existsSync(file) && APPLICATION_PLUGIN.test(fs.readFileSync(file, 'utf8'));
    })
  );
}

export function resolveAndroidHostDir(): string {
  return path.join(resolvePackageRoot(), 'kotlin', 'OpenPeachCompose', 'android-host');
}

/** The Android SDK the way the Android Gradle plugin finds it, then where Android Studio puts it. */
export function resolveAndroidSdk(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    env['ANDROID_HOME'],
    env['ANDROID_SDK_ROOT'],
    path.join(os.homedir(), 'Library', 'Android', 'sdk'),
    path.join(os.homedir(), 'Android', 'Sdk'),
  ];
  return candidates.find((dir): dir is string => Boolean(dir) && fs.existsSync(dir ?? '')) ?? null;
}

/** Reads compiler errors out of Gradle's output: Kotlin's `e: file:///A.kt:1:2 words` and javac's `A.java:1: error: words`. */
export function parseGradleDiagnostics(output: string): KotlincDiagnostic[] {
  const found: KotlincDiagnostic[] = [];
  for (const line of output.split(/\r?\n/)) {
    const kotlin = line.match(/^e: (?:file:\/\/)?(.+?):(\d+):(\d+):? (.+)$/);
    const java = kotlin ? null : line.match(/^(.+?\.java):(\d+): error: (.+)$/);
    const match = kotlin ?? java;
    if (!match) continue;
    found.push({
      file: kotlin ? decodedPath(match[1]!) : match[1]!,
      line: Number(match[2]),
      column: kotlin ? Number(match[3]) : 1,
      severity: 'error',
      message: (kotlin ? match[4] : match[3])!.trim(),
      phase: 'compile',
    });
  }
  return found;
}

/** Kotlin prints a file URL, but leaves a % that is part of a name as it is. */
function decodedPath(written: string): string {
  try {
    return decodeURI(written);
  } catch {
    return written;
  }
}

function gradleFailure(output: string, exitCode: number | null): GradleBuildError {
  const diagnostics = parseGradleDiagnostics(output);
  const first = diagnostics[0];
  if (first) return new GradleBuildError(`${first.file}:${first.line}:${first.column}: ${first.message}`, diagnostics);
  const reason = output.match(/\* What went wrong:\n([\s\S]*?)\n\n?\* Try:/)?.[1]?.trim();
  return new GradleBuildError(reason ?? `Gradle exited with ${exitCode}:\n${output.trim().split('\n').slice(-20).join('\n')}`);
}

/**
 * Runs the project's own wrapper with OpenPeach's init script. Only the tasks behind the app's debug classes
 * and resources run, which includes whatever the project generates for them.
 */
export async function buildWithGradle(options: {
  projectDir: string;
  cacheDir: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<GradleExport> {
  const { projectDir, cacheDir, timeoutMs, signal } = options;
  const exportFile = path.join(cacheDir, 'gradle-export.json');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.rmSync(exportFile, { force: true });
  const hostDir = resolveAndroidHostDir();
  const sdk = resolveAndroidSdk();
  const result = await runCommandAsync(
    'sh',
    [
      path.join(projectDir, 'gradlew'),
      '-p', projectDir,
      '--console=plain',
      '--init-script', path.join(hostDir, 'openpeach.init.gradle'),
      '--project-cache-dir', path.join(cacheDir, 'gradle'),
      `-Pkotlin.project.persistent.dir=${path.join(cacheDir, 'kotlin')}`,
      `-Dopenpeach.buildRoot=${path.join(cacheDir, 'build')}`,
      `-Dopenpeach.hostSources=${path.join(hostDir, 'java')}`,
      `-Dopenpeach.exportFile=${exportFile}`,
      `-Dopenpeach.robolectric=${ROBOLECTRIC_VERSION}`,
      'openpeachExport',
    ],
    timeoutMs,
    { cwd: projectDir, env: { ...process.env, ...(sdk ? { ANDROID_HOME: sdk } : {}) }, signal }
  );
  const output = `${result.stdout}\n${result.stderr}`;
  if (result.timedOut) throw new GradleBuildError(`Gradle timed out after ${timeoutMs}ms`);
  if (result.exitCode !== 0) throw gradleFailure(output, result.exitCode);
  return JSON.parse(fs.readFileSync(exportFile, 'utf8')) as GradleExport;
}

/** android.os.Build.VERSION_CODES: https://developer.android.com/reference/android/os/Build.VERSION_CODES */
const API_FOR_VERSION: Readonly<Record<string, number>> = {
  '9': 28, '10': 29, '11': 30, '12': 31, '13': 33, '14': 34, '15': 35, '16': 36,
};

/** The framework level to run: the device's own, but never below what the app installs on. */
export function frameworkApiFor(osVersion: string, minSdk: number | null): number {
  const device = API_FOR_VERSION[osVersion.split('.')[0] ?? ''];
  if (device === undefined) throw new Error(`No Android framework is known for version ${osVersion}`);
  return Math.max(device, minSdk ?? 0);
}

export function requiredJdk(api: number): number {
  return api >= JDK_FOR_ANDROID_16.api ? JDK_FOR_ANDROID_16.jdk : JDK_BASELINE;
}

function listJavaHomes(): string[] {
  const homes = [process.env['JAVA_HOME'] ?? ''];
  const parents = [
    '/Library/Java/JavaVirtualMachines',
    path.join(os.homedir(), 'Library/Java/JavaVirtualMachines'),
    '/opt/homebrew/opt',
    '/usr/local/opt',
    '/usr/lib/jvm',
  ];
  for (const parent of parents) {
    if (!fs.existsSync(parent)) continue;
    for (const name of fs.readdirSync(parent)) {
      if (!/jdk|java|temurin|zulu|corretto/i.test(name)) continue;
      homes.push(path.join(parent, name, 'Contents', 'Home'), path.join(parent, name));
    }
  }
  return homes.filter((home) => home !== '');
}

/** Finds a `java` of at least `version`: the one on PATH when it is new enough, else the oldest installed one that is. */
export async function findJava(version: number, preferred = 'java'): Promise<string> {
  const candidates = [preferred, ...listJavaHomes().map((home) => path.join(home, 'bin', 'java')).filter((bin) => fs.existsSync(bin))];
  const seen: Array<{ bin: string; major: number }> = [];
  for (const bin of candidates) {
    const said = await runCommandAsync(bin, ['-version'], 10_000).catch(() => null);
    const words = said?.stderr.match(/version "(?:1\.)?(\d+)/);
    if (!words) continue;
    const major = Number(words[1]);
    if (bin === preferred && major >= version) return bin;
    seen.push({ bin, major });
  }
  const usable = seen.filter((java) => java.major >= version).sort((a, b) => a.major - b.major)[0];
  if (!usable) throw new Error(`This app needs JDK ${version} or newer to run. Install one, or set JAVA_HOME to it.`);
  return usable.bin;
}
