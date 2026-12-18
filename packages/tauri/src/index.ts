import fs from 'node:fs';
import path from 'node:path';
import type {
  LiveProjectAdapter,
  LiveProjectAdapterStartOptions,
} from '../../cli/src/project-adapter.ts';
import type { DevicePreset } from '../../core/src/device-presets.ts';
import type {
  HmrErrorMessage,
  InputEvent,
  SceneDiffPacket,
  ServerStreamMessage,
} from '../../streaming/src/protocol.ts';

export interface TauriProjectDetection {
  kind: 'tauri';
  projectDir: string;
  appName: string;
  configPath: string;
  reason: string;
}

function readTauriAppName(configPath: string, fallback: string): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      productName?: unknown;
      package?: { productName?: unknown };
    };
    if (typeof parsed.productName === 'string' && parsed.productName.trim()) {
      return parsed.productName.trim();
    }
    if (typeof parsed.package?.productName === 'string' && parsed.package.productName.trim()) {
      return parsed.package.productName.trim();
    }
  } catch {
    // Fall back to directory basename if config is malformed during detection
  }
  return fallback;
}

/**
 * Wave 0 lightweight Tauri v1/v2 detector.
 * Replaced in Wave 2 (Task 8) by the full scanner-backed implementation.
 */
export function detectTauriProject(projectDir: string): TauriProjectDetection | null {
  const resolvedDir = path.resolve(projectDir);
  if (!fs.existsSync(resolvedDir)) return null;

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

  const rootTauriConf = path.join(resolvedDir, 'tauri.conf.json');
  const srcTauriCargo = path.join(resolvedDir, 'src-tauri', 'Cargo.toml');
  if (fs.existsSync(rootTauriConf) && fs.existsSync(srcTauriCargo)) {
    return {
      kind: 'tauri',
      projectDir: resolvedDir,
      appName: readTauriAppName(rootTauriConf, path.basename(resolvedDir)),
      configPath: rootTauriConf,
      reason: 'Found tauri.conf.json with src-tauri/Cargo.toml',
    };
  }

  return null;
}

/**
 * Wave 0 stub Tauri LiveProjectAdapter.
 * Replaced in Wave 2 (Task 8) by TauriProjectAdapter.
 */
export function createTauriProjectAdapter(projectDir: string): LiveProjectAdapter {
  const resolvedDir = path.resolve(projectDir);
  const detected = detectTauriProject(resolvedDir);
  const listeners = new Set<(msg: ServerStreamMessage) => void>();
  let activeDevice: DevicePreset | null = null;
  let lastError: HmrErrorMessage | null = null;

  return {
    kind: 'tauri',
    async start(opts: LiveProjectAdapterStartOptions): Promise<void> {
      activeDevice = opts.device;
      lastError = null;
    },
    async handleHttp(
      _req: Request,
      _pathname: string,
      _searchParams: URLSearchParams
    ): Promise<Response | null> {
      return null;
    },
    async handleInput(_event: InputEvent): Promise<SceneDiffPacket | null> {
      return null;
    },
    async onDeviceChange(device: DevicePreset): Promise<SceneDiffPacket | null> {
      activeDevice = device;
      return null;
    },
    onMessage(cb: (msg: ServerStreamMessage) => void): () => void {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    getRunConfig(): Record<string, unknown> {
      return {
        appName: detected?.appName ?? path.basename(resolvedDir),
        commands: [],
        device: activeDevice?.id ?? 'macos-desktop',
        stub: true,
      };
    },
    getInitialKeyframePacket(): SceneDiffPacket | null {
      return null;
    },
    getLastHmrError(): HmrErrorMessage | null {
      return lastError;
    },
    async stop(): Promise<void> {
      listeners.clear();
    },
  };
}
