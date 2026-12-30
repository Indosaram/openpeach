import fs from 'node:fs';
import path from 'node:path';
import type {
  LiveProjectAdapter,
  LiveProjectAdapterStartOptions,
} from '../../cli/src/project-adapter.ts';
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
import {
  AndroidHmrWatcher,
  type AndroidHmrWatcherOptions,
  type AndroidSceneSnapshot,
} from './hmr-watcher.ts';
import { AndroidGradleAdapter } from './gradle-adapter.ts';
import { isGradleApplication } from './gradle-build.ts';
import {
  scanAndroidProject,
  type AndroidEntryPoint,
  type AndroidProjectScan,
} from './project-scanner.ts';

export interface AndroidProjectDetection {
  kind: 'android';
  projectDir: string;
  appName: string;
  reason: string;
  packageName?: string;
  isGradleProject?: boolean;
  entryPoint?: AndroidEntryPoint | null;
}

export interface AndroidProjectAdapterOptions {
  debounceMs?: number;
  cacheRoot?: string;
  compileTimeoutMs?: number;
  rpcTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  kotlincBin?: string;
  javaBin?: string;
  /** What follows `--` in `openpeach run`: `am start` extras for an app run from its own Gradle build. */
  launchArguments?: readonly string[];
}

const ASSET_PREFIX = '/assets/android/';

function getDrawableMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    case '.xml':
      return 'application/xml; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Scanner-backed Android / Kotlin Compose project detector.
 * Detects Gradle Android projects and standalone Compose Kotlin directories
 * while rejecting Tauri, React Native / Expo, and SwiftUI projects.
 */
export function detectAndroidProject(projectDir: string): AndroidProjectDetection | null {
  const scan = scanAndroidProject(projectDir);
  if (!scan) return null;
  return {
    kind: 'android',
    projectDir: scan.projectDir,
    appName: scan.appName,
    reason: scan.reason,
    packageName: scan.packageName,
    isGradleProject: scan.isGradleProject,
    entryPoint: scan.entryPoint,
  };
}

export class AndroidProjectAdapter implements LiveProjectAdapter {
  readonly kind = 'android' as const;
  readonly projectDir: string;

  private readonly options: AndroidProjectAdapterOptions;
  private readonly listeners = new Set<(msg: ServerStreamMessage) => void>();

  private watcher: AndroidHmrWatcher | null = null;
  private watcherUnsubscribe: (() => void) | null = null;
  private activeDevice: DevicePreset = resolveDevicePreset('pixel-9');
  private hmrEnabled = true;
  private openpeachPort = 0;
  private initialScan: AndroidProjectScan | null = null;
  /** Bumped by every start() and stop(); a start() whose generation is stale abandons itself. */
  private lifecycleGeneration = 0;

  constructor(projectDir: string, options: AndroidProjectAdapterOptions = {}) {
    this.projectDir = path.resolve(projectDir);
    this.options = options;
    this.initialScan = scanAndroidProject(this.projectDir);
  }

  async start(opts: LiveProjectAdapterStartOptions): Promise<void> {
    const generation = ++this.lifecycleGeneration;
    if (this.watcher) {
      await this.teardown();
      if (generation !== this.lifecycleGeneration) return;
    }

    this.activeDevice = opts.device ?? resolveDevicePreset('pixel-9');
    this.hmrEnabled = opts.hmr;
    this.openpeachPort = opts.openpeachPort;

    const watcherOpts: AndroidHmrWatcherOptions = {
      projectDir: opts.projectDir ? path.resolve(opts.projectDir) : this.projectDir,
      device: this.activeDevice,
      watch: opts.hmr,
      debounceMs: this.options.debounceMs,
      cacheRoot: this.options.cacheRoot,
      compileTimeoutMs: this.options.compileTimeoutMs,
      rpcTimeoutMs: this.options.rpcTimeoutMs,
      shutdownTimeoutMs: this.options.shutdownTimeoutMs,
      kotlincBin: this.options.kotlincBin,
      javaBin: this.options.javaBin,
    };

    const watcher = new AndroidHmrWatcher(watcherOpts);
    this.watcher = watcher;
    this.watcherUnsubscribe = watcher.onMessage((msg) => {
      this.broadcast(msg);
    });

    await watcher.start();
    // stop() (or a newer start()) already detached and stopped this watcher.
    if (generation !== this.lifecycleGeneration) return;
    this.initialScan = watcher.getLastScan() ?? this.initialScan;
  }

  async handleHttp(
    req: Request,
    pathname: string,
    _searchParams: URLSearchParams
  ): Promise<Response | null> {
    if (!pathname.startsWith(ASSET_PREFIX)) {
      return null;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const rawSuffix = pathname.slice(ASSET_PREFIX.length);
    let requestedName: string;
    try {
      requestedName = decodeURIComponent(rawSuffix);
    } catch {
      return new Response('Forbidden', { status: 403 });
    }

    if (
      !requestedName ||
      requestedName.includes('\0') ||
      requestedName.includes('..') ||
      requestedName.includes('/') ||
      requestedName.includes('\\')
    ) {
      return new Response('Forbidden', { status: 403 });
    }

    const scan = this.watcher?.getLastScan() ?? this.initialScan ?? scanAndroidProject(this.projectDir);
    if (!scan) {
      return new Response('Not Found', { status: 404 });
    }

    const drawable = scan.drawables.find(
      (d) => d.fileName === requestedName || d.name === requestedName
    );
    if (!drawable) {
      return new Response('Not Found', { status: 404 });
    }

    let realRoot: string;
    let realAsset: string;
    try {
      realRoot = fs.realpathSync(this.projectDir);
      realAsset = fs.realpathSync(drawable.absolutePath);
    } catch {
      return new Response('Not Found', { status: 404 });
    }

    const rel = path.relative(realRoot, realAsset);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      return new Response('Forbidden', { status: 403 });
    }

    return new Response(req.method === 'HEAD' ? null : Bun.file(realAsset), {
      status: 200,
      headers: {
        'Content-Type': getDrawableMimeType(realAsset),
        'Cache-Control': 'no-cache',
      },
    });
  }

  async handleInput(event: InputEvent): Promise<SceneDiffPacket | null> {
    if (!this.watcher) return null;
    return this.watcher.handleInput(event);
  }

  async onDeviceChange(device: DevicePreset): Promise<SceneDiffPacket | null> {
    this.activeDevice = device;
    if (!this.watcher) return null;
    return this.watcher.switchDevice(device);
  }

  async switchDevice(preset: DevicePreset | DevicePresetId): Promise<SceneDiffPacket | null> {
    const resolved = resolveDevicePreset(preset);
    return this.onDeviceChange(resolved);
  }

  onMessage(cb: (msg: ServerStreamMessage) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  getRunConfig(): Record<string, unknown> {
    const scan = this.watcher?.getLastScan() ?? this.initialScan;
    return {
      framework: 'android',
      renderMode: 'scene',
      appName: scan?.appName ?? path.basename(this.projectDir),
      packageName: scan?.packageName ?? '',
      entryComposable: scan?.entryPoint?.functionName ?? null,
      entryClassName: scan?.entryPoint?.className ?? null,
      entryFile: scan?.entryPoint?.relativePath ?? null,
      assetsPrefix: '/assets/android',
      device: this.activeDevice.id,
      hmr: this.hmrEnabled,
      openpeachPort: this.openpeachPort,
      drawables: (scan?.drawables ?? []).map((d) => d.fileName),
    };
  }

  getScene(): AndroidSceneSnapshot {
    if (this.watcher) {
      return this.watcher.getSceneSnapshot();
    }
    return {
      scene: null,
      accessibilityTree: null,
      sceneHash: '',
      frameNumber: 0,
      version: 0,
      device: this.activeDevice,
      stateSnapshot: null,
      scan: this.initialScan,
      lastError: null,
    };
  }

  getInitialKeyframePacket(): SceneDiffPacket | null {
    return this.watcher?.getInitialKeyframePacket() ?? null;
  }

  getLastHmrError(): HmrErrorMessage | null {
    return this.watcher?.getLastHmrError() ?? null;
  }

  getWatcher(): AndroidHmrWatcher | null {
    return this.watcher;
  }

  async stop(): Promise<void> {
    this.lifecycleGeneration += 1;
    await this.teardown();
  }

  private async teardown(): Promise<void> {
    if (this.watcherUnsubscribe) {
      this.watcherUnsubscribe();
      this.watcherUnsubscribe = null;
    }
    if (this.watcher) {
      const active = this.watcher;
      this.watcher = null;
      await active.stop();
    }
    this.listeners.clear();
  }

  private broadcast(msg: ServerStreamMessage): void {
    for (const listener of this.listeners) {
      try {
        listener(msg);
      } catch {
        // isolate subscriber errors
      }
    }
  }
}

/**
 * An app with its own Gradle build runs from that build on the real Android framework; a directory of
 * Compose sources without one is compiled against OpenPeach's Compose shims.
 */
export function createAndroidProjectAdapter(
  projectDir: string,
  options?: AndroidProjectAdapterOptions
): AndroidProjectAdapter | AndroidGradleAdapter {
  if (isGradleApplication(path.resolve(projectDir))) {
    return new AndroidGradleAdapter(projectDir, {
      cacheRoot: options?.cacheRoot,
      javaBin: options?.javaBin,
      launchArguments: options?.launchArguments,
    });
  }
  return new AndroidProjectAdapter(projectDir, options);
}
