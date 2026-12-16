/**
 * @openpeach/react-native — Metro-Compatible Bun Bundler
 *
 * Bundles unmodified external React Native / Expo `.js`, `.jsx`, `.ts`, and `.tsx`
 * applications using `Bun.build` with a Metro-compatible alias plugin that maps:
 *   - `react-native` -> `@openpeach/react-native` (`packages/react-native/src/index.ts`)
 *   - `react`, `react/jsx-runtime`, `react/jsx-dev-runtime` -> OpenPeach React-compatible JSX runtime
 *
 * Unmodified external app sources (e.g. `external-apps/expo-examples/blank/App.js`)
 * are read-only inputs and are never mutated on disk.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BunPlugin, PluginBuilder } from 'bun';
import { resolvePackageRoot } from '../../core/src/package-paths.ts';
import {
  generateBridgeWrapperSource,
  getImplementedBridgeEntry,
  getImplementedBridgeEntrypoints,
  hasImplementedBridge,
} from './bridges/registry.ts';

export interface BundlerDiagnostic {
  code: 'OPENPEACH_RN_UNSHIMMED_MODULE';
  level: 'warn';
  module: string;
  message: string;
}

export interface CreateMetroCompatPluginOptions {
  /**
   * Whether to attach the generic `openpeach-rn-community-stub` fallback inside
   * this plugin. Defaults to `true` when `createMetroCompatPlugin` is used
   * standalone; `bundleReactNativeApp` sets this to `false` and appends
   * `createCommunityStubFallbackPlugin()` AFTER all extra plugins so real
   * bridges and project adapters always take precedence over generic stubs.
   */
  includeCommunityFallback?: boolean;
  /** Optional array collecting build-time diagnostics for unshimmed modules. */
  diagnosticsSink?: BundlerDiagnostic[];
}

export interface BundleReactNativeOptions {
  /** Path to the external React Native / Expo app entry point (e.g. `App.js`). */
  entryPath: string;
  /** Optional output directory for the compiled bundle. Defaults to a temp directory. */
  outDir?: string;
  /** Optional custom aliases (module specifier -> absolute file path). */
  aliases?: Record<string, string>;
  /** Whether to minify the output bundle. Defaults to `false`. */
  minify?: boolean;
  /**
   * Optional extra Bun plugins (e.g. `createProjectResolverPlugin`).
   * Executed AFTER authoritative registry bridges (`createMetroCompatPlugin`)
   * and BEFORE generic `openpeach-rn-community-stub` fallbacks.
   */
  plugins?: BunPlugin[];
}

export interface BundledReactNativeApp {
  entryPath: string;
  bundlePath: string;
  code: string;
  bytes: number;
  durationMs: number;
  /** Structured build-time diagnostics (e.g. unshimmed community modules routed to fallback stub). */
  diagnostics: BundlerDiagnostic[];
  /** Dynamically imports the freshly bundled ESM module in Bun. */
  loadModule: <T extends Record<string, unknown> = Record<string, unknown>>() => Promise<T>;
}

const OPENPEACH_RN_RUNTIME_PATH = (() => {
  const local = path.resolve(import.meta.dir, './index.ts');
  if (fs.existsSync(local)) return local;
  return path.join(resolvePackageRoot(), 'packages/react-native/src/index.ts');
})();
const REAL_REACT_PATH = require.resolve('react');
const REAL_REACT_JSX_RUNTIME_PATH = require.resolve('react/jsx-runtime');
const REAL_REACT_JSX_DEV_RUNTIME_PATH = require.resolve('react/jsx-dev-runtime');

/**
 * Resets global runtime state recorded by `openpeach-rn-community-stub` proxies
 * (deduplicated warning set, structured diagnostics, and intercepted call log).
 */
export function resetCommunityStubDiagnostics(): void {
  const g = globalThis as Record<string, unknown>;
  g.__openpeachCommunityStubWarned = new Set<string>();
  g.__openpeachCommunityDiagnostics = [];
  g.__openpeachCommunityCalls = [];
}

function registerCommunityStubFallback(
  build: PluginBuilder,
  extraAliases: Record<string, string>,
  diagnosticsSink?: BundlerDiagnostic[]
): void {
  const seenBuildModules = new Set<string>();

  // Generic fallback shim for uninstalled community `react-native-*` native UI packages.
  // Never intercepts explicit user aliases or modules backed by the unified bridge registry.
  build.onResolve({ filter: /^react-native-.+/ }, (args) => {
    if (args.path in extraAliases) return undefined;
    if (hasImplementedBridge(args.path)) return undefined;
    return { path: args.path, namespace: 'openpeach-rn-community-stub' };
  });

  build.onLoad({ filter: /.*/, namespace: 'openpeach-rn-community-stub' }, (args) => {
    const modName = args.path;
    const message = `[openpeach/react-native] Unshimmed community module "${modName}" fell back to openpeach-rn-community-stub Proxy.`;
    if (diagnosticsSink && !seenBuildModules.has(modName)) {
      seenBuildModules.add(modName);
      diagnosticsSink.push({
        code: 'OPENPEACH_RN_UNSHIMMED_MODULE',
        level: 'warn',
        module: modName,
        message,
      });
    }

    return {
      contents: `
        const modName = ${JSON.stringify(modName)};
        const g = globalThis;
        if (!(g.__openpeachCommunityStubWarned instanceof Set)) {
          g.__openpeachCommunityStubWarned = new Set();
        }
        if (!Array.isArray(g.__openpeachCommunityDiagnostics)) {
          g.__openpeachCommunityDiagnostics = [];
        }
        if (!g.__openpeachCommunityStubWarned.has(modName)) {
          g.__openpeachCommunityStubWarned.add(modName);
          const diagnostic = {
            code: 'OPENPEACH_RN_UNSHIMMED_MODULE',
            level: 'warn',
            module: modName,
            message: ${JSON.stringify(message)},
          };
          g.__openpeachCommunityDiagnostics.push(diagnostic);
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn(diagnostic.message, diagnostic);
          }
        }
        function makeStubProxy(pathParts) {
          const fn = (...callArgs) => {
            g.__openpeachCommunityCalls = g.__openpeachCommunityCalls || [];
            g.__openpeachCommunityCalls.push({
              module: modName,
              method: pathParts.join('.') || 'default',
              args: callArgs,
            });
            return undefined;
          };
          return new Proxy(fn, {
            get(_t, prop) {
              if (prop === '__esModule') return true;
              if (prop === 'default') return rootStub;
              if (prop === 'then' || typeof prop === 'symbol') return undefined;
              if (prop === 'toString' || prop === 'valueOf') return () => pathParts.join('.');
              return makeStubProxy([...pathParts, String(prop)]);
            },
          });
        }
        const rootStub = makeStubProxy([]);
        const stubProto = new Proxy({}, {
          get(_t, prop) {
            if (prop === '__esModule') return true;
            if (prop === 'default') return rootStub;
            if (prop === 'then' || typeof prop === 'symbol') return undefined;
            return makeStubProxy([String(prop)]);
          },
        });
        module.exports = Object.create(stubProto);
      `,
      loader: 'js',
    };
  });
}

/**
 * Standalone lowest-precedence fallback plugin that intercepts unshimmed
 * `react-native-*` modules NOT present in `BRIDGE_REGISTRY` or earlier plugins,
 * emitting a single structured diagnostic warning per unshimmed module.
 */
export function createCommunityStubFallbackPlugin(
  extraAliases: Record<string, string> = {},
  diagnosticsSink?: BundlerDiagnostic[]
): BunPlugin {
  return {
    name: 'openpeach-rn-community-stub-fallback',
    setup(build) {
      registerCommunityStubFallback(build, extraAliases, diagnosticsSink);
    },
  };
}

/**
 * Creates a Metro-compatible Bun build plugin that resolves `react`,
 * `react/jsx-runtime`, and `react/jsx-dev-runtime` to real `react` (externalized
 * to the host singleton so hooks & Fiber internals are shared with `reconciler.ts`),
 * resolves `react-native` to `@openpeach/react-native`, resolves all implemented
 * bridges from the unified `BRIDGE_REGISTRY`, and loads `.js` files using the
 * JSX loader (matching Metro's default `.js` JSX behavior).
 */
export function createMetroCompatPlugin(
  extraAliases: Record<string, string> = {},
  options: CreateMetroCompatPluginOptions = {}
): BunPlugin {
  const realReactMap = new Map<string, string>([
    ['react', REAL_REACT_PATH],
    ['react/jsx-runtime', REAL_REACT_JSX_RUNTIME_PATH],
    ['react/jsx-dev-runtime', REAL_REACT_JSX_DEV_RUNTIME_PATH],
  ]);

  const realReactPaths = new Set<string>([
    REAL_REACT_PATH,
    REAL_REACT_JSX_RUNTIME_PATH,
    REAL_REACT_JSX_DEV_RUNTIME_PATH,
  ]);

  return {
    name: 'openpeach-metro-compat',
    setup(build) {
      // 1. Authoritative resolution: explicit aliases > real React / RN > unified BRIDGE_REGISTRY
      build.onResolve({ filter: /^[^./]/ }, (args) => {
        if (args.path in extraAliases) {
          return { path: path.resolve(extraAliases[args.path]!) };
        }
        if (realReactMap.has(args.path)) {
          return { path: args.path, namespace: 'openpeach-real-react' };
        }
        if (args.path === 'react-native') {
          return { path: 'react-native', namespace: 'openpeach-rn-cjs' };
        }
        if (args.path === '@openpeach/react-native') {
          return { path: OPENPEACH_RN_RUNTIME_PATH };
        }
        const bridgeEntry = getImplementedBridgeEntry(args.path);
        if (bridgeEntry) {
          return { path: bridgeEntry.packageName, namespace: 'openpeach-bridge-registry' };
        }
        return undefined;
      });

      // 2. Unified bridge registry loader (all implemented Wave 1 / Wave 2 bridges)
      build.onLoad({ filter: /.*/, namespace: 'openpeach-bridge-registry' }, (args) => {
        const bridgeEntry = getImplementedBridgeEntry(args.path);
        if (!bridgeEntry) return undefined;
        return {
          contents: generateBridgeWrapperSource(bridgeEntry),
          loader: 'js',
        };
      });

      // 3. Keep host React, OpenPeach RN runtime, and all implemented bridge entrypoints
      // external so bundled ESM files share the exact same singleton instances as the host.
      build.onResolve({ filter: /.*/ }, (args) => {
        const bridgeEntrypoints = getImplementedBridgeEntrypoints();
        if (
          realReactPaths.has(args.path) ||
          args.path === OPENPEACH_RN_RUNTIME_PATH ||
          bridgeEntrypoints.has(args.path)
        ) {
          return { path: args.path, external: true };
        }
        return undefined;
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-real-react' }, (args) => {
        const resolvedPath = realReactMap.get(args.path)!;
        // Bun's bundler treats `react` imports via CJS interop (`__toESM(require_react())`),
        // whereas `react/jsx-runtime` and `react/jsx-dev-runtime` use direct ESM named imports.
        if (args.path === 'react') {
          return {
            contents: `import mod from ${JSON.stringify(resolvedPath)};\nmodule.exports = mod;\n`,
            loader: 'js',
          };
        }
        const hostMod = require(resolvedPath) as Record<string, unknown>;
        const exportNames = Object.keys(hostMod).filter(
          (k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && k !== 'default'
        );
        const namedExports =
          exportNames.length > 0 ? `export const { ${exportNames.join(', ')} } = mod;\n` : '';
        return {
          contents: `import mod from ${JSON.stringify(resolvedPath)};\n${namedExports}export default mod;\n`,
          loader: 'js',
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-rn-cjs' }, () => ({
        contents: `import * as rn from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};\nmodule.exports = rn;\n`,
        loader: 'js',
      }));

      // Exclude host-side runner/oracle/compiler/reconciler/project-resolver re-exports when bundling a mobile RN app
      // so app bundles stay pure RN runtime without pulling in host CanvasKit/simctl/reconciler/fs.
      build.onResolve(
        { filter: /^\.\/(rn-runner|bundler|native-module-compiler|reconciler|stickersmash-runner|project-resolver)\.ts$/ },
        (args) => {
          if (args.importer === OPENPEACH_RN_RUNTIME_PATH) {
            return { path: args.path, namespace: 'openpeach-host-only' };
          }
          return undefined;
        }
      );

      build.onLoad({ filter: /.*/, namespace: 'openpeach-host-only' }, () => ({
        contents: `
          export const compileNativeModuleSource = undefined;
          export const compileAndRegisterNativeModule = undefined;
          export const compileAndLoadDeviceModule = undefined;
          export const createMetroCompatPlugin = undefined;
          export const createCommunityStubFallbackPlugin = undefined;
          export const resetCommunityStubDiagnostics = undefined;
          export const bundleReactNativeApp = undefined;
          export const applyReactNativeFlexLayout = undefined;
          export const runReactNativeApp = undefined;
          export const openPeachReconciler = undefined;
          export const flushSync = undefined;
          export const createOpenPeachRoot = undefined;
          export const renderRoot = undefined;
          export const renderToSceneTree = undefined;
          export const resolveContainerSceneTree = undefined;
          export const SIMCTL_LOCK_PATH = undefined;
          export const DEFAULT_SIM_UDID = undefined;
          export const DEFAULT_EVIDENCE_DIR = undefined;
          export const compileAndLoadExpoHapticsModule = undefined;
          export const bundleStickerSmashApp = undefined;
          export const captureStickerSmashSimulatorBaseline = undefined;
          export const runStickerSmashApp = undefined;
          export const DEFAULT_ASSET_HTTP_PREFIX = undefined;
          export const STATIC_ASSET_MIME_TYPES = undefined;
          export const ProjectResolutionError = undefined;
          export const resolveLocalNodeModule = undefined;
          export const buildStaticAssetRecord = undefined;
          export const serveProjectAsset = undefined;
          export const resolveReactNativeProject = undefined;
          export const createProjectResolverPlugin = undefined;
          export const bundleResolvedReactNativeProject = undefined;
        `,
        loader: 'js',
      }));

      for (const [specifier, target] of Object.entries(extraAliases)) {
        const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        build.onResolve({ filter: new RegExp(`^${escaped}$`) }, () => ({
          path: path.resolve(target),
        }));
      }

      // Generic fallback shim for uninstalled community `react-native-*` native UI packages
      // when `createMetroCompatPlugin` is used standalone (outside `bundleReactNativeApp`).
      if (options.includeCommunityFallback !== false) {
        registerCommunityStubFallback(build, extraAliases, options.diagnosticsSink);
      }

      // Metro parses `.js` files as JSX by default (e.g., Expo's `App.js`).
      build.onLoad({ filter: /\.js$/ }, async (args) => {
        const contents = await Bun.file(args.path).text();
        return {
          contents,
          loader: 'jsx',
        };
      });
    },
  };
}

/**
 * Bundles an unmodified external React Native / Expo entry file using `Bun.build`
 * with Metro-compatible alias & JSX resolution.
 *
 * Plugin precedence (strict):
 *   1. `createMetroCompatPlugin` (explicit aliases, real React/RN, authoritative `BRIDGE_REGISTRY` bridges)
 *   2. Caller-provided `options.plugins` (e.g. `createProjectResolverPlugin` for assets, tsconfig paths, adapters)
 *   3. `createCommunityStubFallbackPlugin` (generic Proxy fallback ONLY for unshimmed `react-native-*` modules)
 */
export async function bundleReactNativeApp(
  options: BundleReactNativeOptions
): Promise<BundledReactNativeApp> {
  const resolvedEntry = path.resolve(options.entryPath);
  if (!fs.existsSync(resolvedEntry)) {
    throw new Error(`bundleReactNativeApp: entry file not found: ${resolvedEntry}`);
  }

  const outDir = options.outDir
    ? path.resolve(options.outDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-rn-bundle-'));
  fs.mkdirSync(outDir, { recursive: true });

  const diagnostics: BundlerDiagnostic[] = [];
  const start = performance.now();
  const buildResult = await Bun.build({
    entrypoints: [resolvedEntry],
    outdir: outDir,
    target: 'bun',
    format: 'esm',
    minify: options.minify ?? false,
    external: ['canvaskit-wasm'],
    jsx: {
      runtime: 'automatic',
      importSource: 'react',
    },
    plugins: [
      createMetroCompatPlugin(options.aliases, {
        includeCommunityFallback: false,
        diagnosticsSink: diagnostics,
      }),
      ...(options.plugins ?? []),
      createCommunityStubFallbackPlugin(options.aliases, diagnostics),
    ],
  });
  const durationMs = Math.round((performance.now() - start) * 100) / 100;

  if (!buildResult.success || buildResult.outputs.length === 0) {
    const details = buildResult.logs
      .map((log) => `${log.level}: ${log.message}`)
      .join('\n');
    throw new Error(
      `bundleReactNativeApp: Bun.build failed for "${resolvedEntry}":\n${details || 'no outputs produced'}`
    );
  }

  const primaryOutput = buildResult.outputs[0]!;
  const bundlePath = primaryOutput.path;
  const code = await Bun.file(bundlePath).text();
  const bytes = Buffer.byteLength(code, 'utf8');

  return {
    entryPath: resolvedEntry,
    bundlePath,
    code,
    bytes,
    durationMs,
    diagnostics,
    loadModule: async <T extends Record<string, unknown> = Record<string, unknown>>() => {
      // Append cache-busting query so repeated bundle executions always evaluate fresh code.
      const url = `file://${bundlePath}?t=${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return (await import(url)) as T;
    },
  };
}
