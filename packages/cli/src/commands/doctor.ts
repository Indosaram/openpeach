import fs from 'node:fs';
import path from 'node:path';
import {
  getNativeLibraryPath,
  isNativeLoaded,
  resolveCanvasKitPaths,
  resolveEngineWasmPath,
} from '../../../core/src/index.ts';
import {
  computeEssentialsCoveragePct,
  lookupLibraryCompat,
  scanNativeApiReach,
  type CompatLibraryEntry,
  type DiscoveredStubPackage,
  type LibraryLookupResult,
  type NativeApiReachCall,
  type ReactVersionCompatibilityWarning,
} from '../../../qa/src/compat-registry.ts';
import {
  detectAndroidProject,
  detectCapacitorProject,
  detectFlutterProject,
  detectTauriProject,
} from '../project-adapter.ts';

export type DoctorCheckStatus = 'PASS' | 'WARN' | 'FAIL';

export interface DoctorCheck {
  id: string;
  label: string;
  status: DoctorCheckStatus;
  detail: string;
  remediation?: string;
}

export interface DoctorReport {
  ok: boolean;
  timestamp: string;
  platform: string;
  arch: string;
  bunVersion: string;
  summary: {
    pass: number;
    warn: number;
    fail: number;
  };
  checks: DoctorCheck[];
}

export type CompatFramework =
  | 'react-native'
  | 'expo'
  | 'swiftui'
  | 'capacitor'
  | 'flutter'
  | 'android-compose'
  | 'tauri'
  | 'openpeach-sdk'
  | 'unknown';

export type ModuleSupportTier = 'supported' | 'shimmed' | 'native-required';

export interface CompatModuleEntry {
  name: string;
  tier: ModuleSupportTier;
  source: 'package.json' | 'pubspec.yaml' | 'import';
  note?: string;
  implementationPct?: number;
  supportedVersions?: string;
  visualProof?: boolean;
  category?: string;
  replacement?: string;
  answeredByStub?: boolean;
  thirdParty?: boolean;
}

export interface CompatReport {
  projectDir: string;
  framework: CompatFramework;
  detectedBy: string;
  scanDurationMs: number;
  filesScanned: number;
  zeroVmReadinessPct: number;
  modules: {
    supported: CompatModuleEntry[];
    shimmed: CompatModuleEntry[];
    nativeRequired: CompatModuleEntry[];
  };
  recommendedCommand: string;
  buildCommand: string;
  nativeVerifyHint?: string;
  reactVersionWarning?: ReactVersionCompatibilityWarning;
  registryMatches?: CompatLibraryEntry[];
  discoveredNativeCalls?: NativeApiReachCall[];
  stubPackages?: DiscoveredStubPackage[];
  suggestedConfigSnippet?: string;
  essentialsCoveragePct?: number;
}

export interface ScanProjectCompatOptions {
  sourcePath?: string;
}

export interface FormatCompatReportOptions {
  verbose?: boolean;
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.build',
  'build',
  'dist',
  'target',
  '.gradle',
  'DerivedData',
  'Pods',
  '.dart_tool',
  '.next',
  '.expo',
  'coverage',
  '.openpeach',
]);

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.swift', '.kt', '.kts', '.dart']);
const MAX_SCAN_FILES = 80;
const MAX_FILE_BYTES = 64 * 1024;

function runVersionProbe(binary: string, args: string[]): string | null {
  try {
    const res = Bun.spawnSync([binary, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 3000,
    });
    if (res.exitCode !== 0) return null;
    const out = `${res.stdout.toString('utf8')}\n${res.stderr.toString('utf8')}`.trim();
    return out.split('\n')[0]?.trim() || null;
  } catch {
    return null;
  }
}

function findChromeBinary(): string | null {
  const candidates =
    process.platform === 'win32'
      ? ['chrome', 'msedge', 'chromium']
      : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'];
  for (const bin of candidates) {
    const resolved = Bun.which(bin);
    if (resolved) return resolved;
  }
  const commonPaths: string[] = [];
  if (process.platform === 'win32') {
    const progFiles = process.env.PROGRAMFILES || process.env.ProgramFiles || 'C:\\Program Files';
    const progFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA;
    commonPaths.push(
      path.join(progFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(progFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localAppData ? [path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
      path.join(progFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(progFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else {
    commonPaths.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }
  for (const p of commonPaths) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function parseSemverMajorMinor(version: string): { major: number; minor: number } | null {
  const match = /^v?(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

export function runDoctorChecks(): DoctorReport {
  const checks: DoctorCheck[] = [];
  const bunVersion = typeof Bun !== 'undefined' && Bun.version ? Bun.version : 'unknown';

  // 1. Bun runtime
  const bunSemver = parseSemverMajorMinor(bunVersion);
  if (bunSemver && (bunSemver.major > 1 || (bunSemver.major === 1 && bunSemver.minor >= 1))) {
    checks.push({
      id: 'bun',
      label: 'Bun Runtime',
      status: 'PASS',
      detail: `Bun v${bunVersion}`,
    });
  } else {
    checks.push({
      id: 'bun',
      label: 'Bun Runtime',
      status: 'WARN',
      detail: bunVersion === 'unknown' ? 'Bun version unavailable' : `Bun v${bunVersion} (older than 1.1)`,
      remediation:
        process.platform === 'win32'
          ? 'Install or upgrade Bun (>= 1.1): powershell -c "irm bun.sh/install.ps1 | iex"'
          : 'Install or upgrade Bun (>= 1.1): curl -fsSL https://bun.sh/install | bash',
    });
  }

  // 2. Platform / Architecture
  checks.push({
    id: 'platform',
    label: 'Platform',
    status: 'PASS',
    detail: `${process.platform}/${process.arch}`,
  });

  // 3. Bundled CanvasKit / Wasm
  try {
    const ck = resolveCanvasKitPaths();
    const hasJs = fs.existsSync(ck.jsPath);
    const hasWasm = fs.existsSync(ck.wasmPath);
    if (hasJs && hasWasm) {
      checks.push({
        id: 'canvaskit',
        label: 'CanvasKit/Wasm',
        status: 'PASS',
        detail: `Ready (${ck.source})`,
      });
    } else {
      checks.push({
        id: 'canvaskit',
        label: 'CanvasKit/Wasm',
        status: 'WARN',
        detail: `Incomplete (js=${hasJs}, wasm=${hasWasm})`,
        remediation: 'Run `bun install` to ensure canvaskit-wasm assets are installed.',
      });
    }
  } catch (err) {
    checks.push({
      id: 'canvaskit',
      label: 'CanvasKit/Wasm',
      status: 'WARN',
      detail: `Unavailable: ${err instanceof Error ? err.message : String(err)}`,
      remediation: 'Run `bun install` to restore bundled canvaskit-wasm.',
    });
  }

  // 4. Native Skia Compositor
  if (isNativeLoaded()) {
    const libPath = getNativeLibraryPath();
    checks.push({
      id: 'native-skia',
      label: 'Native Skia Compositor',
      status: 'PASS',
      detail: libPath ? `Loaded (${path.basename(libPath)})` : 'Loaded',
    });
  } else {
    checks.push({
      id: 'native-skia',
      label: 'Native Skia Compositor',
      status: 'WARN',
      detail: 'Not loaded (will fall back to CanvasKit/Wasm or pure-TS engine)',
      remediation: 'Optional: build the native Skia dylib for faster local headless rasterization.',
    });
  }

  // 5. Engine Wasm fallback
  try {
    const engineWasm = resolveEngineWasmPath();
    if (fs.existsSync(engineWasm)) {
      checks.push({
        id: 'engine-wasm',
        label: 'Engine Wasm Fallback',
        status: 'PASS',
        detail: `Available (${path.basename(engineWasm)})`,
      });
    } else {
      checks.push({
        id: 'engine-wasm',
        label: 'Engine Wasm Fallback',
        status: 'WARN',
        detail: 'Not built (optional when CanvasKit/native Skia is available)',
        remediation: 'Optional: build engine Wasm fallback if targeting zero-native environments.',
      });
    }
  } catch {
    checks.push({
      id: 'engine-wasm',
      label: 'Engine Wasm Fallback',
      status: 'WARN',
      detail: 'Unavailable (optional)',
    });
  }

  // 6. Optional Swift / SwiftWasm toolchain
  const envSwift = process.env.OPENPEACH_SWIFT_BIN?.trim();
  const swiftBin = (envSwift && fs.existsSync(envSwift) ? envSwift : null) ?? Bun.which('swift');
  if (swiftBin) {
    const swiftVer = runVersionProbe(swiftBin, ['--version']);
    const hasWasmLd = Boolean(Bun.which('wasm-ld'));
    checks.push({
      id: 'swift-toolchain',
      label: 'Swift / SwiftWasm Toolchain (optional)',
      status: 'PASS',
      detail: swiftVer
        ? `${swiftVer}${hasWasmLd ? ' [wasm-ld ready]' : ''}`
        : `Found at ${swiftBin}`,
    });
  } else {
    checks.push({
      id: 'swift-toolchain',
      label: 'Swift / SwiftWasm Toolchain (optional)',
      status: 'WARN',
      detail: 'Not found (only needed to compile SwiftUI projects to Wasm)',
      remediation: 'Optional: install Swift + SwiftWasm SDK via swiftly to run SwiftUI apps locally.',
    });
  }

  // 7. Optional Chrome / Chromium
  const chromeBin = findChromeBinary();
  if (chromeBin) {
    checks.push({
      id: 'chrome',
      label: 'Chrome / Chromium (optional)',
      status: 'PASS',
      detail: chromeBin,
    });
  } else {
    checks.push({
      id: 'chrome',
      label: 'Chrome / Chromium (optional)',
      status: 'WARN',
      detail: 'Not found (only needed for browser E2E visual verification)',
      remediation: 'Optional: install Google Chrome or Chromium for automated browser verification.',
    });
  }

  // 8. Optional XenoCI / Cloud Native Verify credentials (presence only — NEVER leak values)
  const cloudKeyNames = ['XENOCI_API_KEY', 'BOX_API_KEY', 'OPENPEACH_XENOCI_API_KEY'] as const;
  const configuredKeys = cloudKeyNames.filter((k) => {
    const v = process.env[k];
    return typeof v === 'string' && v.trim().length > 0;
  });
  if (configuredKeys.length > 0) {
    checks.push({
      id: 'xenoci-auth',
      label: 'XenoCI / Cloud Verify Key (optional)',
      status: 'PASS',
      detail: `Configured (${configuredKeys.join(', ')})`,
    });
  } else {
    checks.push({
      id: 'xenoci-auth',
      label: 'XenoCI / Cloud Verify Key (optional)',
      status: 'WARN',
      detail: 'Not configured (only needed for remote native iOS simulator verification)',
      remediation: 'Optional: set XENOCI_API_KEY or BOX_API_KEY, or run `openpeach init-ci`.',
    });
  }

  const summary = {
    pass: checks.filter((c) => c.status === 'PASS').length,
    warn: checks.filter((c) => c.status === 'WARN').length,
    fail: checks.filter((c) => c.status === 'FAIL').length,
  };

  return {
    ok: summary.fail === 0,
    timestamp: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    bunVersion,
    summary,
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push(`OpenPeach Doctor (${report.platform}/${report.arch}, Bun v${report.bunVersion})`);
  lines.push('');
  for (const check of report.checks) {
    const badge = check.status === 'PASS' ? '[PASS]' : check.status === 'WARN' ? '[WARN]' : '[FAIL]';
    lines.push(`  ${badge} ${check.label}: ${check.detail}`);
    if (check.remediation && check.status !== 'PASS') {
      lines.push(`         -> ${check.remediation}`);
    }
  }
  lines.push('');
  lines.push(
    `Summary: ${report.summary.pass} passed, ${report.summary.warn} warnings, ${report.summary.fail} failed`
  );
  return lines.join('\n');
}

// ============================================================================
// Module Classification Rules for `openpeach compat`
// ============================================================================

const SUPPORTED_EXACT = new Set([
  'react',
  'react-dom',
  'react-native',
  'react-native-web',
  'expo',
  'expo-status-bar',
  'expo-constants',
  'expo-font',
  'expo-image',
  'expo-linear-gradient',
  'expo-router',
  'react-native-safe-area-context',
  'react-native-screens',
  'react-native-svg',
  'react-native-gesture-handler',
  'react-native-reanimated',
  'SwiftUI',
  'Foundation',
  'Combine',
  'Observation',
  'flutter',
  'material',
  'cupertino_icons',
  '@capacitor/core',
  '@tauri-apps/api',
]);

const SUPPORTED_PREFIXES = [
  '@openpeach/',
  '@react-navigation/',
  '@expo/',
  '@tauri-apps/',
  'androidx.compose.',
  'kotlin.',
  'kotlinx.',
  'package:flutter/',
];

const SHIMMED_EXACT = new Set([
  '@react-native-async-storage/async-storage',
  'expo-secure-store',
  'expo-location',
  'expo-image-picker',
  'expo-haptics',
  'expo-linking',
  'expo-device',
  'expo-file-system',
  'expo-clipboard',
  'react-native-maps',
  '@capacitor/camera',
  '@capacitor/geolocation',
  '@capacitor/preferences',
  '@capacitor/storage',
  'MapKit',
  'CoreLocation',
  'UIKit',
  'shared_preferences',
  'geolocator',
  'url_launcher',
  'path_provider',
]);

const NATIVE_REQUIRED_EXACT = new Set([
  'react-native-vision-camera',
  'expo-camera',
  'react-native-ble-plx',
  'react-native-nfc-manager',
  'react-native-purchases',
  'react-native-iap',
  'react-native-firebase',
  'react-native-webrtc',
  'react-native-arkit',
  'react-native-health',
  'expo-local-authentication',
  'expo-notifications',
  'expo-gl',
  'ARKit',
  'RealityKit',
  'CoreBluetooth',
  'AVFoundation',
  'HealthKit',
  'StoreKit',
  'CoreNFC',
  'WidgetKit',
  'ActivityKit',
  'Metal',
  'CoreML',
  'LocalAuthentication',
  'UserNotifications',
  'camera',
  'flutter_blue_plus',
  'in_app_purchase',
  'local_auth',
  'firebase_messaging',
  'tflite_flutter',
]);

const NATIVE_REQUIRED_PREFIXES = [
  '@react-native-firebase/',
  'react-native-bluetooth-',
  'react-native-biometrics',
  'react-native-camera',
  'android.hardware.camera',
  'android.bluetooth',
  'androidx.camera',
  'androidx.biometric',
  'com.google.ar.core',
];

function classifyModule(name: string): {
  tier: ModuleSupportTier;
  note?: string;
  registryEntry?: CompatLibraryEntry;
} | null {
  const normalized = name.trim();
  if (!normalized || normalized.startsWith('.') || normalized.startsWith('/')) {
    return null;
  }

  // Handle local repo relative-resolved imports from standalone examples
  if (normalized.includes('packages/react-native')) {
    return { tier: 'supported', note: 'OpenPeach React Native runtime' };
  }
  if (normalized.includes('packages/sdk')) {
    return { tier: 'supported', note: 'OpenPeach SDK' };
  }
  if (normalized.includes('packages/core')) {
    return { tier: 'supported', note: 'OpenPeach Core' };
  }

  // Ignore standard node/bun builtins
  if (normalized.startsWith('node:') || normalized === 'bun' || normalized.startsWith('bun:')) {
    return null;
  }

  // Check curated 140+ library compatibility registry first
  const lookup = lookupLibraryCompat(normalized);
  if (lookup.found && lookup.entry) {
    const entry = lookup.entry;
    if (entry.status === 'supported') {
      return {
        tier: 'supported',
        ...(entry.missingNote ? { note: entry.missingNote } : {}),
        registryEntry: entry,
      };
    }
    if (entry.status === 'partial' || entry.status === 'light') {
      return {
        tier: 'shimmed',
        note: entry.missingNote ?? 'Runs in Zero-VM via OpenPeach browser/mock bridge',
        registryEntry: entry,
      };
    }
    return {
      tier: 'native-required',
      note: entry.missingNote ?? 'Requires native device/simulator hardware or remote Mac verification',
      registryEntry: entry,
    };
  }

  if (NATIVE_REQUIRED_EXACT.has(normalized) || NATIVE_REQUIRED_PREFIXES.some((p) => normalized.startsWith(p))) {
    return {
      tier: 'native-required',
      note: 'Requires native device/simulator hardware or remote Mac verification',
    };
  }
  if (SHIMMED_EXACT.has(normalized)) {
    return {
      tier: 'shimmed',
      note: 'Runs in Zero-VM via OpenPeach browser/mock bridge',
    };
  }
  if (SUPPORTED_EXACT.has(normalized) || SUPPORTED_PREFIXES.some((p) => normalized.startsWith(p))) {
    return { tier: 'supported' };
  }
  return null;
}

function collectSourceFiles(rootDir: string): string[] {
  const results: string[] = [];
  const queue: string[] = [rootDir];

  while (queue.length > 0 && results.length < MAX_SCAN_FILES) {
    const dir = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (results.length >= MAX_SCAN_FILES) break;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          queue.push(path.join(dir, entry.name));
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SOURCE_EXTENSIONS.has(ext)) {
          results.push(path.join(dir, entry.name));
        }
      }
    }
  }
  return results;
}

function readPackageJson(dir: string): Record<string, unknown> | null {
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parsePubspecDeps(dir: string): string[] {
  const pubspecPath = path.join(dir, 'pubspec.yaml');
  if (!fs.existsSync(pubspecPath)) return [];
  try {
    const content = fs.readFileSync(pubspecPath, 'utf8');
    const deps: string[] = [];
    let inDeps = false;
    for (const line of content.split('\n')) {
      if (/^dependencies\s*:/.test(line)) {
        inDeps = true;
        continue;
      }
      if (/^[a-zA-Z0-9_-]+\s*:/.test(line) && !line.startsWith(' ')) {
        inDeps = false;
        continue;
      }
      if (inDeps) {
        const m = /^  ([a-zA-Z0-9_-]+)\s*:/.exec(line);
        if (m && m[1]) deps.push(m[1]);
      }
    }
    return deps;
  } catch {
    return [];
  }
}

function extractImportsFromSource(filePath: string): string[] {
  let content: string;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_FILE_BYTES) return [];
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  const imports: string[] = [];
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.swift') {
    const re = /^\s*import\s+([A-Za-z0-9_.]+)/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (m[1]) imports.push(m[1]);
    }
  } else if (ext === '.kt' || ext === '.kts') {
    const re = /^\s*import\s+([A-Za-z0-9_.*]+)/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (m[1]) imports.push(m[1]);
    }
  } else if (ext === '.dart') {
    const re = /^\s*import\s+['"]([^'"]+)['"]/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (m[1]) imports.push(m[1]);
    }
  } else {
    // JS/TS imports and requires
    const reFrom = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = reFrom.exec(content)) !== null) {
      if (m[1]) imports.push(m[1]);
    }
    const reReq = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((m = reReq.exec(content)) !== null) {
      if (m[1]) imports.push(m[1]);
    }
  }
  return imports;
}

function getAllPkgDeps(pkg: Record<string, unknown> | null): string[] {
  if (!pkg) return [];
  const names = new Set<string>();
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
    const section = pkg[field];
    if (section && typeof section === 'object' && !Array.isArray(section)) {
      for (const k of Object.keys(section as Record<string, unknown>)) {
        names.add(k);
      }
    }
  }
  return Array.from(names);
}

function isRelativeOrInternalOnly(spec: string): boolean {
  if (spec.includes('packages/react-native') || spec.includes('packages/sdk') || spec.includes('packages/core')) {
    return false;
  }
  return spec.startsWith('.') || spec.startsWith('/');
}

function normalizePackageName(spec: string): string {
  if (spec.startsWith('@')) {
    const parts = spec.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  if (spec.startsWith('package:')) {
    const rest = spec.slice('package:'.length);
    return rest.split('/')[0] ?? spec;
  }
  if (spec.includes('packages/react-native')) return '@openpeach/react-native';
  if (spec.includes('packages/sdk')) return '@openpeach/sdk';
  if (spec.includes('packages/core')) return '@openpeach/core';
  // Keep dotted Swift/Kotlin namespaces intact for prefix matching
  if (/^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+/.test(spec)) {
    return spec;
  }
  return spec.split('/')[0] ?? spec;
}

export function scanProjectCompat(
  projectDirInput: string,
  options: ScanProjectCompatOptions = {}
): CompatReport {
  const started = performance.now();
  const projectDir = path.resolve(projectDirInput);
  if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) {
    throw new Error(`Project directory not found: ${projectDir}`);
  }

  const pkg = readPackageJson(projectDir);
  const pkgDeps = getAllPkgDeps(pkg);
  const pubspecDeps = parsePubspecDeps(projectDir);
  const sourceFiles = options.sourcePath
    ? (() => {
        const resolvedSource = path.isAbsolute(options.sourcePath)
          ? options.sourcePath
          : path.resolve(projectDir, options.sourcePath);
        if (!fs.existsSync(resolvedSource)) {
          throw new Error(`Source path not found: ${resolvedSource}`);
        }
        return fs.statSync(resolvedSource).isFile()
          ? [resolvedSource]
          : collectSourceFiles(resolvedSource);
      })()
    : collectSourceFiles(projectDir);

  const importSpecs: string[] = [];
  for (const file of sourceFiles) {
    importSpecs.push(...extractImportsFromSource(file));
  }

  // Deep Native API Reach scan (TurboModules, NativeModules, Expo views, Swift, stubs, React 18/19)
  const reachReport = scanNativeApiReach(projectDir, {
    sourcePath: options.sourcePath,
  });

  // Detect framework
  let framework: CompatFramework = 'unknown';
  let detectedBy = 'none';

  if (detectTauriProject(projectDir)) {
    framework = 'tauri';
    detectedBy = 'tauri adapter';
  } else if (detectCapacitorProject(projectDir)) {
    framework = 'capacitor';
    detectedBy = 'capacitor adapter';
  } else if (detectFlutterProject(projectDir)) {
    framework = 'flutter';
    detectedBy = 'flutter adapter';
  } else if (detectAndroidProject(projectDir)) {
    framework = 'android-compose';
    detectedBy = 'android adapter';
  } else if (pkgDeps.includes('expo')) {
    framework = 'expo';
    detectedBy = 'package.json (expo)';
  } else if (pkgDeps.includes('react-native') || pkgDeps.includes('@openpeach/react-native')) {
    framework = 'react-native';
    detectedBy = 'package.json (react-native)';
  } else if (pkgDeps.includes('@capacitor/core')) {
    framework = 'capacitor';
    detectedBy = 'package.json (@capacitor/core)';
  } else if (pkgDeps.includes('@tauri-apps/api')) {
    framework = 'tauri';
    detectedBy = 'package.json (@tauri-apps/api)';
  } else if (fs.existsSync(path.join(projectDir, 'pubspec.yaml'))) {
    framework = 'flutter';
    detectedBy = 'pubspec.yaml';
  } else if (
    fs.existsSync(path.join(projectDir, 'Package.swift')) ||
    sourceFiles.some((f) => f.endsWith('.swift')) && importSpecs.includes('SwiftUI')
  ) {
    framework = 'swiftui';
    detectedBy = fs.existsSync(path.join(projectDir, 'Package.swift'))
      ? 'Package.swift'
      : '*.swift (import SwiftUI)';
  } else if (
    fs.existsSync(path.join(projectDir, 'settings.gradle.kts')) ||
    fs.existsSync(path.join(projectDir, 'settings.gradle')) ||
    importSpecs.some((i) => i.startsWith('androidx.compose.'))
  ) {
    framework = 'android-compose';
    detectedBy = 'gradle/compose sources';
  } else if (importSpecs.some((i) => i.includes('packages/react-native') || i === 'react-native')) {
    framework = 'react-native';
    detectedBy = 'source imports (react-native)';
  } else if (importSpecs.some((i) => i.includes('packages/sdk') || i === '@openpeach/sdk')) {
    framework = 'openpeach-sdk';
    detectedBy = 'source imports (@openpeach/sdk)';
  }

  // Classify modules (deduplicated by name)
  const seen = new Map<string, CompatModuleEntry>();
  const matchedRegistryMap = new Map<string, CompatLibraryEntry>();
  const stubTargets = new Map<string, DiscoveredStubPackage>();
  for (const stub of reachReport.stubPackages) {
    stubTargets.set(stub.targetModule.toLowerCase().replace(/[^a-z0-9]/g, ''), stub);
  }

  const record = (rawName: string, source: CompatModuleEntry['source']) => {
    if (isRelativeOrInternalOnly(rawName)) return;
    const normalized = normalizePackageName(rawName);
    if (seen.has(normalized)) return;
    const result = classifyModule(normalized);
    if (!result) return;
    if (result.registryEntry) {
      matchedRegistryMap.set(result.registryEntry.name, result.registryEntry);
    }
    const normKey = normalized.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matchedStub = Array.from(stubTargets.entries()).find(
      ([targetKey]) => targetKey.length > 0 && (normKey === targetKey || normKey.includes(targetKey))
    )?.[1];

    const entry: CompatModuleEntry = {
      name: normalized,
      tier: matchedStub && result.tier === 'native-required' ? 'shimmed' : result.tier,
      source,
      ...(result.note ? { note: result.note } : {}),
      ...(result.registryEntry
        ? {
            implementationPct: result.registryEntry.implementationPct,
            ...(result.registryEntry.supportedVersions
              ? { supportedVersions: result.registryEntry.supportedVersions }
              : {}),
            visualProof: result.registryEntry.visualProof,
            category: result.registryEntry.category,
            ...(result.registryEntry.replacement ? { replacement: result.registryEntry.replacement } : {}),
          }
        : {}),
      ...(matchedStub
        ? {
            answeredByStub: true,
            thirdParty: true,
            note: `Answered by third-party stub package ${matchedStub.packageName}`,
          }
        : {}),
    };
    seen.set(normalized, entry);
  };

  for (const dep of pkgDeps) record(dep, 'package.json');
  for (const dep of pubspecDeps) record(dep, 'pubspec.yaml');
  for (const imp of importSpecs) record(imp, 'import');

  const supported: CompatModuleEntry[] = [];
  const shimmed: CompatModuleEntry[] = [];
  const nativeRequired: CompatModuleEntry[] = [];

  for (const entry of seen.values()) {
    if (entry.tier === 'supported') supported.push(entry);
    else if (entry.tier === 'shimmed') shimmed.push(entry);
    else nativeRequired.push(entry);
  }

  const total = supported.length + shimmed.length + nativeRequired.length;
  const zeroVmReadinessPct =
    total === 0
      ? framework === 'unknown'
        ? 0
        : 100
      : Math.max(
          0,
          Math.min(100, Math.round(((supported.length + shimmed.length * 0.85) / total) * 100))
        );

  const installedNames = new Set<string>([...pkgDeps, ...seen.keys()]);
  const essentialsCoveragePct = computeEssentialsCoveragePct(
    installedNames.size > 0 ? installedNames : undefined
  );

  // Format clean display path for recommended commands
  const relDir = path.relative(process.cwd(), projectDir) || '.';
  let recommendedCommand: string;
  let buildCommand: string;

  switch (framework) {
    case 'openpeach-sdk':
      recommendedCommand = 'bunx @openpeach/cli serve --target demo';
      buildCommand = 'bunx @openpeach/cli test';
      break;
    case 'android-compose':
      recommendedCommand = `bunx @openpeach/cli run ${relDir} --device pixel-9`;
      buildCommand = `bunx @openpeach/cli build ${relDir} --device pixel-9`;
      break;
    case 'tauri':
      recommendedCommand = `bunx @openpeach/cli run ${relDir} --device macos-desktop`;
      buildCommand = `bunx @openpeach/cli build ${relDir} --device macos-desktop`;
      break;
    default:
      recommendedCommand = `bunx @openpeach/cli run ${relDir}`;
      buildCommand = `bunx @openpeach/cli build ${relDir}`;
      break;
  }

  const nativeVerifyHint =
    nativeRequired.length > 0
      ? `bunx @openpeach/cli verify ${relDir} --native`
      : undefined;

  return {
    projectDir,
    framework,
    detectedBy,
    scanDurationMs: Number((performance.now() - started).toFixed(2)),
    filesScanned: sourceFiles.length,
    zeroVmReadinessPct,
    modules: {
      supported,
      shimmed,
      nativeRequired,
    },
    recommendedCommand,
    buildCommand,
    ...(nativeVerifyHint ? { nativeVerifyHint } : {}),
    ...(reachReport.reactVersionWarning ? { reactVersionWarning: reachReport.reactVersionWarning } : {}),
    registryMatches: Array.from(matchedRegistryMap.values()),
    discoveredNativeCalls: reachReport.calls,
    stubPackages: reachReport.stubPackages,
    ...(reachReport.suggestedConfigSnippet
      ? { suggestedConfigSnippet: reachReport.suggestedConfigSnippet }
      : {}),
    essentialsCoveragePct,
  };
}

export function formatLibraryCompatLookup(
  result: LibraryLookupResult,
  options: FormatCompatReportOptions = {}
): string {
  const verbose = options.verbose === true;
  const lines: string[] = [];
  if (!result.found || !result.entry) {
    lines.push(`OpenPeach Compat Lookup: ${result.query}`);
    lines.push(`  Status: Not found in OpenPeach compatibility registry.`);
    if (result.related.length > 0) {
      lines.push(`  Related libraries:`);
      for (const rel of result.related) {
        lines.push(`    - ${rel.name} [${rel.status}, ${rel.implementationPct}%] (${rel.platform})`);
      }
    }
    return lines.join('\n');
  }

  const entry = result.entry;
  lines.push(`OpenPeach Compat Lookup: ${entry.name}`);
  lines.push(`  Platform:       ${entry.platform}`);
  lines.push(`  Status:         ${entry.status.toUpperCase()} (${entry.implementationPct}% implemented)`);
  lines.push(`  Category:       ${entry.category}`);
  lines.push(`  Visual Proof:   ${entry.visualProof ? 'yes' : 'no'}`);
  if (entry.supportedVersions) {
    lines.push(`  Versions:       ${entry.supportedVersions}`);
  }
  if (entry.essential) {
    lines.push(`  RN Essential:   yes`);
  }
  if (entry.missingNote) {
    lines.push(`  Notes:          ${entry.missingNote}`);
  }
  if (entry.replacement) {
    lines.push(`  Replacement:    ${entry.replacement}`);
  }
  if (verbose && result.related.length > 0) {
    lines.push('');
    lines.push(`  Related (${entry.category}):`);
    for (const rel of result.related) {
      lines.push(`    - ${rel.name} [${rel.status}, ${rel.implementationPct}%]`);
    }
  }
  return lines.join('\n');
}

export function formatCompatReport(
  report: CompatReport,
  options: FormatCompatReportOptions = {}
): string {
  const verbose = options.verbose === true;
  const lines: string[] = [];
  lines.push(`OpenPeach Compat Report`);
  lines.push(`  Project:    ${report.projectDir}`);
  lines.push(`  Framework:  ${report.framework} (via ${report.detectedBy})`);
  lines.push(`  Readiness:  ${report.zeroVmReadinessPct}% Zero-VM (${report.filesScanned} files scanned in ${report.scanDurationMs}ms)`);
  if (typeof report.essentialsCoveragePct === 'number') {
    lines.push(`  Essentials: ${report.essentialsCoveragePct}% RN Essentials coverage`);
  }
  lines.push('');

  const formatEntryMeta = (m: CompatModuleEntry): string => {
    const parts: string[] = [];
    if (verbose && typeof m.implementationPct === 'number') {
      parts.push(`${m.implementationPct}%`);
    }
    if (verbose && m.supportedVersions) {
      parts.push(`versions: ${m.supportedVersions}`);
    }
    if (verbose && m.visualProof) {
      parts.push('visual-proof');
    }
    if (m.answeredByStub) {
      parts.push('third-party stub');
    }
    if (m.note) {
      parts.push(m.note);
    }
    if (verbose && m.replacement) {
      parts.push(`replacement: ${m.replacement}`);
    }
    return parts.length > 0 ? ` (${parts.join('; ')})` : '';
  };

  if (report.modules.supported.length > 0) {
    lines.push(`  [SUPPORTED] (${report.modules.supported.length})`);
    for (const m of report.modules.supported) {
      lines.push(`    - ${m.name}${verbose ? formatEntryMeta(m) : ''}`);
    }
  }
  if (report.modules.shimmed.length > 0) {
    lines.push(`  [SHIMMED] (${report.modules.shimmed.length})`);
    for (const m of report.modules.shimmed) {
      lines.push(`    - ${m.name}${formatEntryMeta(m)}`);
    }
  }
  if (report.modules.nativeRequired.length > 0) {
    lines.push(`  [NATIVE REQUIRED] (${report.modules.nativeRequired.length})`);
    for (const m of report.modules.nativeRequired) {
      lines.push(`    - ${m.name}${formatEntryMeta(m)}`);
    }
  }

  if (report.stubPackages && report.stubPackages.length > 0) {
    lines.push('');
    lines.push(`  [STUB PACKAGES] (${report.stubPackages.length})`);
    for (const stub of report.stubPackages) {
      lines.push(`    - ${stub.packageName} -> ${stub.targetModule} (answeredByStub, thirdParty)`);
    }
  }

  if (report.reactVersionWarning) {
    lines.push('');
    lines.push(`  [REACT COMPAT WARNING] ${report.reactVersionWarning.summary}`);
    if (verbose) {
      for (const issue of report.reactVersionWarning.issues) {
        const loc = issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ''}: ` : '';
        lines.push(`    - [${issue.kind}] ${loc}${issue.message}`);
      }
    }
  }

  if (verbose && report.discoveredNativeCalls && report.discoveredNativeCalls.length > 0) {
    lines.push('');
    lines.push(`  [NATIVE API REACH] (${report.discoveredNativeCalls.length} call sites)`);
    for (const call of report.discoveredNativeCalls.slice(0, 30)) {
      const target = call.viewName && call.viewName !== call.moduleName
        ? `${call.moduleName}:${call.viewName}`
        : call.moduleName;
      const stubNote = call.answeredByStub && call.stubPackage ? ` via ${call.stubPackage}` : '';
      lines.push(`    - [${call.status}] ${call.kind} ${target} (${call.file}:${call.line})${stubNote}`);
    }
  }

  if (report.suggestedConfigSnippet) {
    lines.push('');
    lines.push(`  [SUGGESTED openpeach.config.ts STUBS]`);
    for (const snippetLine of report.suggestedConfigSnippet.split('\n')) {
      lines.push(`    ${snippetLine}`);
    }
  }

  lines.push('');
  lines.push(`  Run:   ${report.recommendedCommand}`);
  lines.push(`  Build: ${report.buildCommand}`);
  if (report.nativeVerifyHint) {
    lines.push(`  Native verify: ${report.nativeVerifyHint}`);
  }
  return lines.join('\n');
}

export async function runDoctorCommand(args: string[]): Promise<number> {
  const json = args.includes('--json');
  const report = runDoctorChecks();
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatDoctorReport(report));
  }
  return report.ok ? 0 : 1;
}

const COMPAT_USAGE =
  'Usage: openpeach compat [package-name | project-dir] [--app <dir>] [--source <path>] [--verbose] [--json]';

function looksLikeFilesystemPath(arg: string): boolean {
  if (arg === '.' || arg === '..') return true;
  if (arg.startsWith('/') || arg.startsWith('./') || arg.startsWith('../') || arg.startsWith('~')) {
    return true;
  }
  if (/^[A-Za-z]:[\\/]/.test(arg)) return true;
  if (arg.includes('\\')) return true;
  // Scoped npm package names (`@scope/pkg`) have exactly one `/` and start with `@`
  if (arg.startsWith('@')) {
    return arg.split('/').length > 2;
  }
  return arg.includes('/');
}

export async function runCompatCommand(args: string[]): Promise<number> {
  let json = false;
  let verbose = false;
  let help = false;
  let appDir: string | undefined;
  let sourcePath: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') {
      json = true;
    } else if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--app') {
      appDir = args[++i];
    } else if (arg.startsWith('--app=')) {
      appDir = arg.slice('--app='.length);
    } else if (arg === '--source') {
      sourcePath = args[++i];
    } else if (arg.startsWith('--source=')) {
      sourcePath = arg.slice('--source='.length);
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }

  if (help) {
    console.log(COMPAT_USAGE);
    return 0;
  }

  const targetArg = positional[0];

  // Single-package lookup mode when positional arg is a library name (and --app/--source not forcing project scan)
  if (targetArg && !appDir && !sourcePath) {
    const existsAsDir = fs.existsSync(targetArg) && fs.statSync(targetArg).isDirectory();
    if (!existsAsDir) {
      const lookup = lookupLibraryCompat(targetArg);
      if (lookup.found || !looksLikeFilesystemPath(targetArg)) {
        if (json) {
          console.log(JSON.stringify({ ok: lookup.found, mode: 'library', ...lookup }, null, 2));
        } else {
          console.log(formatLibraryCompatLookup(lookup, { verbose }));
        }
        return lookup.found ? 0 : 1;
      }
    }
  }

  // Project scan mode
  let resolvedDir = appDir ?? targetArg;
  if (!resolvedDir && sourcePath) {
    const absSource = path.resolve(sourcePath);
    resolvedDir =
      fs.existsSync(absSource) && fs.statSync(absSource).isDirectory()
        ? absSource
        : path.dirname(absSource);
  }
  if (!resolvedDir) {
    resolvedDir = process.cwd();
  }

  try {
    const report = scanProjectCompat(resolvedDir, {
      ...(sourcePath ? { sourcePath } : {}),
    });
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatCompatReport(report, { verbose }));
    }
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (json) {
      console.log(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      console.error(`Error: ${message}`);
    }
    return 1;
  }
}
