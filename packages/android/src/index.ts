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

export interface AndroidProjectDetection {
  kind: 'android';
  projectDir: string;
  appName: string;
  reason: string;
}

const GRADLE_AND_MANIFEST_MARKERS = [
  'build.gradle.kts',
  'build.gradle',
  'settings.gradle.kts',
  'settings.gradle',
  path.join('app', 'build.gradle.kts'),
  path.join('app', 'build.gradle'),
  'AndroidManifest.xml',
  path.join('app', 'src', 'main', 'AndroidManifest.xml'),
];

const IGNORED_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  'build',
  '.gradle',
  '.idea',
  '.omo',
  'target',
  'dist',
]);

function findStandaloneComposeKotlinFile(dir: string, depth = 0): string | null {
  if (depth > 4) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_SCAN_DIRS.has(entry.name)) continue;
      const found = findStandaloneComposeKotlinFile(path.join(dir, entry.name), depth + 1);
      if (found) return found;
    } else if (entry.isFile() && entry.name.endsWith('.kt')) {
      const fullPath = path.join(dir, entry.name);
      try {
        const content = fs.readFileSync(fullPath, 'utf8');
        if (content.includes('@Composable') || content.includes('openpeach.compose')) {
          return fullPath;
        }
      } catch {
        // Ignore unreadable files during lightweight probe
      }
    }
  }
  return null;
}

/**
 * Wave 0 lightweight Android / Kotlin Compose detector.
 * Replaced in Wave 2 (Task 5) by the full scanner-backed implementation.
 */
export function detectAndroidProject(projectDir: string): AndroidProjectDetection | null {
  const resolvedDir = path.resolve(projectDir);
  if (!fs.existsSync(resolvedDir)) return null;

  for (const relMarker of GRADLE_AND_MANIFEST_MARKERS) {
    const absMarker = path.join(resolvedDir, relMarker);
    if (fs.existsSync(absMarker)) {
      return {
        kind: 'android',
        projectDir: resolvedDir,
        appName: path.basename(resolvedDir),
        reason: `Found ${relMarker}`,
      };
    }
  }

  const composeKt = findStandaloneComposeKotlinFile(resolvedDir);
  if (composeKt) {
    return {
      kind: 'android',
      projectDir: resolvedDir,
      appName: path.basename(resolvedDir),
      reason: `Found Compose Kotlin source ${path.relative(resolvedDir, composeKt)}`,
    };
  }

  return null;
}

/**
 * Wave 0 stub Android LiveProjectAdapter.
 * Replaced in Wave 2 (Task 5) by AndroidHmrWatcher-backed adapter.
 */
export function createAndroidProjectAdapter(projectDir: string): LiveProjectAdapter {
  const resolvedDir = path.resolve(projectDir);
  const listeners = new Set<(msg: ServerStreamMessage) => void>();
  let activeDevice: DevicePreset | null = null;
  let lastError: HmrErrorMessage | null = null;

  return {
    kind: 'android',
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
        appName: path.basename(resolvedDir),
        assetsPrefix: '/assets/android',
        device: activeDevice?.id ?? 'pixel-9',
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
