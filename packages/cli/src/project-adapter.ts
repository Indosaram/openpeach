import {
  resolveDevicePreset,
  type DevicePreset,
  type DevicePresetId,
} from '../../core/src/device-presets.ts';
import type {
  HmrErrorMessage,
  InputEvent,
  SceneDiffPacket,
  ServerStreamMessage,
} from '../../streaming/src/protocol.ts';
// Static literal imports ensure tsc --noEmit and Bun.build bundle both adapters into dist/cli.js.
import {
  detectAndroidProject,
  createAndroidProjectAdapter,
  type AndroidProjectDetection,
} from '../../android/src/index.ts';
import {
  detectTauriProject,
  createTauriProjectAdapter,
  type TauriProjectDetection,
} from '../../tauri/src/index.ts';

export type LiveProjectAdapterKind = 'android' | 'tauri';

export type SupportedProjectKind = 'tauri' | 'rn' | 'swiftui' | 'android';

export interface LiveProjectAdapterStartOptions {
  projectDir: string;
  device: DevicePreset;
  hmr: boolean;
  openpeachPort: number;
}

export interface LiveProjectAdapter {
  kind: LiveProjectAdapterKind;
  start(opts: LiveProjectAdapterStartOptions): Promise<void>;
  handleHttp(req: Request, pathname: string, searchParams: URLSearchParams): Promise<Response | null>;
  handleInput?(event: InputEvent): Promise<SceneDiffPacket | null>;
  onDeviceChange?(device: DevicePreset): Promise<SceneDiffPacket | null>;
  onMessage(cb: (msg: ServerStreamMessage) => void): () => void;
  getRunConfig(): Record<string, unknown>;
  getInitialKeyframePacket?(): SceneDiffPacket | null;
  getLastHmrError?(): HmrErrorMessage | null;
  stop(): Promise<void>;
}

export type AdapterDetectionResult = AndroidProjectDetection | TauriProjectDetection;

export interface AdapterRegistration {
  kind: LiveProjectAdapterKind;
  defaultDeviceId: DevicePresetId;
  detect: (projectDir: string) => AdapterDetectionResult | null;
  create: (projectDir: string) => LiveProjectAdapter;
}

export const ADAPTER_REGISTRY: Record<LiveProjectAdapterKind, AdapterRegistration> = {
  tauri: {
    kind: 'tauri',
    defaultDeviceId: 'macos-desktop',
    detect: detectTauriProject,
    create: createTauriProjectAdapter,
  },
  android: {
    kind: 'android',
    defaultDeviceId: 'pixel-9',
    detect: detectAndroidProject,
    create: createAndroidProjectAdapter,
  },
};

export function createProjectAdapter(
  kind: LiveProjectAdapterKind,
  projectDir: string
): LiveProjectAdapter {
  return ADAPTER_REGISTRY[kind].create(projectDir);
}

/**
 * Resolves the effective device preset for `openpeach run <dir>`:
 * - When `--device` was explicitly provided, honors the requested preset verbatim.
 * - When `--device` was omitted, picks framework-appropriate defaults:
 *   - `tauri` -> `macos-desktop`
 *   - `android` -> `pixel-9`
 *   - `rn` / `swiftui` -> `iphone-17-pro` (preserves existing default)
 */
export function resolveDefaultDeviceForProject(
  kind: SupportedProjectKind,
  requestedDevice: DevicePreset,
  deviceExplicit: boolean
): DevicePreset {
  if (deviceExplicit) {
    return requestedDevice;
  }
  if (kind === 'tauri') {
    return resolveDevicePreset(ADAPTER_REGISTRY.tauri.defaultDeviceId);
  }
  if (kind === 'android') {
    return resolveDevicePreset(ADAPTER_REGISTRY.android.defaultDeviceId);
  }
  return requestedDevice;
}

export {
  detectAndroidProject,
  createAndroidProjectAdapter,
  detectTauriProject,
  createTauriProjectAdapter,
  type AndroidProjectDetection,
  type TauriProjectDetection,
};
