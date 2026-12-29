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
// Static literal imports ensure tsc --noEmit and Bun.build bundle all adapters into dist/cli.js.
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
import {
  detectCapacitorProject,
  createCapacitorProjectAdapter,
  type CapacitorProjectDetection,
} from '../../capacitor/src/index.ts';
import {
  detectFlutterProject,
  createFlutterProjectAdapter,
  type FlutterProjectDetection,
} from '../../flutter/src/index.ts';

export type LiveProjectAdapterKind = 'android' | 'tauri' | 'capacitor' | 'flutter';

export type SupportedProjectKind = 'tauri' | 'capacitor' | 'flutter' | 'rn' | 'swiftui' | 'android';

export function isLiveAdapterKind(kind: string | undefined): kind is LiveProjectAdapterKind {
  return kind === 'android' || kind === 'tauri' || kind === 'capacitor' || kind === 'flutter';
}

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
  getStartupWarning?(): string | null;
  stop(): Promise<void>;
}

export type AdapterDetectionResult =
  | AndroidProjectDetection
  | TauriProjectDetection
  | CapacitorProjectDetection
  | FlutterProjectDetection;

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
  capacitor: {
    kind: 'capacitor',
    defaultDeviceId: 'iphone-17-pro',
    detect: detectCapacitorProject,
    create: createCapacitorProjectAdapter,
  },
  flutter: {
    kind: 'flutter',
    defaultDeviceId: 'iphone-17-pro',
    detect: detectFlutterProject,
    create: createFlutterProjectAdapter,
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
 *   - `capacitor` / `flutter` / `rn` / `swiftui` -> `iphone-17-pro`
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
  if (kind === 'capacitor') {
    return resolveDevicePreset(ADAPTER_REGISTRY.capacitor.defaultDeviceId);
  }
  if (kind === 'flutter') {
    return resolveDevicePreset(ADAPTER_REGISTRY.flutter.defaultDeviceId);
  }
  return requestedDevice;
}

export {
  detectAndroidProject,
  createAndroidProjectAdapter,
  detectTauriProject,
  createTauriProjectAdapter,
  detectCapacitorProject,
  createCapacitorProjectAdapter,
  detectFlutterProject,
  createFlutterProjectAdapter,
  type AndroidProjectDetection,
  type TauriProjectDetection,
  type CapacitorProjectDetection,
  type FlutterProjectDetection,
};
