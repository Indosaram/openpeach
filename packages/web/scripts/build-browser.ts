#!/usr/bin/env bun
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dir, '../../..');
const entry = path.join(repoRoot, 'packages/web/src/browser-runtime.ts');
const outDir = path.join(repoRoot, 'packages/web/public');
const ffiShim = path.join(repoRoot, 'packages/web/src/browser-ffi-shim.ts');
const fsShim = path.join(repoRoot, 'packages/web/src/browser-fs-shim.ts');
const rnIndexPath = path.join(repoRoot, 'packages/react-native/src/index.ts');

const result = await Bun.build({
  entrypoints: [entry],
  outdir: outDir,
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
        const isSamePath = (a: string, b: string): boolean => {
          const ra = path.resolve(a);
          const rb = path.resolve(b);
          return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
        };
        build.onResolve(
          { filter: /^\.\/(rn-runner|bundler|native-module-compiler|project-resolver|turbomodule-resolver)\.ts$/ },
          (args) => {
            if (args.importer && isSamePath(args.importer, rnIndexPath)) {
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

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

console.log(
  `Built browser runtime bundle (${result.outputs.map((o) => `${path.basename(o.path)} ${(o.size / 1024).toFixed(1)}KB`).join(', ')})`
);
