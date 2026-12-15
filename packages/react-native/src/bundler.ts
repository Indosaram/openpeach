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

/**
 * Creates a Metro-compatible Bun build plugin that resolves `react-native` and
 * React JSX runtime imports to `@openpeach/react-native` and loads `.js` files
 * using the JSX loader (matching Metro's default `.js` JSX behavior).
 */
export function createMetroCompatPlugin(
  extraAliases: Record<string, string> = {}
): BunPlugin {
  const aliasMap = new Map<string, string>([
    ['react-native', OPENPEACH_RN_RUNTIME_PATH],
    ['react', OPENPEACH_RN_RUNTIME_PATH],
    ['react/jsx-runtime', OPENPEACH_RN_RUNTIME_PATH],
    ['react/jsx-dev-runtime', OPENPEACH_RN_RUNTIME_PATH],
    ['@openpeach/react-native', OPENPEACH_RN_RUNTIME_PATH],
    ...Object.entries(extraAliases).map(([k, v]) => [k, path.resolve(v)] as const),
  ]);

  return {
    name: 'openpeach-metro-compat',
    setup(build) {
      build.onResolve(
        { filter: /^(react-native|react(\/jsx-(dev-)?runtime)?|@openpeach\/react-native)$/ },
        (args) => {
          if (args.path === 'react-native') {
            return { path: 'react-native', namespace: 'openpeach-rn-cjs' };
          }
          const target = aliasMap.get(args.path);
          if (target) {
            return { path: target };
          }
          return undefined;
        }
      );

      build.onLoad({ filter: /.*/, namespace: 'openpeach-rn-cjs' }, () => ({
        contents: `const rn = require(${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)}); module.exports = rn;`,
        loader: 'js',
      }));

      // Exclude host-side runner/oracle/compiler re-exports when bundling a mobile RN app
      // so app bundles stay pure RN runtime + JSX without pulling in host CanvasKit/simctl.
      build.onResolve(
        { filter: /^\.\/(rn-runner|bundler|native-module-compiler)\.ts$/ },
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
    plugins: [createMetroCompatPlugin(options.aliases)],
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
