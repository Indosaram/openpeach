/**
 * Compiles the UNMODIFIED upstream `expo/expo` `HapticsModule.swift` against
 * `swift/OpenPeachExpoModulesCore` via `swiftc` into `libExpoHaptics.dylib` and loads it
 * into `NativeModules.ExpoHaptics` via `bun:ffi`. Host-only (Bun); not part of app bundles.
 */

import fs from 'node:fs';
import path from 'node:path';
import { dlopen, FFIType, CString, suffix, type Pointer } from 'bun:ffi';
import { registerNativeModule } from './index.ts';

export interface RecordedHapticEvent {
  kind: 'notification' | 'impact' | 'selection';
  style: string;
  prepared: boolean;
  timestampMs: number;
}

export interface ExpoHapticsNativeModule extends Record<string, unknown> {
  readonly moduleName: string;
  notificationAsync: (type: 'success' | 'warning' | 'error') => Promise<void>;
  impactAsync: (style: 'light' | 'medium' | 'heavy' | 'soft' | 'rigid') => Promise<void>;
  selectionAsync: () => Promise<void>;
  getEventCount: () => number;
  getRecordedEvents: () => RecordedHapticEvent[];
  resetEvents: () => void;
}

export interface CompiledExpoHapticsResult {
  upstreamSourcePath: string;
  dylibPath: string;
  outDir: string;
  dylibBytes: number;
  compileCommands: string[];
  durationMs: number;
  moduleName: string;
  module: ExpoHapticsNativeModule;
}

function runSwiftc(args: string[], cwd: string): void {
  const swiftc = process.env.OPENPEACH_SWIFTC_BIN?.trim() || (process.platform === 'win32' ? 'swiftc.exe' : 'swiftc');
  const proc = Bun.spawnSync([swiftc, ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    throw new Error(
      `swiftc failed (exit ${proc.exitCode}):\n${stderr || stdout || 'unknown error'}`
    );
  }
}

function isStale(inputs: string[], outputs: string[]): boolean {
  let oldestOutput = Infinity;
  for (const out of outputs) {
    if (!fs.existsSync(out)) return true;
    const mtime = fs.statSync(out).mtimeMs;
    if (mtime < oldestOutput) oldestOutput = mtime;
  }
  for (const inp of inputs) {
    if (!fs.existsSync(inp)) return true;
    if (fs.statSync(inp).mtimeMs > oldestOutput) return true;
  }
  return false;
}

let cachedHapticsResult: CompiledExpoHapticsResult | null = null;

/**
 * Compiles UNMODIFIED `external-apps/expo-upstream/packages/expo-haptics/ios/HapticsModule.swift`
 * directly with `swiftc` against `swift/OpenPeachExpoModulesCore` into
 * `.build/openpeach-expo-modules/libExpoHaptics.dylib` and loads it via `bun:ffi`
 * into `NativeModules.ExpoHaptics`.
 */
export function compileAndLoadExpoHapticsModule(options: {
  projectRoot?: string;
  outDir?: string;
  forceRebuild?: boolean;
} = {}): CompiledExpoHapticsResult {
  const root = path.resolve(options.projectRoot ?? path.resolve(import.meta.dir, '../../..'));
  const outDir = path.resolve(options.outDir ?? path.join(root, '.build/openpeach-expo-modules'));
  const upstreamSourcePath = path.join(
    root,
    'external-apps/expo-upstream/packages/expo-haptics/ios/HapticsModule.swift'
  );

  if (!fs.existsSync(upstreamSourcePath)) {
    throw new Error(`Upstream HapticsModule.swift not found: ${upstreamSourcePath}`);
  }

  if (cachedHapticsResult && !options.forceRebuild && fs.existsSync(cachedHapticsResult.dylibPath)) {
    registerNativeModule(cachedHapticsResult.moduleName, cachedHapticsResult.module, {
      architecture: 'expo',
      version: 'upstream-swift',
    });
    return cachedHapticsResult;
  }

  fs.mkdirSync(outDir, { recursive: true });

  const macroSrc = path.join(root, 'swift/OpenPeachSDK/MacroPlugin/main.swift');
  const uiKitSrc = path.join(root, 'swift/OpenPeachExpoModulesCore/UIKit.swift');
  const expoCoreSrc = path.join(root, 'swift/OpenPeachExpoModulesCore/ExpoModulesCore.swift');
  const bridgeSrc = path.join(root, 'swift/OpenPeachExpoModulesCore/HapticsBridge.swift');

  const isDarwin = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  const libName = (stem: string) => (isWin ? `${stem}.${suffix}` : `lib${stem}.${suffix}`);
  const macroBin = path.join(outDir, isWin ? 'OpenPeachPreviewMacros.exe' : 'OpenPeachPreviewMacros');
  const uiKitDylib = path.join(outDir, libName('UIKit'));
  const uiKitMod = path.join(outDir, 'UIKit.swiftmodule');
  const expoCoreDylib = path.join(outDir, libName('ExpoModulesCore'));
  const expoCoreMod = path.join(outDir, 'ExpoModulesCore.swiftmodule');
  const hapticsDylib = path.join(outDir, libName('ExpoHaptics'));
  const linkIdFlags = (fileName: string): string[] =>
    isDarwin
      ? ['-Xlinker', '-install_name', '-Xlinker', `@rpath/${fileName}`]
      : isWin
        ? []
        : ['-Xlinker', `-soname=${fileName}`];
  const rpathFlags: string[] = isDarwin
    ? ['-Xlinker', '-rpath', '-Xlinker', outDir]
    : isWin
      ? []
      : ['-Xlinker', `-rpath=${outDir}`];

  const compileCommands: string[] = [];
  const start = performance.now();

  if (options.forceRebuild || isStale([macroSrc], [macroBin])) {
    const args = ['-O', macroSrc, '-o', macroBin];
    compileCommands.push(`swiftc ${args.join(' ')}`);
    runSwiftc(args, root);
  }

  if (options.forceRebuild || isStale([uiKitSrc], [uiKitDylib, uiKitMod])) {
    const args = [
      '-emit-module',
      '-emit-library',
      '-module-name',
      'UIKit',
      uiKitSrc,
      '-o',
      uiKitDylib,
      '-emit-module-path',
      uiKitMod,
      ...linkIdFlags(libName('UIKit')),
    ];
    compileCommands.push(`swiftc ${args.join(' ')}`);
    runSwiftc(args, root);
  }

  if (
    options.forceRebuild ||
    isStale([expoCoreSrc, uiKitMod, macroBin], [expoCoreDylib, expoCoreMod])
  ) {
    const args = [
      '-emit-module',
      '-emit-library',
      '-module-name',
      'ExpoModulesCore',
      '-I',
      outDir,
      '-L',
      outDir,
      '-lUIKit',
      '-load-plugin-executable',
      `${macroBin}#OpenPeachPreviewMacros`,
      expoCoreSrc,
      '-o',
      expoCoreDylib,
      '-emit-module-path',
      expoCoreMod,
      ...linkIdFlags(libName('ExpoModulesCore')),
      ...rpathFlags,
    ];
    compileCommands.push(`swiftc ${args.join(' ')}`);
    runSwiftc(args, root);
  }

  if (
    options.forceRebuild ||
    isStale([upstreamSourcePath, bridgeSrc, expoCoreMod, uiKitMod, macroBin], [hapticsDylib])
  ) {
    const args = [
      '-emit-library',
      '-module-name',
      'ExpoHaptics',
      '-I',
      outDir,
      '-L',
      outDir,
      '-lExpoModulesCore',
      '-lUIKit',
      '-load-plugin-executable',
      `${macroBin}#OpenPeachPreviewMacros`,
      upstreamSourcePath,
      bridgeSrc,
      '-o',
      hapticsDylib,
      ...rpathFlags,
    ];
    compileCommands.push(`swiftc ${args.join(' ')}`);
    runSwiftc(args, root);
  }

  const durationMs = Math.round((performance.now() - start) * 100) / 100;
  const dylibBytes = fs.statSync(hapticsDylib).size;

  // Windows PE binaries lack RPATH; pre-loading sibling DLLs allows LoadLibraryW to resolve
  // ExpoHaptics.dll's imports against already-loaded modules by basename.
  if (isWin) {
    try {
      dlopen(uiKitDylib, {});
      dlopen(expoCoreDylib, {});
    } catch {
      // Best-effort pre-load; dlopen(hapticsDylib) below reports any real load error.
    }
  }

  const lib = dlopen(hapticsDylib, {
    openpeach_expo_haptics_module_name: { args: [], returns: FFIType.ptr },
    openpeach_expo_haptics_notification_async: { args: [FFIType.cstring], returns: FFIType.i32 },
    openpeach_expo_haptics_impact_async: { args: [FFIType.cstring], returns: FFIType.i32 },
    openpeach_expo_haptics_selection_async: { args: [], returns: FFIType.i32 },
    openpeach_expo_haptics_event_count: { args: [], returns: FFIType.i32 },
    openpeach_expo_haptics_events_json: { args: [], returns: FFIType.ptr },
    openpeach_expo_haptics_reset: { args: [], returns: FFIType.i32 },
  });

  const namePtr = lib.symbols.openpeach_expo_haptics_module_name() as Pointer | null;
  if (!namePtr) {
    throw new Error('openpeach_expo_haptics_module_name returned null');
  }
  const moduleName = new CString(namePtr).toString();

  const toCStr = (s: string) => Buffer.from(`${s}\0`, 'utf8');

  const hapticsModule: ExpoHapticsNativeModule = {
    moduleName,
    async notificationAsync(type) {
      const code = lib.symbols.openpeach_expo_haptics_notification_async(toCStr(type));
      if (code !== 0) {
        throw new Error(`ExpoHaptics.notificationAsync failed for "${type}" (code ${code})`);
      }
    },
    async impactAsync(style) {
      const code = lib.symbols.openpeach_expo_haptics_impact_async(toCStr(style));
      if (code !== 0) {
        throw new Error(`ExpoHaptics.impactAsync failed for "${style}" (code ${code})`);
      }
    },
    async selectionAsync() {
      const code = lib.symbols.openpeach_expo_haptics_selection_async();
      if (code !== 0) {
        throw new Error(`ExpoHaptics.selectionAsync failed (code ${code})`);
      }
    },
    getEventCount() {
      return Number(lib.symbols.openpeach_expo_haptics_event_count());
    },
    getRecordedEvents() {
      const ptr = lib.symbols.openpeach_expo_haptics_events_json() as Pointer | null;
      if (!ptr) return [];
      const raw = new CString(ptr).toString();
      return JSON.parse(raw) as RecordedHapticEvent[];
    },
    resetEvents() {
      lib.symbols.openpeach_expo_haptics_reset();
    },
  };

  registerNativeModule(moduleName, hapticsModule, {
    architecture: 'expo',
    version: 'upstream-swift',
  });

  cachedHapticsResult = {
    upstreamSourcePath,
    dylibPath: hapticsDylib,
    outDir,
    dylibBytes,
    compileCommands,
    durationMs,
    moduleName,
    module: hapticsModule,
  };

  return cachedHapticsResult;
}

