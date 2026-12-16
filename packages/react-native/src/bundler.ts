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
import type { BunPlugin } from 'bun';

export interface BundleReactNativeOptions {
  /** Path to the external React Native / Expo app entry point (e.g. `App.js`). */
  entryPath: string;
  /** Optional output directory for the compiled bundle. Defaults to a temp directory. */
  outDir?: string;
  /** Optional custom aliases (module specifier -> absolute file path). */
  aliases?: Record<string, string>;
  /** Whether to minify the output bundle. Defaults to `false`. */
  minify?: boolean;
  /** Optional extra Bun plugins (e.g. `createProjectResolverPlugin`) run before Metro compat defaults. */
  plugins?: BunPlugin[];
}

export interface BundledReactNativeApp {
  entryPath: string;
  bundlePath: string;
  code: string;
  bytes: number;
  durationMs: number;
  /** Dynamically imports the freshly bundled ESM module in Bun. */
  loadModule: <T extends Record<string, unknown> = Record<string, unknown>>() => Promise<T>;
}

const OPENPEACH_RN_RUNTIME_PATH = path.resolve(import.meta.dir, './index.ts');
const OPENPEACH_EXPO_CORE_PATH = path.resolve(import.meta.dir, './bridges/expo-core.ts');
const OPENPEACH_STORAGE_BRIDGE_PATH = path.resolve(import.meta.dir, './bridges/storage.ts');
const REAL_REACT_PATH = require.resolve('react');
const REAL_REACT_JSX_RUNTIME_PATH = require.resolve('react/jsx-runtime');
const REAL_REACT_JSX_DEV_RUNTIME_PATH = require.resolve('react/jsx-dev-runtime');

/**
 * Creates a Metro-compatible Bun build plugin that resolves `react`,
 * `react/jsx-runtime`, and `react/jsx-dev-runtime` to real `react` (externalized
 * to the host singleton so hooks & Fiber internals are shared with `reconciler.ts`),
 * resolves `react-native` to `@openpeach/react-native`, and loads `.js` files
 * using the JSX loader (matching Metro's default `.js` JSX behavior).
 */
export function createMetroCompatPlugin(
  extraAliases: Record<string, string> = {}
): BunPlugin {
  const realReactMap = new Map<string, string>([
    ['react', REAL_REACT_PATH],
    ['react/jsx-runtime', REAL_REACT_JSX_RUNTIME_PATH],
    ['react/jsx-dev-runtime', REAL_REACT_JSX_DEV_RUNTIME_PATH],
  ]);

  const aliasMap = new Map<string, string>([
    ['react-native', OPENPEACH_RN_RUNTIME_PATH],
    ['@openpeach/react-native', OPENPEACH_RN_RUNTIME_PATH],
    ['@react-native-async-storage/async-storage', OPENPEACH_STORAGE_BRIDGE_PATH],
    ['expo-secure-store', OPENPEACH_STORAGE_BRIDGE_PATH],
    ...Object.entries(extraAliases).map(([k, v]) => [k, path.resolve(v)] as const),
  ]);

  const realReactPaths = new Set<string>([
    REAL_REACT_PATH,
    REAL_REACT_JSX_RUNTIME_PATH,
    REAL_REACT_JSX_DEV_RUNTIME_PATH,
  ]);

  return {
    name: 'openpeach-metro-compat',
    setup(build) {
      build.onResolve(
        {
          filter:
            /^(react-native|react(\/jsx-(dev-)?runtime)?|@openpeach\/react-native|@react-native-async-storage\/async-storage|expo-secure-store)$/,
        },
        (args) => {
          // Explicit user alias override wins over defaults
          if (args.path in extraAliases) {
            return { path: path.resolve(extraAliases[args.path]!) };
          }
          const realReactTarget = realReactMap.get(args.path);
          if (realReactTarget) {
            return { path: args.path, namespace: 'openpeach-real-react' };
          }
          if (args.path === 'react-native') {
            return { path: 'react-native', namespace: 'openpeach-rn-cjs' };
          }
          if (
            args.path === '@react-native-async-storage/async-storage' ||
            args.path === 'expo-secure-store'
          ) {
            return { path: args.path, namespace: 'openpeach-storage-bridge' };
          }
          const target = aliasMap.get(args.path);
          if (target) {
            return { path: target };
          }
          return undefined;
        }
      );

      // Expo core bridges: expo-location, expo-image, expo-font, expo-image-picker
      build.onResolve(
        { filter: /^(expo-location|expo-image|expo-font|expo-image-picker)$/ },
        (args) => {
          if (args.path in extraAliases) {
            return { path: path.resolve(extraAliases[args.path]!) };
          }
          return { path: args.path, namespace: 'openpeach-expo-bridge' };
        }
      );

      build.onLoad({ filter: /.*/, namespace: 'openpeach-expo-bridge' }, (args) => {
        const corePath = JSON.stringify(OPENPEACH_EXPO_CORE_PATH);
        if (args.path === 'expo-location') {
          return {
            contents: `import { ExpoLocation } from ${corePath};\nexport const { PermissionStatus, Accuracy, requestForegroundPermissionsAsync, getForegroundPermissionsAsync, getCurrentPositionAsync, watchPositionAsync } = ExpoLocation;\nexport default ExpoLocation;\n`,
            loader: 'js',
          };
        }
        if (args.path === 'expo-image') {
          return {
            contents: `import { ExpoImage } from ${corePath};\nexport const { Image } = ExpoImage;\nexport default ExpoImage;\n`,
            loader: 'js',
          };
        }
        if (args.path === 'expo-font') {
          return {
            contents: `import { ExpoFont } from ${corePath};\nexport const { useFonts, loadAsync, isLoaded, isLoading } = ExpoFont;\nexport default ExpoFont;\n`,
            loader: 'js',
          };
        }
        if (args.path === 'expo-image-picker') {
          return {
            contents: `import { ExpoImagePicker } from ${corePath};\nexport const { MediaTypeOptions, PermissionStatus, requestMediaLibraryPermissionsAsync, getMediaLibraryPermissionsAsync, requestCameraPermissionsAsync, getCameraPermissionsAsync, launchImageLibraryAsync, launchCameraAsync } = ExpoImagePicker;\nexport default ExpoImagePicker;\n`,
            loader: 'js',
          };
        }
        return undefined;
      });

      // Keep the absolute host React, OpenPeach RN runtime, Expo core bridge, and storage bridge module paths
      // external so bundled ESM files import the exact same singleton instances as the host.
      build.onResolve({ filter: /.*/ }, (args) => {
        if (
          realReactPaths.has(args.path) ||
          args.path === OPENPEACH_RN_RUNTIME_PATH ||
          args.path === OPENPEACH_EXPO_CORE_PATH ||
          args.path === OPENPEACH_STORAGE_BRIDGE_PATH
        ) {
          return { path: args.path, external: true };
        }
        return undefined;
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-storage-bridge' }, (args) => {
        if (args.path === '@react-native-async-storage/async-storage') {
          return {
            contents: `
              import {
                AsyncStorage,
                getItem,
                setItem,
                removeItem,
                mergeItem,
                multiGet,
                multiSet,
                multiRemove,
                multiMerge,
                getAllKeys,
                clear,
                resetStorageBridges,
              } from ${JSON.stringify(OPENPEACH_STORAGE_BRIDGE_PATH)};
              export {
                AsyncStorage,
                getItem,
                setItem,
                removeItem,
                mergeItem,
                multiGet,
                multiSet,
                multiRemove,
                multiMerge,
                getAllKeys,
                clear,
                resetStorageBridges,
              };
              export default AsyncStorage;
            `,
            loader: 'js',
          };
        }
        return {
          contents: `
            import {
              SecureStore,
              isAvailableAsync,
              getItemAsync,
              setItemAsync,
              deleteItemAsync,
              SecureStoreInvalidKeyError,
              resetStorageBridges,
            } from ${JSON.stringify(OPENPEACH_STORAGE_BRIDGE_PATH)};
            export {
              SecureStore,
              isAvailableAsync,
              getItemAsync,
              setItemAsync,
              deleteItemAsync,
              SecureStoreInvalidKeyError,
              resetStorageBridges,
            };
            export default SecureStore;
          `,
          loader: 'js',
        };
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
      build.onResolve({ filter: /^react-native-.+/ }, (args) => {
        if (aliasMap.has(args.path)) return undefined;
        return { path: args.path, namespace: 'openpeach-rn-community-stub' };
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-rn-community-stub' }, (args) => ({
        contents: `
          const modName = ${JSON.stringify(args.path)};
          const stub = new Proxy({}, {
            get(_t, prop) {
              if (prop === '__esModule') return true;
              if (prop === 'default') return stub;
              return (...callArgs) => {
                const g = globalThis;
                g.__openpeachCommunityCalls = g.__openpeachCommunityCalls || [];
                g.__openpeachCommunityCalls.push({ module: modName, method: String(prop), args: callArgs });
                return undefined;
              };
            }
          });
          export default stub;
        `,
        loader: 'js',
      }));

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
    plugins: [...(options.plugins ?? []), createMetroCompatPlugin(options.aliases)],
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
    loadModule: async <T extends Record<string, unknown> = Record<string, unknown>>() => {
      // Append cache-busting query so repeated bundle executions always evaluate fresh code.
      const url = `file://${bundlePath}?t=${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return (await import(url)) as T;
    },
  };
}
