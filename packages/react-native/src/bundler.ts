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
import { pathToFileURL } from 'node:url';
import type { BunPlugin, PluginBuilder } from 'bun';
import { resolvePackageRoot } from '../../core/src/package-paths.ts';
import {
  generateTurboExpoModuleWrapperSource,
  getTurboExpoHostEntrypoints,
  hasTurboExpoModuleBinding,
  resolveTurboExpoModuleBinding,
} from './turbomodule-resolver.ts';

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
   * When `true`, fail loudly if any module falls back to the generic
   * `openpeach-rn-community-stub` proxy during bundling. Defaults to `false`.
   */
  strictModules?: boolean;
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
  /** Deduplicated sorted list of module specifiers that fell back to `openpeach-rn-community-stub`. */
  unshimmedModules: string[];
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
  // Never intercepts explicit user aliases or modules backed by TurboModule / ExpoModulesCore host bindings.
  build.onResolve({ filter: /^react-native-.+/ }, (args) => {
    if (args.path in extraAliases) return undefined;
    if (hasTurboExpoModuleBinding(args.path)) return undefined;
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

  const normFsPath = (p: string): string => {
    const r = path.resolve(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  const normalizedRealReactPaths = new Set(Array.from(realReactPaths, normFsPath));
  const normalizedRnRuntimePath = normFsPath(OPENPEACH_RN_RUNTIME_PATH);

  return {
    name: 'openpeach-metro-compat',
    setup(build) {
      // 1. Authoritative resolution: explicit aliases > real React / RN > unified BRIDGE_REGISTRY
      // Exclude `#`-prefixed package.json subpath imports (e.g. `#platform`): in Bun's bundler,
      // any `onResolve` filter matching a `#`-subpath import that returns `undefined` drops the
      // package.json `imports` lookup instead of falling through.
      const hostEntrypoints = getTurboExpoHostEntrypoints();
      const normalizedHostEntrypoints = new Set(Array.from(hostEntrypoints, normFsPath));

      build.onResolve({ filter: /^[^./#]/ }, (args) => {
        if (args.path in extraAliases) {
          return { path: path.resolve(extraAliases[args.path]!) };
        }
        if (path.isAbsolute(args.path) || /^[A-Za-z]:[\\/]/.test(args.path)) {
          return undefined;
        }
        if (realReactMap.has(args.path)) {
          return { path: args.path, namespace: 'openpeach-real-react' };
        }
        if (args.path === 'react-native') {
          return { path: 'react-native', namespace: 'openpeach-rn-cjs' };
        }
        if (args.path.startsWith('react-native/')) {
          return { path: args.path, namespace: 'openpeach-rn-subpath' };
        }
        if (args.path === '@openpeach/react-native') {
          return { path: OPENPEACH_RN_RUNTIME_PATH };
        }
        const turboExpoBinding = resolveTurboExpoModuleBinding(args.path);
        if (turboExpoBinding) {
          return { path: turboExpoBinding.packageName, namespace: 'openpeach-turbomodule-host' };
        }
        return undefined;
      });

      // 1b. Flow-typed internal `react-native/*` subpath shims (e.g. `react-native/Libraries/*`,
      // `react-native/src/*`, `react-native/unstable-internals-do-not-use`) imported by
      // Expo SDK 52+, react-native-screens, Ignite, MealsToGo, RN Community Template, etc.
      build.onLoad({ filter: /.*/, namespace: 'openpeach-rn-subpath' }, (args) => {
        const sub = args.path.replace(/\.(js|jsx|ts|tsx|mjs|cjs)$/, '');
        const rnLit = JSON.stringify(OPENPEACH_RN_RUNTIME_PATH);
        if (args.path === 'react-native/package.json') {
          return {
            contents: JSON.stringify({ name: 'react-native', version: '0.79.0' }),
            loader: 'json',
          };
        }
        if (sub.endsWith('/AppContainer') || sub === 'react-native/AppContainer') {
          return {
            contents: `export function AppContainer(props) { return props && props.children ? props.children : null; }\nexport default AppContainer;\n`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/ReactNativeStyleAttributes')) {
          return {
            contents: `const ReactNativeStyleAttributes = new Proxy({}, { get: () => true });\nexport { ReactNativeStyleAttributes };\nexport default ReactNativeStyleAttributes;\n`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/codegenNativeCommands')) {
          return {
            contents: `import * as rn from ${rnLit};
export function codegenNativeCommands(options) {
  const supported = Array.isArray(options && options.supportedCommands) ? options.supportedCommands : [];
  const base = {};
  const dispatch = (cmd) => (ref, ...cmdArgs) => {
    if (rn.UIManager && typeof rn.UIManager.dispatchViewManagerCommand === 'function') {
      try {
        const handle = typeof rn.findNodeHandle === 'function' ? rn.findNodeHandle(ref) : ref;
        rn.UIManager.dispatchViewManagerCommand(handle, cmd, cmdArgs);
      } catch {}
    }
  };
  for (const name of supported) {
    base[name] = dispatch(name);
  }
  return new Proxy(base, {
    get(target, prop) {
      if (typeof prop === 'string') {
        if (prop in target) return target[prop];
        return dispatch(prop);
      }
      return undefined;
    },
  });
}
export default codegenNativeCommands;
`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/codegenNativeComponent') || sub.endsWith('/requireNativeComponent')) {
          return {
            contents: `import * as rn from ${rnLit};
export function codegenNativeComponent(componentName, options) {
  return rn.codegenNativeComponent(componentName, options);
}
export const requireNativeComponent = codegenNativeComponent;
export default codegenNativeComponent;
`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/getDevServer')) {
          return {
            contents: `import * as rn from ${rnLit};
export function getDevServer() {
  if (typeof rn.getDevServer === 'function') return rn.getDevServer();
  return { url: 'http://localhost:8081/', fullBundleUrl: null, bundleLoadedFromServer: false };
}
export default getDevServer;
`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/NativeComponentRegistry')) {
          return {
            contents: `import * as rn from ${rnLit};
let _configProvider = null;
export function setRuntimeConfigProvider(provider) { _configProvider = provider; }
export function get(name, _viewConfigProvider) {
  return rn.codegenNativeComponent(name);
}
export function getWithFallback_DEPRECATED(name, viewConfigProvider) {
  return get(name, viewConfigProvider);
}
export function unstable_hasStaticViewConfig(_name) { return true; }
export const NativeComponentRegistry = {
  get,
  getWithFallback_DEPRECATED,
  setRuntimeConfigProvider,
  unstable_hasStaticViewConfig,
  getRuntimeConfigProvider: () => _configProvider,
};
export default NativeComponentRegistry;
`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/Pressability') || sub.endsWith('/usePressability')) {
          return {
            contents: `export class Pressability {
  constructor(config) { this._config = config || {}; }
  configure(config) { this._config = config || {}; }
  reset() {}
  getEventHandlers() {
    const cfg = this._config || {};
    return {
      onPress: cfg.onPress,
      onPressIn: cfg.onPressIn,
      onPressOut: cfg.onPressOut,
      onLongPress: cfg.onLongPress,
      onBlur: cfg.onBlur,
      onFocus: cfg.onFocus,
    };
  }
}
export function usePressability(config) {
  return new Pressability(config).getEventHandlers();
}
export default Pressability;
`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/StyleSheet')) {
          return {
            contents: `import { StyleSheet } from ${rnLit};
export { StyleSheet };
export const { create, flatten, compose, hairlineWidth, absoluteFill, absoluteFillObject } = StyleSheet;
export default StyleSheet;
`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/UIManager')) {
          return {
            contents: `import { UIManager } from ${rnLit};
export { UIManager };
export const getViewManagerConfig = UIManager.getViewManagerConfig;
export const hasViewManagerConfig = UIManager.hasViewManagerConfig;
export const setLayoutAnimationEnabledExperimental = UIManager.setLayoutAnimationEnabledExperimental;
export default UIManager;
`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/Platform')) {
          return {
            contents: `import { Platform } from ${rnLit};
export { Platform };
export const { OS, Version, isTV, isTesting, constants, select } = Platform;
export default Platform;
`,
            loader: 'js',
          };
        }
        if (sub.endsWith('/TurboModuleRegistry')) {
          return {
            contents: `import { TurboModuleRegistry } from ${rnLit};
export { TurboModuleRegistry };
export const get = TurboModuleRegistry.get;
export const getEnforcing = TurboModuleRegistry.getEnforcing;
export default TurboModuleRegistry;
`,
            loader: 'js',
          };
        }
        return {
          contents: `import * as rn from ${rnLit};
export function codegenNativeCommands(options) {
  const supported = Array.isArray(options && options.supportedCommands) ? options.supportedCommands : [];
  const base = {};
  for (const name of supported) base[name] = () => {};
  return new Proxy(base, {
    get(target, prop) {
      if (typeof prop === 'string') return prop in target ? target[prop] : () => {};
      return undefined;
    },
  });
}
export const codegenNativeComponent = rn.codegenNativeComponent;
export const requireNativeComponent = rn.requireNativeComponent;
export const getDevServer = rn.getDevServer;
export const NativeComponentRegistry = {
  get: (name) => rn.codegenNativeComponent(name),
  getWithFallback_DEPRECATED: (name) => rn.codegenNativeComponent(name),
  setRuntimeConfigProvider: () => {},
};
export class Pressability {
  constructor(config) { this._config = config || {}; }
  configure(config) { this._config = config || {}; }
  reset() {}
  getEventHandlers() {
    const cfg = this._config || {};
    return { onPress: cfg.onPress, onPressIn: cfg.onPressIn, onPressOut: cfg.onPressOut, onLongPress: cfg.onLongPress };
  }
}
export const StyleSheet = rn.StyleSheet;
export const UIManager = rn.UIManager;
export const Platform = rn.Platform;
export const TurboModuleRegistry = rn.TurboModuleRegistry;
export const NativeModules = rn.NativeModules;
export const Dimensions = rn.Dimensions;
export const PixelRatio = rn.PixelRatio;
export const Appearance = rn.Appearance;
export const AppState = rn.AppState;
export const AppRegistry = rn.AppRegistry;
export const Linking = rn.Linking;
export const Keyboard = rn.Keyboard;
export const BackHandler = rn.BackHandler;
export const AccessibilityInfo = rn.AccessibilityInfo;
export const InteractionManager = rn.InteractionManager;
export const DeviceEventEmitter = rn.DeviceEventEmitter;
export const NativeEventEmitter = rn.NativeEventEmitter;
export const PlatformColor = rn.PlatformColor;
export const DynamicColorIOS = rn.DynamicColorIOS;
export const processColor = rn.processColor;
export const findNodeHandle = rn.findNodeHandle;
export const View = rn.View;
export const Text = rn.Text;
export const Image = rn.Image;
export const ScrollView = rn.ScrollView;
export const TextInput = rn.TextInput;
export const Pressable = rn.Pressable;
export const TouchableOpacity = rn.TouchableOpacity;
export const FlatList = rn.FlatList;
export const SectionList = rn.SectionList;
export const VirtualizedList = rn.VirtualizedList;
export const Modal = rn.Modal;
export const Animated = rn.Animated;
export const Easing = rn.Easing;
export const Switch = rn.Switch;
export const ActivityIndicator = rn.ActivityIndicator;

const namedBundle = {
  ...rn,
  codegenNativeCommands,
  codegenNativeComponent,
  getDevServer,
  NativeComponentRegistry,
  Pressability,
};
const fallback = new Proxy(namedBundle, {
  get(target, prop) {
    if (prop === '__esModule') return true;
    if (prop === 'default') return fallback;
    if (prop === 'then' || typeof prop === 'symbol') return undefined;
    if (prop in target) return target[prop];
    return () => null;
  },
});
export default fallback;
`,
          loader: 'js',
        };
      });

      // 2. TurboModule / ExpoModulesCore host binding loader
      build.onLoad({ filter: /.*/, namespace: 'openpeach-turbomodule-host' }, (args) => {
        const turboExpoBinding = resolveTurboExpoModuleBinding(args.path);
        if (!turboExpoBinding) return undefined;
        return {
          contents: generateTurboExpoModuleWrapperSource(turboExpoBinding),
          loader: 'js',
        };
      });

      // 3. Keep host React, OpenPeach RN runtime, and all TurboModule/ExpoModulesCore host entrypoints
      // external so bundled ESM files share the exact same singleton instances as the host.
      // Exclude `#`-prefixed package.json subpath imports so Bun resolves them natively.
      build.onResolve({ filter: /^[^#]/ }, (args) => {
        const isAbsCandidate = path.isAbsolute(args.path) || /^[A-Za-z]:[\\/]/.test(args.path);
        const normPath = isAbsCandidate ? normFsPath(args.path) : null;
        const matchesHost =
          realReactPaths.has(args.path) ||
          args.path === OPENPEACH_RN_RUNTIME_PATH ||
          hostEntrypoints.has(args.path) ||
          (normPath !== null &&
            (normalizedRealReactPaths.has(normPath) ||
              normPath === normalizedRnRuntimePath ||
              normalizedHostEntrypoints.has(normPath)));
        if (matchesHost) {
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
        { filter: /^\.\/(rn-runner|bundler|native-module-compiler|reconciler|project-resolver)\.ts$/ },
        (args) => {
          if (args.importer && normFsPath(args.importer) === normalizedRnRuntimePath) {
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

      // Preprocess Tailwind CSS v4 / NativeWind v4 / Uniwind `.css` files before Bun's CSS parser
      // so `@theme { ... }` custom properties and `@custom-variant ...` at-rules compile cleanly.
      build.onLoad({ filter: /\.css$/ }, async (args) => {
        const raw = await Bun.file(args.path).text();
        return {
          contents: preprocessTailwindCssForBun(raw),
          loader: 'css',
        };
      });

      // Metro parses `.js` files as JSX by default (e.g., Expo's `App.js`), strips
      // Flow type annotations from plain `.js` files (including inside `node_modules`),
      // and tolerates Babel/bob-emitted ESM re-exports pointing at empty type-only `.js` files.
      build.onLoad({ filter: /\.js$/ }, async (args) => {
        const raw = await Bun.file(args.path).text();
        const contents = stripEmptyModuleReexports(maybeStripFlowTypes(raw), args.path);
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

  const primaryOutput =
    buildResult.outputs.find((o) => o.kind === 'entry-point' && !o.path.endsWith('.css')) ??
    buildResult.outputs.find((o) => !o.path.endsWith('.css')) ??
    buildResult.outputs[0]!;
  const bundlePath = primaryOutput.path;
  const code = await Bun.file(bundlePath).text();
  const bytes = Buffer.byteLength(code, 'utf8');
  const unshimmedModules = Array.from(
    new Set(
      diagnostics
        .filter((d) => d.code === 'OPENPEACH_RN_UNSHIMMED_MODULE')
        .map((d) => d.module),
    ),
  ).sort();

  if (options.strictModules && unshimmedModules.length > 0) {
    throw new Error(
      `bundleReactNativeApp (strictModules=true): unshimmed community modules fell back to openpeach-rn-community-stub: ${unshimmedModules.join(', ')}`,
    );
  }

  return {
    entryPath: resolvedEntry,
    bundlePath,
    code,
    bytes,
    durationMs,
    diagnostics,
    unshimmedModules,
    loadModule: async <T extends Record<string, unknown> = Record<string, unknown>>() => {
      // Append cache-busting query so repeated bundle executions always evaluate fresh code.
      const url = pathToFileURL(bundlePath);
      url.searchParams.set('t', `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      return (await import(url.href)) as T;
    },
  };
}

// ============================================================================
// Tailwind CSS v4 / NativeWind v4 CSS Preprocessor for Bun.build
// ============================================================================

/**
 * Strips a braced at-rule block starting at `startIdx` (pointing at `@`), returning the index
 * immediately after the closing `}` or `;`.
 */
function findAtRuleEnd(source: string, startIdx: number): number {
  let i = startIdx;
  const n = source.length;
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  let seenBrace = false;

  while (i < n) {
    const ch = source[i]!;
    if (inSingle) {
      if (ch === '\\') i += 2;
      else {
        if (ch === "'") inSingle = false;
        i += 1;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') i += 2;
      else {
        if (ch === '"') inDouble = false;
        i += 1;
      }
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = Math.min(n, i + 2);
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      i += 1;
      continue;
    }
    if (ch === '{') {
      depth += 1;
      seenBrace = true;
      i += 1;
      continue;
    }
    if (ch === '}') {
      depth -= 1;
      i += 1;
      if (seenBrace && depth <= 0) return i;
      continue;
    }
    if (ch === ';' && !seenBrace) {
      return i + 1;
    }
    i += 1;
  }
  return n;
}

/**
 * Transforms Tailwind CSS v4 / NativeWind v4 / Uniwind CSS into standard CSS accepted cleanly
 * by `Bun.build`'s CSS parser:
 *   - Converts `@theme [inline|static|default|reference] { ... }` blocks (top-level or nested inside `@media`)
 *     into `:root { ... }` custom property blocks.
 *   - Strips `@custom-variant`, `@source`, `@plugin`, `@config`, and `@tailwind` at-rules.
 *   - Strips virtual package `@import 'tailwindcss'` / `@import 'uniwind'` / `@import 'nativewind'` directives.
 */
export function preprocessTailwindCssForBun(cssSource: string): string {
  if (!cssSource) return cssSource;
  let out = cssSource;

  // 1. Strip virtual Tailwind / NativeWind / Uniwind package @import statements (preserve relative ./ imports)
  out = out.replace(
    /@import\s+(?:url\(\s*)?['"](?:tailwindcss(?:\/[^'"]*)?|uniwind(?:\/[^'"]*)?|nativewind(?:\/[^'"]*)?)['"]\s*\)?[^;]*;/gi,
    '/* openpeach: stripped tailwind/nativewind @import */',
  );

  // 2. Rewrite `@theme [inline|static|default|reference] {` to `:root {` (handles nested inside @media)
  out = out.replace(
    /@theme(?:\s+(?:inline|static|default|reference))*\s*\{/gi,
    ':root {',
  );

  // 3. Strip `@custom-variant`, `@source`, `@plugin`, `@config`, `@tailwind` rules (semicolon or braced)
  const stripPattern = /@(?:custom-variant|source|plugin|config|tailwind)\b/gi;
  let result = '';
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = stripPattern.exec(out)) !== null) {
    const start = match.index;
    if (start < cursor) continue;
    result += out.slice(cursor, start);
    const end = findAtRuleEnd(out, start);
    cursor = end;
    stripPattern.lastIndex = end;
  }
  result += out.slice(cursor);

  return result;
}

// ============================================================================
// Metro-Compatible Flow Type Stripping for Plain `.js` Files
// ============================================================================

const JSX_PROBE_TRANSPILER = new Bun.Transpiler({ loader: 'jsx' });

/**
 * Returns `true` if `source` contains a `@flow` pragma in its leading comments
 * (before the first non-comment token, allowing an optional `#!` shebang).
 */
export function hasFlowPragma(source: string): boolean {
  let i = 0;
  const n = source.length;
  if (source.startsWith('#!')) {
    while (i < n && source[i] !== '\n') i++;
  }
  while (i < n) {
    const ch = source[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\uFEFF') {
      i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const start = i + 2;
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      if (/@flow\b/.test(source.slice(start, i))) return true;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const start = i + 2;
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      if (/@flow\b/.test(source.slice(start, i))) return true;
      i = Math.min(n, i + 2);
      continue;
    }
    break;
  }
  return false;
}

type FlowTokenKind =
  | 'eof'
  | 'ident'
  | 'string'
  | 'number'
  | 'regex'
  | 'template'
  | 'template_head'
  | 'template_middle'
  | 'template_tail'
  | 'punct';

interface FlowToken {
  kind: FlowTokenKind;
  value: string;
  start: number;
  end: number;
  newlineBefore: boolean;
}

interface FlowStripperState {
  pos: number;
  prevKind: FlowTokenKind | null;
  prevValue: string;
  templateBraces: number[];
  editsLen: number;
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'new',
  'yield',
  'await',
  'of',
  'else',
  'do',
]);

const EXPR_START_PUNCT = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '=',
  '=>',
  '!',
  '~',
  '+',
  '-',
  '*',
  '/',
  '%',
  '**',
  '&&',
  '||',
  '??',
  '&',
  '|',
  '^',
  '==',
  '!=',
  '===',
  '!==',
  '<',
  '<=',
  '>',
  '>=',
  '...',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&&=',
  '||=',
  '??=',
]);

const MULTI_CHAR_PUNCT = [
  '===',
  '!==',
  '...',
  '&&=',
  '||=',
  '??=',
  '**=',
  '=>',
  '{|',
  '|}',
  '?.',
  '??',
  '&&',
  '||',
  '==',
  '!=',
  '<=',
  '>=',
  '++',
  '--',
  '**',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
];

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === '_' ||
    ch === '$' ||
    ch === '#' ||
    code >= 128
  );
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    ch === '_' ||
    ch === '$' ||
    code >= 128
  );
}

function blankPreservingNewlines(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    out += ch === '\n' || ch === '\r' ? ch : ' ';
  }
  return out;
}

class FlowStripper {
  private readonly src: string;
  private readonly len: number;
  private pos = 0;
  private prevKind: FlowTokenKind | null = null;
  private prevValue = '';
  private templateBraces: number[] = [];
  private edits: Array<[number, number, string?]> = [];

  constructor(source: string) {
    this.src = source;
    this.len = source.length;
    if (this.src.startsWith('#!')) {
      while (this.pos < this.len && this.src[this.pos] !== '\n') this.pos++;
    }
  }

  private save(): FlowStripperState {
    return {
      pos: this.pos,
      prevKind: this.prevKind,
      prevValue: this.prevValue,
      templateBraces: this.templateBraces.slice(),
      editsLen: this.edits.length,
    };
  }

  private restore(state: FlowStripperState): void {
    this.pos = state.pos;
    this.prevKind = state.prevKind;
    this.prevValue = state.prevValue;
    this.templateBraces = state.templateBraces;
    this.edits.length = state.editsLen;
  }

  private erase(start: number, end: number): void {
    if (end > start) {
      this.edits.push([start, end]);
    }
  }

  private replace(start: number, end: number, replacement: string): void {
    if (end >= start) {
      this.edits.push([start, end, replacement]);
    }
  }

  private canStartRegex(): boolean {
    if (this.prevKind === null) return true;
    if (this.prevKind === 'ident') return REGEX_PRECEDING_KEYWORDS.has(this.prevValue);
    if (this.prevKind === 'punct') {
      return this.prevValue !== ')' && this.prevValue !== ']' && this.prevValue !== '++' && this.prevValue !== '--';
    }
    return this.prevKind === 'template_head' || this.prevKind === 'template_middle';
  }

  private canStartJsx(): boolean {
    if (this.prevKind === null) return true;
    if (this.prevKind === 'ident') return REGEX_PRECEDING_KEYWORDS.has(this.prevValue);
    if (this.prevKind === 'punct') return EXPR_START_PUNCT.has(this.prevValue);
    return this.prevKind === 'template_head' || this.prevKind === 'template_middle';
  }

  private skipTrivia(): boolean {
    let newline = false;
    while (this.pos < this.len) {
      const ch = this.src[this.pos]!;
      if (ch === '\n' || ch === '\r') {
        newline = true;
        this.pos++;
        continue;
      }
      if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v' || ch === '\uFEFF') {
        this.pos++;
        continue;
      }
      if (ch === '/' && this.src[this.pos + 1] === '/') {
        this.pos += 2;
        while (this.pos < this.len && this.src[this.pos] !== '\n') this.pos++;
        continue;
      }
      if (ch === '/' && this.src[this.pos + 1] === '*') {
        this.pos += 2;
        while (this.pos < this.len && !(this.src[this.pos] === '*' && this.src[this.pos + 1] === '/')) {
          if (this.src[this.pos] === '\n' || this.src[this.pos] === '\r') newline = true;
          this.pos++;
        }
        this.pos = Math.min(this.len, this.pos + 2);
        continue;
      }
      break;
    }
    return newline;
  }

  private readTemplateContinuation(start: number, isHead: boolean, newlineBefore: boolean): FlowToken {
    let i = this.pos;
    while (i < this.len) {
      const ch = this.src[i]!;
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '`') {
        i++;
        this.pos = i;
        const kind: FlowTokenKind = isHead ? 'template' : 'template_tail';
        this.prevKind = kind;
        this.prevValue = this.src.slice(start, i);
        return { kind, value: this.prevValue, start, end: i, newlineBefore };
      }
      if (ch === '$' && this.src[i + 1] === '{') {
        i += 2;
        this.pos = i;
        this.templateBraces.push(0);
        const kind: FlowTokenKind = isHead ? 'template_head' : 'template_middle';
        this.prevKind = kind;
        this.prevValue = this.src.slice(start, i);
        return { kind, value: this.prevValue, start, end: i, newlineBefore };
      }
      i++;
    }
    this.pos = this.len;
    const kind: FlowTokenKind = isHead ? 'template' : 'template_tail';
    this.prevKind = kind;
    this.prevValue = this.src.slice(start, this.len);
    return { kind, value: this.prevValue, start, end: this.len, newlineBefore };
  }

  private next(): FlowToken {
    const newlineBefore = this.skipTrivia();
    const start = this.pos;
    if (start >= this.len) {
      return { kind: 'eof', value: '', start, end: start, newlineBefore };
    }
    const ch = this.src[start]!;

    // Template literal continuation when closing `}` of `${ ... }`
    if (ch === '}' && this.templateBraces.length > 0 && this.templateBraces[this.templateBraces.length - 1] === 0) {
      this.templateBraces.pop();
      this.pos = start + 1;
      return this.readTemplateContinuation(start, false, newlineBefore);
    }

    // String literal
    if (ch === '\'' || ch === '"') {
      let i = start + 1;
      while (i < this.len) {
        const c = this.src[i]!;
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === ch) {
          i++;
          break;
        }
        i++;
      }
      this.pos = i;
      const value = this.src.slice(start, i);
      this.prevKind = 'string';
      this.prevValue = value;
      return { kind: 'string', value, start, end: i, newlineBefore };
    }

    // Template literal start
    if (ch === '`') {
      this.pos = start + 1;
      return this.readTemplateContinuation(start, true, newlineBefore);
    }

    // Regex literal
    if (ch === '/' && this.canStartRegex()) {
      let i = start + 1;
      let inClass = false;
      while (i < this.len) {
        const c = this.src[i]!;
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          i++;
          while (i < this.len && /[a-zA-Z]/.test(this.src[i]!)) i++;
          break;
        } else if (c === '\n' || c === '\r') {
          break;
        }
        i++;
      }
      this.pos = i;
      const value = this.src.slice(start, i);
      this.prevKind = 'regex';
      this.prevValue = value;
      return { kind: 'regex', value, start, end: i, newlineBefore };
    }

    // Number literal
    if ((ch >= '0' && ch <= '9') || (ch === '.' && this.src[start + 1]! >= '0' && this.src[start + 1]! <= '9')) {
      let i = start + 1;
      while (i < this.len && /[0-9a-fA-FxXoObBn._]/.test(this.src[i]!)) {
        if ((this.src[i] === 'e' || this.src[i] === 'E') && (this.src[i + 1] === '+' || this.src[i + 1] === '-')) {
          i += 2;
          continue;
        }
        i++;
      }
      this.pos = i;
      const value = this.src.slice(start, i);
      this.prevKind = 'number';
      this.prevValue = value;
      return { kind: 'number', value, start, end: i, newlineBefore };
    }

    // Identifier / keyword (including `#private`)
    if (isIdentStart(ch)) {
      let i = start + 1;
      while (i < this.len && isIdentPart(this.src[i]!)) i++;
      this.pos = i;
      const value = this.src.slice(start, i);
      this.prevKind = 'ident';
      this.prevValue = value;
      return { kind: 'ident', value, start, end: i, newlineBefore };
    }

    // Multi-char punctuation (note: `<` and `>` stay single-char so `>>` splits cleanly in nested generics)
    for (const op of MULTI_CHAR_PUNCT) {
      if (this.src.startsWith(op, start)) {
        // Don't treat `?.` followed by a digit as optional chaining (`a?.5:1` is ternary)
        if (op === '?.' && this.src[start + 2]! >= '0' && this.src[start + 2]! <= '9') continue;
        this.pos = start + op.length;
        this.prevKind = 'punct';
        this.prevValue = op;
        return { kind: 'punct', value: op, start, end: this.pos, newlineBefore };
      }
    }

    // Single-char punctuation
    this.pos = start + 1;
    if (ch === '{' && this.templateBraces.length > 0) {
      this.templateBraces[this.templateBraces.length - 1]!++;
    } else if (ch === '}' && this.templateBraces.length > 0) {
      this.templateBraces[this.templateBraces.length - 1]!--;
    }
    this.prevKind = 'punct';
    this.prevValue = ch;
    return { kind: 'punct', value: ch, start, end: this.pos, newlineBefore };
  }

  private peek(): FlowToken {
    const state = this.save();
    const tok = this.next();
    this.restore(state);
    return tok;
  }

  private peekN(n: number): FlowToken {
    const state = this.save();
    let tok: FlowToken = { kind: 'eof', value: '', start: this.pos, end: this.pos, newlineBefore: false };
    for (let i = 0; i <= n; i++) {
      tok = this.next();
    }
    this.restore(state);
    return tok;
  }

  private skipBalanced(open: string, close: string): boolean {
    const first = this.peek();
    if (first.kind !== 'punct' || first.value !== open) return false;
    this.next();
    let depth = 1;
    while (depth > 0) {
      const t = this.next();
      if (t.kind === 'eof') return false;
      if (t.kind === 'punct' && t.value === open) depth++;
      else if (t.kind === 'punct' && t.value === close) depth--;
    }
    return true;
  }

  private skipAngleBrackets(): boolean {
    const first = this.peek();
    if (first.kind !== 'punct' || first.value !== '<') return false;
    this.next();
    let depth = 1;
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    while (depth > 0) {
      const t = this.next();
      if (t.kind === 'eof') return false;
      if (t.kind === 'punct') {
        if (t.value === '{' || t.value === '{|') braceDepth++;
        else if (t.value === '}' || t.value === '|}') braceDepth = Math.max(0, braceDepth - 1);
        else if (t.value === '(') parenDepth++;
        else if (t.value === ')') parenDepth = Math.max(0, parenDepth - 1);
        else if (t.value === '[') bracketDepth++;
        else if (t.value === ']') bracketDepth = Math.max(0, bracketDepth - 1);
        else if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
          if (t.value === '<') depth++;
          else if (t.value === '>') depth--;
          else if (t.value === ';' || t.value === '&&' || t.value === '||' || t.value === '==' || t.value === '===' || t.value === '!=' || t.value === '!==') {
            return false;
          }
        }
      }
    }
    return true;
  }

  /**
   * Skips a Flow type expression starting at the current token.
   * Stops right before terminating delimiters (`;`, `,`, `)`, `}`, `|}`, `]`, `=`, `=>`, `{`, `%checks`).
   */
  private skipType(allowArrow = true): boolean {
    let consumedAny = false;
    // Optional leading union/intersection bar: `| A | B` or `& A & B`
    while (this.peek().kind === 'punct' && (this.peek().value === '|' || this.peek().value === '&')) {
      this.next();
      consumedAny = true;
    }

    while (true) {
      // Prefix modifiers: `?`, `typeof`, `keyof`, `readonly`, `+`, `-`, `...`, `infer`
      while (true) {
        const p = this.peek();
        if (
          (p.kind === 'punct' && (p.value === '?' || p.value === '+' || p.value === '-' || p.value === '...')) ||
          (p.kind === 'ident' &&
            (p.value === 'typeof' ||
              p.value === 'keyof' ||
              p.value === 'readonly' ||
              p.value === 'infer' ||
              p.value === 'implies' ||
              p.value === 'asserts'))
        ) {
          this.next();
          consumedAny = true;
          continue;
        }
        break;
      }

      const tok = this.peek();
      if (tok.kind === 'eof') break;

      if (tok.kind === 'punct' && tok.value === '{|') {
        if (!this.skipBalanced('{|', '|}')) return false;
        consumedAny = true;
      } else if (tok.kind === 'punct' && tok.value === '{') {
        if (!this.skipBalanced('{', '}')) return false;
        consumedAny = true;
      } else if (tok.kind === 'punct' && tok.value === '[') {
        if (!this.skipBalanced('[', ']')) return false;
        consumedAny = true;
      } else if (tok.kind === 'punct' && tok.value === '(') {
        if (!this.skipBalanced('(', ')')) return false;
        consumedAny = true;
        if (allowArrow && this.peek().kind === 'punct' && this.peek().value === '=>') {
          this.next();
          this.skipType(allowArrow);
        }
      } else if (tok.kind === 'punct' && tok.value === '<') {
        // Generic function type: `<T>(x: T) => T`
        if (!this.skipAngleBrackets()) return false;
        consumedAny = true;
        if (this.peek().kind === 'punct' && this.peek().value === '(') {
          this.skipBalanced('(', ')');
          if (allowArrow && this.peek().kind === 'punct' && this.peek().value === '=>') {
            this.next();
            this.skipType(allowArrow);
          }
        }
      } else if (
        tok.kind === 'ident' ||
        tok.kind === 'string' ||
        tok.kind === 'number' ||
        tok.kind === 'template'
      ) {
        this.next();
        consumedAny = true;
        // `import('...').Foo`
        if (tok.kind === 'ident' && tok.value === 'import' && this.peek().kind === 'punct' && this.peek().value === '(') {
          this.skipBalanced('(', ')');
        }
        // Flow inline interface type: `interface { ... }` or `interface extends Foo { ... }`
        if (tok.kind === 'ident' && tok.value === 'interface') {
          if (this.peek().kind === 'ident' && this.peek().value === 'extends') {
            this.next();
            while (this.peek().kind !== 'eof' && !(this.peek().kind === 'punct' && this.peek().value === '{')) {
              this.skipType(false);
              if (this.peek().kind === 'punct' && this.peek().value === ',') {
                this.next();
                continue;
              }
              break;
            }
          }
          if (this.peek().kind === 'punct' && this.peek().value === '{') {
            this.skipBalanced('{', '}');
          }
        }
        // Flow Component Syntax type: `component(...Props)`, `component<T>(x: T) renders React.Node`
        if (tok.kind === 'ident' && tok.value === 'component') {
          if (this.peek().kind === 'punct' && this.peek().value === '<') {
            const saved = this.save();
            if (!this.skipAngleBrackets()) this.restore(saved);
          }
          if (this.peek().kind === 'punct' && this.peek().value === '(') {
            this.skipBalanced('(', ')');
            if (this.peek().kind === 'ident' && this.peek().value === 'renders') {
              this.next();
              if (this.peek().kind === 'punct' && (this.peek().value === '?' || this.peek().value === '*')) {
                this.next();
              }
              this.skipType(allowArrow);
            }
          }
        }
        // Flow Hook Syntax type: `hook (...args: Args) => Ret`, `hook<T>(x: T) => T`
        if (tok.kind === 'ident' && tok.value === 'hook') {
          if (this.peek().kind === 'punct' && this.peek().value === '<') {
            const saved = this.save();
            if (!this.skipAngleBrackets()) this.restore(saved);
          }
          if (this.peek().kind === 'punct' && this.peek().value === '(') {
            this.skipBalanced('(', ')');
            if (allowArrow && this.peek().kind === 'punct' && this.peek().value === '=>') {
              this.next();
              this.skipType(allowArrow);
            }
          }
        }
        // Flow Render Type prefix: `renders React.Node`, `renders? T`, `renders* T`
        if (tok.kind === 'ident' && tok.value === 'renders') {
          const nextTok = this.peek();
          if (nextTok.kind === 'punct' && (nextTok.value === '?' || nextTok.value === '*')) {
            this.next();
            this.skipType(allowArrow);
          } else if (
            !nextTok.newlineBefore &&
            (nextTok.kind === 'ident' ||
              (nextTok.kind === 'punct' && (nextTok.value === '?' || nextTok.value === '(')))
          ) {
            this.skipType(allowArrow);
          }
        }
        // Qualified names & generic type arguments: `A.B<C>.D<E>`
        while (true) {
          if (this.peek().kind === 'punct' && this.peek().value === '.') {
            this.next();
            if (this.peek().kind === 'ident') this.next();
            continue;
          }
          if (this.peek().kind === 'punct' && this.peek().value === '<') {
            const saved = this.save();
            if (!this.skipAngleBrackets()) {
              this.restore(saved);
              break;
            }
            continue;
          }
          break;
        }
      } else {
        break;
      }

      // Postfix array / indexed access: `T[]`, `T['k']`
      while (this.peek().kind === 'punct' && this.peek().value === '[' && !this.peek().newlineBefore) {
        this.skipBalanced('[', ']');
      }

      // Unparenthesized Flow function type: `ArgType => ReturnType`
      if (allowArrow && this.peek().kind === 'punct' && this.peek().value === '=>') {
        this.next();
        this.skipType(allowArrow);
        break;
      }

      // Type predicate (`is Type` / `implies Type`)
      const afterPrimary = this.peek();
      if (
        afterPrimary.kind === 'ident' &&
        !afterPrimary.newlineBefore &&
        (afterPrimary.value === 'is' || afterPrimary.value === 'implies')
      ) {
        this.next();
        this.skipType(allowArrow);
        break;
      }

      // Conditional type (`extends Check ? TrueType : FalseType`)
      if (afterPrimary.kind === 'ident' && afterPrimary.value === 'extends') {
        this.next();
        this.skipType(allowArrow);
        if (this.peek().kind === 'punct' && this.peek().value === '?') {
          this.next();
          this.skipType(allowArrow);
          if (this.peek().kind === 'punct' && this.peek().value === ':') {
            this.next();
            this.skipType(allowArrow);
          }
        }
        break;
      }

      // Union / intersection continuation
      if (this.peek().kind === 'punct' && (this.peek().value === '|' || this.peek().value === '&')) {
        this.next();
        continue;
      }
      break;
    }

    return consumedAny;
  }

  private skipFlowPredicateIfPresent(): void {
    const p = this.peek();
    if (p.kind === 'punct' && p.value === '%') {
      const next = this.peekN(1);
      if (next.kind === 'ident' && next.value === 'checks') {
        this.next(); // %
        this.next(); // checks
        if (this.peek().kind === 'punct' && this.peek().value === '(') {
          this.skipBalanced('(', ')');
        }
      }
    }
  }

  /** Strips type annotations inside a function/method/arrow parameter list starting at `(`. */
  private stripParamList(): void {
    const open = this.next(); // '('
    if (open.kind !== 'punct' || open.value !== '(') return;

    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') return;
      if (p.kind === 'punct' && p.value === ')') {
        this.next();
        return;
      }
      if (p.kind === 'punct' && p.value === ',') {
        this.next();
        continue;
      }

      // Flow `this: Type` parameter (first parameter) -> erase entirely along with trailing comma
      if (p.kind === 'ident' && p.value === 'this' && this.peekN(1).kind === 'punct' && this.peekN(1).value === ':') {
        const start = p.start;
        this.next(); // this
        this.next(); // :
        this.skipType();
        if (this.peek().kind === 'punct' && this.peek().value === ',') {
          this.next();
        }
        this.erase(start, this.pos);
        continue;
      }

      // Optional `...` rest
      if (p.kind === 'punct' && p.value === '...') {
        this.next();
      }

      // Parameter pattern: ident, `{ ... }`, or `[ ... ]`
      const pat = this.peek();
      if (pat.kind === 'ident') {
        this.next();
      } else if (pat.kind === 'punct' && pat.value === '{') {
        this.skipBalanced('{', '}');
      } else if (pat.kind === 'punct' && pat.value === '[') {
        this.skipBalanced('[', ']');
      } else {
        this.next();
        continue;
      }

      // Optional `?` and `: Type`
      const afterPat = this.peek();
      if (afterPat.kind === 'punct' && (afterPat.value === '?' || afterPat.value === ':')) {
        const annotStart = afterPat.start;
        if (afterPat.value === '?') {
          this.next();
        }
        if (this.peek().kind === 'punct' && this.peek().value === ':') {
          this.next();
          this.skipType();
        }
        this.erase(annotStart, this.pos);
      }

      // Optional default value `= expr`
      if (this.peek().kind === 'punct' && this.peek().value === '=') {
        this.next();
        this.parseUntil(new Set([',', ')']));
      }
    }
  }

  /**
   * Transforms a Flow Component Syntax parameter list `(a: T, 'aria-label' as label?: string = 'x', ...rest: Rest)`
   * into a destructured props parameter `({a, 'aria-label': label = 'x', ...rest})` (or `()` when empty).
   */
  private stripComponentParamList(): void {
    const open = this.next(); // '('
    if (open.kind !== 'punct' || open.value !== '(') return;

    if (this.peek().kind === 'punct' && this.peek().value === ')') {
      this.next();
      return;
    }

    this.replace(open.start, open.end, '({');

    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') return;
      if (p.kind === 'punct' && p.value === ')') {
        const close = this.next();
        this.replace(close.start, close.end, '})');
        return;
      }
      if (p.kind === 'punct' && p.value === ',') {
        this.next();
        continue;
      }

      // Optional `...` rest parameter (`...props: ViewProps`)
      if (p.kind === 'punct' && p.value === '...') {
        this.next();
      }

      // Prop name (`ident`, `string`, or pattern)
      const propTok = this.peek();
      if (propTok.kind === 'ident' || propTok.kind === 'string') {
        this.next();
      } else if (propTok.kind === 'punct' && propTok.value === '{') {
        this.skipBalanced('{', '}');
      } else if (propTok.kind === 'punct' && propTok.value === '[') {
        this.skipBalanced('[', ']');
      } else {
        this.next();
        continue;
      }

      // Optional `as localBinding` -> `: localBinding`
      if (this.peek().kind === 'ident' && this.peek().value === 'as') {
        const asTok = this.next();
        this.replace(asTok.start, asTok.end, ':');
        const localTok = this.peek();
        if (localTok.kind === 'ident') {
          this.next();
        } else if (localTok.kind === 'punct' && localTok.value === '{') {
          this.skipBalanced('{', '}');
        } else if (localTok.kind === 'punct' && localTok.value === '[') {
          this.skipBalanced('[', ']');
        }
      }

      // Optional `?` and `: Type`
      const afterPat = this.peek();
      if (afterPat.kind === 'punct' && (afterPat.value === '?' || afterPat.value === ':')) {
        const annotStart = afterPat.start;
        if (afterPat.value === '?') {
          this.next();
        }
        if (this.peek().kind === 'punct' && this.peek().value === ':') {
          this.next();
          this.skipType();
        }
        this.erase(annotStart, this.pos);
      }

      // Optional default value `= expr`
      if (this.peek().kind === 'punct' && this.peek().value === '=') {
        this.next();
        this.parseUntil(new Set([',', ')']));
      }
    }
  }

  /** Strips optional `: ReturnType` and `%checks` after a parameter list `)`. */
  private stripReturnType(allowArrow = false): void {
    const p = this.peek();
    if (p.kind === 'punct' && p.value === ':') {
      const start = p.start;
      this.next(); // :
      this.skipType(allowArrow);
      this.skipFlowPredicateIfPresent();
      const end = this.pos;
      const nextTok = this.peek();
      // JS forbids a newline between `)` and `=>` in arrow functions; collapse multiline return types before `=>`.
      if (
        !allowArrow &&
        nextTok.kind === 'punct' &&
        nextTok.value === '=>' &&
        this.src.slice(start, nextTok.start).includes('\n')
      ) {
        this.replace(start, nextTok.start, ' ');
      } else {
        this.erase(start, end);
      }
    } else if (p.kind === 'punct' && p.value === '%') {
      const start = p.start;
      this.skipFlowPredicateIfPresent();
      if (this.pos > start) this.erase(start, this.pos);
    }
  }

  /** Checks if current `(` starts an arrow function `(params): Ret =>` or `(params) =>`. */
  private isArrowFunctionStart(afterGenericTypeParams = false): boolean {
    if (!afterGenericTypeParams) {
      // A `(` immediately following a call target (`fn(...)`, `a()(...)`, `a[0](...)`) is a call,
      // not an arrow function parameter list (fixes `(fn(x): (a) => void)` Flow casts).
      if (
        this.prevKind === 'ident' &&
        !REGEX_PRECEDING_KEYWORDS.has(this.prevValue) &&
        this.prevValue !== 'async'
      ) {
        return false;
      }
      if (this.prevKind === 'punct' && (this.prevValue === ')' || this.prevValue === ']')) {
        return false;
      }
    }
    const saved = this.save();
    if (!this.skipBalanced('(', ')')) {
      this.restore(saved);
      return false;
    }
    const afterParen = this.peek();
    if (afterParen.kind === 'punct' && afterParen.value === '=>') {
      this.restore(saved);
      return true;
    }
    if (afterParen.kind === 'punct' && afterParen.value === ':') {
      this.next(); // :
      const ok = this.skipType(false);
      this.skipFlowPredicateIfPresent();
      const afterRet = this.peek();
      const isArrow = ok && afterRet.kind === 'punct' && afterRet.value === '=>';
      this.restore(saved);
      return isArrow;
    }
    this.restore(saved);
    return false;
  }

  /** Checks if current `<` starts a generic arrow function `<T>(params): Ret =>`. */
  private isGenericArrowStart(): boolean {
    const saved = this.save();
    if (!this.skipAngleBrackets()) {
      this.restore(saved);
      return false;
    }
    if (this.peek().kind !== 'punct' || this.peek().value !== '(') {
      this.restore(saved);
      return false;
    }
    const isArrow = this.isArrowFunctionStart(true);
    this.restore(saved);
    return isArrow;
  }

  /** Scans a JSX element or fragment starting at `<` (which is NOT yet consumed). */
  private scanJsxElement(): void {
    const open = this.next(); // '<'
    if (open.kind !== 'punct' || open.value !== '<') return;

    // Fragment `<> ... </>`
    if (this.pos < this.len && this.src[this.pos] === '>') {
      this.pos++;
      this.scanJsxChildren();
      return;
    }

    // Tag name (e.g. `View`, `Animated.View`, `ns:tag`)
    while (this.pos < this.len && /[A-Za-z0-9_$.:-]/.test(this.src[this.pos]!)) {
      this.pos++;
    }

    // Optional JSX type arguments `<Component<Props> ... />`
    if (this.pos < this.len && this.src[this.pos] === '<') {
      const saved = this.save();
      const taStart = this.pos;
      if (this.skipAngleBrackets()) {
        this.erase(taStart, this.pos);
      } else {
        this.restore(saved);
      }
    }

    // Opening tag attributes
    while (this.pos < this.len) {
      const ch = this.src[this.pos]!;
      if (ch === '/' && this.src[this.pos + 1] === '>') {
        this.pos += 2;
        this.prevKind = 'punct';
        this.prevValue = ')'; // JSX expression ends like a primary expression (not regex-preceding)
        return;
      }
      if (ch === '>') {
        this.pos++;
        this.scanJsxChildren();
        return;
      }
      if (ch === '"' || ch === '\'') {
        const quote = ch;
        this.pos++;
        while (this.pos < this.len && this.src[this.pos] !== quote) {
          if (this.src[this.pos] === '\\') this.pos++;
          this.pos++;
        }
        if (this.pos < this.len) this.pos++;
        continue;
      }
      if (ch === '{') {
        this.parseBracedBlock(false);
        continue;
      }
      this.pos++;
    }
  }

  private scanJsxChildren(): void {
    while (this.pos < this.len) {
      const ch = this.src[this.pos]!;
      if (ch === '{') {
        this.parseBracedBlock(false);
        continue;
      }
      if (ch === '<') {
        if (this.src[this.pos + 1] === '/') {
          // Closing tag `</...>` or `</>`
          this.pos += 2;
          while (this.pos < this.len && this.src[this.pos] !== '>') this.pos++;
          if (this.pos < this.len) this.pos++;
          this.prevKind = 'punct';
          this.prevValue = ')';
          return;
        }
        const nextCh = this.src[this.pos + 1] ?? '';
        if (nextCh === '>' || isIdentStart(nextCh)) {
          this.scanJsxElement();
          continue;
        }
      }
      this.pos++;
    }
  }

  /** Handles `import ...` statements (full `import type`/`import typeof` or mixed named specifiers). */
  private parseImportStatement(importTok: FlowToken): void {
    const next = this.peek();
    // `import('...')` dynamic import expression -> leave alone
    if (next.kind === 'punct' && next.value === '(') return;
    // `import.meta` -> leave alone
    if (next.kind === 'punct' && next.value === '.') return;

    // `import type ...` or `import typeof ...`
    if (next.kind === 'ident' && (next.value === 'type' || next.value === 'typeof')) {
      const afterType = this.peekN(1);
      // `import type from '...'` or `import type, { ... } from '...'` imports a value named `type`!
      const isValueNamedType =
        (afterType.kind === 'ident' && afterType.value === 'from') ||
        (afterType.kind === 'punct' && afterType.value === ',');
      if (!isValueNamedType) {
        this.consumeUntilStatementEnd();
        this.erase(importTok.start, this.pos);
        return;
      }
    }

    // Check for mixed named specifiers: `import [Default,] { type A, typeof B, C } from '...'`
    let hasDefaultImport = false;
    if (this.peek().kind === 'ident') {
      hasDefaultImport = true;
      this.next();
      if (this.peek().kind === 'punct' && this.peek().value === ',') {
        // Might be `import Default, { ... }` or `import Default, * as Ns`
        const commaPos = this.peek().start;
        this.next();
        if (this.peek().kind === 'punct' && this.peek().value === '{') {
          this.parseImportNamedSpecifiers(importTok.start, hasDefaultImport, commaPos);
          return;
        }
      }
      return;
    }

    if (this.peek().kind === 'punct' && this.peek().value === '{') {
      this.parseImportNamedSpecifiers(importTok.start, false, importTok.start);
    }
  }

  private parseImportNamedSpecifiers(
    stmtStart: number,
    hasDefaultImport: boolean,
    commaBeforeBraces: number
  ): void {
    const openBrace = this.next(); // '{'
    if (openBrace.kind !== 'punct' || openBrace.value !== '{') return;

    const typeRanges: Array<[number, number]> = [];
    let valueCount = 0;

    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') return;
      if (p.kind === 'punct' && p.value === '}') {
        const closeBrace = this.next();
        if (typeRanges.length > 0 && valueCount === 0) {
          if (hasDefaultImport) {
            // `import Default, { type A } from '...'` -> erase `, { type A }`
            this.erase(commaBeforeBraces, closeBrace.end);
          } else {
            // `import { type A, typeof B } from '...'` -> erase entire statement
            this.consumeUntilStatementEnd();
            this.erase(stmtStart, this.pos);
          }
        } else {
          for (const [s, e] of typeRanges) this.erase(s, e);
        }
        return;
      }

      const specStart = p.start;
      let isTypeSpec = false;
      if (p.kind === 'ident' && (p.value === 'type' || p.value === 'typeof')) {
        const after = this.peekN(1);
        // `type as foo` imports a value named `type`; `type Foo` or `type Foo as Bar` is a type specifier
        if (after.kind === 'ident' && after.value !== 'as') {
          isTypeSpec = true;
        } else if (after.kind === 'ident' && after.value === 'as' && this.peekN(2).kind === 'ident' && this.peekN(3).kind === 'ident' && this.peekN(3).value === 'as') {
          isTypeSpec = true;
        }
      }

      if (isTypeSpec) {
        this.next(); // type / typeof
        this.next(); // imported name
        if (this.peek().kind === 'ident' && this.peek().value === 'as') {
          this.next(); // as
          this.next(); // local name
        }
        if (this.peek().kind === 'punct' && this.peek().value === ',') {
          this.next();
        }
        typeRanges.push([specStart, this.pos]);
      } else {
        valueCount++;
        this.next(); // imported name
        if (this.peek().kind === 'ident' && this.peek().value === 'as') {
          this.next(); // as
          this.next(); // local name
        }
        if (this.peek().kind === 'punct' && this.peek().value === ',') {
          this.next();
        }
      }
    }
  }

  /** Handles `export ...` statements. */
  private parseExportStatement(exportTok: FlowToken): void {
    const next = this.peek();
    // `export type ...`
    if (next.kind === 'ident' && next.value === 'type') {
      this.next(); // type
      const after = this.peek();
      if (after.kind === 'punct' && (after.value === '{' || after.value === '*')) {
        this.consumeUntilStatementEnd();
        this.erase(exportTok.start, this.pos);
        return;
      }
      if (after.kind === 'ident') {
        this.skipTypeAliasTail();
        this.erase(exportTok.start, this.pos);
        return;
      }
    }

    // `export opaque type ...`
    if (next.kind === 'ident' && next.value === 'opaque' && this.peekN(1).kind === 'ident' && this.peekN(1).value === 'type') {
      this.next(); // opaque
      this.next(); // type
      this.skipTypeAliasTail();
      this.erase(exportTok.start, this.pos);
      return;
    }

    // `export interface ...`
    if (next.kind === 'ident' && next.value === 'interface' && this.peekN(1).kind === 'ident') {
      this.next(); // interface
      this.skipInterfaceTail();
      this.erase(exportTok.start, this.pos);
      return;
    }

    // `export { type A, B } [from '...']`
    if (next.kind === 'punct' && next.value === '{') {
      this.parseImportNamedSpecifiers(exportTok.start, false, exportTok.start);
      return;
    }
  }

  private skipTypeAliasTail(): void {
    // Name
    if (this.peek().kind === 'ident') this.next();
    // Optional `<T, U>`
    if (this.peek().kind === 'punct' && this.peek().value === '<') {
      this.skipAngleBrackets();
    }
    // Optional `: SuperType` (for `opaque type Foo: Super = Impl`)
    if (this.peek().kind === 'punct' && this.peek().value === ':') {
      this.next();
      this.skipType();
    }
    // `= TypeExpr`
    if (this.peek().kind === 'punct' && this.peek().value === '=') {
      this.next();
      this.skipType();
    }
    if (this.peek().kind === 'punct' && this.peek().value === ';') {
      this.next();
    }
  }

  private skipInterfaceTail(): void {
    if (this.peek().kind === 'ident') this.next();
    if (this.peek().kind === 'punct' && this.peek().value === '<') {
      this.skipAngleBrackets();
    }
    if (this.peek().kind === 'ident' && this.peek().value === 'extends') {
      this.next();
      while (this.peek().kind !== 'eof' && !(this.peek().kind === 'punct' && this.peek().value === '{')) {
        this.skipType();
        if (this.peek().kind === 'punct' && this.peek().value === ',') this.next();
        else break;
      }
    }
    if (this.peek().kind === 'punct' && this.peek().value === '{') {
      this.skipBalanced('{', '}');
    }
    if (this.peek().kind === 'punct' && this.peek().value === ';') {
      this.next();
    }
  }

  private skipDeclareStatement(declareTok: FlowToken): void {
    // Handle `declare export ...`, `declare module '...' { ... }`, `declare type ...`, `declare opaque type ...`,
    // `declare interface ...`, `declare class ... { ... }`, `declare function ...;`, `declare var/let/const ...;`
    if (this.peek().kind === 'ident' && this.peek().value === 'export') {
      this.next();
      if (this.peek().kind === 'ident' && this.peek().value === 'default') {
        this.next();
      }
    }
    const kind = this.peek();
    if (kind.kind === 'ident' && kind.value === 'type') {
      this.next();
      this.skipTypeAliasTail();
    } else if (kind.kind === 'ident' && kind.value === 'opaque') {
      this.next();
      if (this.peek().kind === 'ident' && this.peek().value === 'type') this.next();
      this.skipTypeAliasTail();
    } else if (kind.kind === 'ident' && (kind.value === 'interface' || kind.value === 'class' || kind.value === 'module')) {
      this.next();
      while (this.peek().kind !== 'eof') {
        const t = this.peek();
        if (t.kind === 'punct' && t.value === '{') {
          this.skipBalanced('{', '}');
          break;
        }
        if (t.kind === 'punct' && t.value === ';') {
          this.next();
          break;
        }
        this.next();
      }
      if (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
    } else if (kind.kind === 'ident' && (kind.value === 'function' || kind.value === 'component' || kind.value === 'hook')) {
      this.next();
      if (this.peek().kind === 'ident') this.next();
      if (this.peek().kind === 'punct' && this.peek().value === '<') this.skipAngleBrackets();
      if (this.peek().kind === 'punct' && this.peek().value === '(') this.skipBalanced('(', ')');
      if (this.peek().kind === 'ident' && this.peek().value === 'renders') {
        this.next();
        if (this.peek().kind === 'punct' && (this.peek().value === '?' || this.peek().value === '*')) {
          this.next();
        }
        this.skipType();
      } else if (this.peek().kind === 'punct' && this.peek().value === ':') {
        this.next();
        this.skipType();
      }
      this.skipFlowPredicateIfPresent();
      if (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
    } else {
      // `declare var/let/const x: Type;` or `declare export default Type;`
      if (kind.kind === 'ident' && (kind.value === 'var' || kind.value === 'let' || kind.value === 'const')) {
        this.next();
        if (this.peek().kind === 'ident') this.next();
        if (this.peek().kind === 'punct' && this.peek().value === ':') {
          this.next();
          this.skipType();
        }
      } else {
        this.skipType();
      }
      if (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
    }
    this.erase(declareTok.start, this.pos);
  }

  private consumeUntilStatementEnd(): void {
    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') return;
      if (p.kind === 'punct' && p.value === ';') {
        this.next();
        return;
      }
      if (p.newlineBefore) return;
      if (p.kind === 'punct' && p.value === '{') {
        this.skipBalanced('{', '}');
        continue;
      }
      this.next();
    }
  }

  /** Handles `const` / `let` / `var` variable declarations. */
  private parseVarDeclaration(): void {
    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') return;
      if (p.kind === 'ident') {
        this.next();
      } else if (p.kind === 'punct' && p.value === '{') {
        this.skipBalanced('{', '}');
      } else if (p.kind === 'punct' && p.value === '[') {
        this.skipBalanced('[', ']');
      } else {
        return;
      }

      // Optional `: Type` annotation right after the binding pattern
      if (this.peek().kind === 'punct' && this.peek().value === ':') {
        const start = this.peek().start;
        this.next(); // :
        this.skipType();
        this.erase(start, this.pos);
      }

      // Optional `= initializer`
      if (this.peek().kind === 'punct' && this.peek().value === '=') {
        this.next();
        this.parseUntil(new Set([',', ';', ')']), true);
      }

      if (this.peek().kind === 'punct' && this.peek().value === ',') {
        this.next();
        continue;
      }
      return;
    }
  }

  /** Handles `function` declaration or expression after the `function` keyword. */
  private parseFunctionAfterKeyword(): void {
    if (this.peek().kind === 'punct' && this.peek().value === '*') {
      this.next();
    }
    if (this.peek().kind === 'ident') {
      this.next();
    }
    if (this.peek().kind === 'punct' && this.peek().value === '<') {
      const start = this.peek().start;
      if (this.skipAngleBrackets()) {
        this.erase(start, this.pos);
      }
    }
    if (this.peek().kind === 'punct' && this.peek().value === '(') {
      this.stripParamList();
      this.stripReturnType(true);
    }
    if (this.peek().kind === 'punct' && this.peek().value === '{') {
      this.parseBracedBlock(true);
    }
  }

  /** Handles `class` declaration or expression after the `class` keyword. */
  private parseClassAfterKeyword(): void {
    // Optional class name
    if (this.peek().kind === 'ident' && this.peek().value !== 'extends' && this.peek().value !== 'implements') {
      this.next();
    }
    // Optional class type params `<+T, U: Bound>`
    if (this.peek().kind === 'punct' && this.peek().value === '<') {
      const start = this.peek().start;
      if (this.skipAngleBrackets()) {
        this.erase(start, this.pos);
      }
    }
    // Optional `extends Base<T>`
    if (this.peek().kind === 'ident' && this.peek().value === 'extends') {
      this.next();
      // Base expression up to `<` (type args), `implements`, or `{`
      while (true) {
        const p = this.peek();
        if (p.kind === 'eof') return;
        if (p.kind === 'punct' && p.value === '{') break;
        if (p.kind === 'ident' && p.value === 'implements') break;
        if (p.kind === 'punct' && p.value === '<') {
          const saved = this.save();
          const start = p.start;
          if (this.skipAngleBrackets()) {
            const after = this.peek();
            if (
              (after.kind === 'punct' && after.value === '{') ||
              (after.kind === 'ident' && after.value === 'implements')
            ) {
              this.erase(start, this.pos);
              break;
            }
          }
          this.restore(saved);
        }
        this.next();
      }
    }
    // Optional `implements I1<T>, I2`
    if (this.peek().kind === 'ident' && this.peek().value === 'implements') {
      const start = this.peek().start;
      this.next(); // implements
      while (this.peek().kind !== 'eof' && !(this.peek().kind === 'punct' && this.peek().value === '{')) {
        this.skipType();
        if (this.peek().kind === 'punct' && this.peek().value === ',') this.next();
        else break;
      }
      this.erase(start, this.pos);
    }
    // Class body `{ ... }`
    if (this.peek().kind === 'punct' && this.peek().value === '{') {
      this.parseClassBody();
    }
  }

  private parseClassBody(): void {
    const open = this.next(); // '{'
    if (open.kind !== 'punct' || open.value !== '{') return;

    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') return;
      if (p.kind === 'punct' && p.value === '}') {
        this.next();
        return;
      }
      if (p.kind === 'punct' && p.value === ';') {
        this.next();
        continue;
      }

      const memberStart = p.start;

      // `declare prop: Type;` inside class
      if (p.kind === 'ident' && p.value === 'declare') {
        const after = this.peekN(1);
        if (
          after.kind !== 'punct' ||
          (after.value !== '(' && after.value !== '=' && after.value !== ':' && after.value !== ';')
        ) {
          this.next(); // declare
          if (this.peek().kind === 'ident' && this.peek().value === 'static') this.next();
          if (this.peek().kind === 'punct' && (this.peek().value === '+' || this.peek().value === '-')) this.next();
          if (this.peek().kind === 'ident' || this.peek().kind === 'string' || this.peek().kind === 'number') this.next();
          if (this.peek().kind === 'punct' && this.peek().value === '?') this.next();
          if (this.peek().kind === 'punct' && this.peek().value === ':') {
            this.next();
            this.skipType();
          }
          if (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
          this.erase(memberStart, this.pos);
          continue;
        }
      }

      // `static { ... }` static initialization block
      if (p.kind === 'ident' && p.value === 'static' && this.peekN(1).kind === 'punct' && this.peekN(1).value === '{') {
        this.next();
        this.parseBracedBlock(true);
        continue;
      }

      // Consume modifiers: `static`, `async`, `get`, `set`, `*`, variance `+`/`-`
      let varianceRange: [number, number] | null = null;
      while (true) {
        const m = this.peek();
        if (m.kind === 'punct' && (m.value === '+' || m.value === '-')) {
          varianceRange = [m.start, m.end];
          this.next();
          continue;
        }
        if (m.kind === 'punct' && m.value === '*') {
          this.next();
          continue;
        }
        if (
          m.kind === 'ident' &&
          (m.value === 'static' || m.value === 'async' || m.value === 'get' || m.value === 'set')
        ) {
          const after = this.peekN(1);
          const isModifier =
            !after.newlineBefore &&
            (after.kind === 'ident' ||
              after.kind === 'string' ||
              after.kind === 'number' ||
              (after.kind === 'punct' && (after.value === '[' || after.value === '*' || after.value === '+' || after.value === '-')));
          if (isModifier) {
            this.next();
            continue;
          }
        }
        break;
      }

      // Property / method name
      let isPrivateMember = false;
      const nameTok = this.peek();
      if (nameTok.kind === 'punct' && nameTok.value === '[') {
        // Could be computed method/field `[Symbol.iterator]()` OR Flow indexer `[key: string]: Value;`
        const saved = this.save();
        this.skipBalanced('[', ']');
        const afterBracket = this.peek();
        if (afterBracket.kind === 'punct' && afterBracket.value === ':') {
          this.next(); // :
          this.skipType();
          if (this.peek().kind === 'punct' && this.peek().value === '=') {
            // Computed field with type & initializer: `[k]: Type = val`
            this.restore(saved);
            this.parseBracketedExpr();
          } else {
            // Uninitialized computed field or Flow indexer `[key: string]: Value;` -> erase whole member!
            if (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
            this.erase(memberStart, this.pos);
            continue;
          }
        } else {
          this.restore(saved);
          this.parseBracketedExpr();
        }
      } else if (nameTok.kind === 'punct' && nameTok.value === '#' && this.peekN(1).kind === 'ident') {
        isPrivateMember = true;
        this.next(); // #
        this.next(); // private name ident
      } else if (nameTok.kind === 'ident' || nameTok.kind === 'string' || nameTok.kind === 'number') {
        if (nameTok.kind === 'ident' && nameTok.value.startsWith('#')) {
          isPrivateMember = true;
        }
        this.next();
      } else {
        this.next();
        continue;
      }

      // Method: `foo<T>(...): Ret { ... }`
      if (this.peek().kind === 'punct' && (this.peek().value === '<' || this.peek().value === '(')) {
        if (varianceRange) this.erase(varianceRange[0], varianceRange[1]);
        if (this.peek().kind === 'punct' && this.peek().value === '<') {
          const start = this.peek().start;
          if (this.skipAngleBrackets()) this.erase(start, this.pos);
        }
        if (this.peek().kind === 'punct' && this.peek().value === '(') {
          this.stripParamList();
          this.stripReturnType(true);
        }
        if (this.peek().kind === 'punct' && this.peek().value === '{') {
          this.parseBracedBlock(true);
        } else if (this.peek().kind === 'punct' && this.peek().value === ';') {
          // Ambient method signature in class -> erase
          this.next();
          this.erase(memberStart, this.pos);
        }
        continue;
      }

      // Field with optional `?` and/or `: Type`
      const afterName = this.peek();
      if (afterName.kind === 'punct' && (afterName.value === '?' || afterName.value === ':')) {
        const annotStart = afterName.start;
        if (afterName.value === '?') this.next();
        if (this.peek().kind === 'punct' && this.peek().value === ':') {
          this.next();
          this.skipType();
        }
        const annotEnd = this.pos;
        if (this.peek().kind === 'punct' && this.peek().value === '=') {
          // Initialized field: erase variance + type annotation, keep `name = init`
          if (varianceRange) this.erase(varianceRange[0], varianceRange[1]);
          this.erase(annotStart, annotEnd);
          this.next(); // =
          this.parseUntil(new Set([';', '}']), true);
          if (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
        } else if (isPrivateMember) {
          // Private fields (`#foo: Type;`) must remain declared in the enclosing class (`#foo;`)
          if (varianceRange) this.erase(varianceRange[0], varianceRange[1]);
          this.erase(annotStart, annotEnd);
          if (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
        } else {
          // Uninitialized type-only public field (`prop: Type;`) -> erase entire field declaration (matches Babel/Metro)
          if (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
          this.erase(memberStart, this.pos);
        }
        continue;
      }

      // Untyped field with initializer (`+prop = 1;`)
      if (varianceRange) this.erase(varianceRange[0], varianceRange[1]);
      if (this.peek().kind === 'punct' && this.peek().value === '=') {
        this.next();
        this.parseUntil(new Set([';', '}']), true);
        if (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
      }
    }
  }

  private parseBracketedExpr(): void {
    const open = this.next(); // '['
    if (open.kind !== 'punct' || open.value !== '[') return;
    this.parseUntil(new Set([']']));
    if (this.peek().kind === 'punct' && this.peek().value === ']') this.next();
  }

  /**
   * Parses a parenthesized expression `(...)` (NOT an arrow function parameter list).
   * Handles Flow type casts `(expr: Type)` at top level of the parentheses when not inside a ternary.
   */
  private parseParenExpr(): void {
    const open = this.next(); // '('
    if (open.kind !== 'punct' || open.value !== '(') return;
    let ternaryDepth = 0;

    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') return;
      if (p.kind === 'punct' && p.value === ')') {
        this.next();
        return;
      }
      if (p.kind === 'punct' && p.value === '?') {
        ternaryDepth++;
        this.next();
        continue;
      }
      if (p.kind === 'punct' && p.value === ':') {
        if (ternaryDepth > 0) {
          ternaryDepth--;
          this.next();
          continue;
        }
        // Top-level `:` inside non-arrow `(...)` with no active ternary -> Flow type cast `(expr: Type)`!
        const castStart = p.start;
        this.next(); // :
        this.skipType();
        this.erase(castStart, this.pos);
        continue;
      }
      this.parseOneToken(false);
    }
  }

  private parseBracedBlock(isStatementBlock: boolean): void {
    const open = this.next(); // '{'
    if (open.kind !== 'punct' || open.value !== '{') return;
    let atStmtStart = isStatementBlock;
    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') return;
      if (p.kind === 'punct' && p.value === '}') {
        this.next();
        return;
      }
      if (p.kind === 'punct' && p.value === ';') {
        this.next();
        atStmtStart = isStatementBlock;
        continue;
      }
      // Object method shorthand with types inside `{ ... }`: `foo<T>(a: Type): Ret { ... }`
      if (!isStatementBlock && (p.kind === 'ident' || p.kind === 'string' || p.kind === 'number')) {
        if (this.tryParseObjectMethod()) {
          continue;
        }
      }
      atStmtStart = this.parseOneToken(atStmtStart || (isStatementBlock && p.newlineBefore));
    }
  }

  private tryParseObjectMethod(): boolean {
    const saved = this.save();
    let tok = this.peek();
    if (tok.kind === 'ident' && (tok.value === 'async' || tok.value === 'get' || tok.value === 'set')) {
      const next = this.peekN(1);
      if (!next.newlineBefore && (next.kind === 'ident' || next.kind === 'string' || next.kind === 'number' || (next.kind === 'punct' && next.value === '['))) {
        this.next();
        tok = this.peek();
      }
    }
    if (tok.kind === 'punct' && tok.value === '*') {
      this.next();
      tok = this.peek();
    }
    if (tok.kind === 'ident' || tok.kind === 'string' || tok.kind === 'number') {
      this.next();
    } else if (tok.kind === 'punct' && tok.value === '[') {
      this.skipBalanced('[', ']');
    } else {
      this.restore(saved);
      return false;
    }

    // Must be followed by `<...>(...)` or `(...)` then optional `: Ret` then `{`
    if (this.peek().kind === 'punct' && this.peek().value === '<') {
      if (!this.skipAngleBrackets()) {
        this.restore(saved);
        return false;
      }
    }
    if (this.peek().kind !== 'punct' || this.peek().value !== '(') {
      this.restore(saved);
      return false;
    }
    if (!this.skipBalanced('(', ')')) {
      this.restore(saved);
      return false;
    }
    if (this.peek().kind === 'punct' && this.peek().value === ':') {
      this.next();
      if (!this.skipType(true)) {
        this.restore(saved);
        return false;
      }
      this.skipFlowPredicateIfPresent();
    }
    if (this.peek().kind !== 'punct' || this.peek().value !== '{') {
      this.restore(saved);
      return false;
    }

    // Confirmed object method! Restore and actually strip types.
    this.restore(saved);
    tok = this.peek();
    if (tok.kind === 'ident' && (tok.value === 'async' || tok.value === 'get' || tok.value === 'set')) {
      const next = this.peekN(1);
      if (!next.newlineBefore && (next.kind === 'ident' || next.kind === 'string' || next.kind === 'number' || (next.kind === 'punct' && next.value === '['))) {
        this.next();
      }
    }
    if (this.peek().kind === 'punct' && this.peek().value === '*') this.next();
    if (this.peek().kind === 'punct' && this.peek().value === '[') {
      this.parseBracketedExpr();
    } else {
      this.next();
    }
    if (this.peek().kind === 'punct' && this.peek().value === '<') {
      const start = this.peek().start;
      if (this.skipAngleBrackets()) this.erase(start, this.pos);
    }
    this.stripParamList();
    this.stripReturnType(true);
    this.parseBracedBlock(true);
    return true;
  }

  private parseUntil(stopPuncts: Set<string>, stopOnNewlineStmt = false): void {
    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') return;
      if (p.kind === 'punct' && stopPuncts.has(p.value)) return;
      if (
        stopOnNewlineStmt &&
        p.newlineBefore &&
        p.kind === 'ident' &&
        (p.value === 'const' ||
          p.value === 'let' ||
          p.value === 'var' ||
          p.value === 'function' ||
          p.value === 'class' ||
          p.value === 'return' ||
          p.value === 'export' ||
          p.value === 'import' ||
          p.value === 'type' ||
          p.value === 'opaque' ||
          p.value === 'interface' ||
          p.value === 'declare')
      ) {
        return;
      }
      this.parseOneToken(false);
    }
  }

  /**
   * Parses one token/construct and returns whether the next token is at a statement boundary.
   */
  private parseOneToken(atStmtStart: boolean): boolean {
    const p = this.peek();
    if (p.kind === 'eof') return true;

    // Statement-start type declarations
    if (atStmtStart && p.kind === 'ident') {
      if (p.value === 'import') {
        const tok = this.next();
        this.parseImportStatement(tok);
        return false;
      }
      if (p.value === 'export') {
        const tok = this.next();
        this.parseExportStatement(tok);
        // After `export`, `const`/`function`/`class` can follow at statement-like position
        return true;
      }
      if (p.value === 'type') {
        const next = this.peekN(1);
        const afterNext = this.peekN(2);
        if (
          !next.newlineBefore &&
          next.kind === 'ident' &&
          afterNext.kind === 'punct' &&
          (afterNext.value === '=' || afterNext.value === '<')
        ) {
          const tok = this.next(); // type
          this.skipTypeAliasTail();
          this.erase(tok.start, this.pos);
          return true;
        }
      }
      if (p.value === 'opaque') {
        const next = this.peekN(1);
        const afterNext = this.peekN(2);
        if (!next.newlineBefore && next.kind === 'ident' && next.value === 'type' && afterNext.kind === 'ident') {
          const tok = this.next(); // opaque
          this.next(); // type
          this.skipTypeAliasTail();
          this.erase(tok.start, this.pos);
          return true;
        }
      }
      if (p.value === 'interface') {
        const next = this.peekN(1);
        const afterNext = this.peekN(2);
        if (
          !next.newlineBefore &&
          next.kind === 'ident' &&
          ((afterNext.kind === 'punct' && (afterNext.value === '{' || afterNext.value === '<')) ||
            (afterNext.kind === 'ident' && afterNext.value === 'extends'))
        ) {
          const tok = this.next(); // interface
          this.skipInterfaceTail();
          this.erase(tok.start, this.pos);
          return true;
        }
      }
      if (p.value === 'declare') {
        const next = this.peekN(1);
        if (
          !next.newlineBefore &&
          next.kind === 'ident' &&
          (next.value === 'type' ||
            next.value === 'opaque' ||
            next.value === 'interface' ||
            next.value === 'class' ||
            next.value === 'function' ||
            next.value === 'component' ||
            next.value === 'hook' ||
            next.value === 'var' ||
            next.value === 'let' ||
            next.value === 'const' ||
            next.value === 'module' ||
            next.value === 'export')
        ) {
          const tok = this.next();
          this.skipDeclareStatement(tok);
          return true;
        }
      }
    }

    // Variable declarations (`const` / `let` / `var`) — valid at statement start or inside `for (...)`
    if (p.kind === 'ident' && (p.value === 'const' || p.value === 'let' || p.value === 'var')) {
      const prevWasDot = this.prevKind === 'punct' && this.prevValue === '.';
      if (!prevWasDot) {
        this.next();
        this.parseVarDeclaration();
        return false;
      }
    }

    // `function` declaration / expression
    if (p.kind === 'ident' && p.value === 'function' && !(this.prevKind === 'punct' && this.prevValue === '.')) {
      this.next();
      this.parseFunctionAfterKeyword();
      return true;
    }

    // Flow Component Syntax declaration: `component Name<T>(prop: T, ...rest: Rest) renders R { ... }`
    if (
      p.kind === 'ident' &&
      p.value === 'component' &&
      (atStmtStart ||
        (this.prevKind === 'ident' && (this.prevValue === 'export' || this.prevValue === 'default'))) &&
      !(this.prevKind === 'punct' && this.prevValue === '.')
    ) {
      const nameTok = this.peekN(1);
      const afterName = this.peekN(2);
      if (
        !nameTok.newlineBefore &&
        nameTok.kind === 'ident' &&
        afterName.kind === 'punct' &&
        (afterName.value === '(' || afterName.value === '<')
      ) {
        const saved = this.save();
        const kwTok = this.next(); // component
        this.next(); // Name
        let ok = true;
        if (this.peek().kind === 'punct' && this.peek().value === '<') {
          const genStart = this.peek().start;
          if (this.skipAngleBrackets()) {
            this.erase(genStart, this.pos);
          } else {
            ok = false;
          }
        }
        if (ok && this.peek().kind === 'punct' && this.peek().value === '(') {
          this.replace(kwTok.start, kwTok.end, 'function');
          this.stripComponentParamList();
          if (this.peek().kind === 'ident' && this.peek().value === 'renders') {
            const rendersStart = this.peek().start;
            this.next(); // renders
            if (this.peek().kind === 'punct' && (this.peek().value === '?' || this.peek().value === '*')) {
              this.next();
            }
            this.skipType(false);
            this.erase(rendersStart, this.pos);
          }
          this.stripReturnType(false);
          return true;
        }
        this.restore(saved);
      }
    }

    // Flow Hook Syntax declaration: `hook useName<T>(x: T): R { ... }`
    if (
      p.kind === 'ident' &&
      p.value === 'hook' &&
      (atStmtStart ||
        (this.prevKind === 'ident' &&
          (this.prevValue === 'export' || this.prevValue === 'default' || this.prevValue === 'async'))) &&
      !(this.prevKind === 'punct' && this.prevValue === '.')
    ) {
      const nameTok = this.peekN(1);
      const afterName = this.peekN(2);
      if (
        !nameTok.newlineBefore &&
        nameTok.kind === 'ident' &&
        afterName.kind === 'punct' &&
        (afterName.value === '(' || afterName.value === '<')
      ) {
        const saved = this.save();
        const kwTok = this.next(); // hook
        this.next(); // useName
        let ok = true;
        if (this.peek().kind === 'punct' && this.peek().value === '<') {
          const genStart = this.peek().start;
          if (this.skipAngleBrackets()) {
            this.erase(genStart, this.pos);
          } else {
            ok = false;
          }
        }
        if (ok && this.peek().kind === 'punct' && this.peek().value === '(') {
          this.replace(kwTok.start, kwTok.end, 'function');
          this.stripParamList();
          this.stripReturnType(false);
          return true;
        }
        this.restore(saved);
      }
    }

    // `class` declaration / expression
    if (p.kind === 'ident' && p.value === 'class' && !(this.prevKind === 'punct' && this.prevValue === '.')) {
      this.next();
      this.parseClassAfterKeyword();
      return true;
    }

    // `catch (e: Type)`
    if (p.kind === 'ident' && p.value === 'catch' && this.peekN(1).kind === 'punct' && this.peekN(1).value === '(') {
      this.next(); // catch
      this.stripParamList();
      return false;
    }

    // `expr as Type` / `expr satisfies Type`
    if (
      p.kind === 'ident' &&
      !p.newlineBefore &&
      (p.value === 'as' || p.value === 'satisfies') &&
      (this.prevKind === 'ident' ||
        this.prevKind === 'string' ||
        this.prevKind === 'number' ||
        this.prevKind === 'template' ||
        this.prevKind === 'template_tail' ||
        (this.prevKind === 'punct' && (this.prevValue === ')' || this.prevValue === ']' || this.prevValue === '}')))
    ) {
      const start = p.start;
      this.next(); // as / satisfies
      this.skipType(true);
      this.erase(start, this.pos);
      return false;
    }

    // Flow `match (expr) { pat => body, ... }` expression/statement desugaring
    if (
      p.kind === 'ident' &&
      p.value === 'match' &&
      !(this.prevKind === 'punct' && this.prevValue === '.') &&
      this.peekN(1).kind === 'punct' &&
      this.peekN(1).value === '('
    ) {
      if (this.tryDesugarFlowMatch()) {
        return false;
      }
    }

    // Parentheses: either arrow function `(params): Ret =>` or parenthesized expression `(expr: Type)`
    if (p.kind === 'punct' && p.value === '(') {
      if (this.isArrowFunctionStart()) {
        this.stripParamList();
        this.stripReturnType(false);
        return false;
      }
      this.parseParenExpr();
      return false;
    }

    // `<`: generic arrow `<T>(x) =>`, call type arguments `foo<Bar>(x)`, or JSX `<View>`
    if (p.kind === 'punct' && p.value === '<') {
      if (this.isGenericArrowStart()) {
        const start = p.start;
        this.skipAngleBrackets();
        this.erase(start, this.pos);
        this.stripParamList();
        this.stripReturnType(false);
        return false;
      }
      // Explicit type arguments on call/new: `foo<Bar>(...)` or `new Map<K, V>(...)`
      if (
        this.prevKind === 'ident' ||
        (this.prevKind === 'punct' && (this.prevValue === ')' || this.prevValue === ']'))
      ) {
        const saved = this.save();
        const start = p.start;
        if (this.skipAngleBrackets()) {
          const after = this.peek();
          if (
            (after.kind === 'punct' && after.value === '(') ||
            after.kind === 'template' ||
            after.kind === 'template_head'
          ) {
            this.erase(start, this.pos);
            return false;
          }
        }
        this.restore(saved);
      }
      // JSX element / fragment
      if (this.canStartJsx()) {
        const nextCh = this.src[p.end] ?? '';
        if (nextCh === '>' || isIdentStart(nextCh)) {
          this.scanJsxElement();
          return false;
        }
      }
    }

    // Braces `{ ... }`: distinguish statement block vs object literal
    if (p.kind === 'punct' && p.value === '{') {
      const isBlock =
        atStmtStart ||
        (this.prevKind === 'punct' && (this.prevValue === ')' || this.prevValue === '=>' || this.prevValue === ';')) ||
        (this.prevKind === 'ident' && (this.prevValue === 'else' || this.prevValue === 'try' || this.prevValue === 'finally' || this.prevValue === 'do'));
      this.parseBracedBlock(isBlock);
      return isBlock;
    }

    // Brackets `[ ... ]`
    if (p.kind === 'punct' && p.value === '[') {
      this.parseBracketedExpr();
      return false;
    }

    const tok = this.next();
    return tok.kind === 'punct' && tok.value === ';';
  }

  /**
   * Desugars a Flow `match (expr) { | 'a' | 'b' => res, _ => fallback }` expression/statement
   * into an equivalent IIFE `((__op_m) => { if (...) return ...; ... })(expr)`.
   */
  private tryDesugarFlowMatch(): boolean {
    const saved = this.save();
    const matchTok = this.next(); // 'match'
    const openParen = this.peek();
    if (openParen.kind !== 'punct' || openParen.value !== '(') {
      this.restore(saved);
      return false;
    }
    const discStart = openParen.end;
    if (!this.skipBalanced('(', ')')) {
      this.restore(saved);
      return false;
    }
    const discEnd = this.pos - 1;
    const openBrace = this.peek();
    if (openBrace.kind !== 'punct' || openBrace.value !== '{') {
      this.restore(saved);
      return false;
    }
    this.next(); // '{'

    const discRaw = stripFlowTypes(this.src.slice(discStart, discEnd).trim());
    const statements: string[] = [];

    while (true) {
      const p = this.peek();
      if (p.kind === 'eof') {
        this.restore(saved);
        return false;
      }
      if (p.kind === 'punct' && p.value === '}') {
        this.next(); // '}'
        break;
      }

      // Parse pattern list separated by `|` until `=>` or `if`
      const patterns: string[] = [];
      let isWildcard = false;
      let guardRaw: string | null = null;

      while (true) {
        if (this.peek().kind === 'punct' && this.peek().value === '|') {
          this.next();
        }
        const patStart = this.peek().start;
        let patEnd = patStart;
        let patTokens = 0;
        let singleIdent: string | null = null;
        while (true) {
          const t = this.peek();
          if (t.kind === 'eof') {
            this.restore(saved);
            return false;
          }
          if (t.kind === 'punct' && (t.value === '|' || t.value === '=>')) break;
          if (t.kind === 'ident' && t.value === 'if' && this.peekN(1).kind === 'punct' && this.peekN(1).value === '(') {
            break;
          }
          if (t.kind === 'punct' && t.value === '(') {
            this.skipBalanced('(', ')');
          } else if (t.kind === 'punct' && t.value === '{') {
            this.skipBalanced('{', '}');
          } else if (t.kind === 'punct' && t.value === '[') {
            this.skipBalanced('[', ']');
          } else {
            this.next();
            if (patTokens === 0 && t.kind === 'ident') singleIdent = t.value;
          }
          patTokens++;
          patEnd = this.pos;
        }
        if (patTokens === 1 && singleIdent === '_') {
          isWildcard = true;
        } else if (patEnd > patStart) {
          patterns.push(this.src.slice(patStart, patEnd).trim());
        }

        if (this.peek().kind === 'punct' && this.peek().value === '|') {
          this.next();
          continue;
        }
        break;
      }

      // Optional guard: `if (cond)`
      if (this.peek().kind === 'ident' && this.peek().value === 'if' && this.peekN(1).kind === 'punct' && this.peekN(1).value === '(') {
        this.next(); // if
        const gStart = this.peek().end;
        if (!this.skipBalanced('(', ')')) {
          this.restore(saved);
          return false;
        }
        guardRaw = stripFlowTypes(this.src.slice(gStart, this.pos - 1).trim());
      }

      if (this.peek().kind !== 'punct' || this.peek().value !== '=>') {
        this.restore(saved);
        return false;
      }
      this.next(); // '=>'

      // Arm body: either `{ ... }` block or expression up to `,` / `}`
      let bodyCode: string;
      if (this.peek().kind === 'punct' && this.peek().value === '{') {
        const bStart = this.peek().start;
        if (!this.skipBalanced('{', '}')) {
          this.restore(saved);
          return false;
        }
        bodyCode = stripFlowTypes(this.src.slice(bStart, this.pos));
      } else {
        const eStart = this.peek().start;
        let depth = 0;
        while (true) {
          const t = this.peek();
          if (t.kind === 'eof') break;
          if (depth === 0 && t.kind === 'punct' && (t.value === ',' || t.value === '}')) break;
          if (t.kind === 'punct' && (t.value === '(' || t.value === '{' || t.value === '[')) depth++;
          else if (t.kind === 'punct' && (t.value === ')' || t.value === '}' || t.value === ']')) depth = Math.max(0, depth - 1);
          this.next();
        }
        const exprRaw = stripFlowTypes(this.src.slice(eStart, this.pos).trim());
        bodyCode = `{ return (${exprRaw}); }`;
      }

      if (this.peek().kind === 'punct' && this.peek().value === ',') {
        this.next();
      }

      const matchCond = isWildcard
        ? 'true'
        : patterns.map((pat) => `(__op_m === (${pat}))`).join(' || ') || 'false';
      const fullCond = guardRaw ? `(${matchCond}) && (${guardRaw})` : matchCond;
      if (fullCond === 'true') {
        statements.push(bodyCode);
      } else {
        statements.push(`if (${fullCond}) ${bodyCode}`);
      }
    }

    const matchEnd = this.pos;
    const origNewlines = (this.src.slice(matchTok.start, matchEnd).match(/\n/g) ?? []).length;
    const padding = origNewlines > 0 ? '\n'.repeat(origNewlines) : '';
    const desugared = `((__op_m) => { ${statements.join(' ')} })(${discRaw})${padding}`;
    this.replace(matchTok.start, matchEnd, desugared);
    return true;
  }

  run(): string {
    let atStmtStart = true;
    while (this.peek().kind !== 'eof') {
      const p = this.peek();
      if (p.newlineBefore) atStmtStart = true;
      atStmtStart = this.parseOneToken(atStmtStart);
    }

    if (this.edits.length === 0) return this.src;

    // Sort & merge overlapping blank-erasure ranges while preserving explicit replacements
    this.edits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: Array<[number, number, string?]> = [];
    for (const [start, end, repl] of this.edits) {
      const last = merged[merged.length - 1];
      if (last && start <= last[1]) {
        if (last[2] === undefined && repl === undefined) {
          if (end > last[1]) last[1] = end;
        } else if (end <= last[1]) {
          // Nested edit inside an already-recorded replacement/erasure range
          continue;
        } else {
          merged.push([last[1], end, repl]);
        }
      } else {
        merged.push([start, end, repl]);
      }
    }

    let out = '';
    let cursor = 0;
    for (const [start, end, repl] of merged) {
      out += this.src.slice(cursor, start);
      out += repl !== undefined ? repl : blankPreservingNewlines(this.src.slice(start, end));
      cursor = end;
    }
    out += this.src.slice(cursor);
    return out;
  }
}

/**
 * Strips Flow type annotations from a JavaScript / JSX source string while
 * preserving line numbers, matching Metro's default Flow-stripping behavior
 * for plain `.js` files (including inside `node_modules` dependencies).
 */
export function stripFlowTypes(source: string): string {
  return new FlowStripper(source).run();
}

export function maybeStripFlowTypes(source: string): string {
  if (hasFlowPragma(source)) {
    return stripFlowTypes(source);
  }
  try {
    JSX_PROBE_TRANSPILER.transformSync(source);
    return source;
  } catch {
    return stripFlowTypes(source);
  }
}

function resolveRelativeJsTarget(fromFilePath: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFilePath), specifier);
  const candidates = [
    base,
    `${base}.ios.js`,
    `${base}.native.js`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, 'index.js'),
    path.join(base, 'index.mjs'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore missing candidate
    }
  }
  return null;
}

function isRuntimeEmptyJsModule(content: string): boolean {
  // Strip block comments, line comments, `"use strict"` directives, empty `export {}`, and semicolons/whitespace.
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '')
    .replace(/(['"])use strict\1\s*;?/g, '')
    .replace(/\bexport\s*\{\s*\}\s*;?/g, '')
    .replace(/[\s;]+/g, '');
  return stripped.length === 0;
}

const RELATIVE_NAMED_REEXPORT_REGEX =
  /\bexport\s*\{[^}]*\}\s*from\s*(['"])(\.\.?\/[^'"]+)\1\s*;?/g;

/**
 * Strips ESM named re-exports (`export { Foo, Bar } from "./types"`) from plain
 * `.js` modules when the resolved relative target file is runtime-empty (e.g. a
 * TypeScript `types.ts` compiled by Babel / `react-native-builder-bob` without
 * `export type`, leaving an empty `types.js` that strict ESM bundlers reject).
 */
export function stripEmptyModuleReexports(source: string, filePath: string): string {
  if (!source.includes('export') || !source.includes('from')) {
    return source;
  }
  const emptyCache = new Map<string, boolean>();
  return source.replace(RELATIVE_NAMED_REEXPORT_REGEX, (match, _quote: string, specifier: string) => {
    let isEmpty = emptyCache.get(specifier);
    if (isEmpty === undefined) {
      const targetPath = resolveRelativeJsTarget(filePath, specifier);
      if (!targetPath) {
        isEmpty = false;
      } else {
        try {
          isEmpty = isRuntimeEmptyJsModule(fs.readFileSync(targetPath, 'utf8'));
        } catch {
          isEmpty = false;
        }
      }
      emptyCache.set(specifier, isEmpty);
    }
    return isEmpty ? blankPreservingNewlines(match) : match;
  });
}

