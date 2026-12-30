/**
 * @openpeach/cli — Self-Contained Static Export (`openpeach build`)
 *
 * Exports a React Native / Expo or SwiftUI project into a 100% self-contained
 * static directory that runs completely client-side in any modern browser
 * without a backend server or `/ws` WebSocket connection:
 *
 *   openpeach build <project-dir> [--out <dir>] [--base-url <path>] [--preview-id <id>] [--device <preset>]
 *
 * Emits:
 *   - `index.html` (configured with `window.__OPENPEACH_STATIC_CONFIG__`, zero `/ws` calls)
 *   - `manifest.json` (inventory of content-hashed assets, hashes, sizes, config)
 *   - `compositor-worker.<hash>.js`
 *   - `assets/browser-runtime.<hash>.js`
 *   - `assets/app.<hash>.js` (RN/Expo) OR `assets/app.<hash>.wasm` (SwiftUI)
 *   - `assets/openpeach_engine.<hash>.wasm`
 *   - `canvaskit/canvaskit.<hash>.js`
 *   - `canvaskit/canvaskit.<hash>.wasm`
 *   - `fonts/*`
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BunPlugin } from 'bun';
import {
  DEFAULT_DEVICE_PRESET_ID,
  DEVICE_PRESETS,
  resolveDevicePreset,
  type DevicePreset,
  type DevicePresetId,
} from '../../../core/src/device-presets.ts';
import { DEVICE_TOOLBAR_PRESETS } from '../../../web/src/inspector-controller.ts';
import {
  resolveBundledFontsDir,
  resolveCanvasKitPaths,
  resolveEngineWasmPath,
  resolvePackageRoot,
  resolveWebPublicDir,
} from '../../../core/src/package-paths.ts';
import { sanitizePreviewId } from '../../../core/src/swiftwasm-runtime.ts';
import {
  buildSwiftWasmProjectAsync,
  SwiftWasmBuildError,
} from '../../../core/src/swiftwasm-builder.ts';
import { C_LIBRARY_MODE_ENV } from '../../../core/src/c-module-library.ts';
import {
  scanSwiftUIProject,
  SwiftProjectNotFoundError,
} from '../../../core/src/swiftui-project-scanner.ts';
import {
  detectAndroidProject,
  detectCapacitorProject,
  detectFlutterProject,
  detectTauriProject,
} from '../project-adapter.ts';
import { injectCapacitorShimIntoHtml, rewriteSafeAreaEnv } from '../../../capacitor/src/index.ts';
import {
  ensureFlutterWebBuild,
  injectFlutterShimIntoHtml,
} from '../../../flutter/src/index.ts';
import {
  createCommunityStubFallbackPlugin,
  createProjectResolverPlugin,
  ProjectResolutionError,
  resolveReactNativeProject,
  type ResolvedReactNativeProject,
} from '../../../react-native/src/index.ts';
import {
  resolveTurboExpoModuleBinding,
  type TurboExpoModuleBinding,
} from '../../../react-native/src/turbomodule-resolver.ts';
import {
  maybeStripFlowTypes,
  stripEmptyModuleReexports,
} from '../../../react-native/src/bundler.ts';

export const BUILD_USAGE =
  'Usage: openpeach build <project-dir> [--out <dir>] [--base-url <path>] [--preview-id <id>] [--device <preset>] [--shared-assets-dir <dir> --shared-assets-url <url>] [--prune-shared-root <dir>]';

export class StaticBuildError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = 'StaticBuildError';
    this.exitCode = exitCode;
  }
}

export interface ParsedBuildArgs {
  projectDir: string;
  outDir: string;
  baseUrl: string;
  previewId: string;
  devicePreset: DevicePreset;
  sharedAssetsDir?: string;
  sharedAssetsUrl?: string;
  pruneSharedRoot?: string;
}

export interface PruneSharedAssetsOptions {
  sharedAssetsDir: string;
  /** Directories containing active static previews (either individual preview dirs with manifest.json, or parent dirs whose immediate children contain manifest.json). */
  previewDirs: string[];
  sharedAssetsUrl?: string;
  dryRun?: boolean;
}

export interface PruneSharedAssetsResult {
  referencedFlutterCanvasKitHashes: string[];
  removedFlutterCanvasKitHashes: string[];
  removedFiles: string[];
  reclaimedBytes: number;
}

export interface BuildStaticPreviewOptions {
  projectDir: string;
  outDir?: string;
  baseUrl?: string;
  previewId?: string;
  device?: DevicePresetId | DevicePreset;
  workspaceRoot?: string;
  sharedAssetsDir?: string;
  sharedAssetsUrl?: string;
}

export interface StaticExportFileRecord {
  path: string;
  sha256: string;
  bytes: number;
}

export type StaticExportFramework = 'react-native' | 'expo' | 'swiftui' | 'capacitor' | 'flutter';

export interface StaticExportManifest {
  version: 1;
  mode: 'static';
  platform: 'rn' | 'swiftui' | 'capacitor' | 'flutter';
  framework: StaticExportFramework;
  renderMode?: 'scene' | 'webview';
  webviewUrl?: string;
  bundleBytes: number;
  browserRuntimeBytes: number;
  appName: string;
  previewId: string;
  baseUrl: string;
  device: DevicePresetId;
  builtAt: string;
  entryHtml: 'index.html';
  manifestUrl: 'manifest.json';
  appBundle?: string;
  wasmUrl?: string;
  resourceFiles?: Record<string, string>;
  compositorWorkerUrl: string;
  browserRuntimeUrl: string;
  assets: {
    engineWasmUrl: string;
    canvaskitJsUrl: string;
    canvaskitWasmUrl: string;
    fonts: string[];
  };
  files: StaticExportFileRecord[];
}

export interface BuildStaticPreviewResult {
  outDir: string;
  platform: 'rn' | 'swiftui' | 'capacitor' | 'flutter';
  manifest: StaticExportManifest;
  durationMs: number;
}

const SAFE_ROOT_RELATIVE_BASE_URL_RE = /^\/[A-Za-z0-9._~\/-]*$/;
const UNSAFE_BASE_URL_CHAR_RE = /[\u0000-\u001f\u007f\s"'<>`\\]/;

function hasDotDotPathSegment(pathname: string): boolean {
  for (const segment of pathname.split('/')) {
    if (segment === '..') return true;
    try {
      if (decodeURIComponent(segment) === '..') return true;
    } catch {
      return true;
    }
  }
  return false;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/`/g, '&#96;');
}

export function normalizeBaseUrl(raw?: string): string {
  if (raw === undefined) {
    return './';
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    throw new StaticBuildError(
      `Invalid --base-url "${raw}": control characters are not allowed.`
    );
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '.' || trimmed === './') {
    return './';
  }

  if (UNSAFE_BASE_URL_CHAR_RE.test(trimmed)) {
    throw new StaticBuildError(
      `Invalid --base-url "${trimmed}": must not contain backslashes, whitespace, control characters, or HTML special characters.`
    );
  }

  if (trimmed.startsWith('//')) {
    throw new StaticBuildError(
      `Invalid --base-url "${trimmed}": protocol-relative URLs ("//...") are not allowed. Use "./", a root-relative path ("/subpath/"), or an explicit http:// or https:// URL.`
    );
  }

  if (trimmed.startsWith('/')) {
    if (!SAFE_ROOT_RELATIVE_BASE_URL_RE.test(trimmed) || hasDotDotPathSegment(trimmed)) {
      throw new StaticBuildError(
        `Invalid --base-url "${trimmed}": root-relative base URLs must match /^\\/[A-Za-z0-9._~\\/-]*$/ and must not contain ".." path segments.`
      );
    }
    return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new StaticBuildError(
        `Invalid --base-url "${trimmed}": malformed http/https URL.`
      );
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new StaticBuildError(
        `Invalid --base-url "${trimmed}": only http:// and https:// URL schemes are allowed.`
      );
    }
    if (parsed.search || parsed.hash) {
      throw new StaticBuildError(
        `Invalid --base-url "${trimmed}": query strings and hash fragments are not allowed in base URLs.`
      );
    }
    const rawAfterScheme = trimmed.replace(/^https?:\/\//i, '');
    const pathStart = rawAfterScheme.indexOf('/');
    const rawPath = pathStart >= 0 ? rawAfterScheme.slice(pathStart) : '';
    if (hasDotDotPathSegment(rawPath) || hasDotDotPathSegment(parsed.pathname)) {
      throw new StaticBuildError(
        `Invalid --base-url "${trimmed}": ".." path traversal segments are not allowed.`
      );
    }
    return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  }

  throw new StaticBuildError(
    `Invalid --base-url "${trimmed}": must be "./", a safe root-relative path starting with "/", or a valid http:// / https:// URL without ".." segments.`
  );
}

export function parseFlagFromArgs(cliArgs: string[], flag: string): string | undefined {
  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;
    if (arg === flag) {
      const next = cliArgs[i + 1];
      if (!next || next.startsWith('-')) {
        throw new StaticBuildError(`Missing value for ${flag}.\n${BUILD_USAGE}`);
      }
      return next;
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

export function parseBuildArgs(cliArgs: string[]): ParsedBuildArgs {
  let projectDir: string | undefined;
  const valueFlags = new Set([
    '--out',
    '--base-url',
    '--preview-id',
    '--device',
    '--shared-assets-dir',
    '--shared-assets-url',
    '--prune-shared-root',
  ]);

  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;
    if (valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (
      arg.startsWith('--out=') ||
      arg.startsWith('--base-url=') ||
      arg.startsWith('--preview-id=') ||
      arg.startsWith('--device=') ||
      arg.startsWith('--shared-assets-dir=') ||
      arg.startsWith('--shared-assets-url=') ||
      arg.startsWith('--prune-shared-root=')
    ) {
      continue;
    }
    if (arg.startsWith('-')) {
      throw new StaticBuildError(`Unknown option "${arg}".\n${BUILD_USAGE}`);
    }
    if (!projectDir) {
      projectDir = arg;
    }
  }

  if (!projectDir) {
    throw new StaticBuildError(`Missing project directory <project-dir>.\n${BUILD_USAGE}`);
  }

  const outArg = parseFlagFromArgs(cliArgs, '--out');
  const baseUrl = normalizeBaseUrl(parseFlagFromArgs(cliArgs, '--base-url'));
  const rawPreviewId = parseFlagFromArgs(cliArgs, '--preview-id');
  const rawDevice = parseFlagFromArgs(cliArgs, '--device') ?? DEFAULT_DEVICE_PRESET_ID;
  const devicePreset = resolveDevicePreset(rawDevice);
  const rawSharedDir = parseFlagFromArgs(cliArgs, '--shared-assets-dir');
  const rawSharedUrl = parseFlagFromArgs(cliArgs, '--shared-assets-url');
  const rawPruneSharedRoot = parseFlagFromArgs(cliArgs, '--prune-shared-root');
  if ((rawSharedDir && !rawSharedUrl) || (!rawSharedDir && rawSharedUrl)) {
    throw new StaticBuildError(
      `Both --shared-assets-dir and --shared-assets-url must be provided together.\n${BUILD_USAGE}`
    );
  }
  if (rawPruneSharedRoot && !rawSharedDir) {
    throw new StaticBuildError(
      `--prune-shared-root requires --shared-assets-dir and --shared-assets-url.\n${BUILD_USAGE}`
    );
  }
  const sharedAssetsDir = rawSharedDir ? path.resolve(rawSharedDir) : undefined;
  const sharedAssetsUrl = rawSharedUrl ? normalizeBaseUrl(rawSharedUrl) : undefined;
  const pruneSharedRoot = rawPruneSharedRoot ? path.resolve(rawPruneSharedRoot) : undefined;

  const resolvedProjectDir = path.resolve(projectDir);
  const outDir = outArg
    ? path.resolve(outArg)
    : path.join(resolvedProjectDir, 'dist-openpeach');

  const derivedId =
    rawPreviewId !== undefined
      ? sanitizePreviewId(rawPreviewId) || 'default'
      : sanitizePreviewId(path.basename(resolvedProjectDir)) || 'default';

  return {
    projectDir: resolvedProjectDir,
    outDir,
    baseUrl,
    previewId: derivedId,
    devicePreset,
    ...(sharedAssetsDir ? { sharedAssetsDir } : {}),
    ...(sharedAssetsUrl ? { sharedAssetsUrl } : {}),
    ...(pruneSharedRoot ? { pruneSharedRoot } : {}),
  };
}

function sha256Hex(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(bytes);
  return hasher.digest('hex');
}

function hashDirectoryFiltered(
  dirPath: string,
  relPrefix: string,
  shouldSkip?: (relPath: string) => boolean
): string {
  const hasher = new Bun.CryptoHasher('sha256');
  const walk = (currentDir: string, currentRel: string): void => {
    const entries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const nextRel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
      if (shouldSkip && shouldSkip(nextRel)) continue;
      const absPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath, nextRel);
      } else if (entry.isFile()) {
        const bytes = new Uint8Array(fs.readFileSync(absPath));
        hasher.update(`${nextRel}\0${bytes.byteLength}\0`);
        hasher.update(bytes);
      }
    }
  };
  walk(dirPath, relPrefix);
  return hasher.digest('hex').slice(0, 8);
}

const STATIC_BRAND_ASSET_NAME = /^(?:favicon\.ico|favicon\.svg|apple-touch-icon\.png|site\.webmanifest|icon-[a-z0-9-]+\.png)$/;

function writeHashedFile(
  stageDir: string,
  relDir: string,
  baseName: string,
  ext: string,
  bytes: Uint8Array,
  files: StaticExportFileRecord[]
): string {
  const fullHash = sha256Hex(bytes);
  const hash8 = fullHash.slice(0, 8);
  const fileName = `${baseName}.${hash8}${ext}`;
  const relPath = relDir ? `${relDir}/${fileName}` : fileName;
  const absPath = path.join(stageDir, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, bytes);
  files.push({
    path: relPath,
    sha256: fullHash,
    bytes: bytes.byteLength,
  });
  return relPath;
}

function writeSharedHashedFile(
  sharedDir: string,
  sharedUrlPrefix: string,
  relDir: string,
  baseName: string,
  ext: string,
  bytes: Uint8Array
): string {
  const fullHash = sha256Hex(bytes);
  const hash8 = fullHash.slice(0, 8);
  const fileName = `${baseName}.${hash8}${ext}`;
  const relPath = relDir ? `${relDir}/${fileName}` : fileName;
  const absPath = path.join(sharedDir, relPath);
  if (!fs.existsSync(absPath)) {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, bytes);
  }
  return `${sharedUrlPrefix}${relPath}`;
}

function resolveBridgeHostKey(entrypoint: string): string | null {
  const base = path.basename(entrypoint);
  if (base === 'expo-core.ts') return '__bridge__:expo-core';
  if (base === 'storage.ts') return '__bridge__:storage';
  if (base === 'expo-router.ts') return '__bridge__:expo-router';
  if (base === 'reanimated.ts') return '__bridge__:reanimated';
  if (base === 'gesture-handler.ts') return '__bridge__:gesture-handler';
  if (base === 'svg.ts') return '__bridge__:svg';
  if (base === 'expo-extended.ts') return '__bridge__:expo-extended';
  if (base === 'mock-bus.ts') return '__bridge__:mock-bus';
  return null;
}

function generateBrowserHostBridgeShim(entry: TurboExpoModuleBinding): string {
  const hostKey = resolveBridgeHostKey(entry.hostModulePath);
  if (!hostKey) {
    return `export default {};\n`;
  }
  const lines: string[] = [
    `const __hostMod = (globalThis.__OPENPEACH_HOST_MODULES__ || {})[${JSON.stringify(hostKey)}] || {};`,
  ];
  const sourceExpr = entry.exportNamespace
    ? `(__hostMod[${JSON.stringify(entry.exportNamespace)}] || __hostMod)`
    : '__hostMod';
  lines.push(`const __src = ${sourceExpr};`);

  if (entry.namedExports && entry.namedExports.length > 0) {
    for (const sym of entry.namedExports) {
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(sym) && sym !== 'default') {
        lines.push(
          `export const ${sym} = __src[${JSON.stringify(sym)}] !== undefined ? __src[${JSON.stringify(sym)}] : __hostMod[${JSON.stringify(sym)}];`
        );
      }
    }
  }

  if (entry.defaultExport) {
    lines.push(
      `export default (__hostMod[${JSON.stringify(entry.defaultExport)}] !== undefined ? __hostMod[${JSON.stringify(entry.defaultExport)}] : __src);`
    );
  } else {
    lines.push(`export default __src;`);
  }

  return `${lines.join('\n')}\n`;
}

function createBrowserStaticRnHostPlugin(fsShimPath: string, rnRuntimePath: string): BunPlugin {
  const normalizedRnRuntimePath = path.resolve(rnRuntimePath);
  return {
    name: 'openpeach-static-rn-host',
    setup(build) {
      build.onResolve({ filter: /^node:fs$/ }, () => ({ path: fsShimPath }));
      build.onResolve(
        { filter: /^(node:)?(util\/types|tls|dns|net|stream|zlib|http|https|child_process|crypto)$/ },
        (args) => ({ path: args.path, namespace: 'openpeach-browser-node-stub' })
      );
      build.onLoad({ filter: /.*/, namespace: 'openpeach-browser-node-stub' }, () => ({
        contents: `
          const noop = () => undefined;
          const proto = new Proxy({}, {
            get(_t, p) {
              if (p === '__esModule') return true;
              if (p === 'default') return exp;
              if (p === 'isDate') return (v) => v instanceof Date;
              if (p === 'then' || typeof p === 'symbol') return undefined;
              return noop;
            },
          });
          const exp = Object.create(proto);
          module.exports = exp;
        `,
        loader: 'js',
      }));

      // Intercept absolute imports of OpenPeach's host RN runtime (emitted by
      // `createProjectResolverPlugin` virtual shims like `@expo/vector-icons` and
      // `react-native-safe-area-context`) so they bind to the browser host runtime
      // instead of pulling `bun:ffi` / host-only modules into the browser bundle.
      const isSameResolvedPath = (a: string, b: string): boolean => {
        const ra = path.resolve(a);
        const rb = path.resolve(b);
        return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
      };
      build.onResolve({ filter: /packages[\\/]react-native[\\/]src[\\/]index\.ts$/ }, (args) => {
        if (isSameResolvedPath(args.path, normalizedRnRuntimePath)) {
          return { path: 'react-native', namespace: 'openpeach-browser-host-rn' };
        }
        return undefined;
      });

      build.onResolve({ filter: /^[^./]/ }, (args) => {
        if (
          args.path === 'react' ||
          args.path === 'react/jsx-runtime' ||
          args.path === 'react/jsx-dev-runtime'
        ) {
          return { path: args.path, namespace: 'openpeach-browser-host-react' };
        }
        if (args.path === 'react-native' || args.path === '@openpeach/react-native') {
          return { path: args.path, namespace: 'openpeach-browser-host-rn' };
        }
        if (args.path.startsWith('react-native/')) {
          return { path: args.path, namespace: 'openpeach-browser-host-rn-subpath' };
        }
        if (args.path === 'expo-router/head') {
          return { path: 'expo-router/head', namespace: 'openpeach-browser-host-expo-head' };
        }
        const bridgeEntry = resolveTurboExpoModuleBinding(args.path);
        if (bridgeEntry) {
          return { path: bridgeEntry.packageName, namespace: 'openpeach-browser-host-bridge' };
        }
        return undefined;
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-browser-host-react' }, (args) => {
        if (args.path === 'react') {
          return {
            contents: `
              const React = globalThis.__OPENPEACH_HOST_MODULES__['react'];
              module.exports = React;
            `,
            loader: 'js',
          };
        }
        return {
          contents: `
            const mod = globalThis.__OPENPEACH_HOST_MODULES__[${JSON.stringify(args.path)}];
            export const jsx = mod.jsx;
            export const jsxs = mod.jsxs;
            export const jsxDEV = mod.jsxDEV || mod.jsx;
            export const Fragment = mod.Fragment;
            export default mod;
          `,
          loader: 'js',
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-browser-host-expo-head' }, () => ({
        contents: `export function Head() { return null; }\nexport default Head;\n`,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'openpeach-browser-host-rn' }, () => ({
        contents: `
          const rn = globalThis.__OPENPEACH_HOST_MODULES__['react-native'];
          module.exports = rn;
        `,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'openpeach-browser-host-rn-subpath' }, (args) => {
        const sub = args.path;
        if (sub.endsWith('AppContainer')) {
          return {
            contents: `
              function AppContainer(props) { return props && props.children ? props.children : null; }
              module.exports = AppContainer;
              module.exports.default = AppContainer;
            `,
            loader: 'js',
          };
        }
        if (sub.endsWith('ReactNativeStyleAttributes')) {
          return {
            contents: `
              const attrs = new Proxy({}, { get: () => true });
              module.exports = attrs;
              module.exports.default = attrs;
            `,
            loader: 'js',
          };
        }
        if (sub.includes('codegenNativeCommands')) {
          return {
            contents: `
              function codegenNativeCommands(options) {
                const cmds = {};
                const list = (options && Array.isArray(options.supportedCommands)) ? options.supportedCommands : [];
                for (const name of list) { cmds[name] = () => undefined; }
                return new Proxy(cmds, { get(t, p) { return p in t ? t[p] : () => undefined; } });
              }
              module.exports = codegenNativeCommands;
              module.exports.default = codegenNativeCommands;
            `,
            loader: 'js',
          };
        }
        if (sub.includes('codegenNativeComponent')) {
          return {
            contents: `
              const React = (globalThis.__OPENPEACH_HOST_MODULES__ && globalThis.__OPENPEACH_HOST_MODULES__['react']) || {};
              const rn = (globalThis.__OPENPEACH_HOST_MODULES__ && globalThis.__OPENPEACH_HOST_MODULES__['react-native']) || {};
              function codegenNativeComponent(name) {
                const Comp = React.forwardRef
                  ? React.forwardRef(function NativeStub(props, ref) {
                      return React.createElement(rn.View || 'View', { ...props, ref });
                    })
                  : function NativeStub(props) { return React.createElement(rn.View || 'View', props); };
                Comp.displayName = name || 'NativeComponent';
                return Comp;
              }
              module.exports = codegenNativeComponent;
              module.exports.default = codegenNativeComponent;
            `,
            loader: 'js',
          };
        }
        if (sub.includes('unstable-internals') || sub.includes('getDevServer')) {
          return {
            contents: `
              export function getDevServer() {
                return { url: 'data:text/plain,', fullBundleUrl: null, bundleLoadedFromServer: false };
              }
              export default { getDevServer };
            `,
            loader: 'js',
          };
        }
        return {
          contents: `
            const rn = (globalThis.__OPENPEACH_HOST_MODULES__ && globalThis.__OPENPEACH_HOST_MODULES__['react-native']) || {};
            const baseFn = function () { return null; };
            const fallback = new Proxy(baseFn, {
              get(_target, prop) {
                if (prop === '__esModule') return true;
                if (prop === 'default') return fallback;
                if (prop === 'then' || typeof prop === 'symbol') return undefined;
                if (prop in rn) return rn[prop];
                return () => null;
              },
            });
            module.exports = fallback;
          `,
          loader: 'js',
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-browser-host-bridge' }, (args) => {
        const entry = resolveTurboExpoModuleBinding(args.path);
        if (!entry) return undefined;
        return {
          contents: generateBrowserHostBridgeShim(entry),
          loader: 'js',
        };
      });

      // Metro parses `.js` files as JSX by default, strips Flow annotations,
      // and tolerates ESM re-exports pointing at empty type-only `.js` files.
      build.onLoad({ filter: /\.js$/ }, async (args) => {
        const raw = await Bun.file(args.path).text();
        const contents = stripEmptyModuleReexports(maybeStripFlowTypes(raw), args.path);
        return { contents, loader: 'jsx' };
      });

      // NativeWind / Tailwind `.css` imports are no-ops in the RN CanvasKit static runtime
      build.onLoad({ filter: /\.css$/ }, () => ({
        contents: 'export default {};',
        loader: 'js',
      }));
    },
  };
}

async function bundleRnAppForBrowser(
  rnProject: ResolvedReactNativeProject,
  repoRoot: string
): Promise<Uint8Array> {
  const fsShimPath = path.join(repoRoot, 'packages/web/src/browser-fs-shim.ts');
  const tmpEntryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-rn-static-entry-'));
  try {
    const virtualEntryPath = path.join(tmpEntryDir, 'static-entry.tsx');
    let virtualSource: string;
    if (
      rnProject.projectKind === 'expo-router' &&
      rnProject.routerManifest &&
      (rnProject.routerManifest.layouts.length > 0 || rnProject.routerManifest.routes.length > 0)
    ) {
      const manifest = rnProject.routerManifest;
      const files = [
        ...manifest.layouts.map((l) => ({ key: l.id, filePath: l.filePath })),
        ...manifest.routes.map((r) => ({ key: r.routeKey, filePath: r.filePath })),
        ...(manifest.notFoundRoute
          ? [{ key: manifest.notFoundRoute.routeKey, filePath: manifest.notFoundRoute.filePath }]
          : []),
      ];
      const imports = files.map((f, i) => `import * as M${i} from ${JSON.stringify(f.filePath)};`);
      const components = files.map((f, i) => `  ${JSON.stringify(f.key)}: M${i}.default,`);
      virtualSource = [
        `import React from 'react';`,
        `import { ExpoRouterProvider } from 'expo-router';`,
        ...imports,
        `const manifest = ${JSON.stringify(manifest)};`,
        `const components = {`,
        ...components,
        `};`,
        `function ExpoRouterStaticApp() {`,
        `  return React.createElement(ExpoRouterProvider, { manifest, components, initialUrl: '/' });`,
        `}`,
        `globalThis.__OPENPEACH_STATIC_APP_MODULE__ = { default: ExpoRouterStaticApp };`,
        ``,
      ].join('\n');
    } else {
      virtualSource = [
        `import * as AppModule from ${JSON.stringify(rnProject.entryPath)};`,
        `globalThis.__OPENPEACH_STATIC_APP_MODULE__ = AppModule;`,
        ``,
      ].join('\n');
    }
    fs.writeFileSync(virtualEntryPath, virtualSource, 'utf8');

    const extraNodeModulesDirs = (process.env.OPENPEACH_EXTRA_NODE_MODULES || '')
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter(Boolean);
    const expoPublicDefines: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith('EXPO_PUBLIC_') && typeof v === 'string') {
        expoPublicDefines[`process.env.${k}`] = JSON.stringify(v);
      }
    }
    const result = await Bun.build({
      entrypoints: [virtualEntryPath],
      target: 'browser',
      format: 'iife',
      minify: true,
      banner: `if(typeof globalThis.global==="undefined"){globalThis.global=globalThis;}if(typeof globalThis.__DEV__==="undefined"){globalThis.__DEV__=false;}if(typeof globalThis.process==="undefined"){globalThis.process={env:{NODE_ENV:"production"},platform:"ios",version:""};}if(typeof globalThis.setImmediate==="undefined"){globalThis.setImmediate=function(fn,...a){return setTimeout(fn,0,...a)};globalThis.clearImmediate=function(id){clearTimeout(id)};}`,
      define: {
        'process.env.NODE_ENV': '"production"',
        'import.meta.url': '""',
        'import.meta.dir': '"."',
        ...expoPublicDefines,
      },
      plugins: [
        createBrowserStaticRnHostPlugin(
          fsShimPath,
          path.join(repoRoot, 'packages/react-native/src/index.ts')
        ),
        createProjectResolverPlugin(
          rnProject,
          extraNodeModulesDirs.length > 0 ? { extraNodeModulesDirs } : undefined
        ),
        createCommunityStubFallbackPlugin(),
      ],
    });

    if (!result.success || result.outputs.length === 0) {
      const details = result.logs.map((l) => l.message || String(l)).join('\n');
      throw new StaticBuildError(
        `Failed to bundle React Native project "${rnProject.name}" for browser static export:\n${details}`
      );
    }

    const buf = await result.outputs[0]!.arrayBuffer();
    return new Uint8Array(buf);
  } finally {
    fs.rmSync(tmpEntryDir, { recursive: true, force: true });
  }
}

export function detectRnFramework(projectDir: string): 'react-native' | 'expo' {
  const pkgPath = path.join(projectDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if ('expo' in deps || 'expo-router' in deps) {
        return 'expo';
      }
    } catch {
      // Ignore unreadable package.json
    }
  }
  if (fs.existsSync(path.join(projectDir, 'app.json'))) {
    try {
      const appJson = JSON.parse(fs.readFileSync(path.join(projectDir, 'app.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      if ('expo' in appJson) {
        return 'expo';
      }
    } catch {
      // Ignore
    }
  }
  return 'react-native';
}

export function createBrowserRuntimeSplitPlugin(
  mode: 'full' | 'rn' | 'swiftui',
  repoRoot: string
): BunPlugin {
  const ffiShim = path.join(repoRoot, 'packages/web/src/browser-ffi-shim.ts');
  const fsShim = path.join(repoRoot, 'packages/web/src/browser-fs-shim.ts');
  const rnIndexPath = path.join(repoRoot, 'packages/react-native/src/index.ts');

  return {
    name: `browser-runtime-split-${mode}`,
    setup(build) {
      build.onResolve({ filter: /^\.\/ffi(\.ts)?$/ }, () => ({ path: ffiShim }));
      build.onResolve({ filter: /^node:fs$/ }, () => ({ path: fsShim }));
      build.onResolve({ filter: /^node:crypto$/ }, () => ({
        path: 'node-crypto-stub',
        namespace: 'browser-node-stub',
      }));
      build.onResolve({ filter: /^node:module$/ }, () => ({
        path: 'node-module-stub',
        namespace: 'browser-node-stub',
      }));
      build.onResolve({ filter: /native-package-builder(\.ts)?$/ }, () => ({
        path: 'native-package-builder-stub',
        namespace: 'browser-node-stub',
      }));
      build.onResolve({ filter: /swiftui-project-scanner(\.ts)?$/ }, () => ({
        path: 'swiftui-project-scanner-stub',
        namespace: 'browser-node-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'browser-node-stub' }, (args) => {
        if (args.path === 'node-crypto-stub') {
          return {
            contents: `const createHash = () => { throw new Error('node:crypto unavailable in browser'); }; export { createHash }; export default { createHash };`,
            loader: 'js',
          };
        }
        if (args.path === 'node-module-stub') {
          return {
            contents: `export const createRequire = () => { throw new Error('createRequire unavailable in browser'); };`,
            loader: 'js',
          };
        }
        if (args.path === 'native-package-builder-stub') {
          return {
            contents: `export const createWasmJsiHostImports = () => ({ imports: {}, bindInstance: () => {}, getHandleStats: () => ({ objects: 0, strings: 0, hostFunctions: 0 }) });`,
            loader: 'js',
          };
        }
        return {
          contents: `export {};`,
          loader: 'js',
        };
      });

      if (mode === 'rn') {
        // RN/Expo static exports exclude SwiftWasm host and SwiftData code
        build.onResolve({ filter: /swiftwasm-runtime(\.ts)?$/ }, () => ({
          path: 'swiftwasm-runtime-stub',
          namespace: 'openpeach-rn-only-stub',
        }));
        build.onResolve({ filter: /swiftdata-host(\.ts)?$/ }, () => ({
          path: 'swiftdata-host-stub',
          namespace: 'openpeach-rn-only-stub',
        }));

        build.onLoad({ filter: /.*/, namespace: 'openpeach-rn-only-stub' }, (args) => {
          if (args.path === 'swiftwasm-runtime-stub') {
            return {
              contents: `
                export const WASM_CACHE_DB_NAME = 'openpeach-wasm-cache';
                export const WASM_CACHE_STORE_NAME = 'wasm-modules';
                export const sanitizePreviewId = (id) => String(id || 'default').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'default';
                export const createDefaultOpenPeachHostImports = () => ({});
                export const createIndexedDBWasmByteCache = () => null;
                export const instantiateSwiftWasmApp = async () => { throw new Error('SwiftWasm runtime excluded from RN static bundle'); };
                export const instantiateSwiftWasmLandmarks = async () => { throw new Error('SwiftWasm runtime excluded from RN static bundle'); };
                export const loadSwiftWasmWithCache = async () => { throw new Error('SwiftWasm runtime excluded from RN static bundle'); };
              `,
              loader: 'js',
            };
          }
          return {
            contents: `
              export class SwiftDataHostStore {
                constructor() {}
                createImports() { return {}; }
                exec() { return ''; }
                query() { return '[]'; }
                reset() {}
              }
            `,
            loader: 'js',
          };
        });
      }

      if (mode === 'swiftui') {
        // SwiftUI static exports exclude React, react-reconciler, RN runtime, Reanimated, GestureHandler, SVG, and Expo Router bridges.
        // `mock-bus.ts` stays real: it has no imports, and the Mock Control Panel and SwiftWasm host imports read its full state.
        const stubUnlessMockBus = (args: { path: string }) =>
          /[\\/]mock-bus(\.ts)?$/.test(args.path)
            ? undefined
            : { path: args.path, namespace: 'openpeach-swiftui-only-stub' };
        build.onResolve({ filter: /^(react|react\/jsx-runtime|react\/jsx-dev-runtime|react-reconciler)$/ }, (args) => ({
          path: args.path,
          namespace: 'openpeach-swiftui-only-stub',
        }));
        build.onResolve({ filter: /packages[\\/]react-native[\\/]src[\\/]/ }, stubUnlessMockBus);
        build.onResolve({ filter: /\.\.[\\/]\.\.[\\/]react-native[\\/]src[\\/]/ }, stubUnlessMockBus);

        build.onLoad({ filter: /.*/, namespace: 'openpeach-swiftui-only-stub' }, (args) => {
          if (args.path.includes('expo-core')) {
            return {
              contents: `
                const noop = () => {};
                const asyncNoop = async () => ({});
                export const ExpoImagePicker = { launchImageLibraryAsync: asyncNoop, launchCameraAsync: asyncNoop };
                export const ExpoLocation = { getCurrentPositionAsync: asyncNoop, requestForegroundPermissionsAsync: asyncNoop };
                export const Linking = { openURL: asyncNoop, getInitialURL: async () => null, addEventListener: () => ({ remove: noop }) };
                export default {};
              `,
              loader: 'js',
            };
          }
          if (args.path.includes('storage')) {
            return {
              contents: `
                const mem = new Map();
                export const AsyncStorage = {
                  getItem: async (k) => (mem.has(k) ? mem.get(k) : null),
                  setItem: async (k, v) => { mem.set(k, String(v)); },
                  removeItem: async (k) => { mem.delete(k); },
                  clear: async () => { mem.clear(); },
                };
                export const SecureStore = {
                  getItemAsync: async (k) => (mem.has(k) ? mem.get(k) : null),
                  setItemAsync: async (k, v) => { mem.set(k, String(v)); },
                  deleteItemAsync: async (k) => { mem.delete(k); },
                };
                export default { AsyncStorage, SecureStore };
              `,
              loader: 'js',
            };
          }
          if (args.path.includes('reconciler') || args.path.includes('fabric-renderer')) {
            return {
              contents: `
                export const createOpenPeachRoot = () => {
                  throw new Error('React Native reconciler excluded from SwiftUI static bundle');
                };
                export const createFabricRoot = () => {
                  throw new Error('React Native reconciler excluded from SwiftUI static bundle');
                };
              `,
              loader: 'js',
            };
          }
          if (args.path.includes('expo-extended')) {
            return {
              contents: `
                export const applyDeviceToExpoBridges = () => {};
                export default {};
              `,
              loader: 'js',
            };
          }
          return {
            contents: `
              export const jsx = () => null;
              export const jsxs = () => null;
              export const jsxDEV = () => null;
              export const Fragment = Symbol.for('react.fragment');
              export const createElement = () => null;
              export const setWindowDimensions = () => {};
              export default {};
            `,
            loader: 'js',
          };
        });
      }

      const isSameImporterPath = (importer: string, target: string): boolean => {
        const a = path.resolve(importer);
        const b = path.resolve(target);
        return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
      };
      build.onResolve(
        {
          filter:
            /^\.\/(rn-runner|bundler|native-module-compiler|project-resolver|turbomodule-resolver)\.ts$/,
        },
        (args) => {
          if (args.importer && isSameImporterPath(args.importer, rnIndexPath)) {
            return { path: args.path, namespace: 'browser-host-only-stub' };
          }
          return undefined;
        }
      );
      build.onLoad({ filter: /.*/, namespace: 'browser-host-only-stub' }, () => ({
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
          export const DEFAULT_ASSET_HTTP_PREFIX = undefined;
          export const STATIC_ASSET_MIME_TYPES = undefined;
          export const ProjectResolutionError = undefined;
          export const resolveLocalNodeModule = undefined;
          export const buildStaticAssetRecord = undefined;
          export const serveProjectAsset = undefined;
          export const resolveReactNativeProject = undefined;
          export const scanExpoRouterAppDir = undefined;
          export const createProjectResolverPlugin = undefined;
          export const bundleResolvedReactNativeProject = undefined;
          export const BRIDGE_REGISTRY = undefined;
          export const DEFAULT_BRIDGE_REGISTRY_ENTRIES = undefined;
          export const EXPO_CORE_BRIDGE_PATH = undefined;
          export const STORAGE_BRIDGE_PATH = undefined;
          export const EXPO_ROUTER_BRIDGE_PATH = undefined;
          export const REANIMATED_BRIDGE_PATH = undefined;
          export const GESTURE_HANDLER_BRIDGE_PATH = undefined;
          export const SVG_BRIDGE_PATH = undefined;
          export const EXPO_EXTENDED_BRIDGE_PATH = undefined;
          export const extractCanonicalPackageName = undefined;
          export const getBridgeEntry = undefined;
          export const getImplementedBridgeEntry = undefined;
          export const hasImplementedBridge = undefined;
          export const isRegisteredBridgePackage = undefined;
          export const listImplementedBridgePackages = undefined;
          export const listRegisteredBridgePackages = undefined;
          export const getImplementedBridgeEntrypoints = undefined;
          export const registerBridgeEntry = undefined;
          export const resetBridgeRegistry = undefined;
          export const generateBridgeWrapperSource = undefined;
        `,
        loader: 'js',
      }));
    },
  };
}

export async function loadOrBuildBrowserRuntimeBytes(
  repoRoot: string,
  webPublicDir: string,
  mode: 'full' | 'rn' | 'swiftui' = 'full'
): Promise<Uint8Array> {
  const splitPrebuiltName =
    mode === 'rn'
      ? 'openpeach-browser-runtime-rn.js'
      : mode === 'swiftui'
        ? 'openpeach-browser-runtime-swiftui.js'
        : 'openpeach-browser-runtime.js';
  const splitPrebuiltPath = path.join(webPublicDir, splitPrebuiltName);
  const prebuiltPath = path.join(webPublicDir, 'openpeach-browser-runtime.js');
  const browserEntry = path.join(repoRoot, 'packages/web/src/browser-runtime.ts');

  if (fs.existsSync(browserEntry)) {
    const buildRes = await Bun.build({
      entrypoints: [browserEntry],
      target: 'browser',
      format: 'iife',
      minify: true,
      define: {
        'process.env.NODE_ENV': '"production"',
        'import.meta.url': '""',
        'import.meta.dir': '"."',
      },
      plugins: [createBrowserRuntimeSplitPlugin(mode, repoRoot)],
    });
    if (buildRes.success && buildRes.outputs.length > 0) {
      return new Uint8Array(await buildRes.outputs[0]!.arrayBuffer());
    }
  }

  if (fs.existsSync(splitPrebuiltPath)) {
    return new Uint8Array(fs.readFileSync(splitPrebuiltPath));
  }

  if (fs.existsSync(prebuiltPath)) {
    return new Uint8Array(fs.readFileSync(prebuiltPath));
  }

  throw new StaticBuildError(
    `Could not locate or build OpenPeach browser runtime (expected "${browserEntry}" or "${prebuiltPath}").`
  );
}

function buildStaticIndexHtml(
  templateHtml: string,
  staticConfig: Record<string, unknown>,
  baseUrl: string,
  browserRuntimeRelPath: string
): string {
  const safeBaseUrl = normalizeBaseUrl(baseUrl);
  const rawScriptSrc =
    browserRuntimeRelPath.startsWith('/') || /^https?:\/\//i.test(browserRuntimeRelPath)
      ? browserRuntimeRelPath
      : `${safeBaseUrl}${browserRuntimeRelPath.replace(/^\/+/, '')}`;
  const scriptSrc = escapeHtmlAttribute(rawScriptSrc);
  const serializedConfig = JSON.stringify(staticConfig).replace(/</g, '\\u003c');
  const serializedPreviewId = JSON.stringify(String(staticConfig.previewId || 'default'));
  const injection = [
    `  <script>window.__OPENPEACH_PREVIEW_ID__ = ${serializedPreviewId}; window.__OPENPEACH_STATIC_CONFIG__ = ${serializedConfig};</script>`,
    `  <script src="${scriptSrc}"></script>`,
  ].join('\n');

  const resolvePreloadHref = (relPath: string): string => {
    const raw =
      relPath.startsWith('/') || /^https?:\/\//i.test(relPath)
        ? relPath
        : `${safeBaseUrl}${relPath.replace(/^\/+/, '')}`;
    return escapeHtmlAttribute(raw);
  };
  const preloadTags: string[] = [
    `  <link rel="preload" href="${scriptSrc}" as="script" />`,
  ];
  const staticAssets =
    staticConfig.assets && typeof staticConfig.assets === 'object'
      ? (staticConfig.assets as {
          canvaskitJsUrl?: unknown;
          canvaskitWasmUrl?: unknown;
          fonts?: unknown;
        })
      : null;
  if (staticConfig.renderMode !== 'webview' && staticAssets) {
    if (typeof staticAssets.canvaskitJsUrl === 'string' && staticAssets.canvaskitJsUrl) {
      preloadTags.push(
        `  <link rel="preload" href="${resolvePreloadHref(staticAssets.canvaskitJsUrl)}" as="script" />`
      );
    }
    if (typeof staticAssets.canvaskitWasmUrl === 'string' && staticAssets.canvaskitWasmUrl) {
      preloadTags.push(
        `  <link rel="preload" href="${resolvePreloadHref(staticAssets.canvaskitWasmUrl)}" as="fetch" crossorigin="anonymous" />`
      );
    }
    if (Array.isArray(staticAssets.fonts)) {
      for (const fontPath of staticAssets.fonts) {
        if (
          typeof fontPath === 'string' &&
          (fontPath.includes('Inter-Variable') || fontPath.includes('JetBrainsMono-Variable'))
        ) {
          preloadTags.push(
            `  <link rel="preload" href="${resolvePreloadHref(fontPath)}" as="fetch" crossorigin="anonymous" />`
          );
        }
      }
    }
  }

  const runtimeTag = '<script src="/openpeach-browser-runtime.js"></script>';
  if (!templateHtml.includes(runtimeTag)) {
    throw new StaticBuildError(
      'Web shell template index.html is missing expected "/openpeach-browser-runtime.js" script tag.'
    );
  }

  let html = templateHtml.replace('</head>', `${preloadTags.join('\n')}\n</head>`);
  html = html.replace(runtimeTag, injection);
  html = html.replace(
    /<link\s+rel="manifest"\s+href="[^"]*"\s*\/>/,
    '<link rel="manifest" href="./site.webmanifest" />'
  );

  // Ensure zero root-absolute worker fallback literal remains in static HTML
  html = html.replace(
    ": '/compositor-worker.js';",
    `: ${JSON.stringify(String(staticConfig.compositorWorkerUrl || 'compositor-worker.js'))};`
  );

  return html;
}

function copyDirRecursive(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function createCapacitorAssetRewriter(
  sourceWebDir: string
): (relAppPath: string, bytes: Uint8Array) => Uint8Array {
  const topDirs = new Set<string>();
  try {
    for (const entry of fs.readdirSync(sourceWebDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) {
        topDirs.add(entry.name);
      }
    }
  } catch {
    return (_rel, bytes) => bytes;
  }

  const escapedDirs = [...topDirs]
    .sort((a, b) => b.length - a.length)
    .map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const cssUrlRe = new RegExp(`url\\((["']?)\\/(${escapedDirs})\\/([^)"']+)\\1\\)`, 'g');
  const vitePreloadBaseRe = new RegExp(
    `return(["'\`])\\/(${escapedDirs})\\/\\1\\+([A-Za-z_$][\\w$]*)`,
    'g'
  );

  return (relAppPath: string, bytes: Uint8Array): Uint8Array => {
    const ext = path.extname(relAppPath).toLowerCase();
    if (ext !== '.css' && ext !== '.js' && ext !== '.mjs') return bytes;
    const raw = new TextDecoder().decode(bytes);
    const dirPosix = path.posix.dirname(relAppPath);
    let updated = rewriteSafeAreaEnv(raw);
    if (topDirs.size > 0 && ext === '.css') {
      updated = updated.replace(cssUrlRe, (_m, quote: string, topDir: string, rest: string) => {
        let rel = path.posix.relative(dirPosix === '.' ? '' : dirPosix, `${topDir}/${rest}`);
        if (!rel.startsWith('.')) rel = `./${rel}`;
        return `url(${quote}${rel}${quote})`;
      });
    } else if (topDirs.size > 0) {
      updated = updated.replace(vitePreloadBaseRe, (_m, _quote: string, topDir: string, varName: string) => {
        let rel = path.posix.relative(dirPosix === '.' ? '' : dirPosix, topDir);
        if (!rel) rel = '.';
        if (!rel.startsWith('.')) rel = `./${rel}`;
        if (!rel.endsWith('/')) rel = `${rel}/`;
        return `return${JSON.stringify(rel)}+${varName}`;
      });
    }
    return updated === raw ? bytes : new TextEncoder().encode(updated);
  };
}

function copyDirAndRecordFiles(
  srcDir: string,
  dstDir: string,
  relPrefix: string,
  files: StaticExportFileRecord[],
  transformIndexHtml?: (rawHtml: string) => string,
  transformAsset?: (relAppPath: string, bytes: Uint8Array) => Uint8Array,
  relAppPrefix = '',
  shouldSkip?: (relAppPath: string, isDir: boolean) => boolean
): number {
  let totalBytes = 0;
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const relAppPath = relAppPrefix ? `${relAppPrefix}/${entry.name}` : entry.name;
    if (shouldSkip && shouldSkip(relAppPath, entry.isDirectory())) {
      continue;
    }
    if (entry.isDirectory()) {
      totalBytes += copyDirAndRecordFiles(
        srcPath,
        dstPath,
        relPath,
        files,
        undefined,
        transformAsset,
        relAppPath,
        shouldSkip
      );
    } else if (entry.isFile()) {
      let bytes: Uint8Array;
      if (transformIndexHtml && entry.name === 'index.html') {
        const raw = fs.readFileSync(srcPath, 'utf8');
        bytes = new TextEncoder().encode(transformIndexHtml(raw));
      } else {
        bytes = new Uint8Array(fs.readFileSync(srcPath));
        if (transformAsset) {
          bytes = transformAsset(relAppPath, bytes);
        }
      }
      fs.writeFileSync(dstPath, bytes);
      totalBytes += bytes.byteLength;
      files.push({
        path: relPath,
        sha256: sha256Hex(bytes),
        bytes: bytes.byteLength,
      });
    }
  }
  return totalBytes;
}

function buildWebViewStaticIndexHtml(
  templateHtml: string,
  staticConfig: Record<string, unknown>
): string {
  const serializedConfig = JSON.stringify(staticConfig).replace(/</g, '\\u003c');
  const serializedPreviewId = JSON.stringify(String(staticConfig.previewId || 'default'));
  const serializedPresets = JSON.stringify(DEVICE_PRESETS).replace(/</g, '\\u003c');
  const serializedToolbar = JSON.stringify(DEVICE_TOOLBAR_PRESETS).replace(/</g, '\\u003c');
  const minimalRuntime = `(function(){if(window.OpenPeachBrowserRuntime)return;var P=${serializedPresets};var T=${serializedToolbar};window.OpenPeachBrowserRuntime={DEFAULT_DEVICE_PRESET_ID:${JSON.stringify(DEFAULT_DEVICE_PRESET_ID)},DEVICE_PRESETS:P,DEVICE_TOOLBAR_PRESETS:T,resolveDevicePreset:function(id){return P[id]||P[${JSON.stringify(DEFAULT_DEVICE_PRESET_ID)}];},resolveToolbarPreset:function(id){return T.find(function(x){return x.id===id||x.corePresetId===id;})||T[0];}};})();`;
  const injection = `  <script>window.__OPENPEACH_PREVIEW_ID__ = ${serializedPreviewId}; window.__OPENPEACH_STATIC_CONFIG__ = ${serializedConfig}; ${minimalRuntime}</script>`;
  const runtimeTag = '<script src="/openpeach-browser-runtime.js"></script>';
  if (!templateHtml.includes(runtimeTag)) {
    throw new StaticBuildError(
      'Web shell template index.html is missing expected "/openpeach-browser-runtime.js" script tag.'
    );
  }
  let html = templateHtml.replace(runtimeTag, injection);
  html = html.replace(
    /<link\s+rel="manifest"\s+href="[^"]*"\s*\/>/,
    '<link rel="manifest" href="./site.webmanifest" />'
  );
  html = html.replace(": '/compositor-worker.js';", ": 'compositor-worker.js';");
  return html;
}

/**
 * Builds a 100% self-contained static preview directory for a React Native / Expo,
 * SwiftUI, Capacitor, or Flutter project. Uses atomic staging so failed builds NEVER
 * leave partial output directories behind.
 */
export async function buildStaticPreview(
  options: BuildStaticPreviewOptions
): Promise<BuildStaticPreviewResult> {
  const startMs = performance.now();
  const resolvedProjectDir = path.resolve(options.projectDir);

  if (!fs.existsSync(resolvedProjectDir)) {
    throw new StaticBuildError(
      `Project directory does not exist: "${resolvedProjectDir}". Pass a valid React Native, Expo, or SwiftUI project directory.`
    );
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedProjectDir);
  } catch (err) {
    throw new StaticBuildError(
      `Unable to inspect project directory "${resolvedProjectDir}": ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!stat.isDirectory()) {
    throw new StaticBuildError(
      `Path is not a directory: "${resolvedProjectDir}". Pass a project directory containing package.json or SwiftUI sources.`
    );
  }

  const devicePreset = resolveDevicePreset(options.device ?? DEFAULT_DEVICE_PRESET_ID);
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  if (
    (options.sharedAssetsDir && !options.sharedAssetsUrl) ||
    (!options.sharedAssetsDir && options.sharedAssetsUrl)
  ) {
    throw new StaticBuildError(
      'Both sharedAssetsDir and sharedAssetsUrl must be provided together.'
    );
  }
  const sharedAssetsDir = options.sharedAssetsDir ? path.resolve(options.sharedAssetsDir) : undefined;
  const sharedAssetsUrl = options.sharedAssetsUrl ? normalizeBaseUrl(options.sharedAssetsUrl) : undefined;
  const previewId =
    sanitizePreviewId(options.previewId ?? path.basename(resolvedProjectDir)) || 'default';
  const outDir = options.outDir
    ? path.resolve(options.outDir)
    : path.join(resolvedProjectDir, 'dist-openpeach');
  const repoRoot = options.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : resolvePackageRoot(import.meta.dir);
  const webPublicDir = resolveWebPublicDir();

  // 1. Detect project type BEFORE creating any output directory
  const tauriDetected = detectTauriProject(resolvedProjectDir);
  if (tauriDetected) {
    throw new StaticBuildError(
      `\`openpeach build\` static export is not yet supported for Tauri projects ("${resolvedProjectDir}"). ` +
        `Use \`openpeach run "${resolvedProjectDir}"\` for live HMR instead.`
    );
  }

  // 1b. Capacitor / Flutter WebView-host static exports
  const capacitorDetected = detectCapacitorProject(resolvedProjectDir);
  const flutterDetected = capacitorDetected ? null : detectFlutterProject(resolvedProjectDir);

  if (capacitorDetected || flutterDetected) {
    const isCapacitor = Boolean(capacitorDetected);
    const platform: 'capacitor' | 'flutter' = isCapacitor ? 'capacitor' : 'flutter';
    const appName = capacitorDetected ? capacitorDetected.appName : flutterDetected!.appName;
    let sourceWebDir: string;
    if (capacitorDetected) {
      if (!capacitorDetected.hasBuiltWebDir) {
        throw new StaticBuildError(
          `Capacitor webDir "${capacitorDetected.webDirAbs}" does not contain index.html. Run your web build first.`
        );
      }
      sourceWebDir = capacitorDetected.webDirAbs;
    } else {
      try {
        sourceWebDir = await ensureFlutterWebBuild(
          flutterDetected!.appDir,
          flutterDetected!.workspaceRootDir ??
            (flutterDetected!.isWorkspaceRoot ? flutterDetected!.projectDir : undefined)
        );
      } catch (err) {
        throw new StaticBuildError(
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-build-stage-'));
    const files: StaticExportFileRecord[] = [];
    try {
      const targetOs = devicePreset.os === 'android' ? 'android' : 'ios';
      const isFlutterJsOnly =
        !isCapacitor && !fs.existsSync(path.join(sourceWebDir, 'main.dart.wasm'));
      const flutterCanvaskitSrc = path.join(sourceWebDir, 'canvaskit');
      const useSharedFlutterCanvaskit =
        !isCapacitor &&
        Boolean(sharedAssetsDir && sharedAssetsUrl) &&
        fs.existsSync(flutterCanvaskitSrc) &&
        fs.statSync(flutterCanvaskitSrc).isDirectory();
      const shouldSkipFlutterUnused = (relAppPath: string): boolean => {
        if (!isFlutterJsOnly) return false;
        if (relAppPath.endsWith('.js.symbols')) return true;
        if (/^canvaskit\/(?:skwasm|wimp)/i.test(relAppPath)) return true;
        return false;
      };
      let sharedFlutterCanvaskitBaseUrl = '';
      if (useSharedFlutterCanvaskit && sharedAssetsDir && sharedAssetsUrl) {
        const flutterCanvaskitHash = hashDirectoryFiltered(
          flutterCanvaskitSrc,
          'canvaskit',
          (relAppPath) => shouldSkipFlutterUnused(relAppPath)
        );
        const sharedCkRelDir = `flutter-canvaskit/${flutterCanvaskitHash}`;
        const sharedCkDst = path.join(sharedAssetsDir, 'flutter-canvaskit', flutterCanvaskitHash);
        sharedFlutterCanvaskitBaseUrl = `${sharedAssetsUrl}${sharedCkRelDir}/`;
        if (!fs.existsSync(path.join(sharedCkDst, 'canvaskit.wasm'))) {
          const dummyFiles: StaticExportFileRecord[] = [];
          copyDirAndRecordFiles(
            flutterCanvaskitSrc,
            sharedCkDst,
            sharedCkRelDir,
            dummyFiles,
            undefined,
            undefined,
            'canvaskit',
            (relAppPath) => shouldSkipFlutterUnused(relAppPath)
          );
        }
      }
      const flutterAssetRewriter =
        useSharedFlutterCanvaskit && sharedFlutterCanvaskitBaseUrl
          ? (relAppPath: string, bytes: Uint8Array): Uint8Array => {
              if (relAppPath !== 'flutter_bootstrap.js') return bytes;
              const raw = new TextDecoder().decode(bytes);
              const updated = raw.replace(
                /_flutter\.loader\.load\(\s*\{/,
                `_flutter.loader.load({\n  config: { canvasKitBaseUrl: ${JSON.stringify(sharedFlutterCanvaskitBaseUrl)} },`
              );
              return updated === raw ? bytes : new TextEncoder().encode(updated);
            }
          : undefined;
      const totalAppBytes = copyDirAndRecordFiles(
        sourceWebDir,
        path.join(stageDir, 'app'),
        'app',
        files,
        (rawHtml) =>
          isCapacitor
            ? injectCapacitorShimIntoHtml(
                rawHtml,
                {
                  appId: capacitorDetected!.appId,
                  appName,
                  platform: targetOs,
                  safeArea: devicePreset.safeArea,
                  pluginsConfig: capacitorDetected!.plugins,
                },
                true
              )
            : injectFlutterShimIntoHtml(rawHtml, {
                appName,
                platform: targetOs,
                safeArea: devicePreset.safeArea,
              }),
        isCapacitor ? createCapacitorAssetRewriter(sourceWebDir) : flutterAssetRewriter,
        '',
        (relAppPath) => {
          if (useSharedFlutterCanvaskit && (relAppPath === 'canvaskit' || relAppPath.startsWith('canvaskit/'))) {
            return true;
          }
          return shouldSkipFlutterUnused(relAppPath);
        }
      );

      const webviewUrl = 'app/index.html';
      const manifest: StaticExportManifest = {
        version: 1,
        mode: 'static',
        platform,
        framework: platform,
        renderMode: 'webview',
        webviewUrl,
        bundleBytes: totalAppBytes,
        browserRuntimeBytes: 0,
        appName,
        previewId,
        baseUrl,
        device: devicePreset.id,
        builtAt: new Date().toISOString(),
        entryHtml: 'index.html',
        manifestUrl: 'manifest.json',
        compositorWorkerUrl: '',
        browserRuntimeUrl: '',
        assets: {
          engineWasmUrl: '',
          canvaskitJsUrl: sharedFlutterCanvaskitBaseUrl
            ? `${sharedFlutterCanvaskitBaseUrl}canvaskit.js`
            : '',
          canvaskitWasmUrl: sharedFlutterCanvaskitBaseUrl
            ? `${sharedFlutterCanvaskitBaseUrl}canvaskit.wasm`
            : '',
          fonts: [],
        },
        files,
      };

      const staticConfig = {
        mode: 'static',
        platform,
        framework: platform,
        renderMode: 'webview',
        webviewUrl,
        appName,
        previewId,
        baseUrl,
        device: devicePreset.id,
        manifestUrl: 'manifest.json',
      };

      const templatePath = path.join(webPublicDir, 'index.html');
      if (!fs.existsSync(templatePath)) {
        throw new StaticBuildError(`Missing web shell template at "${templatePath}".`);
      }
      const templateHtml = fs.readFileSync(templatePath, 'utf8');
      const finalHtml = buildWebViewStaticIndexHtml(templateHtml, staticConfig);
      const indexBytes = new TextEncoder().encode(finalHtml);
      fs.writeFileSync(path.join(stageDir, 'index.html'), indexBytes);
      files.push({
        path: 'index.html',
        sha256: sha256Hex(indexBytes),
        bytes: indexBytes.byteLength,
      });

      const brandAssetDir = path.join(repoRoot, 'docs');
      const brandAssetNames = fs.existsSync(brandAssetDir)
        ? fs
            .readdirSync(brandAssetDir)
            .filter((name) => STATIC_BRAND_ASSET_NAME.test(name))
            .sort()
        : [];
      for (const name of brandAssetNames) {
        const bytes = new Uint8Array(fs.readFileSync(path.join(brandAssetDir, name)));
        fs.writeFileSync(path.join(stageDir, name), bytes);
        files.push({ path: name, sha256: sha256Hex(bytes), bytes: bytes.byteLength });
      }

      const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
      fs.writeFileSync(path.join(stageDir, 'manifest.json'), manifestJson, 'utf8');

      fs.rmSync(outDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(outDir), { recursive: true });
      try {
        fs.renameSync(stageDir, outDir);
      } catch {
        copyDirRecursive(stageDir, outDir);
      }

      const durationMs = Math.round(performance.now() - startMs);
      return {
        outDir,
        platform,
        manifest,
        durationMs,
      };
    } finally {
      if (fs.existsSync(stageDir)) {
        fs.rmSync(stageDir, { recursive: true, force: true });
      }
    }
  }

  const platformOs = devicePreset.os === 'android' ? 'android' : 'ios';
  let rnProject: ResolvedReactNativeProject | null = null;
  let rnErr: unknown = null;
  try {
    rnProject = resolveReactNativeProject(resolvedProjectDir, {
      includeDataUris: true,
      platform: platformOs,
    });
  } catch (err) {
    if (!(err instanceof ProjectResolutionError)) {
      throw new StaticBuildError(
        `Failed to resolve React Native / Expo project at "${resolvedProjectDir}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
    rnErr = err;
  }

  let swiftAppName: string | null = null;
  let swiftErr: unknown = null;
  if (!rnProject) {
    try {
      const scan = scanSwiftUIProject(resolvedProjectDir);
      swiftAppName = scan.appStructName || scan.rootViewName || path.basename(resolvedProjectDir);
    } catch (err) {
      if (!(err instanceof SwiftProjectNotFoundError)) {
        throw new StaticBuildError(
          `Failed to scan SwiftUI project at "${resolvedProjectDir}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
      swiftErr = err;
    }
  }

  if (!rnProject && !swiftAppName) {
    const androidDetected = detectAndroidProject(resolvedProjectDir);
    if (androidDetected) {
      throw new StaticBuildError(
        `\`openpeach build\` static export is not yet supported for Android / Kotlin Compose projects ("${resolvedProjectDir}"). ` +
          `Use \`openpeach run "${resolvedProjectDir}"\` for live HMR instead.`
      );
    }
    const rnDetail = rnErr instanceof Error ? rnErr.message : String(rnErr ?? 'not detected');
    const swiftDetail = swiftErr instanceof Error ? swiftErr.message : String(swiftErr ?? 'not detected');
    throw new StaticBuildError(
      `"${resolvedProjectDir}" is neither a recognized React Native / Expo project nor a SwiftUI project.\n` +
        `  - React Native / Expo check: ${rnDetail}\n` +
        `  - SwiftUI check: ${swiftDetail}`
    );
  }

  // 2. Stage all assets atomically in a temporary directory
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-build-stage-'));
  const files: StaticExportFileRecord[] = [];

  try {
    let platform: 'rn' | 'swiftui';
    let framework: StaticExportFramework;
    let appName: string;
    let appBundleRelPath: string | undefined;
    let wasmRelPath: string | undefined;
    let wasmSha256: string | undefined;
    let swiftResourceRelPaths: Record<string, string> | undefined;
    let primaryAppBytesLen = 0;

    if (rnProject) {
      platform = 'rn';
      framework = detectRnFramework(rnProject.projectDir);
      appName = rnProject.name;
      const appBytes = await bundleRnAppForBrowser(rnProject, repoRoot);
      primaryAppBytesLen = appBytes.byteLength;
      appBundleRelPath = writeHashedFile(stageDir, 'assets', 'app', '.js', appBytes, files);
    } else {
      platform = 'swiftui';
      framework = 'swiftui';
      appName = swiftAppName!;
      let swiftBuild;
      try {
        swiftBuild = await buildSwiftWasmProjectAsync(resolvedProjectDir, {
          workspaceRoot: repoRoot,
        });
      } catch (err) {
        if (err instanceof SwiftWasmBuildError) {
          throw new StaticBuildError(
            `SwiftWasm compilation failed for "${resolvedProjectDir}": ${err.message}${err.stderr ? `\n${err.stderr}` : ''}`,
            err.exitCode || 1
          );
        }
        throw new StaticBuildError(
          `SwiftWasm compilation failed for "${resolvedProjectDir}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (swiftBuild.cModules?.hostProgram) {
        const hosted = swiftBuild.cModules.libraries.filter(({ route }) => route === 'host').map(({ name }) => name);
        throw new StaticBuildError(
          `"${resolvedProjectDir}" can't be exported: a static export has no server to run its native library (${hosted.join(', ')}), ` +
            `which isn't available for WebAssembly. Use \`openpeach run "${resolvedProjectDir}"\` instead, ` +
            `or build with ${C_LIBRARY_MODE_ENV}=wasm to see why the library doesn't compile for WebAssembly.`
        );
      }
      const wasmBytes = new Uint8Array(fs.readFileSync(swiftBuild.wasmPath));
      primaryAppBytesLen = wasmBytes.byteLength;
      wasmRelPath = writeHashedFile(stageDir, 'assets', 'app', '.wasm', wasmBytes, files);
      wasmSha256 = files[files.length - 1]?.sha256;

      // Emit Bundle.main resources (JSON, plist, text, binary) so WASI preopened FS resolves them in browser
      const resMap: Record<string, string> = {};
      const bundleFiles = (swiftBuild as { bundleFiles?: Record<string, Uint8Array | string> }).bundleFiles ?? {};
      for (const [virtualName, raw] of Object.entries(bundleFiles)) {
        const bytes = typeof raw === 'string' ? new TextEncoder().encode(raw) : new Uint8Array(raw);
        const safeBase = path.basename(virtualName).replace(/[^a-zA-Z0-9._-]/g, '_');
        const ext = path.extname(safeBase) || '.bin';
        const stem = path.basename(safeBase, ext) || 'res';
        resMap[virtualName] = writeHashedFile(stageDir, 'resources', stem, ext, bytes, files);
      }
      for (const [virtualName, srcPath] of Object.entries(swiftBuild.resourceFiles ?? {})) {
        if (virtualName in resMap) continue;
        if (!srcPath || !fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) continue;
        const bytes = new Uint8Array(fs.readFileSync(srcPath));
        const safeBase = path.basename(virtualName).replace(/[^a-zA-Z0-9._-]/g, '_');
        const ext = path.extname(safeBase) || '.bin';
        const stem = path.basename(safeBase, ext) || 'res';
        resMap[virtualName] = writeHashedFile(stageDir, 'resources', stem, ext, bytes, files);
      }
      if (Object.keys(resMap).length > 0) {
        swiftResourceRelPaths = resMap;
      }
    }

    // 3. Emit content-hashed framework-specific browser runtime, compositor worker, engine Wasm, CanvasKit, and fonts
    const emitRuntimeAsset = (
      relDir: string,
      baseName: string,
      ext: string,
      bytes: Uint8Array
    ): string =>
      sharedAssetsDir && sharedAssetsUrl
        ? writeSharedHashedFile(sharedAssetsDir, sharedAssetsUrl, relDir, baseName, ext, bytes)
        : writeHashedFile(stageDir, relDir, baseName, ext, bytes, files);

    const browserRuntimeBytes = await loadOrBuildBrowserRuntimeBytes(
      repoRoot,
      webPublicDir,
      platform
    );
    const browserRuntimeRelPath = emitRuntimeAsset(
      'assets',
      'browser-runtime',
      '.js',
      browserRuntimeBytes
    );
    const totalBundleBytes = browserRuntimeBytes.byteLength + primaryAppBytesLen;

    const workerSrcPath = path.join(webPublicDir, 'compositor-worker.js');
    if (!fs.existsSync(workerSrcPath)) {
      throw new StaticBuildError(`Missing compositor worker at "${workerSrcPath}".`);
    }
    const workerBytes = new Uint8Array(fs.readFileSync(workerSrcPath));
    const compositorWorkerRelPath = emitRuntimeAsset(
      '',
      'compositor-worker',
      '.js',
      workerBytes
    );

    const engineWasmSrc = resolveEngineWasmPath();
    if (!engineWasmSrc || !fs.existsSync(engineWasmSrc)) {
      throw new StaticBuildError('Missing openpeach_engine.wasm required for static export.');
    }
    const engineWasmBytes = new Uint8Array(fs.readFileSync(engineWasmSrc));
    const engineWasmRelPath = emitRuntimeAsset(
      'assets',
      'openpeach_engine',
      '.wasm',
      engineWasmBytes
    );

    const ckPaths = resolveCanvasKitPaths();
    if (
      !ckPaths.jsPath ||
      !fs.existsSync(ckPaths.jsPath) ||
      !ckPaths.wasmPath ||
      !fs.existsSync(ckPaths.wasmPath)
    ) {
      throw new StaticBuildError(
        'Missing CanvasKit assets (canvaskit.js / canvaskit.wasm) required for static export.'
      );
    }
    const ckJsBytes = new Uint8Array(fs.readFileSync(ckPaths.jsPath));
    const ckWasmBytes = new Uint8Array(fs.readFileSync(ckPaths.wasmPath));
    const ckJsRelPath = emitRuntimeAsset('canvaskit', 'canvaskit', '.js', ckJsBytes);
    const ckWasmRelPath = emitRuntimeAsset('canvaskit', 'canvaskit', '.wasm', ckWasmBytes);

    // Copy bundled fonts
    const fontRelPaths: string[] = [];
    const fontsSrcDir = resolveBundledFontsDir();
    if (fontsSrcDir && fs.existsSync(fontsSrcDir)) {
      const targetFontsDir =
        sharedAssetsDir && sharedAssetsUrl
          ? path.join(sharedAssetsDir, 'fonts')
          : path.join(stageDir, 'fonts');
      fs.mkdirSync(targetFontsDir, { recursive: true });
      for (const entry of fs.readdirSync(fontsSrcDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!/\.(ttf|otf|woff2?)$/i.test(entry.name)) continue;
        const srcFont = path.join(fontsSrcDir, entry.name);
        const dstFont = path.join(targetFontsDir, entry.name);
        if (sharedAssetsDir && sharedAssetsUrl) {
          if (!fs.existsSync(dstFont)) {
            fs.copyFileSync(srcFont, dstFont);
          }
          fontRelPaths.push(`${sharedAssetsUrl}fonts/${entry.name}`);
        } else {
          const bytes = new Uint8Array(fs.readFileSync(srcFont));
          fs.writeFileSync(dstFont, bytes);
          const relPath = `fonts/${entry.name}`;
          fontRelPaths.push(relPath);
          files.push({
            path: relPath,
            sha256: sha256Hex(bytes),
            bytes: bytes.byteLength,
          });
        }
      }
    }

    // 4. Build manifest.json & configured index.html
    const manifest: StaticExportManifest = {
      version: 1,
      mode: 'static',
      platform,
      framework,
      bundleBytes: totalBundleBytes,
      browserRuntimeBytes: browserRuntimeBytes.byteLength,
      appName,
      previewId,
      baseUrl,
      device: devicePreset.id,
      builtAt: new Date().toISOString(),
      entryHtml: 'index.html',
      manifestUrl: 'manifest.json',
      ...(appBundleRelPath ? { appBundle: appBundleRelPath } : {}),
      ...(wasmRelPath ? { wasmUrl: wasmRelPath } : {}),
      ...(swiftResourceRelPaths ? { resourceFiles: swiftResourceRelPaths } : {}),
      compositorWorkerUrl: compositorWorkerRelPath,
      browserRuntimeUrl: browserRuntimeRelPath,
      assets: {
        engineWasmUrl: engineWasmRelPath,
        canvaskitJsUrl: ckJsRelPath,
        canvaskitWasmUrl: ckWasmRelPath,
        fonts: fontRelPaths,
      },
      files,
    };

    const staticConfig = {
      mode: 'static',
      platform,
      appName,
      previewId,
      baseUrl,
      device: devicePreset.id,
      manifestUrl: 'manifest.json',
      ...(appBundleRelPath ? { appBundle: appBundleRelPath } : {}),
      ...(wasmRelPath ? { wasmUrl: wasmRelPath } : {}),
      ...(wasmSha256 ? { wasmSha256 } : {}),
      ...(swiftResourceRelPaths ? { resourceFiles: swiftResourceRelPaths } : {}),
      compositorWorkerUrl: compositorWorkerRelPath,
      browserRuntimeUrl: browserRuntimeRelPath,
      assets: manifest.assets,
    };

    const templatePath = path.join(webPublicDir, 'index.html');
    if (!fs.existsSync(templatePath)) {
      throw new StaticBuildError(`Missing web shell template at "${templatePath}".`);
    }
    const templateHtml = fs.readFileSync(templatePath, 'utf8');
    const finalHtml = buildStaticIndexHtml(
      templateHtml,
      staticConfig,
      baseUrl,
      browserRuntimeRelPath
    );

    const indexBytes = new TextEncoder().encode(finalHtml);
    fs.writeFileSync(path.join(stageDir, 'index.html'), indexBytes);
    files.push({
      path: 'index.html',
      sha256: sha256Hex(indexBytes),
      bytes: indexBytes.byteLength,
    });

    // Favicons and the web app manifest, linked relatively from index.html's <head>; docs/ is their
    // single source (the same files the GitHub Pages site and `openpeach serve` use).
    const brandAssetDir = path.join(repoRoot, 'docs');
    const brandAssetNames = fs.existsSync(brandAssetDir)
      ? fs
          .readdirSync(brandAssetDir)
          .filter((name) => STATIC_BRAND_ASSET_NAME.test(name))
          .sort()
      : [];
    for (const name of brandAssetNames) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(brandAssetDir, name)));
      fs.writeFileSync(path.join(stageDir, name), bytes);
      files.push({ path: name, sha256: sha256Hex(bytes), bytes: bytes.byteLength });
    }


    const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
    fs.writeFileSync(path.join(stageDir, 'manifest.json'), manifestJson, 'utf8');

    // 5. Commit staged directory to `outDir` atomically
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(outDir), { recursive: true });
    try {
      fs.renameSync(stageDir, outDir);
    } catch {
      // Cross-device fallback (e.g. /tmp on a different volume)
      copyDirRecursive(stageDir, outDir);
    }

    const durationMs = Math.round(performance.now() - startMs);
    return {
      outDir,
      platform,
      manifest,
      durationMs,
    };
  } finally {
    if (fs.existsSync(stageDir)) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }
}

function computeDirBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const abs = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += computeDirBytes(abs);
    } else if (entry.isFile()) {
      total += fs.statSync(abs).size;
    }
  }
  return total;
}

function collectActivePreviewDirs(previewDirs: string[]): string[] {
  const result = new Set<string>();
  for (const rawDir of previewDirs) {
    const resolved = path.resolve(rawDir);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) continue;
    if (fs.existsSync(path.join(resolved, 'manifest.json'))) {
      result.add(resolved);
      continue;
    }
    for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const child = path.join(resolved, entry.name);
      if (fs.existsSync(path.join(child, 'manifest.json'))) {
        result.add(child);
      }
    }
  }
  return Array.from(result);
}

/**
 * Reference-based garbage collection for shared immutable runtime assets.
 * Scans active preview manifests (and Flutter `app/flutter_bootstrap.js` files)
 * and removes any content-hashed `flutter-canvaskit/<8hex>/` directories or
 * content-hashed shared runtime files (`*.<8hex>.{js,wasm,mjs}`) that are no
 * longer referenced by any active preview.
 */
export function pruneUnusedSharedAssets(
  options: PruneSharedAssetsOptions
): PruneSharedAssetsResult {
  const sharedAssetsDir = path.resolve(options.sharedAssetsDir);
  const dryRun = Boolean(options.dryRun);
  const referencedFlutterHashes = new Set<string>();
  const referencedSharedRelPaths = new Set<string>();

  const collectRefsFromText = (text: string): void => {
    for (const m of text.matchAll(/flutter-canvaskit\/([0-9a-f]{8})\//g)) {
      if (m[1]) referencedFlutterHashes.add(m[1]);
    }
    for (const m of text.matchAll(
      /(?:assets|canvaskit)\/[A-Za-z0-9._-]+\.[0-9a-f]{8}\.(?:js|wasm|mjs)/g
    )) {
      referencedSharedRelPaths.add(m[0]);
    }
    for (const m of text.matchAll(/compositor-worker\.[0-9a-f]{8}\.js/g)) {
      referencedSharedRelPaths.add(m[0]);
    }
  };

  for (const previewDir of collectActivePreviewDirs(options.previewDirs)) {
    const manifestPath = path.join(previewDir, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      collectRefsFromText(fs.readFileSync(manifestPath, 'utf8'));
    }
    const flutterBootstrapPath = path.join(previewDir, 'app', 'flutter_bootstrap.js');
    if (fs.existsSync(flutterBootstrapPath)) {
      collectRefsFromText(fs.readFileSync(flutterBootstrapPath, 'utf8'));
    }
  }

  const removedFlutterCanvasKitHashes: string[] = [];
  const removedFiles: string[] = [];
  let reclaimedBytes = 0;

  if (!fs.existsSync(sharedAssetsDir) || !fs.statSync(sharedAssetsDir).isDirectory()) {
    return {
      referencedFlutterCanvasKitHashes: Array.from(referencedFlutterHashes).sort(),
      removedFlutterCanvasKitHashes,
      removedFiles,
      reclaimedBytes,
    };
  }

  // 1. Prune unreferenced content-hashed flutter-canvaskit/<8hex>/ directories
  const flutterCkRoot = path.join(sharedAssetsDir, 'flutter-canvaskit');
  if (fs.existsSync(flutterCkRoot) && fs.statSync(flutterCkRoot).isDirectory()) {
    for (const entry of fs.readdirSync(flutterCkRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[0-9a-f]{8}$/.test(entry.name)) continue;
      if (referencedFlutterHashes.has(entry.name)) continue;
      const hashDir = path.join(flutterCkRoot, entry.name);
      reclaimedBytes += computeDirBytes(hashDir);
      removedFlutterCanvasKitHashes.push(entry.name);
      if (!dryRun) {
        fs.rmSync(hashDir, { recursive: true, force: true });
      }
    }
  }

  // 2. Prune unreferenced content-hashed shared runtime files (assets/*, canvaskit/*, compositor-worker.*.js)
  const checkHashedDir = (subdir: '' | 'assets' | 'canvaskit'): void => {
    const targetDir = subdir ? path.join(sharedAssetsDir, subdir) : sharedAssetsDir;
    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) return;
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const isHashed = subdir
        ? /\.[0-9a-f]{8}\.(?:js|wasm|mjs)$/.test(entry.name)
        : /^compositor-worker\.[0-9a-f]{8}\.js$/.test(entry.name);
      if (!isHashed) continue;
      const relPosix = subdir ? `${subdir}/${entry.name}` : entry.name;
      if (referencedSharedRelPaths.has(relPosix)) continue;
      const absPath = path.join(targetDir, entry.name);
      reclaimedBytes += fs.statSync(absPath).size;
      removedFiles.push(relPosix);
      if (!dryRun) {
        fs.rmSync(absPath, { force: true });
      }
    }
  };
  checkHashedDir('');
  checkHashedDir('assets');
  checkHashedDir('canvaskit');

  return {
    referencedFlutterCanvasKitHashes: Array.from(referencedFlutterHashes).sort(),
    removedFlutterCanvasKitHashes: removedFlutterCanvasKitHashes.sort(),
    removedFiles: removedFiles.sort(),
    reclaimedBytes,
  };
}

export async function runBuildCommand(cliArgs: string[]): Promise<void> {
  try {
    const parsed = parseBuildArgs(cliArgs);
    const result = await buildStaticPreview({
      projectDir: parsed.projectDir,
      outDir: parsed.outDir,
      baseUrl: parsed.baseUrl,
      previewId: parsed.previewId,
      device: parsed.devicePreset,
      ...(parsed.sharedAssetsDir ? { sharedAssetsDir: parsed.sharedAssetsDir } : {}),
      ...(parsed.sharedAssetsUrl ? { sharedAssetsUrl: parsed.sharedAssetsUrl } : {}),
    });
    let pruneSummary = '';
    if (parsed.pruneSharedRoot && parsed.sharedAssetsDir) {
      const pruned = pruneUnusedSharedAssets({
        sharedAssetsDir: parsed.sharedAssetsDir,
        previewDirs: [parsed.pruneSharedRoot, parsed.outDir],
        sharedAssetsUrl: parsed.sharedAssetsUrl,
      });
      pruneSummary =
        `\n  Pruned:     ${pruned.removedFlutterCanvasKitHashes.length} Flutter CanvasKit hash(es), ` +
        `${pruned.removedFiles.length} shared file(s) (${pruned.reclaimedBytes} bytes reclaimed)`;
    }
    console.log(
      `Built static OpenPeach preview (${result.platform}) in ${result.durationMs}ms:\n` +
        `  Output:     ${result.outDir}\n` +
        `  App:        ${result.manifest.appName}\n` +
        `  Preview ID: ${result.manifest.previewId}\n` +
        `  Base URL:   ${result.manifest.baseUrl}\n` +
        `  Device:     ${result.manifest.device}\n` +
        `  Files:      ${result.manifest.files.length} (+ manifest.json)${pruneSummary}`
    );
  } catch (err) {
    if (err instanceof StaticBuildError) {
      console.error(`Error: ${err.message}`);
      process.exit(err.exitCode);
    }
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
