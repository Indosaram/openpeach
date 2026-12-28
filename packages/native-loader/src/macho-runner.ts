/**
 * @openpeach/native-loader — Zero-Xcode / Zero-Simulator ARM64 iOS Mach-O Native Loader
 *
 * Rewrites an unencrypted `arm64-apple-ios` Mach-O executable to `arm64-apple-macos`,
 * redirects `/System/Library/Frameworks/UIKit.framework/UIKit` to our clean-room
 * `@rpath/libOpenPeachUIKit.dylib`, ad-hoc signs it, and executes it directly as a
 * native macOS process (`Bun.spawnSync`) with ZERO Xcode Simulator (`xcrun simctl`).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_DEVICE_PRESET_ID,
  computeLayout,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  resolveDevicePreset,
  type DevicePresetId,
  type SceneNodeInput,
} from '../../core/src/index.ts';
import { resolveWebDeviceIdentity } from './web-device-identity.ts';

export interface NativeSceneFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeSceneNode {
  id: string;
  className: string;
  type: 'window' | 'view' | 'text' | 'button' | 'input' | 'vstack' | 'hstack' | 'scroll';
  frame: NativeSceneFrame;
  alpha?: number;
  hidden?: boolean;
  backgroundColor?: string;
  text?: string;
  placeholder?: string;
  textColor?: string;
  fontSize?: number;
  fontWeight?: number;
  interactive?: boolean;
  spacing?: number;
  title?: string;
  accessibilityIdentifier?: string;
  accessibilityLabel?: string;
  children: NativeSceneNode[];
}

export interface NativeScenePayload {
  runtime: string;
  zeroVm: boolean;
  delegateClass: string;
  viewport: {
    width: number;
    height: number;
    scale: number;
    safeArea?: { top: number; bottom: number; left: number; right: number };
  };
  nodeCount: number;
  root: NativeSceneNode;
}

export interface MachOCompatibilityReport {
  inputPath: string;
  binaryPath: string;
  arch: string;
  platform: string;
  encrypted: boolean;
  linkedLibraries: string[];
  supportedFrameworks: string[];
  unsupportedFrameworks: string[];
  undefinedUiKitSymbolCount: number;
  canRunZeroVm: boolean;
  reason: string;
}

export interface NativeZeroVmOptions {
  /** Path to an `.ipa`, `.app` directory, or standalone arm64 Mach-O executable. */
  ipaOrBinaryPath: string;
  /** Optional explicit path to `libOpenPeachUIKit.dylib`. Built on demand if omitted. */
  dylibPath?: string;
  /** Optional output directory when building `libOpenPeachUIKit.dylib` on demand. */
  dylibOutDir?: string;
  /** Optional working directory for the rewritten binary and scene JSON. */
  workDir?: string;
  /** Optional PNG output path for the Skia-rendered screenshot of the live UIWindow tree. */
  screenshotOutPath?: string;
  /** Optional PNG output path for capturing the live AppKit/WKWebView window rendered by the process itself. */
  captureWindowPngPath?: string;
  /** Bounded timeout in ms to wait for WKWebView navigation finished + first non-empty paint (returns success:false on expiry). */
  captureTimeoutMs?: number;
  /** Launch with AppKit NSApplication GUI run loop enabled. */
  guiMode?: boolean;
  /** Optional extra environment variables passed to the executed process (HOME and CFFIXED_USER_HOME default to a directory under workDir). */
  env?: Record<string, string>;
  /** Optional JSON output path for the raw emitted SceneTree. */
  sceneOutPath?: string;
  /** Device preset (default: `DEFAULT_DEVICE_PRESET_ID`, `'iphone-17-pro'`). Passed to the UIKit shim and Skia renderer. */
  device?: DevicePresetId;
  /** Process execution timeout in ms (default: 20000). */
  timeoutMs?: number;
}

export interface NativeZeroVmResult {
  success: boolean;
  zeroVm: true;
  inputPath: string;
  rewrittenBinaryPath: string;
  dylibPath: string;
  beforePlatform: string;
  afterPlatform: string;
  exitCode: number;
  durationMs: number;
  scene: NativeScenePayload | null;
  nodeCount: number;
  interactiveCount: number;
  screenshotPath: string | null;
  screenshotBytes: number;
  stdout: string;
  stderr: string;
  error: string | null;
  compatibility: MachOCompatibilityReport;
}

/** Apple system frameworks natively available on macOS or shimmed by `libOpenPeachUIKit.dylib`. */
const SUPPORTED_FRAMEWORK_PREFIXES = [
  '/System/Library/Frameworks/UIKit.framework/',
  '/System/Library/Frameworks/SafariServices.framework/',
  '/System/Library/Frameworks/Foundation.framework/',
  '/System/Library/Frameworks/CoreFoundation.framework/',
  '/System/Library/Frameworks/CoreGraphics.framework/',
  '/System/Library/Frameworks/QuartzCore.framework/',
  '/System/Library/Frameworks/Metal.framework/',
  '/System/Library/Frameworks/MetalKit.framework/',
  '/System/Library/Frameworks/WebKit.framework/',
  '/System/Library/Frameworks/AVFoundation.framework/',
  '/System/Library/Frameworks/CoreMedia.framework/',
  '/System/Library/Frameworks/CoreServices.framework/',
  '/System/Library/Frameworks/ImageIO.framework/',
  '/System/Library/Frameworks/Photos.framework/',
  '/System/Library/Frameworks/PhotosUI.framework/',
  '/System/Library/Frameworks/UserNotifications.framework/',
  '/System/Library/Frameworks/Security.framework/',
  '/System/Library/Frameworks/CFNetwork.framework/',
  '/System/Library/Frameworks/SystemConfiguration.framework/',
  '/usr/lib/libobjc.',
  '/usr/lib/libSystem.',
  '/usr/lib/libc++.',
  '/usr/lib/libz.',
  '/usr/lib/libsqlite3.',
  '/usr/lib/swift/',
  '@rpath/libOpenPeachUIKit.dylib',
];

function runSync(cmd: string[], opts?: { env?: Record<string, string>; timeoutMs?: number }): {
  exitCode: number;
  stdout: string;
  stderr: string;
} {
  const proc = Bun.spawnSync(cmd, {
    stdout: 'pipe',
    stderr: 'pipe',
    env: opts?.env ? { ...process.env, ...opts.env } : process.env,
    timeout: opts?.timeoutMs,
  });
  return {
    exitCode: proc.exitCode ?? -1,
    stdout: proc.stdout ? new TextDecoder().decode(proc.stdout) : '',
    stderr: proc.stderr ? new TextDecoder().decode(proc.stderr) : '',
  };
}

/**
 * Ensures `libOpenPeachUIKit.dylib` is compiled for `arm64-apple-macos14.0` and ad-hoc signed.
 * Keeps the compiled dylib outside the npm package tarball (`~/.openpeach/native/` by default).
 */
export async function ensureOpenPeachUIKitDylib(outDir?: string): Promise<string> {
  const targetDir = outDir || path.join(os.homedir(), '.openpeach', 'native');
  fs.mkdirSync(targetDir, { recursive: true });
  const dylibPath = path.join(targetDir, 'libOpenPeachUIKit.dylib');

  const moduleDir = path.dirname(new URL(import.meta.url).pathname);
  const candidateNativeDirs = [
    path.resolve(moduleDir, '../native'),
    path.resolve(moduleDir, '../packages/native-loader/native'),
    path.resolve(process.cwd(), 'packages/native-loader/native'),
  ];
  const nativeDir =
    candidateNativeDirs.find((d) => fs.existsSync(path.join(d, 'OpenPeachUIKit.mm'))) ?? null;
  if (!nativeDir) {
    if (fs.existsSync(dylibPath)) return dylibPath;
    throw new Error(
      `OpenPeachUIKit native sources not found (checked ${candidateNativeDirs.join(', ')})`,
    );
  }

  const mmSources = [
    'OpenPeachDeviceConfig.mm',
    'OpenPeachUIKitCore.mm',
    'OpenPeachWebKitHost.mm',
    'OpenPeachUIKit.mm',
  ].map((f) => path.join(nativeDir, f));
  const headerFiles = ['OpenPeachDeviceConfig.h', 'OpenPeachUIKitInternal.h'].map((f) =>
    path.join(nativeDir, f),
  );
  const allTrackedSources = [...mmSources, ...headerFiles];

  const dylibMtime = fs.existsSync(dylibPath) ? fs.statSync(dylibPath).mtimeMs : 0;
  const needsBuild =
    !fs.existsSync(dylibPath) ||
    allTrackedSources.some((p) => fs.existsSync(p) && fs.statSync(p).mtimeMs > dylibMtime);

  if (needsBuild) {
    const build = runSync([
      '/usr/bin/clang++',
      '-std=c++17',
      '-fobjc-arc',
      '-shared',
      '-arch',
      'arm64',
      '-mmacosx-version-min=14.0',
      `-I${nativeDir}`,
      '-framework',
      'Foundation',
      '-framework',
      'CoreGraphics',
      '-framework',
      'AppKit',
      '-framework',
      'QuartzCore',
      '-framework',
      'WebKit',
      '-install_name',
      '@rpath/libOpenPeachUIKit.dylib',
      '-o',
      dylibPath,
      ...mmSources,
    ]);
    if (build.exitCode !== 0) {
      throw new Error(`Failed to compile libOpenPeachUIKit.dylib: ${build.stderr || build.stdout}`);
    }
    runSync(['/usr/bin/codesign', '--force', '--sign', '-', dylibPath]);
  }

  return dylibPath;
}

/**
 * Resolves an `.ipa`, `.app`, or standalone Mach-O path to a concrete executable file path.
 * Returns `{ binaryPath, cleanupDir }` where `cleanupDir` is set if an `.ipa` was extracted.
 */
function resolveExecutablePath(ipaOrBinaryPath: string): {
  binaryPath: string;
  appDir: string | null;
  cleanupDir: string | null;
} {
  const absPath = path.resolve(ipaOrBinaryPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Input not found: ${absPath}`);
  }

  const stat = fs.statSync(absPath);
  if (stat.isFile() && absPath.toLowerCase().endsWith('.ipa')) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-native-ipa-'));
    const unzip = runSync(['/usr/bin/unzip', '-q', '-o', absPath, '-d', tmpDir]);
    if (unzip.exitCode !== 0) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      throw new Error(`Failed to unzip .ipa: ${unzip.stderr || unzip.stdout}`);
    }
    const appDir = findAppDir(tmpDir);
    if (!appDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      throw new Error(`No .app bundle found inside ${absPath}`);
    }
    return { binaryPath: findMainExecutableInApp(appDir), appDir, cleanupDir: tmpDir };
  }

  if (stat.isDirectory() && absPath.toLowerCase().endsWith('.app')) {
    return { binaryPath: findMainExecutableInApp(absPath), appDir: absPath, cleanupDir: null };
  }

  return { binaryPath: absPath, appDir: null, cleanupDir: null };
}

function findAppDir(rootDir: string): string | null {
  const payloadDir = path.join(rootDir, 'Payload');
  const searchDirs = fs.existsSync(payloadDir) ? [payloadDir, rootDir] : [rootDir];
  for (const dir of searchDirs) {
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith('.app')) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isDirectory()) return full;
      }
    }
  }
  return null;
}

function findMainExecutableInApp(appDir: string): string {
  const plistPath = path.join(appDir, 'Info.plist');
  if (fs.existsSync(plistPath)) {
    const pl = runSync(['/usr/bin/plutil', '-extract', 'CFBundleExecutable', 'raw', '-o', '-', plistPath]);
    if (pl.exitCode === 0 && pl.stdout.trim()) {
      const candidate = path.join(appDir, pl.stdout.trim());
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  const stem = path.basename(appDir, '.app');
  const fallback = path.join(appDir, stem);
  if (fs.existsSync(fallback)) return fallback;
  throw new Error(`Could not locate main Mach-O executable inside ${appDir}`);
}

function parseVtoolPlatform(vtoolOut: string): string {
  const match = vtoolOut.match(/platform\s+([A-Z0-9_]+)/);
  return match ? match[1] : 'UNKNOWN';
}

function parseMachOArch(fileOut: string): string {
  if (fileOut.includes('arm64')) return 'arm64';
  if (fileOut.includes('x86_64')) return 'x86_64';
  return 'unknown';
}

function isEncryptedMachO(binaryPath: string): boolean {
  const otool = runSync(['/usr/bin/otool', '-l', binaryPath]);
  const m = otool.stdout.match(/cryptid\s+(\d+)/);
  return m ? Number(m[1]) !== 0 : false;
}

function extractFrameworkName(libPath: string): string {
  const fw = libPath.match(/\/([^/]+)\.framework\//);
  if (fw) return fw[1];
  return path.basename(libPath);
}

/**
 * Inspects an `.ipa`, `.app`, or Mach-O binary and honestly reports whether it can run
 * directly under OpenPeach's Zero-VM native loader or which Apple frameworks are missing.
 */
export async function analyzeMachOForNativeLoader(
  binaryOrIpaPath: string,
): Promise<MachOCompatibilityReport> {
  const { binaryPath, cleanupDir } = resolveExecutablePath(binaryOrIpaPath);
  try {
    const fileRes = runSync(['/usr/bin/file', binaryPath]);
    const arch = parseMachOArch(fileRes.stdout);
    const vtoolRes = runSync(['/usr/bin/vtool', '-show-build', binaryPath]);
    const platform = parseVtoolPlatform(vtoolRes.stdout);
    const encrypted = isEncryptedMachO(binaryPath);

    const otoolRes = runSync(['/usr/bin/otool', '-L', binaryPath]);
    const linkedLibraries = otoolRes.stdout
      .split('\n')
      .slice(1)
      .map((line) => line.trim().split(' ')[0])
      .filter((lib) => lib.length > 0);

    const supportedFrameworks: string[] = [];
    const unsupportedFrameworks: string[] = [];

    for (const lib of linkedLibraries) {
      const supported = SUPPORTED_FRAMEWORK_PREFIXES.some((prefix) => lib.startsWith(prefix));
      const name = extractFrameworkName(lib);
      if (supported) {
        if (!supportedFrameworks.includes(name)) supportedFrameworks.push(name);
      } else {
        if (!unsupportedFrameworks.includes(name)) unsupportedFrameworks.push(name);
      }
    }

    const nmRes = runSync(['/usr/bin/nm', '-u', binaryPath]);
    const undefinedUiKitSymbolCount = nmRes.stdout
      .split('\n')
      .filter((l) => l.includes('UI') || l.includes('OBJC_CLASS_$_UI')).length;

    let canRunZeroVm = true;
    let reason = 'Compatible with Zero-VM native macOS execution via libOpenPeachUIKit.dylib.';

    if (encrypted) {
      canRunZeroVm = false;
      reason = 'Mach-O binary is FairPlay encrypted (cryptid != 0); cannot execute without decryption.';
    } else if (arch !== 'arm64') {
      canRunZeroVm = false;
      reason = `Unsupported Mach-O architecture (${arch}); Apple Silicon arm64 required.`;
    } else if (unsupportedFrameworks.length > 0) {
      canRunZeroVm = false;
      reason = `Links ${unsupportedFrameworks.length} unshimmed framework(s): ${unsupportedFrameworks.join(', ')}.`;
    }

    return {
      inputPath: path.resolve(binaryOrIpaPath),
      binaryPath,
      arch,
      platform,
      encrypted,
      linkedLibraries,
      supportedFrameworks,
      unsupportedFrameworks,
      undefinedUiKitSymbolCount,
      canRunZeroVm,
      reason,
    };
  } finally {
    if (cleanupDir) {
      fs.rmSync(cleanupDir, { recursive: true, force: true });
    }
  }
}

function convertNativeNodeToSceneNode(node: NativeSceneNode): SceneNodeInput {
  const style: Record<string, unknown> = {
    position: 'absolute',
    left: node.frame.x,
    top: node.frame.y,
    width: node.frame.width,
    height: node.frame.height,
    opacity: node.hidden ? 0 : (node.alpha ?? 1),
  };

  if (node.backgroundColor) {
    style.backgroundColor = node.backgroundColor;
  }

  if (node.type === 'text') {
    return {
      id: node.id,
      type: 'text',
      text: node.text ?? '',
      style: {
        ...style,
        color: node.textColor ?? '#000000',
        fontSize: node.fontSize ?? 17,
        fontWeight: String(node.fontWeight ?? 400),
      },
      children: (node.children ?? []).map(convertNativeNodeToSceneNode),
    };
  }

  if (node.type === 'button') {
    return {
      id: node.id,
      type: 'box',
      accessibilityRole: 'button',
      accessibilityLabel: node.accessibilityLabel ?? node.text ?? 'Button',
      style: {
        ...style,
        backgroundColor: node.backgroundColor ?? '#007AFF',
        borderRadius: 10,
        justifyContent: 'center',
        alignItems: 'center',
      },
      children: [
        {
          id: `${node.id}_label`,
          type: 'text',
          text: node.text ?? 'Button',
          style: {
            color: node.textColor ?? '#FFFFFF',
            fontSize: node.fontSize ?? 16,
            fontWeight: '600',
          },
          children: [],
        },
      ],
    };
  }

  if (node.type === 'input') {
    return {
      id: node.id,
      type: 'box',
      accessibilityRole: 'textfield',
      accessibilityLabel: node.accessibilityLabel ?? node.placeholder ?? 'TextField',
      style: {
        ...style,
        backgroundColor: node.backgroundColor ?? '#F2F2F7',
        borderRadius: 8,
        borderWidth: 1,
        borderColor: '#C7C7CC',
        paddingHorizontal: 12,
        justifyContent: 'center',
      },
      children: [
        {
          id: `${node.id}_value`,
          type: 'text',
          text: node.text || node.placeholder || '',
          style: {
            color: node.text ? (node.textColor ?? '#000000') : '#8E8E93',
            fontSize: node.fontSize ?? 15,
          },
          children: [],
        },
      ],
    };
  }

  return {
    id: node.id,
    type: 'box',
    accessibilityLabel: node.accessibilityLabel ?? node.title,
    style,
    children: (node.children ?? []).map(convertNativeNodeToSceneNode),
  };
}

function countInteractive(node: NativeSceneNode): number {
  let count = node.interactive ? 1 : 0;
  for (const child of node.children ?? []) {
    count += countInteractive(child);
  }
  return count;
}

/**
 * Rewrites an arm64 iOS Mach-O binary (`IOS -> MACOS`, `UIKit -> @rpath/libOpenPeachUIKit.dylib`),
 * ad-hoc signs it, executes it directly on macOS with ZERO `simctl` / Xcode Simulator,
 * captures the live UIWindow SceneTree JSON, and renders it to PNG via Skia.
 */
export async function rewriteAndRunMachOZeroVm(
  options: NativeZeroVmOptions,
): Promise<NativeZeroVmResult> {
  const startedAt = Date.now();
  const dylibPath = options.dylibPath || (await ensureOpenPeachUIKitDylib(options.dylibOutDir));
  const dylibDir = path.dirname(dylibPath);
  const compatibility = await analyzeMachOForNativeLoader(options.ipaOrBinaryPath);

  const workDir = options.workDir
    ? path.resolve(options.workDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-zero-vm-'));
  fs.mkdirSync(workDir, { recursive: true });

  const { binaryPath, appDir, cleanupDir } = resolveExecutablePath(options.ipaOrBinaryPath);
  const exeName = path.basename(binaryPath);

  // When running from an .ipa or .app, package the rewritten executable inside a
  // proper macOS .app bundle (Contents/MacOS/<exe>, Contents/Info.plist, Contents/Resources/)
  // so macOS system frameworks (e.g. UNUserNotificationCenter, NSBundle) see a valid
  // bundleProxyForCurrentProcess instead of throwing NSInternalInconsistencyException.
  let macAppBundlePath: string | null = null;
  let rewrittenBinaryPath: string;
  if (appDir) {
    macAppBundlePath = path.join(workDir, path.basename(appDir));
    const contentsDir = path.join(macAppBundlePath, 'Contents');
    const macOsDir = path.join(contentsDir, 'MacOS');
    const resourcesDir = path.join(contentsDir, 'Resources');
    fs.rmSync(macAppBundlePath, { recursive: true, force: true });
    fs.mkdirSync(macOsDir, { recursive: true });
    fs.mkdirSync(resourcesDir, { recursive: true });

    const plistSrc = path.join(appDir, 'Info.plist');
    if (fs.existsSync(plistSrc)) {
      fs.copyFileSync(plistSrc, path.join(contentsDir, 'Info.plist'));
    }
    const pkgInfoSrc = path.join(appDir, 'PkgInfo');
    if (fs.existsSync(pkgInfoSrc)) {
      fs.copyFileSync(pkgInfoSrc, path.join(contentsDir, 'PkgInfo'));
    }
    for (const entry of fs.readdirSync(appDir)) {
      if (entry === exeName || entry === 'Info.plist' || entry === 'PkgInfo' || entry === '_CodeSignature') {
        continue;
      }
      fs.cpSync(path.join(appDir, entry), path.join(resourcesDir, entry), { recursive: true });
    }
    rewrittenBinaryPath = path.join(macOsDir, exeName);
  } else {
    rewrittenBinaryPath = path.join(workDir, `${exeName}_macos_zerovm`);
  }
  const sceneOutPath = options.sceneOutPath || path.join(workDir, 'scene.json');

  try {
    const beforeVtool = runSync(['/usr/bin/vtool', '-show-build', binaryPath]);
    const beforePlatform = parseVtoolPlatform(beforeVtool.stdout);

    // 1. Rewrite LC_BUILD_VERSION: IOS (2) -> MACOS (1)
    const vtool = runSync([
      '/usr/bin/vtool',
      '-set-build-version',
      'macos',
      '14.0',
      '14.0',
      '-replace',
      '-output',
      rewrittenBinaryPath,
      binaryPath,
    ]);
    if (vtool.exitCode !== 0) {
      return {
        success: false,
        zeroVm: true,
        inputPath: path.resolve(options.ipaOrBinaryPath),
        rewrittenBinaryPath,
        dylibPath,
        beforePlatform,
        afterPlatform: beforePlatform,
        exitCode: vtool.exitCode,
        durationMs: Date.now() - startedAt,
        scene: null,
        nodeCount: 0,
        interactiveCount: 0,
        screenshotPath: null,
        screenshotBytes: 0,
        stdout: vtool.stdout,
        stderr: vtool.stderr,
        error: `vtool rewrite failed: ${vtool.stderr || vtool.stdout}`,
        compatibility,
      };
    }

    // 2. Rewrite iOS-only framework load commands -> @rpath/libOpenPeachUIKit.dylib + add rpath
    for (const iosFw of [
      '/System/Library/Frameworks/UIKit.framework/UIKit',
      '/System/Library/Frameworks/SafariServices.framework/SafariServices',
    ]) {
      runSync([
        '/usr/bin/install_name_tool',
        '-change',
        iosFw,
        '@rpath/libOpenPeachUIKit.dylib',
        rewrittenBinaryPath,
      ]);
    }
    runSync([
      '/usr/bin/install_name_tool',
      '-add_rpath',
      dylibDir,
      rewrittenBinaryPath,
    ]);

    // 3. Ad-hoc codesign for Apple Silicon execution
    fs.chmodSync(rewrittenBinaryPath, 0o755);
    const signTarget = macAppBundlePath ?? rewrittenBinaryPath;
    const sign = runSync(['/usr/bin/codesign', '--force', '--sign', '-', signTarget]);
    if (sign.exitCode !== 0) {
      throw new Error(`codesign failed: ${sign.stderr || sign.stdout}`);
    }

    const afterVtool = runSync(['/usr/bin/vtool', '-show-build', rewrittenBinaryPath]);
    const afterPlatform = parseVtoolPlatform(afterVtool.stdout);

    // 4. Execute directly as a native macOS process (ZERO Xcode, ZERO simctl!)
    const device = resolveDevicePreset(options.device ?? DEFAULT_DEVICE_PRESET_ID);
    const webIdentity = resolveWebDeviceIdentity(device);
    const defaultHomeDir = path.join(workDir, 'home');
    fs.mkdirSync(defaultHomeDir, { recursive: true });

    const captureWindowPngPath = options.captureWindowPngPath
      ? path.resolve(options.captureWindowPngPath)
      : null;
    if (captureWindowPngPath) {
      fs.mkdirSync(path.dirname(captureWindowPngPath), { recursive: true });
      if (fs.existsSync(captureWindowPngPath)) fs.unlinkSync(captureWindowPngPath);
    }

    const processTimeoutMs = options.timeoutMs ?? 20000;
    const captureTimeoutMs =
      options.captureTimeoutMs ?? Math.max(1000, processTimeoutMs - 1500);

    const execEnv: Record<string, string> = {
      HOME: defaultHomeDir,
      CFFIXED_USER_HOME: defaultHomeDir,
      ...(options.env ?? {}),
      OPENPEACH_SCENE_OUT: sceneOutPath,
      DYLD_LIBRARY_PATH: dylibDir,
      OPENPEACH_DEVICE_WIDTH: String(device.width),
      OPENPEACH_DEVICE_HEIGHT: String(device.height),
      OPENPEACH_DEVICE_SCALE: String(device.scale),
      OPENPEACH_SAFE_AREA_TOP: String(device.safeArea.top),
      OPENPEACH_SAFE_AREA_BOTTOM: String(device.safeArea.bottom),
      OPENPEACH_SAFE_AREA_LEFT: String(device.safeArea.left),
      OPENPEACH_SAFE_AREA_RIGHT: String(device.safeArea.right),
      OPENPEACH_SAFE_AREA_LANDSCAPE_TOP: String(device.safeAreaLandscape.top),
      OPENPEACH_SAFE_AREA_LANDSCAPE_BOTTOM: String(device.safeAreaLandscape.bottom),
      OPENPEACH_SAFE_AREA_LANDSCAPE_LEFT: String(device.safeAreaLandscape.left),
      OPENPEACH_SAFE_AREA_LANDSCAPE_RIGHT: String(device.safeAreaLandscape.right),
      OPENPEACH_DEVICE_FPS: String(device.fps),
      OPENPEACH_WEB_USER_AGENT: webIdentity.userAgent,
      OPENPEACH_WEB_PLATFORM: webIdentity.platform,
      OPENPEACH_WEB_VENDOR: webIdentity.vendor,
      OPENPEACH_WEB_MAX_TOUCH_POINTS: String(webIdentity.maxTouchPoints),
      OPENPEACH_WEB_POINTER: webIdentity.pointer,
      OPENPEACH_WEB_HOVER: webIdentity.hover,
      OPENPEACH_WEB_HAS_TOUCH: webIdentity.hasTouch ? '1' : '0',
    };
    if (options.guiMode || captureWindowPngPath) {
      execEnv.OPENPEACH_GUI_MODE = '1';
    }
    const captureErrorOutPath = path.join(workDir, 'capture-error.txt');
    if (fs.existsSync(captureErrorOutPath)) fs.unlinkSync(captureErrorOutPath);
    if (captureWindowPngPath) {
      execEnv.OPENPEACH_CAPTURE_PNG = captureWindowPngPath;
      execEnv.OPENPEACH_CAPTURE_ERROR_OUT = captureErrorOutPath;
      execEnv.OPENPEACH_CAPTURE_TIMEOUT_MS = String(captureTimeoutMs);
      execEnv.OPENPEACH_AUTO_EXIT = '1';
    }

    const exec = runSync([rewrittenBinaryPath], {
      env: execEnv,
      timeoutMs: processTimeoutMs,
    });

    let scene: NativeScenePayload | null = null;
    if (fs.existsSync(sceneOutPath)) {
      scene = JSON.parse(fs.readFileSync(sceneOutPath, 'utf-8')) as NativeScenePayload;
    } else {
      const marker = '__OPENPEACH_SCENE_JSON__:';
      const line = exec.stdout.split('\n').find((l) => l.startsWith(marker));
      if (line) {
        scene = JSON.parse(line.slice(marker.length)) as NativeScenePayload;
        fs.writeFileSync(sceneOutPath, JSON.stringify(scene, null, 2), 'utf-8');
      }
    }

    let screenshotPath: string | null = null;
    let screenshotBytes = 0;

    if (captureWindowPngPath && fs.existsSync(captureWindowPngPath)) {
      screenshotPath = captureWindowPngPath;
      screenshotBytes = fs.statSync(captureWindowPngPath).size;
    } else if (scene && options.screenshotOutPath) {
      await installSkiaTextMeasurer();
      const rootInput = convertNativeNodeToSceneNode(scene.root);
      const layoutTree = computeLayout(rootInput, {
        x: 0,
        y: 0,
        width: scene.viewport.width || device.width,
        height: scene.viewport.height || device.height,
      });
      const rendered = await renderSceneWithSkia(layoutTree, {
        device: device.id,
        width: scene.viewport.width || device.width,
        height: scene.viewport.height || device.height,
        scale: device.scale,
      });
      fs.mkdirSync(path.dirname(path.resolve(options.screenshotOutPath)), { recursive: true });
      fs.writeFileSync(options.screenshotOutPath, rendered.png);
      screenshotPath = path.resolve(options.screenshotOutPath);
      screenshotBytes = rendered.png.byteLength;
    }

    const hasWindowCapture = captureWindowPngPath !== null && screenshotBytes > 0;
    const succeeded = captureWindowPngPath
      ? exec.exitCode === 0 && hasWindowCapture
      : exec.exitCode === 0 && scene !== null;

    let errorMessage: string | null = null;
    if (!succeeded) {
      const captureErrFile = fs.existsSync(captureErrorOutPath)
        ? fs.readFileSync(captureErrorOutPath, 'utf-8').trim()
        : '';
      const stderrLines = exec.stderr
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      const shimError =
        stderrLines.find((l) => l.includes('CAPTURE_FAILED:') || l.includes('FATAL:')) ?? null;
      if (captureErrFile) {
        errorMessage = captureErrFile;
      } else if (shimError) {
        errorMessage = shimError;
      } else if (captureWindowPngPath && !hasWindowCapture) {
        errorMessage =
          stderrLines[stderrLines.length - 1] ||
          `Window capture did not produce a PNG (exitCode=${exec.exitCode})`;
      } else {
        errorMessage =
          exec.stderr.trim() || `Native process exited with code ${exec.exitCode}`;
      }
    }

    return {
      success: succeeded,
      zeroVm: true,
      inputPath: path.resolve(options.ipaOrBinaryPath),
      rewrittenBinaryPath,
      dylibPath,
      beforePlatform,
      afterPlatform,
      exitCode: exec.exitCode,
      durationMs: Date.now() - startedAt,
      scene,
      nodeCount: scene?.nodeCount ?? 0,
      interactiveCount: scene ? countInteractive(scene.root) : 0,
      screenshotPath,
      screenshotBytes,
      stdout: exec.stdout,
      stderr: exec.stderr,
      error: errorMessage,
      compatibility,
    };
  } finally {
    if (cleanupDir) {
      fs.rmSync(cleanupDir, { recursive: true, force: true });
    }
  }
}
