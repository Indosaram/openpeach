#!/usr/bin/env bun
/**
 * Builds the single-package OpenPeach CLI (`dist/cli.js` + linked sourcemap)
 * and refreshes the browser runtime bundle (`packages/web/public/openpeach-browser-runtime.js`).
 */

import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dir, '..');
const cliEntry = path.join(repoRoot, 'packages/cli/src/cli.ts');
const distDir = path.join(repoRoot, 'dist');
const browserEntry = path.join(repoRoot, 'packages/web/src/browser-runtime.ts');
const webPublicDir = path.join(repoRoot, 'packages/web/public');
const ffiShim = path.join(repoRoot, 'packages/web/src/browser-ffi-shim.ts');
const fsShim = path.join(repoRoot, 'packages/web/src/browser-fs-shim.ts');
const rnIndexPath = path.join(repoRoot, 'packages/react-native/src/index.ts');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

const cliBuild = await Bun.build({
  entrypoints: [cliEntry],
  target: 'bun',
  outdir: distDir,
  minify: false,
  sourcemap: 'linked',
  external: ['canvaskit-wasm', 'react', 'react-reconciler'],
});

if (!cliBuild.success) {
  console.error('Failed to build OpenPeach CLI:');
  for (const log of cliBuild.logs) {
    console.error(log);
  }
  process.exit(1);
}

const cliOutPath = path.join(distDir, 'cli.js');
if (!fs.existsSync(cliOutPath)) {
  console.error(`Expected CLI bundle at ${cliOutPath} but it was not emitted.`);
  process.exit(1);
}

const rawCli = fs.readFileSync(cliOutPath, 'utf8');
if (!rawCli.startsWith('#!/usr/bin/env bun')) {
  fs.writeFileSync(cliOutPath, `#!/usr/bin/env bun\n${rawCli}`, 'utf8');
}
fs.chmodSync(cliOutPath, 0o755);

const browserBuild = await Bun.build({
  entrypoints: [browserEntry],
  outdir: webPublicDir,
  naming: 'openpeach-browser-runtime.js',
  target: 'browser',
  format: 'iife',
  minify: true,
  define: {
    'import.meta.url': '""',
    'import.meta.dir': '"."',
  },
  plugins: [
    {
      name: 'browser-ffi-alias',
      setup(build) {
        build.onResolve({ filter: /^\.\/ffi(\.ts)?$/ }, () => ({
          path: ffiShim,
        }));
        build.onResolve({ filter: /^node:fs$/ }, () => ({
          path: fsShim,
        }));
        build.onResolve(
          { filter: /^\.\/(rn-runner|bundler|native-module-compiler|stickersmash-runner|project-resolver|bridges\/registry)\.ts$/ },
          (args) => {
            if (args.importer === rnIndexPath) {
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
    },
  ],
});

if (!browserBuild.success) {
  console.error('Failed to build OpenPeach browser runtime:');
  for (const log of browserBuild.logs) {
    console.error(log);
  }
  process.exit(1);
}

const cliSizeKb = (fs.statSync(cliOutPath).size / 1024).toFixed(1);
const browserOutPath = path.join(webPublicDir, 'openpeach-browser-runtime.js');
const browserSizeKb = (fs.statSync(browserOutPath).size / 1024).toFixed(1);

console.log(
  `Built OpenPeach distribution: dist/cli.js (${cliSizeKb}KB), packages/web/public/openpeach-browser-runtime.js (${browserSizeKb}KB)`
);
