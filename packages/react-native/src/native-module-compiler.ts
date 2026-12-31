/**
 * @openpeach/react-native — Upstream Native Module Source Compiler & Bun FFI Loader
 *
 * Compiles real native C / C++ / Objective-C++ / Swift native module source files
 * via `clang`, `clang++`, or `swiftc` (using `Bun.spawnSync` only) into a macOS
 * `.dylib` (or host shared library), loads the compiled symbols via `bun:ffi`,
 * and registers the live FFI-backed module into `@openpeach/react-native`'s
 * `NativeModules` TurboModule / Expo bridge.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../../core/src/package-paths.ts';
import { dlopen, FFIType, ptr, suffix, type FFIFunction } from 'bun:ffi';
import {
  registerNativeModule,
  type NativeModuleArchitecture,
  type NativeModuleRecord,
} from './index.ts';

export type NativeSourceLanguage = 'c' | 'cpp' | 'objc' | 'objcpp' | 'swift';

export interface CompileNativeModuleOptions {
  /** Absolute or relative path to the native `.c`, `.cpp`, `.m`, `.mm`, or `.swift` source file. */
  sourcePath: string;
  /** Optional explicit output `.dylib` path. Defaults to `<sourceDir>/build/lib<stem>.<suffix>`. */
  outputPath?: string;
  /** Extra compiler flags (e.g. `['-framework', 'Foundation']`). */
  extraFlags?: string[];
  /** Force recompilation even if the output `.dylib` is newer than the source file. */
  forceRebuild?: boolean;
}

export interface CompiledNativeLibrary {
  sourcePath: string;
  dylibPath: string;
  language: NativeSourceLanguage;
  compiler: string;
  compileArgs: string[];
  rebuilt: boolean;
  compileDurationMs: number;
  dylibSizeBytes: number;
}

export interface LoadNativeModuleOptions<
  TSymbols extends Record<string, FFIFunction>,
  TModule extends Record<string, unknown>,
> extends CompileNativeModuleOptions {
  moduleName: string;
  architecture?: NativeModuleArchitecture;
  version?: string;
  symbols: TSymbols;
  createBindings: (
    rawSymbols: Record<keyof TSymbols, (...args: any[]) => any>,
    close: () => void
  ) => TModule;
}

export interface LoadedNativeModule<TModule extends Record<string, unknown>> {
  compiled: CompiledNativeLibrary;
  record: NativeModuleRecord<TModule>;
  module: TModule;
  symbolsLoaded: string[];
  close: () => void;
}

export interface OpenPeachDeviceInfo {
  moduleName: string;
  model: string;
  osName: string;
  osVersion: string;
  abiVersion: number;
}

export interface OpenPeachScreenMetrics {
  width: number;
  height: number;
  scale: number;
  pixelWidth: number;
  pixelHeight: number;
}

export interface OpenPeachDeviceNativeModule extends Record<string, unknown> {
  getDeviceInfo: () => OpenPeachDeviceInfo;
  getScreenMetrics: () => OpenPeachScreenMetrics;
  registerCallbackHandle: (name: string) => number;
  invokeCallbackHandle: (handleId: number, arg?: number) => number;
  getCallbackInvocations: (handleId: number) => number;
  getCallbackLastArg: (handleId: number) => number;
  getCallbackCount: () => number;
  resetCallbacks: () => void;
  getAbiVersion: () => number;
}

function detectLanguage(sourcePath: string): NativeSourceLanguage {
  const ext = path.extname(sourcePath).toLowerCase();
  switch (ext) {
    case '.c':
      return 'c';
    case '.cc':
    case '.cpp':
    case '.cxx':
      return 'cpp';
    case '.m':
      return 'objc';
    case '.mm':
      return 'objcpp';
    case '.swift':
      return 'swift';
    default:
      throw new Error(
        `compileNativeModuleSource: unsupported native source extension "${ext}" for "${sourcePath}"`
      );
  }
}

function resolveHostCompiler(candidates: string[]): string {
  for (const cand of candidates) {
    if (typeof Bun !== 'undefined' && Bun.which(cand)) {
      return cand;
    }
  }
  return candidates[0]!;
}

function buildCompilerCommand(
  language: NativeSourceLanguage,
  sourcePath: string,
  outputPath: string,
  extraFlags: string[] = []
): { compiler: string; args: string[] } {
  const isDarwin = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  const sharedFlag = isDarwin ? '-dynamiclib' : '-shared';
  const picFlags = isWin ? [] : ['-fPIC'];

  switch (language) {
    case 'c': {
      const compiler = resolveHostCompiler(isDarwin ? ['clang', 'cc'] : ['clang', 'gcc', 'cc']);
      return {
        compiler,
        args: [sharedFlag, ...picFlags, '-O2', sourcePath, '-o', outputPath, ...extraFlags],
      };
    }
    case 'cpp': {
      const compiler = resolveHostCompiler(isDarwin ? ['clang++', 'c++'] : ['clang++', 'g++', 'c++']);
      return {
        compiler,
        args: [
          sharedFlag,
          '-std=c++20',
          ...picFlags,
          '-O2',
          sourcePath,
          '-o',
          outputPath,
          ...extraFlags,
        ],
      };
    }
    case 'objc':
      return {
        compiler: 'clang',
        args: [
          sharedFlag,
          '-fobjc-arc',
          ...picFlags,
          '-O2',
          sourcePath,
          '-o',
          outputPath,
          ...(isDarwin ? ['-framework', 'Foundation'] : []),
          ...extraFlags,
        ],
      };
    case 'objcpp':
      return {
        compiler: 'clang++',
        args: [
          sharedFlag,
          '-std=c++20',
          '-fobjc-arc',
          ...picFlags,
          '-O2',
          sourcePath,
          '-o',
          outputPath,
          ...(isDarwin ? ['-framework', 'Foundation'] : []),
          ...extraFlags,
        ],
      };
    case 'swift':
      return {
        compiler: process.env.OPENPEACH_SWIFTC_BIN?.trim() || (isWin ? 'swiftc.exe' : 'swiftc'),
        args: ['-emit-library', '-O', sourcePath, '-o', outputPath, ...extraFlags],
      };
  }
}

/**
 * Compiles a native C / C++ / Objective-C++ / Swift module source file into a
 * real shared library (`.dylib` on macOS) via `Bun.spawnSync`.
 */
export function compileNativeModuleSource(
  options: CompileNativeModuleOptions
): CompiledNativeLibrary {
  const resolvedSource = path.resolve(options.sourcePath);
  if (!fs.existsSync(resolvedSource)) {
    throw new Error(`compileNativeModuleSource: source file not found: ${resolvedSource}`);
  }

  const language = detectLanguage(resolvedSource);
  const stem = path.basename(resolvedSource, path.extname(resolvedSource));
  const defaultOut = path.resolve(
    path.dirname(resolvedSource),
    'build',
    process.platform === 'win32' ? `${stem}.${suffix}` : `lib${stem}.${suffix}`
  );
  const dylibPath = path.resolve(options.outputPath ?? defaultOut);

  fs.mkdirSync(path.dirname(dylibPath), { recursive: true });

  const { compiler, args } = buildCompilerCommand(
    language,
    resolvedSource,
    dylibPath,
    options.extraFlags
  );

  let needsRebuild = options.forceRebuild === true || !fs.existsSync(dylibPath);
  if (!needsRebuild) {
    const srcStat = fs.statSync(resolvedSource);
    const outStat = fs.statSync(dylibPath);
    if (srcStat.mtimeMs > outStat.mtimeMs) {
      needsRebuild = true;
    }
  }

  const start = performance.now();
  if (needsRebuild) {
    const proc = Bun.spawnSync([compiler, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (proc.exitCode !== 0) {
      const stderr = new TextDecoder().decode(proc.stderr).trim();
      const stdout = new TextDecoder().decode(proc.stdout).trim();
      throw new Error(
        `compileNativeModuleSource: ${compiler} failed (exit ${proc.exitCode}) compiling "${resolvedSource}": ${stderr || stdout}`
      );
    }
  }
  const compileDurationMs = Math.round((performance.now() - start) * 100) / 100;

  if (!fs.existsSync(dylibPath)) {
    throw new Error(`compileNativeModuleSource: expected output dylib not found: ${dylibPath}`);
  }
  const dylibSizeBytes = fs.statSync(dylibPath).size;

  return {
    sourcePath: resolvedSource,
    dylibPath,
    language,
    compiler,
    compileArgs: args,
    rebuilt: needsRebuild,
    compileDurationMs,
    dylibSizeBytes,
  };
}

/**
 * Compiles a native module from source, opens the resulting `.dylib` via `bun:ffi`,
 * and registers the live FFI-backed module into `NativeModules`.
 */
export function compileAndRegisterNativeModule<
  TSymbols extends Record<string, FFIFunction>,
  TModule extends Record<string, unknown>,
>(options: LoadNativeModuleOptions<TSymbols, TModule>): LoadedNativeModule<TModule> {
  const compiled = compileNativeModuleSource(options);
  const lib = dlopen(compiled.dylibPath, options.symbols);
  const rawSymbols = lib.symbols as unknown as Record<keyof TSymbols, (...args: any[]) => any>;
  const close = () => {
    lib.close();
  };

  const moduleImpl = options.createBindings(rawSymbols, close);
  const record = registerNativeModule(options.moduleName, moduleImpl, {
    architecture: options.architecture ?? 'turbomodule',
    version: options.version ?? '1.0.0',
  });

  return {
    compiled,
    record,
    module: moduleImpl,
    symbolsLoaded: Object.keys(options.symbols),
    close,
  };
}

const textEncoder = new TextEncoder();

function encodeCString(value: string): Uint8Array {
  return textEncoder.encode(`${value}\0`);
}

/**
 * Compiles `packages/react-native/native/OpenPeachRNDeviceModule.c` from source
 * with `clang` into a real `.dylib`, loads it with `bun:ffi`, and registers
 * `NativeModules.OpenPeachDeviceModule`.
 */
export function compileAndLoadDeviceModule(
  options: {
    sourcePath?: string;
    outputPath?: string;
    forceRebuild?: boolean;
  } = {}
): LoadedNativeModule<OpenPeachDeviceNativeModule> {
  const localSource = path.resolve(import.meta.dir, '../native/OpenPeachRNDeviceModule.c');
  const defaultSource = fs.existsSync(localSource)
    ? localSource
    : path.join(resolvePackageRoot(), 'packages/react-native/native/OpenPeachRNDeviceModule.c');

  return compileAndRegisterNativeModule({
    sourcePath: options.sourcePath ?? defaultSource,
    outputPath: options.outputPath,
    forceRebuild: options.forceRebuild,
    moduleName: 'OpenPeachDeviceModule',
    architecture: 'turbomodule',
    version: '1.0.0',
    symbols: {
      op_rn_module_abi_version: {
        args: [],
        returns: FFIType.i32,
      },
      op_rn_device_module_name: {
        args: [],
        returns: FFIType.cstring,
      },
      op_rn_device_model: {
        args: [],
        returns: FFIType.cstring,
      },
      op_rn_device_os_name: {
        args: [],
        returns: FFIType.cstring,
      },
      op_rn_device_os_version: {
        args: [],
        returns: FFIType.cstring,
      },
      op_rn_device_screen_width: {
        args: [],
        returns: FFIType.f64,
      },
      op_rn_device_screen_height: {
        args: [],
        returns: FFIType.f64,
      },
      op_rn_device_screen_scale: {
        args: [],
        returns: FFIType.f64,
      },
      op_rn_device_pixel_width: {
        args: [],
        returns: FFIType.i32,
      },
      op_rn_device_pixel_height: {
        args: [],
        returns: FFIType.i32,
      },
      op_rn_register_callback_handle: {
        args: [FFIType.ptr],
        returns: FFIType.i32,
      },
      op_rn_invoke_callback_handle: {
        args: [FFIType.i32, FFIType.i32],
        returns: FFIType.i32,
      },
      op_rn_get_callback_invocations: {
        args: [FFIType.i32],
        returns: FFIType.i32,
      },
      op_rn_get_callback_last_arg: {
        args: [FFIType.i32],
        returns: FFIType.i32,
      },
      op_rn_callback_count: {
        args: [],
        returns: FFIType.i32,
      },
      op_rn_reset_callbacks: {
        args: [],
        returns: FFIType.void,
      },
    },
    createBindings: (sym) => ({
      getDeviceInfo: () => ({
        moduleName: String(sym.op_rn_device_module_name()),
        model: String(sym.op_rn_device_model()),
        osName: String(sym.op_rn_device_os_name()),
        osVersion: String(sym.op_rn_device_os_version()),
        abiVersion: Number(sym.op_rn_module_abi_version()),
      }),
      getScreenMetrics: () => ({
        width: Number(sym.op_rn_device_screen_width()),
        height: Number(sym.op_rn_device_screen_height()),
        scale: Number(sym.op_rn_device_screen_scale()),
        pixelWidth: Number(sym.op_rn_device_pixel_width()),
        pixelHeight: Number(sym.op_rn_device_pixel_height()),
      }),
      registerCallbackHandle: (name: string) => {
        const buf = encodeCString(name);
        return Number(sym.op_rn_register_callback_handle(ptr(buf)));
      },
      invokeCallbackHandle: (handleId: number, arg = 0) =>
        Number(sym.op_rn_invoke_callback_handle(handleId, arg)),
      getCallbackInvocations: (handleId: number) =>
        Number(sym.op_rn_get_callback_invocations(handleId)),
      getCallbackLastArg: (handleId: number) =>
        Number(sym.op_rn_get_callback_last_arg(handleId)),
      getCallbackCount: () => Number(sym.op_rn_callback_count()),
      resetCallbacks: () => {
        sym.op_rn_reset_callbacks();
      },
      getAbiVersion: () => Number(sym.op_rn_module_abi_version()),
    }),
  });
}
