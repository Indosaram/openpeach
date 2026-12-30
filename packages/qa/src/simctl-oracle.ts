/**
 * OpenPeach QA — Real Xcode iOS Simulator (`xcrun simctl`) Oracle Harness
 *
 * Automates real iOS Simulators via `xcrun simctl` using Bun APIs only
 * (`Bun.spawn` / `Bun.spawnSync` / `Bun.file` / `Bun.write`), decodes/encodes
 * PNGs directly with `canvaskit-wasm` (with strict `.delete()` cleanup), and
 * performs 1:1 RGBA8888 pixel-diff grading with C++ FFI (`nativeRgbaDiffCount`)
 * and diff heatmap PNG generation.
 */

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import CanvasKitInit, { type CanvasKit } from 'canvaskit-wasm';
import { compareRgbaBuffers } from './pixel-diff';

export interface SimDevice {
  udid: string;
  name: string;
  state: string;
  runtime: string;
  isAvailable: boolean;
  deviceTypeIdentifier?: string;
  dataPath?: string;
}

export interface StatusBarOverrideOptions {
  time?: string;
  batteryLevel?: number;
  wifiBars?: number;
  cellularBars?: number;
}

export interface DecodedRgbaImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface CapturedScreenshot {
  path: string;
  width: number;
  height: number;
  rgba: Uint8Array;
  png: Uint8Array;
}

export interface GradeParams {
  screenName: string;
  expectedPngPath?: string;
  expectedRgba?: Uint8Array;
  actualPngPath?: string;
  actualRgba?: Uint8Array;
  width?: number;
  height?: number;
  diffHeatmapOutPath: string;
  reportOutPath?: string;
  threshold?: number;
  maxDiffPercent?: number;
  ignoreTopPx?: number;
  ignoreBottomPx?: number;
}

export interface OracleGradeReport {
  screenName: string;
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  /** Pixels outside the ignore bands; the denominator of `diffPercent`. */
  gradedPixels: number;
  diffPercent: number;
  maxDiffPercent: number;
  threshold: number;
  passed: boolean;
  usedNative: boolean;
  expectedPngPath?: string;
  actualPngPath?: string;
  diffHeatmapOutPath: string;
  timestamp: string;
}

export interface MultiScreenOracleReport {
  allPassed: boolean;
  averageDiffPercent: number;
  maxObservedDiffPercent: number;
  results: OracleGradeReport[];
}

interface RawSimDevice {
  udid: string;
  name: string;
  state: string;
  isAvailable?: boolean;
  availability?: string;
  deviceTypeIdentifier?: string;
  dataPath?: string;
}

interface RawSimctlDeviceList {
  devices?: Record<string, RawSimDevice[]>;
}

let canvasKitPromise: Promise<CanvasKit> | null = null;

async function getCanvasKit(): Promise<CanvasKit> {
  if (!canvasKitPromise) {
    canvasKitPromise = CanvasKitInit();
  }
  return canvasKitPromise;
}

function ensureParentDir(filePath: string): void {
  const dir = path.dirname(filePath);
  if (!dir || dir === '.' || dir === filePath) return;
  mkdirSync(dir, { recursive: true });
}

function runSimctlSync(
  args: string[],
  env?: Record<string, string>
): { exitCode: number; stdout: string; stderr: string } {
  if (process.platform !== 'darwin') {
    throw new Error(
      `xcrun simctl requires macOS with Xcode installed (current host: ${process.platform}/${process.arch}).`,
    );
  }
  const proc = Bun.spawnSync(['xcrun', 'simctl', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env,
  });
  return {
    exitCode: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

async function runSimctlAsync(
  args: string[],
  env?: Record<string, string>
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  if (process.platform !== 'darwin') {
    throw new Error(
      `xcrun simctl requires macOS with Xcode installed (current host: ${process.platform}/${process.arch}).`,
    );
  }
  const proc = Bun.spawn(['xcrun', 'simctl', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

function parseIosRuntimeVersion(runtime: string): number[] {
  const match = runtime.match(/iOS[-.](\d+)(?:[-.](\d+))?(?:[-.](\d+))?/i);
  if (!match) return [0, 0, 0];
  return [
    Number.parseInt(match[1] ?? '0', 10),
    Number.parseInt(match[2] ?? '0', 10),
    Number.parseInt(match[3] ?? '0', 10),
  ];
}

function compareVersionsDesc(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function isIosRuntime(runtime: string): boolean {
  return /SimRuntime\.iOS-/i.test(runtime) || /\biOS\b/i.test(runtime);
}

function isIphoneDevice(device: SimDevice): boolean {
  return (
    /iPhone/i.test(device.name) ||
    (device.deviceTypeIdentifier !== undefined && /iPhone/i.test(device.deviceTypeIdentifier))
  );
}

/**
 * Decodes PNG bytes into an exact RGBA8888 `Uint8Array` using `canvaskit-wasm`.
 */
export async function decodePngToRgba(pngBytes: Uint8Array): Promise<DecodedRgbaImage> {
  const ck = await getCanvasKit();
  const image = ck.MakeImageFromEncoded(pngBytes);
  if (!image) {
    throw new Error('decodePngToRgba: CanvasKit.MakeImageFromEncoded failed to decode PNG bytes');
  }

  try {
    const width = image.width();
    const height = image.height();
    const rawPixels = image.readPixels(0, 0, {
      width,
      height,
      alphaType: ck.AlphaType.Unpremul,
      colorType: ck.ColorType.RGBA_8888,
      colorSpace: ck.ColorSpace.SRGB,
    });
    if (!rawPixels) {
      throw new Error(`decodePngToRgba: CanvasKit.readPixels returned null for ${width}x${height}`);
    }

    const expectedBytes = width * height * 4;
    const rgba =
      rawPixels instanceof Uint8Array
        ? new Uint8Array(rawPixels.buffer, rawPixels.byteOffset, rawPixels.byteLength).slice()
        : new Uint8Array(rawPixels.buffer, rawPixels.byteOffset, rawPixels.byteLength).slice();

    if (rgba.length !== expectedBytes) {
      throw new Error(
        `decodePngToRgba: expected ${expectedBytes} RGBA bytes for ${width}x${height}, got ${rgba.length}`
      );
    }

    return { width, height, rgba };
  } finally {
    image.delete();
  }
}

/**
 * Encodes an RGBA8888 `Uint8Array` into a PNG `Uint8Array` using `canvaskit-wasm`.
 */
export async function encodeRgbaToPng(
  rgba: Uint8Array,
  width: number,
  height: number
): Promise<Uint8Array> {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`encodeRgbaToPng: invalid dimensions ${width}x${height}`);
  }
  const expectedBytes = width * height * 4;
  if (rgba.length !== expectedBytes) {
    throw new RangeError(
      `encodeRgbaToPng: RGBA length (${rgba.length}) does not match ${width}x${height}x4 (${expectedBytes})`
    );
  }

  const ck = await getCanvasKit();
  const image = ck.MakeImage(
    {
      width,
      height,
      alphaType: ck.AlphaType.Unpremul,
      colorType: ck.ColorType.RGBA_8888,
      colorSpace: ck.ColorSpace.SRGB,
    },
    rgba,
    width * 4
  );
  if (!image) {
    throw new Error(`encodeRgbaToPng: CanvasKit.MakeImage returned null for ${width}x${height}`);
  }

  try {
    const encoded = image.encodeToBytes(ck.ImageFormat.PNG, 100);
    if (!encoded || encoded.length === 0) {
      throw new Error(`encodeRgbaToPng: CanvasKit.encodeToBytes failed for ${width}x${height}`);
    }
    return new Uint8Array(encoded);
  } finally {
    image.delete();
  }
}

/**
 * Discovers a real Xcode iOS Simulator via `xcrun simctl list devices -j`.
 *
 * Prefers an already-booted iPhone simulator (or matches `preferredNameOrUdid`),
 * otherwise selects the latest available iPhone simulator and boots it if needed
 * (`xcrun simctl boot` + `xcrun simctl bootstatus -b`).
 */
export function discoverSimulator(preferredNameOrUdid?: string): SimDevice {
  const listed = runSimctlSync(['list', 'devices', '-j']);
  if (listed.exitCode !== 0) {
    throw new Error(
      `discoverSimulator: "xcrun simctl list devices -j" failed (exit ${listed.exitCode}): ${listed.stderr.trim()}`
    );
  }

  const parsed = JSON.parse(listed.stdout) as RawSimctlDeviceList;
  const devicesByRuntime = parsed.devices ?? {};
  const availableDevices: SimDevice[] = [];

  for (const [runtime, rawList] of Object.entries(devicesByRuntime)) {
    for (const raw of rawList) {
      const isAvailable =
        raw.isAvailable === true ||
        (raw.isAvailable === undefined && raw.availability === '(available)');
      if (!isAvailable) continue;
      availableDevices.push({
        udid: raw.udid,
        name: raw.name,
        state: raw.state,
        runtime,
        isAvailable: true,
        deviceTypeIdentifier: raw.deviceTypeIdentifier,
        dataPath: raw.dataPath,
      });
    }
  }

  if (availableDevices.length === 0) {
    throw new Error('discoverSimulator: no available iOS simulators found via xcrun simctl');
  }

  const sortCandidates = (list: SimDevice[]): SimDevice[] =>
    [...list].sort((a, b) => {
      const bootedDiff = (b.state === 'Booted' ? 1 : 0) - (a.state === 'Booted' ? 1 : 0);
      if (bootedDiff !== 0) return bootedDiff;
      const versionDiff = compareVersionsDesc(
        parseIosRuntimeVersion(a.runtime),
        parseIosRuntimeVersion(b.runtime)
      );
      if (versionDiff !== 0) return versionDiff;
      return b.name < a.name ? -1 : b.name > a.name ? 1 : 0;
    });

  let selected: SimDevice | undefined;

  if (preferredNameOrUdid) {
    const exactMatches = availableDevices.filter(
      (d) => d.udid === preferredNameOrUdid || d.name === preferredNameOrUdid
    );
    if (exactMatches.length === 0) {
      const sample = availableDevices
        .slice(0, 8)
        .map((d) => `${d.name} (${d.udid}, ${d.state})`)
        .join(', ');
      throw new Error(
        `discoverSimulator: no available simulator matched "${preferredNameOrUdid}". Available: ${sample}`
      );
    }
    selected = sortCandidates(exactMatches)[0];
  } else {
    const iosIphones = availableDevices.filter((d) => isIosRuntime(d.runtime) && isIphoneDevice(d));
    const bootedIphones = iosIphones.filter((d) => d.state === 'Booted');
    if (bootedIphones.length > 0) {
      selected = sortCandidates(bootedIphones)[0];
    } else if (iosIphones.length > 0) {
      selected = sortCandidates(iosIphones)[0];
    } else {
      const iosDevices = availableDevices.filter((d) => isIosRuntime(d.runtime));
      selected = sortCandidates(iosDevices.length > 0 ? iosDevices : availableDevices)[0];
    }
  }

  if (!selected) {
    throw new Error('discoverSimulator: failed to select an iOS simulator');
  }

  if (selected.state !== 'Booted') {
    const bootRes = runSimctlSync(['boot', selected.udid]);
    if (
      bootRes.exitCode !== 0 &&
      !/Unable to boot device in current state:\s*Booted/i.test(bootRes.stderr)
    ) {
      throw new Error(
        `discoverSimulator: failed to boot ${selected.name} (${selected.udid}): ${bootRes.stderr.trim()}`
      );
    }

    const statusRes = runSimctlSync(['bootstatus', selected.udid, '-b']);
    if (statusRes.exitCode !== 0) {
      throw new Error(
        `discoverSimulator: bootstatus failed for ${selected.name} (${selected.udid}): ${statusRes.stderr.trim()}`
      );
    }
    selected = { ...selected, state: 'Booted' };
  }

  return selected;
}

/**
 * Installs an `.app` bundle onto the target iOS Simulator.
 */
export function installApp(udid: string, appBundlePath: string): void {
  const res = runSimctlSync(['install', udid, appBundlePath]);
  if (res.exitCode !== 0) {
    throw new Error(
      `installApp: "xcrun simctl install ${udid} ${appBundlePath}" failed (exit ${res.exitCode}): ${res.stderr.trim()}`
    );
  }
}

/**
 * Launches an installed app on the target iOS Simulator, forwarding `env` as
 * `SIMCTL_CHILD_*` environment variables, and waits briefly for stabilization.
 */
export function launchApp(
  udid: string,
  bundleId: string,
  args?: string[],
  env?: Record<string, string>
): { pid: number | null; stdout: string } {
  let spawnEnv: Record<string, string> | undefined;
  if (env && Object.keys(env).length > 0) {
    spawnEnv = {};
    for (const [k, v] of Object.entries(Bun.env)) {
      if (v !== undefined) {
        spawnEnv[k] = v;
      }
    }
    for (const [k, v] of Object.entries(env)) {
      const childKey = k.startsWith('SIMCTL_CHILD_') ? k : `SIMCTL_CHILD_${k}`;
      spawnEnv[childKey] = v;
    }
  }

  const cmdArgs = ['launch', udid, bundleId, ...(args ?? [])];
  const res = runSimctlSync(cmdArgs, spawnEnv);
  if (res.exitCode !== 0) {
    throw new Error(
      `launchApp: "xcrun simctl ${cmdArgs.join(' ')}" failed (exit ${res.exitCode}): ${res.stderr.trim()}`
    );
  }

  const pidMatch = res.stdout.match(/:\s*(\d+)\s*$/m) ?? res.stdout.match(/\b(\d+)\b/);
  const pid = pidMatch ? Number.parseInt(pidMatch[1]!, 10) : null;

  // Brief stabilization delay so the launched process renders its initial frame.
  Bun.sleepSync(250);

  return { pid, stdout: res.stdout.trim() };
}

/**
 * Terminates a running app on the target iOS Simulator (ignores if not running).
 */
export function terminateApp(udid: string, bundleId: string): void {
  const res = runSimctlSync(['terminate', udid, bundleId]);
  if (res.exitCode === 0) return;

  const stderr = res.stderr.trim();
  const isNotRunning =
    /found nothing to terminate/i.test(stderr) ||
    /No such process/i.test(stderr) ||
    /not running/i.test(stderr) ||
    /error 3\b/i.test(stderr);
  if (isNotRunning) return;

  throw new Error(
    `terminateApp: "xcrun simctl terminate ${udid} ${bundleId}" failed (exit ${res.exitCode}): ${stderr}`
  );
}

/**
 * Overrides the iOS Simulator status bar for deterministic visual grading
 * (defaults to Apple's canonical 9:41, Wi-Fi 3 bars, Cellular 4 bars, 100% charged).
 */
export function setStatusBarOverride(udid: string, opts: StatusBarOverrideOptions = {}): void {
  const time = opts.time ?? '9:41';
  const batteryLevel = opts.batteryLevel ?? 100;
  const wifiBars = opts.wifiBars ?? 3;
  const cellularBars = opts.cellularBars ?? 4;

  const res = runSimctlSync([
    'status_bar',
    udid,
    'override',
    '--time',
    time,
    '--dataNetwork',
    'wifi',
    '--wifiMode',
    'active',
    '--wifiBars',
    String(wifiBars),
    '--cellularMode',
    'active',
    '--cellularBars',
    String(cellularBars),
    '--batteryState',
    'charged',
    '--batteryLevel',
    String(batteryLevel),
  ]);

  if (res.exitCode !== 0) {
    throw new Error(
      `setStatusBarOverride: failed for ${udid} (exit ${res.exitCode}): ${res.stderr.trim()}`
    );
  }
  // Allow SpringBoard status bar transition to settle before screenshot capture.
  Bun.sleepSync(1000);
}

/**
 * Clears any status bar override on the target iOS Simulator.
 */
export function clearStatusBarOverride(udid: string): void {
  const res = runSimctlSync(['status_bar', udid, 'clear']);
  if (res.exitCode !== 0) {
    throw new Error(
      `clearStatusBarOverride: failed for ${udid} (exit ${res.exitCode}): ${res.stderr.trim()}`
    );
  }
}

/**
 * Captures a live PNG screenshot from the booted iOS Simulator via
 * `xcrun simctl io <udid> screenshot <outPngPath>` and decodes exact RGBA8888 pixels.
 */
export async function captureSimulatorScreenshot(
  udid: string,
  outPngPath: string
): Promise<CapturedScreenshot> {
  ensureParentDir(outPngPath);

  const res = await runSimctlAsync(['io', udid, 'screenshot', outPngPath]);
  if (res.exitCode !== 0) {
    throw new Error(
      `captureSimulatorScreenshot: "xcrun simctl io ${udid} screenshot ${outPngPath}" failed (exit ${res.exitCode}): ${res.stderr.trim()}`
    );
  }

  const png = new Uint8Array(await Bun.file(outPngPath).arrayBuffer());
  const { width, height, rgba } = await decodePngToRgba(png);

  return {
    path: outPngPath,
    width,
    height,
    rgba,
    png,
  };
}

async function resolveRgbaInput(
  label: string,
  pngPath: string | undefined,
  rgba: Uint8Array | undefined,
  width: number | undefined,
  height: number | undefined
): Promise<DecodedRgbaImage> {
  if (rgba) {
    if (!Number.isInteger(width) || !width || !Number.isInteger(height) || !height) {
      throw new Error(
        `gradeAgainstSimulator: ${label}Rgba requires positive integer width and height`
      );
    }
    return { width, height, rgba };
  }
  if (pngPath) {
    const pngBytes = new Uint8Array(await Bun.file(pngPath).arrayBuffer());
    return decodePngToRgba(pngBytes);
  }
  throw new Error(
    `gradeAgainstSimulator: must provide either ${label}PngPath or ${label}Rgba`
  );
}

/**
 * Grades an actual frame against an expected simulator oracle frame using
 * `compareRgbaBuffers` (C++ FFI `nativeRgbaDiffCount`), writes a diff
 * heatmap PNG via `canvaskit-wasm`, and optionally emits a JSON report.
 */
export async function gradeAgainstSimulator(params: GradeParams): Promise<OracleGradeReport> {
  const expected = await resolveRgbaInput(
    'expected',
    params.expectedPngPath,
    params.expectedRgba,
    params.width,
    params.height
  );
  const actual = await resolveRgbaInput(
    'actual',
    params.actualPngPath,
    params.actualRgba,
    params.width,
    params.height
  );

  if (expected.width !== actual.width || expected.height !== actual.height) {
    throw new Error(
      `gradeAgainstSimulator(${params.screenName}): dimension mismatch — expected ${expected.width}x${expected.height}, actual ${actual.width}x${actual.height}`
    );
  }

  const { width, height } = expected;
  const ignoreTopPx = params.ignoreTopPx ?? 0;
  const ignoreBottomPx = params.ignoreBottomPx ?? 0;

  if (!Number.isInteger(ignoreTopPx) || ignoreTopPx < 0) {
    throw new RangeError(`gradeAgainstSimulator: ignoreTopPx (${ignoreTopPx}) must be >= 0`);
  }
  if (!Number.isInteger(ignoreBottomPx) || ignoreBottomPx < 0) {
    throw new RangeError(`gradeAgainstSimulator: ignoreBottomPx (${ignoreBottomPx}) must be >= 0`);
  }
  if (ignoreTopPx + ignoreBottomPx >= height) {
    throw new RangeError(
      `gradeAgainstSimulator: ignoreTopPx (${ignoreTopPx}) + ignoreBottomPx (${ignoreBottomPx}) must be < height (${height})`
    );
  }

  let effectiveActual = actual.rgba;
  if (ignoreTopPx > 0 || ignoreBottomPx > 0) {
    effectiveActual = new Uint8Array(actual.rgba);
    const rowBytes = width * 4;
    if (ignoreTopPx > 0) {
      const topBytes = ignoreTopPx * rowBytes;
      effectiveActual.set(expected.rgba.subarray(0, topBytes), 0);
    }
    if (ignoreBottomPx > 0) {
      const bottomStart = (height - ignoreBottomPx) * rowBytes;
      effectiveActual.set(expected.rgba.subarray(bottomStart), bottomStart);
    }
  }

  const diffResult = compareRgbaBuffers(effectiveActual, expected.rgba, width, height, {
    threshold: params.threshold,
    maxDiffPercent: params.maxDiffPercent,
  });
  // Masked rows were made identical above, so they add no diff pixels; they
  // must not dilute the denominator either.
  const gradedPixels = width * (height - ignoreTopPx - ignoreBottomPx);
  const diffPercent = (diffResult.diffPixels / gradedPixels) * 100;
  const passed = diffResult.diffPixels === 0 || diffPercent < diffResult.maxDiffPercent;

  const heatmapPng = await encodeRgbaToPng(diffResult.diffHeatmap, width, height);
  ensureParentDir(params.diffHeatmapOutPath);
  await Bun.write(params.diffHeatmapOutPath, heatmapPng);

  const report: OracleGradeReport = {
    screenName: params.screenName,
    width: diffResult.width,
    height: diffResult.height,
    diffPixels: diffResult.diffPixels,
    totalPixels: diffResult.totalPixels,
    gradedPixels,
    diffPercent,
    maxDiffPercent: diffResult.maxDiffPercent,
    threshold: diffResult.threshold,
    passed,
    usedNative: diffResult.usedNative,
    expectedPngPath: params.expectedPngPath,
    actualPngPath: params.actualPngPath,
    diffHeatmapOutPath: params.diffHeatmapOutPath,
    timestamp: new Date().toISOString(),
  };

  if (params.reportOutPath) {
    ensureParentDir(params.reportOutPath);
    await Bun.write(params.reportOutPath, `${JSON.stringify(report, null, 2)}\n`);
  }

  return report;
}

/**
 * Grades multiple screens sequentially against their simulator oracle baselines
 * and aggregates overall pass/fail, average diff percent, and max observed diff.
 */
export async function runMultiScreenOracle(
  screens: GradeParams[]
): Promise<MultiScreenOracleReport> {
  const results: OracleGradeReport[] = [];
  for (const screen of screens) {
    results.push(await gradeAgainstSimulator(screen));
  }

  const allPassed = results.every((r) => r.passed);
  const averageDiffPercent =
    results.length === 0
      ? 0
      : results.reduce((sum, r) => sum + r.diffPercent, 0) / results.length;
  const maxObservedDiffPercent =
    results.length === 0 ? 0 : Math.max(...results.map((r) => r.diffPercent));

  return {
    allPassed,
    averageDiffPercent,
    maxObservedDiffPercent,
    results,
  };
}
