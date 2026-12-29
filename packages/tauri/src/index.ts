import fs from 'node:fs';
import path from 'node:path';
import type { LiveProjectAdapter } from '../../cli/src/project-adapter.ts';
import { locateTauriProject, parseTauriConfig } from './project-scanner.ts';
import { TauriProjectAdapter, type TauriProjectAdapterOptions } from './tauri-adapter.ts';

export interface TauriProjectDetection {
  kind: 'tauri';
  projectDir: string;
  appName: string;
  configPath: string;
  reason: string;
}

function readTauriAppName(configPath: string, fallback: string): string {
  try {
    return parseTauriConfig(configPath, fallback).productName;
  } catch {
    return fallback;
  }
}

/**
 * Scanner-backed Tauri v1/v2 project detector.
 * Prefers full Tauri projects (`tauri.conf.json` + `src-tauri/Cargo.toml`) via `locateTauriProject`,
 * and also recognizes `src-tauri/tauri.conf.json` so early/minimal Tauri directories are detected accurately.
 */
export function detectTauriProject(projectDir: string): TauriProjectDetection | null {
  const resolvedDir = path.resolve(projectDir);
  if (!fs.existsSync(resolvedDir)) return null;

  const located = locateTauriProject(resolvedDir);
  if (located) {
    return {
      kind: 'tauri',
      projectDir: located.projectDir,
      appName: readTauriAppName(located.configPath, path.basename(resolvedDir)),
      configPath: located.configPath,
      reason: located.reason,
    };
  }

  const srcTauriConf = path.join(resolvedDir, 'src-tauri', 'tauri.conf.json');
  if (fs.existsSync(srcTauriConf)) {
    return {
      kind: 'tauri',
      projectDir: resolvedDir,
      appName: readTauriAppName(srcTauriConf, path.basename(resolvedDir)),
      configPath: srcTauriConf,
      reason: 'Found src-tauri/tauri.conf.json',
    };
  }

  return null;
}

/**
 * Creates a live `TauriProjectAdapter` implementing `LiveProjectAdapter`.
 */
export function createTauriProjectAdapter(
  projectDir: string,
  options?: TauriProjectAdapterOptions
): LiveProjectAdapter {
  return new TauriProjectAdapter(projectDir, options);
}

export { TauriProjectAdapter, type TauriProjectAdapterOptions } from './tauri-adapter.ts';
export {
  buildTauriIpcShimScript,
  buildTauriIpcShimTag,
  type TauriIpcShimOptions,
} from './ipc-shim.ts';
export {
  assertLoopbackUrl,
  injectHeadScript,
  isLoopbackHost,
  killProcessGroup,
  resolveConfinedProjectAssetPath,
  serveTauriAssetRequest,
  spawnProcessGroup,
  TauriDevSupervisor,
  TauriSecurityError,
  validateLoopbackHostHeader,
  validateTauriIpcRequest,
  type ConfinedAssetPathResult,
  type SpawnProcessGroupOptions,
  type TauriDevSupervisorOptions,
  type ValidateTauriIpcRequestOptions,
  type ValidateTauriIpcRequestResult,
} from './dev-supervisor.ts';
export {
  resolveCargoBinary,
  TauriRustProxy,
  type ResolveCargoBinaryOptions,
  type TauriInvokeError,
  type TauriInvokeResult,
  type TauriInvokeSuccess,
  type TauriRustProxyOptions,
  type TauriRustProxyStartResult,
} from './rust-proxy.ts';
export {
  locateTauriProject,
  parseCargoToml,
  parseTauriConfig,
  scanRustCommands,
  scanTauriProject,
  TauriProjectScanError,
  type TauriBuildConfig,
  type TauriCargoBinTarget,
  type TauriCargoDependency,
  type TauriCargoInfo,
  type TauriCommandParam,
  type TauriCommandParamKind,
  type TauriCommandVisibility,
  type TauriConfig,
  type TauriCrateStructure,
  type TauriCrateStructureKind,
  type TauriHandlerRegistration,
  type TauriMobileTargets,
  type TauriProjectLocation,
  type TauriProjectScanResult,
  type TauriRustCommand,
  type TauriSchemaVersion,
  type TauriWindowConfig,
} from './project-scanner.ts';
